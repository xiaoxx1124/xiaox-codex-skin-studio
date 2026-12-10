import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "node:path";
import test from "node:test";

import {
  assertWindowsBackgroundRequest,
  protectWindowsBackgroundState,
  readWindowsBackgroundIdentity,
  runWindowsBackgroundEntry,
  WINDOWS_PRODUCTION_TASK,
  WINDOWS_TEST_TASK,
  writeWindowsBackgroundIdentity,
} from "../src/windows-background.mjs";

const taskName = "HeiGe Codex Skin Studio Test 123e4567-e89b-42d3-a456-426614174000";

async function fixtureState(t) {
  const parent = await realpath(tmpdir());
  const stateDirectory = await realpath(await mkdtemp(join(parent, "xiaox-background-")));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  return stateDirectory;
}

function memorySecurity(events = []) {
  return {
    async protectDirectory(path) { events.push(["directory", path]); },
    async protectFile(path) { events.push(["file", path]); },
  };
}

function inputFor(stateDirectory, overrides = {}) {
  return {
    background: true,
    platform: "win32",
    taskName,
    stateDirectory,
    port: 9341,
    paths: { stateRoot: stateDirectory },
    roots: { themes: stateDirectory },
    deps: { product: "codex" },
    ...overrides,
  };
}

function identityFixture(stateDirectory, overrides = {}) {
  return writeWindowsBackgroundIdentity({
    taskName,
    stateDirectory,
    appIdentityToken: "canonical_identity-token",
    decodeIdentity: () => ({ kind: "Win32" }),
    ...overrides,
  });
}

test("Windows background request scope accepts only exact task and matching state", async (t) => {
  const stateDirectory = await fixtureState(t);
  const env = { APPDATA: stateDirectory };
  assert.deepEqual(assertWindowsBackgroundRequest({ taskName, stateDirectory: join(stateDirectory, "isolated"), env }),
    { taskName, stateDirectory: join(stateDirectory, "isolated") });
  assert.throws(() => assertWindowsBackgroundRequest({ taskName: "HeiGe Codex Skin Studio Controller ", stateDirectory, env }), /not allowed/);
  assert.throws(() => assertWindowsBackgroundRequest({ taskName, stateDirectory: stateDirectory + "\\..\\escape", env }), /canonical/);
  assert.throws(() => assertWindowsBackgroundRequest({ taskName, stateDirectory: join(stateDirectory, "HeiGeCodexSkinStudio"), env }), /production state/);
  assert.throws(() => assertWindowsBackgroundRequest({
    taskName: WINDOWS_PRODUCTION_TASK,
    stateDirectory: join(stateDirectory, "foreign"),
    env,
  }), /default state/);
  assert.match(taskName, WINDOWS_TEST_TASK);
});

test("identity binding is canonical, scoped to its task, and rejects inherited conflicts", async (t) => {
  const stateDirectory = await fixtureState(t);
  const security = memorySecurity();
  const path = await identityFixture(stateDirectory, { security });
  assert.equal(path, join(stateDirectory, "controller-identity.json"));
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    schemaVersion: 1,
    taskName,
    appIdentityToken: "canonical_identity-token",
  });
  assert.deepEqual(await readWindowsBackgroundIdentity({
    stateDirectory, security, decodeIdentity: () => ({}), env: { HEIGE_WINDOWS_APP_IDENTITY: "canonical_identity-token" },
  }), { schemaVersion: 1, taskName, appIdentityToken: "canonical_identity-token" });
  await assert.rejects(readWindowsBackgroundIdentity({
    stateDirectory, decodeIdentity: () => ({}), env: { HEIGE_WINDOWS_APP_IDENTITY: "foreign-token" },
  }), /conflicts with the inherited/);
  await assert.rejects(writeWindowsBackgroundIdentity({
    taskName, stateDirectory, appIdentityToken: "foreign-token", decodeIdentity: () => ({}),
  }), /conflicts with the existing/);
  const canonical = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, JSON.stringify(canonical, null, 2), "utf8");
  await assert.rejects(readWindowsBackgroundIdentity({ stateDirectory, decodeIdentity: () => ({}) }), /canonical JSON/);
});

