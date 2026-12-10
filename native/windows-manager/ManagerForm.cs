using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace HeiGe.WindowsManager
{
    public sealed partial class ManagerForm : Form
    {
        private readonly string payloadRoot;
        private readonly bool smokeTest;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024, RecursionLimit = 120 };
        private readonly object protocolLock = new object();
        private readonly Dictionary<int, TaskCompletionSource<object>> requests = new Dictionary<int, TaskCompletionSource<object>>();
        private readonly TaskCompletionSource<bool> ready = new TaskCompletionSource<bool>();
        private readonly TaskCompletionSource<bool> exited = new TaskCompletionSource<bool>();
        private readonly Dictionary<string, TargetView> targetViews = new Dictionary<string, TargetView>();
        private readonly Label policyLabel;
        private readonly Label operationStatus;
        private readonly Button pauseButton;
        private readonly ComboBox interval;
        private readonly Button saveInterval;
        private readonly Button refreshButton;
        private readonly TextBox activity;
        private readonly Timer pollTimer;
        private readonly SkinWorkspace skinWorkspace;
        private readonly CommunityWorkspace communityWorkspace;
        private readonly TabControl workspaceTabs;
        private readonly RadioButton codexSkinTarget;
        private readonly RadioButton workbuddySkinTarget;
        private string skinProduct = "codex";
        private bool changingSkinProduct;
        private bool synchronizingSkinProduct;
        private Process bridge;
        private bool bridgeStarted;
        private bool smokeBridgeStarted;
        private StreamWriter input;
        private Dictionary<string, object> state;
        private bool policyBusy;
        private bool polling;
        private bool closing;
        private bool canClose;
        private bool synchronizing;
        private int requestId;
        private long revision = -1;
        private DateTime lastStatusRefreshUtc = DateTime.MinValue;
        private DateTime lastPollAttemptUtc = DateTime.MinValue;
        private string stderr = "";
        private string lastInlineError = "";
        private string lastOperationStatus = "";
        private bool lastOperationWarning;
        private string lastPolicyError = "";
        private bool bridgeCloseCompleted;
        private int activeRequests;
        private DateTime lastPolicyWarningUtc = DateTime.MinValue;
        private int confirmationDialogCount;
        internal int ConfirmationDialogCountForSmoke { get { return confirmationDialogCount; } }
        private DateTime lastInlineErrorUtc = DateTime.MinValue;
        private readonly Dictionary<string, string> smokeActiveThemeIds = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private string smokeLastApplyProduct = "";
        private string smokeLastApplyThemeId = "";
        private Task smokeApplyTask;
        internal bool UiReady { get; private set; }
        internal int UiWorkspaceHeight { get { return workspaceTabs.Height; } }
        internal int UiActivityHeight { get { return activity.Height; } }

        public ManagerForm(string payloadRoot, bool smokeTest = false)
        {
            this.payloadRoot = payloadRoot;
            this.smokeTest = smokeTest;
            Text = "Xiaox Codex Skin Studio " + BuildInfo.Version;
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1200, 930);
            MinimumSize = new Size(1000, 760);
            Font = new Font("Microsoft YaHei UI", 10F, FontStyle.Regular, GraphicsUnit.Point);
            BackColor = Color.FromArgb(244, 246, 250);
            ForeColor = Color.FromArgb(31, 42, 61);
            AutoScaleMode = AutoScaleMode.Dpi;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            TableLayoutPanel layout = new TableLayoutPanel();
            layout.Dock = DockStyle.Fill;
            layout.Padding = new Padding(22, 16, 22, 14);
            layout.ColumnCount = 1;
            layout.RowCount = 6;
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 64));
            Controls.Add(layout);

            FlowLayoutPanel heading = Row();
            heading.Margin = new Padding(0, 0, 0, 8);
            Label title = TextLabel("Xiaox Codex Skin Studio", 20F, true);
            title.Margin = new Padding(0, 0, 18, 4);
            heading.Controls.Add(title);
            Label edition = TextLabel(BuildInfo.Version + "  ·  Windows", 10F, false);
            edition.Padding = new Padding(0, 12, 0, 0);
            edition.ForeColor = Color.FromArgb(89, 104, 125);
            heading.Controls.Add(edition);
            layout.Controls.Add(heading, 0, 0);

            FlowLayoutPanel introductionRow = Row();
            introductionRow.Margin = new Padding(0, 0, 0, 11);
            Label introduction = TextLabel("为 Codex / WorkBuddy 管理皮肤、主题库与版本更新。", 10F, false);
            introduction.ForeColor = Color.FromArgb(89, 104, 125);
            introduction.Margin = new Padding(0, 7, 18, 0);
            introductionRow.Controls.Add(introduction);
            Label targetLabel = TextLabel("皮肤 / 主题库目标", 9F, true);
            targetLabel.Margin = new Padding(0, 8, 10, 0);
            introductionRow.Controls.Add(targetLabel);
            codexSkinTarget = MakeProductChoice("Codex", true);
            workbuddySkinTarget = MakeProductChoice("WorkBuddy", false);
            introductionRow.Controls.Add(codexSkinTarget);
            introductionRow.Controls.Add(workbuddySkinTarget);
            codexSkinTarget.CheckedChanged += async delegate { if (codexSkinTarget.Checked && !synchronizingSkinProduct) await ChangeSkinProductAsync("codex"); };
            workbuddySkinTarget.CheckedChanged += async delegate { if (workbuddySkinTarget.Checked && !synchronizingSkinProduct) await ChangeSkinProductAsync("workbuddy"); };
            layout.Controls.Add(introductionRow, 0, 1);

            operationStatus = TextLabel("", 10F, true);
            operationStatus.Margin = new Padding(0, 0, 0, 7);
            operationStatus.MaximumSize = new Size(1080, 0);
            operationStatus.Visible = false;
            layout.Controls.Add(operationStatus, 0, 2);

            workspaceTabs = new TabControl();
            workspaceTabs.Dock = DockStyle.Fill;
            workspaceTabs.Padding = new Point(22, 10);
            workspaceTabs.Margin = new Padding(0);
            TabPage studioPage = new TabPage("皮肤工作室");
            studioPage.BackColor = Color.FromArgb(244, 246, 250);
            studioPage.Padding = new Padding(13, 12, 13, 8);
            skinWorkspace = new SkinWorkspace(this);
            studioPage.Controls.Add(skinWorkspace);
            workspaceTabs.TabPages.Add(studioPage);
            TabPage communityPage = new TabPage("主题库");
            communityPage.BackColor = BackColor;
            communityPage.Padding = new Padding(13, 12, 13, 8);
            communityWorkspace = new CommunityWorkspace(this);
            communityPage.Controls.Add(communityWorkspace);
            workspaceTabs.TabPages.Add(communityPage);
            TabPage updatePage = new TabPage("更新与版本");
            updatePage.BackColor = BackColor;
            updatePage.Padding = new Padding(13, 12, 13, 8);
            TableLayoutPanel updateLayout = new TableLayoutPanel();
            updateLayout.Dock = DockStyle.Fill;
            updateLayout.ColumnCount = 1;
            updateLayout.RowCount = 3;
            updateLayout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            updateLayout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            updateLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            updatePage.Controls.Add(updateLayout);
            workspaceTabs.TabPages.Add(updatePage);
            workspaceTabs.TabPages.Add(CreateAboutPage());
            layout.Controls.Add(workspaceTabs, 0, 3);

            FlowLayoutPanel toolbar = Row();
            policyLabel = TextLabel("正在启动本地管理服务…", 10F, true);
            policyLabel.Padding = new Padding(0, 8, 12, 0);
            toolbar.Controls.Add(policyLabel);
            pauseButton = MakeButton("暂停自动检查", async delegate { await ChangePolicyAsync(true); });
            toolbar.Controls.Add(pauseButton);
            Label intervalLabel = TextLabel("检查间隔", 10F, false);
            intervalLabel.Padding = new Padding(8, 8, 0, 0);
            toolbar.Controls.Add(intervalLabel);
            interval = new ComboBox();
            ConfigureComboDrawing(interval);
            interval.DropDownStyle = ComboBoxStyle.DropDownList;
            interval.Width = 110;
            interval.Margin = new Padding(4, 4, 4, 4);
            foreach (int minutes in new int[] { 15, 30, 60, 180, 360, 1440 }) interval.Items.Add(new IntervalItem(minutes));
            interval.SelectedIndex = 2;
            toolbar.Controls.Add(interval);
            saveInterval = MakeButton("保存间隔", async delegate { await ChangePolicyAsync(false); });
            toolbar.Controls.Add(saveInterval);
            refreshButton = MakeButton("刷新保护状态", async delegate { await RefreshAsync(true); });
            toolbar.Controls.Add(refreshButton);
            Button help = MakeButton("使用说明", delegate { OpenHelp(); });
            toolbar.Controls.Add(help);
            updateLayout.Controls.Add(toolbar, 0, 0);

            Label notice = TextLabel("检查、下载、安装分别操作。只有显示“已验证阻止自动更新”才代表系统保护生效；忽略和固定本身不会阻止客户端自更新。", 9F, false);
            notice.ForeColor = Color.FromArgb(84, 100, 123);
            notice.Margin = new Padding(0, 5, 0, 14);
            notice.Dock = DockStyle.Fill;
            notice.MaximumSize = new Size(1040, 0);
            SizeChanged += delegate { notice.MaximumSize = new Size(Math.Max(500, ClientSize.Width - 48), 0); };
            updateLayout.Controls.Add(notice, 0, 1);

            TabControl tabs = new TabControl();
            tabs.Dock = DockStyle.Fill;
            tabs.Padding = new Point(20, 9);
            tabs.Margin = new Padding(0);
            foreach (string id in new string[] { "codex-desktop", "workbuddy", "codex-cli" })
            {
                TargetView view = new TargetView(this, id, ProductName(id));
                targetViews.Add(id, view);
                tabs.TabPages.Add(view.Page);
            }
            updateLayout.Controls.Add(tabs, 0, 2);

            Label activityTitle = TextLabel("操作记录", 9F, true);
            activityTitle.Margin = new Padding(0, 9, 0, 5);
            layout.Controls.Add(activityTitle, 0, 4);
            activity = new TextBox();
            activity.Dock = DockStyle.Fill;
            activity.Multiline = true;
            activity.ReadOnly = true;
            activity.ScrollBars = ScrollBars.Vertical;
            activity.BackColor = Color.FromArgb(235, 239, 245);
            activity.BorderStyle = BorderStyle.FixedSingle;
            activity.Font = new Font("Microsoft YaHei UI", 9F);
            activity.Margin = new Padding(0);
            layout.Controls.Add(activity, 0, 5);
            SizeChanged += delegate
            {
                if (operationStatus != null) operationStatus.MaximumSize = new Size(Math.Max(500, ClientSize.Width - 48), 0);
            };

            pollTimer = new Timer();
            pollTimer.Interval = 2000;
            pollTimer.Tick += async delegate
            {
                if (closing || polling || state == null) return;
                Dictionary<string, object> task = Obj(Get(state, "installTask"));
                bool installing = Str(task, "status") == "running";
                if (!installing)
                {
                    Dictionary<string, object> policy = Obj(Get(state, "policy"));
                    if (Flag(policy, "paused") || !String.IsNullOrEmpty(Str(state, "policyError"))) return;
                    DateTime lastRead = lastStatusRefreshUtc > lastPollAttemptUtc ? lastStatusRefreshUtc : lastPollAttemptUtc;
                    if ((DateTime.UtcNow - lastRead).TotalSeconds < 30) return;
                }
                polling = true;
                lastPollAttemptUtc = DateTime.UtcNow;
                try { ApplyState(await SendAsync("update-status", Empty())); }
                catch (Exception error) { ShowError(new IOException((installing ? "安装状态" : "自动检查状态") + "读取失败：" + error.Message)); }
                finally { polling = false; }
            };
            Shown += async delegate
            {
                Log("工作室版本 " + BuildInfo.Version + " · 载荷 " + BuildInfo.PayloadSha256.Substring(0, 16));
                if (this.smokeTest)
                {
                    Text += " · 自检模式";
                    try
                    {
                        // The smoke bridge is an in-memory protocol endpoint. It never starts
                        // Node and never reads or writes a real Codex / WorkBuddy installation.
                        smokeBridgeStarted = true;
                        ready.TrySetResult(true);
                        skinWorkspace.RenderSmoke();
                        communityWorkspace.RenderSmoke();
                        ApplyState(SmokeState());
                    }
                    catch (Exception error)
                    {
                        UiReady = false;
                        ShowError(new IOException("工作室自检画廊加载失败：" + error.Message));
                    }
                    policyLabel.Text = "自检模式 · 不执行真实操作";
                    Log("自检画廊使用随包真实内置主题；主题库为明确标记的离线演示。应用按钮通过内存桥接验证，不联网、不读取真实客户端、不改变系统或更新策略。");
                    return;
                }
                await StartBridgeAsync();
            };
            FormClosing += OnClosing;
            UpdateEnabled();
        }

        private async Task StartBridgeAsync()
        {
            try
            {
                ProcessStartInfo info = new ProcessStartInfo();
                info.FileName = Path.Combine(payloadRoot, "runtime", "node.exe");
                info.Arguments = Quote(Path.Combine(payloadRoot, "src", "windows-manager-bridge.mjs"));
                info.WorkingDirectory = payloadRoot;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardInput = true;
                info.RedirectStandardOutput = true;
                info.RedirectStandardError = true;
                info.StandardOutputEncoding = new UTF8Encoding(false);
                info.StandardErrorEncoding = new UTF8Encoding(false);
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                info.EnvironmentVariables.Remove("NODE_PATH");
                bridge = new Process();
                bridge.StartInfo = info;
                bridge.EnableRaisingEvents = true;
                bridge.OutputDataReceived += OnBridgeOutput;
                bridge.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args)
                {
                    if (args.Data == null) return;
                    lock (protocolLock)
                    {
                        stderr += args.Data + Environment.NewLine;
                        if (stderr.Length > 8000) stderr = stderr.Substring(stderr.Length - 8000);
                    }
                };
                bridge.Exited += OnBridgeExited;
                if (!bridge.Start()) throw new IOException("无法启动内置 Node 运行环境。");
                bridgeStarted = true;
                input = new StreamWriter(bridge.StandardInput.BaseStream, new UTF8Encoding(false));
                input.AutoFlush = true;
                bridge.BeginOutputReadLine();
                bridge.BeginErrorReadLine();
                Task first = await Task.WhenAny(ready.Task, Task.Delay(60000));
                if (first != ready.Task) throw new TimeoutException("本地管理服务启动超时。" + Diagnostic());
                await ready.Task;
                if (closing) return;
                Log("本地管理服务已就绪。启动只读取状态，不会启用接管或安装版本。");
                ApplyState(await SendAsync("update-status", Empty()));
                await skinWorkspace.RefreshAsync(false);
                pollTimer.Start();
            }
            catch (Exception error)
            {
                ShowError(new IOException("启动失败：" + error.Message));
                policyLabel.Text = "本地管理服务不可用";
                policyLabel.ForeColor = Color.FromArgb(167, 67, 48);
                activity.AppendText("请重开工作室；若仍失败，请查看内嵌操作记录并核对运行缓存。" + Environment.NewLine);
            }
            finally { UpdateEnabled(); }
        }

        private void OnBridgeOutput(object sender, DataReceivedEventArgs args)
        {
            if (args.Data == null) return;
            try
            {
                Dictionary<string, object> message;
                lock (protocolLock) { message = Obj(json.DeserializeObject(args.Data)); }
                string eventName = Str(message, "event");
                if (eventName == "ready") { ready.TrySetResult(true); return; }
                if (eventName == "error" || eventName == "fatal")
                {
                    FailPending(new IOException(Str(message, "message", "本地服务启动失败")));
                    return;
                }
                object rawId = Get(message, "id");
                int id;
                if (rawId == null || !Int32.TryParse(Convert.ToString(rawId, CultureInfo.InvariantCulture), out id)) return;
                TaskCompletionSource<object> completion;
                lock (protocolLock)
                {
                    if (!requests.TryGetValue(id, out completion)) return;
                    requests.Remove(id);
                    activeRequests--;
                }
                if (Flag(message, "ok")) completion.TrySetResult(Get(message, "result"));
                else completion.TrySetException(new InvalidOperationException(Str(message, "message", "操作未完成")));
            }
            catch (Exception error) { FailPending(new IOException("本地服务返回了无效响应：" + error.Message)); }
        }

        private void FailPending(Exception error)
        {
            ready.TrySetException(error);
            TaskCompletionSource<object>[] pending;
            lock (protocolLock)
            {
                pending = new List<TaskCompletionSource<object>>(requests.Values).ToArray();
                requests.Clear();
                activeRequests = 0;
            }
            // Continuations may enter SendAsync.finally and mutate requests.
            foreach (TaskCompletionSource<object> request in pending) request.TrySetException(error);
        }

        private void OnBridgeExited(object sender, EventArgs args)
        {
            exited.TrySetResult(true);
            FailPending(new IOException("本地管理服务已退出。" + Diagnostic()));
            if (closing || smokeTest || bridge == null) return;
            const string message = "本地管理服务已退出，皮肤与更新操作暂不可用。请重新打开工作室。";
            Log(message);
            ShowError(new IOException(message));
        }

        private string Diagnostic()
        {
            lock (protocolLock) { return String.IsNullOrWhiteSpace(stderr) ? "" : Environment.NewLine + stderr.Trim(); }
        }

        private async Task<object> SendAsync(string action, Dictionary<string, object> parameters)
        {
            return await SendAsync(action, parameters, RequestTimeoutMilliseconds(action));
        }

        internal static int RequestTimeoutMilliseconds(string action)
        {
            return action == "manager-close" ? 20000
                : action == "skin-apply" || action == "skin-restore" || action == "skin-create" ? 300000
                : action == "community-install" ? 180000 : 60000;
        }

        private async Task<object> SendAsync(string action, Dictionary<string, object> parameters, int timeoutMs)
        {
            if (smokeTest) return await SmokeSendAsync(action, parameters);
            if (!IsBridgeRunning()) throw new IOException("本地管理服务没有运行。" + Diagnostic());
            if (timeoutMs < 1 || timeoutMs > 300000) throw new ArgumentOutOfRangeException("timeoutMs");
            int id;
            TaskCompletionSource<object> completion = new TaskCompletionSource<object>();
            lock (protocolLock)
            {
                if (closing) throw new InvalidOperationException("管理器正在关闭，不再接受新操作。");
                if (input == null) throw new IOException("本地管理服务连接已断开。");
                id = ++requestId;
                requests.Add(id, completion);
                activeRequests++;
                try
                {
                    input.WriteLine(json.Serialize(new Dictionary<string, object> { { "id", id }, { "action", action }, { "params", parameters } }));
                }
                catch { requests.Remove(id); activeRequests--; throw; }
            }
            try
            {
                Task completed = await Task.WhenAny(completion.Task, Task.Delay(timeoutMs));
                if (completed != completion.Task)
                {
                    string message = "操作“" + action + "”响应超时，界面已停止等待。后台已接受的事务仍会自行完成，请查看状态或稍后重新打开工作室。";
                    lock (protocolLock) { if (requests.Remove(id)) activeRequests--; }
                    ShowError(new TimeoutException(message));
                    throw new TimeoutException(message);
                }
                return await completion.Task;
            }
            finally
            {
                lock (protocolLock) { if (requests.Remove(id)) activeRequests--; }
            }
        }

        private void ApplyState(object value)
        {
            Dictionary<string, object> next = Obj(value);
            if (Get(next, "policy") == null || Get(next, "targets") == null) throw new IOException("管理状态响应不完整。");
            long incoming = Number(next, "revision", revision + 1);
            if (incoming < revision) return;
            revision = incoming;
            string oldTask = Str(Obj(Get(state, "installTask")), "status");
            state = next;
            Dictionary<string, object> policy = Obj(Get(next, "policy"));
            bool paused = Flag(policy, "paused") || !String.IsNullOrEmpty(Str(next, "policyError"));
            policyLabel.Text = paused ? "自动检查已暂停" : "自动检查已启用";
            policyLabel.ForeColor = paused ? Color.FromArgb(56, 92, 109) : Color.FromArgb(22, 121, 83);
            pauseButton.Text = paused ? "恢复自动检查" : "暂停自动检查";
            int minutes = (int)Number(policy, "intervalMinutes", 60);
            synchronizing = true;
            try
            {
                IntervalItem selected = interval.Items.Cast<IntervalItem>().FirstOrDefault(delegate(IntervalItem item) { return item.Minutes == minutes; });
                if (selected == null) { selected = new IntervalItem(minutes); interval.Items.Add(selected); }
                interval.SelectedItem = selected;
                foreach (object item in Items(Get(next, "targets")))
                {
                    Dictionary<string, object> target = Obj(item);
                    TargetView view;
                    if (targetViews.TryGetValue(Str(target, "id"), out view)) view.Render(target);
                }
            }
            finally { synchronizing = false; }
            Dictionary<string, object> task = Obj(Get(next, "installTask"));
            string status = Str(task, "status");
            if (oldTask == "running" && status == "succeeded")
            {
                string message = ProductName(Str(task, "target")) + " 安装完成，目标版本 " + Str(task, "version") + " 已核实。";
                Log(message);
                SetOperationStatus(message, false);
            }
            if (oldTask == "running" && status == "failed")
            {
                string error = Str(task, "error", "安装结果未通过验证");
                Log("安装失败：" + error, true);
            }
            string policyError = Str(next, "policyError");
            DateTime now = DateTime.UtcNow;
            bool newPolicyError = !String.IsNullOrEmpty(policyError) && policyError != lastPolicyError;
            if (newPolicyError)
            {
                Log("策略：" + policyError, true);
                lastPolicyError = policyError;
            }
            else if (String.IsNullOrEmpty(policyError)) { lastPolicyError = ""; lastPolicyWarningUtc = DateTime.MinValue; }
            if (newPolicyError || (!String.IsNullOrEmpty(policyError) && (now - lastPolicyWarningUtc).TotalMinutes >= 30))
            {
                SetOperationStatus("更新策略需要注意：" + policyError, true);
                lastPolicyWarningUtc = now;
            }
            UiReady = true;
            lastStatusRefreshUtc = DateTime.UtcNow;
            UpdateEnabled();
        }

        private bool InstallationRunning()
        {
            return Str(Obj(Get(state, "installTask")), "status") == "running";
        }

        private void UpdateEnabled()
        {
            bool available = !closing && ready.Task.Status == TaskStatus.RanToCompletion && IsBridgeRunning();
            bool liveAvailable = available && !smokeTest;
            pauseButton.Enabled = liveAvailable && !policyBusy && state != null;
            interval.Enabled = liveAvailable && !policyBusy;
            saveInterval.Enabled = liveAvailable && !policyBusy && state != null;
            refreshButton.Enabled = liveAvailable && !polling;
            bool updatesBusy = InstallationRunning() || targetViews.Values.Any(delegate(TargetView view) { return view.Busy; });
            bool skinBusy = skinWorkspace != null && skinWorkspace.Busy;
            bool libraryBusy = communityWorkspace != null && communityWorkspace.Busy;
            foreach (TargetView view in targetViews.Values) view.UpdateEnabled(liveAvailable && !skinBusy && !libraryBusy && !changingSkinProduct, InstallationRunning());
            if (skinWorkspace != null) skinWorkspace.UpdateEnabled(available && !updatesBusy && !libraryBusy && !changingSkinProduct);
            if (communityWorkspace != null) communityWorkspace.UpdateEnabled(liveAvailable && !updatesBusy && !skinBusy && !changingSkinProduct);
            if (codexSkinTarget != null) codexSkinTarget.Enabled = !closing && !updatesBusy && !skinBusy && !libraryBusy && !changingSkinProduct;
            if (workbuddySkinTarget != null) workbuddySkinTarget.Enabled = !closing && !updatesBusy && !skinBusy && !libraryBusy && !changingSkinProduct;
        }

        private bool IsBridgeRunning()
        {
            if (smokeTest) return smokeBridgeStarted && !closing;
            if (bridge == null || !bridgeStarted) return false;
            try { return !bridge.HasExited; }
            catch (InvalidOperationException) { return false; }
        }

        private async Task RefreshAsync(bool report)
        {
            if (polling || closing) return;
            polling = true;
            UpdateEnabled();
            try
            {
                ApplyState(await SendAsync("update-status", Empty()));
                if (report)
                {
                    const string message = "已重新读取本机保护状态；版本源没有自动检查。";
                    Log(message);
                    SetOperationStatus(message, false);
                }
            }
            catch (Exception error) { ShowError(error); }
            finally { polling = false; UpdateEnabled(); }
        }

        private async Task ChangePolicyAsync(bool toggle)
        {
            if (state == null || policyBusy || closing) return;
            policyBusy = true;
            UpdateEnabled();
            try
            {
                Dictionary<string, object> policy = Obj(Get(state, "policy"));
                bool paused = Flag(policy, "paused") || !String.IsNullOrEmpty(Str(state, "policyError"));
                IntervalItem choice = interval.SelectedItem as IntervalItem;
                int minutes = choice == null ? 60 : choice.Minutes;
                ApplyState(await SendAsync("update-policy", new Dictionary<string, object> { { "paused", toggle ? !paused : paused }, { "intervalMinutes", minutes } }));
                string message = toggle ? "自动检查策略已保存；安装始终需要单次确认。" : "自动检查间隔已保存。";
                Log(message);
                SetOperationStatus(message, false);
            }
            catch (Exception error) { ShowError(error); }
            finally { policyBusy = false; UpdateEnabled(); }
        }

        private async Task RunTargetAsync(TargetView view, string description, Func<Task<object>> operation)
        {
            if (view.Busy || closing || InstallationRunning() || StudioOperationBusy()) return;
            view.Busy = true;
            UpdateEnabled();
            Log(ProductName(view.Id) + "：" + description + "…");
            try
            {
                Exception failure = null;
                try
                {
                    ApplyState(await operation());
                    if (description == "安装所选版本")
                    {
                        if (InstallationRunning())
                        {
                            const string message = "安装事务已接受，正在等待完成并核实版本。请保持管理器打开。";
                            Log(message);
                            SetOperationStatus(message, false);
                        }
                        else
                        {
                            const string message = "安装事务已结束，请查看最终状态。";
                            Log(message);
                            SetOperationStatus(message, false);
                        }
                    }
                    else
                    {
                        string message = ProductName(view.Id) + "：" + description + "完成。";
                        Log(message);
                        SetOperationStatus(message, false);
                    }
                }
                catch (Exception error) { failure = error; ShowError(error); }
                if (failure != null)
                {
                    try { ApplyState(await SendAsync("update-status", Empty())); } catch { }
                }
            }
            finally { view.Busy = false; UpdateEnabled(); }
        }

        private Task RunTargetAsync(TargetView view, string description, string action, Dictionary<string, object> parameters)
        {
            return RunTargetAsync(view, description, delegate { return SendAsync(action, parameters); });
        }

        private void ShowError(Exception error)
        {
            if (IsDisposed || Disposing || closing) return;
            if (InvokeRequired) { try { BeginInvoke(new Action<Exception>(ShowError), error); } catch { } return; }
            string message = error == null ? "未知错误" : error.Message;
            DateTime now = DateTime.UtcNow;
            lastInlineError = message;
            lastInlineErrorUtc = now;
            Log("操作未完成：" + message, true);
        }

        internal void SetOperationStatus(string message, bool warning)
        {
            if (IsDisposed || Disposing || operationStatus == null) return;
            if (InvokeRequired) { try { BeginInvoke(new Action<string, bool>(SetOperationStatus), message, warning); } catch { } return; }
            if (String.Equals(message, lastOperationStatus, StringComparison.Ordinal) && warning == lastOperationWarning) return;
            lastOperationStatus = message;
            lastOperationWarning = warning;
            operationStatus.Text = message;
            operationStatus.ForeColor = warning ? Color.FromArgb(167, 67, 48) : Color.FromArgb(22, 121, 83);
            operationStatus.Visible = !String.IsNullOrEmpty(message);
        }

        internal bool ConfirmAction(IWin32Window owner, string text, string title)
        {
            confirmationDialogCount++;
            return MessageBox.Show(owner, text, title, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }

        private void Log(string text) { Log(text, false); }

        private void Log(string text, bool warning)
        {
            if (IsDisposed || Disposing) return;
            if (InvokeRequired) { try { BeginInvoke(new Action<string, bool>(Log), text, warning); } catch { } return; }
            if (activity.TextLength > 40000) activity.Text = activity.Text.Substring(activity.TextLength - 20000);
            activity.AppendText(DateTime.Now.ToString("HH:mm:ss", CultureInfo.InvariantCulture) + "  " + text + Environment.NewLine);
            activity.SelectionStart = activity.TextLength;
            activity.ScrollToCaret();
            if (warning) SetOperationStatus(text, true);
        }

        private async void OnClosing(object sender, FormClosingEventArgs args)
        {
            if (canClose) return;
            args.Cancel = true;
            if (closing) return;
            closing = true;
            pollTimer.Stop();
            Log("正在安全关闭，等待已接受的保护、归档或安装事务结束。不会强制终止安装。");
            UpdateEnabled();
            try
            {
                if (IsBridgeRunning() && !smokeTest)
                {
                    // Closing stdin asks the bridge to drain accepted work.
                    // Both waits are bounded; a stuck service cannot prevent
                    // the window from closing or cause a client to be killed.
                    lock (protocolLock)
                    {
                        try { if (input != null) input.Close(); else bridge.StandardInput.Close(); } catch { }
                        bridgeCloseCompleted = activeRequests == 0;
                    }
                    if (!bridgeCloseCompleted && IsBridgeRunning())
                    {
                        Task finished = await Task.WhenAny(exited.Task, Task.Delay(15000));
                        if (finished == exited.Task)
                        {
                            try { await exited.Task; }
                            catch (Exception error) { Log("后台连接已结束：" + error.Message); }
                        }
                        else
                        {
                            Log("后台仍在完成已接受的事务；管理器现在断开界面，后台事务会继续，不会强制终止安装。");
                        }
                    }
                }
            }
            finally
            {
                if (bridge != null) bridge.Dispose();
                pollTimer.Dispose();
                canClose = true;
                Close();
            }
        }

        private async Task<object> SmokeSendAsync(string action, Dictionary<string, object> parameters)
        {
            if (!smokeBridgeStarted || closing) throw new IOException("自检内存桥接未运行。");
            string product = Str(parameters, "product");
            if (action == "skin-apply")
            {
                ValidateSkinProduct(product);
                string themeId = Str(parameters, "themeId");
                if (String.IsNullOrEmpty(themeId) || !skinWorkspace.HasSmokeTheme(themeId)) throw new InvalidDataException("自检主题不存在：" + themeId);
                smokeActiveThemeIds[product] = themeId;
                smokeLastApplyProduct = product;
                smokeLastApplyThemeId = themeId;
                return await Task.FromResult<object>(new Dictionary<string, object> {
                    { "schemaVersion", 1 }, { "action", "skin-apply" }, { "mode", "active" },
                    { "persistenceEnabled", false }, { "themeId", themeId }
                });
            }
            if (action == "skin-list")
            {
                ValidateSkinProduct(product);
                string active;
                smokeActiveThemeIds.TryGetValue(product, out active);
                return await Task.FromResult<object>(skinWorkspace.BuildSmokeResponse(product, active));
            }
            throw new InvalidOperationException("自检内存桥接不支持操作：" + action);
        }

        private void TrackSmokeApply(Task task)
        {
            smokeApplyTask = task;
        }

        private Task GetSmokeApplyTask()
        {
            if (smokeApplyTask != null) return smokeApplyTask;
            TaskCompletionSource<object> failed = new TaskCompletionSource<object>();
            failed.SetException(new InvalidOperationException("自检未触发应用按钮。"));
            return failed.Task;
        }

        private void OpenHelp()
        {
            try { Process.Start(new ProcessStartInfo(Path.Combine(payloadRoot, "docs", "update-control.md")) { UseShellExecute = true }); }
            catch (Exception error) { ShowError(new InvalidOperationException("说明文件无法打开：" + Path.Combine(payloadRoot, "docs", "update-control.md") + Environment.NewLine + error.Message)); }
        }

        private sealed class TargetView
        {
            private readonly ManagerForm owner;
            public readonly string Id;
            public readonly TabPage Page;
            public bool Busy;
            private Dictionary<string, object> target = Empty();
            private readonly Label versions;
            private readonly Label status;
            private readonly Label protectionState;
            private readonly Label protectionReason;
            private readonly TextBox details;
            private readonly Button check;
            private readonly Button takeover;
            private readonly Button pin;
            private readonly Button catalog;
            private readonly Button import;
            private readonly Button stage;
            private readonly Button install;
            private readonly Button ignore;
            private readonly Button restoreReminder;
            private readonly ComboBox choices;
            private readonly ComboBox ignored;
            private readonly CheckBox downgrade;
            private readonly Label catalogNote;

            public TargetView(ManagerForm owner, string id, string name)
            {
                this.owner = owner;
                Id = id;
                Page = new TabPage(name);
                Page.BackColor = Color.White;
                Page.AutoScroll = true;
                Page.Padding = new Padding(18);
                TableLayoutPanel content = new TableLayoutPanel();
                content.AutoSize = true;
                content.AutoSizeMode = AutoSizeMode.GrowAndShrink;
                content.Dock = DockStyle.Top;
                content.ColumnCount = 1;
                content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
                Page.Controls.Add(content);

                Label title = TextLabel(name, 16F, true);
                title.Margin = new Padding(0, 0, 0, 6);
                Add(content, title);
                versions = TextLabel("当前版本：未读取     最新版本：未检查", 12F, true);
                Add(content, versions);
                status = TextLabel("手动检查后读取本机版本和官方源。", 9F, false);
                status.ForeColor = Color.FromArgb(84, 100, 123);
                Add(content, status);
                FlowLayoutPanel actions = Row();
                actions.Margin = new Padding(0, 8, 0, 8);
                check = MakeButton("手动检查版本", async delegate { await owner.RunTargetAsync(this, "手动检查", "update-check", TargetParams()); });
                pin = MakeButton("固定当前版本", async delegate { await PinAsync(); });
                actions.Controls.Add(check);
                actions.Controls.Add(pin);
                Add(content, actions);

                GroupBox protection = Group("自动更新接管");
                TableLayoutPanel protectionContent = Stack();
                protection.Controls.Add(protectionContent);
                protectionState = TextLabel("正在读取保护状态…", 11F, true);
                Add(protectionContent, protectionState);
                protectionReason = TextLabel("", 9F, false);
                protectionReason.MaximumSize = new Size(930, 0);
                Add(protectionContent, protectionReason);
                takeover = MakeButton("接管并阻止自动更新", async delegate { await TakeoverAsync(); });
                takeover.Margin = new Padding(0, 8, 0, 3);
                Add(protectionContent, takeover);
                Add(content, protection);

                GroupBox versionGroup = Group("版本目录 · 下载 · 安装");
                TableLayoutPanel versionContent = Stack();
                versionGroup.Controls.Add(versionContent);
                FlowLayoutPanel sourceActions = Row();
                catalog = MakeButton("加载 / 刷新版本目录", async delegate { await owner.RunTargetAsync(this, "读取版本目录", "update-versions", TargetParams()); });
                import = MakeButton("导入官方安装包…", async delegate { await ImportAsync(); });
                sourceActions.Controls.Add(catalog);
                if (Id != "codex-cli") sourceActions.Controls.Add(import);
                Add(versionContent, sourceActions);
                FlowLayoutPanel selection = Row();
                choices = new ComboBox();
                ConfigureComboDrawing(choices);
                choices.DropDownStyle = ComboBoxStyle.DropDownList;
                choices.Width = 390;
                choices.DropDownWidth = 650;
                choices.Margin = new Padding(0, 5, 8, 5);
                choices.SelectedIndexChanged += delegate { if (!owner.synchronizing) downgrade.Checked = false; UpdateEnabled(true, owner.InstallationRunning()); };
                selection.Controls.Add(choices);
                stage = MakeButton("下载并校验", async delegate { await StageAsync(); });
                install = MakeButton("安装所选版本", async delegate { await InstallAsync(); });
                ignore = MakeButton("忽略所选版本", async delegate { await IgnoreAsync(); });
                selection.Controls.Add(stage);
                selection.Controls.Add(install);
                selection.Controls.Add(ignore);
                Add(versionContent, selection);
                downgrade = new CheckBox();
                downgrade.Text = "允许本次安装降级（需要先备份应用数据）";
                downgrade.AutoSize = true;
                downgrade.Margin = new Padding(0, 3, 0, 5);
                Add(versionContent, downgrade);
                catalogNote = TextLabel(Id == "codex-cli" ? "CLI 使用 npm 官方稳定版本目录。下载安装时可能访问网络。" : "桌面历史版本需要导入官方签名包；下载和导入只校验归档，不会安装。", 9F, false);
                catalogNote.MaximumSize = new Size(930, 0);
                catalogNote.ForeColor = Color.FromArgb(84, 100, 123);
                Add(versionContent, catalogNote);
                Add(content, versionGroup);

                GroupBox reminderGroup = Group("已忽略版本");
                FlowLayoutPanel ignoredRow = Row();
                ignoredRow.Padding = new Padding(10, 5, 10, 9);
                reminderGroup.Controls.Add(ignoredRow);
                ignored = new ComboBox();
                ConfigureComboDrawing(ignored);
                ignored.DropDownStyle = ComboBoxStyle.DropDownList;
                ignored.Width = 250;
                ignored.Margin = new Padding(0, 5, 8, 3);
                ignored.SelectedIndexChanged += delegate { UpdateEnabled(true, owner.InstallationRunning()); };
                ignoredRow.Controls.Add(ignored);
                restoreReminder = MakeButton("恢复此版本提醒", async delegate { await RestoreReminderAsync(); });
                ignoredRow.Controls.Add(restoreReminder);
                Label nativeNote = TextLabel("仅控制本管理器提醒；客户端原生提醒仍可能出现。", 9F, false);
                nativeNote.Padding = new Padding(6, 8, 0, 0);
                ignoredRow.Controls.Add(nativeNote);
                Add(content, reminderGroup);

                details = new TextBox();
                details.Multiline = true;
                details.ReadOnly = true;
                details.ScrollBars = ScrollBars.Vertical;
                details.Height = 82;
                details.Dock = DockStyle.Fill;
                details.BackColor = Color.FromArgb(246, 248, 251);
                details.BorderStyle = BorderStyle.FixedSingle;
                details.Font = new Font("Microsoft YaHei UI", 9F);
                details.Margin = new Padding(0, 7, 0, 3);
                Add(content, details);
                Page.SizeChanged += delegate
                {
                    int width = Math.Max(350, Page.ClientSize.Width - 75);
                    protectionReason.MaximumSize = new Size(width, 0);
                    catalogNote.MaximumSize = new Size(width, 0);
                    status.MaximumSize = new Size(width, 0);
                    versions.MaximumSize = new Size(width, 0);
                };
            }

            public void Render(Dictionary<string, object> value)
            {
                target = value;
                versions.Text = "当前版本：" + Str(target, "currentVersion", "未读取") + "     最新版本：" + Str(target, "latestVersion", "未确认");
                string checkedAt = Str(target, "checkedAt");
                DateTime date;
                if (DateTime.TryParse(checkedAt, out date)) checkedAt = date.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss");
                string pinned = Str(target, "pinnedVersion");
                status.Text = StatusName(Str(target, "status")) + "  ·  渠道：" + Str(target, "channel", "待识别") + (String.IsNullOrEmpty(pinned) ? "" : "  ·  已固定 " + pinned) + (String.IsNullOrEmpty(checkedAt) ? "" : "  ·  " + checkedAt);
                pin.Text = String.IsNullOrEmpty(pinned) ? "固定当前版本" : "解除版本固定";
                Dictionary<string, object> protection = Obj(Get(target, "protection"));
                bool active = Flag(protection, "active");
                bool owned = Flag(protection, "owned");
                protectionState.Text = active ? (owned ? "已验证阻止自动更新 · 由本工具接管" : "自动更新受现有系统策略限制 · 非本工具设置") : "未验证阻止自动更新";
                protectionState.ForeColor = active ? Color.FromArgb(22, 121, 83) : Color.FromArgb(139, 87, 26);
                string scope = Str(protection, "scope");
                protectionReason.Text = Str(protection, "reason", "本机保护尚未确认。") + (scope == "all-store-apps" ? "\r\n范围：全部 Microsoft Store 应用；更改需要管理员 / UAC 确认。" : Id == "workbuddy" ? "\r\n当前更新器白名单：5.11.3，并核对源码；其他版本需要重新适配。" : "");
                takeover.Text = active && !owned ? "外部系统策略（不可解除）" : owned || active ? "恢复接管前设置" : "接管并阻止自动更新";

                string selected = SelectedVersion();
                choices.Items.Clear();
                Dictionary<string, object> directory = Obj(Get(target, "catalog"));
                foreach (object raw in Items(Get(directory, "versions")))
                {
                    Dictionary<string, object> entry = Obj(raw);
                    string version = Str(entry, "version");
                    if (!String.IsNullOrEmpty(version)) choices.Items.Add(new VersionItem(version, entry));
                }
                string latest = Str(target, "latestVersion");
                if (!String.IsNullOrEmpty(latest) && !choices.Items.Cast<VersionItem>().Any(delegate(VersionItem item) { return item.Version == latest; })) choices.Items.Add(new VersionItem(latest, Empty()));
                VersionItem choice = choices.Items.Cast<VersionItem>().FirstOrDefault(delegate(VersionItem item) { return item.Version == selected; });
                if (choice == null) choice = choices.Items.Cast<VersionItem>().FirstOrDefault(delegate(VersionItem item) { return item.Version == latest; });
                if (choice != null) choices.SelectedItem = choice;
                else if (choices.Items.Count > 0) choices.SelectedIndex = 0;
                string ignoredSelection = ignored.SelectedItem as string;
                ignored.Items.Clear();
                foreach (object version in Items(Get(target, "ignoredVersions"))) ignored.Items.Add(Convert.ToString(version, CultureInfo.InvariantCulture));
                if (ignoredSelection != null && ignored.Items.Contains(ignoredSelection)) ignored.SelectedItem = ignoredSelection;
                else if (ignored.Items.Count > 0) ignored.SelectedIndex = 0;
                if (directory.Count > 0)
                {
                    catalogNote.Text = Str(directory, "reason", "来源：" + Str(directory, "channel", "已验证目录")) + (Id == "codex-cli" ? " 安装禁用脚本；部分很旧版本可能无法运行。" : " 下载或导入后仍需单独确认安装；客户端运行时会拒绝安装。");
                }
                List<string> lines = new List<string>();
                if (!String.IsNullOrEmpty(Str(target, "error"))) lines.Add("检查错误：" + Str(target, "error"));
                if (!String.IsNullOrEmpty(Str(target, "note"))) lines.Add(Str(target, "note"));
                if (!String.IsNullOrEmpty(Str(protection, "details"))) lines.Add(Str(protection, "details"));
                Dictionary<string, object> task = Obj(Get(owner.state, "installTask"));
                if (Str(task, "target") == Id) lines.Add("安装事务：" + TaskName(Str(task, "status")) + " · " + Str(task, "version") + (String.IsNullOrEmpty(Str(task, "error")) ? "" : "\r\n" + Str(task, "error")));
                if (lines.Count == 0) lines.Add(Id == "codex-desktop" ? "Codex 桌面端使用本地官方签名包归档，尚无完整在线历史版本库。" : Id == "workbuddy" ? "下载阻断通常也阻止普通后台更新就绪提醒；服务端强制升级提示仍可能出现。" : "仅管理检测到的 npm 全局安装；不会切换其他安装渠道。");
                details.Text = String.Join(Environment.NewLine, lines.ToArray());
            }

            public void UpdateEnabled(bool available, bool installing)
            {
                if (check == null || choices == null) return;
                bool enabled = available && !Busy && !installing && !owner.closing && !owner.StudioOperationBusy() && owner.ready.Task.Status == TaskStatus.RanToCompletion;
                check.Enabled = enabled;
                catalog.Enabled = enabled;
                import.Enabled = enabled && Id != "codex-cli";
                pin.Enabled = enabled && (!String.IsNullOrEmpty(Str(target, "currentVersion")) || !String.IsNullOrEmpty(Str(target, "pinnedVersion")));
                Dictionary<string, object> protection = Obj(Get(target, "protection"));
                bool active = Flag(protection, "active");
                bool owned = Flag(protection, "owned");
                takeover.Enabled = enabled && (Flag(protection, "supported") || owned) && !String.IsNullOrEmpty(Str(protection, "scope")) && !(active && !owned);
                choices.Enabled = enabled && choices.Items.Count > 0;
                VersionItem selected = choices.SelectedItem as VersionItem;
                stage.Enabled = enabled && selected != null && Flag(selected.Entry, "downloadable") && !Flag(selected.Entry, "installable");
                string pinned = Str(target, "pinnedVersion");
                install.Enabled = enabled && selected != null && Flag(selected.Entry, "installable") && !String.IsNullOrEmpty(Str(target, "currentVersion")) && (String.IsNullOrEmpty(pinned) || pinned == selected.Version);
                ignore.Enabled = enabled && selected != null;
                downgrade.Enabled = enabled;
                ignored.Enabled = enabled && ignored.Items.Count > 0;
                restoreReminder.Enabled = enabled && ignored.SelectedItem != null;
                Page.Text = ProductName(Id) + (Busy ? " · 操作中" : active ? " · 已阻止" : "");
            }

            private Dictionary<string, object> TargetParams()
            {
                return new Dictionary<string, object> { { "target", Id } };
            }

            private string SelectedVersion()
            {
                VersionItem item = choices.SelectedItem as VersionItem;
                return item == null ? "" : item.Version;
            }

            private async Task PinAsync()
            {
                bool unpin = !String.IsNullOrEmpty(Str(target, "pinnedVersion"));
                await owner.RunTargetAsync(this, unpin ? "解除版本固定" : "固定当前版本", async delegate
                {
                    string version = null;
                    if (!unpin)
                    {
                        object result = await owner.SendAsync("update-check", TargetParams());
                        owner.ApplyState(result);
                        version = Str(target, "currentVersion");
                        if (String.IsNullOrEmpty(version)) throw new InvalidOperationException("无法确认当前版本，不能固定。");
                    }
                    return await owner.SendAsync("update-pin", new Dictionary<string, object> { { "target", Id }, { "version", version } });
                });
            }

            private async Task TakeoverAsync()
            {
                Dictionary<string, object> protection = Obj(Get(target, "protection"));
                bool restoring = Flag(protection, "active") || Flag(protection, "owned");
                string scope = Str(protection, "scope");
                string text = restoring ? "将恢复本工具保存的接管前设置。若发现外部修改会拒绝覆盖；忽略和固定策略继续保留。" : "将阻止已验证渠道的客户端自动更新，之后由你手动决定安装版本。";
                if (scope == "all-store-apps") text += "\r\n\r\n这会影响全部 Microsoft Store 应用的自动更新，不能只限制 Codex。操作需要管理员权限并可能弹出 UAC。";
                else text += "\r\n\r\n这会更改已验证 WorkBuddy 更新缓存目录的写入权限。当前更新器白名单仅为 5.11.3；已有待安装包时会拒绝接管。";
                if (!owner.ConfirmAction(owner, text, restoring ? "确认恢复接管前设置" : "确认接管自动更新")) return;
                await owner.RunTargetAsync(this, restoring ? "恢复接管前设置" : "启用并核实更新阻断", "update-takeover", new Dictionary<string, object> { { "target", Id }, { "enabled", !restoring }, { "confirmed", true }, { "acknowledgedScope", scope } });
            }

            private async Task IgnoreAsync()
            {
                string version = SelectedVersion();
                if (String.IsNullOrEmpty(version)) return;
                await owner.RunTargetAsync(this, "忽略 " + version + " 的管理器提醒", "update-ignore", new Dictionary<string, object> { { "target", Id }, { "version", version }, { "ignored", true } });
            }

            private async Task RestoreReminderAsync()
            {
                string version = ignored.SelectedItem as string;
                if (String.IsNullOrEmpty(version)) return;
                await owner.RunTargetAsync(this, "恢复 " + version + " 的提醒", "update-ignore", new Dictionary<string, object> { { "target", Id }, { "version", version }, { "ignored", false } });
            }

            private async Task StageAsync()
            {
                string version = SelectedVersion();
                if (String.IsNullOrEmpty(version)) return;
                await owner.RunTargetAsync(this, "下载并校验 " + version + "（不安装）", "update-stage", new Dictionary<string, object> { { "target", Id }, { "version", version } });
            }

            private async Task ImportAsync()
            {
                using (OpenFileDialog dialog = new OpenFileDialog())
                {
                    dialog.Title = "选择 " + ProductName(Id) + " 官方签名安装包";
                    dialog.Filter = Id == "codex-desktop" ? "官方 MSIX / APPX 包|*.msix;*.appx" : "官方 WorkBuddy 安装器|*.exe";
                    dialog.CheckFileExists = true;
                    dialog.Multiselect = false;
                    if (dialog.ShowDialog(owner) != DialogResult.OK) return;
                    string version = PromptVersion(owner, ProductName(Id), Id == "codex-desktop" ? "例如 26.1111.2228.0" : "例如 5.11.3");
                    if (version == null) return;
                    await owner.RunTargetAsync(this, "校验并归档官方包（不安装）", "update-import", new Dictionary<string, object> { { "target", Id }, { "path", dialog.FileName }, { "version", version } });
                }
            }

            private async Task InstallAsync()
            {
                string version = SelectedVersion();
                string current = Str(target, "currentVersion");
                if (String.IsNullOrEmpty(version) || String.IsNullOrEmpty(current)) return;
                Version before = null;
                Version after = null;
                bool known = Version.TryParse(current, out before) && Version.TryParse(version, out after);
                bool lower = known && after.CompareTo(before) < 0;
                bool allow = downgrade.Checked;
                if (lower && !allow)
                {
                    const string message = "所选版本低于当前版本。请先备份需要保留的应用数据，并勾选“允许本次安装降级”。";
                    status.Text = message;
                    status.ForeColor = Color.FromArgb(167, 67, 48);
                    details.AppendText(message + Environment.NewLine);
                    downgrade.Focus();
                    owner.Log(message, true);
                    return;
                }
                string text = "产品：" + ProductName(Id) + "\r\n当前版本：" + current + "\r\n目标版本：" + version;
                text += lower ? "\r\n\r\n这是降级操作，旧版可能无法读取较新版的数据。" : "\r\n\r\n本次安装会再次校验来源、产品身份和版本。";
                if (!known) text += "\r\n版本顺序由后台再次核实，未允许的降级会被拒绝。";
                if (Id != "codex-cli") text += "\r\n\r\n请先手动退出 " + ProductName(Id) + "。仍在运行时会拒绝安装，不会强制结束进程。";
                text += "\r\n\r\n安装期间请保持管理器打开。是否确认本次安装？";
                if (!owner.ConfirmAction(owner, text, lower ? "确认本次降级" : "确认本次版本安装")) return;
                downgrade.Checked = false;
                await owner.RunTargetAsync(this, "安装所选版本", "update-install", new Dictionary<string, object> { { "target", Id }, { "version", version }, { "confirmed", true }, { "allowDowngrade", allow } });
            }
        }

        private sealed class VersionItem
        {
            public readonly string Version;
            public readonly Dictionary<string, object> Entry;
            public VersionItem(string version, Dictionary<string, object> entry) { Version = version; Entry = entry; }
            public override string ToString() { return Version + (Flag(Entry, "installable") ? "  ·  可安装" : Flag(Entry, "downloadable") ? "  ·  可下载校验" : "  ·  已检查版本"); }
        }

        private sealed class IntervalItem
        {
            public readonly int Minutes;
            public IntervalItem(int minutes) { Minutes = minutes; }
            public override string ToString() { return Minutes < 60 ? Minutes + " 分钟" : Minutes % 60 == 0 ? Minutes / 60 + " 小时" : Minutes + " 分钟"; }
        }

        private static Dictionary<string, object> SmokeState()
        {
            Dictionary<string, object> policies = Empty();
            List<object> targets = new List<object>();
            foreach (string id in new string[] { "codex-desktop", "workbuddy", "codex-cli" })
            {
                string version = id == "codex-desktop" ? "26.1111.2228.0" : id == "workbuddy" ? "5.11.3" : "0.100.0";
                Dictionary<string, object> policy = new Dictionary<string, object> { { "ignoredVersions", new object[0] }, { "pinnedVersion", null }, { "takeoverRequested", false } };
                policies.Add(id, policy);
                Dictionary<string, object> target = new Dictionary<string, object> {
                    { "id", id }, { "status", "unchecked" }, { "currentVersion", version }, { "latestVersion", version },
                    { "channel", "自检固定样例" }, { "ignoredVersions", new object[0] }, { "pinnedVersion", null },
                    { "note", "自检模式，不执行真实操作。所示版本、目录和保护信息均为固定样例。" },
                    { "protection", new Dictionary<string, object> { { "supported", false }, { "active", false }, { "owned", false }, { "reason", "自检固定样例；没有探测或更改本机保护。" } } },
                    { "catalog", new Dictionary<string, object> { { "supported", true }, { "channel", "自检样例" }, { "versions", new object[] { new Dictionary<string, object> { { "version", version }, { "installable", true }, { "channel", "自检样例" } } } } } }
                };
                targets.Add(target);
            }
            return new Dictionary<string, object> {
                { "revision", 1 }, { "policy", new Dictionary<string, object> { { "schemaVersion", 2 }, { "paused", true }, { "intervalMinutes", 60 }, { "targets", policies } } },
                { "policyError", null }, { "targets", targets.ToArray() }, { "installTask", null }
            };
        }

        private static string PromptVersion(IWin32Window owner, string name, string example)
        {
            using (Form prompt = new Form())
            {
                prompt.Text = "导入 " + name + " 官方包";
                prompt.Font = new Font("Microsoft YaHei UI", 10F);
                prompt.FormBorderStyle = FormBorderStyle.FixedDialog;
                prompt.StartPosition = FormStartPosition.CenterParent;
                prompt.ClientSize = new Size(490, 190);
                prompt.MaximizeBox = false;
                prompt.MinimizeBox = false;
                Label instruction = new Label();
                instruction.Text = "填写安装包的实际产品版本（" + example + "）。\r\n后台将核对签名及包内版本；导入不会运行安装。";
                instruction.SetBounds(20, 18, 450, 50);
                prompt.Controls.Add(instruction);
                TextBox version = new TextBox();
                version.MaxLength = 64;
                version.SetBounds(20, 80, 450, 30);
                prompt.Controls.Add(version);
                Button ok = new Button();
                ok.Text = "校验并归档";
                ok.DialogResult = DialogResult.OK;
                ok.SetBounds(245, 135, 110, 34);
                Button cancel = new Button();
                cancel.Text = "取消";
                cancel.DialogResult = DialogResult.Cancel;
                cancel.SetBounds(365, 135, 105, 34);
                prompt.Controls.Add(ok);
                prompt.Controls.Add(cancel);
                prompt.AcceptButton = ok;
                prompt.CancelButton = cancel;
                if (prompt.ShowDialog(owner) != DialogResult.OK) return null;
                return version.Text.Trim();
            }
        }

        private static GroupBox Group(string title)
        {
            GroupBox group = new GroupBox();
            group.Text = title;
            group.AutoSize = true;
            group.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            group.Dock = DockStyle.Fill;
            group.Margin = new Padding(0, 6, 0, 5);
            group.Padding = new Padding(10, 8, 10, 8);
            return group;
        }

        private static TableLayoutPanel Stack()
        {
            TableLayoutPanel stack = new TableLayoutPanel();
            stack.ColumnCount = 1;
            stack.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            stack.AutoSize = true;
            stack.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            stack.Dock = DockStyle.Fill;
            stack.Padding = new Padding(2, 2, 2, 2);
            return stack;
        }

        private static void Add(TableLayoutPanel panel, Control child)
        {
            int row = panel.RowCount++;
            panel.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            panel.Controls.Add(child, 0, row);
        }

        private static FlowLayoutPanel Row()
        {
            FlowLayoutPanel row = new FlowLayoutPanel();
            row.AutoSize = true;
            row.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            row.Dock = DockStyle.Fill;
            row.WrapContents = true;
            row.Margin = new Padding(0);
            row.Padding = new Padding(0);
            return row;
        }

        private static Label TextLabel(string text, float size, bool bold)
        {
            Label label = new Label();
            label.Text = text;
            label.AutoSize = true;
            label.Font = new Font("Microsoft YaHei UI", size, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Point);
            label.Margin = new Padding(0, 2, 0, 4);
            return label;
        }

        private static Button MakeButton(string text, Action action)
        {
            Button button = new Button();
            button.Text = text;
            button.AutoSize = true;
            button.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            button.MinimumSize = new Size(0, 34);
            button.Padding = new Padding(9, 3, 9, 3);
            button.Margin = new Padding(0, 3, 7, 3);
            button.BackColor = Color.FromArgb(244, 247, 252);
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderColor = Color.FromArgb(204, 214, 229);
            button.UseVisualStyleBackColor = false;
            button.Click += delegate { action(); };
            return button;
        }

        private static Dictionary<string, object> Empty() { return new Dictionary<string, object>(); }
        private static Dictionary<string, object> Obj(object value) { return value as Dictionary<string, object> ?? Empty(); }
        private static object Get(Dictionary<string, object> value, string key) { object result; return value != null && value.TryGetValue(key, out result) ? result : null; }
        private static string Str(Dictionary<string, object> value, string key, string fallback = "") { object result = Get(value, key); string text = result == null ? "" : Convert.ToString(result, CultureInfo.InvariantCulture); return String.IsNullOrEmpty(text) ? fallback : text; }
        private static bool Flag(Dictionary<string, object> value, string key) { return Get(value, key) is bool && (bool)Get(value, key); }
        private static long Number(Dictionary<string, object> value, string key, long fallback) { long result; return Int64.TryParse(Str(value, key), NumberStyles.Integer, CultureInfo.InvariantCulture, out result) ? result : fallback; }
        private static IEnumerable<object> Items(object value) { IEnumerable sequence = value as IEnumerable; if (sequence == null || value is string || value is IDictionary) return new object[0]; return sequence.Cast<object>(); }
        private static string Quote(string value) { return "\"" + value.Replace("\"", "\\\"") + "\""; }
        private new static string ProductName(string id) { return id == "codex-desktop" ? "Codex 桌面端" : id == "codex-cli" ? "Codex CLI" : id == "workbuddy" ? "WorkBuddy" : id; }
        private static string TaskName(string status) { return status == "running" ? "执行中，等待验证" : status == "succeeded" ? "完成且已核实" : status == "failed" ? "失败" : status; }
        private static string StatusName(string value)
        {
            switch (value)
            {
                case "unchecked": return "未检查";
                case "checking": return "检查中";
                case "manual": return "使用官方包归档";
                case "latest": return "已是最新";
                case "update-available": return "有可用更新";
                case "ignored": return "已忽略此版本";
                case "pinned": return "已固定当前版本";
                case "drift": return "实际版本偏离固定值";
                case "error": return "检查失败";
                default: return String.IsNullOrEmpty(value) ? "待读取" : value;
            }
        }
    }
}
