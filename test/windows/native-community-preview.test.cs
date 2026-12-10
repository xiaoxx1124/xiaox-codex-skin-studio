using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using HeiGe.WindowsManager;

// Drive the production WinForms control and its actual async SendAsync queue.
// The sentinel process only holds stdin open; all protocol replies are in-memory.
// No client, package download, AppData directory or network endpoint is touched.
internal static class NativeCommunityPreviewFixture
{
    private const BindingFlags Flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static object Read(object target, string name) { return target.GetType().GetField(name, Flags).GetValue(target); }
    private static void Set(object target, string name, object value) { target.GetType().GetField(name, Flags).SetValue(target, value); }
    private static object Call(object target, string name, params object[] args)
    {
        foreach (MethodInfo method in target.GetType().GetMethods(Flags))
            if (method.Name == name && method.DeclaringType == target.GetType() && method.GetParameters().Length == args.Length)
                return method.Invoke(target, args);
        throw new MissingMethodException(name);
    }
    private static bool ConfirmationRequired(string source)
    {
        int start = source.IndexOf("internal bool ConfirmAction(", StringComparison.Ordinal);
        if (start < 0) throw new InvalidOperationException("confirmation policy is missing");
        string body = source.Substring(start, source.IndexOf("private void Log(", start, StringComparison.Ordinal) - start);
        return body.Contains("MessageBoxButtons.YesNo") && body.Contains("MessageBoxDefaultButton.Button2");
    }
    private static void Check(bool value, string label) { if (!value) throw new InvalidOperationException(label); }
    private static void Until(Func<bool> condition)
    {
        Stopwatch clock = Stopwatch.StartNew();
        while (!condition() && clock.ElapsedMilliseconds < 10000) { Application.DoEvents(); Thread.Sleep(1); }
        Check(condition(), "native preview fixture timed out");
    }
    private static void Finish(Task task) { Until(delegate { return task.IsCompleted; }); task.GetAwaiter().GetResult(); }
    private static Dictionary<string, object> Item(string id)
    {
        return new Dictionary<string, object> { { "id", id }, { "name", id }, { "author", "fixture" }, { "license", "fixture" },
            { "sha256", new string('a', 64) }, { "colors", new Dictionary<string, object> { { "surface", "#ffffff" }, { "text", "#111111" } } } };
    }
    private static Dictionary<string, object> Page(params string[] ids)
    {
        List<object> items = new List<object>();
        foreach (string id in ids) items.Add(Item(id));
        return new Dictionary<string, object> { { "items", items.ToArray() }, { "offset", 0 }, { "limit", 12 }, { "total", ids.Length }, { "q", "" }, { "sort", "popular" } };
    }
    private static string Png()
    {
        using (Bitmap bitmap = new Bitmap(64, 32))
        using (Graphics graphics = Graphics.FromImage(bitmap))
        using (MemoryStream stream = new MemoryStream())
        {
            graphics.Clear(Color.CornflowerBlue);
            bitmap.Save(stream, ImageFormat.Png);
            return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
        }
    }
    private static Dictionary<string, object> Preview(string id, string image)
    {
        Dictionary<string, object> response = Item(id);
        response["previewDataUrl"] = image;
        response["previewOnly"] = true;
        return response;
    }
    private sealed class Protocol
    {
        public readonly MemoryStream Bytes = new MemoryStream();
        public readonly StreamWriter Input;
        private readonly ManagerForm form;
        public Protocol(ManagerForm owner) { form = owner; Input = new StreamWriter(Bytes, new UTF8Encoding(false)); Input.AutoFlush = true; }
        public List<Dictionary<string, object>> Requests()
        {
            List<Dictionary<string, object>> result = new List<Dictionary<string, object>>();
            foreach (string line in Encoding.UTF8.GetString(Bytes.ToArray()).Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries))
                result.Add((Dictionary<string, object>)Json.DeserializeObject(line));
            return result;
        }
        public void Reset()
        {
            Bytes.SetLength(0);
            Bytes.Position = 0;
        }
        public Dictionary<string, object> Request(int index, string id, string product)
        {
            try { Until(delegate { return Requests().Count > index; }); }
            catch (Exception error)
            {
                object library = Read(form, "communityWorkspace");
                throw new InvalidOperationException("waiting for request " + index + " / " + id + "; captured=" + Requests().Count
                    + "; running=" + Read(library, "previewPumpRunning") + "; scheduled=" + Read(library, "previewStartScheduled")
                    + "; available=" + Read(library, "available") + "; loaded=" + Read(library, "loaded")
                    + "; handle=" + ((Control)library).IsHandleCreated + "; tab=" + ((TabControl)Read(form, "workspaceTabs")).SelectedIndex, error);
            }
            Dictionary<string, object> request = Requests()[index];
            Dictionary<string, object> parameters = (Dictionary<string, object>)request["params"];
            Check((string)request["action"] == "community-preview", "automatic preview must only send community-preview");
            Check((string)parameters["id"] == id && (string)parameters["product"] == product,
                "preview priority/product mismatch; index=" + index + " expected=" + id + "/" + product
                + " actual=" + parameters["id"] + "/" + parameters["product"]
                + " requestAction=" + request["action"] + " total=" + Requests().Count);
            if (id == "ver_timeout") Requests();
            return request;
        }
        public Dictionary<string, object> Next(int index)
        {
            Until(delegate { return Requests().Count > index; });
            return Requests()[index];
        }
        public void Respond(Dictionary<string, object> request, object result, bool fail = false)
        {
            Dictionary<string, object> message = new Dictionary<string, object> { { "id", request["id"] }, { "ok", !fail } };
            if (fail) message["message"] = "isolated image failure"; else message["result"] = result;
            DataReceivedEventArgs args = (DataReceivedEventArgs)Activator.CreateInstance(typeof(DataReceivedEventArgs),
                BindingFlags.Instance | BindingFlags.NonPublic, null, new object[] { Json.Serialize(message) }, null);
            Call(form, "OnBridgeOutput", form, args);
            Application.DoEvents();
        }
    }
    private static void VerifyRequestAccounting(ManagerForm form, Protocol protocol)
    {
        protocol.Reset();
        Task success = (Task)Call(form, "SendAsync", "manager-ping", new Dictionary<string, object>(), 1000);
        Dictionary<string, object> response = protocol.Next(0);
        Check((int)Read(form, "activeRequests") == 1, "a new bridge request must be counted once");
        protocol.Respond(response, new Dictionary<string, object>());
        Finish(success);
        Check((int)Read(form, "activeRequests") == 0, "a normal response and SendAsync finally must drain exactly once");
        protocol.Respond(response, new Dictionary<string, object>());
        Check((int)Read(form, "activeRequests") == 0, "a duplicate response must not decrement accounting again");

        protocol.Reset();
        Task timed = (Task)Call(form, "SendAsync", "manager-ping", new Dictionary<string, object>(), 1);
        Dictionary<string, object> late = protocol.Next(0);
        bool timedOut = false;
        try { Finish(timed); } catch (TimeoutException) { timedOut = true; }
        Check(timedOut && (int)Read(form, "activeRequests") == 0, "timeout must drain its request exactly once");
        protocol.Respond(late, new Dictionary<string, object>());
        Check((int)Read(form, "activeRequests") == 0, "a late response after timeout must not decrement accounting again");

        protocol.Reset();
        Task pending = (Task)Call(form, "SendAsync", "manager-ping", new Dictionary<string, object>(), 60000);
        protocol.Next(0);
        Check((int)Read(form, "activeRequests") == 1, "bridge-exit fixture needs one outstanding request");
        Call(form, "OnBridgeExited", form, EventArgs.Empty);
        bool exited = false;
        try { Finish(pending); } catch (IOException) { exited = true; }
        Check(exited, "bridge exit must fault the outstanding request");
        Check((int)Read(form, "activeRequests") == 0, "bridge exit and SendAsync finally must drain exactly once");
        Check(((Dictionary<int, TaskCompletionSource<object>>)Read(form, "requests")).Count == 0,
            "bridge exit must clear every pending request");
    }
    private static void VerifyStatusAndExitNotifications(ManagerForm form)
    {
        Label operationStatus = (Label)Read(form, "operationStatus");
        Call(form, "ShowError", new IOException("persistent inline failure"));
        Check(operationStatus.Text.Contains("persistent inline failure"), "an error should be visible");
        Call(form, "Log", "ordinary completion must not replace the error");
        Check(operationStatus.Text.Contains("persistent inline failure"), "ordinary log output must not replace an error");
        Check(operationStatus.ForeColor.ToArgb() == Color.FromArgb(167, 67, 48).ToArgb(), "errors must keep their warning color");
        ThreadPool.QueueUserWorkItem(delegate { Call(form, "OnBridgeExited", form, EventArgs.Empty); });
        Until(delegate { return operationStatus.Text.Contains("本地管理服务已退出"); });
        Check(operationStatus.Text.Contains("请重新打开工作室"), "idle bridge exit needs an actionable inline notice");
        Check(((TextBox)Read(form, "activity")).Text.Contains("本地管理服务已退出"), "bridge exit should be recorded");
        Call(form, "SetOperationStatus", "recovered operation", false);
        Check(operationStatus.Text == "recovered operation", "a real operation should replace an old error");
                Call(form, "SetOperationStatus", "recovered operation", true);
                Check(operationStatus.Text == "recovered operation" && operationStatus.ForeColor.ToArgb() == Color.FromArgb(167, 67, 48).ToArgb(),
                    "the same message must be able to change from success to warning");
    }
    private static void VerifyTimeout(ManagerForm form)
    {
        Check(ManagerForm.RequestTimeoutMilliseconds("manager-ping") == 60000, "ordinary requests need a bounded wait");
        Check(ManagerForm.RequestTimeoutMilliseconds("skin-apply") == 300000, "skin application needs its longer bounded wait");
        Check(ManagerForm.RequestTimeoutMilliseconds("manager-close") == 20000, "closing cannot wait forever for the bridge");
        object library = Read(form, "communityWorkspace");
        Set(library, "previewPrefetchConcurrency", 0);
                IntPtr libraryHandle = ((Control)library).Handle;
                TabControl workspaceTabs = (TabControl)Read(form, "workspaceTabs");
                IntPtr tabsHandle = workspaceTabs.Handle;
                workspaceTabs.SelectedIndex = 1;
        Application.DoEvents();
        Call(form, "UpdateEnabled");
        Call(library, "RenderList", Page("ver_timeout"));
        Task pending = (Task)Call(library, "PreviewAsync");
        Until(delegate { return (int)Read(form, "activeRequests") == 1; });
        Task timed = (Task)Call(form, "SendAsync", "manager-ping", new Dictionary<string, object>(), 1);
        bool rejected = false;
        try { Finish(timed); } catch (TimeoutException) { rejected = true; }
        Check(rejected, "a silent bridge request should time out instead of leaving UI busy");
        Until(delegate { return (int)Read(form, "activeRequests") == 1; });
        Check(!((Button)Read(library, "downloadPreview")).Enabled, "an outstanding preview should still be represented as busy");
        Call(form, "FailPending", new IOException("isolated timeout cleanup"));
        Finish(pending);
        Until(delegate { return (int)Read(form, "activeRequests") == 0 && !(bool)Read(library, "previewPumpRunning"); });
        Check(((Button)Read(library, "downloadPreview")).Enabled, "preview controls must recover after a timed-out request");
        Check(((Label)Read(form, "operationStatus")).Text.Contains("响应超时"), "timeout should be visible without a dialog");
    }
    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string image = Png();
        int checkedRequests = 0;
        int modalDialogCount;
        using (ManagerForm form = new ManagerForm(Path.GetFullPath(args[0]), false))
        using (Process sentinel = new Process())
        {
            sentinel.StartInfo = new ProcessStartInfo(args[1], "-e \"process.stdin.resume()\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true };
            sentinel.Start();
            try
            {
                Set(form, "bridge", sentinel); Set(form, "bridgeStarted", true);
                Protocol protocol = new Protocol(form); Set(form, "input", protocol.Input);
                ((TaskCompletionSource<bool>)Read(form, "ready")).SetResult(true);
                Call(form, "ShowError", new IOException("ordinary operation failure"));
                Call(form, "ShowError", new IOException("ordinary operation failure"));
                Call(form, "ShowError", new IOException("ordinary operation failure"));
                Call(form, "ShowError", new IOException("ordinary operation failure"));
                Check(((TextBox)Read(form, "activity")).Text.Contains("ordinary operation failure"), "routine failures must remain in the activity log");
                Check(form.ConfirmationDialogCountForSmoke == 0, "routine failures must not open confirmation dialogs");
                Check((string)Read(form, "lastInlineError") == "ordinary operation failure", "routine error state should be available inline");
                Label operationStatus = (Label)Read(form, "operationStatus");
                Check(operationStatus.Text.Contains("ordinary operation failure"), "routine error should stay visible after the operation returns: " + operationStatus.Text);
                VerifyRequestAccounting(form, protocol);
                VerifyStatusAndExitNotifications(form);
                VerifyTimeout(form);
                string managerSource = File.ReadAllText(Path.Combine(args[0], "native", "windows-manager", "ManagerForm.cs"));
                string panelSource = File.ReadAllText(Path.Combine(args[0], "native", "windows-manager", "StudioThemePanel.cs"));
                Check(ConfirmationRequired(managerSource), "destructive confirmation must keep a conservative default");
                int routineErrorPolicy = managerSource.IndexOf("private void ShowError(", StringComparison.Ordinal);
        int confirmationPolicy = managerSource.IndexOf("internal bool ConfirmAction(", StringComparison.Ordinal);
                string routineErrorBody = managerSource.Substring(routineErrorPolicy, confirmationPolicy - routineErrorPolicy);
                Check(!routineErrorBody.Contains("MessageBox.Show"), "routine ShowError must not use a modal dialog");
                Check(!panelSource.Contains("MessageBox.Show"), "theme success, help and validation must stay inline");
                IntPtr handle = form.Handle;
                object library = Read(form, "communityWorkspace");
                Set(library, "previewPrefetchConcurrency", 0);
                handle = ((Control)library).Handle;
                TabControl tabs = (TabControl)Read(form, "workspaceTabs");
                handle = tabs.Handle;
                tabs.SelectedIndex = 1;
                Call(form, "UpdateEnabled");
                protocol.Reset();
                Call(library, "RenderList", Page("ver_aaaaaaaa", "ver_bbbbbbbb", "ver_cccccccc", "ver_dddddddd"));
                object selectedPicture = Read(library, "preview");
                Check((bool)Read(selectedPicture, "hasPlaceholder") && Read(selectedPicture, "image") == null,
                    "selected card should show a palette placeholder before the network image arrives");
                IList initialCards = (IList)Read(library, "cards");
                object initialThumbnail = Read(initialCards[0], "thumbnail");
                Check((bool)Read(initialThumbnail, "hasPlaceholder") && Read(initialThumbnail, "image") == null,
                    "unloaded card should show a palette placeholder instead of an empty rectangle");
                Task first = (Task)Call(library, "PreviewAsync");
                Dictionary<string, object> a = protocol.Request(checkedRequests++, "ver_aaaaaaaa", "codex");
                Call(library, "Select", Item("ver_bbbbbbbb"));
                Task selected = (Task)Call(library, "PreviewAsync");
                protocol.Respond(a, Preview("ver_aaaaaaaa", image));
                Check((string)Read(library, "displayedPreviewId") == "", "stale selection must not overwrite right preview");
                Dictionary<string, object> b = protocol.Request(checkedRequests++, "ver_bbbbbbbb", "codex");
                protocol.Respond(b, Preview("ver_bbbbbbbb", image));
                Finish(first);
                Finish(selected);
                Check((string)Read(library, "displayedPreviewId") == "ver_bbbbbbbb", "new selection should be prioritised");
                Check(protocol.Requests().Count == checkedRequests, "only the selected card should be downloaded");

                Call(library, "Select", Item("ver_cccccccc"));
                tabs.SelectedIndex = 0;
                Task hidden = (Task)Call(library, "PreviewAsync");
                Finish(hidden);
                Check(protocol.Requests().Count == checkedRequests, "hidden page must stop prefetching");
                tabs.SelectedIndex = 1;
                Dictionary<string, object> c = protocol.Request(checkedRequests++, "ver_cccccccc", "codex");
                protocol.Respond(c, Preview("ver_cccccccc", image));

                Call(library, "RenderList", Page("ver_eeeeeeee", "ver_ffffffff"));
                Task page = (Task)Call(library, "PreviewAsync");
                Dictionary<string, object> e = protocol.Request(checkedRequests++, "ver_eeeeeeee", "codex");
                Call(library, "RenderList", Page("ver_gggggggg", "ver_hhhhhhhh"));
                protocol.Respond(e, Preview("ver_eeeeeeee", image));
                Finish(page);
                Check((string)Read(library, "displayedPreviewId") == "", "stale page must not overwrite right preview");
                Dictionary<string, object> g = protocol.Request(checkedRequests++, "ver_gggggggg", "codex");
                protocol.Respond(g, Preview("ver_gggggggg", image));
                Check((string)Read(library, "displayedPreviewId") == "ver_gggggggg", "new page must own right preview");

                Call(library, "RenderList", Page("ver_iiiiiiii", "ver_jjjjjjjj"));
                Task productPreview = (Task)Call(library, "PreviewAsync");
                Dictionary<string, object> i = protocol.Request(checkedRequests++, "ver_iiiiiiii", "codex");
                Set(form, "skinProduct", "workbuddy"); Call(library, "ResetProduct");
                Call(library, "RenderList", Page("ver_kkkkkkkk", "ver_llllllll"));
                protocol.Respond(i, Preview("ver_iiiiiiii", image));
                Finish(productPreview);
                Dictionary<string, object> k = protocol.Request(checkedRequests++, "ver_kkkkkkkk", "workbuddy");
                protocol.Respond(k, Preview("ver_kkkkkkkk", image));
                Check((string)Read(library, "displayedPreviewId") == "ver_kkkkkkkk", "new product must own right preview");

                Call(library, "Select", Item("ver_llllllll"));
                Task failed = (Task)Call(library, "PreviewAsync");
                Dictionary<string, object> l = protocol.Request(checkedRequests++, "ver_llllllll", "workbuddy");
                protocol.Respond(l, Preview("ver_llllllll", image), true);
                Finish(failed);
                Until(delegate { return !(bool)Read(library, "previewPumpRunning"); });
                Check(((Label)Read(library, "previewHint")).Text.Contains("重新预览"), "failed selection must expose retry without a blocking dialog");
                Button retryButton = (Button)Read(library, "downloadPreview");
                Check(retryButton.Enabled, "retry should remain available after image errors");
                typeof(Button).GetMethod("OnClick", Flags).Invoke(retryButton, new object[] { EventArgs.Empty });
                Dictionary<string, object> retry = protocol.Request(checkedRequests++, "ver_llllllll", "workbuddy");
                protocol.Respond(retry, Preview("ver_llllllll", image));
                Until(delegate { return !(bool)Read(library, "previewPumpRunning"); });
                Check((string)Read(library, "displayedPreviewId") == "ver_llllllll", "retry must recover selected preview");
                IList cards = (IList)Read(library, "cards");
                foreach (Control card in cards)
                {
                    card.Width = 260;
                    Check(((Control)Read(card, "title")).Width >= 130, "narrow card label should remain readable");
                    Image thumbnail = (Image)Read(card, "thumbnailImage");
                    Check(thumbnail != null && thumbnail.Width <= 288 && thumbnail.Height <= 288, "card must retain only a small decoded thumbnail");
                }

                Set(library, "previewPrefetchConcurrency", 2);
                Call(library, "RenderList", Page("ver_oooooooo", "ver_pppppppp", "ver_qqqqqqqq", "ver_rrrrrrrr"));
                Task prefetchSelected = (Task)Call(library, "PreviewAsync");
                Dictionary<string, object> o = protocol.Request(checkedRequests++, "ver_oooooooo", "workbuddy");
                Dictionary<string, object> p = protocol.Request(checkedRequests++, "ver_pppppppp", "workbuddy");
                Dictionary<string, object> q = protocol.Request(checkedRequests++, "ver_qqqqqqqq", "workbuddy");
                protocol.Respond(o, Preview("ver_oooooooo", image));
                Finish(prefetchSelected);
                protocol.Respond(p, Preview("ver_pppppppp", image));
                Dictionary<string, object> r = protocol.Request(checkedRequests++, "ver_rrrrrrrr", "workbuddy");
                protocol.Respond(q, Preview("ver_qqqqqqqq", image));
                protocol.Respond(r, Preview("ver_rrrrrrrr", image));
                Until(delegate { return (int)Read(library, "previewPrefetchRunning") == 0
                    && ((Queue<string>)Read(library, "previewPrefetchQueue")).Count == 0; });
                cards = (IList)Read(library, "cards");
                foreach (Control card in cards)
                {
                    Check(((Panel)card).Controls.Count > 0, "prefetched card layout must remain intact");
                    Image thumbnail = (Image)Read(card, "thumbnailImage");
                    Check(thumbnail != null && thumbnail.Width <= 288 && thumbnail.Height <= 288, "bounded prefetch must decode every card once");
                }
                Check((string)Read(library, "displayedPreviewId") == "ver_oooooooo", "card prefetch must not replace the selected main preview");
                Set(library, "previewPrefetchConcurrency", 0);
                Check(form.ConfirmationDialogCountForSmoke == 0, "routine preview failures must not open confirmations");

                Call(library, "RenderList", Page("ver_mmmmmmmm", "ver_nnnnnnnn"));
                Task closing = (Task)Call(library, "PreviewAsync");
                Dictionary<string, object> m = protocol.Request(checkedRequests++, "ver_mmmmmmmm", "workbuddy");
                Set(form, "closing", true);
                protocol.Respond(m, Preview("ver_mmmmmmmm", image));
                Finish(closing);
                Check(protocol.Requests().Count == checkedRequests && (string)Read(library, "displayedPreviewId") == "", "closing must discard the late image and stop requesting");
                StringBuilder observedIds = new StringBuilder();
                foreach (Dictionary<string, object> request in protocol.Requests())
                {
                    Dictionary<string, object> parameters = (Dictionary<string, object>)request["params"];
                    if (observedIds.Length > 0) observedIds.Append(',');
                    observedIds.Append((string)parameters["id"]);
                }
                Check(checkedRequests == 14, "expected all selected and bounded-prefetch checks to execute; got " + checkedRequests + " IDs=" + observedIds);
                protocol.Input.Dispose(); protocol.Bytes.Dispose();
            }
            finally
            {
                modalDialogCount = form.ConfirmationDialogCountForSmoke;
                sentinel.StandardInput.Close();
                if (!sentinel.WaitForExit(5000)) { sentinel.Kill(); sentinel.WaitForExit(); }
            }
        }
        Console.WriteLine(Json.Serialize(new { ok = true, requestsVerified = checkedRequests,
            routineModalDialogs = modalDialogCount, modalDialogCounter = "ConfirmAction invocation count; MessageBox.Show is rejected by source contract for routine paths",
            routineErrorInlineVerified = true, idleBridgeExitNoticeVerified = true, requestTimeoutVerified = true, confirmationsRequired = true,
            realClientChanges = false, networkRequests = false, appDataWrites = false, checks = 10 }));
        return 0;
    }
}
