import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { classifyWindowsPreflightSnapshot, queryWindowsRuntimeSnapshot } from "../src/windows-runtime.mjs";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
const app = { kind: "Win32", executablePath: "C:\\Fixture\\Codex\\Codex.exe", installPath: "C:\\Fixture\\Codex",
  productName: "Codex", packageFullName: null, aumid: null };
const token = Buffer.from(JSON.stringify({ schemaVersion: 1, product: "heige-codex-skin-studio", ...app })).toString("base64url");

test("the production runtime script distinguishes Desktop's task backend from a second UI installation", { skip: process.platform !== "win32" }, async (t) => {
  const parent = await realpath(tmpdir());
  const temporary = await realpath(await mkdtemp(join(parent, "xiaox-runtime-backend-")));
  t.after(async () => {
    assert.equal(dirname(temporary).toLowerCase(), parent.toLowerCase());
    assert.match(temporary.slice(parent.length + 1), /^xiaox-runtime-backend-/);
    await rm(temporary, { recursive: true, force: true });
  });
  const local = join(temporary, "local");
  await mkdir(local);
  const commonScriptPath = join(temporary, "common.ps1");
  // Run the actual runtime script and path/owner predicates. Only discovery,
  // process records and listening sockets are fixtures; no real client is used.
  const stub = `
if ((Get-ExecutionPolicy -Scope Process) -cne 'Bypass') { throw 'runtime query must explicitly bypass a restricted inherited execution policy' }
. ${quote(join(root, "scripts", "windows", "lib", "common.ps1"))}
function Resolve-HeiGeBoundCodexApp { param($IdentityToken) ConvertFrom-HeiGeCodexAppIdentityToken -IdentityToken $IdentityToken }
function Get-NodeRuntime { param($App) [pscustomobject]@{ Path=${quote(process.execPath)} } }
$script:FixtureBackend = Join-Path $env:LOCALAPPDATA 'OpenAI\\Codex\\bin\\reviewed-hash\\codex.exe'
if ($env:XIAOX_RUNTIME_SCENARIO -eq 'outside') { $script:FixtureBackend = 'C:\\Other\\OpenAI\\Codex\\bin\\reviewed-hash\\codex.exe' }
if ($env:XIAOX_RUNTIME_SCENARIO -eq 'wrong-name') { $script:FixtureBackend = Join-Path $env:LOCALAPPDATA 'OpenAI\\Codex\\bin\\reviewed-hash\\ChatGPT.exe' }
function Get-CimInstance {
  param($ClassName,$Filter,$ErrorAction)
  @(
    [pscustomobject]@{ProcessId=4242;ParentProcessId=100;Name='Codex.exe';ExecutablePath='C:\\Fixture\\Codex\\Codex.exe'},
    [pscustomobject]@{ProcessId=5252;ParentProcessId=4242;Name='Codex.exe';ExecutablePath='C:\\Fixture\\Codex\\Codex.exe'},
    [pscustomobject]@{ProcessId=6262;ParentProcessId=4242;Name='codex.exe';ExecutablePath=$script:FixtureBackend}
  )
}
function Get-Process {
  param($Id,$ErrorAction)
  [pscustomobject]@{Id=[int]$Id;Path=$(if($Id -eq 6262){$script:FixtureBackend}else{'C:\\Fixture\\Codex\\Codex.exe'});ProcessName='Codex';StartTime=[DateTime]::Parse('2026-11-20T00:00:00Z').ToUniversalTime()}
}
function Get-NetTCPConnection {
  param($State,$ErrorAction)
  if ($env:XIAOX_RUNTIME_SCENARIO -eq 'backend-listener') { [pscustomobject]@{OwningProcess=6262;LocalAddress='127.0.0.1';LocalPort=9341} }
}
`;
  await writeFile(commonScriptPath, "\uFEFF" + stub, "utf8");
  const query = (scenario) => queryWindowsRuntimeSnapshot({ port: 9341, commonScriptPath,
    powershellPath: join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    env: { ...process.env, PSExecutionPolicyPreference: "Restricted", LOCALAPPDATA: local, HEIGE_WINDOWS_APP_IDENTITY: token, XIAOX_RUNTIME_SCENARIO: scenario } });

  await t.test("the known user-profile backend is excluded while desktop PID/start ownership remains exact", async () => {
    const observed = await query("known");
    assert.deepEqual(observed.processes.map(({ pid }) => pid), [4242, 5252]);
    assert.equal(classifyWindowsPreflightSnapshot(observed, { port: 9341, requirePort: false }).process.pid, 4242);
  });
  for (const scenario of ["outside", "wrong-name"]) await t.test(`a ${scenario} lookalike still fails the immutable app check`, async () => {
    await assert.rejects(query(scenario), (error) => {
      assert.match(error.message, /foreign Windows Codex process/);
      assert.doesNotMatch(error.message, /param\(|\$rawProcesses|Command failed:|ErrorActionPreference/);
      assert.ok(error.message.length < 400);
      return true;
    });
  });
  await t.test("an excluded backend cannot own the desktop's debugging port", async () => {
    const observed = await query("backend-listener");
    assert.deepEqual(observed.processes.map(({ pid }) => pid), [4242, 5252]);
    assert.throws(() => classifyWindowsPreflightSnapshot(observed, { port: 9341 }), /listener owner identity/);
  });
});
