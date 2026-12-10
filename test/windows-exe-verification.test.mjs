import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";

import { recordWindowsExeVerification, validateBuildBoundReport, validateLiveSkinApplyReport,
  validateRealReopenReport, validateLiveCommunityReport, validateLiveWorkBuddyReport } from "../tools/record-windows-exe-verification.mjs";

const build = {
  product: "Xiaox Codex Skin Studio",
  version: "0.4.2",
  sha256: "a".repeat(64),
  payloadSha256: "b".repeat(64),
  communityOrigin: "https://api.dreamskin.cc",
};

function report(mode) {
  return {
    ok: true,
    product: build.product,
    version: build.version,
    executableSha256: build.sha256,
    payloadSha256: build.payloadSha256,
    payloadRoot: "C:\\isolated-cache\\" + build.payloadSha256.slice(0, 16),
    checkedAt: "2026-11-21T08:00:00.000Z",
    ...(mode ? { mode } : {}),
  };
}

function liveReport() {
  const themeId = "different-bundled-theme";
  const imageSha256 = "c".repeat(64);
  return {
    ...report(),
    action: "skin-apply",
    productionBridge: true,
    mocksUsed: false,
    realClientChanges: true,
    bypassInjectorUsed: false,
    requiresNonIdempotentApply: true,
    clientRestarted: false,
    bridgeExitCode: 0,
    themeId,
    initialRenderer: { themeId: "previous-theme", renderVersion: 1 },
    bridgeResult: { completion: "complete", bootstrapIdempotent: false, mode: "active", themeId },
    localState: { mode: "active", selectedThemeId: themeId, activeThemeId: themeId },
    session: { mode: "active", activeThemeId: themeId, process: { pid: 4242, startedAt: "2026-11-21T07:00:00Z" } },
    mainProcessId: 4242,
    renderer: { themeId, health: { renderVersion: 1, rendered: true, renderError: null },
      image: { sha256: imageSha256, width: 1280, height: 720 }, rootHasVeils: true },
    sourceImageSha256: imageSha256,
  };
}

test("EXE reports bind to the exact executable and hash-addressed payload, not just the version", () => {
  assert.equal(validateBuildBoundReport(build, report("self-test"), { mode: "self-test" }), Date.parse("2026-11-21T08:00:00Z"));
  // Native-only changes can retain both the version and payload archive.
  assert.throws(() => validateBuildBoundReport({ ...build, sha256: "d".repeat(64) }, report("self-test")), /current executable/);
  assert.throws(() => validateBuildBoundReport({ ...build, payloadSha256: "d".repeat(64) }, report("self-test")), /current payload/);
});

test("EXE reports reject an unrelated extraction directory and legacy unbound reports", () => {
  assert.throws(() => validateBuildBoundReport(build, { ...report("self-test"), payloadRoot: "C:\\old-cache\\" + "d".repeat(16) }), /cache is not the current payload/);
  const legacy = report("self-test");
  delete legacy.executableSha256;
  delete legacy.payloadSha256;
  assert.throws(() => validateBuildBoundReport(build, legacy), /current executable/);
});

test("EXE self and UI reports retain separate modes and timestamp evidence", () => {
  assert.throws(() => validateBuildBoundReport(build, report("smoke-ui"), { mode: "self-test" }), /wrong verification mode/);
  assert.throws(() => validateBuildBoundReport(build, { ...report("self-test"), checkedAt: undefined }), /timestamp/);
  assert.throws(() => validateBuildBoundReport(build, report("self-test"), { notBefore: Date.parse("2026-11-21T08:01:00Z") }), /timestamp/);
});

test("release evidence accepts a fresh real Apply with matching bridge, durable session and pixels", () => {
  assert.doesNotThrow(() => validateLiveSkinApplyReport(build, liveReport(), { notBefore: Date.parse("2026-11-21T08:00:00Z") }));
});

test("release evidence rejects a same-version historical Apply, including one from the same payload", () => {
  assert.throws(() => validateLiveSkinApplyReport({ ...build, sha256: "d".repeat(64) }, liveReport()), /current executable/);
  assert.throws(() => validateLiveSkinApplyReport(build, liveReport(), { notBefore: Date.parse("2026-11-21T08:01:00Z") }), /timestamp/);
});

test("UI fixture success can never replace real Apply evidence", () => {
  const fixture = { ...liveReport(), mode: "smoke-ui", realClientChanges: false, mocksUsed: true };
  assert.throws(() => validateLiveSkinApplyReport(build, fixture));
  const idempotent = liveReport();
  idempotent.bridgeResult.bootstrapIdempotent = true;
  assert.throws(() => validateLiveSkinApplyReport(build, idempotent));
});

