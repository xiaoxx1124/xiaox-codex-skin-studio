import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { win32 } from "node:path";
import { resolveCodexApp } from "./codex-app.mjs";
import { readAsarEntry, windowsWorkBuddyResourcesRoot } from "./installed-app-version.mjs";
import { readBoundedFile } from "./resource-limits.mjs";
import { isolatedWindowsPowerShellEnvironment, trustedWindowsPowerShellPath } from "./windows-secure-fs.mjs";

const runFile = promisify(execFile);
const scriptFile = fileURLToPath(new URL("../scripts/windows/update-protection.ps1", import.meta.url));
const targets = new Set(["codex-desktop", "codex-cli", "workbuddy"]);

const unsupported = (target, reason, extra = {}) => ({ target, supported: false, active: false, owned: false, status: "unsupported", reason, scope: target === "codex-desktop" ? "all-store-apps" : "workbuddy-cache", requiresElevation: false, details: "", ...extra });
const canonicalPath = (value) => typeof value === "string" && win32.isAbsolute(value) && win32.normalize(value) === value && !/[\0\r\n]/.test(value) && value.length <= 2000;

// These exact installed sources were reviewed as data: cleanup removes files,
// every download candidate writes to the same cache, and the root is set once.
// A changed updater must be reviewed before its cache guard is offered again.
export const VERIFIED_WORKBUDDY_UPDATER_SOURCES = Object.freeze({
  "5.11.3": Object.freeze({
    "main/update-service.win32.js": "d4ed41173724b937ddbce243c7ef3b942b044dbf714d26fef817a3619367ff2b",
    "main/update-service.js": "0831a85dfd5d20bb215fb40a5b01c9028e14eccf673ecda4fdaeb59c1fe6e74a",
    "main/workbuddy-paths2.js": "b8677b1e30481020e422d4feea3d00cfd267bb46475a84b6e344fb60c80165cc",
  }),
});

// A new or unknown updater must be inspected before a cache-only guard is offered.
// Read the installed source as data; never require() or execute client code.
export async function probeWorkBuddyUpdater({ env = process.env, resolveApp = resolveCodexApp, readEntry = readAsarEntry, trustedSources = VERIFIED_WORKBUDDY_UPDATER_SOURCES, readProductConfig = async (archive) => {
  try { return JSON.parse((await readEntry(archive, "cli/product.json", { maxEntryBytes: 1024 * 1024 })).toString("utf8")); }
  catch { return JSON.parse((await readBoundedFile(win32.join(archive + ".unpacked", "cli", "product.json"), { maxBytes: 1024 * 1024, label: "WorkBuddy 产品配置" })).bytes.toString("utf8")); }
} } = {}) {
  const app = await resolveApp({ product: "workbuddy", platform: "win32", env });
  const archive = win32.join(await windowsWorkBuddyResourcesRoot(app), "app.asar");
  const metadata = JSON.parse((await readEntry(archive, "package.json", { maxEntryBytes: 128 * 1024 })).toString("utf8"));
  if (metadata.name !== "@genie/workbuddy-desktop" || !/^\d+\.\d+\.\d+$/.test(metadata.version ?? "") || !Object.hasOwn(trustedSources, metadata.version)) throw new Error("此 WorkBuddy 更新器版本尚未验证，不能声称缓存保护已经接管更新");
  const sourceEntries = ["main/update-service.win32.js", "main/update-service.js", "main/workbuddy-paths2.js"];
  const contents = new Map();
  for (const entry of sourceEntries) {
    const bytes = await readEntry(archive, entry, { maxEntryBytes: 256 * 1024 });
    const expected = trustedSources[metadata.version]?.[entry];
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected) || createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error("WorkBuddy 更新器源码已变化，尚未重新验证；缓存保护不能标为已接管");
    contents.set(entry, bytes.toString("utf8"));
  }
  const source = contents.get("main/update-service.win32.js");
  const pathsSource = contents.get("main/workbuddy-paths2.js");
  const product = await readProductConfig(archive);
  if (metadata.name !== "@genie/workbuddy-desktop" || !/^\d+\.\d+\.\d+$/.test(metadata.version ?? "") || !source.includes("workbuddy-update-${process.arch}-") || !source.includes("this.cachePath") || !source.includes("ensureCacheDir(){") || !source.includes("createWriteStream(") || !source.includes("getPath(`userData`)") || !pathsSource.includes("WORKBUDDY_USER_DATA_DIR") || !pathsSource.includes("getWorkbuddyConfigDir(),`app`") || product?.applicationName?.toLowerCase() !== "workbuddy") throw new Error("此 WorkBuddy 更新器尚未验证，不能声称缓存保护已经接管更新");
  const temporaryRoots = [env.TEMP, env.TMP, env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Temp")].filter(Boolean);
  const productDataDir = product.config?.customUserDataDir || product.dataFolderName || ".workbuddy";
  if (typeof productDataDir !== "string" || win32.isAbsolute(productDataDir) || productDataDir.split(/[\\/]/).some((part) => part === "..")) throw new Error("WorkBuddy 产品数据目录未经验证");
  const configRoot = env.WORKBUDDY_CONFIG_DIR || env.CODEBUDDY_CONFIG_DIR || (env.USERPROFILE && win32.join(env.USERPROFILE, productDataDir));
  const userDataRoot = env.WORKBUDDY_USER_DATA_DIR || (configRoot && win32.join(configRoot, "app"));
  if (userDataRoot) temporaryRoots.push(userDataRoot);
  if (!temporaryRoots.length || temporaryRoots.some((value) => !canonicalPath(value) || value.startsWith("\\\\"))) throw new Error("无法确认 WorkBuddy 的本地更新缓存目录");
  const roots = [...new Set(temporaryRoots.map((value) => value.toLowerCase()))].map((folded) => temporaryRoots.find((value) => value.toLowerCase() === folded));
  return { executablePath: app.executablePath, version: metadata.version, temporaryRoots: roots };
}

