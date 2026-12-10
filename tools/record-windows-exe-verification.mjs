// Consolidate evidence only after running the built executable and real bridge.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const SHA256 = /^[a-f0-9]{64}$/;

export function validateBuildBoundReport(build, report, { label = "verification", mode, notBefore = 0 } = {}) {
  assert.equal(report?.ok, true, `${label} did not pass`);
  assert.match(build.sha256, SHA256, "build executable SHA-256 is missing");
  assert.match(build.payloadSha256, SHA256, "build payload SHA-256 is missing");
  assert.equal(report.product, build.product, `${label} product differs from the current build`);
  assert.equal(report.version, build.version, `${label} version differs from the current build`);
  assert.equal(report.executableSha256, build.sha256, `${label} was not run against the current executable`);
  assert.equal(report.payloadSha256, build.payloadSha256, `${label} was not run against the current payload`);
  assert.equal(typeof report.payloadRoot, "string", `${label} payload root is missing`);
  assert.equal(win32.basename(report.payloadRoot.replace(/[\\/]+$/, "")), build.payloadSha256.slice(0, 16), `${label} cache is not the current payload`);
  if (mode !== undefined) assert.equal(report.mode, mode, `${label} has the wrong verification mode`);
  const checkedAt = Date.parse(report.checkedAt);
  assert.ok(Number.isFinite(checkedAt) && checkedAt >= notBefore, `${label} is missing a fresh verification timestamp`);
  return checkedAt;
}

