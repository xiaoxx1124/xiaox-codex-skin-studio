using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Xml;

[assembly: AssemblyTitle("Xiaox Codex Skin Studio 后台控制器入口")]
[assembly: AssemblyDescription("Xiaox Codex Skin Studio 无窗口常驻控制器启动器")]
[assembly: AssemblyProduct("Xiaox Codex Skin Studio")]

namespace HeiGe.WindowsManager
{
    // Task Scheduler executes this GUI-subsystem EXE. It starts the packaged
    // console runtime with no window, waits for it, and preserves its exit code.
    internal static class XiaoxCodexController
    {
        [STAThread]
        internal static int Main(string[] args)
        {
            try
            {
                bool ephemeral = args != null && args.Length > 0 && args[0] == "controller"
                    && args.Length > 1 && args[1] == "--ephemeral";
                if (ephemeral)
                {
                    ValidateEphemeralArguments(args);
                    StartNode(args, true, null);
                    return 0;
                }
#if XIAOX_CONTROLLER_TEST
                string fixture = Environment.GetEnvironmentVariable("XIAOX_CONTROLLER_FIXTURE");

#endif
                ValidateArguments(args);
#if XIAOX_CONTROLLER_TEST
                if (Environment.GetEnvironmentVariable("XIAOX_CONTROLLER_FIXTURE") == "exit")
                    return 37;
#endif
                return StartNode(args, false, args[7]);
            }
            catch (Exception error)
            {
                WriteFailureLog(error.Message);
                return 1;
            }
        }