test("live Apply requires selected, active, durable and renderer themes to all agree", async (t) => {
  for (const [name, mutate] of [
    ["native local state", (value) => { value.localState.mode = "native"; }],
    ["wrong selected theme", (value) => { value.localState.selectedThemeId = "previous-theme"; }],
    ["missing durable session", (value) => { delete value.session; }],
    ["unowned durable session", (value) => { value.session.activeThemeId = null; }],
    ["different desktop process", (value) => { value.session.process.pid++; }],
    ["default renderer", (value) => { value.renderer.themeId = null; }],
    ["unpainted image", (value) => { value.renderer.health.rendered = false; }],
    ["wrong image pixels", (value) => { value.renderer.image.sha256 = "d".repeat(64); }],
    ["missing initial renderer", (value) => { delete value.initialRenderer; }],
    ["no actual theme change", (value) => { value.initialRenderer.themeId = value.themeId; }],
  ]) {
    await t.test(name, () => {
      const value = liveReport();
      mutate(value);
      assert.throws(() => validateLiveSkinApplyReport(build, value));
    });
  }
});

function realReopenReport() {
  const live = liveReport();
  const process = { pid: 4343, startedAt: "2026-11-21T07:30:00Z" };
  const task = { ok: true, controllerCurrentPayload: true, currentAppIdentity: true };
  const shortcuts = { ok: true, entries: [{ targetCurrentPayload: true }, { targetCurrentPayload: true }] };
  return { ...report(), action: "normal-close-and-preserved-skin-reopen", explicitApply: true,
    realClientChanges: true, normalCloseConfirmed: true, clientRestarted: true, automaticRestoreVerified: true,
    mocksUsed: false, bypassInjectorUsed: false,
    launcher: { noArguments: true, path: report().payloadRoot + "\\runtime\\XiaoxCodexLauncher.exe" },
    precloseHandoff: { action: "handoff", ackVerified: true },
    beforeTask: structuredClone(task), afterTask: structuredClone(task),
    beforeShortcuts: structuredClone(shortcuts), afterShortcuts: structuredClone(shortcuts),
    beforeProcess: live.session.process, afterProcess: process,
    state: { selectedThemeId: live.themeId, persistenceEnabled: true },
    session: { mode: "active", activeThemeId: live.themeId, process },
    themeId: live.themeId, sourceImageSha256: live.sourceImageSha256,
    renderer: { ...live.renderer, surfaces: [{ visible: true, backgroundImage: "none", backgroundColor: "rgba(0, 0, 0, 0)" }] } };
}

function communityReport() {
  return { ...report(), action: "community-preview-and-isolated-install", origin: build.communityOrigin,
    runtime: report().payloadRoot + "\\runtime\\node.exe",
    productionFactory: true, injectedDependencies: false, realClientChanges: false, applied: false, cssExecuted: false,
    separateProductLibraries: true, writesConfinedTo: "C:\\workspace\\.inspection\\isolated-community-run",
    products: ["codex", "workbuddy"].map(product => ({ product,
      stateRoot: "C:\\workspace\\.inspection\\isolated-community-run\\user-data\\" + product,
      bundledThemes: 13, installedThemesAfter: 14, directoryTotal: 100,
      sourcePackageId: "ver_12345678", sourceSha256: "c".repeat(64), imageSha256: "d".repeat(64),
      imageBytes: 2000, previewMime: "image/png", previewBytes: 1000, previewWidth: 640, previewHeight: 360,
      previewOnlyBeforeInstall: true, noThemePublishedByPreview: true, installedAttributionMatchesAuthenticatedPackage: true,
      exactOriginalBytes: true, noStateOrSessionWritten: true,
      author: "GuiMing", previewAuthor: "GuiMing555",
    })) };
}