test("source identity binds a canonical regular Windows executable without accepting injected Node arguments", async (t) => {
  const stateDirectory = await fixtureState(t);
  const nodePath = resolve(process.execPath);
  const security = memorySecurity();
  const path = await identityFixture(stateDirectory, { security, nodePath });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    schemaVersion: 2,
    taskName,
    appIdentityToken: "canonical_identity-token",
    nodePath,
  });
  assert.deepEqual(await readWindowsBackgroundIdentity({
    stateDirectory, security, decodeIdentity: () => ({}), env: {},
  }), { schemaVersion: 2, taskName, appIdentityToken: "canonical_identity-token", nodePath });
  await assert.rejects(writeWindowsBackgroundIdentity({
    taskName, stateDirectory, appIdentityToken: "canonical_identity-token", nodePath: `${nodePath} --inspect`,
    decodeIdentity: () => ({}),
  }), /canonical/);
});

test("matching version 1 identity migrates atomically to the bound Node identity", async (t) => {
  const stateDirectory = await fixtureState(t);
  const path = join(stateDirectory, "controller-identity.json");
  const nodePath = resolve(process.execPath);
  const legacy = { schemaVersion: 1, taskName, appIdentityToken: "canonical_identity-token" };
  await writeFile(path, JSON.stringify(legacy), "utf8");
  const events = [];
  const security = memorySecurity(events);

  assert.equal(await writeWindowsBackgroundIdentity({
    taskName,
    stateDirectory,
    appIdentityToken: "canonical_identity-token",
    nodePath,
    decodeIdentity: () => ({}),
    security,
  }), path);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    schemaVersion: 2,
    taskName,
    appIdentityToken: "canonical_identity-token",
    nodePath,
  });
  assert.deepEqual(events.map(([kind]) => kind), ["file", "file"]);
  assert.equal(events[1][1], path);
});

test("version 1 identity migration refuses a different app binding without changing the file", async (t) => {
  const stateDirectory = await fixtureState(t);
  const path = join(stateDirectory, "controller-identity.json");
  const legacy = { schemaVersion: 1, taskName, appIdentityToken: "canonical_identity-token" };
  const encoded = JSON.stringify(legacy);
  await writeFile(path, encoded, "utf8");

  await assert.rejects(writeWindowsBackgroundIdentity({
    taskName,
    stateDirectory,
    appIdentityToken: `${legacy.appIdentityToken}x`,
    nodePath: resolve(process.execPath),
    decodeIdentity: () => ({}),
  }), /conflicts with the existing/);
  assert.equal(await readFile(path, "utf8"), encoded);
});

test("version 2 identity atomically follows the newly packaged Node runtime", async (t) => {
  const stateDirectory = await fixtureState(t);
  const path = await identityFixture(stateDirectory, { nodePath: resolve(process.execPath) });
  const replacementNode = join(stateDirectory, "next-node.exe");
  await writeFile(replacementNode, Buffer.from([0x4d, 0x5a, 0x00, 0x00]));
  const events = [];

  assert.equal(await writeWindowsBackgroundIdentity({
    taskName,
    stateDirectory,
    appIdentityToken: "canonical_identity-token",
    nodePath: replacementNode,
    decodeIdentity: () => ({}),
    security: memorySecurity(events),
  }), path);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    schemaVersion: 2,
    taskName,
    appIdentityToken: "canonical_identity-token",
    nodePath: replacementNode,
  });
  assert.deepEqual(events.map(([kind]) => kind), ["file", "file"]);
  assert.equal(events[1][1], path);
});

test("version 2 identity rebinds when the previous payload no longer exists", async (t) => {
  const stateDirectory = await fixtureState(t);
  const oldNode = join(stateDirectory, "old-node.exe");
  await writeFile(oldNode, Buffer.from([0x4d, 0x5a, 0x00, 0x00]));
  const path = await identityFixture(stateDirectory, { nodePath: oldNode });
  const previous = JSON.parse(await readFile(path, "utf8"));
  await rm(oldNode);
  await assert.rejects(lstat(oldNode), { code: "ENOENT" });

  await writeWindowsBackgroundIdentity({
    taskName,
    stateDirectory,
    appIdentityToken: previous.appIdentityToken,
    nodePath: resolve(process.execPath),
    decodeIdentity: () => ({}),
  });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    ...previous,
    nodePath: resolve(process.execPath),
  });
});

