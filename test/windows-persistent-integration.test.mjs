import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import test from "node:test";

import {
  readProcessIdentity, readWindowsProcessPathIdentity, queryWindowsCdpOwnerRecords,
} from "../src/process-identity.mjs";
import { queryWindowsRuntimeSnapshot } from "../src/windows-runtime.mjs";
import { queryWindowsWorkBuddySnapshot } from "../src/windows-workbuddy-skins.mjs";
import { closeWindowsPowerShellWorkers } from "../src/windows-persistent-powershell.mjs";
import { probeWindowsCdpProcess, validatePortOwner } from "../src/cli.mjs";

const PROBE_DIRECTORY = fileURLToPath(new URL("../scripts/windows/lib/", import.meta.url));
const WORKER_SCRIPT = fileURLToPath(new URL("../scripts/windows/lib/windows-probe-worker.ps1", import.meta.url));
const PROBE_SCRIPTS = Object.freeze({
  runtime: win32.normalize(fileURLToPath(new URL("../scripts/windows/lib/windows-runtime-probe.ps1", import.meta.url))),
  identity: win32.normalize(fileURLToPath(new URL("../scripts/windows/lib/windows-process-identity-probe.ps1", import.meta.url))),
  workbuddy: win32.normalize(fileURLToPath(new URL("../scripts/windows/lib/windows-workbuddy-probe.ps1", import.meta.url))),
});

function decodeConfiguration(child) {
  const line = child.writes[0]?.trim();
  assert.ok(line, "worker configuration is the first stdin line");
  const configuration = JSON.parse(Buffer.from(line, "base64").toString("utf8"));
  assert.deepEqual(Object.keys(configuration), ["scriptPath"]);
  assert.ok(Object.values(PROBE_SCRIPTS).includes(configuration.scriptPath));
  return configuration;
}

function decodeRequest(line) {
  return JSON.parse(Buffer.from(line, "base64").toString("utf8"));
}

function stream() {
  const value = new PassThrough();
  value.refCount = 0;
  value.unrefCount = 0;
  value.ref = () => { value.refCount += 1; return value; };
  value.unref = () => { value.unrefCount += 1; return value; };
  return value;
}

test("Windows runtime, identity and WorkBuddy queries each reuse one hidden helper", async (t) => {
  const children = [];
  t.after(() => closeWindowsPowerShellWorkers());
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.writes = [];
    child.stdin = stream();
    child.stdout = stream();
    child.stderr = stream();
    child.killed = false;
    child.refCount = 0;
    child.unrefCount = 0;
    child.ref = () => { child.refCount += 1; return child; };
    child.unref = () => { child.unrefCount += 1; return child; };
    child.kill = () => { child.killed = true; child.emit("exit", null, "SIGTERM"); return true; };
    child.input = "";
    child.stdin.on("data", (chunk) => {
      child.input += String(chunk);
      let newline;
      while ((newline = child.input.indexOf("\n")) >= 0) {
        const line = child.input.slice(0, newline).replace(/[\r\n]+$/, "");
        child.input = child.input.slice(newline + 1);
        child.writes.push(line);
        if (child.writes.length === 1) {
          child.script = decodeConfiguration(child).scriptPath;
          setImmediate(() => child.stdout.write('{"schemaVersion":1,"ok":true,"ready":true}\n'));
          continue;
        }
        const payload = decodeRequest(line);
        let result;
        if (payload.commonScriptPath) {
          result = {
            schemaVersion: 1,
            app: {
              kind: "Win32", executablePath: "C:\\Codex\\Codex.exe", installPath: "C:\\Codex",
              productName: "Codex", packageFullName: null, aumid: null, launchTarget: "C:\\Codex\\Codex.exe",
            },
            nodePath: "C:\\Runtime\\node.exe", processes: [], listeners: [],
          };
        } else if (payload.action === "snapshot") {
          result = { schemaVersion: 1, app: null, processes: [], listeners: [] };
        } else if (payload.action === "read") {
          result = { pid: payload.pid, startedAt: "2026-12-01T00:00:00.0000000Z" };
        } else if (payload.action === "read-path") {
          result = {
            pid: payload.pid,
            executablePath: "C:\\Runtime\\node.exe",
            startedAt: "2026-12-01T00:00:00.0000000Z",
          };
        } else if (payload.action === "cdp-owner") {
          result = [{
            pid: 4242,
            executablePath: "C:\\Program Files\\Codex\\Codex.exe",
            startedAt: "2026-12-01T00:00:00.0000000Z",
            processName: "Codex",
            localAddress: "127.0.0.1",
            localPort: payload.port,
          }];
        } else {
          result = { matched: true, killed: true };
        }
        setImmediate(() => child.stdout.write(JSON.stringify(result) + "\n"));
      }
    });
    children.push(child);
    return child;
  };
  const env = { SystemRoot: "C:\\Windows", PATH: "C:\\Windows\\System32" };
  try {
    for (let index = 0; index < 3; index += 1) {
      await queryWindowsRuntimeSnapshot({
        port: 9341, powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        commonScriptPath: "C:\\Repo\\scripts\\windows\\lib\\common.ps1", env, spawnImpl,
      });
      await readProcessIdentity(4242, { platform: "win32", env, spawnImpl });
      assert.deepEqual(await readWindowsProcessPathIdentity(4242, { env, spawnImpl }), {
        pid: 4242,
        executablePath: "C:\\Runtime\\node.exe",
        startedAt: "2026-12-01T00:00:00.0000000Z",
      });
      assert.equal((await queryWindowsCdpOwnerRecords(9341, { env, spawnImpl })).length, 1);
      const identity = { pid: 4242, executablePath: "C:\\Program Files\\Codex\\Codex.exe",
        startedAt: "2026-12-01T00:00:00.0000000Z" };
      assert.deepEqual(await probeWindowsCdpProcess(9341, { env, spawnImpl }), identity);
      assert.equal(await validatePortOwner(9341, identity, { platform: "win32", env, spawnImpl }), true);
      await queryWindowsWorkBuddySnapshot({ env, spawnImpl });
    }
    assert.equal(children.length, 3);
    assert.equal(children.every((child) => child.unrefCount > 0), true);
    for (const [index, child] of children.entries()) {
      assert.equal(child.script, PROBE_SCRIPTS[["runtime", "identity", "workbuddy"][index]]);
      assert.ok(child.writes.length >= 2, "configuration is followed by base64 JSON request strings");
    }
  } finally {
    await closeWindowsPowerShellWorkers();
  }
  assert.equal(children.every((child) => child.killed), true);
});

