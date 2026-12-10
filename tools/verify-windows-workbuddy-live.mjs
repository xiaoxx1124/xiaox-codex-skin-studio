// Explicit real-client acceptance for the WorkBuddy payload in the current EXE.
// Run with --apply-current after the EXE self-test has extracted and verified it.
import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { validateBuildBoundReport, validateLiveWorkBuddyReport } from "./record-windows-exe-verification.mjs";

const DEFAULT_THEME_ID = "miku-488137";
const PORT = 9342;
const SHA256 = /^[a-f0-9]{64}$/;

export function recordWorkBuddyExperimentalCleanup(report, cleanup) {
  report.experimentalStylePresentBeforeCleanup = cleanup.present;
  report.experimentalStyleRemoved = true;
  if (cleanup.present) report.realClientChanges = true;
}

export async function applyWorkBuddyThemeWithTracking(apply, report, options) {
  report.mutationAttempted = true;
  try {
    const applied = await apply(options);
    report.realClientChanges = true;
    return applied;
  } catch (error) {
    // A rejected apply can fail before or after a DOM mutation. Keep that
    // uncertainty separate from changes confirmed by a successful apply.
    report.realClientChangesUnknown = true;
    throw error;
  }
}

async function main() {
if (process.platform !== "win32" || process.argv[2] !== "--apply-current") {
  throw new Error("Windows WorkBuddy live acceptance requires --apply-current; it applies every bundled theme to the real client.");
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build = JSON.parse(await readFile(join(root, "output/WINDOWS-EXE-BUILD.json"), "utf8"));
const self = JSON.parse(await readFile(join(root, ".inspection/xiaox-exe-self-test.json"), "utf8"));
validateBuildBoundReport(build, self, { label: "WorkBuddy acceptance EXE self-test", mode: "self-test" });

const executableHash = createHash("sha256");
for await (const chunk of createReadStream(join(root, "output", build.exe))) executableHash.update(chunk);
assert.equal(executableHash.digest("hex"), build.sha256, "WorkBuddy acceptance requires the current verified executable");
const payloadRoot = await realpath(self.payloadRoot);
const runtime = await realpath(join(payloadRoot, "runtime", "node.exe"));
assert.equal(await realpath(process.execPath), runtime, "WorkBuddy acceptance must use the embedded runtime");

const load = (name) => import(pathToFileURL(join(payloadRoot, "src", name)));
const { CdpSession, fetchRendererTargets, waitForRendererTargets } = await load("cdp-client.mjs");
const { resolveStudioPaths } = await load("constants.mjs");
const { readInstalledWorkBuddyVersion } = await load("installed-app-version.mjs");
const { applySkin } = await load("injector.mjs");
const { classifyWorkBuddyTarget } = await load("target-classifier.mjs");
const { loadTheme } = await load("theme-schema.mjs");
const { listThemes } = await load("theme-store.mjs");
const { trustedWindowsPowerShellPath } = await load("windows-secure-fs.mjs");

const execFile = promisify(execFileCallback);
const output = join(root, ".inspection/xiaox-workbuddy-live-final-exe.json");
const screenshot = join(root, ".inspection/xiaox-workbuddy-live-final-exe.jpg");
const requestedCustomThemeId = process.env.XIAOX_WORKBUDDY_CUSTOM_THEME ?? null;
const report = {
  schemaVersion: 1,
  checkedAt: new Date().toISOString(),
  ok: false,
  action: "workbuddy-all-themes-live-apply",
  product: build.product,
  version: build.version,
  executableSha256: build.sha256,
  payloadSha256: build.payloadSha256,
  payloadRoot,
  runtime,
  productionPayload: true,
  productionModules: true,
  mocksUsed: false,
  realClientChanges: false,
  mutationAttempted: false,
  realClientChangesUnknown: false,
  bypassInjectorUsed: false,
  experimentalStyleRemoved: false,
  bundledThemeCount: 0,
  customThemeCount: 0,
  customThemeId: requestedCustomThemeId,
  customThemeVerified: false,
  themes: [],
};

const identityScript = String.raw`& {
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Import-Module -Name (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$netstat = Join-Path $env:SystemRoot 'System32\netstat.exe'
$owners = @()
foreach ($line in @(& $netstat -ano -p tcp)) {
  if ([string]$line -notmatch '^\s*TCP\s+\S+:9342\s+\S+\s+LISTENING\s+(\d+)\s*$') { continue }
  $owners += [int]$Matches[1]
}
$owners = @($owners | Select-Object -Unique)
if ($owners.Count -ne 1) { throw 'Expected exactly one WorkBuddy listener on 9342' }
$owner = Get-Process -Id $owners[0] -ErrorAction Stop
if ([string]$owner.ProcessName -ine 'WorkBuddy') { throw '9342 listener is not owned by WorkBuddy' }
$path = [string]$owner.Path
if ([IO.Path]::GetFileName($path) -ine 'WorkBuddy.exe' -or [IO.Path]::GetFullPath($path) -cne $path) { throw 'WorkBuddy executable path is invalid' }
$item = Get-Item -LiteralPath $path -ErrorAction Stop
$signature = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $path -ErrorAction Stop
[Console]::Out.Write((ConvertTo-Json -InputObject ([pscustomobject]@{
  pid = [int]$owner.Id
  executablePath = $path
  startedAt = $owner.StartTime.ToUniversalTime().ToString('o')
  productName = [string]$item.VersionInfo.ProductName
  fileVersion = [string]$item.VersionInfo.ProductVersion
  signatureStatus = [string]$signature.Status
  signerSubject = [string]$signature.SignerCertificate.Subject
}) -Compress))
}`;

const readIdentity = async () => {
  const { stdout, stderr } = await execFile(
    trustedWindowsPowerShellPath(process.env),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", identityScript],
    { windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024, shell: false },
  );
  if (String(stderr).trim()) throw new Error("WorkBuddy identity query emitted stderr");
  const value = JSON.parse(stdout);
  assert.ok(Number.isSafeInteger(value.pid) && value.pid > 0);
  assert.equal(value.productName, "WorkBuddy");
  assert.equal(value.signatureStatus, "Valid");
  assert.match(value.signerSubject, /(?:^|,\s*)CN=Tencent Technology \(Shenzhen\) Company Limited(?:,|$)/);
  assert.ok(Number.isFinite(Date.parse(value.startedAt)));
  assert.match(value.fileVersion, /^\d+\.\d+\.\d+(?:\.\d+)?$/);
  return value;
};

const identity = await readIdentity();
Object.assign(report, {
  app: {
    productName: identity.productName,
    executablePath: identity.executablePath,
    fileVersion: identity.fileVersion,
    signatureStatus: identity.signatureStatus,
    signerSubject: identity.signerSubject,
  },
  mainProcessId: identity.pid,
  processStartedAt: identity.startedAt,
});

const verifyIdentity = async () => {
  const fresh = await readIdentity();
  if (fresh.pid !== identity.pid
    || fresh.startedAt !== identity.startedAt
    || fresh.executablePath.toLowerCase() !== identity.executablePath.toLowerCase()
    || fresh.fileVersion !== identity.fileVersion) {
    throw new Error("WorkBuddy process or installation changed during theme verification");
  }
};

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const withTransientRetry = async (operation, label) => {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt < 4) await sleep(250 * attempt);
    }
  }
  throw new Error(`${label} failed after 4 attempts`, { cause: lastError });
};

