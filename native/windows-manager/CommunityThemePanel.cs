using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace HeiGe.WindowsManager
{
    public sealed partial class ManagerForm
    {
        private sealed class CommunityWorkspace : UserControl
        {
            private readonly ManagerForm owner;
            private readonly TextBox query;
            private readonly ComboBox sort;
            private readonly Button load;
            private readonly Label status;
            private readonly FlowLayoutPanel list;
            private readonly Label pageInfo;
            private readonly Button previous;
            private readonly Button next;
            private readonly Label title;
            private readonly Label authorLicense;
            private readonly Label packageInfo;
            private readonly ThemePicture preview;
            private readonly Label previewHint;
            private readonly FlowLayoutPanel colors;
            private readonly Label description;
            private readonly Button downloadPreview;
            private readonly Button install;
            private readonly Button installApply;
            private readonly Button showLocal;
            private readonly List<Dictionary<string, object>> entries = new List<Dictionary<string, object>>();
            private readonly List<CommunityCard> cards = new List<CommunityCard>();
            private Dictionary<string, object> selected;
            private Image previewImage;
            private bool busy;
            private bool available;
            private bool loaded;
            private bool hasMore;
            private int offset;
            private int limit = 12;
            private long total;
            private string listQuery = "";
            private string listSort = "popular";
            private string installedThemeId = "";
            private int previewEpoch;
            private bool previewPumpRunning;
            private bool previewStartScheduled;
            private int previewPrefetchConcurrency = 4;
            private int previewPrefetchRunning;
            private readonly Queue<string> previewPrefetchQueue = new Queue<string>();
            private readonly HashSet<string> previewPrefetchQueued = new HashSet<string>(StringComparer.Ordinal);
            private readonly HashSet<string> previewPrefetchFailures = new HashSet<string>(StringComparer.Ordinal);
            private string displayedPreviewId = "";
            private readonly HashSet<string> previewFailures = new HashSet<string>(StringComparer.Ordinal);
            public bool Busy { get { return busy; } }
            public int ItemCount { get { return entries.Count; } }
            public int DecodedPreviewCount { get { return previewImage == null ? 0 : 1; } }

            public CommunityWorkspace(ManagerForm owner)
            {
                this.owner = owner;
                Dock = DockStyle.Fill;
                BackColor = owner.BackColor;
                TableLayoutPanel root = new TableLayoutPanel();
                root.Dock = DockStyle.Fill;
                root.ColumnCount = 1;
                root.RowCount = 4;
                root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
                root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                Controls.Add(root);

                FlowLayoutPanel tools = Row();
                tools.Margin = new Padding(0, 0, 0, 6);
                Label heading = TextLabel("DreamSkin 主题库", 14F, true);
                heading.Margin = new Padding(0, 5, 15, 0);
                tools.Controls.Add(heading);
                Label searchLabel = TextLabel("搜索", 9F, false);
                searchLabel.Margin = new Padding(0, 10, 7, 0);
                tools.Controls.Add(searchLabel);
                query = new TextBox();
                query.MaxLength = 64;
                query.Width = 220;
                query.Margin = new Padding(0, 5, 12, 0);
                query.AccessibleName = "搜索 DreamSkin 主题名称";
                query.KeyDown += async delegate(object sender, KeyEventArgs args)
                {
                    if (args.KeyCode == Keys.Enter) { args.Handled = true; args.SuppressKeyPress = true; await LoadAsync(0, true); }
                };
                tools.Controls.Add(query);
                Label sortLabel = TextLabel("排序", 9F, false);
                sortLabel.Margin = new Padding(0, 10, 7, 0);
                tools.Controls.Add(sortLabel);
                sort = new ComboBox();
                ConfigureComboDrawing(sort);
                sort.DropDownStyle = ComboBoxStyle.DropDownList;
                sort.Items.AddRange(new object[] { "热门", "最新", "收藏最多" });
                sort.SelectedIndex = 0;
                sort.Width = 108;
                sort.Margin = new Padding(0, 5, 12, 0);
                tools.Controls.Add(sort);
                load = MakeButton("加载 / 搜索主题", async delegate { await LoadAsync(0, true); });
                tools.Controls.Add(load);
                root.Controls.Add(tools, 0, 0);

                status = TextLabel("选中项优先加载，缩略图受控预取并缓存；点击安装才下载完整主题包。目标：" + owner.SkinProductName, 9F, false);
                status.ForeColor = Color.FromArgb(79, 100, 128);
                status.MaximumSize = new Size(1060, 0);
                status.Margin = new Padding(0, 0, 0, 10);
                root.Controls.Add(status, 0, 1);

                TableLayoutPanel body = new TableLayoutPanel();
                body.Dock = DockStyle.Fill;
                body.Margin = new Padding(0);
                body.ColumnCount = 2;
                body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
                body.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 370));
                body.RowCount = 1;
                body.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
                root.Controls.Add(body, 0, 2);
                list = new FlowLayoutPanel();
                list.Dock = DockStyle.Fill;
                list.AutoScroll = true;
                list.FlowDirection = FlowDirection.TopDown;
                list.WrapContents = false;
                list.BackColor = Color.FromArgb(238, 242, 248);
                list.Padding = new Padding(4);
                list.Margin = new Padding(0, 0, 12, 0);
                list.Resize += delegate { ResizeCards(); };
                body.Controls.Add(list, 0, 0);

                Panel right = new Panel();
                right.Dock = DockStyle.Fill;
                right.AutoScroll = true;
                right.BackColor = Color.White;
                right.Padding = new Padding(14, 9, 14, 12);
                right.Margin = new Padding(0);
                body.Controls.Add(right, 1, 0);
                TableLayoutPanel details = Stack();
                details.Dock = DockStyle.Top;
                right.Controls.Add(details);
                title = TextLabel("选择社区主题", 15F, true);
                title.MaximumSize = new Size(326, 0);
                Add(details, title);
                authorLicense = TextLabel("作者与许可将在这里显示", 9F, false);
                authorLicense.MaximumSize = new Size(326, 0);
                authorLicense.ForeColor = Color.FromArgb(84, 105, 133);
                Add(details, authorLicense);
                packageInfo = TextLabel("", 9F, false);
                packageInfo.MaximumSize = new Size(326, 0);
                packageInfo.ForeColor = Color.FromArgb(101, 116, 139);
                Add(details, packageInfo);
                preview = new ThemePicture();
                preview.Size = new Size(330, 157);
                preview.Dock = DockStyle.Fill;
                preview.EmptyText = "选择主题\n按需加载在线预览";
                preview.Margin = new Padding(0, 8, 0, 5);
                Add(details, preview);
                previewHint = TextLabel("预览只读取图片，不安装或下载主题包。", 9F, false);
                previewHint.MaximumSize = new Size(326, 0);
                previewHint.ForeColor = Color.FromArgb(100, 112, 132);
                Add(details, previewHint);
                colors = Row();
                colors.Margin = new Padding(0, 2, 0, 6);
                Add(details, colors);
                FlowLayoutPanel actions = Row();
                downloadPreview = MakeButton("重新预览", async delegate { if (selected != null) previewFailures.Remove(Str(selected, "id")); displayedPreviewId = ""; await PreviewAsync(); });
                install = MakeButton("安装到我的主题", async delegate { await InstallAsync(false); });
                actions.Controls.Add(downloadPreview);
                actions.Controls.Add(install);
                Add(details, actions);
                installApply = MakeButton("安装并应用到 " + owner.SkinProductName, async delegate { await InstallAsync(true); });
                installApply.BackColor = Color.FromArgb(52, 83, 216);
                installApply.ForeColor = Color.White;
                installApply.FlatAppearance.BorderColor = Color.FromArgb(52, 83, 216);
                installApply.Dock = DockStyle.Fill;
                installApply.Margin = new Padding(0, 4, 0, 4);
                Add(details, installApply);
                showLocal = MakeButton("查看 " + owner.SkinProductName + " 我的主题", delegate { owner.workspaceTabs.SelectedIndex = 0; });
                Add(details, showLocal);
                description = TextLabel("社区主题将转换为本项目支持的图片主题；可继续在目标应用的主题中心调整显示。", 9F, false);
                description.MaximumSize = new Size(326, 0);
                description.ForeColor = Color.FromArgb(97, 111, 135);
                description.Margin = new Padding(0, 9, 0, 0);
                Add(details, description);

                FlowLayoutPanel pager = Row();
                pager.Margin = new Padding(0, 9, 0, 0);
                previous = MakeButton("上一页", async delegate { await LoadAsync(Math.Max(0, offset - limit), false); });
                next = MakeButton("下一页", async delegate { await LoadAsync(offset + limit, false); });
                pageInfo = TextLabel("每页 12 个主题", 9F, false);
                pageInfo.Margin = new Padding(9, 10, 0, 0);
                pager.Controls.Add(previous);
                pager.Controls.Add(next);
                pager.Controls.Add(pageInfo);
                root.Controls.Add(pager, 0, 3);
                RenderEmpty("点击“加载 / 搜索主题”，浏览在线主题库。");
                UpdateEnabled(false);
                owner.workspaceTabs.SelectedIndexChanged += OnWorkspacePageChanged;
            }

            public void UpdateEnabled(bool value)
            {
                bool wasAvailable = available;
                available = value && !owner.smokeTest;
                load.Enabled = available && !busy;
                query.Enabled = !busy;
                sort.Enabled = !busy;
                list.Enabled = !busy;
                previous.Enabled = available && !busy && loaded && offset > 0;
                next.Enabled = available && !busy && loaded && hasMore && offset + limit <= 100000;
                bool downloadable = selected != null && Regex.IsMatch(Str(selected, "sha256"), "^[a-fA-F0-9]{64}$");
                downloadPreview.Enabled = available && !busy && !previewPumpRunning && selected != null;
                install.Enabled = available && !busy && downloadable;
                installApply.Enabled = available && !busy && downloadable;
                installApply.Text = "安装并应用到 " + owner.SkinProductName;
                install.Text = "安装到 " + owner.SkinProductName + " 我的主题";
                showLocal.Text = "查看 " + owner.SkinProductName + " 我的主题";
                showLocal.Enabled = !busy && !String.IsNullOrEmpty(installedThemeId);
                if (!wasAvailable && available) SchedulePreviewResume();
            }

            private bool CanPreview()
            {
                return available && !busy && loaded && selected != null && !owner.closing && !owner.smokeTest
                    && !IsDisposed && owner.workspaceTabs.SelectedIndex == 1;
            }

            private void OnWorkspacePageChanged(object sender, EventArgs args)
            {
                // Do not continue fetching a page of thumbnails while the user
                // is working in the skin or update tab. A pending request is
                // allowed to finish, and returning here resumes the queue.
                SchedulePreviewResume();
            }

            private void SchedulePreviewResume()
            {
                if (!CanPreview() || previewPumpRunning || previewStartScheduled || !IsHandleCreated) return;
                previewStartScheduled = true;
                BeginInvoke(new Action(async delegate
                {
                    previewStartScheduled = false;
                    try { await PreviewAsync(); }
                    catch (Exception error) { if (!owner.closing && !IsDisposed) owner.Log("在线预览未完成：" + error.Message); }
                }));
            }

            public void ResetProduct()
            {
                installedThemeId = "";
                loaded = false;
                offset = 0;
                total = 0;
                hasMore = false;
                RenderEmpty("目标已切换为 " + owner.SkinProductName + "。点击加载主题库，为该目标搜索并安装主题。");
                UpdateEnabled(available);
            }

            private string SortValue()
            {
                return sort.SelectedIndex == 1 ? "recent" : sort.SelectedIndex == 2 ? "favorites" : "popular";
            }

            private async Task LoadAsync(int requestedOffset, bool newSearch)
            {
                if (!available || busy || owner.closing || owner.smokeTest) return;
                if (requestedOffset < 0 || requestedOffset > 100000) return;
                string product = owner.skinProduct;
                string requestedQuery = newSearch ? query.Text.Trim() : listQuery;
                string requestedSort = newSearch ? SortValue() : listSort;
                busy = true;
                status.Text = "正在为 " + owner.SkinProductName + " 读取 DreamSkin 主题库…";
                owner.UpdateEnabled();
                try
                {
                    Dictionary<string, object> parameters = new Dictionary<string, object> { { "q", requestedQuery }, { "sort", requestedSort }, { "offset", requestedOffset } };
                    Dictionary<string, object> response = Obj(await owner.SendAsync("community-list", ProductParameters(product, parameters)));
                    if (owner.closing || IsDisposed || product != owner.skinProduct) return;
                    RenderList(response);
                    status.Text = owner.SkinProductName + " 主题库 · 来源 DreamSkin · 共 " + total.ToString("N0", CultureInfo.CurrentCulture) + " 个匹配主题。选中项优先加载，其余缩略图后台缓存；安装时才下载主题包。";
                    owner.Log(owner.SkinProductName + "：已读取 DreamSkin 主题库，第 " + (offset / limit + 1) + " 页。");
                }
                catch (Exception error)
                {
                    if (owner.closing || IsDisposed) return;
                    string message = "主题库读取失败：" + error.Message;
                    loaded = false;
                    hasMore = false;
                    RenderEmpty(message + " 请重新加载。");
                    owner.ShowError(error);
                }
                finally { busy = false; if (!owner.closing && !IsDisposed) owner.UpdateEnabled(); }
                await PreviewAsync();
            }

            private void RenderList(Dictionary<string, object> response)
            {
                if (Get(response, "items") == null) throw new InvalidDataException("主题库列表响应不完整。");
                offset = checked((int)Number(response, "offset", 0));
                limit = Math.Max(1, checked((int)Number(response, "limit", 12)));
                total = Number(response, "total", 0);
                listQuery = Str(response, "q");
                listSort = Str(response, "sort", "popular");
                ClearCards();
                foreach (object value in Items(Get(response, "items")))
                {
                    Dictionary<string, object> item = Obj(value);
                    if (String.IsNullOrEmpty(Str(item, "id"))) continue;
                    entries.Add(item);
                    CommunityCard card = new CommunityCard(item, async delegate { Select(item); owner.UpdateEnabled(); await PreviewAsync(); });
                    cards.Add(card);
                    list.Controls.Add(card);
                    if (owner.smokeTest && !String.IsNullOrEmpty(Str(item, "previewDataUrl"))) card.SetPreview(item);
                }
                loaded = true;
                hasMore = Get(response, "hasMore") is bool ? Flag(response, "hasMore") : entries.Count > 0 && offset + entries.Count < total;
                if (entries.Count == 0)
                {
                    Label empty = TextLabel("没有匹配的主题，请尝试其他名称或排序。", 10F, false);
                    empty.MaximumSize = new Size(500, 0);
                    empty.Margin = new Padding(16, 20, 12, 0);
                    list.Controls.Add(empty);
                }
                ResizeCards();
                Select(entries.FirstOrDefault());
                pageInfo.Text = entries.Count == 0 ? "0 个结果" : String.Format(CultureInfo.CurrentCulture, "第 {0}–{1} 个 / 共 {2:N0} 个 · 每页 {3} 个", offset + 1, offset + entries.Count, total, limit);
            }

            private void RenderEmpty(string message)
            {
                ClearCards();
                Select(null);
                Label empty = TextLabel(message, 11F, false);
                empty.MaximumSize = new Size(540, 0);
                empty.Margin = new Padding(17, 23, 12, 0);
                empty.ForeColor = Color.FromArgb(97, 112, 136);
                list.Controls.Add(empty);
                status.Text = message;
                pageInfo.Text = "每页 12 个主题";
            }

            private void ClearCards()
            {
                previewEpoch++;
                previewFailures.Clear();
                previewPrefetchQueue.Clear();
                previewPrefetchQueued.Clear();
                previewPrefetchFailures.Clear();
                foreach (Control control in list.Controls.Cast<Control>().ToArray()) control.Dispose();
                list.Controls.Clear();
                cards.Clear();
                entries.Clear();
            }

            private void ResizeCards()
            {
                int width = Math.Max(260, list.ClientSize.Width - SystemInformation.VerticalScrollBarWidth - 16);
                foreach (CommunityCard card in cards) card.Width = width;
            }

            private void ClearPreview()
            {
                preview.SetImage(null, Empty());
                if (previewImage != null) { previewImage.Dispose(); previewImage = null; }
            }

            private void Select(Dictionary<string, object> item)
            {
                selected = item;
                displayedPreviewId = "";
                foreach (CommunityCard card in cards) card.SetSelected(item != null && Str(card.Theme, "id") == Str(item, "id"));
                ClearPreview();
                title.Text = item == null ? "选择社区主题" : Str(item, "name", "未命名主题");
                authorLicense.Text = item == null ? "作者与许可将在这里显示" : "作者：" + Str(item, "author", "未标注") + "\r\n许可：" + Str(item, "license", "未标注");
                packageInfo.Text = item == null ? "" : "下载 " + Number(item, "downloads", 0).ToString("N0", CultureInfo.CurrentCulture) + " 次  ·  " + PackageSize(Number(item, "bytes", 0));
                previewHint.Text = item == null ? "选择左侧主题即可在线预览。" : "正在加载图片；尚未下载或安装主题包。";
                description.Text = "安装只保存到 " + owner.SkinProductName + " 的“我的主题”。“安装并应用”会继续应用到 " + owner.SkinProductName
                    + (owner.skinProduct == "codex" ? "；不会自动退出正在运行的 Codex，缺少主题连接时会报告未应用。" : "，可能启动或正常重启该应用。");
                RenderColors(item == null ? Empty() : Obj(Get(item, "colors")));
                if (item != null) preview.SetPlaceholder(item, "正在加载在线缩略图…\n尚未下载主题包");
                CommunityCard cachedCard = item == null ? null : cards.FirstOrDefault(delegate(CommunityCard card)
                {
                    return Str(card.Theme, "id") == Str(item, "id") && card.PreviewLoaded;
                });
                if (cachedCard != null)
                {
                    previewImage = cachedCard.CloneCachedPreview();
                    if (previewImage != null)
                    {
                        preview.SetImage(previewImage, cachedCard.PreviewData);
                        previewHint.Text = "已显示预取缩略图，正在更新高清预览；尚未下载主题包。";
                    }
                }
            }

            private void RenderColors(Dictionary<string, object> palette)
            {
                foreach (Control control in colors.Controls.Cast<Control>().ToArray()) control.Dispose();
                colors.Controls.Clear();
                foreach (string key in new string[] { "accent", "secondary", "surface", "text" })
                {
                    Panel dot = new Panel();
                    dot.Size = new Size(26, 16);
                    dot.Margin = new Padding(0, 2, 7, 2);
                    dot.BorderStyle = BorderStyle.FixedSingle;
                    dot.BackColor = ParseColor(Str(palette, key), Color.FromArgb(225, 231, 241));
                    dot.AccessibleName = key + " " + Str(palette, key);
                    colors.Controls.Add(dot);
                }
            }

            private async Task PreviewAsync()
            {
                if (!CanPreview() || previewPumpRunning) return;
                int epoch = previewEpoch;
                string product = owner.skinProduct;
                string selectedId = selected == null ? "" : Str(selected, "id");
                CommunityCard card = cards.FirstOrDefault(delegate(CommunityCard value) { return Str(value.Theme, "id") == selectedId; });
                if (card == null || String.IsNullOrEmpty(selectedId)) return;
                if (displayedPreviewId == selectedId || previewFailures.Contains(selectedId))
                {
                    StartThumbnailPrefetch(epoch, product, selectedId);
                    return;
                }
                previewPumpRunning = true;
                owner.UpdateEnabled();
                try
                {
                    try
                    {
                        Task<object> selectedPreview = owner.SendAsync("community-preview", ProductParameters(product, new Dictionary<string, object> { { "id", selectedId } }));
                        StartThumbnailPrefetch(epoch, product, selectedId);
                        Dictionary<string, object> response = Obj(await selectedPreview);
                        bool stale = owner.closing || IsDisposed || epoch != previewEpoch || product != owner.skinProduct;
                        if (!stale)
                        {
                            if (Str(response, "id") != selectedId) throw new InvalidDataException("预览返回的主题身份不匹配。");
                            if (selected != null && Str(selected, "id") == selectedId)
                            {
                                RenderPreview(response, card);
                                displayedPreviewId = selectedId;
                            }
                        }
                    }
                    catch (Exception error)
                    {
                        if (!owner.closing && !IsDisposed && epoch == previewEpoch)
                        {
                            previewFailures.Add(selectedId);
                            card.PreviewFailed();
                            if (selected != null && Str(selected, "id") == selectedId)
                            {
                                preview.SetPlaceholder(selected, "在线预览暂不可用\n可点“重新预览”");
                                previewHint.Text = "在线预览暂不可用，可点“重新预览”；尚未下载主题包。";
                            }
                            owner.Log("在线图片预览失败：" + error.Message);
                        }
                    }
                }
                finally { previewPumpRunning = false; if (!owner.closing && !IsDisposed) owner.UpdateEnabled(); }
                string currentId = selected == null ? "" : Str(selected, "id");
                if (!owner.closing && !IsDisposed
                    && !String.IsNullOrEmpty(currentId) && displayedPreviewId != currentId && !previewFailures.Contains(currentId))
                    SchedulePreviewResume();
            }

            private void StartThumbnailPrefetch(int epoch, string product, string selectedId)
            {
                if (previewPrefetchConcurrency < 1 || !CanPreview() || epoch != previewEpoch || product != owner.skinProduct) return;
                foreach (CommunityCard card in cards)
                {
                    string id = Str(card.Theme, "id");
                    if (String.IsNullOrEmpty(id) || id == selectedId || card.PreviewLoaded
                        || previewFailures.Contains(id) || previewPrefetchFailures.Contains(id)
                        || previewPrefetchQueued.Contains(id)) continue;
                    previewPrefetchQueued.Add(id);
                    previewPrefetchQueue.Enqueue(id);
                }
                PumpThumbnailPrefetch(epoch, product);
            }

            private void PumpThumbnailPrefetch(int epoch, string product)
            {
                while (previewPrefetchRunning < previewPrefetchConcurrency
                    && previewPrefetchQueue.Count > 0 && CanPreview()
                    && epoch == previewEpoch && product == owner.skinProduct)
                {
                    string id = previewPrefetchQueue.Dequeue();
                    previewPrefetchQueued.Remove(id);
                    if (id == (selected == null ? "" : Str(selected, "id")))
                    {
                        continue;
                    }
                    CommunityCard card = cards.FirstOrDefault(delegate(CommunityCard value) { return Str(value.Theme, "id") == id; });
                    if (card == null || card.PreviewLoaded || previewPrefetchFailures.Contains(id)) continue;
                    previewPrefetchRunning++;
                    Task ignored = PrefetchThumbnailAsync(id, epoch, product);
                }
            }

            private async Task PrefetchThumbnailAsync(string id, int epoch, string product)
            {
                try
                {
                    Dictionary<string, object> response = Obj(await owner.SendAsync("community-preview", ProductParameters(product, new Dictionary<string, object> { { "id", id } })));
                    bool stale = owner.closing || IsDisposed || epoch != previewEpoch || product != owner.skinProduct;
                    if (!stale)
                    {
                        if (Str(response, "id") != id) throw new InvalidDataException("缩略图返回的主题身份不匹配。");
                        CommunityCard card = cards.FirstOrDefault(delegate(CommunityCard value) { return Str(value.Theme, "id") == id; });
                        if (card != null && !card.PreviewLoaded)
                        {
                            card.SetPreview(response);
                            previewPrefetchFailures.Remove(id);
                        }
                    }
                }
                catch
                {
                    if (!owner.closing && !IsDisposed && epoch == previewEpoch && product == owner.skinProduct)
                    {
                        previewPrefetchFailures.Add(id);
                        CommunityCard card = cards.FirstOrDefault(delegate(CommunityCard value) { return Str(value.Theme, "id") == id; });
                        if (card != null && !card.PreviewLoaded) card.PreviewFailed();
                    }
                }
                finally
                {
                    previewPrefetchRunning--;
                    if (!owner.closing && !IsDisposed) PumpThumbnailPrefetch(epoch, product);
                }
            }

            private void RenderPreview(Dictionary<string, object> response, CommunityCard card)
            {
                ClearPreview();
                previewImage = SkinWorkspace.DecodePreview(Str(response, "previewDataUrl"));
                if (previewImage != null && card != null) card.SetPreviewFromImage(previewImage, response);
                preview.SetImage(previewImage, response);
                title.Text = Str(response, "name", title.Text);
                authorLicense.Text = "作者：" + Str(response, "author", "未标注") + "\r\n许可：" + Str(response, "license", "未标注");
                previewHint.Text = previewImage != null ? "在线图片预览 · 尚未下载主题包" + (Flag(response, "adjusted") ? " · 配色已调整以保持可读性" : "") : "在线预览暂无法解码，可点“重新预览”。";
                description.Text = Str(response, "compatibility", Str(response, "description", "可安装到目标的“我的主题”。"));
                RenderColors(Obj(Get(response, "colors")));
            }

            private async Task InstallAsync(bool applyAfter)
            {
                if (!available || busy || selected == null || owner.closing || owner.smokeTest) return;
                string id = Str(selected, "id");
                string name = Str(selected, "name");
                string product = owner.skinProduct;
                string productName = owner.SkinProductName;
                string localThemeId = "";
                busy = true;
                status.Text = "正在安装“" + name + "”到 " + productName + " 的“我的主题”…";
                owner.UpdateEnabled();
                owner.Log(productName + "：安装社区主题“" + name + "”…");
                try
                {
                    Exception failure = null;
                    try
                    {
                        Dictionary<string, object> result = Obj(await owner.SendAsync("community-install", ProductParameters(product, new Dictionary<string, object> { { "id", id } })));
                        localThemeId = Str(result, "themeId");
                        if (String.IsNullOrEmpty(localThemeId) || Str(result, "sourcePackageId") != id || Flag(result, "applied")) throw new InvalidDataException("主题安装返回了不完整或不匹配的结果。");
                        installedThemeId = localThemeId;
                        owner.Log(productName + "：社区主题已保存到“我的主题”。");
                        string reopenNote = "";
                        bool launcherWarning = false;
                        if (applyAfter)
                        {
                            status.Text = "主题已保存，正在应用到 " + productName
                                + (product == "codex" ? "…不会自动退出当前 Codex，请等待。" : "…可能启动或正常重启该应用，请等待。");
                            Dictionary<string, object> applied = Obj(await owner.SendAsync("skin-apply", ProductParameters(product, new Dictionary<string, object> { { "themeId", localThemeId } })));
                            object launcherValue;
                            if (product == "codex" && applied.TryGetValue("reopenLauncher", out launcherValue))
                            {
                                Dictionary<string, object> launcher = Obj(launcherValue);
                                string launcherError = Str(launcher, "error");
                                reopenNote = !String.IsNullOrEmpty(launcherError) ? " " + launcherError
                                    : Flag(launcher, "installed") ? " 下次用桌面“Codex（保留皮肤）”打开，无需管理器。" : "";
                                launcherWarning = !String.IsNullOrEmpty(launcherError);
                                if (!String.IsNullOrEmpty(reopenNote)) owner.Log(reopenNote.Trim());
                            }
                            owner.Log(productName + "：社区主题应用完成。");
                        }
                        string warning = "";
                        try { owner.skinWorkspace.RenderInstalled(await owner.SendAsync("skin-list", ProductParameters(product, Empty())), localThemeId); }
                        catch (Exception refreshError) { warning = "主题已保存，但本地列表刷新失败：" + refreshError.Message; }
                        status.Text = String.IsNullOrEmpty(warning)
                            ? applyAfter ? "主题已安装并应用到 " + productName + "。" + reopenNote : "主题已保存到 " + productName + " 的“我的主题”，尚未应用。"
                            : warning;
                        if (!String.IsNullOrEmpty(warning))
                        {
                            status.ForeColor = Color.FromArgb(167, 67, 48);
                            owner.ShowError(new IOException(warning));
                        }
                        else owner.SetOperationStatus(status.Text, launcherWarning);
                    }
                    catch (Exception error) { failure = error; }
                    if (failure != null)
                    {
                        string message = String.IsNullOrEmpty(localThemeId) ? "主题安装未完成：" : "主题已保存到 " + productName + "，后续操作未完成：";
                        status.Text = message + failure.Message;
                        status.ForeColor = Color.FromArgb(167, 67, 48);
                        owner.ShowError(failure);
                        if (!String.IsNullOrEmpty(localThemeId))
                        {
                            try { owner.skinWorkspace.RenderInstalled(await owner.SendAsync("skin-list", ProductParameters(product, Empty())), localThemeId); }
                            catch { }
                        }
                    }
                }
                finally { busy = false; if (!owner.closing && !IsDisposed) owner.UpdateEnabled(); }
                await PreviewAsync();
            }

            public static string PackageSize(long bytes)
            {
                return bytes >= 1024 * 1024 ? (bytes / (1024D * 1024D)).ToString("0.0", CultureInfo.CurrentCulture) + " MB" : Math.Max(0, bytes / 1024D).ToString("0", CultureInfo.CurrentCulture) + " KB";
            }

            public void RenderSmoke()
            {
                if (!owner.smokeTest) throw new InvalidOperationException("离线演示仅用于隔离自检。");
                List<object> fixtures = new List<object>();
                Dictionary<string, object> firstPreview = null;
                string root = Path.Combine(owner.payloadRoot, "themes");
                foreach (string directory in Directory.GetDirectories(root).OrderBy(delegate(string path) { return path; }, StringComparer.OrdinalIgnoreCase).Take(3))
                {
                    Dictionary<string, object> manifest = Obj(owner.json.DeserializeObject(File.ReadAllText(Path.Combine(directory, "theme.json"), System.Text.Encoding.UTF8)));
                    string id = Str(manifest, "id");
                    if (id.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || String.IsNullOrEmpty(id)) throw new InvalidDataException("自检主题 ID 无效。");
                    string imagePath = Path.Combine(owner.payloadRoot, "assets", "windows-previews", id + ".png");
                    byte[] bytes = File.ReadAllBytes(imagePath);
                    Dictionary<string, object> item = new Dictionary<string, object> {
                        { "id", "ver_offlinedemo000" + fixtures.Count }, { "name", "离线演示 · " + Str(manifest, "name") },
                        { "author", "随包内置主题（自检）" }, { "license", "演示字段，非在线结果" },
                        { "downloads", 0 }, { "bytes", bytes.Length }, { "sha256", new string('0', 64) }, { "colors", Get(manifest, "colors") },
                        { "previewDataUrl", "data:image/png;base64," + Convert.ToBase64String(bytes) }
                    };
                    fixtures.Add(item);
                    if (firstPreview == null)
                    {
                        firstPreview = new Dictionary<string, object>(item);
                        firstPreview["previewFocus"] = Get(manifest, "previewFocus");
                        firstPreview["previewDataUrl"] = "data:image/png;base64," + Convert.ToBase64String(bytes);
                        firstPreview["description"] = "离线演示，图片来自随包内置主题。";
                    }
                }
                RenderList(new Dictionary<string, object> { { "items", fixtures.ToArray() }, { "total", fixtures.Count }, { "offset", 0 }, { "limit", 12 }, { "q", "" }, { "sort", "popular" }, { "hasMore", false } });
                if (firstPreview != null) RenderPreview(firstPreview, cards.FirstOrDefault());
                status.Text = owner.SkinProductName + " · 离线自检演示，未访问 DreamSkin；图片来自随包主题，所有下载与安装操作已禁用。";
                previewHint.Text = "离线演示图片，取自随包内置主题。";
                description.Text = "此页仅演示主题库布局，不代表在线主题条目或许可。正常模式只按当前选中项读取在线预览图片，安装时才下载主题包。";
                pageInfo.Text = "离线演示 · " + fixtures.Count + " 个样例";
                if (DecodedPreviewCount != 1 || ItemCount != 3) throw new InvalidDataException("主题库离线演示未完整渲染。");
                UpdateEnabled(false);
            }

            protected override void Dispose(bool disposing)
            {
                if (disposing)
                {
                    previewEpoch++;
                    owner.workspaceTabs.SelectedIndexChanged -= OnWorkspacePageChanged;
                    ClearPreview();
                }
                base.Dispose(disposing);
            }
        }

        private sealed class CommunityCard : Panel
        {
            public readonly Dictionary<string, object> Theme;
            private bool selected;
            private readonly ThemePicture thumbnail;
            private readonly Label title;
            private readonly Label metadata;
            private readonly FlowLayoutPanel swatches;
            private Image thumbnailImage;
            public Dictionary<string, object> PreviewData { get; private set; }
            public bool PreviewLoaded { get { return thumbnailImage != null; } }
            public CommunityCard(Dictionary<string, object> theme, Action select)
            {
                Theme = theme;
                Width = 570;
                Height = 123;
                Margin = new Padding(2, 2, 5, 8);
                BackColor = Color.White;
                Cursor = Cursors.Hand;
                DoubleBuffered = true;
                thumbnail = new ThemePicture();
                thumbnail.SetBounds(10, 12, 145, 96);
                thumbnail.EmptyText = "点击加载预览";
                thumbnail.SetPlaceholder(theme, "缩略图加载中");
                Controls.Add(thumbnail);
                title = TextLabel(Str(theme, "name", "未命名主题"), 11F, true);
                title.AutoSize = false;
                title.AutoEllipsis = true;
                title.SetBounds(168, 9, Width - 181, 27);
                title.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
                Controls.Add(title);
                metadata = TextLabel("作者：" + Str(theme, "author", "未标注") + "  ·  许可：" + Str(theme, "license", "未标注") + "\r\n下载 " + Number(theme, "downloads", 0).ToString("N0", CultureInfo.CurrentCulture) + " 次  ·  " + CommunityWorkspace.PackageSize(Number(theme, "bytes", 0)), 9F, false);
                metadata.AutoSize = false;
                metadata.AutoEllipsis = true;
                metadata.ForeColor = Color.FromArgb(88, 106, 132);
                metadata.SetBounds(168, 38, Width - 181, 46);
                metadata.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
                Controls.Add(metadata);
                swatches = Row();
                swatches.Dock = DockStyle.None;
                swatches.SetBounds(168, 91, 180, 22);
                Dictionary<string, object> palette = Obj(Get(theme, "colors"));
                foreach (string key in new string[] { "accent", "secondary", "surface", "text" })
                {
                    Panel swatch = new Panel();
                    swatch.Size = new Size(27, 15);
                    swatch.Margin = new Padding(0, 2, 7, 2);
                    swatch.BackColor = ParseColor(Str(palette, key), Color.FromArgb(225, 231, 241));
                    swatch.BorderStyle = BorderStyle.FixedSingle;
                    swatch.AccessibleName = key + " " + Str(palette, key);
                    swatches.Controls.Add(swatch);
                }
                Controls.Add(swatches);
                RegisterSelection(this, select);
                ArrangeContents();
            }
            private void ArrangeContents()
            {
                if (thumbnail == null || title == null || metadata == null || swatches == null) return;
                int imageWidth = Math.Max(80, Math.Min(145, (int)(ClientSize.Width * 0.28)));
                int imageHeight = Math.Max(50, imageWidth * 96 / 145);
                thumbnail.SetBounds(10, (Height - imageHeight) / 2, imageWidth, imageHeight);
                int textLeft = imageWidth + 23;
                int textWidth = Math.Max(40, ClientSize.Width - textLeft - 13);
                title.SetBounds(textLeft, 9, textWidth, 27);
                metadata.SetBounds(textLeft, 38, textWidth, 46);
                swatches.SetBounds(textLeft, 91, Math.Min(180, textWidth), 22);
            }
            protected override void OnResize(EventArgs args)
            {
                base.OnResize(args);
                ArrangeContents();
            }
            public void SetPreview(Dictionary<string, object> response)
            {
                using (Image source = SkinWorkspace.DecodePreview(Str(response, "previewDataUrl")))
                {
                    if (source == null) throw new InvalidDataException("在线图片预览无法解码。");
                    SetPreviewFromImage(source, response);
                }
            }
            public void SetPreviewFromImage(Image source, Dictionary<string, object> response)
            {
                if (source == null) throw new ArgumentNullException("source");
                PreviewData = response;
                double scale = Math.Min(1D, 288D / Math.Max(source.Width, source.Height));
                Bitmap reduced = new Bitmap(Math.Max(1, (int)(source.Width * scale)), Math.Max(1, (int)(source.Height * scale)));
                try
                {
                    using (Graphics graphics = Graphics.FromImage(reduced))
                    {
                        graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                        graphics.DrawImage(source, new Rectangle(0, 0, reduced.Width, reduced.Height));
                    }
                    thumbnail.SetImage(null, Empty());
                    if (thumbnailImage != null) thumbnailImage.Dispose();
                    thumbnailImage = reduced;
                    reduced = null;
                    thumbnail.SetImage(thumbnailImage, response);
                }
                finally { if (reduced != null) reduced.Dispose(); }
            }
            public Image CloneCachedPreview()
            {
                return thumbnailImage == null ? null : new Bitmap(thumbnailImage);
            }
            public void PreviewFailed() { thumbnail.SetPlaceholder(Theme, "预览暂不可用"); }
            protected override void Dispose(bool disposing)
            {
                if (disposing && thumbnailImage != null) { thumbnail.SetImage(null, Empty()); thumbnailImage.Dispose(); thumbnailImage = null; }
                base.Dispose(disposing);
            }
            private static void RegisterSelection(Control control, Action select)
            {
                control.Click += delegate { select(); };
                foreach (Control child in control.Controls) RegisterSelection(child, select);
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
    }
}
