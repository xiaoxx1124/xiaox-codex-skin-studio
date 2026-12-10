// Offline visual preview of the real injected panel, backed only by fixtures.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildSkinMenuScript, CSS_SENTINELS } from "../src/skin-menu.mjs";
import { loadTheme } from "../src/theme-schema.mjs";
import { listThemes } from "../src/theme-store.mjs";
import { buildSkinCss } from "../src/skin-css.mjs";
import { PRODUCT_NAME, PRODUCT_FORK_VERSION } from "../src/constants.mjs";

const bundled = await listThemes({ roots: [fileURLToPath(new URL("../themes/", import.meta.url))] });
const loadedThemes = await Promise.all(bundled.map((entry) => loadTheme(entry.path)));
const assetUrl = (loaded, asset) => loaded.assetBuffers[asset]
  ? `data:${loaded.assetMetadata[asset].mime};base64,${loaded.assetBuffers[asset].toString("base64")}`
  : null;
const entries = loadedThemes.map((loaded) => ({
  ...loaded.manifest,
  css: buildSkinCss({ theme: loaded.manifest, heroDataUrl: assetUrl(loaded, "hero"), logoDataUrl: assetUrl(loaded, "logo"), polaroidDataUrl: assetUrl(loaded, "polaroid") }),
}));
const loaded = loadedThemes.find((entry) => entry.manifest.id === "dragonball-nimbus") || loadedThemes[0];
const heroDataUrl = assetUrl(loaded, "hero");
const theme = loaded.manifest;
const currentVersion = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
const script = buildSkinMenuScript({
  entries, activeId: theme.id,
  styleId: "heige-codex-skin-style", menuId: "heige-codex-skin-menu", currentVersion,
  cssTemplate: buildSkinCss({ theme: { id: CSS_SENTINELS.id, colors: CSS_SENTINELS }, heroDataUrl: CSS_SENTINELS.hero }),
  control: { available: true, persistenceEnabled: false, revision: 1, token: Buffer.alloc(32, 7).toString("base64url"), endpoint: "http://127.0.0.1:9788/v1/persistence", launcherName: "HeiGe 皮肤启动器" },
});
const fixture = { id: "community-preview-0123456789abcdef", name: "离线主题演示", dataUrl: heroDataUrl, colors: theme.colors, appearance: "light", compatibility: "离线演示：未安装到任何真实目录" };
function installOfflineFixtures(fixture) {
  let revision = 1;
  let installTask = null;
  const ids = ["codex-desktop", "codex-cli", "workbuddy"];
  const policy = { schemaVersion: 2, paused: true, intervalMinutes: 60, targets: Object.fromEntries(ids.map((id) => [id, { ignoredVersions: [], pinnedVersion: null, takeoverRequested: false }])) };
  const protection = (id) => ({
    target: id, supported: id !== "codex-cli", active: false, owned: false,
    status: id === "codex-cli" ? "unsupported" : "available",
    scope: id === "codex-desktop" ? "all-store-apps" : "workbuddy-cache",
    requiresElevation: id === "codex-desktop",
    reason: id === "codex-cli" ? "离线演示：CLI 没有本工具可接管的独立自动更新器。" : "离线演示：接管只改变页面样例，不执行系统策略、ACL 或 UAC。",
    details: id === "codex-desktop" ? "真实接管会影响所有 Microsoft Store 应用的自动更新。" : "真实接管仅支持已验证的 WorkBuddy 更新缓存。",
  });
  const entry = (version, channel = "离线归档样例", extra = {}) => ({ version, channel, installable: true, source: "离线演示数据；不读取真实安装包", ...extra });
  const catalogs = {
    "codex-desktop": { supported: true, canImport: true, channel: "本地官方签名包", reason: "离线样例；真实目录来自已验证安装包，不提供完整在线历史。", versions: [entry("26.1111.2228.0"), entry("26.1101.1000.0")] },
    "codex-cli": { supported: true, canImport: false, channel: "npm", versions: [entry("2.0.0", "npm"), entry("1.0.0", "npm"), entry("0.9.0", "npm")] },
    workbuddy: { supported: true, canImport: true, channel: "官方源和本地归档", versions: [entry("5.11.4", "official-feed", { installable: false, downloadable: true }), entry("5.11.3"), entry("5.11.2")] },
  };
  const targets = [
    { id: "codex-desktop", status: "manual", currentVersion: "26.1111.2228.0", latestVersion: null, channel: "Microsoft Store / MSIX" },
    { id: "codex-cli", status: "update-available", currentVersion: "1.0.0", latestVersion: "2.0.0", channel: "npm" },
    { id: "workbuddy", status: "update-available", currentVersion: "5.11.3", latestVersion: "5.11.4", channel: "官方源和本地归档" },
  ].map((target) => ({ ...target, protection: protection(target.id), checkedAt: null, note: "离线演示：版本、签名包和保护结果均为样例，未执行真实操作。" }));
  const compare = (left, right) => {
    const a = left.split(".").map(Number), b = right.split(".").map(Number);
    for (let index = 0; index < Math.max(a.length, b.length); index++) if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) < (b[index] || 0) ? -1 : 1;
    return 0;
  };
  const validVersion = (version) => typeof version === "string" && version.length <= 64 && /^\d+(?:\.\d+){2,3}$/.test(version);
  const snapshot = () => ({
    revision: ++revision, policy: structuredClone(policy), policyError: null, scope: "离线演示；不执行真实更新或系统设置。",
    nextCheckAt: policy.paused ? null : Date.now() + policy.intervalMinutes * 60000,
    installTask: structuredClone(installTask),
    targets: targets.map((target) => {
      const options = policy.targets[target.id];
      let status = target.status;
      if (options.pinnedVersion) status = options.pinnedVersion === target.currentVersion ? "pinned" : "drift";
      else if (status === "update-available" && options.ignoredVersions.includes(target.latestVersion)) status = "ignored";
      return structuredClone({ ...target, ...options, status, notificationSuppressed: ["ignored", "pinned"].includes(status) });
    }),
  });
  const loadCatalog = (target) => {
    target.catalog = { ...structuredClone(catalogs[target.id]), target: target.id, currentVersion: target.currentVersion, latestVersion: target.latestVersion };
    return target.catalog;
  };
  const update = (action, params) => {
    if (action === "update-status") return snapshot();
    if (action === "update-policy") {
      if (typeof params.paused !== "boolean" || !Number.isInteger(params.intervalMinutes) || params.intervalMinutes < 15 || params.intervalMinutes > 1440) throw new Error("更新策略无效");
      policy.paused = params.paused; policy.intervalMinutes = params.intervalMinutes;
      return snapshot();
    }
    if (action === "update-cli-install") return update("update-install", { ...params, target: "codex-cli", allowDowngrade: false });
    const target = targets.find((item) => item.id === params.target);
    if (!target) throw new Error("更新目标无效");
    const options = policy.targets[target.id];
    if (action === "update-check") target.checkedAt = new Date().toISOString();
    else if (action === "update-versions") loadCatalog(target);
    else if (action === "update-ignore") {
      if (!validVersion(params.version) || typeof params.ignored !== "boolean") throw new Error("忽略版本参数无效");
      if (params.ignored && params.version !== target.latestVersion && !catalogs[target.id].versions.some((item) => item.version === params.version)) throw new Error("只能忽略已检查到的版本");
      options.ignoredVersions = options.ignoredVersions.filter((version) => version !== params.version);
      if (params.ignored) options.ignoredVersions.push(params.version);
    } else if (action === "update-pin") {
      if (params.version !== null && params.version !== target.currentVersion) throw new Error("只能固定已确认的当前版本");
      options.pinnedVersion = params.version;
    } else if (action === "update-takeover") {
      if (!target.protection.supported || params.confirmed !== true || typeof params.enabled !== "boolean" || params.acknowledgedScope !== target.protection.scope) throw new Error("请确认接管范围");
      target.protection.active = target.protection.owned = params.enabled;
      target.protection.status = params.enabled ? "protected" : "available";
      options.takeoverRequested = params.enabled;
    } else if (action === "update-stage") {
      const selected = catalogs[target.id].versions.find((item) => item.version === params.version && item.downloadable === true);
      if (!selected) throw new Error("目录中没有可下载的官方版本");
      Object.assign(selected, { installable: true, downloadable: false, channel: "离线已校验归档样例" });
      loadCatalog(target);
    } else if (action === "update-import") {
      if (target.id === "codex-cli" || !validVersion(params.version) || typeof params.path !== "string" || !/^[a-z]:[\\/]/i.test(params.path) || !(target.id === "codex-desktop" ? /\.(?:msix|appx)$/i : /\.exe$/i).test(params.path)) throw new Error("请填写示例安装包完整路径和有效版本");
      if (!catalogs[target.id].versions.some((item) => item.version === params.version)) catalogs[target.id].versions.push(entry(params.version));
      loadCatalog(target);
    } else if (action === "update-install") {
      const selected = catalogs[target.id].versions.find((item) => item.version === params.version && item.installable === true);
      if (!selected || params.confirmed !== true) throw new Error("请选择可安装版本并明确确认");
      if (options.pinnedVersion && params.version !== options.pinnedVersion) throw new Error("请先解除版本固定");
      const downgrade = compare(params.version, target.currentVersion) < 0;
      if (downgrade && params.allowDowngrade !== true) throw new Error("降级需要明确确认");
      const previousVersion = target.currentVersion;
      target.currentVersion = params.version;
      target.status = target.latestVersion && compare(target.currentVersion, target.latestVersion) < 0 ? "update-available" : target.latestVersion ? "latest" : "manual";
      installTask = { target: target.id, version: params.version, previousVersion, downgrade, status: "succeeded", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), error: null };
      loadCatalog(target);
    } else throw new Error("未知演示操作");
    return snapshot();
  };
  const response = (ok, body) => ({ ok, json: async () => structuredClone(body) });
  window.fetch = async (url, request = {}) => {
    try {
      const input = JSON.parse(request.body);
      if (String(url).endsWith("/v1/theme")) return response(true, { ok: true, themeId: input.themeId, persistenceEnabled: false, revision: ++revision });
      let result;
      if (input.action?.startsWith("update-")) result = update(input.action, input.params || {});
      else if (input.action === "community-list") result = { total: 1, items: [{ id: "ver_12345678", name: "离线演示主题", author: "示例 · 只展示交互", license: "使用上游项目自带素材", downloads: 128, bytes: 123456, sha256: "a".repeat(64), colors: fixture.colors }] };
      else if (["community-preview", "community-install"].includes(input.action)) result = fixture;
      else throw new Error("未知演示操作");
      return response(true, { ok: true, result });
    } catch (error) { return response(false, { ok: false, message: error.message || "演示操作失败" }); }
  };
}
const bootstrap = `(${installOfflineFixtures.toString()})(${JSON.stringify(fixture)});`;
const html = `<!doctype html><html lang="zh-CN" data-codex-window-type="electron"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${PRODUCT_NAME} · 离线预览</title>
<style>body{margin:0;font:14px system-ui;background:#edf3f5;color:#17344f}#root{min-height:100vh;display:flex}.app-shell-left-panel{width:220px;padding:70px 20px}.main-surface{flex:1;padding:70px 30px}.composer-surface-chrome{padding:20px;max-width:700px;border-radius:16px;margin-top:40px}#demo-label{position:fixed;left:12px;bottom:10px;z-index:2147483647;background:#fff8df;border:1px solid #d3af63;padding:8px 12px;border-radius:9px;font-size:12px}</style>
<body><div id="root"><aside class="app-shell-left-panel">项目<br><br>工作区示例<br><br>本地主题</aside><main class="main-surface"><h1>${PRODUCT_NAME}</h1><p>v${PRODUCT_FORK_VERSION} · 基于 HeiGe Codex Skin Studio，保留 ${entries.length} 款内置主题、自定义背景、常驻和通透度设置，集成更新接管与社区主题库。</p><div class="composer-surface-chrome">离线预览，不连接真实客户端、不执行更新或安装。</div></main></div><div id="demo-label">离线交互预览 · 版本、保护与签名均为样例 · 不下载、不安装、不执行 UAC</div><script>${bootstrap.replaceAll("</script", "<\\/script")}</script><script>${script.replaceAll("</script", "<\\/script")}</script><script>document.querySelector('[data-heige-role="menu-trigger"]').click();</script></body></html>`;
const server = createServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/") { response.writeHead(404); response.end(); return; }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; font-src 'none'; base-uri 'none'; form-action 'none'" });
  response.end(html);
});
server.listen(9788, "127.0.0.1", () => console.log("Offline preview: http://127.0.0.1:9788/ (Ctrl+C to stop)"));
