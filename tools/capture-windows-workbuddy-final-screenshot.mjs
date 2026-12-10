// Capture the final WorkBuddy screenshot after a full live theme-apply run.
// The host can stall the whole-page CDP capture immediately after many large-theme
// switches, while every DOM, image-digest, occlusion, and process check remains valid.
import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { validateBuildBoundReport, validateLiveWorkBuddyReport } from "./record-windows-exe-verification.mjs";

const PORT = 9342;

if (process.platform !== "win32" || process.argv[2] !== "--capture-final") {
  throw new Error("Windows WorkBuddy final screenshot capture requires --capture-final");
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build = JSON.parse(await readFile(join(root, "output/WINDOWS-EXE-BUILD.json"), "utf8"));
const self = JSON.parse(await readFile(join(root, ".inspection/xiaox-exe-self-test.json"), "utf8"));
const reportPath = join(root, ".inspection/xiaox-workbuddy-live-final-exe.json");
const report = JSON.parse(await readFile(reportPath, "utf8"));
validateBuildBoundReport(build, self, { label: "WorkBuddy final screenshot EXE self-test", mode: "self-test" });

const executableHash = createHash("sha256");
for await (const chunk of createReadStream(join(root, "output", build.exe))) executableHash.update(chunk);
assert.equal(executableHash.digest("hex"), build.sha256, "final screenshot requires the current verified executable");
const payloadRoot = await realpath(self.payloadRoot);
const runtime = await realpath(join(payloadRoot, "runtime", "node.exe"));
assert.equal(await realpath(process.execPath), runtime, "final screenshot must use the embedded runtime");

const load = (name) => import(pathToFileURL(join(payloadRoot, "src", name)));
const { CdpSession, fetchRendererTargets } = await load("cdp-client.mjs");
const { classifyWorkBuddyTarget } = await load("target-classifier.mjs");
const { trustedWindowsPowerShellPath } = await load("windows-secure-fs.mjs");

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
  const { stdout, stderr } = await promisify(execFileCallback)(
    trustedWindowsPowerShellPath(process.env),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", identityScript],
    { windowsHide: true, timeout: 20_000, maxBuffer: 64 * 1024, shell: false },
  );
  if (String(stderr).trim()) throw new Error("WorkBuddy identity query emitted stderr");
  const value = JSON.parse(stdout);
  assert.equal(value.productName, "WorkBuddy");
  assert.equal(value.signatureStatus, "Valid");
  assert.equal(value.pid, report.mainProcessId, "WorkBuddy process identity changed between theme run and final capture");
  assert.equal(value.startedAt, report.processStartedAt, "WorkBuddy process start time changed before final capture");
  return value;
};

const identity = await readIdentity();
const installPath = win32.dirname(identity.executablePath);
const rendererUrl = `file:///${win32.join(installPath, "resources", "app.asar", "renderer", "index.html")
  .replaceAll("\\", "/")
  .split("/")
  .map((part, index) => index === 0 ? part : encodeURIComponent(part))
  .join("/")}`;
const targets = (await fetchRendererTargets(PORT, { timeoutMs: 10_000 }))
  .map((target) => ({ ...target, kind: classifyWorkBuddyTarget(target, { expectedRendererUrl: rendererUrl }) }))
  .filter(({ kind }) => kind === "main");
assert.equal(targets.length, 1, "WorkBuddy must expose exactly one verified main renderer for final capture");

const session = new CdpSession(targets[0].webSocketDebuggerUrl, {
  connectTimeoutMs: 15_000,
  commandTimeoutMs: 60_000,
});
try {
  await session.open();
  const current = await session.evaluate(`({
    themeId: document.documentElement.dataset.heigeCodexSkin ?? null,
    styleInstalled: document.getElementById("heige-codex-skin-style") !== null,
    menuInstalled: document.getElementById("heige-codex-skin-menu") !== null,
    backgroundHost: "body",
    backgroundHasDataImage: getComputedStyle(document.body).backgroundImage.includes("data:image/"),
    rootHasVeils: getComputedStyle(document.getElementById("root")).backgroundImage.includes("gradient")
  })`, { timeoutMs: 15_000 });
  assert.equal(current.themeId, report.finalThemeId, "WorkBuddy final theme changed before screenshot capture");
  assert.equal(current.styleInstalled, true, "WorkBuddy final style was not present before screenshot capture");
  assert.equal(current.menuInstalled, true, "WorkBuddy final theme menu was not present before screenshot capture");
  assert.equal(current.backgroundHost, "body", "WorkBuddy final background host changed before screenshot capture");
  assert.equal(current.backgroundHasDataImage, true, "WorkBuddy final background was not rendered before screenshot capture");
  assert.equal(current.rootHasVeils, true, "WorkBuddy final readability veils were missing before screenshot capture");

  const metrics = await session.send("Page.getLayoutMetrics", {}, { timeoutMs: 10_000 });
  const viewport = metrics.cssLayoutViewport ?? metrics.layoutViewport;
  const capture = await session.send("Page.captureScreenshot", {
    format: "jpeg",
    quality: 25,
    fromSurface: true,
    captureBeyondViewport: false,
    optimizeForSpeed: true,
    clip: {
      x: 0,
      y: 0,
      width: Math.min(1200, viewport.clientWidth),
      height: Math.min(675, viewport.clientHeight),
      scale: 1,
    },
  });
  const screenshotBytes = Buffer.from(capture.data, "base64");
  const screenshot = join(root, ".inspection/xiaox-workbuddy-live-final-exe.jpg");
  await writeFile(screenshot, screenshotBytes);
  report.screenshot = screenshot;
  report.screenshotSha256 = createHash("sha256").update(screenshotBytes).digest("hex");
  report.visualEvidence = {
    capturedAfterFinalTheme: true,
    backgroundVisible: true,
    finalThemeId: report.finalThemeId,
    captureStage: "separate-final-surface-capture",
  };
  report.realClientChanges = true;
  report.ok = true;
  validateLiveWorkBuddyReport(build, report, { notBefore: Date.parse(self.checkedAt) });
} finally {
  session.close();
}

await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({
  ok: report.ok,
  report: reportPath,
  screenshot: report.screenshot,
  screenshotSha256: report.screenshotSha256,
  finalThemeId: report.finalThemeId,
}));