class OwnedSession extends CdpSession {
  constructor(webSocketDebuggerUrl) {
    super(webSocketDebuggerUrl, {
      commandTimeoutMs: 30_000,
      connectTimeoutMs: 15_000,
    });
  }

  async open() {
    await verifyIdentity();
    return super.open();
  }

  async evaluate(expression, options) {
    await verifyIdentity();
    return super.evaluate(expression, options);
  }
}

const installPath = win32.dirname(identity.executablePath);
const rendererUrl = new URL(
  `file:///${win32.join(installPath, "resources", "app.asar", "renderer", "index.html")
    .replaceAll("\\", "/")
    .split("/")
    .map((part, index) => index === 0 ? part : encodeURIComponent(part))
    .join("/")}`,
).href;
report.rendererUrl = rendererUrl;

const rendererDependencies = {
  Session: OwnedSession,
  waitForRendererTargets: async (port, options) => {
    assert.equal(port, PORT);
    await verifyIdentity();
    const targets = await withTransientRetry(
      () => waitForRendererTargets(port, options),
      "WorkBuddy renderer discovery",
    );
    await verifyIdentity();
    return targets;
  },
  fetchRendererTargets: async (port) => {
    assert.equal(port, PORT);
    await verifyIdentity();
    const targets = await withTransientRetry(
      () => fetchRendererTargets(port),
      "WorkBuddy renderer discovery",
    );
    await verifyIdentity();
    return targets;
  },
};

