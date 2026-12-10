const EXACT_MAIN_URL = "app://-/index.html";

export function classifyCodexTarget(target) {
  let type;
  let value;
  try {
    type = target?.type;
    value = target?.url;
  } catch {
    return "unknown";
  }
  if (type !== "page" || typeof value !== "string") return "unknown";
  if (value === EXACT_MAIN_URL) return "main";
  if (value.includes("#")) return "unknown";

  let url;
  try { url = new URL(value); } catch { return "unknown"; }
  if (
    url.protocol !== "app:" ||
    url.hostname !== "-" ||
    url.pathname !== "/index.html" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !url.search
  ) {
    return "unknown";
  }
  const keys = [...url.searchParams.keys()];
  if (
    keys.length === 1 &&
    keys[0] === "initialRoute" &&
    url.searchParams.get("initialRoute") === "/avatar-overlay"
  ) {
    return "overlay";
  }
  return "unknown";
}

export function classifyCodexTargets(targets) {
  if (!Array.isArray(targets)) throw new TypeError("Codex targets 必须是数组");
  return targets.map((target) => ({
    ...target,
    kind: classifyCodexTarget(target),
  }));
}

// WorkBuddy 的 renderer 走 loadFile，落在 app.asar 里，路径随安装位（/Applications 或 ~/Applications）变，
// 所以只认「以 WorkBuddy.app 的 renderer 入口结尾」这一种，其余一律 unknown。
const WORKBUDDY_MAIN_SUFFIX = "/WorkBuddy.app/Contents/Resources/app.asar/renderer/index.html";

export function classifyWorkBuddyTarget(target, { expectedRendererUrl = null } = {}) {
  let type;
  let value;
  try {
    type = target?.type;
    value = target?.url;
  } catch {
    return "unknown";
  }
  if (type !== "page" || typeof value !== "string") return "unknown";

  let url;
  try { url = new URL(value); } catch { return "unknown"; }
  if (
    url.protocol !== "file:" ||
    url.hostname ||
    url.username ||
    url.password ||
    url.port
  ) {
    return "unknown";
  }
  // query 和 fragment 一律放行，不参与身份判断。WorkBuddy 5.5.2 会用 query 传启动快照，
  // 并继续用 hash 路由。身份只看下面这个解码后的 pathname，两者都影响不到 url.pathname，
  // 也从不落到文件系统。像 file:///tmp/evil.html#/WorkBuddy.app/…/index.html 这种构造，
  // pathname 仍然是 /tmp/evil.html，照样被后缀检查挡掉。真机核对自 WorkBuddy 5.3.11
  // 解码后再比对，挡住 %2e%2e 之类绕过后缀检查的构造
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return "unknown"; }
  if (pathname.includes("..")) return "unknown";
  if (expectedRendererUrl !== null) {
    // Windows has no .app bundle suffix. Its signed installation resolver must
    // supply the complete renderer entry; never accept a generic file:// page.
    let expected;
    try { expected = new URL(expectedRendererUrl); } catch { return "unknown"; }
    if (expected.protocol !== "file:" || expected.hostname || expected.username || expected.password
      || expected.port || expected.search || expected.hash || !expectedRendererUrl.startsWith("file:///")
      || expected.href !== expectedRendererUrl || value.includes("\\") || !value.startsWith("file:///")) return "unknown";
    let expectedPath;
    try { expectedPath = decodeURIComponent(expected.pathname); } catch { return "unknown"; }
    if (!/^\/[a-z]:\//i.test(expectedPath) || expectedPath.includes("..")
      || !expectedPath.endsWith("/resources/app.asar/renderer/index.html")
      || url.pathname.toLowerCase() !== expected.pathname.toLowerCase()
      || value.split(/[?#]/, 1)[0].toLowerCase() !== `file://${url.pathname}`.toLowerCase()) return "unknown";
    return "main";
  }
  if (!pathname.endsWith(WORKBUDDY_MAIN_SUFFIX)) return "unknown";
  return "main";
}

export function classifyWorkBuddyTargets(targets, options = {}) {
  if (!Array.isArray(targets)) throw new TypeError("WorkBuddy targets 必须是数组");
  return targets.map((target) => ({
    ...target,
    kind: classifyWorkBuddyTarget(target, options),
  }));
}

const CLASSIFIERS = new Map([
  ["codex", classifyCodexTargets],
  ["workbuddy", classifyWorkBuddyTargets],
]);

// 注入层只认这一个入口，产品换了不改调用点
export function classifyTargetsFor(productId, targets, options = {}) {
  const classify = CLASSIFIERS.get(productId ?? "codex");
  if (!classify) throw new Error(`未知产品：${String(productId)}`);
  return classify(targets, options);
}
