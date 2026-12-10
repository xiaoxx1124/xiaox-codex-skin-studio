import assert from "node:assert/strict";
import test from "node:test";

import { readProcessIdentity, readWindowsProcessPathIdentity, terminateProcessIdentity } from "../src/process-identity.mjs";
import { closeWindowsPowerShellWorkers } from "../src/windows-persistent-powershell.mjs";

test("Windows process identity uses trusted PowerShell with an isolated module path", async () => {
  const env = {
    SystemRoot: "C:\\Windows",
    PATH: "C:\\Windows\\System32",
    PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
    psMODULEpath: "C:\\Users\\Alice\\Documents\\PowerShell\\Modules",
  };
  const calls = [];
  const result = await readProcessIdentity(4242, {
    platform: "win32",
    env,
    execFileImpl: async (file, args, options) => {
      calls.push({ file, args, options });
      return {
        stdout: JSON.stringify({
          pid: 4242,
          startedAt: "2026-07-17T08:00:00.0000000Z",
        }),
      };
    },
  });

  assert.deepEqual(result, {
    pid: 4242,
    startedAt: "2026-07-17T08:00:00.0000000Z",
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].file,
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  assert.equal(calls[0].args.includes("-NoProfile"), true);
  assert.equal(calls[0].args.includes("-WindowStyle"), true);
  assert.equal(calls[0].args[calls[0].args.indexOf("-WindowStyle") + 1], "Hidden");
  assert.deepEqual(calls[0].options.env, {
    SystemRoot: "C:\\Windows",
    PATH: "C:\\Windows\\System32",
  });
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.shell, false);
  assert.equal(env.PSModulePath, "C:\\Program Files\\PowerShell\\7\\Modules");
});

test("Windows termination verifies the process start time in the killing handle", async () => {
  const env = {
    SystemRoot: "C:\\Windows",
    PATH: "C:\\Windows\\System32",
    PSModulePath: "C:\\Users\\Alice\\Documents\\PowerShell\\Modules",
  };
  const calls = [];
  const result = await terminateProcessIdentity(4242, "2026-07-17T08:00:00.0000000Z", {
    platform: "win32",
    env,
    execFileImpl: async (file, args, options) => {
      calls.push({ file, args, options });
      return { stdout: JSON.stringify({ matched: true, killed: true }), stderr: "" };
    },
  });

  assert.deepEqual(result, { matched: true, killed: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(calls[0].args.includes("-NoProfile"), true);
  assert.equal(calls[0].args.includes("-WindowStyle"), true);
  assert.equal(calls[0].args[calls[0].args.indexOf("-WindowStyle") + 1], "Hidden");
  assert.match(calls[0].args.at(-1), /Get-Process -Id 4242/);
  assert.match(calls[0].args.at(-1), /2026-07-17T08:00:00\.0000000Z/);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.shell, false);
});

test("Windows termination reports a PID identity mismatch without killing", async () => {
  const result = await terminateProcessIdentity(4242, "2026-07-17T08:00:00.0000000Z", {
    platform: "win32",
    env: { SystemRoot: "C:\\Windows" },
    execFileImpl: async () => ({
      stdout: JSON.stringify({ matched: false, killed: false }),
      stderr: "",
    }),
  });
  assert.deepEqual(result, { matched: false, killed: false });
});