test("version 2 identity rejects unknown fields, noncanonical paths, and invalid Node executables", async (t) => {
  const stateDirectory = await fixtureState(t);
  const path = join(stateDirectory, "controller-identity.json");
  const nodePath = resolve(process.execPath);
  const base = { schemaVersion: 2, taskName, appIdentityToken: "canonical_identity-token", nodePath };
  for (const document of [
    { ...base, nodeArgument: "--inspect" },
    { ...base, nodePath: `${stateDirectory}\\..\\node.exe` },
  ]) {
    await writeFile(path, JSON.stringify(document), "utf8");
    await assert.rejects(readWindowsBackgroundIdentity({ stateDirectory, decodeIdentity: () => ({}), env: {} }),
      /canonical|schema|existing regular/);
  }
  const notExecutable = join(stateDirectory, "not-node.exe");
  await writeFile(notExecutable, "plain text", "utf8");
  await writeFile(path, JSON.stringify({ ...base, nodePath: notExecutable }), "utf8");
  await assert.rejects(writeWindowsBackgroundIdentity({
    taskName, stateDirectory, appIdentityToken: "canonical_identity-token", nodePath: notExecutable,
    decodeIdentity: () => ({}),
  }), /Windows executable/);
});

test("state protection visits every real child and refuses reparse points", async (t) => {
  const stateDirectory = await fixtureState(t);
  const child = join(stateDirectory, "child");
  await mkdir(child);
  await writeFile(join(stateDirectory, "state.json"), "{}");
  await writeFile(join(child, "session.json"), "{}");
  const events = [];
  await protectWindowsBackgroundState({ stateDirectory, security: memorySecurity(events) });
  assert.deepEqual(events.map(([kind, path]) => [kind, path]), [
    ["directory", stateDirectory],
    ["file", join(stateDirectory, "state.json")],
    ["directory", child],
    ["file", join(child, "session.json")],
  ]);
  const link = join(stateDirectory, "unsafe-link");
  await symlink(child, link, "junction").catch(() => {});
  let linked = false;
  try { linked = (await lstat(link)).isSymbolicLink(); } catch {}
  if (linked) await assert.rejects(protectWindowsBackgroundState({ stateDirectory, security: memorySecurity() }), /reparse point/);
});

test("direct background entry preserves identity for controller creation and restores the process environment", async (t) => {
  const stateDirectory = await fixtureState(t);
  await identityFixture(stateDirectory);
  const events = [];
  const env = { APPDATA: stateDirectory, HEIGE_SKIN_NO_RESTART: "0" };
  const controller = { id: "fixture-controller" };
  const result = await runWindowsBackgroundEntry(inputFor(stateDirectory), {
    env,
    decodeIdentity: () => ({}),
    security: memorySecurity(),
    productionController: async (input) => {
      assert.equal(env.HEIGE_SKIN_NO_RESTART, "1");
      assert.equal(env.HEIGE_WINDOWS_APP_IDENTITY, "canonical_identity-token");
      assert.equal(input.taskName, taskName);
      assert.equal(input.background, true);
      assert.equal(input.paths.stateRoot, stateDirectory);
      events.push("create");
      return controller;
    },
    runController: async (received, options) => {
      assert.equal(received, controller);
      assert.equal(env.HEIGE_WINDOWS_APP_IDENTITY, undefined);
      assert.deepEqual(options, {
        once: false,
        backgroundRuntime: { platform: "win32", backgroundIdentity: taskName },
      });
      events.push("run");
      return { action: "idle", persistenceEnabled: true };
    },
  });
  assert.equal(result.action, "idle");
  assert.deepEqual(events, ["create", "run"]);
});

test("unregister cleanup runs only after runControllerProcess returns its terminal result", async (t) => {
  const stateDirectory = await fixtureState(t);
  await identityFixture(stateDirectory);
  const events = [];
  const result = await runWindowsBackgroundEntry(inputFor(stateDirectory), {
    env: { APPDATA: stateDirectory },
    decodeIdentity: () => ({}),
    security: memorySecurity(),
    productionController: async () => ({ id: "controller" }),
    runController: async () => {
      events.push("handshake-and-stop");
      return { action: "unregister", persistenceEnabled: false };
    },
    removeTask: async ({ taskName: observed }) => {
      assert.equal(observed, taskName);
      events.push("remove-task");
    },
  });
  assert.equal(result.action, "unregister");
  assert.deepEqual(events, ["handshake-and-stop", "remove-task"]);
});

test("missing CLI removes the exact task without spawning PowerShell or probing identity", async (t) => {
  const stateDirectory = await fixtureState(t);
  const events = [];
  const result = await runWindowsBackgroundEntry(inputFor(stateDirectory), {
    repositoryRoot: join(stateDirectory, "missing-install"),
    env: { APPDATA: stateDirectory },
    security: memorySecurity(),
    protectState: async () => { throw new Error("must not protect state"); },
    productionController: async () => { throw new Error("must not create controller"); },
    runController: async () => { throw new Error("must not run controller"); },
    removeTask: async ({ taskName: observed, spawnImpl }) => {
      assert.equal(observed, taskName);
      assert.equal(typeof spawnImpl, "function");
      events.push("remove");
      return { deleted: true };
    },
  });
  assert.equal(result.action, "unregister");
  assert.equal(result.selfRemoved, true);
  assert.deepEqual(events, ["remove"]);
});