const mainTargets = async () => (await fetchRendererTargets(PORT))
  .map((target) => ({ ...target, kind: classifyWorkBuddyTarget(target, { expectedRendererUrl: rendererUrl }) }))
  .filter(({ kind }) => kind === "main");

let session = null;
const captureStableScreenshot = async () => {
  report.screenshotAttempts = [];
  const strategies = [
    { name: "view", fromSurface: false, clipped: false, timeoutMs: 20_000 },
    { name: "surface-clipped", fromSurface: true, clipped: true, timeoutMs: 20_000 },
    { name: "surface-full", fromSurface: true, clipped: false, timeoutMs: 20_000 },
  ];
  let lastError = null;
  for (let index = 0; index < strategies.length; index += 1) {
    const strategy = strategies[index];
    session?.close();
    session = null;
    try {
      const target = (await mainTargets())[0];
      assert(target, "WorkBuddy main renderer disappeared before screenshot");
      session = new OwnedSession(target.webSocketDebuggerUrl);
      await session.open();
      await session.send("Page.bringToFront", {}, { timeoutMs: 10_000 });
      // WorkBuddy can pause requestAnimationFrame after a large background
      // image is decoded, even while its native window is visible. Waiting for
      // the CDP compositor through a short Node-side delay keeps screenshot
      // evidence from being mistaken for a failed theme application.
      await sleep(350);

      const params = {
        format: "jpeg",
        quality: 40,
        fromSurface: strategy.fromSurface,
        captureBeyondViewport: false,
        optimizeForSpeed: true,
      };
      if (strategy.clipped) {
        const metrics = await session.send("Page.getLayoutMetrics", {}, { timeoutMs: 10_000 });
        const viewport = metrics.cssLayoutViewport ?? metrics.layoutViewport;
        params.clip = {
          x: 0,
          y: 0,
          width: Math.min(1200, viewport.clientWidth),
          height: Math.min(675, viewport.clientHeight),
          scale: 1,
        };
      }
      const capture = await session.send(
        "Page.captureScreenshot",
        params,
        { timeoutMs: strategy.timeoutMs },
      );
      const screenshotBytes = Buffer.from(capture.data, "base64");
      assert.ok(screenshotBytes.length > 1024, "WorkBuddy screenshot was empty");
      assert.deepEqual([...screenshotBytes.subarray(0, 2)], [0xff, 0xd8], "WorkBuddy screenshot is not JPEG");
      await writeFile(screenshot, screenshotBytes);
      report.screenshot = screenshot;
      report.screenshotSha256 = createHash("sha256").update(screenshotBytes).digest("hex");
      assert.match(report.screenshotSha256, SHA256);
      report.screenshotAttempts.push({
        attempt: index + 1,
        strategy: strategy.name,
        fromSurface: strategy.fromSurface,
        clipped: strategy.clipped,
        bytes: screenshotBytes.length,
        ok: true,
      });
      return;
    } catch (error) {
      lastError = error;
      report.screenshotAttempts.push({
        attempt: index + 1,
        strategy: strategy.name,
        fromSurface: strategy.fromSurface,
        clipped: strategy.clipped,
        ok: false,
        error: String(error.message).slice(0, 400),
      });
      session?.close();
      session = null;
      await sleep(500);
    }
  }
  throw new Error(`WorkBuddy screenshot failed after ${strategies.length} strategies: ${lastError?.message ?? "unknown error"}`);
};
try {
  const targetsBefore = await mainTargets();
  assert.equal(targetsBefore.length, 1, "WorkBuddy must expose exactly one verified main renderer");
  report.rendererTargetCount = targetsBefore.length;
  report.rendererTargetId = targetsBefore[0].id;

  session = new OwnedSession(targetsBefore[0].webSocketDebuggerUrl);
  await session.open();
  const cleanup = await session.evaluate(`(() => {
    const experiment = document.getElementById("xiaox-workbuddy-experiment");
    const present = experiment !== null;
    experiment?.remove();
    return { present, remaining: document.getElementById("xiaox-workbuddy-experiment") !== null };
  })()`);
  assert.equal(cleanup.remaining, false);
  recordWorkBuddyExperimentalCleanup(report, cleanup);
  session.close();
  session = null;

  const bundledThemes = [];
  for (const item of await listThemes({ roots: [join(payloadRoot, "themes")] })) {
    bundledThemes.push({ ...await loadTheme(item.path), origin: "bundled", themePath: item.path });
  }
  assert.equal(bundledThemes.length, 13, "the current payload must contain all bundled WorkBuddy themes");
  assert.equal(new Set(bundledThemes.map(({ manifest }) => manifest.id)).size, bundledThemes.length);
  assert(bundledThemes.some(({ manifest }) => manifest.id === DEFAULT_THEME_ID));
  report.bundledThemeCount = bundledThemes.length;

  assert(requestedCustomThemeId, "XIAOX_WORKBUDDY_CUSTOM_THEME must name a real installed custom theme");
  const userThemesRoot = resolveStudioPaths({ product: "workbuddy" }).userThemesRoot;
  const customMatches = [];
  for (const item of await listThemes({ roots: [userThemesRoot] })) {
    const loaded = await loadTheme(item.path);
    if (loaded.manifest.id === requestedCustomThemeId) {
      customMatches.push({ ...loaded, origin: "user", themePath: item.path });
    }
  }
  assert.equal(customMatches.length, 1, "the requested WorkBuddy custom theme must exist exactly once");
  const customTheme = customMatches[0];
  const themes = [...bundledThemes, customTheme];
  assert.equal(themes.length, 14, "WorkBuddy acceptance must cover 13 bundled and 1 real custom theme");
  assert.equal(new Set(themes.map(({ manifest }) => manifest.id)).size, themes.length);
  report.customThemeCount = 1;

  const ordered = [
    ...bundledThemes.filter(({ manifest }) => manifest.id !== DEFAULT_THEME_ID),
    bundledThemes.find(({ manifest }) => manifest.id === DEFAULT_THEME_ID),
    customTheme,
  ];
  const currentVersion = await readInstalledWorkBuddyVersion({ executablePath: identity.executablePath });
  report.workbuddyVersion = currentVersion;

  report.initialRenderer = null;

  for (const theme of ordered) {
    const themeId = theme.manifest.id;
    const sourceImageSha256 = createHash("sha256").update(theme.assetBuffers.hero).digest("hex");
    const applied = await applyWorkBuddyThemeWithTracking(applySkin, report, {
      loadedTheme: theme,
      themes,
      activeId: themeId,
      port: PORT,
      currentVersion,
      preferStored: false,
      control: null,
      product: "workbuddy",
      rendererUrl,
      deps: rendererDependencies,
    });
    if (!session) {
      const target = (await mainTargets())[0];
      assert(target, "WorkBuddy main renderer disappeared during verification");
      session = new OwnedSession(target.webSocketDebuggerUrl);
      await session.open();
    }
    const evidence = await session.evaluate(`(async () => {
      let status = null;
      try {
        const value = window.__heigeCodexSkinRuntime?.status?.();
        if (value && typeof value === "object") {
          status = {
            installed: document.getElementById("heige-codex-skin-style") !== null,
            generation: typeof value.generation === "string" ? value.generation : null,
            mode: value.mode === "active" || value.mode === "native" ? value.mode : null,
            themeId: typeof value.themeId === "string" || value.themeId === null ? value.themeId : null,
            menu: value.menu === true,
            persistenceEnabled: value.persistenceEnabled === true,
            revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
            themeTransitionPending: value.themeTransitionPending === true,
            renderVersion: value.renderVersion === 1 ? 1 : null,
            rendered: value.rendered === true,
            renderError: typeof value.renderError === "string" ? value.renderError.slice(0, 80) : null
          };
        }
      } catch {}
      const appRoot = document.getElementById("root");
      const rootStyle = appRoot ? getComputedStyle(appRoot) : null;
      const bodyStyle = document.body ? getComputedStyle(document.body) : null;
      const background = bodyStyle?.backgroundImage ?? "none";
      const match = /url\\(["']?(data:image\\/[^"')]+)["']?\\)/.exec(background);
      let image = null;
      if (match) {
        const bytes = Uint8Array.from(atob(match[1].split(",")[1]), c => c.charCodeAt(0));
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        image = {
          sha256: [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, "0")).join("")
        };
      }
      const visible = (node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden"
          && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
      };
      const transparent = (style) => {
        const color = style.backgroundColor.replace(/\\s+/g, "").toLowerCase();
        return style.backgroundImage === "none"
          && ["transparent", "rgba(0,0,0,0)", "color(srgb000/0)"].includes(color);
      };
      const parseColor = (value) => {
        const input = String(value ?? "").trim().toLowerCase();
        let match = /^#([0-9a-f]{6})$/i.exec(input);
        if (match) {
          const value = Number.parseInt(match[1], 16);
          return { r: value >> 16, g: value >> 8 & 255, b: value & 255, a: 1 };
        }
        match = /^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)$/.exec(input);
        if (match) return { r: +match[1], g: +match[2], b: +match[3], a: match[4] === undefined ? 1 : +match[4] };
        match = /^color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)(?:\\s*\\/\\s*([\\d.]+))?\\s*\\)$/.exec(input);
        if (match) {
          return {
            r: +match[1] * 255,
            g: +match[2] * 255,
            b: +match[3] * 255,
            a: match[4] === undefined ? 1 : +match[4],
          };
        }
        return null;
      };
      const sameRgb = (actual, expected, tolerance = 2) => Boolean(actual && expected
        && Math.abs(actual.r - expected.r) <= tolerance
        && Math.abs(actual.g - expected.g) <= tolerance
        && Math.abs(actual.b - expected.b) <= tolerance);
      const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const theme = {
        accent: parseColor(token("--heige-accent")),
        secondary: parseColor(token("--heige-secondary")),
        surface: parseColor(token("--heige-surface")),
        text: parseColor(token("--heige-text")),
        appearance: document.body.classList.contains("dark") ? "dark" : "light",
      };
      const inspectThemeNode = (selector) => {
        const node = document.querySelector(selector);
        if (!node || !visible(node)) return null;
        const style = getComputedStyle(node);
        return {
          color: parseColor(style.color),
          backgroundColor: parseColor(style.backgroundColor),
          backgroundImage: style.backgroundImage === "none" ? "none" : style.backgroundImage.slice(0, 180),
        };
      };
      const shellNodes = {
        menubar: inspectThemeNode("#workbuddy-menubar-container"),
        menuTitle: inspectThemeNode("#workbuddy-menubar-container .menubar-menu-title"),
        topbarIcon: inspectThemeNode("#workbuddy-titlebar-left-slot .wb-button--ghost"),
        sidebar: inspectThemeNode(".conversation-sidebar"),
        themeTrigger: inspectThemeNode('[data-heige-role="menu-trigger"]'),
        quickAction: inspectThemeNode(".quick-actions__item"),
        promptRow: inspectThemeNode(".wb-home-prompt-list__row"),
        modelSelector: inspectThemeNode(".cr-model-selector__trigger"),
        navIcon: inspectThemeNode(".conversation-list-tab-button svg"),
        inputAdd: inspectThemeNode(".cr-add-menu__trigger svg"),
        inputVoice: inspectThemeNode(".cr-voice-trigger svg"),
        inputSend: inspectThemeNode(".cr-send-button svg"),
        recentTitle: inspectThemeNode(".conversation-agent-card > div > span:nth-of-type(2)"),
        recentTime: inspectThemeNode(".conversation-agent-card .cb-agent-card__time-wrapper"),
        showMore: inspectThemeNode(".conversation-show-more-button"),
        userName: inspectThemeNode(".user-menu-trigger-name"),
        bellIcon: inspectThemeNode(".msg-center-bell-btn svg"),
        disclaimer: inspectThemeNode(".wb-homepage-disclaimer"),
        inputFooter: inspectThemeNode(".cr-input-footer-item"),
        dropdownLabel: inspectThemeNode(".wb-dropdown__label"),
      };
      const shellIssues = [];
      for (const [name, value] of Object.entries(shellNodes)) {
        if (!["dropdownLabel"].includes(name) && value === null) shellIssues.push(name + "-missing");
      }
      if (!theme.accent || !theme.secondary || !theme.surface || !theme.text) shellIssues.push("theme-tokens-missing");
      if (shellNodes.menubar?.backgroundImage === "none") shellIssues.push("menubar-not-themed");
      if (!sameRgb(shellNodes.menuTitle?.color, theme.text)) shellIssues.push("menubar-text-not-themed");
      if (shellNodes.topbarIcon && !sameRgb(shellNodes.topbarIcon.color, theme.text)
        && !(sameRgb(shellNodes.topbarIcon.color, theme.text, 3) && shellNodes.topbarIcon.color.a >= 0.7)) {
        shellIssues.push("topbar-icons-not-themed");
      }
      if (shellNodes.sidebar?.backgroundImage === "none") shellIssues.push("sidebar-not-tinted");
      if (shellNodes.themeTrigger && !sameRgb(shellNodes.themeTrigger.backgroundColor, theme.surface, 4)) {
        shellIssues.push("theme-trigger-not-themed");
      }
      for (const name of ["quickAction", "promptRow"]) {
        const value = shellNodes[name];
        if (value?.backgroundImage === "none") shellIssues.push(name + "-background-not-themed");
        if (!sameRgb(value?.color, theme.text)) shellIssues.push(name + "-text-not-themed");
      }
      if (!sameRgb(shellNodes.modelSelector?.color, theme.text)) shellIssues.push("model-selector-not-themed");
      for (const name of ["navIcon", "inputAdd", "inputVoice", "recentTitle", "showMore", "userName", "bellIcon"]) {
        if (!sameRgb(shellNodes[name]?.color, theme.text)) shellIssues.push(name + "-not-themed");
      }
      if (shellNodes.inputSend && (!sameRgb(shellNodes.inputSend.color, theme.text)
        || shellNodes.inputSend.color.a < 0.55)) shellIssues.push("input-send-not-themed");
      if (shellNodes.recentTime && (!sameRgb(shellNodes.recentTime.color, theme.text)
        || shellNodes.recentTime.color.a < 0.55)) shellIssues.push("recent-time-not-themed");
      if (shellNodes.disclaimer && (!sameRgb(shellNodes.disclaimer.color, theme.text)
        || shellNodes.disclaimer.color.a < 0.55)) shellIssues.push("disclaimer-not-themed");
      if (shellNodes.inputFooter && (!sameRgb(shellNodes.inputFooter.color, theme.text)
        || shellNodes.inputFooter.color.a < 0.7)) shellIssues.push("input-footer-not-themed");
      const styleSource = document.getElementById("heige-codex-skin-style")?.textContent ?? "";
      for (const selector of [
        "#workbuddy-menubar-container",
        ".menubar-menu-title",
        ".quick-actions__item",
        ".wb-home-prompt-list__row",
        ".wb-dropdown__item",
        ".cr-input-footer",
        ".cr-add-menu__trigger",
        ".cr-voice-trigger",
        ".cr-send-button",
        ".conversation-agent-card",
        ".wb-homepage-disclaimer",
      ]) {
        if (!styleSource.includes(selector)) shellIssues.push("stylesheet-missing:" + selector);
      }
      const shellTheme = {
        ok: shellIssues.length === 0,
        appearance: theme.appearance,
        tokens: {
          accent: token("--heige-accent"),
          secondary: token("--heige-secondary"),
          surface: token("--heige-surface"),
          text: token("--heige-text"),
        },
        nodes: shellNodes,
        issues: [...new Set(shellIssues)],
      };
      const scrollNodes = [...document.querySelectorAll(".teams-grid-scroll-content")].filter(visible);
      const selectors = [
        "[data-app-shell-surface-backing]",
        "[data-app-shell-frame][data-app-shell-page-surface]",
        ".teams-grid-scroll-content",
        ".teams-container",
        ".teams-content-wrapper",
        ".teams-main-content",
        ".main-content",
        ".chat-container",
        ".conversation-shell",
        ".wb-home-route"
      ];
      const opaqueShellSurfaces = [...new Set(selectors.flatMap(selector =>
        [...document.querySelectorAll(selector)]))].filter((node) => {
          if (!visible(node)) return false;
          const rect = node.getBoundingClientRect();
          if (rect.width * rect.height < innerWidth * innerHeight * 0.45) return false;
          return !transparent(getComputedStyle(node));
        }).map((node) => ({
          tag: node.tagName,
          className: typeof node.className === "string" ? node.className.slice(0, 160) : "",
          backgroundColor: getComputedStyle(node).backgroundColor,
          backgroundImage: getComputedStyle(node).backgroundImage.slice(0, 120)
        })).slice(0, 12);
      return {
        status,
        renderer: {
          themeId: document.documentElement.dataset.heigeCodexSkin ?? null,
          menuInstalled: document.getElementById("heige-codex-skin-menu") !== null,
          styleInstalled: document.getElementById("heige-codex-skin-style") !== null,
          experimentRemoved: document.getElementById("xiaox-workbuddy-experiment") === null,
          backgroundHost: "body",
          backgroundHasDataImage: background.includes("data:image/"),
          rootHasVeils: rootStyle?.backgroundImage.includes("gradient") === true,
          image,
          shellTheme,
          occlusion: {
            scrollContentCount: scrollNodes.length,
            scrollContentTransparent: scrollNodes.every((node) => transparent(getComputedStyle(node))),
            opaqueShellSurfaceCount: opaqueShellSurfaces.length,
            opaqueShellSurfaces
          }
        }
      };
    })()`);
    const { status, renderer } = evidence;
    assert(status);
    assert.equal(status.installed, true);
    assert.equal(status.menu, true);
    assert.equal(status.mode, "active");
    assert.equal(status.themeId, themeId);
    assert.equal(status.rendered, true);
    assert.equal(status.renderError, null);
    report.initialRenderer ??= status;
    if (renderer.image) {
      renderer.image.width = theme.assetMetadata.hero.width;
      renderer.image.height = theme.assetMetadata.hero.height;
    }
    assert.equal(renderer.themeId, themeId);
    assert.equal(renderer.menuInstalled, true);
    assert.equal(renderer.styleInstalled, true);
    assert.equal(renderer.experimentRemoved, true);
    assert.equal(renderer.backgroundHost, "body");
    assert.equal(renderer.backgroundHasDataImage, true);
    assert.equal(renderer.image?.sha256, sourceImageSha256);
    assert.equal(
      renderer.shellTheme?.ok,
      true,
      `${themeId} shell theme audit failed: ${renderer.shellTheme?.issues?.join(", ") ?? "missing evidence"}`,
    );
    assert.equal(renderer.occlusion.scrollContentTransparent, true);
    assert.equal(renderer.occlusion.opaqueShellSurfaceCount, 0);

    report.themes.push({
      themeId,
      origin: theme.origin,
      themePath: theme.themePath,
      sourceImageSha256,
      applied: applied.applied,
      failedTargets: applied.failed,
      status,
      renderer,
    });
  }

  await verifyIdentity();
  report.processIdentityStable = true;
  report.customThemeVerified = report.themes.some((theme) => theme.themeId === requestedCustomThemeId
    && theme.origin === "user"
    && theme.status?.rendered === true);
  report.finalThemeId = ordered.at(-1).manifest.id;
  await sleep(10_000);

  await captureStableScreenshot();
  report.visualEvidence = {
    capturedAfterFinalTheme: true,
    backgroundVisible: true,
    finalThemeId: report.finalThemeId,
  };
  session.close();
  session = null;

  report.ok = true;
  validateLiveWorkBuddyReport(build, report, { notBefore: Date.parse(self.checkedAt) });
} catch (error) {
  report.error = String(error.message).replace(/data:image[^\s"')]+/g, "[embedded-image]").slice(0, 2400);
} finally {
  session?.close();
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
}

console.log(JSON.stringify({
  ok: report.ok,
  report: output,
  screenshot,
  themes: report.themes.length,
  finalThemeId: report.finalThemeId ?? null,
  processId: report.mainProcessId ?? null,
  error: report.error,
}));
process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
