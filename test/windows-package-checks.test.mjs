import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";

import { isExplicitlyStaleOptionalReport, parseRegressionLog, readOptionalBuildBoundReport,
  recordWindowsPackageChecks, validateOriginalThemeRestoreReport, validateRegressionEvidence,
  validateUiScreenshots } from "../tools/record-windows-package-checks.mjs";

const build = { product: "Xiaox Codex Skin Studio", version: "0.5.3", files: 1,
  sha256: "a".repeat(64), payloadSha256: "b".repeat(64) };
const payloadRoot = "C:\\isolated-cache\\" + build.payloadSha256.slice(0, 16);
const checkedAt = "2026-12-01T10:00:00.000Z";

function boundReport(overrides = {}) {
  return { ok: true, product: build.product, version: build.version, executableSha256: build.sha256,
    payloadSha256: build.payloadSha256, payloadRoot, checkedAt, ...overrides };
}

function liveReport() {
  const themeId = "caishen-readable";
  const imageSha256 = "c".repeat(64);
  return boundReport({ action: "skin-apply", productionBridge: true, mocksUsed: false, realClientChanges: true,
    bypassInjectorUsed: false, requiresNonIdempotentApply: true, clientRestarted: false, bridgeExitCode: 0,
    themeId, initialRenderer: { themeId: "custom-skin-12345678", renderVersion: 1 },
    bridgeResult: { completion: "complete", bootstrapIdempotent: false, mode: "active", themeId },
    localState: { mode: "active", selectedThemeId: themeId, activeThemeId: themeId },
    session: { mode: "active", activeThemeId: themeId, process: { pid: 4242, startedAt: "2026-12-01T09:00:00Z" } },
    mainProcessId: 4242, sourceImageSha256: imageSha256,
    renderer: { themeId, health: { renderVersion: 1, rendered: true, renderError: null },
      image: { sha256: imageSha256, width: 1280, height: 720 }, rootHasVeils: true } });
}

function restoreReports() {
  const live = liveReport();
  const originalProcess = structuredClone(live.session.process);
  const baseline = boundReport({ originalThemeId: live.initialRenderer.themeId,
    originalPersistence: true, originalProcess });
  const restore = boundReport({ checkedAt: "2026-12-01T10:05:00.000Z",
    originalThemeId: live.initialRenderer.themeId, originalPersistence: true, originalProcess,
    originalThemeRestored: true, liveApplyPassed: true, clientRestarted: false,
    processIdentityUnchanged: true,
    renderer: { themeId: live.initialRenderer.themeId, health: { renderVersion: 1, rendered: true, renderError: null } } });
  return { live, baseline, restore };
}

