#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveStudioPaths } from "./constants.mjs";
import { createStudioServices } from "./studio-services.mjs";
import { isManagedVersion, UPDATE_TARGETS } from "./update-policy.mjs";
import { windowsSecurityAdapter } from "./windows-secure-fs.mjs";

const HELP = `HeiGe 更新控制

在退出目标客户端后，从独立终端运行本入口即可操作版本，不会结束客户端进程。

node src/update-control-cli.mjs status
node src/update-control-cli.mjs check <target>
node src/update-control-cli.mjs versions <target>
node src/update-control-cli.mjs ignore <target> <version>
node src/update-control-cli.mjs unignore <target> <version>
node src/update-control-cli.mjs pin <target> [--current]
node src/update-control-cli.mjs unpin <target>
node src/update-control-cli.mjs import <target> <path> --version V
node src/update-control-cli.mjs stage <target> --version V
node src/update-control-cli.mjs install <target> --version V --confirm [--allow-downgrade]
node src/update-control-cli.mjs takeover <target> --enable|--disable --confirm --acknowledge-scope SCOPE

target: codex-desktop | codex-cli | workbuddy
SCOPE: all-store-apps | workbuddy-cache
all-store-apps 会影响全部 Microsoft Store 应用的自动更新，并需要 UAC 确认。
workbuddy-cache 只阻止 WorkBuddy 的已验证更新缓存写入。
导入只校验和归档官方安装包，安装需要单独的 install 命令。
stage 只下载、校验和归档目录提供的官方安装包，不安装、不退出客户端。
安装桌面版本前请先手动退出目标客户端；降级必须添加 --allow-downgrade。
默认使用 Codex 主题中心的更新策略和版本目录；help 不创建目录或启动服务。`;

const COMMANDS = Object.freeze({
  status: { count: 0, flags: [], values: [] },
  check: { count: 1, flags: [], values: [] },
  versions: { count: 1, flags: [], values: [] },
  ignore: { count: 2, flags: [], values: [] },
  unignore: { count: 2, flags: [], values: [] },
  pin: { count: 1, flags: ["--current"], values: [] },
  unpin: { count: 1, flags: [], values: [] },
  import: { count: 2, flags: [], values: ["--version"] },
  stage: { count: 1, flags: [], values: ["--version"] },
  install: { count: 1, flags: ["--confirm", "--allow-downgrade"], values: ["--version"] },
  takeover: { count: 1, flags: ["--enable", "--disable", "--confirm"], values: ["--acknowledge-scope"] },
});

function parseCommand(argv) {
  if (!Array.isArray(argv) || argv.some((value) => typeof value !== "string" || /[\0\r\n]/.test(value))) throw new Error("命令参数必须是有效文本");
  if (argv.length === 0 || (argv.length === 1 && ["help", "--help", "-h"].includes(argv[0]))) return { command: "help" };
  const [command, ...args] = argv;
  if (!Object.hasOwn(COMMANDS, command)) throw new Error("未知命令：" + command);
  const spec = COMMANDS[command];
  const positional = [];
  const options = new Map();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith("-")) { positional.push(arg); continue; }
    if (!spec.flags.includes(arg) && !spec.values.includes(arg)) throw new Error("未知参数：" + arg);
    if (options.has(arg)) throw new Error("参数重复：" + arg);
    if (spec.values.includes(arg)) {
      const value = args[++index];
      if (!value || value.startsWith("-")) throw new Error("参数缺少值：" + arg);
      options.set(arg, value);
    } else options.set(arg, true);
  }
  if (positional.length !== spec.count) throw new Error("命令 " + command + " 的位置参数数量不正确；运行 help 查看用法");
  const target = positional[0];
  if (target !== undefined && !UPDATE_TARGETS.includes(target)) throw new Error("未知更新目标：" + target);
  const version = ["ignore", "unignore"].includes(command) ? positional[1] : options.get("--version");
  if ((["ignore", "unignore", "import", "stage", "install"].includes(command)) && !isManagedVersion(version)) throw new Error("需要有效的目标版本");
  if (["install", "takeover"].includes(command) && options.get("--confirm") !== true) throw new Error("此操作必须显式添加 --confirm");
  if (command === "import") {
    if (target === "codex-cli") throw new Error("Codex CLI 使用 npm 版本目录，不支持桌面安装包导入");
    const packagePath = positional[1];
    if (packagePath.length > 2048 || !/^[a-z]:[\\/]/i.test(packagePath) || !win32.isAbsolute(packagePath)) throw new Error("安装包需要本机完整路径，长度不得超过 2048 个字符");
    if (!(target === "codex-desktop" ? /\.(?:msix|appx)$/i : /\.exe$/i).test(packagePath)) throw new Error(target === "codex-desktop" ? "Codex 需要官方 .msix 或 .appx 安装包" : "WorkBuddy 需要已签名官方 .exe 安装器");
  }
  let acknowledgedScope;
  if (command === "takeover") {
    if (options.has("--enable") === options.has("--disable")) throw new Error("接管操作必须且只能选择 --enable 或 --disable");
    acknowledgedScope = options.get("--acknowledge-scope");
    if (!["all-store-apps", "workbuddy-cache"].includes(acknowledgedScope)) throw new Error("必须明确 --acknowledge-scope all-store-apps 或 workbuddy-cache");
  }
  return { command, target, version, path: command === "import" ? positional[1] : undefined,
    allowDowngrade: options.has("--allow-downgrade"), enabled: options.has("--enable"), acknowledgedScope };
}

