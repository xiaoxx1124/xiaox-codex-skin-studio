using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace HeiGe.WindowsManager
{
    public sealed partial class ManagerForm
    {
        internal int UiThemeCount { get { return skinWorkspace == null ? 0 : skinWorkspace.ThemeCount; } }
        internal int UiDecodedPreviewCount { get { return skinWorkspace == null ? 0 : skinWorkspace.DecodedPreviewCount; } }
        internal string UiSelectedPageName { get { return workspaceTabs.SelectedIndex == 1 ? "library" : workspaceTabs.SelectedIndex == 2 ? "updates" : workspaceTabs.SelectedIndex == 3 ? "about" : "studio"; } }
        internal string UiProduct { get { return skinProduct; } }
        internal string UiSkinRequestProduct { get { return Str(SkinParameters(Empty()), "product"); } }
        internal int UiLibraryItemCount { get { return communityWorkspace == null ? 0 : communityWorkspace.ItemCount; } }
        internal int UiLibraryDecodedPreviewCount { get { return communityWorkspace == null ? 0 : communityWorkspace.DecodedPreviewCount; } }
        internal string UiLastSkinApplyProduct { get { return smokeLastApplyProduct; } }
        internal string UiLastSkinApplyThemeId { get { return smokeLastApplyThemeId; } }
        internal string UiSelectedSkinThemeId { get { return skinWorkspace == null ? "" : skinWorkspace.SelectedThemeId; } }
        internal string UiActiveSkinThemeId { get { return skinWorkspace == null ? "" : skinWorkspace.ActiveThemeId; } }
        internal string UiSkinMode { get { return skinWorkspace == null ? "" : skinWorkspace.SkinMode; } }
        internal int UiConfirmationDialogCount { get { return ConfirmationDialogCountForSmoke; } }
        internal void SelectSmokePage(string name)
        {
            if (!smokeTest) throw new InvalidOperationException("仅隔离自检允许程序切换页面。");
            if (name != "studio" && name != "library" && name != "updates" && name != "about") throw new ArgumentException("未知工作室页面。");
            workspaceTabs.SelectedIndex = name == "library" ? 1 : name == "updates" ? 2 : name == "about" ? 3 : 0;
            PerformLayout();
        }

        internal void SelectSmokeProduct(string product)
        {
            if (!smokeTest) throw new InvalidOperationException("仅隔离自检允许程序切换目标。");
            ValidateSkinProduct(product);
            skinProduct = product;
            SynchronizeProductChoices();
            skinWorkspace.ResetProduct();
            skinWorkspace.RenderSmoke();
            communityWorkspace.ResetProduct();
            communityWorkspace.RenderSmoke();
            UpdateEnabled();
        }

        internal void SelectSmokeTheme(int index)
        {
            if (!smokeTest) throw new InvalidOperationException("仅隔离自检允许程序选择主题。");
            skinWorkspace.SelectSmokeTheme(index);
        }

        internal Task ApplySmokeThemeAsync()
        {
            if (!smokeTest) throw new InvalidOperationException("仅隔离自检允许程序应用主题。");
            return skinWorkspace.ClickApplyForSmokeAsync();
        }

        internal string SelectDifferentSmokeTheme()
        {
            if (!smokeTest) throw new InvalidOperationException("仅隔离自检允许程序选择主题。");
            return skinWorkspace.SelectDifferentSmokeTheme();
        }

        private string SkinProductName { get { return skinProduct == "workbuddy" ? "WorkBuddy" : "Codex"; } }
        private static void ValidateSkinProduct(string product)
        {
            if (product != "codex" && product != "workbuddy") throw new ArgumentException("请选择 Codex 或 WorkBuddy 皮肤目标。");
        }
        private Dictionary<string, object> SkinParameters(Dictionary<string, object> parameters)
        {
            return ProductParameters(skinProduct, parameters);
        }
        private static Dictionary<string, object> ProductParameters(string product, Dictionary<string, object> parameters)
        {
            ValidateSkinProduct(product);
            Dictionary<string, object> result = new Dictionary<string, object>(parameters);
            result["product"] = product;
            return result;
        }
        private bool StudioOperationBusy()
        {
            return changingSkinProduct || (skinWorkspace != null && skinWorkspace.Busy) || (communityWorkspace != null && communityWorkspace.Busy);
        }
        private static RadioButton MakeProductChoice(string name, bool selected)
        {
            RadioButton choice = new RadioButton();
            choice.Text = name;
            choice.Appearance = Appearance.Button;
            choice.AutoSize = true;
            choice.Padding = new Padding(11, 4, 11, 4);
            choice.Margin = new Padding(0, 0, 6, 0);
            choice.Checked = selected;
            choice.FlatStyle = FlatStyle.Flat;
            choice.FlatAppearance.BorderColor = Color.FromArgb(196, 207, 228);
            choice.FlatAppearance.CheckedBackColor = Color.FromArgb(219, 229, 255);
            choice.UseVisualStyleBackColor = false;
            return choice;
        }
        private void SynchronizeProductChoices()
        {
            synchronizingSkinProduct = true;
            try { codexSkinTarget.Checked = skinProduct == "codex"; workbuddySkinTarget.Checked = skinProduct == "workbuddy"; }
            finally { synchronizingSkinProduct = false; }
        }
        private async Task ChangeSkinProductAsync(string product)
        {
            if (product == skinProduct) return;
            if (closing || StudioOperationBusy() || InstallationRunning() || targetViews.Values.Any(delegate(TargetView view) { return view.Busy; })) { SynchronizeProductChoices(); return; }
            ValidateSkinProduct(product);
            changingSkinProduct = true;
            skinProduct = product;
            SynchronizeProductChoices();
            skinWorkspace.ResetProduct();
            communityWorkspace.ResetProduct();
            UpdateEnabled();
            try
            {
                if (smokeTest) { skinWorkspace.RenderSmoke(); communityWorkspace.RenderSmoke(); }
                else if (ready.Task.Status == TaskStatus.RanToCompletion && IsBridgeRunning()) await skinWorkspace.RefreshAsync(false);
            }
            finally { changingSkinProduct = false; UpdateEnabled(); }
        }

        private TabPage CreateAboutPage()
        {
            TabPage page = new TabPage("关于与帮助");
            page.BackColor = BackColor;
            page.Padding = new Padding(24);
            page.AutoScroll = true;
            TableLayoutPanel content = Stack();
            content.Dock = DockStyle.Top;
            Add(content, TextLabel("Xiaox Codex Skin Studio", 22F, true));
            Label version = TextLabel(BuildInfo.Version + "  ·  Windows x64  ·  HeiGe Codex Skin Studio 二次开发版", 10F, false);
            version.ForeColor = Color.FromArgb(90, 105, 128);
            Add(content, version);
            Add(content, AboutText("皮肤工作室", "选择 Codex 或 WorkBuddy 目标，浏览真实内置主题，上传图片创建个人主题并应用；也可以恢复原生界面、暂停或恢复本次皮肤。应用后可在目标应用顶部打开主题菜单；Codex 的完整主题中心还可调节透明度、可读性与背景布局。"));
            Add(content, AboutText("在线主题库", "在 EXE 内直接搜索 DreamSkin 主题库，按热门、最新或收藏排序。选中项优先加载固定缩略图，当前页其余卡片受控预取并写入本地缓存。预览不下载主题包；点击安装才下载并校验完整包，保存到所选目标的“我的主题”，“安装并应用”会继续应用到该目标。"));
            Add(content, AboutText("更新与版本", "为 Codex、WorkBuddy 及 Codex CLI 提供更新接管、手动检查、版本忽略与恢复提醒、固定版本、安装包归档和所选版本安装。各产品按实际安装渠道提供保护能力，界面会给出保护核验结果。"));
            Add(content, AboutText("Windows 支持范围", "本窗口让 Codex 和 WorkBuddy 共享已下载与个人主题，同时保持各自的皮肤状态、运行会话和固定入口独立。Codex 应用成功后创建桌面及开始菜单“Codex（保留皮肤）”入口；下次从该入口启动会恢复最近主题，无需打开工作室。可将该入口固定到任务栏。原生 Codex 入口不携带皮肤连接，仍按原生方式启动。工作室与后台均不会为换肤而自动退出当前 Codex；WorkBuddy 首次接管可能请求正常重启。"));
            Add(content, AboutText("WorkBuddy 固定主题", "首次应用如需调试端口，会请求正常重启；如果出现退出确认，请在 WorkBuddy 中处理后继续。应用成功后创建桌面及开始菜单“WorkBuddy（保留皮肤）”入口，下次从该入口启动即可恢复最近主题，无需打开工作室；独立隐藏守护也会在页面重载和 CDP 重连后补注入。"));
            Add(content, AboutText("上游致谢", "本项目基于 HeiGe Codex Skin Studio 二次开发，保留原有皮肤引擎、主题中心、图片主题和常驻流程。原项目作者、许可证及第三方素材归属见随包说明和许可证。Xiaox 为本次分支品牌。"));
            FlowLayoutPanel links = Row();
            links.Margin = new Padding(0, 15, 0, 0);
            links.Controls.Add(MakeButton("工作室使用说明", delegate { OpenStudioDocument(Path.Combine("docs", "xiaox-studio.md")); }));
            links.Controls.Add(MakeButton("更新与版本说明", delegate { OpenHelp(); }));
            links.Controls.Add(MakeButton("查看原项目说明", delegate { OpenStudioDocument("README.md"); }));
            links.Controls.Add(MakeButton("查看许可证", delegate { OpenStudioDocument("LICENSE"); }));
            Add(content, links);
            page.Controls.Add(content);
            return page;
        }

        private static Control AboutText(string title, string text)
        {
            TableLayoutPanel section = Stack();
            section.Dock = DockStyle.Top;
            section.Margin = new Padding(0, 17, 0, 0);
            Add(section, TextLabel(title, 11F, true));
            Label body = TextLabel(text, 10F, false);
            body.MaximumSize = new Size(900, 0);
            body.ForeColor = Color.FromArgb(83, 99, 122);
            body.Margin = new Padding(0, 4, 0, 0);
            Add(section, body);
            return section;
        }

        private void OpenStudioDocument(string relative)
        {
            string path = Path.Combine(payloadRoot, relative);
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(path) { UseShellExecute = true }); }
            catch (Exception error) { ShowError(new InvalidOperationException("工作室说明无法打开：" + path + Environment.NewLine + error.Message)); }
        }

        private sealed class SkinWorkspace : UserControl
        {
            private readonly ManagerForm owner;
            private readonly FlowLayoutPanel gallery;
            private readonly ComboBox filter;
            private readonly TextBox search;
            private readonly Label count;
            private readonly Label localStatus;
            private readonly Label themeTitle;
            private readonly Label themeMeta;
            private readonly Label previewNotice;
            private readonly Label selectionNote;
            private readonly Label fullCenterTitle;
            private readonly Label codexHint;
            private readonly ThemePicture preview;
            private readonly FlowLayoutPanel swatches;
            private readonly Button create;
            private readonly Button refresh;
            private readonly Button apply;
            private readonly Button delete;
            private readonly Button restore;
            private readonly Button pause;
            private readonly Button resume;
            private readonly Dictionary<string, Image> images = new Dictionary<string, Image>();
            private readonly Dictionary<string, string> previewDataUrls = new Dictionary<string, string>();
            private readonly List<Dictionary<string, object>> themes = new List<Dictionary<string, object>>();
            private readonly List<ThemeCard> cards = new List<ThemeCard>();
            private Dictionary<string, object> skinState = Empty();
            private Dictionary<string, object> selected;
            private bool busy;
            private bool available;
            private bool guideExpanded;
            public bool Busy { get { return busy; } }
            public int ThemeCount { get { return themes.Count; } }
            public int DecodedPreviewCount { get { return images.Count; } }
            public string SelectedThemeId { get { return selected == null ? "" : Str(selected, "id"); } }
            public string ActiveThemeId { get { return Str(skinState, "activeThemeId"); } }
            public string SkinMode { get { return Str(skinState, "mode"); } }

            public SkinWorkspace(ManagerForm owner)
            {
                this.owner = owner;
                Dock = DockStyle.Fill;
                BackColor = owner.BackColor;
                TableLayoutPanel root = new TableLayoutPanel();
                root.Dock = DockStyle.Fill;
                root.ColumnCount = 1;
                root.RowCount = 3;
                root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
                Controls.Add(root);
                FlowLayoutPanel heading = Row();
                heading.Margin = new Padding(0, 0, 0, 7);
                count = TextLabel("主题画廊", 14F, true);
                count.Margin = new Padding(0, 5, 14, 0);
                heading.Controls.Add(count);
                filter = new ComboBox();
                ConfigureComboDrawing(filter);
                filter.DropDownStyle = ComboBoxStyle.DropDownList;
                filter.Items.AddRange(new object[] { "全部主题", "内置主题", "我的主题" });
                filter.SelectedIndex = 0;
                filter.Width = 114;
                filter.Margin = new Padding(0, 5, 10, 3);
                filter.SelectedIndexChanged += delegate { RenderGallery(); };
                heading.Controls.Add(filter);
                Label searchLabel = TextLabel("搜索", 9F, false);
                searchLabel.Padding = new Padding(0, 7, 0, 0);
                searchLabel.Margin = new Padding(0, 2, 5, 0);
                heading.Controls.Add(searchLabel);
                search = new TextBox();
                search.Width = 132;
                search.Margin = new Padding(0, 5, 10, 3);
                search.AccessibleName = "按主题名称搜索";
                search.TextChanged += delegate { RenderGallery(); };
                heading.Controls.Add(search);
                create = MakeButton("＋ 上传图片 / 创建主题", async delegate { await CreateAsync(); });
                heading.Controls.Add(create);
                refresh = MakeButton("刷新主题", async delegate { await RefreshAsync(true); });
                heading.Controls.Add(refresh);
                root.Controls.Add(heading, 0, 0);
                localStatus = TextLabel("正在读取主题及本地皮肤状态…", 9F, false);
                localStatus.ForeColor = Color.FromArgb(82, 100, 123);
                localStatus.Margin = new Padding(0, 0, 0, 12);
                localStatus.MaximumSize = new Size(1050, 0);
                root.Controls.Add(localStatus, 0, 1);
                TableLayoutPanel body = new TableLayoutPanel();
                body.ColumnCount = 2;
                body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
                body.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 342));
                body.Dock = DockStyle.Fill;
                body.Margin = new Padding(0);
                body.RowCount = 1;
                body.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
                root.Controls.Add(body, 0, 2);
                gallery = new FlowLayoutPanel();
                gallery.Dock = DockStyle.Fill;
                gallery.AutoScroll = true;
                gallery.WrapContents = true;
                gallery.BackColor = Color.FromArgb(238, 242, 248);
                gallery.Padding = new Padding(3);
                gallery.Margin = new Padding(0, 0, 12, 0);
                gallery.Resize += delegate { ResizeCards(); };
                gallery.Scroll += delegate { LoadVisiblePreviews(); };
                body.Controls.Add(gallery, 0, 0);
                Panel detailsScroll = new Panel();
                detailsScroll.Dock = DockStyle.Fill;
                detailsScroll.AutoScroll = true;
                detailsScroll.BackColor = Color.White;
                detailsScroll.Padding = new Padding(15, 10, 15, 12);
                detailsScroll.Margin = new Padding(0);
                body.Controls.Add(detailsScroll, 1, 0);
                TableLayoutPanel details = Stack();
                details.Dock = DockStyle.Top;
                details.BackColor = Color.White;
                detailsScroll.Controls.Add(details);
                themeTitle = TextLabel("选择喜欢的主题", 16F, true);
                themeTitle.MaximumSize = new Size(300, 0);
                Add(details, themeTitle);
                themeMeta = TextLabel("选择左侧卡片，查看图片与配色", 9F, false);
                themeMeta.ForeColor = Color.FromArgb(98, 112, 135);
                themeMeta.Margin = new Padding(0, 2, 0, 10);
                Add(details, themeMeta);
                preview = new ThemePicture();
                preview.Size = new Size(306, 150);
                preview.Dock = DockStyle.Fill;
                preview.Margin = new Padding(0, 0, 0, 7);
                Add(details, preview);
                previewNotice = TextLabel("", 9F, false);
                previewNotice.MaximumSize = new Size(298, 0);
                previewNotice.ForeColor = Color.FromArgb(111, 86, 46);
                previewNotice.Visible = false;
                Add(details, previewNotice);
                swatches = Row();
                swatches.Margin = new Padding(0, 3, 0, 8);
                Add(details, swatches);
                selectionNote = TextLabel("点击应用后在 Codex 中生效。", 9F, false);
                selectionNote.MaximumSize = new Size(298, 0);
                selectionNote.ForeColor = Color.FromArgb(86, 104, 129);
                selectionNote.Margin = new Padding(0, 2, 0, 8);
                Add(details, selectionNote);
                apply = MakeButton("应用并打开 Codex", delegate { ApplyButtonClick(); });
                apply.BackColor = Color.FromArgb(52, 83, 216);
                apply.ForeColor = Color.White;
                apply.FlatAppearance.BorderColor = Color.FromArgb(52, 83, 216);
                apply.Dock = DockStyle.Fill;
                apply.MinimumSize = new Size(0, 41);
                apply.Margin = new Padding(0, 1, 0, 8);
                Add(details, apply);
                delete = MakeButton("删除已下载主题", async delegate
                {
                    if (selected == null || Str(selected, "origin") != "user" || busy) return;
                    string name = Str(selected, "name", Str(selected, "id"));
                    if (!owner.ConfirmAction(this, "确定删除主题“" + name + "”吗？\r\n\r\n会从 Codex 和 WorkBuddy 的共享“我的主题”中删除这份图片和配置，不影响内置主题。若任一产品正在使用，会先恢复对应原生界面再删除。", "确认删除已下载主题")) return;
                    await RunAsync("删除主题“" + name + "”", "skin-delete", new Dictionary<string, object> { { "themeId", Str(selected, "id") } });
                });
                delete.ForeColor = Color.FromArgb(167, 67, 48);
                delete.Dock = DockStyle.Fill;
                delete.MinimumSize = new Size(0, 34);
                delete.Margin = new Padding(0, 0, 0, 8);
                Add(details, delete);
                FlowLayoutPanel nativeActions = Row();
                restore = MakeButton("恢复原生界面", async delegate { await RunAsync("恢复原生界面", "skin-restore", Empty()); });
                nativeActions.Controls.Add(restore);
                pause = MakeButton("暂停本次皮肤", async delegate { await RunAsync("暂停本次皮肤", "skin-pause", Empty()); });
                nativeActions.Controls.Add(pause);
                resume = MakeButton("恢复本次皮肤", async delegate { await RunAsync("恢复本次皮肤", "skin-resume", Empty()); });
                nativeActions.Controls.Add(resume);
                foreach (Button button in new Button[] { restore, pause, resume })
                {
                    button.Font = new Font("Microsoft YaHei UI", 9F);
                    button.Padding = new Padding(6, 2, 6, 2);
                    button.MinimumSize = new Size(0, 31);
                }
                Add(details, nativeActions);
                fullCenterTitle = TextLabel("继续在 Codex 里创作", 11F, true);
                fullCenterTitle.Margin = new Padding(0, 14, 0, 5);
                Add(details, fullCenterTitle);
                codexHint = TextLabel("应用后会创建桌面及开始菜单“" + owner.SkinProductName + "（保留皮肤）”入口。下次从该入口打开会恢复最近主题，无需管理器；点击 " + owner.SkinProductName + " 顶部“主题”继续调节。", 9F, false);
                codexHint.MaximumSize = new Size(298, 0);
                codexHint.ForeColor = Color.FromArgb(83, 103, 131);
                Add(details, codexHint);
                Button guide = MakeButton("主题中心使用指引", delegate { ShowThemeCenterGuide(); });
                guide.Margin = new Padding(0, 8, 0, 0);
                Add(details, guide);
                UpdateEnabled(false);
            }

            private void ShowThemeCenterGuide()
            {
                codexHint.Text = "在本窗口选择主题并点击“应用并打开 " + owner.SkinProductName + "”。随后点击 " + owner.SkinProductName
                    + " 顶部的“主题”，可继续调整透明度、文字可读性与背景位置，或导入 / 管理社区主题。"
                    + (owner.skinProduct == "codex" ? "下次可从桌面或开始菜单“Codex（保留皮肤）”启动并恢复最近主题，无需打开管理器。若当前 Codex 没有主题连接，请在工作完成后手动完全退出 Codex，再回来点击应用；不会自动退出当前 Codex。"
                        : "首次应用可能请求正常重启 WorkBuddy；应用成功后会创建桌面及开始菜单“WorkBuddy（保留皮肤）”入口，下次从该入口启动即可恢复最近主题。独立隐藏守护会在页面重载和 CDP 重连后补注入。");
                codexHint.ForeColor = Color.FromArgb(37, 84, 135);
                fullCenterTitle.Text = "使用指引 · 已展开";
                guideExpanded = true;
                owner.Log("已在皮肤页展开主题中心使用指引。");
            }

            public async Task RefreshAsync(bool report)
            {
                if (busy || owner.closing || owner.smokeTest) return;
                busy = true;
                owner.UpdateEnabled();
                try
                {
                    Render(await owner.SendAsync("skin-list", owner.SkinParameters(Empty())));
                    if (report) owner.Log(owner.SkinProductName + " 主题画廊已刷新；只读取该目标的本地主题和保存状态。");
                }
                catch (Exception error)
                {
                    localStatus.Text = "主题读取失败：" + error.Message;
                localStatus.ForeColor = Color.FromArgb(167, 67, 48);
                    owner.ShowError(error);
                }
                finally { busy = false; owner.UpdateEnabled(); }
            }

            private async Task CreateAsync()
            {
                if (!available || busy || owner.smokeTest) return;
                using (OpenFileDialog picker = new OpenFileDialog())
                {
                    picker.Title = "选择主题背景图片";
                    picker.Filter = "背景图片（PNG / JPEG / WebP）|*.png;*.jpg;*.jpeg;*.webp";
                    picker.CheckFileExists = true;
                    picker.Multiselect = false;
                    if (picker.ShowDialog(owner) != DialogResult.OK) return;
                    string name = PromptThemeName(owner, Path.GetFileNameWithoutExtension(picker.FileName));
                    if (name == null) return;
                    await RunAsync("创建我的主题", "skin-create", new Dictionary<string, object> { { "path", picker.FileName }, { "name", name } });
                }
            }

            private async Task ApplyAsync()
            {
                if (selected == null || !available || busy || (owner.smokeTest && !owner.smokeBridgeStarted)) return;
                await RunAsync("应用主题“" + Str(selected, "name") + "”", "skin-apply", new Dictionary<string, object> { { "themeId", Str(selected, "id") } });
            }

            private void ApplyButtonClick()
            {
                Task task = ApplyAsync();
                if (owner.smokeTest) owner.TrackSmokeApply(task);
            }

            public void SelectSmokeTheme(int index)
            {
                if (!owner.smokeTest || index < 0 || index >= themes.Count) throw new ArgumentOutOfRangeException("index");
                Select(themes[index]);
            }

            public string SelectDifferentSmokeTheme()
            {
                if (!owner.smokeTest) throw new InvalidOperationException("仅隔离自检允许程序选择主题。");
                string initialId = SelectedThemeId;
                Dictionary<string, object> next = themes.FirstOrDefault(delegate(Dictionary<string, object> theme) { return Str(theme, "id") != initialId; });
                if (next == null) throw new InvalidOperationException("没有可用于自检的非默认主题。");
                Select(next);
                if (SelectedThemeId == initialId) throw new InvalidOperationException("自检未能选择非默认主题。");
                return SelectedThemeId;
            }

            public Task ClickApplyForSmokeAsync()
            {
                if (!owner.smokeTest || !owner.smokeBridgeStarted) throw new InvalidOperationException("自检应用桥接未初始化。");
                if (!apply.Enabled) throw new InvalidOperationException("自检应用按钮不可用。");
                owner.smokeApplyTask = null;
                apply.PerformClick();
                return owner.GetSmokeApplyTask();
            }

            public bool HasSmokeTheme(string themeId)
            {
                return owner.smokeTest && themes.Any(delegate(Dictionary<string, object> theme) { return Str(theme, "id") == themeId; });
            }

            public Dictionary<string, object> BuildSmokeResponse(string product, string activeThemeId)
            {
                if (!owner.smokeTest) throw new InvalidOperationException("离线状态仅用于隔离自检。");
                List<object> items = new List<object>();
                foreach (Dictionary<string, object> theme in themes)
                {
                    Dictionary<string, object> item = new Dictionary<string, object>(theme);
                    string dataUrl;
                    if (previewDataUrls.TryGetValue(Str(theme, "id"), out dataUrl))
                    {
                        item["previewDataUrl"] = dataUrl;
                    }
                    else
                    {
                        Image image;
                        if (images.TryGetValue(Str(theme, "id"), out image))
                        {
                            using (MemoryStream stream = new MemoryStream())
                            {
                                image.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
                                item["previewDataUrl"] = "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
                            }
                        }
                    }
                    items.Add(item);
                }
                bool active = !String.IsNullOrEmpty(activeThemeId);
                Dictionary<string, object> state = new Dictionary<string, object> {
                    { "initialized", active }, { "persistenceEnabled", false }, { "mode", active ? "active" : "unknown" },
                    { "selectedThemeId", active ? activeThemeId : null }, { "activeThemeId", active ? activeThemeId : null },
                    { "product", product }
                };
                return new Dictionary<string, object> { { "themes", items.ToArray() }, { "state", state } };
            }

            private async Task RunAsync(string description, string action, Dictionary<string, object> parameters)
            {
                if (!available || busy || owner.closing || (owner.smokeTest && (action != "skin-apply" || !owner.smokeBridgeStarted))) return;
                string product = owner.skinProduct;
                string productName = owner.SkinProductName;
                string requestedThemeId = action == "skin-apply" ? Str(parameters, "themeId") : "";
                string operationWarning = "";
                busy = true;
                localStatus.Text = owner.smokeTest ? productName + "：自检内存桥接验证“" + requestedThemeId + "”，不会启动目标应用。"
                    : productName + "：" + description + "…" + (action == "skin-create" ? "仅保存主题，创建后可自行应用。"
                        : product == "codex" ? "不会退出或重启正在运行的 Codex；已关闭时可启动，请等待皮肤流程完成。"
                        : "可能启动或重新启动 " + productName + "，请等待皮肤流程完成。");
                owner.UpdateEnabled();
                owner.Log(productName + "：" + description + "…");
                try
                {
                    Exception failure = null;
                    Task<object> operation = owner.SendAsync(action, ProductParameters(product, parameters));
                    Dictionary<string, object> result = Empty();
                    try { result = Obj(await operation); }
                    catch (Exception error)
                    {
                        failure = error;
                        string failureMessage = productName + (action == "skin-apply" ? " 未应用：" : " 操作未完成：") + failure.Message;
                        localStatus.Text = failureMessage;
                        localStatus.ForeColor = Color.FromArgb(167, 67, 48);
                        owner.ShowError(new InvalidOperationException(failureMessage));
                    }
                    try
                    {
                        if (failure != null)
                        {
                            try { Render(await owner.SendAsync("skin-list", ProductParameters(product, Empty()))); }
                            catch { }
                        }
                        else
                        {
                            if (action == "skin-apply" && (Str(result, "themeId") != requestedThemeId || Str(result, "mode") != "active"))
                            {
                                throw new InvalidDataException("应用结果未确认所选主题：" + requestedThemeId);
                            }
                            string createdId = Str(result, "themeId");
                            bool galleryRefreshed = true;
                            try { Render(await owner.SendAsync("skin-list", ProductParameters(product, Empty()))); }
                            catch (Exception refreshError)
                            {
                                galleryRefreshed = false;
                                operationWarning = productName + " 操作已完成，但状态刷新失败：" + refreshError.Message;
                                localStatus.Text = operationWarning;
                                localStatus.ForeColor = Color.FromArgb(167, 67, 48);
                                owner.ShowError(new IOException(operationWarning));
                            }
                            if (action == "skin-apply" && galleryRefreshed)
                            {
                                string selectedId = Str(skinState, "selectedThemeId");
                                string activeId = Str(skinState, "activeThemeId");
                                string mode = Str(skinState, "mode");
                                if (selectedId != requestedThemeId || activeId != requestedThemeId || mode != "active")
                                {
                                    throw new InvalidDataException("运行中的 " + productName + " 未确认主题“" + requestedThemeId + "”（当前：" + selectedId + " / " + activeId + " / " + mode + "）。");
                                }
                                localStatus.Text = productName + " 已确认应用主题：" + requestedThemeId + "。";
                                object launcherValue;
                                if (result.TryGetValue("reopenLauncher", out launcherValue))
                                {
                                    Dictionary<string, object> launcher = Obj(launcherValue);
                                    string launcherError = Str(launcher, "error");
                                    if (!String.IsNullOrEmpty(launcherError))
                                    {
                                        operationWarning = productName + " 当前皮肤已生效，但重开恢复入口配置未完成：" + launcherError;
                                        localStatus.Text += " " + launcherError;
                                        owner.Log(operationWarning, true);
                                    }
                                    else if (Flag(launcher, "installed"))
                                    {
                                        localStatus.Text += " 下次用桌面或开始菜单“" + productName + "（保留皮肤）”打开，无需管理器。";
                                        owner.Log("已配置桌面和开始菜单“" + productName + "（保留皮肤）”入口；关闭工作室后也可恢复最近主题。可将此入口固定到任务栏。");
                                    }
                                }
                            }
                            if (action == "skin-restore")
                            {
                                object launcherValue;
                                if (result.TryGetValue("reopenLauncher", out launcherValue))
                                {
                                    string launcherError = Str(Obj(launcherValue), "error");
                                    if (!String.IsNullOrEmpty(launcherError))
                                    {
                                        operationWarning = productName + " 原生界面已恢复，但重开恢复入口配置未完成：" + launcherError;
                                        localStatus.Text += " " + launcherError;
                                        owner.Log(operationWarning, true);
                                    }
                                }
                            }
                            if (action == "skin-create" && !String.IsNullOrEmpty(createdId))
                            {
                                filter.SelectedIndex = 2;
                                search.Clear();
                                Dictionary<string, object> createdTheme = themes.FirstOrDefault(delegate(Dictionary<string, object> item) { return Str(item, "id") == createdId; });
                                if (createdTheme != null) Select(createdTheme);
                            }
                        }
                    }
                    catch (Exception error)
                    {
                        failure = error;
                        string failureMessage = productName + (action == "skin-apply" ? " 未应用：" : " 操作未完成：") + error.Message;
                        localStatus.Text = failureMessage;
                        localStatus.ForeColor = Color.FromArgb(167, 67, 48);
                        owner.ShowError(new InvalidOperationException(failureMessage));
                    }
                    if (failure == null)
                    {
                        string message = productName + "：" + description + "完成。" + (action == "skin-create" ? "图片主题已保存，尚未应用。" : "");
                        localStatus.ForeColor = Color.FromArgb(22, 121, 83);
                        owner.Log(message);
                        owner.SetOperationStatus(String.IsNullOrEmpty(operationWarning) ? message : operationWarning, !String.IsNullOrEmpty(operationWarning));
                    }
                }
                finally { busy = false; owner.UpdateEnabled(); }
            }

            public void UpdateEnabled(bool value)
            {
                available = value && (!owner.smokeTest || owner.smokeBridgeStarted);
                create.Enabled = available && !owner.smokeTest && !busy;
                refresh.Enabled = available && !owner.smokeTest && !busy;
                apply.Enabled = available && !busy && selected != null;
                delete.Enabled = available && !owner.smokeTest && !busy && selected != null && Str(selected, "origin") == "user";
                delete.Text = selected != null && Str(selected, "origin") == "user" ? "删除已下载主题" : "内置主题不可删除";
                restore.Enabled = available && !owner.smokeTest && !busy;
                string mode = Str(skinState, "mode", "unknown");
                pause.Enabled = available && !owner.smokeTest && !busy && mode == "active";
                resume.Enabled = available && !owner.smokeTest && !busy && mode == "paused";
                apply.Text = busy ? "正在处理，请稍候…" : "应用并打开 " + owner.SkinProductName;
                if (!guideExpanded)
                {
                    fullCenterTitle.Text = "继续在 " + owner.SkinProductName + " 里创作";
                    codexHint.Text = owner.skinProduct == "workbuddy" ? "应用时会请求正常重启 WorkBuddy；有退出确认请在客户端处理。应用后会创建桌面及开始菜单“WorkBuddy（保留皮肤）”入口，下次从该入口打开即可恢复最近主题；独立守护也会在页面重载后补注入。" : "应用后会创建桌面及开始菜单“Codex（保留皮肤）”。下次从该入口打开会自动恢复最近主题，无需管理器；可固定到任务栏。原生 Codex 入口仍按原生方式启动。不会自动退出当前 Codex。";
                }
            }

            private void Render(object value)
            {
                localStatus.ForeColor = Color.FromArgb(82, 100, 123);
                Dictionary<string, object> response = Obj(value);
                if (Get(response, "themes") == null) throw new InvalidDataException("主题目录响应不完整。");
                string selectedId = selected == null ? "" : Str(selected, "id");
                preview.SetImage(null, Empty());
                foreach (Control control in gallery.Controls.Cast<Control>().ToArray()) control.Dispose();
                gallery.Controls.Clear();
                cards.Clear();
                foreach (Image image in images.Values) image.Dispose();
                images.Clear();
                previewDataUrls.Clear();
                themes.Clear();
                skinState = Obj(Get(response, "state"));
                foreach (object item in Items(Get(response, "themes")))
                {
                    Dictionary<string, object> theme = Obj(item);
                    if (String.IsNullOrEmpty(Str(theme, "id"))) continue;
                    themes.Add(theme);
                    string dataUrl = Str(theme, "previewDataUrl");
                    if (!String.IsNullOrEmpty(dataUrl)) previewDataUrls[Str(theme, "id")] = dataUrl;
                    theme.Remove("previewDataUrl");
                }
                RenderGallery();
                Dictionary<string, object> next = themes.FirstOrDefault(delegate(Dictionary<string, object> item) { return Str(item, "id") == selectedId; });
                if (next == null)
                {
                    string active = Str(skinState, "selectedThemeId");
                    next = themes.FirstOrDefault(delegate(Dictionary<string, object> item) { return Str(item, "id") == active; });
                }
                if (next == null) next = themes.FirstOrDefault(delegate(Dictionary<string, object> item) { return Str(item, "name").StartsWith("Miku", StringComparison.OrdinalIgnoreCase); }) ?? themes.FirstOrDefault();
                Select(next);
                string mode = Str(skinState, "mode", "unknown");
                string status = !Flag(skinState, "initialized") ? "尚未应用皮肤" : mode == "paused" ? "本次皮肤已暂停" : mode == "active" ? "本次皮肤已应用" : "尚未核验运行中的 " + owner.SkinProductName;
                string persistence = Flag(skinState, "persistenceEnabled") ? "常驻开启" : "常驻关闭";
                string continuation = owner.skinProduct == "workbuddy" ? "独立守护固定主题 · 重开恢复请用“WorkBuddy（保留皮肤）”入口" : persistence + " · 重开恢复请用“Codex（保留皮肤）”入口";
                localStatus.Text = owner.smokeTest ? owner.SkinProductName + " 自检画廊 · " + themes.Count + " 个真实内置主题 · 本地状态为固定样例，所有应用操作已禁用" : owner.SkinProductName + " 本地记录：" + status + "  ·  " + continuation;
                owner.UpdateEnabled();
            }

            private void RenderGallery()
            {
                if (gallery == null || filter == null || search == null) return;
                gallery.SuspendLayout();
                foreach (Control control in gallery.Controls.Cast<Control>().ToArray()) control.Dispose();
                gallery.Controls.Clear();
                cards.Clear();
                string query = search.Text.Trim();
                IEnumerable<Dictionary<string, object>> visible = themes.Where(delegate(Dictionary<string, object> item)
                {
                    bool user = Str(item, "origin") == "user";
                    return (filter.SelectedIndex != 1 || !user) && (filter.SelectedIndex != 2 || user) && (query.Length == 0 || Str(item, "name").IndexOf(query, StringComparison.CurrentCultureIgnoreCase) >= 0);
                });
                foreach (Dictionary<string, object> theme in visible)
                {
                    ThemeCard card = new ThemeCard(theme, delegate { Select(theme); });
                    cards.Add(card);
                    gallery.Controls.Add(card);
                    card.SetSelected(selected != null && Str(selected, "id") == Str(theme, "id"));
                }
                count.Text = "主题画廊 · " + themes.Count;
                if (cards.Count == 0)
                {
                    Label empty = TextLabel(filter.SelectedIndex == 2 ? "还没有我的主题\r\n上传一张图片，创建你的第一款主题。" : "没有匹配的主题，请尝试其他名称。", 11F, false);
                    empty.Margin = new Padding(20, 25, 10, 10);
                    empty.ForeColor = Color.FromArgb(97, 112, 136);
                    gallery.Controls.Add(empty);
                }
                ResizeCards();
                gallery.ResumeLayout(true);
                LoadVisiblePreviews();
            }

            private void ResizeCards()
            {
                if (gallery == null || cards.Count == 0) return;
                int width = Math.Max(160, gallery.ClientSize.Width - SystemInformation.VerticalScrollBarWidth - 10);
                int columns = Math.Max(1, width / 205);
                int cardWidth = Math.Max(170, (width - columns * 10) / columns);
                foreach (ThemeCard card in cards) card.Width = cardWidth;
                LoadVisiblePreviews();
            }

            private Image PreviewImage(Dictionary<string, object> theme)
            {
                string id = Str(theme, "id");
                Image image;
                if (images.TryGetValue(id, out image)) return image;
                string dataUrl;
                if (!previewDataUrls.TryGetValue(id, out dataUrl) || String.IsNullOrEmpty(dataUrl)) return null;
                image = DecodePreview(dataUrl);
                if (image != null) images[id] = image;
                else theme["previewUnavailable"] = true;
                return image;
            }

            private void LoadVisiblePreviews()
            {
                if (gallery == null || cards.Count == 0 || gallery.IsDisposed) return;
                Rectangle viewport = gallery.ClientRectangle;
                viewport.Inflate(0, 140);
                foreach (ThemeCard card in cards)
                {
                    if (!card.PreviewLoaded && viewport.IntersectsWith(card.Bounds))
                        card.SetPreview(PreviewImage(card.Theme));
                }
            }

            private void Select(Dictionary<string, object> theme)
            {
                selected = theme;
                foreach (ThemeCard card in cards) card.SetSelected(theme != null && Str(card.Theme, "id") == Str(theme, "id"));
                foreach (Control control in swatches.Controls.Cast<Control>().ToArray()) control.Dispose();
                swatches.Controls.Clear();
                if (theme == null)
                {
                    themeTitle.Text = "还没有主题";
                    themeMeta.Text = "上传一张图片，开始你的主题";
                    preview.SetImage(null, Empty());
                    previewNotice.Text = "";
                    previewNotice.Visible = false;
                    owner.UpdateEnabled();
                    return;
                }
                themeTitle.Text = Str(theme, "name", Str(theme, "id"));
                string appearance = Str(theme, "appearance");
                themeMeta.Text = (Str(theme, "origin") == "user" ? "我的主题" : "内置主题") + "  ·  " + (appearance == "dark" ? "深色" : appearance == "light" ? "浅色" : "跟随系统");
                Image image = PreviewImage(theme);
                preview.SetImage(image, theme);
                previewNotice.Text = image != null ? "" : Flag(theme, "previewUnavailable") ? "WebP 主题已保存，可在 " + owner.SkinProductName + " 主题中心完整预览。" : "此主题暂无可显示的预览；主题文件仍可应用。";
                previewNotice.Visible = !String.IsNullOrEmpty(previewNotice.Text);
                Dictionary<string, object> colors = Obj(Get(theme, "colors"));
                foreach (string key in new string[] { "accent", "secondary", "surface", "text" })
                {
                    Panel dot = new Panel();
                    dot.Size = new Size(27, 18);
                    dot.Margin = new Padding(0, 2, 7, 2);
                    dot.BorderStyle = BorderStyle.FixedSingle;
                    dot.BackColor = ParseColor(Str(colors, key), Color.FromArgb(225, 231, 241));
                    dot.AccessibleName = key + " " + Str(colors, key);
                    swatches.Controls.Add(dot);
                }
                selectionNote.Text = Str(skinState, "selectedThemeId") == Str(theme, "id") ? "已保存为当前主题，以 " + owner.SkinProductName + " 实际界面为准。" : "点击应用后在 " + owner.SkinProductName + " 中生效。";
                owner.UpdateEnabled();
            }

            public void RenderSmoke()
            {
                localStatus.ForeColor = Color.FromArgb(82, 100, 123);
                List<object> fixtures = new List<object>();
                string themesRoot = Path.Combine(owner.payloadRoot, "themes");
                foreach (string directory in Directory.GetDirectories(themesRoot).OrderBy(delegate(string path) { return path; }, StringComparer.OrdinalIgnoreCase))
                {
                    string metadata = Path.Combine(directory, "theme.json");
                    if (!File.Exists(metadata)) continue;
                    Dictionary<string, object> theme = Obj(owner.json.DeserializeObject(File.ReadAllText(metadata, System.Text.Encoding.UTF8)));
                    string id = Str(theme, "id");
                    if (String.IsNullOrEmpty(id) || id.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || id == "." || id == "..") throw new InvalidDataException("随包内置主题 ID 无效。");
                    string previewPath = Path.Combine(owner.payloadRoot, "assets", "windows-previews", id + ".png");
                    if (!File.Exists(previewPath)) throw new InvalidDataException("内置主题缺少 Windows 预览：" + id);
                    theme["origin"] = "bundled";
                    theme["previewDataUrl"] = "data:image/png;base64," + Convert.ToBase64String(File.ReadAllBytes(previewPath));
                    fixtures.Add(theme);
                }
                Render(new Dictionary<string, object> { { "themes", fixtures.ToArray() }, { "state", new Dictionary<string, object> { { "initialized", false }, { "persistenceEnabled", false }, { "mode", "unknown" } } } });
                if (previewDataUrls.Count != ThemeCount || ThemeCount == 0 || DecodedPreviewCount < 1) throw new InvalidDataException("内置主题预览未完成可视区域懒加载。");
                foreach (string dataUrl in previewDataUrls.Values)
                {
                    using (Image image = DecodePreview(dataUrl))
                    {
                        if (image == null) throw new InvalidDataException("内置主题预览无法解码。");
                    }
                }
            }

            public void ResetProduct()
            {
                selected = null;
                guideExpanded = false;
                filter.SelectedIndex = 0;
                search.Clear();
                Render(new Dictionary<string, object> { { "themes", new object[0] }, { "state", Empty() } });
                localStatus.Text = "已切换为 " + owner.SkinProductName + "；正在等待读取该目标的本地主题与皮肤状态。";
            }

            public void RenderInstalled(object response, string preferredId)
            {
                Render(response);
                filter.SelectedIndex = 2;
                search.Clear();
                Dictionary<string, object> theme = themes.FirstOrDefault(delegate(Dictionary<string, object> item) { return Str(item, "id") == preferredId; });
                if (theme != null) Select(theme);
            }

            public static Image DecodePreview(string dataUrl)
            {
                try
                {
                    int comma = dataUrl.IndexOf(',');
                    if (!dataUrl.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) || comma < 0 || comma > 80 || dataUrl.Length > 24 * 1024 * 1024) return null;
                    byte[] bytes = Convert.FromBase64String(dataUrl.Substring(comma + 1));
                    using (MemoryStream stream = new MemoryStream(bytes))
                    using (Image image = Image.FromStream(stream, true, true))
                    {
                        double scale = Math.Min(1D, 960D / Math.Max(image.Width, image.Height));
                        using (Bitmap thumbnail = new Bitmap(Math.Max(1, (int)(image.Width * scale)), Math.Max(1, (int)(image.Height * scale))))
                        using (Graphics graphics = Graphics.FromImage(thumbnail))
                        {
                            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                            graphics.DrawImage(image, new Rectangle(0, 0, thumbnail.Width, thumbnail.Height));
                            return new Bitmap(thumbnail);
                        }
                    }
                }
                catch { return null; }
            }

            protected override void Dispose(bool disposing)
            {
                if (disposing)
                {
                    preview.SetImage(null, Empty());
                    foreach (Image image in images.Values) image.Dispose();
                    images.Clear();
                }
                base.Dispose(disposing);
            }
        }

        private static Color ParseColor(string text, Color fallback)
        {
            try { return String.IsNullOrEmpty(text) ? fallback : ColorTranslator.FromHtml(text); } catch { return fallback; }
        }

        private static void ConfigureComboDrawing(ComboBox combo)
        {
            combo.DrawMode = DrawMode.OwnerDrawFixed;
            combo.DrawItem += delegate(object sender, DrawItemEventArgs args)
            {
                args.DrawBackground();
                int index = args.Index >= 0 ? args.Index : combo.SelectedIndex;
                string text = index >= 0 && index < combo.Items.Count ? Convert.ToString(combo.Items[index]) : combo.Text;
                Color color = !combo.Enabled ? Color.FromArgb(104, 115, 134) : (args.State & DrawItemState.Selected) != 0 ? SystemColors.HighlightText : combo.ForeColor;
                TextRenderer.DrawText(args.Graphics, text, combo.Font, new Rectangle(args.Bounds.X + 3, args.Bounds.Y, Math.Max(0, args.Bounds.Width - 5), args.Bounds.Height), color, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                args.DrawFocusRectangle();
            };
        }

        private static string PromptThemeName(IWin32Window owner, string initial)
        {
            using (Form prompt = new Form())
            {
                prompt.Text = "创建我的主题";
                prompt.Font = new Font("Microsoft YaHei UI", 10F);
                prompt.FormBorderStyle = FormBorderStyle.FixedDialog;
                prompt.StartPosition = FormStartPosition.CenterParent;
                prompt.ClientSize = new Size(490, 185);
                prompt.MaximizeBox = false;
                prompt.MinimizeBox = false;
                Label instruction = new Label();
                instruction.Text = "给这张图片取一个主题名。创建后可在“我的主题”预览并应用。";
                instruction.SetBounds(18, 17, 455, 42);
                prompt.Controls.Add(instruction);
                Label validation = new Label();
                validation.Text = "";
                validation.SetBounds(18, 103, 454, 18);
                validation.ForeColor = Color.FromArgb(167, 67, 48);
                prompt.Controls.Add(validation);
                TextBox name = new TextBox();
                name.MaxLength = 80;
                name.Text = initial.Length > 80 ? initial.Substring(0, 80) : initial;
                name.SetBounds(18, 66, 454, 30);
                prompt.Controls.Add(name);
                Button ok = new Button();
                ok.Text = "创建主题";
                ok.SetBounds(248, 123, 110, 34);
                ok.Click += delegate
                {
                    if (String.IsNullOrWhiteSpace(name.Text))
                    {
                        validation.Text = "请填写主题名。";
                        name.Focus();
                        return;
                    }
                    prompt.DialogResult = DialogResult.OK;
                };
                prompt.Controls.Add(ok);
                Button cancel = new Button();
                cancel.Text = "取消";
                cancel.DialogResult = DialogResult.Cancel;
                cancel.SetBounds(368, 123, 104, 34);
                prompt.Controls.Add(cancel);
                prompt.AcceptButton = ok;
                prompt.CancelButton = cancel;
                return prompt.ShowDialog(owner) == DialogResult.OK ? name.Text.Trim() : null;
            }
        }

        private sealed class ThemeCard : Panel
        {
            public readonly Dictionary<string, object> Theme;
            private readonly ThemePicture picture;
            private bool selected;
            private bool previewLoaded;
            public bool PreviewLoaded { get { return previewLoaded; } }
            public ThemeCard(Dictionary<string, object> theme, Action select)
            {
                Theme = theme;
                Size = new Size(210, 172);
                Margin = new Padding(3, 3, 7, 7);
                Padding = new Padding(3);
                BackColor = Color.White;
                Cursor = Cursors.Hand;
                DoubleBuffered = true;
                picture = new ThemePicture();
                picture.Dock = DockStyle.Top;
                picture.Height = 116;
                picture.SetPlaceholder(theme, "缩略图加载中");
                picture.Cursor = Cursors.Hand;
                picture.Click += delegate { select(); };
                Controls.Add(picture);
                Label name = TextLabel(Str(theme, "name", Str(theme, "id")), 9.5F, true);
                name.AutoSize = false;
                name.AutoEllipsis = true;
                name.SetBounds(10, 124, Width - 20, 23);
                name.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
                name.Click += delegate { select(); };
                Controls.Add(name);
                Label origin = TextLabel(Str(theme, "origin") == "user" ? "我的主题" : "内置主题", 8F, false);
                origin.ForeColor = Color.FromArgb(109, 123, 145);
                origin.SetBounds(10, 147, 160, 18);
                origin.Click += delegate { select(); };
                Controls.Add(origin);
                Click += delegate { select(); };
            }
            public void SetPreview(Image image)
            {
                previewLoaded = true;
                if (image == null) picture.SetPlaceholder(Theme, "预览暂不可用");
                else picture.SetImage(image, Theme);
            }
            public void SetSelected(bool value)
            {
                selected = value;
                BackColor = value ? Color.FromArgb(232, 237, 255) : Color.White;
                Invalidate();
            }
            protected override void OnPaint(PaintEventArgs args)
            {
                base.OnPaint(args);
                using (Pen pen = new Pen(selected ? Color.FromArgb(72, 100, 221) : Color.FromArgb(218, 225, 237), selected ? 2F : 1F))
                    args.Graphics.DrawRectangle(pen, 1, 1, Width - 3, Height - 3);
            }
        }

        private sealed class ThemePicture : Control
        {
            public string EmptyText = "主题图片\n选择左侧主题进行预览";
            private Image image;
            private bool hasPlaceholder;
            private Color placeholderStart = Color.Empty;
            private Color placeholderEnd = Color.Empty;
            private Color placeholderText = Color.FromArgb(111, 129, 155);
            private float focusX = 50;
            private float focusY = 50;
            private float zoom = 1;
            public ThemePicture()
            {
                SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
                BackColor = Color.FromArgb(226, 233, 244);
            }
            public void SetImage(Image value, Dictionary<string, object> theme)
            {
                image = value;
                if (value != null || theme == null || theme.Count == 0) hasPlaceholder = false;
                Dictionary<string, object> focus = Obj(Get(theme, "thumbnailFocus"));
                if (focus.Count == 0) focus = Obj(Get(theme, "previewFocus"));
                focusX = Math.Max(0, Math.Min(100, Number(focus, "x", 50)));
                focusY = Math.Max(0, Math.Min(100, Number(focus, "y", 50)));
                zoom = Math.Max(1F, Math.Min(2F, Number(theme, "thumbnailZoom", 100) / 100F));
                Invalidate();
            }
            public void SetPlaceholder(Dictionary<string, object> theme, string text)
            {
                image = null;
                hasPlaceholder = true;
                EmptyText = String.IsNullOrEmpty(text) ? "缩略图加载中" : text;
                Dictionary<string, object> palette = Obj(Get(theme, "colors"));
                placeholderStart = ParseColor(Str(palette, "surface"), Color.FromArgb(226, 233, 244));
                placeholderEnd = ParseColor(Str(palette, "accent"), Color.FromArgb(122, 151, 211));
                placeholderText = ParseColor(Str(palette, "text"), Color.FromArgb(111, 129, 155));
                Dictionary<string, object> focus = Obj(Get(theme, "previewFocus"));
                focusX = Math.Max(0, Math.Min(100, Number(focus, "x", 50)));
                focusY = Math.Max(0, Math.Min(100, Number(focus, "y", 50)));
                zoom = 1;
                Invalidate();
            }
            protected override void OnPaint(PaintEventArgs args)
            {
                base.OnPaint(args);
                if (Width <= 0 || Height <= 0) return;
                if (image == null)
                {
                    if (hasPlaceholder && placeholderStart != Color.Empty && placeholderEnd != Color.Empty)
                    {
                        using (LinearGradientBrush gradient = new LinearGradientBrush(ClientRectangle, placeholderStart, placeholderEnd, LinearGradientMode.ForwardDiagonal))
                            args.Graphics.FillRectangle(gradient, ClientRectangle);
                        Rectangle label = new Rectangle(18, Math.Max(18, Height / 2 - 27), Math.Max(1, Width - 36), 54);
                        using (SolidBrush plate = new SolidBrush(Color.FromArgb(210, 255, 255, 255)))
                            args.Graphics.FillRectangle(plate, label);
                    }
                    using (SolidBrush brush = new SolidBrush(hasPlaceholder ? placeholderText : Color.FromArgb(111, 129, 155)))
                    using (Font font = new Font("Microsoft YaHei UI", 9F))
                    using (StringFormat format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                        args.Graphics.DrawString(EmptyText, font, brush, ClientRectangle, format);
                    return;
                }
                args.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                args.Graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                float scale = Math.Max((float)Width / image.Width, (float)Height / image.Height) * zoom;
                float width = image.Width * scale;
                float height = image.Height * scale;
                float x = -(width - Width) * focusX / 100F;
                float y = -(height - Height) * focusY / 100F;
                args.Graphics.DrawImage(image, new RectangleF(x, y, width, height));
            }
        }
    }
}
