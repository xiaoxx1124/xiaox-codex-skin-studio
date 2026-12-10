// Explicit acceptance test of the executable's production bridge on this PC.
// This applies a different bundled theme only when --apply-current is supplied.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateBuildBoundReport } from "./record-windows-exe-verification.mjs";

if (process.platform !== "win32" || process.argv[2] !== "--apply-current"
  || process.argv.length > 4 || (process.argv[3] !== undefined && process.argv[3] !== "--production-cache")) {
  throw new Error("Explicit Windows live acceptance requires --apply-current; it applies a different bundled theme to real Codex.");
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build = JSON.parse(await readFile(join(root, "output/WINDOWS-EXE-BUILD.json"), "utf8"));
const self = JSON.parse(await readFile(join(root, ".inspection/xiaox-exe-self-test.json"), "utf8"));
validateBuildBoundReport(build, self, { label: "live acceptance EXE self-test", mode: "self-test" });
const executableHash = createHash("sha256");
for await (const chunk of createReadStream(join(root, "output", build.exe))) executableHash.update(chunk);
assert.equal(executableHash.digest("hex"), build.sha256, "live acceptance requires the current verified executable");
let selectedPayload = self.payloadRoot;
if (process.argv[3] === "--production-cache") {
  const production = JSON.parse(await readFile(join(root, ".inspection/xiaox-production-payload.json"), "utf8"));
  validateBuildBoundReport(build, production, { label: "verified production payload" });
  assert.equal(production.filesVerified, build.files);
  assert.equal(production.nativePayloadVerifierUsed, true);
  assert.equal(production.payloadRoot, join(process.env.LOCALAPPDATA, "XiaoxCodexSkinStudio", build.payloadSha256.slice(0, 16)));
  selectedPayload = production.payloadRoot;
}
const payloadRoot = await realpath(selectedPayload);
const load = (name) => import(pathToFileURL(join(payloadRoot, "src", name)));
const { resolveStudioPaths } = await load("constants.mjs");
const paths = resolveStudioPaths({ product: "codex" });
const { loadTheme } = await load("theme-schema.mjs");
const { readSessionState } = await load("state-store.mjs");
const runtime = join(payloadRoot, "runtime/node.exe");
const report = { schemaVersion: 1, ok: false, checkedAt: new Date().toISOString(), product: self.product,
  version: self.version, payloadRoot, payloadSha256: build.payloadSha256, executableSha256: build.sha256,
  runtime, productionBridge: true, mocksUsed: false,
  realClientChanges: false, action: "skin-apply", themeId: null, sourceImageSha256: null,
  bypassInjectorUsed: false, requiresNonIdempotentApply: true };
const output = join(root, ".inspection/xiaox-live-background-final-exe.json");
let session;
let selectedThemeId = null;
let expectedImageHash = null;
async function openLiveRendererSession(fetchRendererTargets, CdpSession, classifyCodexTargets) {
  const deadline = Date.now() + 45_000;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let candidate;
    try {
      const remainingMs = Math.max(1, deadline - Date.now());
      const targets = classifyCodexTargets(await fetchRendererTargets(9341, {
        timeoutMs: Math.min(15_000, remainingMs),
      })).filter(({ kind }) => kind === "main");
      assert.equal(targets.length, 1);
      candidate = new CdpSession(targets[0].webSocketDebuggerUrl, {
        commandTimeoutMs: 15_000,
        connectTimeoutMs: 10_000,
        enableDomains: false,
      });
      await candidate.open();
      return candidate;
    } catch (error) {
      candidate?.close();
      lastError = error;
      if (attempt === 2 || Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  throw new Error(`live renderer CDP session did not become ready: ${lastError?.message ?? "unknown error"}`);
}
try {
  const { queryWindowsRuntimeSnapshot, classifyWindowsPreflightSnapshot } = await load("windows-runtime.mjs");
  const runtimeOptions = { port: 9341,
    powershellPath: join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    commonScriptPath: join(payloadRoot, "scripts/windows/lib/common.ps1") };
  const before = await queryWindowsRuntimeSnapshot(runtimeOptions);
  const originalProcess = classifyWindowsPreflightSnapshot(before, { port: 9341, requirePort: true }).process;
  const { CdpSession, fetchRendererTargets } = await load("cdp-client.mjs");
  const { classifyCodexTargets } = await load("target-classifier.mjs");
  session = await openLiveRendererSession(fetchRendererTargets, CdpSession, classifyCodexTargets);
  const initialRenderer = await session.evaluate(`({
    themeId: document.documentElement.dataset.heigeCodexSkin ?? null,
    renderVersion: window.__heigeCodexSkinRuntime?.version ?? null
  })`);
  report.initialRenderer = initialRenderer;

  const child = spawn(runtime, [join(payloadRoot, "src/windows-manager-bridge.mjs")], {
    cwd: payloadRoot, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    env: { ...process.env, HEIGE_SKIN_EXISTING_CDP_ONLY: "1" },
  });
  let buffer = "", stderr = "", ready = 0;
  const responses = new Map();
  const timer = setTimeout(() => child.kill(), 240_000);
  let protocolError = null;
  const send = (id, action, params) => child.stdin.write(JSON.stringify({ id, action, params }) + "\n");
  const acceptResponse = async (message) => {
    if (message.event === "ready") {
      ready++;
      if (ready !== 1) throw new Error("production bridge emitted multiple ready events");
      send(1, "skin-list", { product: "codex" });
      return;
    }
    if (!Number.isSafeInteger(message.id)) return;
    responses.set(message.id, message);
    if (!message.ok) throw new Error(message.message || `production bridge request ${message.id} failed`);
    if (message.id === 1) {
      const themes = message.result?.themes;
      if (!Array.isArray(themes)) throw new Error("production bridge skin-list did not return a theme array");
      const candidate = themes.find(({ id, origin }) => origin === "bundled" && id !== initialRenderer.themeId);
      if (!candidate || typeof candidate.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(candidate.id)) {
        throw new Error("no bundled theme different from the currently rendered theme is available");
      }
      selectedThemeId = candidate.id;
      const loadedTheme = await loadTheme(join(payloadRoot, "themes", selectedThemeId));
      expectedImageHash = createHash("sha256").update(loadedTheme.assetBuffers.hero).digest("hex");
      report.themeId = selectedThemeId;
      report.sourceImageSha256 = expectedImageHash;
      report.expectedImageOrigin = "bundled";
      report.realClientChanges = true;
      send(2, "skin-apply", { product: "codex", themeId: selectedThemeId });
      return;
    }
    if (message.id === 2) {
      const applied = message.result;
      assert.equal(applied.completion, "complete");
      assert.equal(applied.mode, "active");
      assert.equal(applied.themeId, selectedThemeId);
      assert.equal(applied.bootstrapIdempotent, false,
        "a different theme must go through the actual apply flow, not the renderer-only fast path");
      report.bridgeResult = applied;
      send(3, "skin-status", { product: "codex" });
      return;
    }
    if (message.id === 3) {
      const state = message.result?.state;
      assert.equal(state?.selectedThemeId, selectedThemeId);
      assert.equal(state?.mode, "active");
      assert.equal(state?.activeThemeId, selectedThemeId);
      report.localState = state;
      send(4, "manager-close", {});
      child.stdin.end();
      return;
    }
    if (message.id === 4) assert.deepEqual(message.result, { closed: true });
  };
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(0, 4000); });
  child.stdout.on("data", chunk => {
    buffer += chunk;
    // skin-list includes the user's real PNG/JPEG previews as well as bundled
    // artwork. Match the native manager's bounded JSON capacity, rather than
    // killing a valid bridge when a user image pushes the gallery above 4 MiB.
    if (Buffer.byteLength(buffer) > 64 * 1024 * 1024) {
      protocolError ??= new Error("production bridge response exceeds the native manager's 64 MiB limit");
      child.kill(); return;
    }
    for (;;) {
      const end = buffer.indexOf("\n"); if (end < 0) break;
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      try {
        const message = JSON.parse(line);
        void acceptResponse(message).catch(error => {
          protocolError ??= error;
          child.kill();
        });
      } catch (error) {
        protocolError ??= error;
        child.kill();
      }
    }
  });
  const exitCode = await new Promise((resolveExit, reject) => {
    child.once("error", reject); child.once("close", resolveExit);
  }).finally(() => clearTimeout(timer));
  assert.equal(protocolError, null, protocolError?.message);
  assert.equal(exitCode, 0, "production bridge must exit cleanly");
  assert.equal(stderr, "", "production bridge emitted stderr");
  assert.equal(ready, 1); assert.equal(buffer.trim(), "");
  for (const id of [1, 2, 3, 4]) assert.equal(responses.get(id)?.ok, true, responses.get(id)?.message || `missing ${id}`);
  assert.notEqual(selectedThemeId, initialRenderer.themeId);
  assert.equal(report.bridgeResult.bootstrapIdempotent, false);
  report.bridgeExitCode = exitCode;
  const snapshot = await queryWindowsRuntimeSnapshot(runtimeOptions);
  const preflight = classifyWindowsPreflightSnapshot(snapshot, { port: 9341, requirePort: true });
  report.packageFullName = snapshot.app.packageFullName; report.mainProcessId = preflight.process.pid;
  assert.equal(preflight.process.pid, originalProcess.pid, "Codex must not restart during live verification");
  assert.equal(preflight.process.startedAt, originalProcess.startedAt, "Codex process identity must remain unchanged");
  const durableSession = await readSessionState(paths.sessionPath);
  assert.equal(durableSession?.mode, "active");
  assert.equal(durableSession?.activeThemeId, selectedThemeId);
  assert.equal(durableSession?.process?.pid, originalProcess.pid);
  assert.equal(durableSession?.process?.startedAt, originalProcess.startedAt);
  report.session = {
    mode: durableSession.mode,
    activeThemeId: durableSession.activeThemeId,
    process: { pid: durableSession.process.pid, startedAt: durableSession.process.startedAt },
  };
  report.clientRestarted = false;
  session.close();
  session = await openLiveRendererSession(fetchRendererTargets, CdpSession, classifyCodexTargets);
  report.renderer = await session.evaluate(`(async () => {
    const health = await window.__heigeCodexSkinRuntime?.verifyRendered?.();
    const body = getComputedStyle(document.body); const root = document.getElementById("root");
    const imageSource = /url\\(["']?(data:image\\/[^"')]+)["']?\\)/.exec(body.backgroundImage)?.[1];
    let image = null;
    if (imageSource) {
      const value = new Image(); value.src = imageSource; await value.decode();
      const bytes = Uint8Array.from(atob(imageSource.split(",")[1]), c => c.charCodeAt(0));
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      image = { width: value.naturalWidth, height: value.naturalHeight,
        sha256: [...new Uint8Array(hash)].map(v => v.toString(16).padStart(2,"0")).join("") };
    }
    return { health, themeId: document.documentElement.dataset.heigeCodexSkin,
      image, rootHasVeils: getComputedStyle(root).backgroundImage.includes("gradient"),
      selectedScheme: getComputedStyle(document.documentElement).colorScheme };
  })()`, { timeoutMs: 30_000 });
  assert.equal(report.renderer.health?.renderVersion, 1);
  assert.equal(report.renderer.health?.rendered, true);
  assert.equal(report.renderer.health?.renderError, null);
  assert.equal(report.renderer.themeId, selectedThemeId);
  assert.equal(report.renderer.image?.sha256, expectedImageHash);
  assert(report.renderer.image.width > 0 && report.renderer.image.height > 0);
  assert.equal(report.renderer.rootHasVeils, true);
  const capture = await session.send("Page.captureScreenshot", { format: "jpeg", quality: 60, captureBeyondViewport: false });
  report.screenshot = join(root, ".inspection/xiaox-live-background-final-exe.jpg");
  await writeFile(report.screenshot, Buffer.from(capture.data, "base64"));
  report.ok = true;
} catch (error) {
  report.error = String(error.message).replace(/data:image[^\s"')]+/g, "[embedded-image]").slice(0, 2000);
} finally {
  session?.close();
  report.finishedAt = new Date().toISOString();
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify({ ok: report.ok, report: output, themeId: selectedThemeId,
  rendered: report.renderer?.health?.rendered, error: report.error }));
process.exitCode = report.ok ? 0 : 1;