// Create only missing directories. Existing private ACLs are verified, never widened or silently replaced.
export async function ensurePrivateUpdateRoot(paths, {
  platform = process.platform,
  security,
  fs = { lstat, mkdir, realpath },
  currentUid = typeof process.getuid === "function" ? process.getuid() : undefined,
} = {}) {
  const root = paths?.stateRoot;
  if (typeof root !== "string" || !isAbsolute(root) || resolve(root) !== root || /[\0\r\n]/.test(root)) throw new Error("更新状态目录必须是规范绝对路径");
  const ancestors = [];
  let candidate = root;
  while (true) {
    ancestors.unshift(candidate);
    const parent = dirname(candidate);
    if (parent === candidate) break;
    candidate = parent;
  }
  const missing = [];
  for (const ancestor of ancestors) {
    try {
      const info = await fs.lstat(ancestor);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("更新状态目录及其祖先不得是链接或非目录");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      missing.push(ancestor);
    }
  }
  const adapter = platform === "win32" ? security || windowsSecurityAdapter() : null;
  for (const directory of missing) {
    let created = false;
    try { await fs.mkdir(directory, { mode: 0o700 }); created = true; }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink() || await fs.realpath(directory) !== directory) throw new Error("新建更新状态目录不是规范普通目录");
    if (adapter) {
      if (created) await adapter.protectDirectory(directory);
      await adapter.verifyDirectory(directory);
    } else if ((currentUid !== undefined && info.uid !== currentUid) || (info.mode & 0o077) !== 0) throw new Error("更新状态目录必须仅当前用户可访问");
  }
  const info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink() || await fs.realpath(root) !== root) throw new Error("更新状态目录不是规范普通目录");
  if (adapter) await adapter.verifyDirectory(root);
  else if ((currentUid !== undefined && info.uid !== currentUid) || (info.mode & 0o077) !== 0) throw new Error("更新状态目录必须仅当前用户可访问");
}

export async function runUpdateControl(argv, {
  createServices = createStudioServices,
  write = (text) => process.stdout.write(text + "\n"),
  paths,
  platform = process.platform,
  env = process.env,
  home,
  ensureState = ensurePrivateUpdateRoot,
  security,
} = {}) {
  let input;
  try { input = parseCommand(argv); }
  catch (error) { await write(JSON.stringify({ ok: false, error: error.message })); return 2; }
  if (input.command === "help") { await write(HELP); return 0; }
  let services;
  let result;
  let failure;
  const request = (action, params = {}) => services.request({ action, params });
  try {
    const selectedPaths = paths || resolveStudioPaths({ platform, env, ...(home === undefined ? {} : { home }) });
    await ensureState(selectedPaths, { platform, security });
    services = await createServices({ paths: selectedPaths });
    if (typeof services?.request !== "function" || typeof services?.close !== "function") throw new Error("更新服务接口无效");
    const { command, target, version } = input;
    if (command === "status") result = await request("update-status");
    else if (command === "check") result = await request("update-check", { target });
    else if (command === "versions") result = await request("update-versions", { target });
    else if (command === "ignore") {
      const checked = await request("update-check", { target });
      if (checked.targets?.find((item) => item.id === target)?.latestVersion !== version) await request("update-versions", { target });
      result = await request("update-ignore", { target, version, ignored: true });
    } else if (command === "unignore") result = await request("update-ignore", { target, version, ignored: false });
    else if (command === "pin") {
      const checked = await request("update-check", { target });
      const currentVersion = checked.targets?.find((item) => item.id === target)?.currentVersion;
      if (!isManagedVersion(currentVersion)) throw new Error("无法确认当前版本，不能固定版本");
      result = await request("update-pin", { target, version: currentVersion });
    } else if (command === "unpin") result = await request("update-pin", { target, version: null });
    else if (command === "import") result = await request("update-import", { target, path: input.path, version });
    else if (command === "stage") {
      await request("update-check", { target });
      await request("update-versions", { target });
      result = await request("update-stage", { target, version });
    }
    else if (command === "takeover") result = await request("update-takeover", { target, enabled: input.enabled, confirmed: true, acknowledgedScope: input.acknowledgedScope });
    else if (command === "install") {
      await request("update-check", { target });
      await request("update-versions", { target });
      result = await request("update-install", { target, version, confirmed: true, allowDowngrade: input.allowDowngrade });
    }
  } catch (error) { failure = error; }
  finally {
    if (typeof services?.close === "function") {
      try { await services.close(); }
      catch (error) { failure = failure || error; }
    }
  }
  // close() drains the user-confirmed transaction; its snapshot remains readable afterwards.
  if (!failure && input.command === "install") {
    try {
      result = await request("update-status");
      const task = result.installTask;
      if (!task || task.target !== input.target || task.version !== input.version || !["succeeded", "failed"].includes(task.status)) throw new Error("安装事务状态未确认，不能报告安装成功");
    } catch (error) { failure = error; }
  }
  if (failure) { await write(JSON.stringify({ ok: false, error: failure.message || "更新操作失败" })); return 1; }
  await write(JSON.stringify(result, null, 2));
  return input.command === "install" && result.installTask.status === "failed" ? 1 : 0;
}

function isMainEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  let absolute = resolve(entry);
  try { absolute = realpathSync(absolute); } catch {}
  return pathToFileURL(absolute).href === import.meta.url;
}

if (isMainEntry()) process.exitCode = await runUpdateControl(process.argv.slice(2));
