import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";

import {
  closeWindowsPowerShellWorkers,
  createPersistentPowerShell,
  persistentWindowsPowerShell,
} from "../src/windows-persistent-powershell.mjs";

const READY = '{"schemaVersion":1,"ok":true,"ready":true}\n';
const ENV = Object.freeze({ SystemRoot: "C:\\Windows" });
const WORKER_SCRIPT = fileURLToPath(new URL("../scripts/windows/lib/windows-probe-worker.ps1", import.meta.url));
const RUNTIME_SCRIPT = win32.normalize(fileURLToPath(new URL("../scripts/windows/lib/windows-runtime-probe.ps1", import.meta.url)));
const IDENTITY_SCRIPT = win32.normalize(fileURLToPath(new URL("../scripts/windows/lib/windows-process-identity-probe.ps1", import.meta.url)));
const WORKBUDDY_SCRIPT = win32.normalize(fileURLToPath(new URL("../scripts/windows/lib/windows-workbuddy-probe.ps1", import.meta.url)));
const ALLOWED_SCRIPTS = new Set([RUNTIME_SCRIPT, IDENTITY_SCRIPT, WORKBUDDY_SCRIPT]);

class MockInput extends Writable {
  constructor() {
    super();
    this.writes = [];
    this.on("error", () => {});
  }

  _write(chunk, _encoding, callback) {
    this.writes.push(chunk.toString("utf8"));
    callback();
  }
}

function mockSpawn() {
  const children = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    child.file = file;
    child.args = args;
    child.options = options;
    child.stdin = new MockInput();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    for (const handle of [child.stdin, child.stdout, child.stderr]) {
      handle.refCalls = 0;
      handle.unrefCalls = 0;
      handle.refDepth = 0;
      handle.ref = () => { handle.refCalls += 1; handle.refDepth += 1; };
      handle.unref = () => { handle.unrefCalls += 1; handle.refDepth = Math.max(0, handle.refDepth - 1); };
    }
    child.killed = false;
    child.refCalls = 0;
    child.unrefCalls = 0;
    child.refDepth = 0;
    child.killCalls = 0;
    child.ref = () => {
      child.refCalls += 1;
      child.refDepth += 1;
    };
    child.unref = () => {
      child.unrefCalls += 1;
      child.refDepth = Math.max(0, child.refDepth - 1);
    };
    child.kill = () => {
      child.killCalls += 1;
      child.killed = true;
      return true;
    };
    child.emitLine = (line) => child.stdout.write(line.endsWith("\n") ? line : `${line}\n`);
    children.push(child);
    return child;
  };
  return { children, spawn };
}

function setup(options = {}) {
  const harness = mockSpawn();
  const worker = createPersistentPowerShell({
    powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    env: ENV,
    scriptPath: RUNTIME_SCRIPT,
    spawnImpl: harness.spawn,
    ...options,
  });
  return { ...harness, worker };
}

function decodeRequest(child, index = 1) {
  const encoded = child.stdin.writes[index]?.trim();
  assert.ok(encoded, "worker request was written to stdin");
  return Buffer.from(encoded, "base64").toString("utf8");
}

