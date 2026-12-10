import assert from "node:assert/strict";
import { execFile as execFileCallback, spawn as spawnCallback } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";

import {
  createWindowsSecurityAdapter,
  isolatedWindowsPowerShellEnvironment,
  trustedWindowsPowerShellPath,
} from "../src/windows-secure-fs.mjs";

const execFile = promisify(execFileCallback);
const setAclCommand = "Microsoft.PowerShell.Security\\Set-Acl -LiteralPath $TargetPath -AclObject $acl -ErrorAction Stop";
const removeGrantCommand = "$removeOutput = & $icacls $TargetPath /remove:g ('*{0}' -f $removeSid) 2>&1";

function forcedFallbackAdapter({ failRemoveGrant = false } = {}) {
  return createWindowsSecurityAdapter({
    execFileImpl: async (file, args, options) => {
      const commandIndex = args.indexOf("-Command") + 1;
      const script = args[commandIndex];
      assert.equal(script.split(setAclCommand).length, 2);
      let forced = script.replace(setAclCommand, "throw 'forced Set-Acl failure for isolated regression'");
      if (failRemoveGrant) {
        assert.equal(forced.split(removeGrantCommand).length, 2);
        forced = forced.replace(removeGrantCommand,
          "$removeOutput = & $icacls $TargetPath /invalid-regression-switch 2>&1");
      }
      const actualArgs = [...args];
      actualArgs[commandIndex] = forced;
      return execFile(file, actualArgs, options);
    },
  });
}

const fixtureScript = String.raw`& {
param([string]$PayloadBase64)
$ErrorActionPreference = 'Stop'
Import-Module -Name (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$payload = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($payload.seed) {
  $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
  foreach ($target in @($payload.file, $payload.directory)) {
    $grant = if ($target -eq $payload.directory) { '*S-1-1-0:(OI)(CI)M' } else { '*S-1-1-0:M' }
    $output = & $icacls $target /grant $grant 2>&1
    if ($LASTEXITCODE -ne 0) { throw "fixture grant failed: $output" }
    $output = & $icacls $target /deny '*S-1-5-32-545:(DE)' 2>&1
    if ($LASTEXITCODE -ne 0) { throw "fixture foreign deny failed: $output" }
    $output = & $icacls $target /deny ('*{0}:(WD)' -f $currentSid) 2>&1
    if ($LASTEXITCODE -ne 0) { throw "fixture current SID deny failed: $output" }
  }
  $output = & $icacls $payload.child /grant '*S-1-1-0:R' 2>&1
  if ($LASTEXITCODE -ne 0) { throw "fixture child grant failed: $output" }
}
$items = @($payload.paths | ForEach-Object {
  $path = [string]$_
  $acl = Microsoft.PowerShell.Security\Get-Acl -LiteralPath $path -ErrorAction Stop
  [pscustomobject]@{
    path = $path
    sddl = $acl.Sddl
    protected = $acl.AreAccessRulesProtected
    rules = @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object {
      [pscustomobject]@{
        sid = $_.IdentityReference.Value
        type = [string]$_.AccessControlType
        rights = [int64]$_.FileSystemRights
        inheritance = [string]$_.InheritanceFlags
        propagation = [string]$_.PropagationFlags
      }
    })
  }
})
[Console]::Out.Write((ConvertTo-Json -InputObject ([pscustomobject]@{ sid = $currentSid; items = $items }) -Depth 6 -Compress))
}`;

async function fixtureSnapshot(payload) {
  const { stdout, stderr } = await execFile(trustedWindowsPowerShellPath(), [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", fixtureScript,
    Buffer.from(JSON.stringify(payload), "utf8").toString("base64"),
  ], {
    env: isolatedWindowsPowerShellEnvironment(),
    timeout: 15_000,
    windowsHide: true,
  });
  assert.equal(stderr.trim(), "");
  return JSON.parse(stdout);
}

