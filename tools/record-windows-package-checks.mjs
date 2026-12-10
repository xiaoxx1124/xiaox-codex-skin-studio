// Record package evidence and any verified current-build live Apply separately.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { validateBuildBoundReport, validateLiveSkinApplyReport } from "./record-windows-exe-verification.mjs";

const SHA256 = /^[a-f0-9]{64}$/;

export function isStaleOptionalBuildReport(build, report) {
  return ["executableSha256", "payloadSha256"].some(field =>
    typeof report?.[field] === "string" && SHA256.test(report[field]) && report[field] !== build[field === "executableSha256" ? "sha256" : "payloadSha256"]);
}

export async function readOptionalBuildBoundReport(root, build, path, label, { requiredWhenCurrent = false } = {}) {
  let value;
  try { value = JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    validateBuildBoundReport(build, value, { label });
    return value;
  } catch (error) {
    const bothHashesKnown = ["executableSha256", "payloadSha256"].every(field => typeof value?.[field] === "string" && SHA256.test(value[field]));
    const currentIdentity = value?.executableSha256 === build.sha256 || value?.payloadSha256 === build.payloadSha256;
    if (bothHashesKnown && !currentIdentity && isExplicitlyStaleOptionalReport(build, value)) {
      if (requiredWhenCurrent) throw new Error(`required report ${label} belongs to an older executable or payload`, { cause: error });
      return null;
    }
    throw error;
  }
}

export function isExplicitlyStaleOptionalReport(build, report) {
  return isStaleOptionalBuildReport(build, report) === true;
}