        private static int StartNode(string[] args, bool ephemeral, string stateDirectory)
        {
            string runtime = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string root = Directory.GetParent(runtime).FullName;
            string node = Path.Combine(runtime, "node.exe");
            string cli = Path.Combine(root, "src", "cli.mjs");
            CheckPath(root);
            CheckPath(cli);
            if (!File.Exists(cli)) throw new IOException("后台控制器运行依赖缺失。");
            if (!File.Exists(node))
            {
                if (ephemeral) throw new IOException("临时控制器随包 Node.js 运行时缺失。");
                node = ReadBoundNodePath(stateDirectory);
            }
            CheckExecutablePath(node);

            StringBuilder command = new StringBuilder(Quote(cli));
            foreach (string argument in args) command.Append(' ').Append(Quote(argument));
            ProcessStartInfo info = new ProcessStartInfo(node, command.ToString())
            {
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            using (Process process = Process.Start(info))
            {
                if (process == null) throw new InvalidOperationException("无法启动后台控制器运行时。");
                if (ephemeral) return 0;
                process.WaitForExit();
                return process.ExitCode;
            }
        }

        private static void ValidateEphemeralArguments(string[] args)
        {
            if (args == null || args.Length < 6 || args[0] != "controller" || args[1] != "--ephemeral"
                || args[2] != "--port")
                throw new ArgumentException("临时控制器参数无效。");
            int port;
            if (!Int32.TryParse(args[3], NumberStyles.None, CultureInfo.InvariantCulture, out port)
                || port < 1024 || port > 65535)
                throw new ArgumentException("临时控制器端口无效。");
            int index = 4;
            bool appSeen = false;
            bool onceSeen = false;
            while (index < args.Length)
            {
                if (!appSeen && args[index] == "--app" && index + 1 < args.Length
                    && (args[index + 1] == "codex" || args[index + 1] == "workbuddy"))
                {
                    appSeen = true;
                    index += 2;
                    continue;
                }
                if (!onceSeen && args[index] == "--once")
                {
                    onceSeen = true;
                    index++;
                    continue;
                }
                throw new ArgumentException("临时控制器参数无效。");
            }
            foreach (string argument in args)
                if (argument.IndexOfAny(new[] { '\0', '\r', '\n' }) >= 0)
                    throw new ArgumentException("临时控制器参数包含无效字符。");
        }

        private static void ValidateArguments(string[] args)
        {
            if (args == null || args.Length != 10 || args[0] != "controller"
                || args[1] != "--background" || args[2] != "--platform" || args[3] != "windows"
                || args[4] != "--task-name" || args[6] != "--state-directory" || args[8] != "--port")
                throw new ArgumentException("后台控制器参数无效。");
            if (args[5] != "HeiGe Codex Skin Studio Controller"
                && !Regex.IsMatch(args[5], "^HeiGe Codex Skin Studio Test [0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", RegexOptions.CultureInvariant))
                throw new ArgumentException("后台控制器任务名无效。");
            if (!Path.IsPathRooted(args[7]) || args[7].IndexOfAny(new[] { '\0', '\r', '\n', '"' }) >= 0
                || args[7].StartsWith(@"\\", StringComparison.Ordinal))
                throw new ArgumentException("后台控制器状态目录无效。");
            int port;
            if (!Int32.TryParse(args[9], NumberStyles.None, CultureInfo.InvariantCulture, out port)
                || port < 1024 || port > 65535)
                throw new ArgumentException("后台控制器端口无效。");
            foreach (string argument in args)
                if (argument.IndexOfAny(new[] { '\0', '\r', '\n' }) >= 0)
                    throw new ArgumentException("后台控制器参数包含无效字符。");
        }

        private static string ReadBoundNodePath(string stateDirectory)
        {
            CheckPath(stateDirectory);
            if (!Directory.Exists(stateDirectory)) throw new IOException("后台控制器状态目录缺失。");
            string identityPath = Path.Combine(Path.GetFullPath(stateDirectory), "controller-identity.json");
            CheckPath(identityPath);
            if (!File.Exists(identityPath)) throw new IOException("后台控制器 Node.js 绑定缺失，请重新注册常驻任务。");
            try
            {
                using (FileStream stream = new FileStream(identityPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    if (stream.Length <= 0 || stream.Length > 16384)
                        throw new IOException("后台控制器身份文件无效。");
                    XmlDictionaryReader jsonReader = JsonReaderWriterFactory.CreateJsonReader(
                        stream, XmlDictionaryReaderQuotas.Max);
                    List<string> fieldNames = new List<string>();
                    List<string> fieldValues = new List<string>();
                    using (jsonReader)
                    {
                        jsonReader.ReadStartElement("root");
                        while (jsonReader.MoveToContent() == XmlNodeType.Element)
                        {
                            string name = jsonReader.LocalName;
                            string value = jsonReader.ReadElementContentAsString(name, String.Empty);
                            fieldNames.Add(name);
                            fieldValues.Add(value);
                        }
                        jsonReader.ReadEndElement();
                        if (jsonReader.ReadState != ReadState.EndOfFile)
                            throw new SerializationException("Trailing identity JSON content.");
                    }
                    if (fieldNames.Count != 4) throw new IOException("后台控制器身份文件架构无效。");
                    Dictionary<string, string> fields = new Dictionary<string, string>(StringComparer.Ordinal);
                    for (int index = 0; index < fieldNames.Count; index++)
                    {
                        string name = fieldNames[index];
                        string value = fieldValues[index];
                        if (String.IsNullOrEmpty(name) || fields.ContainsKey(name) || value == null)
                            throw new IOException("后台控制器身份文件字段无效。");
                        fields.Add(name, value);
                    }
                    string version;
                    string taskName;
                    string appIdentityToken;
                    string node;
                    if (!fields.TryGetValue("schemaVersion", out version)
                        || !fields.TryGetValue("taskName", out taskName)
                        || !fields.TryGetValue("appIdentityToken", out appIdentityToken)
                        || !fields.TryGetValue("nodePath", out node))
                        throw new IOException("后台控制器身份文件字段无效。");
                    if (version != "2" || String.IsNullOrWhiteSpace(node))
                        throw new IOException("后台控制器身份文件版本无效。");
                    return node;
                }
            }
            catch (SerializationException error)
            {
                throw new IOException("后台控制器身份文件无效。", error);
            }
            catch (XmlException error)
            {
                throw new IOException("后台控制器身份文件无效。", error);
            }
            catch (ArgumentException error)
            {
                throw new IOException("后台控制器身份文件无效。", error);
            }
            catch (InvalidDataContractException error)
            {
                throw new IOException("后台控制器身份文件无效。", error);
            }
        }

        private static void CheckExecutablePath(string path)
        {
            CheckPath(path);
            string fullPath = Path.GetFullPath(path);
            if (!String.Equals(fullPath, path, StringComparison.OrdinalIgnoreCase)
                || String.Equals(fullPath, Path.GetPathRoot(fullPath), StringComparison.OrdinalIgnoreCase)
                || !String.Equals(Path.GetExtension(fullPath), ".exe", StringComparison.OrdinalIgnoreCase)
                || !File.Exists(fullPath))
                throw new IOException("后台控制器 Node.js 路径必须是已存在的 EXE 普通文件。");
            using (FileStream stream = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                byte[] header = new byte[64];
                if (stream.Read(header, 0, header.Length) != header.Length
                    || header[0] != 'M' || header[1] != 'Z')
                    throw new IOException("后台控制器 Node.js 不是有效的 Windows 可执行文件。");
            }
        }

        private static string Quote(string value)
        {
            StringBuilder result = new StringBuilder("\"");
            int backslashes = 0;
            foreach (char character in value)
            {
                if (character == '\\') { backslashes++; continue; }
                if (character == '"')
                {
                    result.Append('\\', backslashes * 2 + 1).Append('"');
                    backslashes = 0;
                    continue;
                }
                result.Append('\\', backslashes).Append(character);
                backslashes = 0;
            }
            result.Append('\\', backslashes * 2).Append('"');
            return result.ToString();
        }

        private static void CheckPath(string path)
        {
            if (String.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path)
                || path.IndexOfAny(new[] { '\0', '\r', '\n', '"' }) >= 0
                || path.StartsWith(@"\\", StringComparison.Ordinal))
                throw new IOException("后台控制器路径无效。");
            for (string current = Path.GetFullPath(path); !String.IsNullOrEmpty(current); current = Path.GetDirectoryName(current))
            {
                if ((File.Exists(current) || Directory.Exists(current))
                    && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("后台控制器路径不能包含重解析点。");
            }
        }

        private static void WriteFailureLog(string message)
        {
            try
            {
                string appData = Environment.GetEnvironmentVariable("APPDATA");
                if (String.IsNullOrWhiteSpace(appData)) appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                if (String.IsNullOrWhiteSpace(appData)) return;
#if XIAOX_CONTROLLER_TEST
                string fixtureDirectory = Environment.GetEnvironmentVariable("XIAOX_CONTROLLER_FIXTURE_DIRECTORY");
#else
                string fixtureDirectory = null;
#endif
                if (!String.IsNullOrEmpty(fixtureDirectory) && !String.IsNullOrEmpty(Path.GetFileName(fixtureDirectory)))
                    fixtureDirectory = fixtureDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                string directory = String.IsNullOrEmpty(fixtureDirectory)
                    ? Path.GetFullPath(Path.Combine(appData, "HeiGeCodexSkinStudio"))
                    : Path.GetFullPath(fixtureDirectory);
                if (!Path.IsPathRooted(directory) || directory.StartsWith(@"\\", StringComparison.Ordinal)) return;
                DriveInfo drive = new DriveInfo(Path.GetPathRoot(directory));
                if (drive.DriveType != DriveType.Fixed || !SafeDirectory(directory)) return;
                Directory.CreateDirectory(directory);
                if (!SafeDirectory(directory)) return;
                string path = Path.Combine(directory, "controller-launcher-failure.log");
                if (File.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) return;
                if (message == null) message = "未知错误";
                if (message.Length > 2000) message = message.Substring(0, 2000);
                byte[] bytes = new UTF8Encoding(false).GetBytes(DateTimeOffset.Now.ToString("o")
                    + " [XiaoxCodexController.exe] " + message + Environment.NewLine);
                using (FileStream stream = new FileStream(path, FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read))
                {
                    if (stream.Length > 32768) stream.SetLength(0);
                    stream.Position = stream.Length;
                    stream.Write(bytes, 0, bytes.Length);
                    stream.Flush();
                }
            }
            catch { }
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
    }
}