function workBuddyLiveReport() {
  const themes = Array.from({ length: 14 }, (_, index) => {
    const themeId = index === 13 ? "custom-skin-12345678" : index === 12 ? "miku-488137" : `theme-${index}`;
    const sourceImageSha256 = createHash("sha256").update(`image-${index}`).digest("hex");
    return {
      themeId,
      origin: index === 13 ? "user" : "bundled",
      themePath: `C:\\themes\\${themeId}`,
      sourceImageSha256,
      applied: 1,
      failedTargets: [],
      status: { installed: true, menu: true, mode: "active", themeId, rendered: true, renderError: null },
      renderer: {
        backgroundHost: "body",
        backgroundHasDataImage: true,
        image: { sha256: sourceImageSha256, width: 1600, height: 900 },
        rootHasVeils: true,
        shellTheme: {
          ok: true,
          appearance: index % 2 === 0 ? "light" : "dark",
          tokens: {
            accent: "#19c9e5",
            secondary: "#ed6ec1",
            surface: index % 2 === 0 ? "#f5f6fc" : "#171a2e",
            text: index % 2 === 0 ? "#122c60" : "#f0e6c8",
          },
          issues: [],
        },
        occlusion: { scrollContentCount: 1, scrollContentTransparent: true, opaqueShellSurfaceCount: 0 },
      },
    };
  });
  return {
    ...report(),
    action: "workbuddy-all-themes-live-apply",
    productionPayload: true,
    productionModules: true,
    mocksUsed: false,
    realClientChanges: true,
    bypassInjectorUsed: false,
    experimentalStyleRemoved: true,
    bundledThemeCount: 13,
    customThemeCount: 1,
    customThemeId: "custom-skin-12345678",
    customThemeVerified: true,
    app: {
      productName: "WorkBuddy",
      signatureStatus: "Valid",
      signerSubject: "CN=Tencent Technology (Shenzhen) Company Limited, O=Tencent Technology (Shenzhen) Company Limited",
      fileVersion: "5.11.3.0",
    },
    workbuddyVersion: "5.11.3",
    mainProcessId: 4242,
    processStartedAt: "2026-11-22T07:00:00Z",
    rendererUrl: "file:///C:/Users/example/AppData/Local/Programs/WorkBuddy/resources/app.asar/renderer/index.html?locale=zh-CN",
    rendererTargetId: "renderer_target_123",
    processIdentityStable: true,
    rendererTargetCount: 1,
    themes,
    finalThemeId: "custom-skin-12345678",
    screenshot: "C:\\workspace\\.inspection\\xiaox-workbuddy-live-final-exe.png",
    screenshotSha256: "e".repeat(64),
    visualEvidence: { capturedAfterFinalTheme: true, backgroundVisible: true },
  };
}

test("online community evidence binds to the current build and keeps preview metadata distinct from verified package attribution", () => {
  assert.doesNotThrow(() => validateLiveCommunityReport(build, communityReport(), { notBefore: Date.parse(report().checkedAt) }));
  assert.throws(() => validateLiveCommunityReport({ ...build, sha256: "d".repeat(64) }, communityReport()), /current executable/);
  assert.throws(() => validateLiveCommunityReport({ ...build, payloadSha256: "e".repeat(64) }, communityReport()), /current payload/);
  assert.throws(() => validateLiveCommunityReport(build, communityReport(), { notBefore: Date.parse(report().checkedAt) + 1 }), /timestamp/);
  const legacy = communityReport(); delete legacy.executableSha256;
  assert.throws(() => validateLiveCommunityReport(build, legacy), /current executable/);
});

test("online community release evidence requires real isolated image preview and independently authenticated install", async t => {
  for (const [name, mutate] of [
    ["wrong action", value => { value.action = "skin-apply"; }],
    ["foreign origin", value => { value.origin = "https://outside.invalid"; }],
    ["external runtime", value => { value.runtime = "C:\\other\\node.exe"; }],
    ["mocked factory", value => { value.injectedDependencies = true; }],
    ["real client touched", value => { value.realClientChanges = true; }],
    ["preview legacy package path", value => { delete value.products[0].previewOnlyBeforeInstall; }],
    ["preview published a theme", value => { value.products[0].noThemePublishedByPreview = false; }],
    ["unverified attribution", value => { value.products[0].installedAttributionMatchesAuthenticatedPackage = false; }],
    ["state written", value => { value.products[1].noStateOrSessionWritten = false; }],
    ["original bytes changed", value => { value.products[1].exactOriginalBytes = false; }],
    ["missing artwork digest", value => { delete value.products[1].imageSha256; }],
    ["zero-width preview", value => { value.products[0].previewWidth = 0; }],
    ["non-native image type", value => { value.products[0].previewMime = "image/svg+xml"; }],
    ["wrong products", value => { value.products.pop(); }],
    ["same product state root", value => { value.products[1].stateRoot = value.products[0].stateRoot; }],
    ["external state writes", value => { value.products[1].stateRoot = "C:\\real-user\\themes"; }],
  ]) {
    await t.test(name, () => {
      const value = communityReport(); mutate(value);
      assert.throws(() => validateLiveCommunityReport(build, value));
    });
  }
});