export function validateOriginalThemeRestoreReport(build, baseline, restore, liveApply, { notBefore = 0 } = {}) {
  validateBuildBoundReport(build, baseline, { label: "original theme baseline", notBefore });
  validateBuildBoundReport(build, restore, { label: "original theme restore", notBefore });
  validateLiveSkinApplyReport(build, liveApply, { notBefore });
  assert.ok(Date.parse(baseline.checkedAt) >= notBefore, "original theme baseline is missing a fresh verification timestamp");
  assert.ok(Date.parse(restore.checkedAt) >= notBefore, "original theme restore is missing a fresh verification timestamp");
  assert.equal(baseline.payloadRoot, restore.payloadRoot, "original theme restore used a different payload cache");
  assert.equal(baseline.payloadRoot, liveApply.payloadRoot, "original theme baseline used a different payload cache");
  assert.match(baseline.originalThemeId ?? "", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.notEqual(baseline.originalThemeId, liveApply.themeId, "baseline must capture the theme before the different live Apply");
  assert.equal(liveApply.initialRenderer?.themeId, baseline.originalThemeId, "live Apply did not start from the recorded original theme");
  assert.equal(restore.originalThemeId, baseline.originalThemeId, "restored theme differs from the original theme baseline");
  assert.equal(restore.originalPersistence, baseline.originalPersistence, "restored persistence differs from the original theme baseline");
  assert.deepEqual(restore.originalProcess, baseline.originalProcess, "restore baseline process identity changed");
  assert.equal(restore.originalProcess?.pid, liveApply.mainProcessId, "restore observed a different Codex process");
  assert.equal(restore.originalProcess?.startedAt, liveApply.session?.process?.startedAt, "restore observed a restarted Codex process");
  assert.ok(Date.parse(restore.checkedAt) >= Date.parse(liveApply.checkedAt), "original theme restore predates the live Apply");
  assert.ok(Date.parse(restore.checkedAt) >= Date.parse(baseline.checkedAt), "original theme restore predates its baseline");
  assert.equal(restore.originalThemeRestored, true);
  assert.equal(restore.liveApplyPassed, true);
  assert.equal(restore.clientRestarted, false);
  assert.equal(restore.processIdentityUnchanged, true);
  assert.equal(restore.renderer?.themeId, baseline.originalThemeId);
  assert.deepEqual(restore.renderer?.health, { renderVersion: 1, rendered: true, renderError: null });
  return Date.parse(restore.checkedAt);
}

export function parseRegressionLog(log) {
  const number = (label) => Number(new RegExp(`(?:ℹ|#) ${label} (\\d+)`).exec(log)?.[1]);
  const result = { total: number("tests"), passed: number("pass"), failed: number("fail"), skipped: number("skipped") };
  for (const [field, value] of Object.entries(result)) assert.ok(Number.isSafeInteger(value) && value >= 0, `regression log is missing ${field}`);
  const marker = /HEIGE_RUN_UPDATE_PROTECTION_FS_TEST=(1|0)(?=\s|$)/.exec(log)?.[1];
  return { ...result, actualWindowsAclTestEnabled: marker === "1", environmentMarker: marker ?? null };
}

export function validateRegressionEvidence(build, evidence, { notBefore = 0 } = {}) {
  validateBuildBoundReport(build, evidence, { label: "regression evidence", notBefore });
  assert.equal(evidence.actualWindowsAclTestEnabled, evidence.environment?.HEIGE_RUN_UPDATE_PROTECTION_FS_TEST === "1",
    "regression ACL status differs from the recorded environment");
  const result = { total: evidence.total, passed: evidence.passed, failed: evidence.failed, skipped: evidence.skipped,
    actualWindowsAclTestEnabled: evidence.actualWindowsAclTestEnabled,
    environment: evidence.environment, checkedAt: evidence.checkedAt };
  for (const field of ["total", "passed", "failed", "skipped"]) {
    assert.ok(Number.isSafeInteger(result[field]) && result[field] >= 0, `regression evidence has an invalid ${field}`);
  }
  assert.ok(result.total >= 444, "regression evidence does not include the complete fork test count");
  assert.equal(result.passed, result.total, "regression evidence has failing or unexecuted tests");
  assert.equal(result.failed, 0);
  assert.equal(result.skipped, 0);
  assert.equal(typeof result.actualWindowsAclTestEnabled, "boolean");
  assert.match(evidence.testLogSha256, SHA256, "regression evidence does not identify its test log");
  return result;
}

export async function validateUiScreenshots(ui, { checkedAt }) {
  const screenshots = {};
  for (const field of ["screenshot", "libraryScreenshot", "workbuddyScreenshot", "workbuddyLibraryScreenshot", "updatesScreenshot", "aboutScreenshot"]) {
    const path = ui[field];
    assert.equal(typeof path, "string", `UI report is missing ${field}`);
    const info = await stat(path);
    assert.ok(info.isFile() && info.size > 0, `UI screenshot ${field} is missing or empty`);
    assert.ok(Math.abs(info.mtimeMs - checkedAt) <= 5 * 60 * 1000, `UI screenshot ${field} is stale relative to the UI report`);
    screenshots[field] = { path, sha256: createHash("sha256").update(await readFile(path)).digest("hex"),
      size: info.size, modifiedAt: info.mtime.toISOString() };
  }
  return screenshots;
}

export async function recordWindowsPackageChecks({ root = resolve(dirname(fileURLToPath(import.meta.url)), "..") } = {}) {
  const readJson = async (path) => JSON.parse(await readFile(join(root, path), "utf8"));
  const build = await readJson("output/WINDOWS-EXE-BUILD.json");
  const self = await readJson(".inspection/xiaox-exe-self-test.json");
  const ui = await readJson(".inspection/xiaox-exe-ui-test.json");
  const diagnosis = await readJson(".inspection/xiaox-apply-readiness.json");
  const launcherSetup = await readOptionalBuildBoundReport(root, build,
    join(root, ".inspection/xiaox-reopen-launcher-setup.json"), "installed startup shortcuts");
  const controllerMigration = await readOptionalBuildBoundReport(root, build,
    join(root, ".inspection/xiaox-controller-action-migration.json"), "controller action migration");
  const liveApply = await readOptionalBuildBoundReport(root, build,
    join(root, ".inspection/xiaox-live-background-final-exe.json"), "live Codex Apply",
    { requiredWhenCurrent: true });
  if (liveApply !== null) validateLiveSkinApplyReport(build, liveApply);
  let originalThemeRestore = null;
  if (liveApply !== null) {
    const baselinePath = `.inspection/user-theme-baseline-${build.version}.json`;
    const restorePath = `.inspection/xiaox-original-theme-restored-${build.version}.json`;
    const baseline = await readJson(baselinePath);
    const restore = await readJson(restorePath);
    validateOriginalThemeRestoreReport(build, baseline, restore, liveApply);
    originalThemeRestore = { report: restorePath, themeId: restore.originalThemeId,
      checkedAt: restore.checkedAt, clientRestarted: restore.clientRestarted,
      processIdentityUnchanged: restore.processIdentityUnchanged, rendered: restore.renderer.health.rendered };
  }
  validateBuildBoundReport(build, self, { label: "package self-test", mode: "self-test" });
  const uiCheckedAt = validateBuildBoundReport(build, ui, { label: "package UI smoke", mode: "smoke-ui" });
  validateBuildBoundReport(build, diagnosis, { label: "read-only diagnosis" });
  const screenshots = await validateUiScreenshots(ui, { checkedAt: uiCheckedAt });
  if (launcherSetup !== null) {
    assert.equal(launcherSetup.shortcutsVerified, 2);
    assert.equal(launcherSetup.clientRestarted, false);
    assert.equal(launcherSetup.themePreferenceUnchanged, true);
    assert.equal(launcherSetup.themeReapplied, false);
    assert.equal(launcherSetup.actualExitReopenTested, false);
    assert.equal(launcherSetup.crossProcessReadBackVerified, true);
    assert.equal(launcherSetup.receiptSchemaVersion, 2);
    assert.ok(launcherSetup.delayedVerificationSeconds >= 5);
    assert.equal(launcherSetup.targetPath, join(launcherSetup.payloadRoot, "runtime", "XiaoxCodexLauncher.exe"));
    assert.equal(launcherSetup.entries?.length, 2);
    assert.deepEqual(launcherSetup.entries.map((entry) => entry.path), [launcherSetup.desktopShortcut, launcherSetup.startMenuShortcut]);
    for (const entry of launcherSetup.entries) {
      const info = await lstat(entry.path);
      assert.ok(info.isFile() && !info.isSymbolicLink(), "installed startup shortcut is missing or no longer a regular file");
      assert.match(entry.sha256, /^[a-f0-9]{64}$/);
      assert.equal(createHash("sha256").update(await readFile(entry.path)).digest("hex"), entry.sha256,
        "installed startup shortcut changed after delayed verification");
    }
  }
  if (controllerMigration !== null) {
    assert.equal(controllerMigration.ok, true, "the existing controller task migration has not passed");
    assert.equal(controllerMigration.executableSha256, build.sha256);
    assert.equal(controllerMigration.payloadSha256, build.payloadSha256);
    assert.equal(controllerMigration.actionOnly, true);
    assert.equal(controllerMigration.taskStarted, false);
    assert.equal(controllerMigration.stateChanged, false);
    assert.equal(controllerMigration.realClientChanges, false);
    assert.equal(controllerMigration.lastRunTimeUnchanged, true);
  }
  assert.equal(self.realClientChanges, false);
  assert.equal(ui.realClientChanges, false);
  assert.equal(ui.liveSkinApplyTested, false);
  assert.equal(ui.uiApplyBridge, "in-memory-fixture");
  assert.deepEqual(ui.uiApplyProtocolVerifiedProducts, ["codex", "workbuddy"]);
  assert.equal(diagnosis.realClientChanges, false);
  assert.equal(diagnosis.readOnly, true);
  assert.equal(self.filesVerified, build.files);
  assert.equal(self.studio.themeCount, 13);
  assert.equal(self.studio.pngPreviewCount, 13);
  assert.equal(self.studio.independentProductLibraries, true);
  assert.equal(self.studio.webpDecoderVerified, true);
  assert.ok(ui.decodedPreviewCount > 0 && ui.decodedPreviewCount <= ui.themeCount, "the studio must lazily decode only the visible preview set");
  const binary = join(root, "output", build.exe);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(binary)) hash.update(chunk);
  assert.equal(hash.digest("hex"), build.sha256);
  assert.equal((await stat(binary)).size, build.size);
  const logPath = join(root, ".inspection/xiaox-fork-tests.log");
  const log = await readFile(logPath, "utf8");
  let regression = parseRegressionLog(log);
  const regressionPath = join(root, `.inspection/xiaox-regression-${build.version}.json`);
  let regressionEvidence = null;
  try { regressionEvidence = JSON.parse(await readFile(regressionPath, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (regressionEvidence !== null) {
    const checkedRegression = validateRegressionEvidence(build, regressionEvidence, { notBefore: uiCheckedAt });
    assert.equal(createHash("sha256").update(log).digest("hex"), regressionEvidence.testLogSha256,
      "regression evidence belongs to a different test log");
    assert.deepEqual(regression, { total: checkedRegression.total, passed: checkedRegression.passed,
      failed: checkedRegression.failed, skipped: checkedRegression.skipped,
      actualWindowsAclTestEnabled: checkedRegression.actualWindowsAclTestEnabled,
      environmentMarker: regression.environmentMarker }, "regression evidence disagrees with the test log");
    regression = { ...checkedRegression, testLogSha256: regressionEvidence.testLogSha256,
      environmentMarker: regression.environmentMarker };
  } else {
    assert.ok(regression.total >= 444);
    assert.equal(regression.passed, regression.total);
    assert.equal(regression.failed, 0);
    assert.equal(regression.skipped, 0);
  }
  const result = { schemaVersion: 2, checkedAt: new Date().toISOString(),
    ok: false, packageChecksPassed: true, releaseAccepted: false,
    product: build.product, version: build.version, exe: build.exe,
    sha256: build.sha256, payloadSha256: build.payloadSha256, size: build.size,
    reason: liveApply !== null
      ? "Package/UI checks, actual Codex Apply and original-theme restoration passed for this executable. Actual exit/reopen restoration, WorkBuddy live checks and version-management acceptance remain unverified for this build."
      : launcherSetup !== null
      ? "Package/UI checks and the two installed startup shortcuts passed. Actual Codex exit/reopen restoration has not been tested; the running client was not restarted."
      : diagnosis.applyReady
      ? "Package and isolated UI checks passed. Actual client Apply has not been tested for this build."
      : "Package and isolated UI checks passed. The current Codex has no usable theme connection; real Apply is unverified. The running client was not restarted.",
    regression,
    selfTest: { filesVerified: self.filesVerified, products: self.studio.products },
    uiTest: { fixture: ui.uiApplyBridge, products: ui.uiApplyProtocolVerifiedProducts, screenshots },
    codexReadiness: { status: diagnosis.status, applyReady: diagnosis.applyReady,
      processId: diagnosis.process?.pid ?? null, listenerCount: diagnosis.listenerCount,
      localState: diagnosis.localState, report: ".inspection/xiaox-apply-readiness.json" },
    startupRestore: { launchEntriesInstalledAndVerified: launcherSetup !== null,
      desktopShortcut: launcherSetup?.desktopShortcut ?? null,
      startMenuShortcut: launcherSetup?.startMenuShortcut ?? null,
      originalCodexShortcutsChanged: false, clientRestarted: false,
      existingBackgroundTaskActionUpdated: controllerMigration !== null || launcherSetup?.backgroundTaskUsesCurrentPayload === true,
      durableProductionCache: launcherSetup?.durableProductionCache === true,
      actualNativeLauncherVerifiedOnRunningClient: launcherSetup?.actualNativeLauncherVerifiedOnRunningClient === true,
      controllerMigrationReport: controllerMigration === null ? null : ".inspection/xiaox-controller-action-migration.json",
      actualExitReopenTested: false,
      report: launcherSetup === null ? null : ".inspection/xiaox-reopen-launcher-setup.json" },
    codexLiveApply: liveApply === null ? null : { report: ".inspection/xiaox-live-background-final-exe.json",
      themeId: liveApply.themeId, clientRestarted: liveApply.clientRestarted,
      mainProcessId: liveApply.mainProcessId, rendered: liveApply.renderer.health.rendered },
    originalThemeRestore,
    realClientChanges: liveApply !== null, liveSkinApplyTested: liveApply !== null, workbuddyLiveThemeApplied: false,
    liveProtectionOrUacTested: false, liveVersionInstallOrDowngradeTested: false };
  await writeFile(join(root, "output/WINDOWS-EXE-VERIFICATION.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error("Package checks accept no arguments.");
  await recordWindowsPackageChecks();
}