export function validateLiveSkinApplyReport(build, report, { notBefore = 0 } = {}) {
  validateBuildBoundReport(build, report, { label: "live skin apply", notBefore });
  assert.equal(report.action, "skin-apply");
  assert.equal(report.productionBridge, true);
  assert.equal(report.mocksUsed, false);
  assert.equal(report.realClientChanges, true);
  assert.equal(report.bypassInjectorUsed, false);
  assert.equal(report.requiresNonIdempotentApply, true);
  assert.equal(report.clientRestarted, false);
  assert.equal(report.bridgeExitCode, 0);
  const themeId = report.themeId;
  assert.match(themeId, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(Object.hasOwn(report.initialRenderer ?? {}, "themeId"), "live verification did not observe the initial renderer");
  assert.notEqual(report.initialRenderer?.themeId, themeId, "live verification must apply a different theme");
  assert.equal(report.bridgeResult?.completion, "complete");
  assert.equal(report.bridgeResult?.bootstrapIdempotent, false);
  assert.equal(report.bridgeResult?.mode, "active");
  assert.equal(report.bridgeResult?.themeId, themeId);
  for (const [label, state] of [["local state", report.localState], ["durable session", report.session]]) {
    assert.equal(state?.mode, "active", `${label} is not active`);
    assert.equal(state?.activeThemeId, themeId, `${label} does not own the applied theme`);
  }
  assert.equal(report.localState.selectedThemeId, themeId);
  assert.ok(Number.isSafeInteger(report.mainProcessId) && report.mainProcessId > 0);
  assert.equal(report.session.process?.pid, report.mainProcessId);
  assert.ok(Number.isFinite(Date.parse(report.session.process?.startedAt)));
  assert.equal(report.renderer?.themeId, themeId);
  assert.equal(report.renderer?.health?.renderVersion, 1);
  assert.equal(report.renderer?.health?.rendered, true);
  assert.equal(report.renderer?.health?.renderError, null);
  assert.match(report.sourceImageSha256, SHA256);
  assert.equal(report.renderer?.image?.sha256, report.sourceImageSha256);
  assert.ok(Number.isSafeInteger(report.renderer.image.width) && report.renderer.image.width > 0);
  assert.ok(Number.isSafeInteger(report.renderer.image.height) && report.renderer.image.height > 0);
  assert.equal(report.renderer.rootHasVeils, true);
}

export function validateRealReopenReport(build, report, { notBefore = 0 } = {}) {
  validateBuildBoundReport(build, report, { label: "real exit and reopen", notBefore });
  assert.equal(report.action, "normal-close-and-preserved-skin-reopen");
  for (const key of ["explicitApply", "realClientChanges", "normalCloseConfirmed", "clientRestarted", "automaticRestoreVerified"]) {
    assert.equal(report[key], true, `real reopen lacks ${key}`);
  }
  assert.equal(report.mocksUsed, false);
  assert.equal(report.bypassInjectorUsed, false);
  assert.equal(report.launcher?.noArguments, true);
  assert.equal(win32.normalize(report.launcher?.path ?? ""), win32.join(report.payloadRoot, "runtime", "XiaoxCodexLauncher.exe"));
  assert.equal(report.precloseHandoff?.action, "handoff");
  assert.equal(report.precloseHandoff?.ackVerified, true);
  for (const task of [report.beforeTask, report.afterTask]) {
    assert.equal(task?.ok, true);
    assert.equal(task.controllerCurrentPayload, true);
    assert.equal(task.currentAppIdentity, true);
  }
  for (const shortcuts of [report.beforeShortcuts, report.afterShortcuts]) {
    assert.equal(shortcuts?.ok, true);
    assert.equal(shortcuts.entries?.length, 2);
    assert(shortcuts.entries.every(entry => entry.targetCurrentPayload === true));
  }
  assert.ok(Number.isSafeInteger(report.beforeProcess?.pid) && report.beforeProcess.pid > 0);
  assert.ok(Number.isSafeInteger(report.afterProcess?.pid) && report.afterProcess.pid > 0);
  assert.notEqual(report.beforeProcess.pid, report.afterProcess.pid);
  assert.ok(Date.parse(report.afterProcess.startedAt) > Date.parse(report.beforeProcess.startedAt));
  assert.equal(report.session?.process?.pid, report.afterProcess.pid);
  assert.equal(report.session.process.startedAt, report.afterProcess.startedAt);
  assert.equal(report.session.mode, "active");
  assert.match(report.themeId, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.equal(report.state?.selectedThemeId, report.themeId);
  assert.equal(report.state?.persistenceEnabled, true);
  assert.equal(report.session.activeThemeId, report.themeId);
  assert.equal(report.renderer?.themeId, report.themeId);
  assert.deepEqual(report.renderer?.health, { renderVersion: 1, rendered: true, renderError: null });
  assert.match(report.sourceImageSha256, SHA256);
  assert.equal(report.renderer?.image?.sha256, report.sourceImageSha256);
  assert.ok(report.renderer.image.width > 0 && report.renderer.image.height > 0);
  assert.equal(report.renderer.rootHasVeils, true);
  assert(Array.isArray(report.renderer.surfaces));
  assert(report.renderer.surfaces.every(surface => !surface.visible || (surface.backgroundImage === "none"
    && ["transparent", "rgba(0, 0, 0, 0)"].includes(surface.backgroundColor))), "reopened background is occluded");
}

export function validateBackgroundHandoffReport(build, report, { notBefore = 0 } = {}) {
  validateBuildBoundReport(build, report, { label: "background handoff", notBefore });
  assert.equal(report.action, "background-handoff");
  assert.equal(report.explicitApply, true);
  assert.equal(report.realClientChanges, true);
  assert.equal(report.clientRestarted, false);
  assert.equal(report.mocksUsed, false);
  assert.equal(report.bypassInjectorUsed, false);
  assert.ok(["handoff", "already-running"].includes(report.handoffAction));
  assert.equal(report.ackVerified, true);
  assert.equal(report.controllerCurrentPayload, true);
  assert.equal(report.currentAppIdentity, true);
  assert.equal(report.stateUnchanged, true);
  assert.equal(report.handoffResult?.action, report.handoffAction);
  assert.equal(report.handoffResult?.mode, "active");
  assert.equal(report.handoffResult?.persistenceEnabled,
    report.handoffAction === "handoff" ? true : null);
  assert.match(report.themeId ?? "", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.match(report.sourceImageSha256 ?? "", SHA256);
  assert.ok(Number.isSafeInteger(report.process?.pid) && report.process.pid > 0);
  assert.ok(Number.isFinite(Date.parse(report.process?.startedAt)));
  assert.equal(report.session?.mode, "active");
  assert.equal(report.session?.activeThemeId, report.themeId);
  assert.equal(report.session?.process?.pid, report.process.pid);
  assert.equal(report.session?.process?.startedAt, report.process.startedAt);
  assert.ok(Number.isSafeInteger(report.backgroundProcess?.pid) && report.backgroundProcess.pid > 0);
  assert.equal(win32.normalize(report.backgroundProcess?.executablePath ?? ""),
    win32.join(report.payloadRoot, "runtime", "node.exe"));
  assert.equal(win32.normalize(report.backgroundProcess?.cliPath ?? ""),
    win32.join(report.payloadRoot, "src", "cli.mjs"));
  return Date.parse(report.checkedAt);
}

export function validateLiveCommunityReport(build, report, { notBefore = 0 } = {}) {
  validateBuildBoundReport(build, report, { label: "live community", notBefore });
  assert.equal(report.action, "community-preview-and-isolated-install");
  assert.equal(report.origin, build.communityOrigin);
  assert.equal(win32.normalize(report.runtime ?? ""), win32.join(report.payloadRoot, "runtime", "node.exe"));
  assert.equal(report.productionFactory, true);
  assert.equal(report.injectedDependencies, false);
  assert.equal(report.realClientChanges, false);
  assert.equal(report.applied, false);
  assert.equal(report.cssExecuted, false);
  assert.equal(report.separateProductLibraries, true);
  assert.equal(typeof report.writesConfinedTo, "string");
  assert.equal(win32.isAbsolute(report.writesConfinedTo), true);
  assert.deepEqual(report.products?.map(({ product }) => product), ["codex", "workbuddy"]);
  for (const product of report.products) {
    assert.equal(product.bundledThemes, 13);
    assert.equal(product.installedThemesAfter, 14);
    for (const field of ["previewOnlyBeforeInstall", "noThemePublishedByPreview", "installedAttributionMatchesAuthenticatedPackage",
      "exactOriginalBytes", "noStateOrSessionWritten"]) assert.equal(product[field], true, `${product.product} community evidence lacks ${field}`);
    assert.equal(typeof product.stateRoot, "string");
    assert.equal(win32.isAbsolute(product.stateRoot), true);
    const relative = win32.relative(report.writesConfinedTo, product.stateRoot);
    assert.ok(relative && !relative.startsWith("..") && !win32.isAbsolute(relative), "community writes escaped the isolated run directory");
    assert.ok(product.directoryTotal > 0);
    assert.match(product.sourcePackageId, /^ver_[a-z0-9]{8,64}$/);
    assert.match(product.sourceSha256, SHA256);
    assert.match(product.imageSha256, SHA256);
    assert.ok(["image/png", "image/jpeg"].includes(product.previewMime));
    for (const field of ["imageBytes", "previewBytes", "previewWidth", "previewHeight"]) assert.ok(Number.isSafeInteger(product[field]) && product[field] > 0);
  }
  assert.notEqual(win32.normalize(report.products[0].stateRoot), win32.normalize(report.products[1].stateRoot));
}

export function validateLiveWorkBuddyReport(build, report, { notBefore = 0 } = {}) {
  validateBuildBoundReport(build, report, { label: "live WorkBuddy skin apply", notBefore });
  assert.equal(report.action, "workbuddy-all-themes-live-apply");
  assert.equal(report.productionPayload, true);
  assert.equal(report.productionModules, true);
  assert.equal(report.mocksUsed, false);
  assert.equal(report.realClientChanges, true);
  assert.equal(report.bypassInjectorUsed, false);
  assert.equal(report.experimentalStyleRemoved, true);
  assert.equal(report.app?.productName, "WorkBuddy");
  assert.equal(report.app?.signatureStatus, "Valid");
  assert.match(report.app?.signerSubject ?? "", /(?:^|,\s*)CN=Tencent Technology \(Shenzhen\) Company Limited(?:,|$)/);
  assert.match(report.app?.fileVersion ?? "", /^\d+\.\d+\.\d+(?:\.\d+)?$/);
  assert.match(report.workbuddyVersion ?? "", /^\d+\.\d+\.\d+$/);
  assert.ok(Number.isSafeInteger(report.mainProcessId) && report.mainProcessId > 0);
  assert.ok(Number.isFinite(Date.parse(report.processStartedAt)));
  assert.match(report.rendererUrl ?? "", /^file:\/\/\/.+\/renderer\/index\.html(?:[?#].*)?$/i);
  assert.match(report.rendererTargetId ?? "", /^[A-Za-z0-9_-]{1,256}$/);
  assert.equal(report.processIdentityStable, true);
  assert.equal(report.rendererTargetCount, 1);
  assert(Array.isArray(report.themes));
  assert.equal(report.bundledThemeCount, 13);
  assert.equal(report.customThemeCount, 1);
  assert.equal(report.customThemeVerified, true);
  assert.match(report.customThemeId ?? "", /^custom-skin-[a-z0-9]+$/);
  assert.equal(report.themes.length, 14);
  assert.equal(new Set(report.themes.map(({ themeId }) => themeId)).size, report.themes.length);
  assert.equal(report.themes.filter(({ origin }) => origin === "bundled").length, 13);
  assert.equal(report.themes.filter(({ origin }) => origin === "user").length, 1);
  assert(report.themes.some(({ themeId, origin }) => themeId === report.customThemeId && origin === "user"));
  assert.match(report.finalThemeId ?? "", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  for (const result of report.themes) {
    assert.match(result.themeId, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.match(result.sourceImageSha256, SHA256);
    assert.equal(result.applied, 1);
    assert.deepEqual(result.failedTargets, []);
    assert.equal(result.status?.installed, true, `${result.themeId} did not install the skin`);
    assert.equal(result.status?.menu, true, `${result.themeId} did not install the theme menu`);
    assert.equal(result.status?.mode, "active", `${result.themeId} is not the active theme`);
    assert.equal(result.status?.themeId, result.themeId, `${result.themeId} renderer theme changed`);
    assert.equal(result.status?.rendered, true, `${result.themeId} background was not rendered`);
    assert.equal(result.status?.renderError, null, `${result.themeId} render health failed`);
    assert.equal(result.renderer?.backgroundHost, "body", `${result.themeId} used the wrong background host`);
    assert.equal(result.renderer?.backgroundHasDataImage, true);
    assert.equal(result.renderer?.image?.sha256, result.sourceImageSha256, `${result.themeId} painted different image bytes`);
    assert.ok(Number.isSafeInteger(result.renderer?.image?.width) && result.renderer.image.width > 0);
    assert.ok(Number.isSafeInteger(result.renderer?.image?.height) && result.renderer.image.height > 0);
    assert.equal(result.renderer?.rootHasVeils, true);
    assert.equal(result.renderer?.shellTheme?.ok, true, `${result.themeId} shell chrome was not fully themed`);
    assert.ok(["light", "dark"].includes(result.renderer?.shellTheme?.appearance));
    assert.deepEqual(result.renderer?.shellTheme?.issues, []);
    assert.match(result.renderer?.shellTheme?.tokens?.accent ?? "", /^#[0-9a-f]{6}$/i);
    assert.match(result.renderer?.shellTheme?.tokens?.secondary ?? "", /^#[0-9a-f]{6}$/i);
    assert.match(result.renderer?.shellTheme?.tokens?.surface ?? "", /^#[0-9a-f]{6}$/i);
    assert.match(result.renderer?.shellTheme?.tokens?.text ?? "", /^#[0-9a-f]{6}$/i);
    assert.ok(Number.isSafeInteger(result.renderer?.occlusion?.scrollContentCount)
      && result.renderer.occlusion.scrollContentCount >= 1);
    assert.equal(result.renderer?.occlusion?.opaqueShellSurfaceCount, 0, `${result.themeId} has an opaque shell surface over the image`);
    assert.equal(result.renderer?.occlusion?.scrollContentTransparent, true, `${result.themeId} scroll content occludes the image`);
  }
  assert(report.themes.some(({ themeId }) => themeId === report.finalThemeId));
  assert.equal(typeof report.screenshot, "string");
  assert.equal(win32.isAbsolute(report.screenshot), true);
  assert.match(report.screenshotSha256 ?? "", SHA256);
  assert.equal(report.visualEvidence?.capturedAfterFinalTheme, true);
  assert.equal(report.visualEvidence?.backgroundVisible, true);
  return Date.parse(report.checkedAt);
}

export async function recordWindowsExeVerification({ root = resolve(dirname(fileURLToPath(import.meta.url)), "..") } = {}) {
const readJson = async (relative) => JSON.parse(await readFile(join(root, relative), "utf8"));
const build = await readJson("output/WINDOWS-EXE-BUILD.json");
const self = await readJson(".inspection/xiaox-exe-self-test.json");
const ui = await readJson(".inspection/xiaox-exe-ui-test.json");
const production = await readJson(".inspection/xiaox-production-bridge.json");
const community = await readJson(".inspection/xiaox-community-factory-live-embedded.json");
const codexRuntime = await readJson(".inspection/codex-runtime-final-exe.json");
const live = await readJson(".inspection/xiaox-live-background-final-exe.json");
const workbuddyLive = await readJson(".inspection/xiaox-workbuddy-live-final-exe.json");
const backgroundHandoff = await readJson(".inspection/xiaox-background-handoff-046.json");
assert.equal(build.product, "Xiaox Codex Skin Studio");
assert.equal(build.exe, `Xiaox-Codex-Skin-Studio-${build.version}-win-x64.exe`);
const binary = join(root, "output", build.exe);
const hash = createHash("sha256");
for await (const chunk of createReadStream(binary)) hash.update(chunk);
assert.equal(hash.digest("hex"), build.sha256);
assert.equal((await stat(binary)).size, build.size);
const selfCheckedAt = validateBuildBoundReport(build, self, { label: "EXE self-test", mode: "self-test" });
const uiCheckedAt = validateBuildBoundReport(build, ui, { label: "EXE UI smoke", mode: "smoke-ui" });
validateLiveSkinApplyReport(build, live, { notBefore: Math.max(selfCheckedAt, uiCheckedAt) });
assert.equal(live.payloadRoot, self.payloadRoot);
validateBackgroundHandoffReport(build, backgroundHandoff, { notBefore: Date.parse(live.checkedAt) });
assert.equal(backgroundHandoff.payloadRoot, self.payloadRoot);
assert.equal(backgroundHandoff.themeId, live.themeId);
assert.equal(backgroundHandoff.process.pid, live.mainProcessId);
assert.equal(backgroundHandoff.session.process.startedAt, live.session.process.startedAt);
for (const report of [self, ui, production]) {
  assert.equal(report.ok, true);
  assert.equal(report.product, build.product);
  assert.equal(report.payloadRoot, self.payloadRoot);
  assert.equal(report.realClientChanges, false);
}
assert.equal(self.version, build.version);
assert.equal(ui.version, build.version);
assert.equal(self.filesVerified, build.files);
assert.equal(self.studio.themeCount, 13);
assert.equal(self.studio.pngPreviewCount, 13);
assert.equal(self.studio.independentProductLibraries, true);
assert.equal(self.studio.webpDecoderVerified, true);
assert.deepEqual(Object.keys(self.studio.products).sort(), ["codex", "workbuddy"]);
assert.equal(ui.defaultPage, "studio");
assert.equal(ui.themeCount, 13);
assert.ok(ui.decodedPreviewCount > 0 && ui.decodedPreviewCount <= ui.themeCount, "the studio must lazily decode only the visible preview set");
assert.equal(ui.defaultProduct, "codex");
assert.deepEqual(ui.verifiedProducts, ["codex", "workbuddy"]);
assert.equal(ui.libraryItems, 3);
assert.equal(ui.libraryDecodedPreviews, 1);
assert.equal(ui.libraryFixturesOffline, true);
assert.equal(ui.uiApplyBridge, "in-memory-fixture");
assert.equal(ui.liveSkinApplyTested, false);
assert.deepEqual(ui.uiApplyProtocolVerifiedProducts, ["codex", "workbuddy"]);
assert.equal(production.defaultProductionServices, true);
assert.equal(production.mocksUsed, false);
assert.equal(production.networkChecksRequested, false);
assert.deepEqual(production.actions, ["skin-list", "skin-status", "skin-list", "skin-status", "update-status", "manager-close"]);
assert.equal(production.library.themeCount, 13);
assert.equal(production.library.pngPreviewCount, 13);
assert.equal(production.workbuddyLibrary.themeCount, 13);
assert.equal(production.workbuddyLibrary.pngPreviewCount, 13);
assert.equal(production.independentProductLibraries, true);
assert.equal(production.updates.targetCount, 3);
assert.equal(production.updates.policyPaused, true);
assert.equal(production.close.drainedAcceptedRequests, true);
assert.equal(production.process.exitCode, 0);
assert.equal(production.stderr, "");
assert.equal(codexRuntime.ok, true);
assert.equal(codexRuntime.payloadRoot, self.payloadRoot);
assert.equal(codexRuntime.readOnly, true);
assert.equal(codexRuntime.realClientChanges, false);
assert.equal(codexRuntime.immutableIdentityMatched, true);
assert.ok(codexRuntime.boundProcessCount > 0);
assert.ok(Number.isSafeInteger(codexRuntime.mainProcessId) && codexRuntime.mainProcessId > 0);
validateLiveCommunityReport(build, community, { notBefore: Math.max(selfCheckedAt, uiCheckedAt) });
assert.equal(community.payloadRoot, self.payloadRoot);
validateLiveWorkBuddyReport(build, workbuddyLive, { notBefore: Math.max(selfCheckedAt, uiCheckedAt) });
assert.equal(workbuddyLive.payloadRoot, self.payloadRoot);
const log = await readFile(join(root, ".inspection", "xiaox-fork-tests-noskip.log"), "utf8");
const total = Number(/(?:ℹ|#) tests (\d+)/.exec(log)?.[1]);
const passed = Number(/(?:ℹ|#) pass (\d+)/.exec(log)?.[1]);
const failed = Number(/(?:ℹ|#) fail (\d+)/.exec(log)?.[1]);
const skipped = Number(/(?:ℹ|#) skipped (\d+)/.exec(log)?.[1]);
assert.ok(total >= 391);
assert.equal(passed, total);
assert.equal(failed, 0);
assert.equal(skipped, 0);
const screenshots = {};
for (const [page, path] of Object.entries({ studio: ui.screenshot, library: ui.libraryScreenshot,
  workbuddy: ui.workbuddyScreenshot, "workbuddy-library": ui.workbuddyLibraryScreenshot,
  updates: ui.updatesScreenshot, about: ui.aboutScreenshot, "live-codex": live.screenshot,
  "live-workbuddy": workbuddyLive.screenshot })) {
  const destination = `XIAOX-STUDIO-${page.toUpperCase()}${extname(path).toLowerCase()}`;
  await copyFile(path, join(root, "output", destination));
  screenshots[page] = destination;
}
const result = {
  schemaVersion: 1,
  checkedAt: new Date().toISOString(),
  ok: true,
  acceptanceStatus: "ready-with-deferred-real-reopen",
  product: build.product,
  version: build.version,
  exe: build.exe,
  size: build.size,
  sha256: build.sha256,
  payloadSha256: build.payloadSha256,
  iconSha256: build.iconSha256,
  nodeVersion: build.nodeVersion,
  filesVerified: self.filesVerified,
  defaultPage: ui.defaultPage,
  actualBundledThemes: ui.themeCount,
  decodedPngPreviews: ui.decodedPreviewCount,
  skinProducts: ui.verifiedProducts,
  independentProductLibraries: true,
  webpDecoder: { version: build.webpDecoderVersion, sha256: build.webpDecoderSha256, outputLongestSide: 960, originalArtworkPreserved: true },
  uiLibraryFixturesOffline: true,
  uiApplyBridge: "in-memory-fixture",
  uiApplyProtocolVerifiedProducts: ui.uiApplyProtocolVerifiedProducts,
  screenshots,
  regression: { total, passed, failed, skipped, actualWindowsAclTestEnabled: true },
  productionBridge: { defaultServices: true, mocksUsed: false, actions: production.actions, products: production.updates.targetCount, closeDrained: true, exitCode: 0 },
  codexRuntime: { readOnly: true, immutableIdentityMatched: true, internalTaskBackendExcluded: true,
    packageFullName: codexRuntime.app.packageFullName, desktopProcessCount: codexRuntime.boundProcessCount,
    mainProcessId: codexRuntime.mainProcessId, listenerCount: codexRuntime.listenerCount },
  liveCommunity: { origin: community.origin, checkedAt: community.checkedAt,
    version: community.version, executableSha256: community.executableSha256, payloadSha256: community.payloadSha256,
    usedEmbeddedRuntimeAndServices: true, injectedDependencies: false, cssExecuted: false,
    products: community.products.map(({ product, directoryTotal, sourcePackageId, sourceSha256, localThemeId, name, author, license, exactOriginalBytes,
      previewOnlyBeforeInstall, noThemePublishedByPreview, installedAttributionMatchesAuthenticatedPackage, previewAuthor, previewLicense, installedThemesAfter, noStateOrSessionWritten }) => ({
      product, directoryTotal, sourcePackageId, sourceSha256, localThemeId, name, author, license, exactOriginalBytes,
      previewOnlyBeforeInstall, noThemePublishedByPreview, installedAttributionMatchesAuthenticatedPackage, previewAuthor, previewLicense, installedThemesAfter, noStateOrSessionWritten,
    })), applied: false, writesConfinedToIsolatedDirectories: true },
  authenticodeSigned: build.authenticodeSigned,
  realClientChanges: true,
  liveSkinApplyTested: true,
  actualExitReopenTested: false,
  codexAutomaticRestore: {
    themeId: backgroundHandoff.themeId,
    processId: backgroundHandoff.process.pid,
    processStartedAt: backgroundHandoff.process.startedAt,
    backgroundHandoffAckVerified: true,
    controllerCurrentPayload: true,
    stateUnchanged: true,
    clientRestarted: false,
    actualExitReopenVerified: false,
    sourceImageSha256: backgroundHandoff.sourceImageSha256,
    rendered: true,
    limitation: "The user explicitly prohibited closing or restarting the running Codex. The 0.4.8 payload was handed to the current background controller without changing the Codex process; a real exit/reopen remains deferred.",
  },
  liveAppliedProducts: ["codex", "workbuddy"],
  workbuddyLiveThemeApplied: true,
  workbuddyLiveRender: {
    themeCount: workbuddyLive.themes.length,
    bundledThemeCount: workbuddyLive.bundledThemeCount,
    customThemeCount: workbuddyLive.customThemeCount,
    customThemeId: workbuddyLive.customThemeId,
    customLargeBackgroundVerified: workbuddyLive.customThemeVerified,
    checkedAt: workbuddyLive.checkedAt,
    processId: workbuddyLive.mainProcessId,
    processStartedAt: workbuddyLive.processStartedAt,
    appVersion: workbuddyLive.app.fileVersion,
    rendererTargetId: workbuddyLive.rendererTargetId,
    finalThemeId: workbuddyLive.finalThemeId,
    sourceImageSha256: workbuddyLive.themes.find(({ themeId }) => themeId === workbuddyLive.finalThemeId).sourceImageSha256,
    allThemesRendered: true,
    allShellSurfacesTransparent: true,
    screenshot: screenshots["live-workbuddy"],
  },
  codexLiveRender: { themeId: live.themeId, processId: live.mainProcessId, clientRestarted: live.clientRestarted,
    rendered: true, imageSha256: live.sourceImageSha256, durableSessionVerified: true, nonIdempotentApply: true },
  liveProtectionOrUacTested: false,
  liveVersionInstallOrDowngradeTested: false,
  deferredChecks: [
    {
      id: "actual-exit-reopen",
      reason: "The user explicitly prohibited closing or restarting the running Codex during this acceptance run.",
    },
    {
      id: "live-update-protection-or-uac",
      reason: "The package exercises the update-policy UI and production bridge, but this acceptance did not change the host's update protection or trigger UAC.",
    },
    {
      id: "live-version-install-or-downgrade",
      reason: "No host product version was installed or downgraded during this acceptance run.",
    },
  ],
};
await writeFile(join(root, "output", "WINDOWS-EXE-VERIFICATION.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await recordWindowsExeVerification();
}