function decodeConfiguration(child, expectedScriptPath = RUNTIME_SCRIPT) {
  const encoded = child.stdin.writes[0]?.trim();
  assert.ok(encoded, "worker configuration was written to stdin");
  const configuration = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  assert.deepEqual(configuration, { scriptPath: expectedScriptPath });
  assert.ok(ALLOWED_SCRIPTS.has(configuration.scriptPath), "configuration selects a fixed probe script");
  return configuration;
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function readyWorker(options = {}) {
  const harness = setup(options);
  const expectedScriptPath = options.scriptPath ?? RUNTIME_SCRIPT;
  const promise = harness.worker.run("one");
  await settle();
  const child = harness.children[0];
  assert.ok(child, "worker spawned");
  assert.equal(child.stdin.writes.length, 1);
  assert.equal(decodeConfiguration(child, expectedScriptPath).scriptPath, expectedScriptPath);
  child.emitLine(READY);
  assert.equal(child.stdin.writes.length, 2, "the first request is sent after ready");
  const detached = child.unrefCalls;
  child.emitLine('{"value":"one"}\n');
  assert.equal(await promise, '{"value":"one"}');
  assert.equal(child.stdin.writes.length, 2, "idle state keeps exactly the configuration and completed request");
  assert.equal(child.refDepth, 0, "idle worker releases its process handle");
  for (const handle of [child.stdin, child.stdout, child.stderr]) {
    assert.equal(handle.refDepth, 0, "idle worker releases every pipe handle");
  }
  return { ...harness, detached };
}

test("persistent PowerShell worker spawns one hidden helper and serializes concurrent requests", async (t) => {
  const { children, worker } = setup();
  t.after(() => worker.close());

  const first = worker.run("one");
  const second = worker.run("two");
  const third = worker.run("three");
  void first.catch(() => {});
  void second.catch(() => {});
  void third.catch(() => {});
  await settle();

  assert.equal(children.length, 1);
  const child = children[0];
  assert.match(child.file, /powershell\.exe$/i);
  assert.ok(child.args.includes("-NoProfile"));
  assert.ok(child.args.includes("-NonInteractive"));
  assert.equal(child.args[child.args.indexOf("-WindowStyle") + 1], "Hidden");
  assert.deepEqual(child.options, {
    env: ENV,
    windowsHide: true,
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.emitLine(READY);
  assert.equal(child.stdin.writes.length, 2, "only one queued request enters the worker");
  assert.equal(decodeRequest(child), "one");
  child.emitLine('{"request":"one"}\n');

  await settle();
  assert.equal(child.stdin.writes.length, 3);
  assert.equal(decodeRequest(child, 2), "two");
  child.emitLine('{"request":"two"}\n');

  await settle();
  assert.equal(child.stdin.writes.length, 4);
  assert.equal(decodeRequest(child, 3), "three");
  child.emitLine('{"request":"three"}\n');

  assert.deepEqual(await Promise.all([first, second, third]), [
    '{"request":"one"}',
    '{"request":"two"}',
    '{"request":"three"}',
  ]);
  assert.equal(children.length, 1);
  assert.equal(child.killCalls, 0);
});

test("persistent PowerShell worker queues requests until ready", async (t) => {
  const { children, worker } = setup();
  t.after(() => worker.close());
  const first = worker.run("one");
  const second = worker.run("two");
  void first.catch(() => {});
  void second.catch(() => {});
  await settle();
  assert.equal(children.length, 1);
  assert.equal(children[0].stdin.writes.length, 1, "only the configuration is sent before ready");
  const child = children[0];
  decodeConfiguration(child);
  child.emitLine(READY);
  assert.equal(child.stdin.writes.length, 2, "the first request is sent once ready");
  assert.equal(decodeRequest(child), "one");
  child.emitLine('{"request":"one"}\n');
  await settle();
  assert.equal(child.stdin.writes.length, 3, "the queued request follows the completed request");
  assert.equal(decodeRequest(child, 2), "two");
  child.emitLine('{"request":"two"}\n');
  assert.deepEqual(await Promise.all([first, second]), ['{"request":"one"}', '{"request":"two"}']);
});

test("persistent PowerShell worker references handles only while a request is active", async (t) => {
  const { children, worker, detached } = await readyWorker();
  t.after(() => worker.close());
  const child = children[0];

  assert.equal(detached, 0, "an active request keeps the helper attached at ready");

  const request = worker.run("two");
  void request.catch(() => {});
  await settle();
  assert.equal(child.refDepth, 1);
  for (const handle of [child.stdin, child.stdout, child.stderr]) assert.equal(handle.refDepth, 1);

  child.emitLine('{"request":"two"}\n');
  assert.equal(await request, '{"request":"two"}');
  assert.equal(child.refDepth, 0);
  for (const handle of [child.stdin, child.stdout, child.stderr]) assert.equal(handle.refDepth, 0);
});

test("persistent PowerShell worker converts an error envelope without killing the helper", async (t) => {
  const { children, worker } = await readyWorker();
  t.after(() => worker.close());
  const child = children[0];

  const failed = worker.run("bad");
  void failed.catch(() => {});
  await settle();
  child.emitLine('{"schemaVersion":1,"ok":false,"error":"permission denied"}\n');
  await assert.rejects(failed, /PowerShell worker failed: permission denied/);
  assert.equal(child.killCalls, 0);
  assert.equal(decodeRequest(child, 2), "bad");

  const recovered = worker.run("good");
  void recovered.catch(() => {});
  await settle();
  assert.equal(children.length, 1);
  assert.equal(decodeRequest(child, 3), "good");
  child.emitLine('{"request":"good"}\n');
  assert.equal(await recovered, '{"request":"good"}');
});

test("persistent PowerShell worker evicts a crashed singleton and rebuilds it on the next request", async (t) => {
  const harness = mockSpawn();
  const registered = persistentWindowsPowerShell("test-persistent-crash", {
    powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    env: ENV,
    scriptPath: RUNTIME_SCRIPT,
    spawnImpl: harness.spawn,
  });
  t.after(() => closeWindowsPowerShellWorkers());
  assert.equal(persistentWindowsPowerShell("test-persistent-crash", {
    env: ENV,
    scriptPath: IDENTITY_SCRIPT,
  }), registered);
  const first = registered.run("one");
  const queued = registered.run("queued");
  void queued.catch(() => {});
  await settle();
  assert.equal(harness.children.length, 1);
  const child = harness.children[0];
  child.emitLine(READY);

  child.stderr.write("helper diagnostic\n");
  child.emit("exit", 7, null);
  await assert.rejects(first, /exited unexpectedly \(7\): helper diagnostic/);
  await assert.rejects(queued, /exited unexpectedly \(7\): helper diagnostic/);
  assert.equal(child.killCalls, 1);

  const rebuilt = setup();
  t.after(() => rebuilt.worker.close());
  const replacement = persistentWindowsPowerShell("test-persistent-crash", {
    powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    env: ENV,
    scriptPath: RUNTIME_SCRIPT,
    spawnImpl: rebuilt.spawn,
  });
  assert.notEqual(replacement, registered);
  assert.equal(persistentWindowsPowerShell("test-persistent-crash", {
    env: ENV,
    scriptPath: IDENTITY_SCRIPT,
  }), replacement);
  const next = replacement.run("next");
  await settle();
  assert.equal(rebuilt.children.length, 1);
  assert.equal(decodeConfiguration(rebuilt.children[0]).scriptPath, RUNTIME_SCRIPT);
  rebuilt.children[0].emitLine(READY);
  assert.equal(rebuilt.children[0].stdin.writes.length, 2);
  rebuilt.children[0].emitLine('{"request":"next"}\n');
  assert.equal(await next, '{"request":"next"}');
});

test("persistent PowerShell worker times out initialization and active requests", async (t) => {
  const initialization = setup({ timeoutMs: 20 });
  const neverReady = initialization.worker.run("one");
  void neverReady.catch(() => {});
  await settle();
  await assert.rejects(neverReady, /initialization timed out|timed out after 20ms/);
  assert.equal(initialization.children[0].killCalls, 1);
  await initialization.worker.close();

  const active = setup({ timeoutMs: 20 });
  t.after(() => active.worker.close());
  const pending = active.worker.run("one");
  await settle();
  active.children[0].emitLine(READY);
  await assert.rejects(pending, /timed out after 20ms/);
  assert.equal(active.children[0].killCalls, 1);
});

test("persistent PowerShell worker bounds accumulated stdout and fails on invalid output", async (t) => {
  const oversized = setup();
  t.after(() => oversized.worker.close());
  const tooLarge = oversized.worker.run("one");
  await settle();
  oversized.children[0].emitLine(READY);
  oversized.children[0].stdout.write("x".repeat(512 * 1024 + 1));
  await assert.rejects(tooLarge, /output exceeds the bound/);
  assert.equal(oversized.children[0].killCalls, 1);

  for (const line of ["not json\n"]) {
    const invalid = setup();
    t.after(() => invalid.worker.close());
    const pending = invalid.worker.run("one");
    void pending.catch(() => {});
    await settle();
    invalid.children[0].emitLine(READY);
    await settle();
    invalid.children[0].stdout.write(line);
    await assert.rejects(pending, /invalid JSON|unsolicited result/);
    assert.equal(invalid.children[0].killCalls, 1);
  }

  const duplicate = setup();
  t.after(() => duplicate.worker.close());
  const duplicateReady = duplicate.worker.run("one");
  void duplicateReady.catch(() => {});
  await settle();
  duplicate.children[0].emitLine(READY);
  await settle();
  duplicate.children[0].emitLine(READY);
  await assert.rejects(duplicateReady, /duplicate ready/);
  assert.equal(duplicate.children[0].killCalls, 1);

  const unsolicited = setup();
  t.after(() => unsolicited.worker.close());
  const completed = unsolicited.worker.run("one");
  await settle();
  const child = unsolicited.children[0];
  child.emitLine(READY);
  assert.equal(child.stdin.writes.length, 2, "ready dispatches the first request");
  unsolicited.children[0].emitLine('{"request":"one"}\n');
  assert.equal(await completed, '{"request":"one"}');
  unsolicited.children[0].emitLine('{"request":"extra"}\n');
  await settle();
  assert.equal(unsolicited.children[0].killCalls, 1);
  assert.equal(unsolicited.children[0].stdin.writes.length, 2, "a closed helper never accepts another request");
  await unsolicited.worker.close();
  await assert.rejects(unsolicited.worker.run("later"), /worker is closed/);
});

test("persistent PowerShell worker rejects invalid script paths and input before spawning", async (t) => {
  let spawnCalls = 0;
  const spawnImpl = () => {
    spawnCalls += 1;
    throw new Error("invalid script paths must be rejected before spawn");
  };
  const powershellPath = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  for (const scriptPath of [
    "",
    null,
    WORKER_SCRIPT,
    RUNTIME_SCRIPT.replaceAll("\\", "/"),
    RUNTIME_SCRIPT + "\\",
    "C:\\Repo\\scripts\\windows\\lib\\..\\lib\\windows-runtime-probe.ps1",
    "\\windows-runtime-probe.ps1",
    "windows-runtime-probe.ps1",
    "\\\\server\\share\\windows-runtime-probe.ps1",
    "C:\\Repo\\windows-runtime-probe.ps1 ",
    "C:\\Repo\\windows-runtime-probe.ps1\n",
  ]) {
    assert.throws(() => createPersistentPowerShell({
      powershellPath, env: ENV, scriptPath, spawnImpl,
    }), /scriptPath|script path|Windows path|script|probe/i, JSON.stringify(scriptPath));
  }
  assert.equal(spawnCalls, 0, "rejected paths never start a helper");
  for (const scriptPath of [RUNTIME_SCRIPT, RUNTIME_SCRIPT.toLowerCase(), RUNTIME_SCRIPT.toUpperCase()]) {
    assert.doesNotThrow(() => createPersistentPowerShell({
      powershellPath, env: ENV, scriptPath, spawnImpl,
    }));
  }
  for (const options of [
    { powershellPath: "" },
    { env: null },
  ]) {
    assert.throws(() => createPersistentPowerShell({
      powershellPath: "powershell.exe",
      env: ENV,
      scriptPath: RUNTIME_SCRIPT,
      ...options,
    }));
  }
  assert.throws(() => persistentWindowsPowerShell("", { scriptPath: RUNTIME_SCRIPT }));

  const { children, worker } = setup();
  await worker.close();
  for (const value of [null, 1, {}, "", "a".repeat(128 * 1024 + 1), "line\nbreak", "line\rbreak"]) {
    assert.throws(() => worker.run(value));
  }
  assert.equal(children.length, 0);

  const queued = setup();
  t.after(() => queued.worker.close());
  const requests = Array.from({ length: 65 }, (_, index) => queued.worker.run(String(index)));
  for (const request of requests) void request.catch(() => {});
  await assert.rejects(requests[64], /too many queued requests/);
  await queued.worker.close();
});

test("persistent PowerShell worker close terminates only its helper and pending request", async (t) => {
  const { children, worker } = await readyWorker();
  const child = children[0];
  const application = new EventEmitter();
  application.pid = 4321;
  application.killCalls = 0;
  application.kill = () => { application.killCalls += 1; };
  child.application = application;

  const pending = worker.run("slow");
  await settle();
  await worker.close();
  await assert.rejects(pending, /worker was closed/);
  assert.equal(child.killCalls, 1);
  assert.equal(child.killed, true);
  assert.equal(application.killCalls, 0, "closing the helper must not kill an application it launched");
  await assert.rejects(worker.run("later"), /worker is closed/);
  assert.equal(children.length, 1);

  const replacement = persistentWindowsPowerShell("test-persistent-close", {
    powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    env: ENV,
    scriptPath: RUNTIME_SCRIPT,
    spawnImpl: () => child,
  });
  t.after(() => closeWindowsPowerShellWorkers());
  await closeWindowsPowerShellWorkers();
  await assert.rejects(replacement.run("later"), /worker is closed/);
});

test("workers recreated after global close still clean up their helpers on the next close", async () => {
  await closeWindowsPowerShellWorkers();
  const first = mockSpawn();
  const firstWorker = persistentWindowsPowerShell("test-persistent-recreated", {
    powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    env: ENV,
    scriptPath: RUNTIME_SCRIPT,
    spawnImpl: first.spawn,
  });
  const firstPending = firstWorker.run("one");
  void firstPending.catch(() => {});
  await settle();
  first.children[0].emitLine(READY);
  first.children[0].emitLine('{"request":"one"}\n');
  assert.equal(await firstPending, '{"request":"one"}');
  await closeWindowsPowerShellWorkers();
  assert.equal(first.children[0].killCalls, 1, "the first registry generation is closed");

  const second = mockSpawn();
  const secondWorker = persistentWindowsPowerShell("test-persistent-recreated", {
    powershellPath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    env: ENV,
    scriptPath: RUNTIME_SCRIPT,
    spawnImpl: second.spawn,
  });
  assert.notEqual(secondWorker, firstWorker);
  const secondPending = secondWorker.run("two");
  void secondPending.catch(() => {});
  await settle();
  second.children[0].emitLine(READY);
  second.children[0].emitLine('{"request":"two"}\n');
  assert.equal(await secondPending, '{"request":"two"}');

  await closeWindowsPowerShellWorkers();
  assert.equal(second.children[0].killCalls, 1, "the recreated worker is still registered for cleanup");
  await assert.rejects(secondWorker.run("later"), /worker is closed/);
});