test("real reopen evidence requires a new process and automatic visible restoration", async t => {
  assert.doesNotThrow(() => validateRealReopenReport(build, realReopenReport()));
  for (const [name, mutate] of [
    ["fixture", value => { value.mocksUsed = true; }],
    ["no actual exit", value => { value.normalCloseConfirmed = false; }],
    ["same client process", value => { value.afterProcess = { ...value.beforeProcess }; }],
    ["no background ACK", value => { value.precloseHandoff.ackVerified = false; }],
    ["old task payload", value => { value.afterTask.controllerCurrentPayload = false; }],
    ["wrong restored theme", value => { value.renderer.themeId = "previous-theme"; }],
    ["unpainted image", value => { value.renderer.health.rendered = false; }],
    ["opaque shell", value => { value.renderer.surfaces[0].backgroundColor = "rgb(0, 0, 0)"; }],
  ]) {
    await t.test(name, () => {
      const value = realReopenReport(); mutate(value);
      assert.throws(() => validateRealReopenReport(build, value));
    });
  }
});

test("WorkBuddy release evidence covers every theme and rejects a hidden or unrelated shell", async t => {
  assert.doesNotThrow(() => validateLiveWorkBuddyReport(build, workBuddyLiveReport(), { notBefore: Date.parse(report().checkedAt) }));
  for (const [name, mutate] of [
    ["historical executable", value => { value.executableSha256 = "d".repeat(64); }],
    ["fixture application", value => { value.mocksUsed = true; }],
    ["temporary experiment still present", value => { value.experimentalStyleRemoved = false; }],
    ["unofficial client", value => { value.app.signatureStatus = "NotSigned"; }],
    ["missing theme", value => { value.themes.pop(); }],
    ["hidden background", value => { value.themes[3].status.rendered = false; }],
    ["missing menu", value => { value.themes[5].status.menu = false; }],
    ["wrong image bytes", value => { value.themes[7].renderer.image.sha256 = "f".repeat(64); }],
    ["unthemed shell", value => { value.themes[8].renderer.shellTheme.ok = false; value.themes[8].renderer.shellTheme.issues = ["menubar-not-themed"]; }],
    ["missing shell audit", value => { delete value.themes[8].renderer.shellTheme; }],
    ["opaque scroll content", value => { value.themes[9].renderer.occlusion.scrollContentTransparent = false; }],
    ["opaque shell surface", value => { value.themes[10].renderer.occlusion.opaqueShellSurfaceCount = 1; }],
    ["wrong background host", value => { value.themes[11].renderer.backgroundHost = "#root"; }],
    ["custom theme not verified", value => { value.customThemeVerified = false; }],
    ["no final screenshot", value => { delete value.screenshotSha256; }],
  ]) {
    await t.test(name, () => {
      const value = workBuddyLiveReport();
      mutate(value);
      assert.throws(() => validateLiveWorkBuddyReport(build, value));
    });
  }
});

test("stale evidence leaves the build's pending release report unchanged", async (t) => {
  const temporaryRoot = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(temporaryRoot, "xiaox-exe-verification-")));
  t.after(async () => {
    assert.equal(dirname(root).toLowerCase(), temporaryRoot.toLowerCase());
    assert.match(basename(root), /^xiaox-exe-verification-/);
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, "output"));
  await mkdir(join(root, ".inspection"));
  const binary = Buffer.from("isolated executable fixture");
  const currentBuild = { ...build, exe: `Xiaox-Codex-Skin-Studio-${build.version}-win-x64.exe`,
    sha256: createHash("sha256").update(binary).digest("hex"), size: binary.length };
  await writeFile(join(root, "output", currentBuild.exe), binary);
  await writeFile(join(root, "output", "WINDOWS-EXE-BUILD.json"), JSON.stringify(currentBuild));
  const pending = JSON.stringify({ ok: false, reason: "live application has not been verified" });
  const verificationPath = join(root, "output", "WINDOWS-EXE-VERIFICATION.json");
  await writeFile(verificationPath, pending);
  const evidence = {
    "xiaox-exe-self-test.json": report("self-test"),
    "xiaox-exe-ui-test.json": report("smoke-ui"),
    "xiaox-production-bridge.json": {},
    "xiaox-community-factory-live-embedded.json": {},
    "codex-runtime-final-exe.json": {},
    "xiaox-live-background-final-exe.json": liveReport(),
    "xiaox-workbuddy-live-final-exe.json": workBuddyLiveReport(),
    "xiaox-background-handoff-046.json": {},
  };
  for (const [name, value] of Object.entries(evidence)) {
    await writeFile(join(root, ".inspection", name), JSON.stringify(value));
  }
  await assert.rejects(recordWindowsExeVerification({ root }), /current executable/);
  assert.equal(await readFile(verificationPath, "utf8"), pending);
});