test("identity mismatch fails before creating a controller", async (t) => {
  const stateDirectory = await fixtureState(t);
  await writeWindowsBackgroundIdentity({
    taskName, stateDirectory, appIdentityToken: "canonical_identity-token", decodeIdentity: () => ({}),
  });
  await assert.rejects(runWindowsBackgroundEntry(inputFor(stateDirectory, {
    taskName: "HeiGe Codex Skin Studio Test 223e4567-e89b-42d3-a456-426614174000",
  }), {
    env: { APPDATA: stateDirectory },
    decodeIdentity: () => ({}),
    security: memorySecurity(),
    productionController: async () => { throw new Error("must not create controller"); },
    runController: async () => { throw new Error("must not run controller"); },
  }), /identity task does not match/);
});

test("task deletion uses hidden shell-free schtasks with the exact task name", async () => {
  const stateDirectory = await fixtureState({ after() {} });
  await rm(stateDirectory, { recursive: true, force: true });
  const child = new EventEmitter();
  child.pid = 4321;
  let observed;
  const spawnImpl = (file, args, options) => {
    observed = { file, args, options };
    queueMicrotask(() => child.emit("exit", 0, null));
    return child;
  };
  await runWindowsBackgroundEntry(inputFor(stateDirectory), {
    repositoryRoot: join(stateDirectory, "missing-install"),
    env: { APPDATA: stateDirectory, SystemRoot: process.env.SystemRoot ?? "C:\\Windows" },
    spawnImpl,
    security: memorySecurity(),
    protectState: async () => {},
    productionController: async () => { throw new Error("must not create controller"); },
    runController: async () => { throw new Error("must not run controller"); },
  });
  assert.equal(observed.file, join(process.env.SystemRoot ?? "C:\\Windows", "System32", "schtasks.exe"));
  assert.deepEqual(observed.args, ["/Delete", "/TN", taskName, "/F"]);
  assert.equal(observed.options.shell, false);
  assert.equal(observed.options.windowsHide, true);
  assert.deepEqual(observed.options.stdio, ["ignore", "ignore", "pipe"]);
  assert.equal(observed.options.env.HEIGE_SKIN_NO_RESTART, "1");
});

test("task deletion treats only an explicit missing-task diagnostic as already removed", async () => {
  const stateDirectory = await fixtureState({ after() {} });
  await rm(stateDirectory, { recursive: true, force: true });
  const child = new EventEmitter();
  child.pid = 4322;
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  const spawnImpl = () => {
    queueMicrotask(() => {
      child.stderr.emit("data", "ERROR: The system cannot find the file specified.");
      child.emit("exit", 1, null);
    });
    return child;
  };
  const result = await runWindowsBackgroundEntry(inputFor(stateDirectory), {
    repositoryRoot: join(stateDirectory, "missing-install"),
    env: { APPDATA: stateDirectory, SystemRoot: process.env.SystemRoot ?? "C:\\Windows" },
    spawnImpl,
    security: memorySecurity(),
    protectState: async () => {},
    productionController: async () => { throw new Error("must not create controller"); },
    runController: async () => { throw new Error("must not run controller"); },
  });
  assert.equal(result.selfRemoved, true);
});

test("task deletion rejects permission failures with stderr and never reports self removal", async () => {
  const stateDirectory = await fixtureState({ after() {} });
  await rm(stateDirectory, { recursive: true, force: true });
  const child = new EventEmitter();
  child.pid = 4323;
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  const spawnImpl = () => {
    queueMicrotask(() => {
      child.stderr.emit("data", "ERROR: Access is denied.");
      child.emit("exit", 1, null);
    });
    return child;
  };
  await assert.rejects(
    runWindowsBackgroundEntry(inputFor(stateDirectory), {
      repositoryRoot: join(stateDirectory, "missing-install"),
      env: { APPDATA: stateDirectory, SystemRoot: process.env.SystemRoot ?? "C:\\Windows" },
      spawnImpl,
      security: memorySecurity(),
      protectState: async () => {},
      productionController: async () => { throw new Error("must not create controller"); },
      runController: async () => { throw new Error("must not run controller"); },
    }),
    (error) => {
      assert.match(error.message, /Windows scheduled task cleanup failed with exit code 1/);
      assert.equal(error.exitCode, 1);
      assert.match(error.stderr, /Access is denied/);
      return true;
    },
  );
});
