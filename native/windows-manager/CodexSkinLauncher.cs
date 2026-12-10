using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;

[assembly: AssemblyTitle("Xiaox Codex 皮肤启动入口")]
[assembly: AssemblyDescription("Xiaox Codex Skin Studio 随包启动运行时")]
[assembly: AssemblyProduct("Xiaox Codex Skin Studio")]

namespace HeiGe.WindowsManager
{
    // Bundled runtime only: the user-facing application remains Skin Studio.
    // This ordinary EXE shortcut requires no manager window or command shell.
    internal static class CodexSkinLauncher
    {
        private const int DefaultTimeoutMilliseconds = 300000;
        private const string TestTimeoutEnvironmentVariable = "HEIGE_XIAOX_LAUNCHER_TIMEOUT_MS";

        [STAThread]
        internal static int Main(string[] args)
        {
            // No arbitrary paths, programs, shell arguments or product overrides.
            bool apply = args.Length == 1 && String.Equals(args[0], "--apply", StringComparison.Ordinal);
            if (args.Length != 0 && !apply) return 64;
            try
            {
                string runtime = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                string root = Directory.GetParent(runtime).FullName;
                string entry = Path.Combine(root, "scripts", "windows",
                    apply ? "apply.ps1" : "open-codex.ps1");
                string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
                string powershell = Path.Combine(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
                CheckPath(root);
                CheckPath(entry);
                if (!File.Exists(entry) || !File.Exists(powershell)) throw new IOException("皮肤启动依赖缺失，请使用 Xiaox 工作室重新应用主题。");
                ProcessStartInfo info = new ProcessStartInfo(powershell,
                    "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + entry + "\"")
                {
                    WorkingDirectory = root,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                info.EnvironmentVariables["HEIGE_SKIN_APP"] = "codex";
                info.EnvironmentVariables["HEIGE_SKIN_NO_RESTART"] = "1";
                if (apply)
                {
                    info.EnvironmentVariables["HEIGE_NO_PAUSE"] = "1";
                    info.EnvironmentVariables.Remove("HEIGE_SHOW_PAUSE_HINT");
                }
                info.EnvironmentVariables.Remove("HEIGE_WINDOWS_APP_IDENTITY");
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                info.EnvironmentVariables.Remove("NODE_PATH");
                info.EnvironmentVariables["PSModulePath"] = PrependModulePath(
                    Path.Combine(Path.GetDirectoryName(powershell), "Modules"),
                    info.EnvironmentVariables["PSModulePath"]);
                int timeoutMilliseconds = GetTimeoutMilliseconds();
                using (Process process = Process.Start(info))
                {
                    if (!process.WaitForExit(timeoutMilliseconds))
                    {
                        TerminateOwnedPowerShell(process);
                        string message = "无法恢复 Codex 皮肤。\r\n\r\nCodex 皮肤启动超时（timeout）："
                            + timeoutMilliseconds.ToString(CultureInfo.InvariantCulture)
                            + " ms 内未完成，已结束本次启动器创建的 PowerShell 根进程；"
                            + "未枚举或结束后代，Codex / WorkBuddy 不会被该清理操作终止。";
                        try { Console.OutputEncoding = new UTF8Encoding(false); Console.Error.WriteLine(message); } catch { }
                        string logPath = WriteFailureLog(message);
                        if (!String.IsNullOrEmpty(logPath))
                        {
                            try { Console.Error.WriteLine("故障记录：" + logPath); } catch { }
                        }
                        return 124;
                    }
                    return process.ExitCode;
                }
            }
            catch (Exception error)
            {
                string message = "无法恢复 Codex 皮肤。\r\n\r\n" + error.Message;
                try { Console.OutputEncoding = new UTF8Encoding(false); Console.Error.WriteLine(message); } catch { }
                string logPath = WriteFailureLog(message);
                if (!String.IsNullOrEmpty(logPath))
                {
                    try { Console.Error.WriteLine("故障记录：" + logPath); } catch { }
                }
                return 1;
            }
        }

        private static int GetTimeoutMilliseconds()
        {
            string configured = Environment.GetEnvironmentVariable(TestTimeoutEnvironmentVariable);
            if (String.IsNullOrWhiteSpace(configured)) return DefaultTimeoutMilliseconds;
            if (!IsNativeLauncherFixture())
            {
                throw new InvalidOperationException(TestTimeoutEnvironmentVariable
                    + " 仅允许隔离测试入口 NativeSkinLauncherFixture 使用。");
            }
            int value;
            if (!Int32.TryParse(configured, NumberStyles.None, CultureInfo.InvariantCulture, out value)
                || value < 200 || value > DefaultTimeoutMilliseconds)
            {
                throw new ArgumentOutOfRangeException(TestTimeoutEnvironmentVariable,
                    "启动超时必须是 200 到 300000 之间的整数毫秒。");
            }
            return value;
        }

        private static bool IsNativeLauncherFixture()
        {
            Assembly entryAssembly = Assembly.GetEntryAssembly();
            if (entryAssembly == null || entryAssembly.EntryPoint == null) return false;
            Type entryType = entryAssembly.EntryPoint.DeclaringType;
            return entryType != null
                && String.Equals(entryType.FullName, "HeiGe.WindowsManager.NativeSkinLauncherFixture",
                    StringComparison.Ordinal);
        }

        private static void TerminateOwnedPowerShell(Process process)
        {
            // Kill only the exact Process instance created above. A /T tree
            // kill could also terminate a Codex or WorkBuddy process launched
            // by the script before it hung, so descendants are deliberately
            // left to Windows after their PowerShell root exits.
            try { if (!process.HasExited) process.Kill(); }
            catch { }
            try { process.WaitForExit(5000); } catch { }
        }

        private static string WriteFailureLog(string message)
        {
            try
            {
                string appData = Environment.GetEnvironmentVariable("APPDATA");
                if (String.IsNullOrWhiteSpace(appData)) appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                if (String.IsNullOrWhiteSpace(appData)) return null;
                string stateDirectory = Path.GetFullPath(Path.Combine(appData, "HeiGeCodexSkinStudio"));
                if (!Path.IsPathRooted(stateDirectory) || stateDirectory.StartsWith(@"\\", StringComparison.Ordinal)) return null;
                DriveInfo drive = new DriveInfo(Path.GetPathRoot(stateDirectory));
                if (drive.DriveType != DriveType.Fixed || !SafeDirectory(stateDirectory)) return null;
                Directory.CreateDirectory(stateDirectory);
                if (!SafeDirectory(stateDirectory)) return null;
                string logPath = Path.Combine(stateDirectory, "launcher-failure.log");
                if (File.Exists(logPath) && (File.GetAttributes(logPath) & FileAttributes.ReparsePoint) != 0) return null;
                if (message.Length > 4000) message = message.Substring(0, 4000);
                string entry = DateTimeOffset.Now.ToString("o") + " [XiaoxCodexLauncher.exe] " + message + Environment.NewLine;
                byte[] bytes = new UTF8Encoding(false).GetBytes(entry);
                using (FileStream stream = new FileStream(logPath, FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read))
                {
                    if (stream.Length > 32768) stream.SetLength(0);
                    stream.Position = stream.Length;
                    stream.Write(bytes, 0, bytes.Length);
                    stream.Flush();
                }
                return logPath;
            }
            catch { return null; }
        }

        private static bool SafeDirectory(string path)
        {
            try
            {
                string root = Path.GetPathRoot(path);
                string current = root;
                if (Directory.Exists(current) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) return false;
                foreach (string part in path.Substring(root.Length).Split(new[] { Path.DirectorySeparatorChar }, StringSplitOptions.RemoveEmptyEntries))
                {
                    current = Path.Combine(current, part);
                    if (Directory.Exists(current) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) return false;
                }
                return true;
            }
            catch { return false; }
        }

        private static void CheckPath(string path)
        {
            if (path.IndexOfAny(new[] { '\0', '\r', '\n', '"' }) >= 0 || path.StartsWith("\\\\", StringComparison.Ordinal))
                throw new IOException("启动入口必须位于本机规范路径。");
            for (string current = Path.GetFullPath(path); !String.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
            {
                if ((File.Exists(current) || Directory.Exists(current)) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("启动入口与依赖不能是重解析点。");
            }
        }

        private static string PrependModulePath(string systemModules, string existing)
        {
            List<string> paths = new List<string>();
            AddDistinctPath(paths, systemModules);
            if (!String.IsNullOrEmpty(existing))
            {
                foreach (string path in existing.Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries))
                    AddDistinctPath(paths, path);
            }
            return String.Join(";", paths.ToArray());
        }

        private static void AddDistinctPath(List<string> paths, string path)
        {
            string candidate = path == null ? String.Empty : path.Trim().TrimEnd('\\', '/');
            if (candidate.Length == 0) return;
            foreach (string existing in paths)
            {
                if (String.Equals(existing, candidate, StringComparison.OrdinalIgnoreCase)) return;
            }
            paths.Add(candidate);
        }
    }
}
