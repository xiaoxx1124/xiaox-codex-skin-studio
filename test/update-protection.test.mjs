import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { createUpdateProtection, probeWorkBuddyUpdater } from "../src/update-protection.mjs";
import { isolatedWindowsPowerShellEnvironment, trustedWindowsPowerShellPath } from "../src/windows-secure-fs.mjs";

const env = { SystemRoot: "C:\\Windows", TEMP: "C:\\Users\\Tester\\AppData\\Local\\Temp", USERPROFILE: "C:\\Users\\Tester", LOCALAPPDATA: "C:\\Users\\Tester\\AppData\\Local" };
const stateRoot = "C:\\Users\\Tester\\Studio";
const updaterFixture = {
  "main/update-service.win32.js": "workbuddy-update-${process.arch}-${name};this.cachePath=root;ensureCacheDir(){mkdirSync(existing)};createWriteStream(path);getPath(`userData`)",
  "main/update-service.js": "class UpdateService { buildUpdateFeedUrl() {} }",
  "main/workbuddy-paths2.js": "WORKBUDDY_USER_DATA_DIR || join(getWorkbuddyConfigDir(),`app`)",
};
const fixtureTrustedSources = { "5.11.3": Object.fromEntries(Object.entries(updaterFixture).map(([entry, source]) => [entry, createHash("sha256").update(source).digest("hex")])) };
const fixtureEntry = (entry) => Buffer.from(entry === "package.json" ? JSON.stringify({ name: "@genie/workbuddy-desktop", version: "5.11.3" }) : updaterFixture[entry]);
const probe = async () => ({ executablePath: "C:\\Users\\Tester\\AppData\\Local\\Programs\\WorkBuddy\\WorkBuddy.exe", version: "5.11.3", temporaryRoots: [env.TEMP] });
const result = (target, active = false, extra = {}) => ({ schemaVersion: 1, target, supported: true, active, owned: active, status: active ? "protected" : "available", reason: "verified", scope: target === "codex-desktop" ? "all-store-apps" : "workbuddy-cache", requiresElevation: target === "codex-desktop", details: "system state", ...extra });
const runner = (action) => async (file, args, options) => {
  assert.equal(file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert.deepEqual(args.slice(0, 6), [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy",
  ]);
  assert.ok(args.includes("-File"));
  assert.ok(!args.includes("-Command"));
  const get = (name) => args[args.indexOf(name) + 1];
  const payload = JSON.parse(Buffer.from(get("-PayloadBase64"), "base64").toString("utf8"));
  assert.equal(payload.stateRoot, stateRoot);
  return { stdout: JSON.stringify(await action(get("-Action"), get("-Target"), payload)) };
};

test("protection reports unsupported platforms and never invokes a system command", async () => {
  let calls = 0;
  const protection = createUpdateProtection({ stateRoot, platform: "darwin", run: async () => { calls++; } });
  assert.equal((await protection.inspect("workbuddy")).supported, false);
  await assert.rejects(protection.setEnabled("workbuddy", true), /没有可验证/);
  assert.equal(calls, 0);
});

test("Store policy requires acknowledgement of the complete machine-wide scope", async () => {
  let calls = 0;
  const protection = createUpdateProtection({ stateRoot, platform: "win32", env, run: async () => { calls++; } });
  await assert.rejects(protection.setEnabled("codex-desktop", true), /所有 Microsoft Store/);
  await assert.rejects(protection.setEnabled("codex-desktop", false, { acknowledgedScope: "codex-only" }), /所有 Microsoft Store/);
  assert.equal(calls, 0);
});

test("a successful protection command is followed by an independent state read", async () => {
  const actions = []; let active = false;
  const protection = createUpdateProtection({ stateRoot, platform: "win32", env, probeWorkBuddy: probe, run: runner((action, target) => {
    actions.push(action);
    if (action === "Enable") active = true;
    if (action === "Disable") active = false;
    return result(target, active);
  }) });
  assert.equal((await protection.setEnabled("workbuddy", true)).active, true);
  assert.deepEqual(actions, ["Inspect", "Enable", "Inspect"]);
  assert.equal((await protection.setEnabled("workbuddy", false)).active, false);
});

test("an acknowledged Store operation carries its scope as data and verifies the result", async () => {
  let active = false;
  const protection = createUpdateProtection({ stateRoot, platform: "win32", env, run: runner((action, target, payload) => {
    if (action === "Enable") { assert.equal(payload.acknowledgedScope, "all-store-apps"); active = true; }
    return result(target, active);
  }) });
  assert.equal((await protection.setEnabled("codex-desktop", true, { acknowledgedScope: "all-store-apps" })).active, true);
});

test("a no-op or deceptive write cannot paint protection as active", async () => {
  const protection = createUpdateProtection({ stateRoot, platform: "win32", env, probeWorkBuddy: probe, run: runner((_action, target) => result(target, false)) });
  await assert.rejects(protection.setEnabled("workbuddy", true), /verified/);
});

test("unknown WorkBuddy updater source is explicitly reported and does not become a supported guard", async () => {
  const protection = createUpdateProtection({ stateRoot, platform: "win32", env, probeWorkBuddy: async () => { throw new Error("unknown updater"); }, run: runner((_action, target, payload) => {
    assert.equal(payload.workBuddy, null);
    assert.equal(payload.probeError, "unknown updater");
    return result(target, false, { supported: false, status: "unsupported", reason: payload.probeError });
  }) });
  await assert.rejects(protection.setEnabled("workbuddy", true), /unknown updater/);
});

test("malformed system output is rejected before UI acknowledgement", async () => {
  const protection = createUpdateProtection({ stateRoot, platform: "win32", env, probeWorkBuddy: probe, run: runner((_action, target) => result(target, true, { supported: false })) });
  await assert.rejects(protection.inspect("workbuddy"), /无效的验证结果/);
});

test("known WorkBuddy updater inspection uses bounded archive reads without executing installed code", async () => {
  const entries = [];
  const found = await probeWorkBuddyUpdater({ env, trustedSources: fixtureTrustedSources, resolveApp: async () => ({ executablePath: "C:\\App\\WorkBuddy.exe" }), readProductConfig: async () => ({ applicationName: "WorkBuddy", dataFolderName: ".workbuddy" }), readEntry: async (archive, entry, options) => {
    entries.push({ archive, entry, options });
    return fixtureEntry(entry);
  } });
  assert.equal(found.version, "5.11.3");
  assert.ok(found.temporaryRoots.includes(env.TEMP));
  assert.equal(entries[0].archive, "C:\\App\\resources\\app.asar");
  assert.ok(entries.every((entry) => entry.options.maxEntryBytes <= 256 * 1024));
});

test("WorkBuddy cache inspection includes the configured app user-data fallback", async () => {
  const localEnv = { ...env, WORKBUDDY_CONFIG_DIR: "D:\\WorkBuddyConfig" };
  const found = await probeWorkBuddyUpdater({ env: localEnv, trustedSources: fixtureTrustedSources, resolveApp: async () => ({ executablePath: "C:\\App\\WorkBuddy.exe" }), readProductConfig: async () => ({ applicationName: "WorkBuddy", dataFolderName: ".workbuddy" }), readEntry: async (_archive, entry) => fixtureEntry(entry) });
  assert.ok(found.temporaryRoots.includes("D:\\WorkBuddyConfig\\app"));
  assert.ok(!found.temporaryRoots.includes("C:\\Users\\Tester\\.workbuddy\\app"));
});

test("changed updater sources and unknown versions fail closed even when the old recognition tokens remain", async () => {
  const options = { env, trustedSources: fixtureTrustedSources, resolveApp: async () => ({ executablePath: "C:\\App\\WorkBuddy.exe" }), readProductConfig: async () => ({ applicationName: "WorkBuddy", dataFolderName: ".workbuddy" }) };
  for (const [changedEntry, addedSource] of [
    ["main/update-service.win32.js", ";this.cachePath=anotherRoot"],
    ["main/update-service.win32.js", ";fs.rmSync(this.cachePath,{recursive:true})"],
    ["main/update-service.js", ";newUpdaterFallback()"],
    ["main/workbuddy-paths2.js", ";newUserDataRoot()"],
  ]) {
    await assert.rejects(probeWorkBuddyUpdater({ ...options, readEntry: async (_archive, entry) => entry === changedEntry ? Buffer.concat([fixtureEntry(entry), Buffer.from(addedSource)]) : fixtureEntry(entry) }), /源码已变化/);
  }
  await assert.rejects(probeWorkBuddyUpdater({ ...options, readEntry: async (_archive, entry) => entry === "package.json" ? Buffer.from(JSON.stringify({ name: "@genie/workbuddy-desktop", version: "5.11.4" })) : fixtureEntry(entry) }), /版本尚未验证/);
  // Synthetic sources are trusted only by this test's explicit fixture override.
  await assert.rejects(probeWorkBuddyUpdater({ ...options, trustedSources: undefined, readEntry: async (_archive, entry) => fixtureEntry(entry) }), /源码已变化/);
});

test("unknown protection scope is rejected even when a command reports active", async () => {
  const protection = createUpdateProtection({ stateRoot, platform: "win32", env, probeWorkBuddy: probe, run: runner((_action, target) => result(target, true, { scope: "all-store-apps" })) });
  await assert.rejects(protection.inspect("workbuddy"), /无效的验证结果/);
});

test("the protection script restores originals, refuses external edits, and avoids broad network changes", async () => {
  const source = await readFile(new URL("../scripts/windows/update-protection.ps1", import.meta.url), "utf8");
  assert.match(source, /all-store-apps/);
  assert.match(source, /AutoDownload/);
  assert.match(source, /originalSddl/);
  assert.match(source, /expectedSddl/);
  assert.match(source, /callerSid/);
  assert.match(source, /changed externally/);
  assert.match(source, /Test-PendingPackages/);
  assert.match(source, /-Verb RunAs -WindowStyle Hidden/);
  assert.doesNotMatch(source, /Stop-Service|Set-Service|New-NetFirewallRule|Set-NetFirewallProfile|\\drivers\\etc\\hosts|Stop-Process/);
  assert.doesNotMatch(source, /Remove-Item[^\r\n]*-Recurse/);
});

test("Store recovery clears a never-applied record, restores only the expected policy, and preserves external edits", { skip: process.platform !== "win32" }, async () => {
  // Parse only the pure helpers and the production Disable block. Every registry
  // and record operation is replaced before execution; no script entry point runs.
  const fixture = String.raw`& {
param([string]$SourceBase64)
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($SourceBase64)), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Protection source does not parse' }
foreach ($definition in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in @('Test-SameStorePolicy', 'Get-StoreRecoveryAction') }, $true)) { . ([scriptblock]::Create($definition.Extent.Text)) }
$disable = $ast.FindAll({ param($node) $node -is [Management.Automation.Language.IfStatementAst] -and $node.Extent.Text.StartsWith('if ($Action -eq ''Disable'')') -and $node.Extent.Text.Contains('This manager does not own the Store policy and cannot remove another policy.') }, $true) | Select-Object -First 1
if ($null -eq $disable) { throw 'Store Disable block was not found' }
$disableBlock = [scriptblock]::Create($disable.Extent.Text)
$Action = 'Disable'; $storeKey = 'fixture-only'
function Read-Record { return $script:fixtureRecord }
function Read-StorePolicy { return $script:fixtureActual }
function Remove-Record { $script:removed++ }
function New-ItemProperty { param($LiteralPath, $Name, $PropertyType, [object]$Value, [switch]$Force)
    if ($LiteralPath -cne 'fixture-only' -or $Name -cne 'AutoDownload') { throw 'Unexpected registry access' }
    $script:writes++; $script:fixtureActual = [pscustomobject]@{ exists = $true; kind = [string]$PropertyType; value = $Value }
}
function Remove-ItemProperty { param($LiteralPath, $Name)
    if ($LiteralPath -cne 'fixture-only' -or $Name -cne 'AutoDownload') { throw 'Unexpected registry access' }
    $script:writes++; $script:fixtureActual = [pscustomobject]@{ exists = $false; kind = ''; value = $null }
}
$policies = @(
    [pscustomobject]@{ exists = $false; kind = ''; value = $null },
    [pscustomobject]@{ exists = $true; kind = 'DWord'; value = [int]4 },
    [pscustomobject]@{ exists = $true; kind = 'QWord'; value = [long]9223372036854775806 },
    [pscustomobject]@{ exists = $true; kind = 'String'; value = 'OriginalCase' },
    [pscustomobject]@{ exists = $true; kind = 'ExpandString'; value = '%TEMP%\literal' },
    [pscustomobject]@{ exists = $true; kind = 'Binary'; value = [byte[]]@(0, 1, 128, 255) },
    [pscustomobject]@{ exists = $true; kind = 'Binary'; value = [byte[]]@() },
    [pscustomobject]@{ exists = $true; kind = 'MultiString'; value = [string[]]@('First', '', 'last') },
    [pscustomobject]@{ exists = $true; kind = 'MultiString'; value = [string[]]@() }
)
$cases = 0
foreach ($previous in $policies) {
    $saved = ConvertFrom-Json (ConvertTo-Json -InputObject $previous -Compress)
    $script:fixtureRecord = [pscustomobject]@{ phase = 'applying'; previous = $saved }
    $script:fixtureActual = $previous; $script:writes = 0; $script:removed = 0
    . $disableBlock
    if ($script:writes -ne 0 -or $script:removed -ne 1) { throw 'Already-restored policy must clear its own record without writes' }
    $cases++
    $script:fixtureActual = [pscustomobject]@{ exists = $true; kind = 'DWord'; value = [int]2 }; $script:writes = 0; $script:removed = 0
    . $disableBlock
    if ($script:writes -ne 1 -or $script:removed -ne 1 -or -not (Test-SameStorePolicy $script:fixtureActual $saved)) { throw 'Expected managed policy did not restore its exact original' }
    if ($previous.kind -ceq 'Binary' -and $script:fixtureActual.value -isnot [byte[]]) { throw 'Binary registry type was not preserved' }
    if ($previous.kind -ceq 'MultiString' -and $script:fixtureActual.value -isnot [string[]]) { throw 'MultiString registry type was not preserved' }
    $cases++
    $script:fixtureActual = [pscustomobject]@{ exists = $true; kind = 'DWord'; value = [int]7 }; $script:writes = 0; $script:removed = 0
    $rejected = $false
    try { . $disableBlock } catch { if ($_.Exception.Message -notmatch 'changed externally') { throw }; $rejected = $true }
    if (-not $rejected -or $script:writes -ne 0 -or $script:removed -ne 0) { throw 'External policy must remain unchanged with its recovery record retained' }
    $cases++
}
$caseChanged = [pscustomobject]@{ exists = $true; kind = 'String'; value = 'originalcase' }
if (Test-SameStorePolicy $caseChanged $policies[3]) { throw 'Registry strings require case-sensitive comparison' }
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @{ cases = $cases; registryAccess = $false }))
}`;
  const { stdout } = await promisify(execFile)(trustedWindowsPowerShellPath(process.env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", fixture,
    Buffer.from(fileURLToPath(new URL("../scripts/windows/update-protection.ps1", import.meta.url)), "utf8").toString("base64")],
  { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 64 * 1024, env: isolatedWindowsPowerShellEnvironment(process.env) });
  assert.deepEqual(JSON.parse(stdout), { cases: 27, registryAccess: false });
});

test("isolated Windows cache ACL blocks installer writes, preserves mkdir and restores permissions", { skip: process.platform !== "win32" || process.env.HEIGE_RUN_UPDATE_PROTECTION_FS_TEST !== "1" }, async (t) => {
  const workspace = await realpath(fileURLToPath(new URL("../", import.meta.url)));
  const inspection = join(workspace, ".inspection");
  await mkdir(inspection, { recursive: true });
  const inspectionReal = await realpath(inspection);
  const inspectionRelative = relative(workspace, inspectionReal);
  assert.ok(inspectionRelative && !inspectionRelative.startsWith("..") && !inspectionRelative.includes(":"));
  const fixture = await realpath(await mkdtemp(join(inspectionReal, "update-protection-fixture-")));
  const requireFixturePath = async () => {
    const resolved = await realpath(fixture);
    const within = relative(workspace, resolved);
    assert.ok(within.startsWith(".inspection" + sep + "update-protection-fixture-") && !within.split(sep).includes("..") && basename(resolved).startsWith("update-protection-fixture-"));
    return resolved;
  };
  await requireFixturePath();
  const installed = await probeWorkBuddyUpdater();
  const protection = createUpdateProtection({ stateRoot: fixture, probeWorkBuddy: async () => ({ ...installed, temporaryRoots: [fixture] }) });
  let recordMayExist = false;
  t.after(async () => {
    if (recordMayExist) {
      const actual = await protection.inspect("workbuddy");
      if (actual.owned) await protection.setEnabled("workbuddy", false);
      else assert.equal(actual.active, false, "An unowned fixture deny rule must be inspected before cleanup");
      recordMayExist = false;
    }
    await rm(await requireFixturePath(), { recursive: true, force: true });
  });
  assert.equal((await protection.inspect("workbuddy")).active, false);
  recordMayExist = true;
  assert.equal((await protection.setEnabled("workbuddy", true)).active, true);
  for (const name of ["workbuddy-update-x64", "workbuddy-update-x64-workbuddy", "workbuddy-update-arm64", "workbuddy-update-arm64-workbuddy"]) {
    const cache = join(fixture, name);
    await mkdir(cache, { recursive: true });
    await assert.rejects(writeFile(join(cache, "WorkBuddy-Setup-99.0.0.exe.tmp"), "fixture only"), (error) => ["EPERM", "EACCES"].includes(error.code));
    await assert.rejects(mkdir(join(cache, "nested-update")), (error) => ["EPERM", "EACCES"].includes(error.code));
  }
  assert.equal((await protection.setEnabled("workbuddy", false)).active, false);
  recordMayExist = false;
  const restoredPath = join(fixture, "workbuddy-update-x64-workbuddy", "restored.tmp");
  await writeFile(restoredPath, "restored");
  assert.equal(await readFile(restoredPath, "utf8"), "restored");
});
