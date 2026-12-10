import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { ensureSoleWindowsBackgroundController } from "../src/cli.mjs";
import { trustedWindowsPowerShellPath } from "../src/windows-secure-fs.mjs";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const execFile = promisify(execFileCallback);

async function source(relativePath) {
  return readFile(join(repositoryRoot, relativePath), "utf8");
}

test("Windows background orphan cleanup is one complete PowerShell pipeline", async () => {
  let command;
  await ensureSoleWindowsBackgroundController({
    taskName: "HeiGe Codex Skin Studio Test 5f8a771e-4997-4c34-89d8-9e37c9f80211",
    stateDirectory: "C:\\Private State\\Owner's Studio",
    excludePid: 4242,
    powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    scheduledTaskScriptPath: "C:\\Studio's Install\\scheduled-task.ps1",
    env: { SystemRoot: "C:\\Windows" },
    execFileImpl: async (_file, args) => {
      command = args.at(-1);
      return { stdout: '{"StoppedCount":0,"StoppedPids":[]}', stderr: "" };
    },
  });
  assert.match(command, /-TaskName '[^']+' -StateDirectory 'C:\\Private State\\Owner''s Studio' -ExcludePid 4242 \| ConvertTo-Json -Compress$/);
  assert.doesNotMatch(command, /;\s*(?:-StateDirectory|\|)/);
  if (process.platform === "win32") {
    // Parse only: none of the command's scripts or process operations execute.
    const encodedSource = Buffer.from(command, "utf8").toString("base64");
    const inspection = `
      $ErrorActionPreference = 'Stop'
      $source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedSource}'))
      $tokens = $null
      $errors = $null
      $ast = [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
      $commands = @($ast.FindAll({ param($n)
        $n -is [System.Management.Automation.Language.CommandAst] -and
          $n.GetCommandName() -ceq 'Stop-HeiGeBackgroundControllerProcesses'
      }, $true))
      [pscustomobject]@{
        ParseErrors = @($errors | ForEach-Object { $_.Message })
        CommandCount = $commands.Count
        Elements = @($commands | ForEach-Object { $_.CommandElements | ForEach-Object { $_.Extent.Text } })
      } | ConvertTo-Json -Depth 5 -Compress
    `;
    const { stdout } = await execFile(trustedWindowsPowerShellPath(), [
      "-NoProfile", "-NonInteractive", "-EncodedCommand",
      Buffer.from(inspection, "utf16le").toString("base64"),
    ], { windowsHide: true, timeout: 30_000 });
    const observed = JSON.parse(stdout);
    assert.deepEqual(observed.ParseErrors, []);
    assert.equal(observed.CommandCount, 1);
    assert.equal(observed.Elements.length, 7);
    assert.deepEqual([observed.Elements[1], observed.Elements[3], observed.Elements[5]],
      ["-TaskName", "-StateDirectory", "-ExcludePid"]);
  }
});

test("Windows PowerShell carries one immutable app identity through entrypoint task and Node", async () => {
  const [entrypoints, scheduledTask, controller] = await Promise.all([
    source("scripts/windows/lib/entrypoints.ps1"),
    source("scripts/windows/lib/scheduled-task.ps1"),
    source("scripts/windows/controller.ps1"),
  ]);
  assert.match(entrypoints, /HEIGE_WINDOWS_APP_IDENTITY/);
  assert.match(scheduledTask, /-AppIdentityToken/);
  assert.match(controller, /Resolve-HeiGeBoundCodexApp/);
  assert.match(controller, /AppIdentityToken/);
  assert.match(controller, /HEIGE_WINDOWS_APP_IDENTITY/);
  assert.match(scheduledTask, /ConvertFrom-HeiGeCodexAppIdentityToken/);
});

test("Windows entrypoints repair a PowerShell 7 module path before loading inbox security modules", {
  skip: process.platform !== "win32",
}, async () => {
  const commonPath = join(repositoryRoot, "scripts", "windows", "lib", "common.ps1")
    .replaceAll("'", "''");
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $env:PSModulePath = 'C:\hostile-powershell7-modules'
    . '${commonPath}'
    $acl = Get-Acl -LiteralPath $env:SystemRoot -ErrorAction Stop
    [pscustomobject]@{
      firstModulePath = @($env:PSModulePath -split ';')[0]
      owner = [string]$acl.Owner
    } | ConvertTo-Json -Compress
  `;
  const { stdout, stderr } = await execFile(trustedWindowsPowerShellPath(), [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script,
  ], {
    env: { ...process.env, PSModulePath: "C:\\hostile-powershell7-modules" },
    windowsHide: true,
    timeout: 30_000,
  });
  assert.equal(stderr.trim(), "");
  const observed = JSON.parse(stdout);
  assert.equal(observed.firstModulePath,
    join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "Modules"));
  assert.ok(observed.owner);
});

test("Windows icacls fallback sets owner with a starred SID in a separate invocation", async () => {
  const [common, secureFs] = await Promise.all([
    source("scripts/windows/lib/common.ps1"),
    source("src/windows-secure-fs.mjs"),
  ]);
  assert.match(common, /\/inheritance:r \/grant:r \$grant/);
  assert.match(common, /\/setowner "\*\$\{UserSid\}"/);
  assert.equal(common.includes("/inheritance:r /setowner"), false);
  assert.match(secureFs, /\/inheritance:r \/grant:r \$grant/);
  assert.match(secureFs, /\/setowner \('\*\{0\}' -f \$sidText\)/);
  assert.equal(secureFs.includes("/inheritance:r /setowner"), false);
});

test("Windows bound resolver is token-directed and the runtime rejects foreign app processes", async () => {
  const [common, runtime] = await Promise.all([
    source("scripts/windows/lib/common.ps1"),
    source("src/windows-runtime.mjs"),
  ]);
  assert.match(common, /PackageFullName/);
  assert.match(common, /InstallLocation/);
  assert.match(common, /Aumid/);
  assert.match(common, /OverridePath\s+\(\[string\]\$expected\.ExecutablePath\)/i);
  assert.match(runtime, /foreign Windows Codex process/i);
});

test("Windows session controller breakaway starter only launches ephemeral controller argv", async () => {
  const [common, starter] = await Promise.all([
    source("scripts/windows/lib/common.ps1"),
    source("scripts/windows/start-session-controller.ps1"),
  ]);
  assert.match(common, /function Start-HeiGeBreakawayNodeProcess/);
  assert.match(common, /CREATE_BREAKAWAY_FROM_JOB|CreateBreakawayFromJob/);
  assert.match(common, /HeiGeSession-/);
  assert.match(starter, /Start-HeiGeBreakawayNodeProcess/);
  assert.match(starter, /ArgumentsJson/);
});