async function temporaryDirectory(t, prefix) {
  const temporaryRoot = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(temporaryRoot, prefix)));
  t.after(async () => {
    assert.equal(dirname(root).toLowerCase(), temporaryRoot.toLowerCase());
    assert.match(basename(root), new RegExp(`^${prefix}`));
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("optional reports only ignore a missing file or an explicit older build hash", async t => {
  const root = await temporaryDirectory(t, "xiaox-package-optional-");
  const path = join(root, "optional.json");
  assert.equal(await readOptionalBuildBoundReport(root, build, path, "optional report"), null);
  const cases = [
    ["old executable and payload", boundReport({ executableSha256: "d".repeat(64), payloadSha256: "e".repeat(64) }), null],
    ["stale optional report with one current identity", boundReport({ payloadSha256: "e".repeat(64) }), /current payload/],
    ["failed current report", boundReport({ ok: false }), /did not pass/],
    ["missing current hash", boundReport({ executableSha256: undefined }), /current executable/],
    ["malformed current hash", boundReport({ executableSha256: "not-a-hash" }), /current executable/],
    ["wrong current payload root", boundReport({ payloadRoot: "C:\\old-cache" }), /cache is not the current payload/],
    ["missing timestamp", boundReport({ checkedAt: undefined }), /timestamp/],
  ];
  for (const [name, value, expected] of cases) {
    await t.test(name, async () => {
      await writeFile(path, JSON.stringify(value));
      if (expected === null) assert.equal(await readOptionalBuildBoundReport(root, build, path, "optional report"), null);
      else await assert.rejects(readOptionalBuildBoundReport(root, build, path, "optional report"), expected);
    });
  }
  await writeFile(path, JSON.stringify(boundReport({ executableSha256: "d".repeat(64), payloadSha256: "e".repeat(64) })));
  await assert.rejects(readOptionalBuildBoundReport(root, build, path, "live Codex Apply", { requiredWhenCurrent: true }),
    /belongs to an older executable or payload/);
  await writeFile(path, "{broken json");
  await assert.rejects(readOptionalBuildBoundReport(root, build, path, "optional report"), SyntaxError);
});

test("explicitly stale classification accepts only a different valid executable or payload hash", () => {
  assert.equal(isExplicitlyStaleOptionalReport(build, boundReport({ executableSha256: "d".repeat(64) })), true);
  assert.equal(isExplicitlyStaleOptionalReport(build, boundReport({ payloadSha256: "e".repeat(64) })), true);
  assert.equal(isExplicitlyStaleOptionalReport(build, boundReport()), false);
  assert.equal(isExplicitlyStaleOptionalReport(build, { ok: false }), false);
  assert.equal(isExplicitlyStaleOptionalReport(build, boundReport({ payloadSha256: undefined })), false);
  assert.equal(isExplicitlyStaleOptionalReport(build, boundReport({ payloadSha256: "broken" })), false);
});

test("one stale optional hash cannot hide corrupt current evidence", async t => {
  const root = await temporaryDirectory(t, "xiaox-package-mixed-");
  const path = join(root, "optional.json");
  await writeFile(path, JSON.stringify(boundReport({ payloadSha256: "e".repeat(64), ok: false })));
  await assert.rejects(readOptionalBuildBoundReport(root, build, path, "optional report"), /did not pass/);
});

test("original theme restoration must match the baseline, live Apply, process and renderer", async t => {
  const { live, baseline, restore } = restoreReports();
  assert.doesNotThrow(() => validateOriginalThemeRestoreReport(build, baseline, restore, live));
  for (const [name, mutate] of [
    ["wrong restored theme", value => { value.originalThemeId = "miku-488137"; }],
    ["restore marked failed", value => { value.originalThemeRestored = false; }],
    ["live Apply failed", value => { value.liveApplyPassed = false; }],
    ["client restarted", value => { value.clientRestarted = true; }],
    ["process identity changed", value => { value.processIdentityUnchanged = false; }],
    ["wrong renderer theme", value => { value.renderer.themeId = "miku-488137"; }],
    ["background not rendered", value => { value.renderer.health.rendered = false; }],
    ["restore before Apply", value => { value.checkedAt = "2026-12-01T09:59:59.000Z"; }],
    ["historical restore executable", value => { value.executableSha256 = "d".repeat(64); }],
    ["different restore process", value => { value.originalProcess.pid++; }],
    ["different baseline theme", value => { value.originalThemeId = "other-theme"; }],
  ]) {
    await t.test(name, () => {
      const value = structuredClone(restore); mutate(value);
      assert.throws(() => validateOriginalThemeRestoreReport(build, baseline, value, live));
    });
  }
  await t.test("historical baseline executable", () => {
    assert.throws(() => validateOriginalThemeRestoreReport(build, { ...baseline, executableSha256: "d".repeat(64) }, restore, live), /current executable/);
  });
});

test("regression evidence binds to the current build and its actual ACL environment", () => {
  const log = "HEIGE_RUN_UPDATE_PROTECTION_FS_TEST=1\nℹ tests 747\nℹ pass 747\nℹ fail 0\nℹ skipped 0\n";
  const evidence = boundReport({ total: 747, passed: 747, failed: 0, skipped: 0,
    actualWindowsAclTestEnabled: true,
    environment: { HEIGE_RUN_UPDATE_PROTECTION_FS_TEST: "1" },
    testLogSha256: createHash("sha256").update(log).digest("hex") });
  assert.doesNotThrow(() => validateRegressionEvidence(build, evidence));
  assert.deepEqual(parseRegressionLog(log), { total: 747, passed: 747, failed: 0, skipped: 0,
    actualWindowsAclTestEnabled: true, environmentMarker: "1" });
  assert.deepEqual(parseRegressionLog("ℹ tests 747\nℹ pass 747\nℹ fail 0\nℹ skipped 0"),
    { total: 747, passed: 747, failed: 0, skipped: 0, actualWindowsAclTestEnabled: false, environmentMarker: null });
  assert.throws(() => validateRegressionEvidence(build, { ...evidence, executableSha256: "d".repeat(64) }), /current executable/);
  assert.throws(() => validateRegressionEvidence(build, { ...evidence, payloadSha256: "e".repeat(64) }), /current payload/);
  assert.throws(() => validateRegressionEvidence(build, { ...evidence, total: 443, passed: 443 }), /complete fork test count/);
  assert.throws(() => validateRegressionEvidence(build, { ...evidence, failed: 1, passed: 746 }), /failing or unexecuted/);
  assert.throws(() => validateRegressionEvidence(build, { ...evidence, actualWindowsAclTestEnabled: true,
    environment: { HEIGE_RUN_UPDATE_PROTECTION_FS_TEST: "0" } }), /ACL status differs/);
  assert.throws(() => validateRegressionEvidence(build, { ...evidence, testLogSha256: undefined }), /test log/);
});

test("UI screenshots must be present, nonempty, fresh and hashed", async t => {
  const root = await temporaryDirectory(t, "xiaox-package-screenshots-");
  const screenshot = join(root, "studio.png");
  await writeFile(screenshot, Buffer.from("isolated PNG fixture"));
  await utimes(screenshot, new Date(checkedAt), new Date(checkedAt));
  const ui = Object.fromEntries(["screenshot", "libraryScreenshot", "workbuddyScreenshot",
    "workbuddyLibraryScreenshot", "updatesScreenshot", "aboutScreenshot"].map(field => [field, screenshot]));
  const result = await validateUiScreenshots(ui, { checkedAt: Date.parse(checkedAt) });
  assert.equal(result.screenshot.sha256, createHash("sha256").update("isolated PNG fixture").digest("hex"));
  assert.ok(Number.isFinite(Date.parse(result.screenshot.modifiedAt)));
  assert.ok(result.screenshot.size > 0);
  await utimes(screenshot, new Date("2026-11-23T00:00:00Z"), new Date("2026-11-23T00:00:00Z"));
  await assert.rejects(validateUiScreenshots(ui, { checkedAt: Date.parse(checkedAt) }), /stale relative/);
  await rm(screenshot);
  await assert.rejects(validateUiScreenshots(ui, { checkedAt: Date.parse(checkedAt) }), { code: "ENOENT" });
  await writeFile(screenshot, "");
  await assert.rejects(validateUiScreenshots(ui, { checkedAt: Date.parse(checkedAt) }), /missing or empty/);
});

async function packageFixture(t, { live = false } = {}) {
  const root = await temporaryDirectory(t, "xiaox-package-record-");
  await mkdir(join(root, "output"));
  await mkdir(join(root, ".inspection"));
  const binary = Buffer.from("isolated executable fixture");
  const currentBuild = { ...build, exe: `Xiaox-Codex-Skin-Studio-${build.version}-win-x64.exe`,
    sha256: createHash("sha256").update(binary).digest("hex"), size: binary.length };
  await writeFile(join(root, "output", currentBuild.exe), binary);
  await writeFile(join(root, "output", "WINDOWS-EXE-BUILD.json"), JSON.stringify(currentBuild));
  const screenshot = join(root, ".inspection", "studio.png");
  await writeFile(screenshot, Buffer.from("isolated screenshot fixture"));
  await utimes(screenshot, new Date(checkedAt), new Date(checkedAt));
  const ui = boundReport({ mode: "smoke-ui", realClientChanges: false, liveSkinApplyTested: false,
    uiApplyBridge: "in-memory-fixture", uiApplyProtocolVerifiedProducts: ["codex", "workbuddy"],
    decodedPreviewCount: 3, themeCount: 13,
    screenshot, libraryScreenshot: screenshot, workbuddyScreenshot: screenshot,
    workbuddyLibraryScreenshot: screenshot, updatesScreenshot: screenshot, aboutScreenshot: screenshot });
  ui.executableSha256 = currentBuild.sha256;
  const self = boundReport({ mode: "self-test", realClientChanges: false, filesVerified: currentBuild.files,
    studio: { themeCount: 13, pngPreviewCount: 13, independentProductLibraries: true, webpDecoderVerified: true, products: {} } });
  self.executableSha256 = currentBuild.sha256;
  const diagnosis = boundReport({ realClientChanges: false, readOnly: true, applyReady: true });
  diagnosis.executableSha256 = currentBuild.sha256;
  for (const [name, value] of Object.entries({ "xiaox-exe-self-test.json": self,
    "xiaox-exe-ui-test.json": ui, "xiaox-apply-readiness.json": diagnosis })) {
    await writeFile(join(root, ".inspection", name), JSON.stringify(value));
  }
  const log = "ℹ tests 747\nℹ pass 747\nℹ fail 0\nℹ skipped 0\n";
  await writeFile(join(root, ".inspection", "xiaox-fork-tests.log"), log);
  const verifyPath = join(root, "output", "WINDOWS-EXE-VERIFICATION.json");
  await writeFile(verifyPath, JSON.stringify({ ok: false, reason: "pending" }));
  if (live) {
    const liveValue = liveReport();
    liveValue.executableSha256 = currentBuild.sha256;
    const { baseline, restore } = restoreReports();
    for (const value of [liveValue, baseline, restore]) value.executableSha256 = currentBuild.sha256;
    await writeFile(join(root, ".inspection", "xiaox-live-background-final-exe.json"), JSON.stringify(liveValue));
    await writeFile(join(root, ".inspection", `user-theme-baseline-${build.version}.json`), JSON.stringify(baseline));
    await writeFile(join(root, ".inspection", `xiaox-original-theme-restored-${build.version}.json`), JSON.stringify(restore));
  }
  return { root, currentBuild, verifyPath };
}

test("package recorder uses log counts when optional regression evidence is absent", async t => {
  const { root } = await packageFixture(t);
  const result = await recordWindowsPackageChecks({ root });
  assert.equal(result.regression.total, 747);
  assert.equal(result.regression.actualWindowsAclTestEnabled, false);
  assert.equal(result.originalThemeRestore, null);
  assert.ok(Object.values(result.uiTest.screenshots).every(value => /^[a-f0-9]{64}$/.test(value.sha256)));
});

test("package recorder requires restoration when live Apply evidence exists", async t => {
  const { root, verifyPath } = await packageFixture(t, { live: true });
  const pending = await readFile(verifyPath, "utf8");
  await rm(join(root, ".inspection", `xiaox-original-theme-restored-${build.version}.json`));
  await assert.rejects(recordWindowsPackageChecks({ root }), { code: "ENOENT" });
  assert.equal(await readFile(verifyPath, "utf8"), pending);
});

test("package recorder rejects a corrupt current optional report without overwriting pending output", async t => {
  const { root, verifyPath } = await packageFixture(t);
  const pending = await readFile(verifyPath, "utf8");
  const currentBuild = JSON.parse(await readFile(join(root, "output", "WINDOWS-EXE-BUILD.json"), "utf8"));
  await writeFile(join(root, ".inspection", "xiaox-reopen-launcher-setup.json"), JSON.stringify(boundReport({
    executableSha256: currentBuild.sha256, ok: false,
  })));
  await assert.rejects(recordWindowsPackageChecks({ root }), /did not pass/);
  assert.equal(await readFile(verifyPath, "utf8"), pending);
});

test("package recorder rejects a mismatched regression evidence log", async t => {
  const { root, verifyPath } = await packageFixture(t);
  const pending = await readFile(verifyPath, "utf8");
  const log = await readFile(join(root, ".inspection", "xiaox-fork-tests.log"), "utf8");
  const currentBuild = JSON.parse(await readFile(join(root, "output", "WINDOWS-EXE-BUILD.json"), "utf8"));
  await writeFile(join(root, ".inspection", `xiaox-regression-${build.version}.json`), JSON.stringify(boundReport({
    executableSha256: currentBuild.sha256,
    total: 747, passed: 747, failed: 0, skipped: 0, actualWindowsAclTestEnabled: false,
    environment: { HEIGE_RUN_UPDATE_PROTECTION_FS_TEST: "0" }, testLogSha256: "d".repeat(64) })));
  await assert.rejects(recordWindowsPackageChecks({ root }), /different test log/);
  assert.notEqual("d".repeat(64), createHash("sha256").update(log).digest("hex"));
  assert.equal(await readFile(verifyPath, "utf8"), pending);
});

test("package recorder accepts current regression evidence bound to its exact log", async t => {
  const { root } = await packageFixture(t);
  const currentBuild = JSON.parse(await readFile(join(root, "output", "WINDOWS-EXE-BUILD.json"), "utf8"));
  const logPath = join(root, ".inspection", "xiaox-fork-tests.log");
  const log = await readFile(logPath, "utf8");
  await writeFile(join(root, ".inspection", `xiaox-regression-${build.version}.json`), JSON.stringify(boundReport({
    executableSha256: currentBuild.sha256, total: 747, passed: 747, failed: 0, skipped: 0,
    actualWindowsAclTestEnabled: false, environment: { HEIGE_RUN_UPDATE_PROTECTION_FS_TEST: "0" },
    testLogSha256: createHash("sha256").update(log).digest("hex") })));
  const result = await recordWindowsPackageChecks({ root });
  assert.equal(result.regression.total, 747);
  assert.equal(result.regression.actualWindowsAclTestEnabled, false);
  assert.equal(result.regression.testLogSha256, createHash("sha256").update(await readFile(logPath)).digest("hex"));
});

test("EXE build preserves the previous delivery until the replacement passes PE validation", async () => {
  const source = await readFile(new URL("../scripts/build-windows-exe.mjs", import.meta.url), "utf8");
  const validated = source.indexOf('header.toString("ascii") !== "MZ"');
  const archived = source.indexOf("for (const entry of await readdir(output");
  const published = source.indexOf("await copyFile(candidate, stagedExe");
  assert.ok(validated > 0, "PE validation must exist");
  assert.ok(archived > validated, "old artifacts must not move before validation");
  assert.ok(published > archived, "superseded artifacts must be handled before publication");
});

test("main layout gives the flexible row to workspace tabs instead of the hidden status row", async () => {
  const source = await readFile(new URL("../native/windows-manager/ManagerForm.cs", import.meta.url), "utf8");
  const rows = [...source.matchAll(/layout\.RowStyles\.Add\(new RowStyle\(SizeType\.(AutoSize|Percent|Absolute)(?:, (\d+))?\)\);/g)]
    .slice(0, 6)
    .map((match) => `${match[1]}${match[2] ? `:${match[2]}` : ""}`);
  assert.deepEqual(rows, ["AutoSize", "AutoSize", "AutoSize", "Percent:100", "AutoSize", "Absolute:64"]);
  assert.match(source, /layout\.Controls\.Add\(operationStatus, 0, 2\)/);
  assert.match(source, /layout\.Controls\.Add\(workspaceTabs, 0, 3\)/);
  assert.match(source, /layout\.Controls\.Add\(activity, 0, 5\)/);
});