test("persistent probe workers close all recreated registry generations", async (t) => {
  await closeWindowsPowerShellWorkers();
  t.after(() => closeWindowsPowerShellWorkers());
  const children = [];
  const spawnImpl = (file, args, options) => {
    const child = new EventEmitter();
    child.file = file;
    child.args = args;
    child.options = options;
    child.writes = [];
    child.stdin = stream();
    child.stdout = stream();
    child.stderr = stream();
    child.killed = false;
    child.killCalls = 0;
    child.ref = () => child;
    child.unref = () => child;
    child.kill = () => {
      child.killCalls += 1;
      child.killed = true;
      child.emit("exit", null, "SIGTERM");
      return true;
    };
    child.stdin.on("data", (chunk) => {
      child.input = (child.input ?? "") + String(chunk);
      let newline;
      while ((newline = child.input.indexOf("\n")) >= 0) {
        const line = child.input.slice(0, newline).replace(/[\r\n]+$/, "");
        child.input = child.input.slice(newline + 1);
        child.writes.push(line);
        if (child.writes.length === 1) {
          assert.equal(decodeConfiguration(child).scriptPath, PROBE_SCRIPTS.runtime);
          child.args[child.args.indexOf("-File") + 1] += "\\";
          setImmediate(() => child.stdout.write('{"schemaVersion":1,"ok":true,"ready":true}\n'));
          continue;
        }
        const payload = decodeRequest(line);
        assert.equal(payload.port, "9341");
        assert.equal(payload.commonScriptPath, "C:\\Repo\\scripts\\windows\\lib\\common.ps1");
        setImmediate(() => child.stdout.write(JSON.stringify({
          schemaVersion: 1,
          app: {
            kind: "Win32", executablePath: "C:\\Codex\\Codex.exe", installPath: "C:\\Codex",
            productName: "Codex", packageFullName: null, aumid: null, launchTarget: "C:\\Codex\\Codex.exe",
          },
          nodePath: "C:\\Runtime\\node.exe",
          processes: [],
          listeners: [],
        }) + "\n"));
      }
    });
    children.push(child);
    return child;
  };
  const options = {
    port: 9341,
    powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    commonScriptPath: "C:\\Repo\\scripts\\windows\\lib\\common.ps1",
    env: { SystemRoot: "C:\\Windows", PATH: "C:\\Windows\\System32" },
    spawnImpl,
  };
  await queryWindowsRuntimeSnapshot(options);
  assert.equal(children.length, 1);
  assert.equal(children[0].args[children[0].args.indexOf("-File") + 1], WORKER_SCRIPT + "\\");
  await closeWindowsPowerShellWorkers();
  assert.equal(children[0].killCalls, 1);

  await queryWindowsRuntimeSnapshot(options);
  assert.equal(children.length, 2);
  assert.equal(children[1].killCalls, 0);
  await closeWindowsPowerShellWorkers();
  assert.equal(children[1].killCalls, 1, "a worker recreated after global close is still cleaned up");
});

test("persistent probe workers do not reuse a helper across different environments", async () => {
  await closeWindowsPowerShellWorkers();
  const children = [];
  const spawnImpl = (_file, _args, options) => {
    const child = new EventEmitter();
    child.options = options;
    child.stdin = stream();
    child.stdout = stream();
    child.stderr = stream();
    child.killed = false;
    child.ref = () => child;
    child.unref = () => child;
    child.kill = () => { child.killed = true; child.emit("exit", null, "SIGTERM"); return true; };
    let input = "";
    child.stdin.on("data", (chunk) => {
      input += String(chunk);
      let newline;
      while ((newline = input.indexOf("\n")) >= 0) {
        const line = input.slice(0, newline).trim();
        input = input.slice(newline + 1);
        if (line === Buffer.from(JSON.stringify({ scriptPath: PROBE_SCRIPTS.identity })).toString("base64")) {
          setImmediate(() => child.stdout.write('{"schemaVersion":1,"ok":true,"ready":true}\n'));
        } else if (line) {
          setImmediate(() => child.stdout.write('{"matched":false,"killed":false}\n'));
        }
      }
    });
    children.push(child);
    return child;
  };
  try {
    const first = await readProcessIdentity(4242, { platform: "win32", env: { SystemRoot: "C:\\Windows", XIAOX_SCOPE: "one" }, spawnImpl });
    const second = await readProcessIdentity(4242, { platform: "win32", env: { SystemRoot: "C:\\Windows", XIAOX_SCOPE: "two" }, spawnImpl });
    assert.equal(first, null);
    assert.equal(second, null);
    assert.equal(children.length, 2);
    assert.notEqual(children[0].options.env.XIAOX_SCOPE, children[1].options.env.XIAOX_SCOPE);
  } finally {
    await closeWindowsPowerShellWorkers();
  }
});