test("persistent Windows ACL adapter reuses one hidden worker across batches", {
  skip: process.platform !== "win32",
  timeout: 120_000,
}, async () => {
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(parent, "xiaox-acl-worker-")));
  const file = join(root, "state.json");
  let spawns = 0;
  const security = createWindowsSecurityAdapter({
    spawnImpl(filePath, args, options) {
      spawns += 1;
      assert.equal(args[args.indexOf("-WindowStyle") + 1], "Hidden");
      assert.equal(args[args.indexOf("-ExecutionPolicy") + 1], "Bypass");
      assert.equal(options.windowsHide, true);
      assert.equal(options.shell, false);
      return spawnCallback(filePath, args, options);
    },
  });
  try {
    await writeFile(file, "isolated fixture\n", "utf8");
    const [protectedEntries, verified] = await Promise.all([
      security.batch([
        { action: "protect-directory", path: root },
        { action: "protect-file", path: file },
      ]),
      security.batch([
        { action: "verify-directory", path: root },
        { action: "verify-file", path: file },
      ]),
    ]);
    assert.equal(protectedEntries.length, 2);
    assert.equal(verified.length, 2);
    assert.ok(verified.every((entry) => entry.private === true));
    assert.equal(spawns, 1);
  } finally {
    await security.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("persistent ACL close rejects queued and future batches without starting another worker", async () => {
  let spawnCount = 0;
  const child = new EventEmitter();
  child.pid = 9123;
  child.killed = false;
  child.kill = () => { child.killed = true; return true; };
  child.ref = () => {};
  child.unref = () => {};
  child.stdin = new EventEmitter();
  child.stdin.write = (_text, _encoding, callback) => {
    if (typeof callback === "function") queueMicrotask(() => callback());
  };
  for (const streamName of ["stdout", "stderr"]) {
    child[streamName] = new EventEmitter();
    child[streamName].setEncoding = () => {};
    child[streamName].ref = () => {};
    child[streamName].unref = () => {};
  }
  const security = createWindowsSecurityAdapter({
    persistent: true,
    spawnImpl: () => { spawnCount += 1; return child; },
    env: { SystemRoot: process.env.SystemRoot ?? "C:\\Windows" },
  });
  const paths = [{ action: "protect-directory", path: "C:\\fixture\\acl-close" }];
  const first = security.batch(paths);
  const second = security.batch(paths);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(spawnCount, 1);
  const closing = security.close();
  await assert.rejects(first, /was closed/);
  await assert.rejects(second, /was closed/);
  await closing;
  assert.equal(spawnCount, 1, "a queued batch must not spawn after close");
  await assert.rejects(security.batch(paths), /was closed/);
  await security.close();
});

test("real Windows ACL fallback removes foreign grants and every deny on only the requested object", {
  skip: process.platform !== "win32",
  timeout: 120_000,
}, async () => {
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(parent, "xiaox-acl-fallback-")));
  const file = join(root, "state.json");
  const directory = join(root, "themes");
  const sibling = join(root, "untouched.json");
  const child = join(directory, "untouched-child.json");
  const paths = [file, directory, sibling, child];
  try {
    await mkdir(directory);
    await Promise.all([file, sibling, child].map((path) => writeFile(path, "isolated fixture\n", "utf8")));
    const security = forcedFallbackAdapter();
    await security.batch([
      { action: "protect-directory", path: root },
      { action: "protect-directory", path: directory },
      ...[file, sibling, child].map((path) => ({ action: "protect-file", path })),
    ]);

    const before = await fixtureSnapshot({ seed: true, file, directory, child, paths });
    const seededFile = before.items.find((item) => item.path === file);
    assert.ok(seededFile.rules.some((rule) => rule.sid === "S-1-1-0" && rule.type === "Allow"));
    assert.ok(seededFile.rules.some((rule) => rule.sid === before.sid && rule.type === "Deny"));
    assert.ok(seededFile.rules.some((rule) => rule.sid === "S-1-5-32-545" && rule.type === "Deny"));
    await assert.rejects(security.migrateFile(file), /untrusted identity|write access/i);
    assert.deepEqual(await fixtureSnapshot({ paths }), before, "migration must reject before mutation");

    // The real icacls process rejects an invalid switch. A failed removal must
    // fail the operation before removing denies or claiming the ACL is private.
    const failingSecurity = forcedFallbackAdapter({ failRemoveGrant: true });
    await assert.rejects(failingSecurity.protectFile(file), /icacls remove grant failed/i);
    await assert.rejects(security.verifyFile(file), /ACL|private/i);

    await security.batch([
      { action: "protect-file", path: file },
      { action: "protect-directory", path: directory },
    ]);
    const verified = await security.batch([
      { action: "verify-file", path: file },
      { action: "verify-directory", path: directory },
    ]);
    assert.ok(verified.every((item) => item.private && item.ownerSid === before.sid));
    const after = await fixtureSnapshot({ paths });
    for (const path of [file, directory]) {
      const item = after.items.find((entry) => entry.path === path);
      assert.equal(item.protected, true);
      assert.deepEqual(item.rules, [{
        sid: before.sid,
        type: "Allow",
        rights: 2032127,
        inheritance: path === directory ? "ContainerInherit, ObjectInherit" : "None",
        propagation: "None",
      }]);
    }
    for (const path of [sibling, child]) {
      assert.deepEqual(after.items.find((item) => item.path === path),
        before.items.find((item) => item.path === path));
      assert.equal(await readFile(path, "utf8"), "isolated fixture\n");
    }
    assert.equal(await readFile(file, "utf8"), "isolated fixture\n");
  } finally {
    assert.equal(dirname(root).toLowerCase(), parent.toLowerCase());
    assert.ok(basename(root).startsWith("xiaox-acl-fallback-"));
    await rm(root, { recursive: true, force: true });
  }
});