function verifyResult(input, target) {
  if (!input || typeof input !== "object" || Array.isArray(input) || input.schemaVersion !== 1 || input.target !== target || typeof input.supported !== "boolean" || typeof input.active !== "boolean" || typeof input.owned !== "boolean" || typeof input.requiresElevation !== "boolean" || typeof input.reason !== "string" || typeof input.details !== "string" || input.scope !== (target === "codex-desktop" ? "all-store-apps" : "workbuddy-cache") || !["protected", "available", "unsupported", "conflict", "pending-package", "recovery-needed"].includes(input.status) || (input.active && !input.supported)) throw new Error("系统更新保护返回了无效的验证结果");
  const { schemaVersion: _schemaVersion, ...result } = input;
  return result;
}

export function createUpdateProtection({ stateRoot, platform = process.platform, env = process.env, run = runFile, probeWorkBuddy = () => probeWorkBuddyUpdater({ env }), scriptPath = scriptFile } = {}) {
  let queue = Promise.resolve();
  const requireTarget = (target) => { if (!targets.has(target)) throw new Error("更新保护目标无效"); };
  const invoke = async (action, target, options = {}) => {
    if (!canonicalPath(stateRoot)) throw new Error("更新保护状态目录必须是规范的绝对 Windows 路径");
    const payload = { stateRoot, acknowledgedScope: options.acknowledgedScope ?? "", workBuddy: null, probeError: "" };
    if (target === "workbuddy") {
      try { payload.workBuddy = await probeWorkBuddy(); }
      catch (error) { payload.probeError = String(error?.message || "WorkBuddy 更新器识别失败").slice(0, 350); }
    }
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    const output = await run(trustedWindowsPowerShellPath(env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Action", action, "-Target", target, "-PayloadBase64", encoded], { shell: false, windowsHide: true, timeout: action === "Inspect" ? 20000 : 120000, maxBuffer: 128 * 1024, env: isolatedWindowsPowerShellEnvironment(env) });
    if (typeof output?.stdout !== "string" || Buffer.byteLength(output.stdout) > 128 * 1024) throw new Error("系统更新保护响应超出限制");
    let body;
    try { body = JSON.parse(output.stdout.replace(/^\uFEFF/, "").trim()); }
    catch { throw new Error("无法读取系统更新保护的验证结果"); }
    return verifyResult(body, target);
  };
  const inspect = async (target) => {
    requireTarget(target);
    if (target === "codex-cli") return unsupported(target, "Codex CLI 没有本项目可接管的独立自动更新器；版本锁定由管理器策略控制", { scope: "workbuddy-cache" });
    if (platform !== "win32") return unsupported(target, "当前仅实现 Windows 更新保护；此平台尚未验证");
    return invoke("Inspect", target);
  };
  return {
    inspect,
    setEnabled(target, enabled, options = {}) {
      requireTarget(target);
      if (typeof enabled !== "boolean") return Promise.reject(new Error("更新保护开关无效"));
      if (platform !== "win32" || target === "codex-cli") return Promise.reject(new Error("此目标或平台没有可验证的系统更新保护"));
      if (target === "codex-desktop" && options.acknowledgedScope !== "all-store-apps") return Promise.reject(new Error("Codex 商店版保护会影响所有 Microsoft Store 应用，必须先明确确认此范围"));
      const operation = queue.then(async () => {
        if (enabled) {
          const before = await inspect(target);
          if (!before.supported) throw new Error(before.reason);
          if (before.active) return before;
        }
        await invoke(enabled ? "Enable" : "Disable", target, options);
        const after = await inspect(target);
        if (after.active !== enabled) throw new Error(after.reason || "更新保护未能通过系统状态验证");
        return after;
      });
      queue = operation.catch(() => {});
      return operation;
    },
  };
}
