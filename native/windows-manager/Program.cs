using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("Xiaox Codex Skin Studio")]
[assembly: AssemblyDescription("基于 HeiGe 的 Codex / WorkBuddy 皮肤工作室、社区主题库与更新接管")]
[assembly: AssemblyCompany("Xiaox · HeiGe local fork")]
[assembly: AssemblyProduct("Xiaox Codex Skin Studio")]
[assembly: AssemblyVersion("0.5.6.0")]
[assembly: AssemblyFileVersion("0.5.6.0")]

namespace HeiGe.WindowsManager
{
    internal static class Program
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        private static readonly SecurityIdentifier UserSid = WindowsIdentity.GetCurrent().User;
        private static readonly SecurityIdentifier SystemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        private static readonly SecurityIdentifier AdminSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);

        [STAThread]
        private static int Main(string[] args)
        {
            string report = null;
            bool test = false;
            try
            {
                AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
                AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                string cache = null;
                bool uiTest = false;
                for (int index = 0; index < args.Length; index++)
                {
                    if (args[index] == "--self-test" && !test) test = true;
                    else if (args[index] == "--smoke-ui" && !test) { test = true; uiTest = true; }
                    else if (args[index] == "--cache-root" && cache == null && index + 1 < args.Length) cache = args[++index];
                    else if (args[index] == "--report" && report == null && index + 1 < args.Length) report = args[++index];
                    else throw new ArgumentException("无法识别启动参数。请直接双击 EXE 使用。 ");
                }
                if ((!test && (cache != null || report != null)) || (test && (cache == null || report == null)))
                    throw new ArgumentException("自检必须指定隔离 --cache-root 和 --report；正常启动不接受这些参数。");

                string cacheRoot = cache ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "XiaoxCodexSkinStudio");
                string payloadRoot = test ? PreparePayload(cacheRoot) : null;
                if (test)
                {
                    string executableSha256;
                    using (FileStream executable = new FileStream(Assembly.GetExecutingAssembly().Location, FileMode.Open, FileAccess.Read, FileShare.Read))
                        executableSha256 = Digest(executable);
                    string nodeVersion = RunSmokeCommand(payloadRoot, "--version");
                    string help = RunSmokeCommand(payloadRoot, "\"" + Path.Combine(payloadRoot, "src", "update-control-cli.mjs") + "\" help");
                    if (nodeVersion.Trim() != BuildInfo.NodeVersion || !help.Contains("HeiGe"))
                        throw new InvalidDataException("嵌入运行时或管理入口自检失败。");
                    Dictionary<string, object> studio = (Dictionary<string, object>)Json.DeserializeObject(RunSmokeCommand(payloadRoot, "\"" + Path.Combine(payloadRoot, "scripts", "windows", "studio-self-test.mjs") + "\""));
                    if (!Convert.ToBoolean(studio["ok"]) || Convert.ToInt32(studio["themeCount"]) != 13 || Convert.ToInt32(studio["pngPreviewCount"]) != 13 || (string)studio["product"] != "Xiaox Codex Skin Studio"
                        || !Convert.ToBoolean(studio["independentProductLibraries"]) || !Convert.ToBoolean(studio["webpDecoderVerified"]))
                        throw new InvalidDataException("完整工作室或真实主题图库自检失败。");
                    if (!uiTest)
                    {
                        WriteReport(report, new { ok = true, mode = "self-test", product = "Xiaox Codex Skin Studio", version = BuildInfo.Version, nodeVersion = nodeVersion.Trim(),
                            checkedAt = DateTime.UtcNow.ToString("o"), payloadRoot = payloadRoot, payloadSha256 = BuildInfo.PayloadSha256, executableSha256 = executableSha256,
                            filesVerified = ManifestFiles().Count, studio = studio, realClientChanges = false });
                        return 0;
                    }
                    using (ManagerForm form = new ManagerForm(payloadRoot, true))
                    using (System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 1200 })
                    {
                        bool succeeded = false;
                        timer.Tick += async delegate
                        {
                            timer.Stop();
                            try
                            {
                                if (!form.UiReady || form.UiWorkspaceHeight < 400 || form.UiActivityHeight < 40 || form.UiThemeCount != 13 || form.UiDecodedPreviewCount < 1 || form.UiSelectedPageName != "studio"
                                    || form.UiProduct != "codex" || form.UiSkinRequestProduct != "codex" || form.UiLibraryItemCount != 3 || form.UiLibraryDecodedPreviewCount != 1)
                                    throw new InvalidOperationException("工作室布局、默认图库或真实主题预览未完成渲染。");
                                string image = Path.ChangeExtension(Path.GetFullPath(report), ".png");
                                string codexThemeId = form.SelectDifferentSmokeTheme();
                                await form.ApplySmokeThemeAsync();
                                if (String.IsNullOrEmpty(codexThemeId) || form.UiLastSkinApplyProduct != "codex" || form.UiLastSkinApplyThemeId != codexThemeId
                                    || form.UiSelectedSkinThemeId != codexThemeId || form.UiActiveSkinThemeId != codexThemeId || form.UiSkinMode != "active")
                                    throw new InvalidOperationException("Codex 自检应用链未确认请求主题、选中主题、活动主题与 active 状态一致。");
                                CaptureForm(form, image);
                                string libraryImage = Path.Combine(Path.GetDirectoryName(image), Path.GetFileNameWithoutExtension(image) + "-library.png");
                                form.SelectSmokePage("library");
                                CaptureForm(form, libraryImage);
                                form.SelectSmokeProduct("workbuddy");
                                if (form.UiProduct != "workbuddy" || form.UiSkinRequestProduct != "workbuddy" || form.UiThemeCount != 13 || form.UiDecodedPreviewCount < 1
                                    || form.UiLibraryItemCount != 3 || form.UiLibraryDecodedPreviewCount != 1)
                                    throw new InvalidOperationException("WorkBuddy 目标与共享主题库、独立状态未完整渲染。");
                                string workbuddyLibraryImage = Path.Combine(Path.GetDirectoryName(image), Path.GetFileNameWithoutExtension(image) + "-workbuddy-library.png");
                                CaptureForm(form, workbuddyLibraryImage);
                                form.SelectSmokePage("studio");
                                string workbuddyThemeId = form.SelectDifferentSmokeTheme();
                                await form.ApplySmokeThemeAsync();
                                if (String.IsNullOrEmpty(workbuddyThemeId) || form.UiLastSkinApplyProduct != "workbuddy" || form.UiLastSkinApplyThemeId != workbuddyThemeId
                                    || form.UiSelectedSkinThemeId != workbuddyThemeId || form.UiActiveSkinThemeId != workbuddyThemeId || form.UiSkinMode != "active")
                                    throw new InvalidOperationException("WorkBuddy 自检应用链未确认请求主题、选中主题、活动主题与 active 状态一致。");
                                string workbuddyImage = Path.Combine(Path.GetDirectoryName(image), Path.GetFileNameWithoutExtension(image) + "-workbuddy.png");
                                CaptureForm(form, workbuddyImage);
                                string updatesImage = Path.Combine(Path.GetDirectoryName(image), Path.GetFileNameWithoutExtension(image) + "-updates.png");
                                form.SelectSmokePage("updates");
                                CaptureForm(form, updatesImage);
                                string aboutImage = Path.Combine(Path.GetDirectoryName(image), Path.GetFileNameWithoutExtension(image) + "-about.png");
                                form.SelectSmokePage("about");
                                CaptureForm(form, aboutImage);
                                form.SelectSmokePage("studio");
                                form.SelectSmokeProduct("codex");
                                WriteReport(report, new { ok = true, mode = "smoke-ui", product = "Xiaox Codex Skin Studio", version = BuildInfo.Version, nodeVersion = nodeVersion.Trim(), payloadRoot = payloadRoot,
                                    checkedAt = DateTime.UtcNow.ToString("o"), payloadSha256 = BuildInfo.PayloadSha256, executableSha256 = executableSha256,
                                    themeCount = form.UiThemeCount, decodedPreviewCount = form.UiDecodedPreviewCount, defaultPage = "studio", defaultProduct = "codex", verifiedProducts = new string[] { "codex", "workbuddy" },
                                    uiApplyProtocolVerifiedProducts = new string[] { "codex", "workbuddy" }, uiApplyBridge = "in-memory-fixture", liveSkinApplyTested = false,
                                    routineModalDialogs = form.UiConfirmationDialogCount, modalDialogCounter = "ConfirmAction invocation count; routine errors are checked separately",
                                    confirmationsRequired = true, destructiveActionsExercised = false,
                                    codexAppliedThemeId = codexThemeId, workbuddyAppliedThemeId = workbuddyThemeId,
                                    libraryItems = form.UiLibraryItemCount, libraryDecodedPreviews = form.UiLibraryDecodedPreviewCount, libraryFixturesOffline = true,
                                    screenshot = image, libraryScreenshot = libraryImage, workbuddyScreenshot = workbuddyImage, workbuddyLibraryScreenshot = workbuddyLibraryImage,
                                    updatesScreenshot = updatesImage, aboutScreenshot = aboutImage, realClientChanges = false });
                                succeeded = true;
                            }
                            catch (Exception error) { WriteReport(report, new { ok = false, message = error.Message }); }
                            form.Close();
                        };
                        form.Shown += delegate { timer.Start(); };
                        Application.Run(form);
                        return succeeded ? 0 : 1;
                    }
                }

                bool created;
                using (Mutex mutex = new Mutex(true, "Local\\XiaoxCodexSkinStudio-" + UserSid.Value, out created))
                {
                    if (!created)
                    {
                        ActivateExistingStudio();
                        return 0;
                    }
                    try
                    {
                        payloadRoot = PreparePayload(cacheRoot);
                        Application.Run(new ManagerForm(payloadRoot));
                    }
                    finally { mutex.ReleaseMutex(); }
                }
                return 0;
            }
            catch (Exception error)
            {
                if (test && report != null)
                {
                    try { WriteReport(report, new { ok = false, message = error.Message }); } catch { }
                }
                else MessageBox.Show("无法启动 Xiaox Codex Skin Studio：\r\n\r\n" + error.Message, "Xiaox Codex Skin Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        private static void ActivateExistingStudio()
        {
            try
            {
                IntPtr found = IntPtr.Zero;
                if (!EnumWindows(delegate(IntPtr window, IntPtr unused)
                {
                    if (!IsWindowVisible(window)) return true;
                    StringBuilder title = new StringBuilder(512);
                    if (GetWindowText(window, title, title.Capacity) > 0 && title.ToString().StartsWith("Xiaox Codex Skin Studio", StringComparison.OrdinalIgnoreCase))
                    {
                        found = window;
                        return false;
                    }
                    return true;
                }, IntPtr.Zero)) return;
                if (found == IntPtr.Zero) return;
                if (IsIconic(found)) ShowWindow(found, 9);
                SetForegroundWindow(found);
            }
            catch { }
        }

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr unused);
        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr window, StringBuilder title, int capacity);
        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr window, int command);
        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr window);
        private delegate bool EnumWindowsProc(IntPtr window, IntPtr unused);

        private static void CaptureForm(ManagerForm form, string path)
        {
            form.PerformLayout();
            form.Refresh();
            using (Bitmap bitmap = new Bitmap(form.Width, form.Height))
            {
                form.DrawToBitmap(bitmap, new Rectangle(0, 0, bitmap.Width, bitmap.Height));
                bitmap.Save(path, System.Drawing.Imaging.ImageFormat.Png);
            }
        }

        private static void WriteReport(string path, object value)
        {
            string absolute = LocalAbsolutePath(path);
            CheckNoReparse(Path.GetDirectoryName(absolute));
            if (File.Exists(absolute) && (File.GetAttributes(absolute) & FileAttributes.ReparsePoint) != 0) throw new IOException("报告路径不能是链接。");
            File.WriteAllText(absolute, Json.Serialize(value), new UTF8Encoding(false));
        }

        private static string RunSmokeCommand(string payloadRoot, string arguments)
        {
            ProcessStartInfo info = new ProcessStartInfo(Path.Combine(payloadRoot, "runtime", "node.exe"), arguments)
            {
                WorkingDirectory = payloadRoot,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            using (Process process = Process.Start(info))
            {
                var output = process.StandardOutput.ReadToEndAsync();
                var error = process.StandardError.ReadToEndAsync();
                if (!process.WaitForExit(30000))
                {
                    TerminateProcessTree(process);
                    throw new TimeoutException("运行时自检超时，已清理临时子进程。");
                }
                if (!Task.WaitAll(new Task[] { output, error }, 5000))
                {
                    TerminateProcessTree(process);
                    throw new TimeoutException("运行时自检输出未在期限内关闭，已清理临时子进程。");
                }
                if (process.ExitCode != 0) throw new InvalidOperationException("运行时自检失败：" + error.Result);
                return output.Result;
            }
        }

        private static void TerminateProcessTree(Process process)
        {
            try
            {
                string taskkill = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "taskkill.exe");
                if (File.Exists(taskkill))
                {
                    ProcessStartInfo info = new ProcessStartInfo(taskkill, "/PID " + process.Id + " /T /F")
                    {
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WindowStyle = ProcessWindowStyle.Hidden,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true
                    };
                    using (Process cleanup = Process.Start(info))
                    {
                        if (cleanup != null) cleanup.WaitForExit(5000);
                    }
                }
            }
            catch { }
            try
            {
                if (!process.HasExited) process.Kill();
            }
            catch { }
            try { process.WaitForExit(5000); } catch { }
        }

        private static string LocalAbsolutePath(string path)
        {
            if (String.IsNullOrWhiteSpace(path) || path.IndexOfAny(new[] { '\0', '\r', '\n' }) >= 0 || !Path.IsPathRooted(path) || path.StartsWith("\\\\", StringComparison.Ordinal))
                throw new IOException("运行目录必须是本机绝对路径。");
            string absolute = Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar);
            DriveInfo drive = new DriveInfo(Path.GetPathRoot(absolute));
            if (drive.DriveType != DriveType.Fixed) throw new IOException("运行目录必须位于本机固定磁盘。");
            return absolute;
        }

        private static void CheckNoReparse(string path)
        {
            for (DirectoryInfo item = new DirectoryInfo(path); item != null; item = item.Parent)
                if (item.Exists && (item.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("运行目录及祖先不能是链接或重解析点：" + item.FullName);
        }

        private static void EnsurePrivateDirectory(string path)
        {
            CheckNoReparse(path);
            if (!Directory.Exists(path))
            {
                DirectorySecurity security = new DirectorySecurity();
                security.SetOwner(UserSid);
                security.SetAccessRuleProtection(true, false);
                foreach (SecurityIdentifier sid in new[] { UserSid, SystemSid, AdminSid })
                    security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                Directory.CreateDirectory(path, security);
            }
            CheckNoReparse(path);
            DirectorySecurity existing = Directory.GetAccessControl(path);
            if (!UserSid.Equals(existing.GetOwner(typeof(SecurityIdentifier)))) throw new IOException("运行缓存不属于当前用户。");
            foreach (FileSystemAccessRule rule in existing.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                if (rule.AccessControlType == AccessControlType.Allow && !UserSid.Equals(rule.IdentityReference) && !SystemSid.Equals(rule.IdentityReference) && !AdminSid.Equals(rule.IdentityReference))
                    throw new IOException("运行缓存权限不是私有权限，请选择安全目录或移除旧缓存后重试。");
        }

        private static List<Dictionary<string, object>> ManifestFiles()
        {
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.manifest.json"))
            using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
            {
                Dictionary<string, object> manifest = (Dictionary<string, object>)Json.DeserializeObject(reader.ReadToEnd());
                if (Convert.ToInt32(manifest["schemaVersion"]) != 1 || (string)manifest["version"] != BuildInfo.Version) throw new InvalidDataException("内嵌清单版本错误。");
                object[] files = (object[])manifest["files"];
                if (files.Length < 10 || files.Length > 10000) throw new InvalidDataException("内嵌清单大小错误。");
                var result = files.Cast<Dictionary<string, object>>().ToList();
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var file in result)
                {
                    string path = (string)file["path"];
                    if (path.Contains("\\") || path.Contains(":") || path.StartsWith("/", StringComparison.Ordinal) || path.Split('/').Any(part => part.Length == 0 || part == "." || part == "..") || !seen.Add(path))
                        throw new InvalidDataException("内嵌文件路径无效。");
                    long size = Convert.ToInt64(file["size"]);
                    if (size < 0 || size > 256 * 1024 * 1024 || ((string)file["sha256"]).Length != 64) throw new InvalidDataException("内嵌文件摘要无效。");
                }
                return result;
            }
        }

        private static string Digest(Stream stream)
        {
            using (SHA256 hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        private static string PreparePayload(string selectedRoot)
        {
            string cacheRoot = LocalAbsolutePath(selectedRoot);
            EnsurePrivateDirectory(cacheRoot);
            string final = Path.Combine(cacheRoot, BuildInfo.PayloadSha256.Substring(0, 16));
            List<Dictionary<string, object>> files = ManifestFiles();
            if (Directory.Exists(final)) { VerifyPayload(final, files); return final; }
            string stage = Path.Combine(cacheRoot, ".stage-" + Guid.NewGuid().ToString("N"));
            EnsurePrivateDirectory(stage);
            try
            {
                using (Stream embedded = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                {
                    if (Digest(embedded) != BuildInfo.PayloadSha256) throw new InvalidDataException("内嵌运行包摘要校验失败。");
                    embedded.Position = 0;
                    using (ZipArchive archive = new ZipArchive(embedded, ZipArchiveMode.Read))
                    {
                        if (archive.Entries.Count != files.Count) throw new InvalidDataException("内嵌运行包文件数量不一致。");
                        var entries = new Dictionary<string, ZipArchiveEntry>(StringComparer.Ordinal);
                        foreach (ZipArchiveEntry entry in archive.Entries)
                        {
                            if (entries.ContainsKey(entry.FullName)) throw new InvalidDataException("内嵌运行包包含重复文件。");
                            entries.Add(entry.FullName, entry);
                        }
                        foreach (var file in files)
                        {
                            string relative = (string)file["path"];
                            ZipArchiveEntry entry;
                            if (!entries.TryGetValue(relative, out entry) || entry.Length != Convert.ToInt64(file["size"])) throw new InvalidDataException("内嵌运行包文件不匹配。");
                            string target = Path.GetFullPath(Path.Combine(stage, relative.Replace('/', Path.DirectorySeparatorChar)));
                            if (!target.StartsWith(stage + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("运行包路径越界。");
                            Directory.CreateDirectory(Path.GetDirectoryName(target));
                            using (Stream source = entry.Open())
                            using (FileStream destination = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None)) source.CopyTo(destination);
                        }
                    }
                }
                VerifyPayload(stage, files);
                if (Directory.Exists(final)) VerifyPayload(final, files);
                else Directory.Move(stage, final);
                return final;
            }
            finally
            {
                if (Directory.Exists(stage))
                {
                    CheckNoReparse(stage);
                    if (Path.GetDirectoryName(Path.GetFullPath(stage)) != cacheRoot || !Path.GetFileName(stage).StartsWith(".stage-", StringComparison.Ordinal)) throw new IOException("临时目录清理路径无效。");
                    CheckTreeNoReparse(stage);
                    Directory.Delete(stage, true);
                }
            }
        }

        private static void CheckTreeNoReparse(string path)
        {
            foreach (string entry in Directory.EnumerateFileSystemEntries(path))
            {
                FileAttributes attributes = File.GetAttributes(entry);
                if ((attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("缓存中出现链接，已停止操作。");
                if ((attributes & FileAttributes.Directory) != 0) CheckTreeNoReparse(entry);
            }
        }

        private static void VerifyPayload(string root, List<Dictionary<string, object>> files)
        {
            CheckNoReparse(root);
            CheckTreeNoReparse(root);
            HashSet<string> expected = new HashSet<string>(files.Select(file => (string)file["path"]), StringComparer.OrdinalIgnoreCase);
            string prefix = root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string[] actualFiles = Directory.GetFiles(root, "*", SearchOption.AllDirectories);
            if (actualFiles.Length != files.Count || actualFiles.Any(path => !expected.Contains(path.Substring(prefix.Length).Replace(Path.DirectorySeparatorChar, '/'))))
                throw new InvalidDataException("运行缓存包含清单以外的文件，请移除对应运行缓存后重新启动。");
            foreach (var file in files)
            {
                string path = Path.Combine(root, ((string)file["path"]).Replace('/', Path.DirectorySeparatorChar));
                FileInfo info = new FileInfo(path);
                if (!info.Exists || info.Length != Convert.ToInt64(file["size"])) throw new InvalidDataException("运行文件缺失或被修改，请移除对应运行缓存后重新启动：" + (string)file["path"]);
                using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                    if (Digest(stream) != (string)file["sha256"]) throw new InvalidDataException("运行文件摘要不匹配：" + (string)file["path"]);
            }
        }
    }
}
