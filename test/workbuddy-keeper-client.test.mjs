import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { acquireOperationLock } from "../src/operation-lock.mjs";
import { readProcessIdentity } from "../src/process-identity.mjs";

import {
  clearWorkBuddyKeeperFailure,
  clearWorkBuddyKeeperFiles,
  readWorkBuddyKeeperJson,
  stopWorkBuddyKeeper,
  validateWorkBuddyKeeperLock,
  validateWorkBuddyKeeperFailure,
  validateWorkBuddyKeeperReady,
  validateWorkBuddyKeeperRecord,
  workBuddyKeeperPaths,
  writeWorkBuddyKeeperFailure,
  writeWorkBuddyKeeperReady,
  writeWorkBuddyKeeperRecord,
} from "../src/workbuddy-keeper-client.mjs";

const NONCE = "a".repeat(43);
const STARTED_AT = "2026-11-23T08:00:00.0000000Z";
const KEEPER_PATH = "C:\\Xiaox\\payload\\src\\workbuddy-keeper.mjs";
const NODE_PATH = "C:\\Xiaox\\payload\\runtime\\node.exe";

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const temporary = await realpath(await mkdtemp(join(parent, "xiaox-keeper-client-")));
  const stateRoot = join(temporary, "HeiGeCodexSkinStudio-workbuddy");
  await mkdir(stateRoot, { mode: 0o700 });
  t.after(async () => {
    assert.equal(dirname(temporary).toLowerCase(), parent.toLowerCase());
    await rm(temporary, { recursive: true, force: true });
  });
  return { stateRoot, paths: workBuddyKeeperPaths(stateRoot) };
}

test("keeper cleanup releases only its own lock and preserves a foreign marker", {
  skip: process.platform !== "win32",
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  const lock = (nonce) => JSON.stringify({ schemaVersion: 1, pid: process.pid, nonce });
  await writeFile(paths.lockPath, lock(NONCE), { flag: "wx" });
  await clearWorkBuddyKeeperFiles(stateRoot, { nonce: NONCE });
  await assert.rejects(lstat(paths.lockPath), { code: "ENOENT" });

  const foreignNonce = "b".repeat(43);
  await writeFile(paths.lockPath, lock(foreignNonce), { flag: "wx" });
  await clearWorkBuddyKeeperFiles(stateRoot, { nonce: NONCE });
  assert.equal((await lstat(paths.lockPath)).isFile(), true);
  await clearWorkBuddyKeeperFiles(stateRoot, { nonce: foreignNonce });
  await assert.rejects(lstat(paths.lockPath), { code: "ENOENT" });
});

test("keeper cleanup keeps a newer startup lock when a stale record has the cleanup nonce", {
  skip: process.platform !== "win32",
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  const foreignNonce = "b".repeat(43);
  await writeWorkBuddyKeeperRecord({
    stateRoot,
    pid: 42_424,
    revision: 2,
    nonce: NONCE,
    keeperPath: KEEPER_PATH,
    nodePath: NODE_PATH,
    startedAt: STARTED_AT,
  });
  await writeFile(paths.lockPath, JSON.stringify({
    schemaVersion: 2,
    pid: process.pid,
    nonce: foreignNonce,
    startedAt: STARTED_AT,
  }), { flag: "wx" });

  await clearWorkBuddyKeeperFiles(stateRoot, { nonce: NONCE });
  assert.equal((await lstat(paths.recordPath)).isFile(), true);
  assert.equal((await lstat(paths.lockPath)).isFile(), true);
});

test("keeper failure diagnostics are bounded, validated and independently clearable", {
  skip: process.platform !== "win32",
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  const written = await writeWorkBuddyKeeperFailure({
    stateRoot,
    revision: 7,
    nonce: NONCE,
    message: "startup failed\r\ncontrol characters\u0000",
  });
  assert.equal(written.message, "startup failed control characters");
  assert.deepEqual(await readWorkBuddyKeeperJson(paths.errorPath, validateWorkBuddyKeeperFailure), written);
  const persisted = JSON.parse(await readFile(paths.errorPath, "utf8"));
  assert.equal(persisted.message.length <= 500, true);
  await clearWorkBuddyKeeperFailure(stateRoot);
  await assert.rejects(lstat(paths.errorPath), { code: "ENOENT" });
});

test("keeper identity records accept legacy v1 and reject incomplete schema v2", () => {
  const legacy = {
    schemaVersion: 1,
    pid: 41,
    revision: 3,
    nonce: NONCE,
    keeperPath: KEEPER_PATH,
    nodePath: NODE_PATH,
  };
  assert.deepEqual(validateWorkBuddyKeeperRecord(legacy), legacy);
  assert.equal(validateWorkBuddyKeeperLock({ schemaVersion: 1, pid: 41, nonce: NONCE }).schemaVersion, 1);
  assert.equal(validateWorkBuddyKeeperReady({ schemaVersion: 1, pid: 41, revision: 3, nonce: NONCE }).schemaVersion, 1);

  const current = { ...legacy, schemaVersion: 2, startedAt: STARTED_AT };
  assert.deepEqual(validateWorkBuddyKeeperRecord(current), current);
  assert.equal(validateWorkBuddyKeeperLock({
    schemaVersion: 2, pid: 41, nonce: NONCE, startedAt: STARTED_AT,
  }).startedAt, STARTED_AT);
  assert.equal(validateWorkBuddyKeeperReady({
    schemaVersion: 2, pid: 41, revision: 3, nonce: NONCE, startedAt: STARTED_AT,
  }).startedAt, STARTED_AT);

  assert.throws(() => validateWorkBuddyKeeperRecord({ ...current, startedAt: undefined }), /记录无效/);
  assert.throws(() => validateWorkBuddyKeeperLock({
    schemaVersion: 2, pid: 41, nonce: NONCE, startedAt: "not-a-time",
  }), /锁记录无效/);
});

test("keeper stop refuses to terminate a PID with mismatched process identity", {
  skip: process.platform !== "win32",
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  await writeWorkBuddyKeeperRecord({
    stateRoot,
    pid: 42_424,
    revision: 5,
    nonce: NONCE,
    keeperPath: KEEPER_PATH,
    nodePath: NODE_PATH,
    startedAt: STARTED_AT,
  });
  await writeWorkBuddyKeeperReady({
    stateRoot, pid: 42_424, revision: 5, nonce: NONCE, startedAt: STARTED_AT,
  });
  let terminated = false;
  const result = await stopWorkBuddyKeeper({
    stateRoot,
    timeoutMs: 0,
    readIdentityImpl: async () => ({ pid: 42_424, startedAt: "2026-11-23T08:00:01.0000000Z" }),
    terminateImpl: async () => { terminated = true; return { matched: true, killed: true }; },
  });
  assert.equal(terminated, false);
  assert.equal(result.stopped, true);
  assert.equal(result.forced, false);
  await assert.rejects(lstat(paths.recordPath), { code: "ENOENT" });
});

test("keeper stop uses identity-bound termination only after a second identity check", {
  skip: process.platform !== "win32",
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  await writeWorkBuddyKeeperRecord({
    stateRoot,
    pid: 42_424,
    revision: 5,
    nonce: NONCE,
    keeperPath: KEEPER_PATH,
    nodePath: NODE_PATH,
    startedAt: STARTED_AT,
  });
  const identities = [];
  const terminations = [];
  const result = await stopWorkBuddyKeeper({
    stateRoot,
    timeoutMs: 0,
    readIdentityImpl: async (pid) => {
      identities.push(pid);
      return { pid, startedAt: STARTED_AT };
    },
    terminateImpl: async (pid, startedAt) => {
      terminations.push({ pid, startedAt });
      return { matched: true, killed: true };
    },
  });
  assert.deepEqual(identities, [42_424, 42_424]);
  assert.deepEqual(terminations, [{ pid: 42_424, startedAt: STARTED_AT }]);
  assert.equal(result.stopped, true);
  assert.equal(result.forced, true);
  await assert.rejects(lstat(paths.recordPath), { code: "ENOENT" });
});

test("keeper stop observes a startup lock before the full record is committed", {
  skip: process.platform !== "win32",
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  await writeFile(paths.lockPath, JSON.stringify({
    schemaVersion: 2,
    pid: 42_424,
    nonce: NONCE,
    startedAt: STARTED_AT,
  }), { flag: "wx" });
  const identities = [];
  const terminations = [];
  const result = await stopWorkBuddyKeeper({
    stateRoot,
    timeoutMs: 0,
    readIdentityImpl: async (pid) => {
      identities.push(pid);
      return { pid, startedAt: STARTED_AT };
    },
    terminateImpl: async (pid, startedAt) => {
      terminations.push({ pid, startedAt });
      return { matched: true, killed: true };
    },
  });
  assert.deepEqual(identities, [42_424, 42_424]);
  assert.deepEqual(terminations, [{ pid: 42_424, startedAt: STARTED_AT }]);
  assert.equal(result.stopped, true);
  assert.equal(result.forced, true);
  await assert.rejects(lstat(paths.lockPath), { code: "ENOENT" });
  await assert.rejects(lstat(paths.stopPath), { code: "ENOENT" });
});

test("concurrent keeper entries start only one service while the first record is delayed", {
  skip: process.platform !== "win32", timeout: 15_000,
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  const source = await readFile(new URL("../src/workbuddy-keeper.mjs", import.meta.url), "utf8");
  const entryPath = join(dirname(stateRoot), "fixture-keeper.mjs");
  const replacements = new Map([
    ['"./constants.mjs"', JSON.stringify(new URL("../src/constants.mjs", import.meta.url).href)],
    ['"./operation-lock.mjs"', JSON.stringify(new URL("../src/operation-lock.mjs", import.meta.url).href)],
    ['"./process-identity.mjs"', JSON.stringify(new URL("../src/process-identity.mjs", import.meta.url).href)],
    ['"./workbuddy-keeper-client.mjs"', JSON.stringify(new URL("../src/workbuddy-keeper-client.mjs", import.meta.url).href)],
    ['"./windows-workbuddy-skins.mjs"', '"./fixture-service.mjs"'],
  ]);
  let fixtureEntry = source;
  for (const [from, to] of replacements) fixtureEntry = fixtureEntry.replace(from, to);
  await writeFile(entryPath, fixtureEntry);
  await writeFile(join(dirname(stateRoot), "fixture-service.mjs"), `
    import { appendFile, readFile, writeFile } from "node:fs/promises";
    export function createWindowsWorkBuddySkins() {
      return {
        async request() {
          await appendFile(process.env.FIXTURE_STARTED, String(process.pid) + "\\n");
          while (true) {
            try { await readFile(process.env.FIXTURE_GATE, "utf8"); break; }
            catch (error) { if (error.code !== "ENOENT") throw error; }
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          return { state: { mode: "active", persistenceEnabled: true } };
        },
        async runKeeper() { await appendFile(process.env.FIXTURE_KEEPER, String(process.pid) + "\\n"); },
        async close() {},
      };
    }
  `);
  const root = dirname(stateRoot);
  const env = {
    ...process.env,
    APPDATA: root,
    LOCALAPPDATA: root,
    FIXTURE_STARTED: join(root, "started.txt"),
    FIXTURE_KEEPER: join(root, "keeper.txt"),
    FIXTURE_GATE: join(root, "release.txt"),
  };
  const children = new Set();
  t.after(() => { for (const child of children) child.kill(); });
  const start = (nonce) => {
    const child = spawn(process.execPath, [entryPath, stateRoot, "7", nonce], { env, stdio: ["ignore", "ignore", "pipe"] });
    children.add(child);
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exited = once(child, "exit").then(([code, signal]) => {
      children.delete(child);
      assert.equal(code, 0, "keeper fixture stderr: " + stderr);
      assert.equal(signal, null);
    });
    return { child, exited };
  };
  const first = start("a".repeat(43));
  const deadline = Date.now() + 10_000;
  while (true) {
    try { await readFile(env.FIXTURE_STARTED, "utf8"); break; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (Date.now() >= deadline) throw new Error("first keeper fixture did not reach the service");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const second = start("b".repeat(43));
  await second.exited;
  assert.equal((await readFile(env.FIXTURE_STARTED, "utf8")).trim().split(/\r?\n/).length, 1);
  await writeFile(env.FIXTURE_GATE, "release");
  await first.exited;
  assert.equal((await readFile(env.FIXTURE_KEEPER, "utf8")).trim().split(/\r?\n/).length, 1);
  await assert.rejects(lstat(paths.lockPath), { code: "ENOENT" });
});

test("stale keeper owners cannot be claimed twice after simultaneous stale inspection", {
  skip: process.platform !== "win32", timeout: 30_000,
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  const root = dirname(stateRoot);
  const operationLockStateRoot = join(stateRoot, "keeper-operation");
  const operationLockPath = join(operationLockStateRoot, "operation.lock");
  const operationLockUrl = new URL("../src/operation-lock.mjs", import.meta.url).href;
  const processIdentityUrl = new URL("../src/process-identity.mjs", import.meta.url).href;
  const staleReady = join(root, "stale-ready.txt");
  const staleOwnerPath = join(root, "fixture-stale-owner.mjs");
  await writeFile(staleOwnerPath, `
    import { writeFile } from "node:fs/promises";
    import { acquireOperationLock } from ${JSON.stringify(operationLockUrl)};
    import { readProcessIdentity } from ${JSON.stringify(processIdentityUrl)};
    const identity = await readProcessIdentity(process.pid);
    await acquireOperationLock({
      stateRoot: process.argv[2], lockPath: process.argv[3],
      operation: "workbuddy-keeper", identity, platform: "win32", readProcessIdentity,
    });
    await writeFile(process.argv[4], JSON.stringify(identity));
    setInterval(() => {}, 1_000);
  `);
  const staleOwner = spawn(process.execPath, [staleOwnerPath, operationLockStateRoot, operationLockPath, staleReady], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let staleStderr = "";
  staleOwner.stderr.setEncoding("utf8");
  staleOwner.stderr.on("data", (chunk) => { staleStderr += chunk; });
  const deadline = Date.now() + 10_000;
  while (true) {
    try { await readFile(staleReady, "utf8"); break; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (staleOwner.exitCode !== null) throw new Error("stale owner fixture exited: " + staleStderr);
    if (Date.now() >= deadline) throw new Error("stale owner fixture did not acquire its lock");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const staleIdentity = JSON.parse(await readFile(staleReady, "utf8"));
  await writeFile(paths.lockPath, JSON.stringify({
    schemaVersion: 2, pid: staleIdentity.pid, nonce: "s".repeat(43), startedAt: staleIdentity.startedAt,
  }), { flag: "wx" });
  const staleExited = once(staleOwner, "exit");
  staleOwner.kill();
  await staleExited;

  const source = await readFile(new URL("../src/workbuddy-keeper.mjs", import.meta.url), "utf8");
  const entryPath = join(root, "fixture-race-keeper.mjs");
  const replacements = new Map([
    ['"./constants.mjs"', JSON.stringify(new URL("../src/constants.mjs", import.meta.url).href)],
    ['"./operation-lock.mjs"', JSON.stringify(operationLockUrl)],
    ['"./process-identity.mjs"', '"./fixture-race-process-identity.mjs"'],
    ['"./workbuddy-keeper-client.mjs"', JSON.stringify(new URL("../src/workbuddy-keeper-client.mjs", import.meta.url).href)],
    ['"./windows-workbuddy-skins.mjs"', '"./fixture-race-service.mjs"'],
  ]);
  let fixtureEntry = source;
  for (const [from, to] of replacements) fixtureEntry = fixtureEntry.replace(from, to);
  await writeFile(entryPath, fixtureEntry);
  await writeFile(join(root, "fixture-race-process-identity.mjs"), `
    import { appendFile, readFile } from "node:fs/promises";
    import { readProcessIdentity as readRealIdentity } from ${JSON.stringify(processIdentityUrl)};
    let paused = false;
    export async function readProcessIdentity(pid) {
      const identity = await readRealIdentity(pid);
      if (!paused && pid !== process.pid && identity === null && process.env.FIXTURE_STALE_BARRIER) {
        paused = true;
        await appendFile(process.env.FIXTURE_STALE_BARRIER, String(process.pid) + "\\n");
        while (true) {
          const arrivals = await readFile(process.env.FIXTURE_STALE_BARRIER, "utf8");
          if (arrivals.trim().split(/\\r?\\n/).length >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        // Both competitors resume after inspecting the same stale predecessor.
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return identity;
    }
  `);
  await writeFile(join(root, "fixture-race-service.mjs"), `
    import { appendFile, readFile } from "node:fs/promises";
    export function createWindowsWorkBuddySkins() {
      return {
        async request() {
          await appendFile(process.env.FIXTURE_STARTED, String(process.pid) + "\\n");
          while (true) {
            try { await readFile(process.env.FIXTURE_GATE, "utf8"); break; }
            catch (error) { if (error.code !== "ENOENT") throw error; }
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          return { state: { mode: "active", persistenceEnabled: true } };
        },
        async runKeeper() { await appendFile(process.env.FIXTURE_KEEPER, String(process.pid) + "\\n"); },
        async close() {},
      };
    }
  `);
  const env = {
    ...process.env,
    APPDATA: root,
    LOCALAPPDATA: root,
    FIXTURE_STARTED: join(root, "race-started.txt"),
    FIXTURE_KEEPER: join(root, "race-keeper.txt"),
    FIXTURE_GATE: join(root, "race-release.txt"),
    FIXTURE_STALE_BARRIER: join(root, "stale-inspections.txt"),
  };
  const children = new Set();
  t.after(() => { for (const child of children) child.kill(); });
  const start = (nonce) => {
    const child = spawn(process.execPath, [entryPath, stateRoot, "7", nonce], { env, stdio: ["ignore", "ignore", "pipe"] });
    children.add(child);
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exited = once(child, "exit").then(([code, signal]) => {
      children.delete(child);
      assert.equal(code, 0, "keeper race fixture stderr: " + stderr);
      assert.equal(signal, null);
    });
    return { child, exited };
  };
  const first = start("a".repeat(43));
  const second = start("b".repeat(43));
  while (true) {
    try {
      const arrivals = await readFile(env.FIXTURE_STALE_BARRIER, "utf8");
      if (arrivals.trim().split(/\r?\n/).length >= 2) break;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    if (Date.now() >= deadline) throw new Error("competitors did not inspect the same stale owner");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  while (true) {
    try { await readFile(env.FIXTURE_STARTED, "utf8"); break; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (Date.now() >= deadline) throw new Error("no replacement keeper reached the service");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const loser = await Promise.race([
    first.exited.then(() => first),
    second.exited.then(() => second),
  ]);
  const winner = loser === first ? second : first;
  assert.equal((await readFile(env.FIXTURE_STARTED, "utf8")).trim().split(/\r?\n/).length, 1);
  const replacement = JSON.parse(await readFile(paths.lockPath, "utf8"));
  assert.equal(replacement.pid, winner.child.pid);
  const identity = await readProcessIdentity(process.pid);
  await assert.rejects(acquireOperationLock({
    stateRoot: operationLockStateRoot,
    lockPath: operationLockPath,
    operation: "workbuddy-keeper-probe",
    identity,
    platform: "win32",
    readProcessIdentity,
  }), { code: "LOCK_HELD" });
  await writeFile(env.FIXTURE_GATE, "release");
  await winner.exited;
  assert.equal((await readFile(env.FIXTURE_KEEPER, "utf8")).trim().split(/\r?\n/).length, 1);
  await assert.rejects(lstat(paths.lockPath), { code: "ENOENT" });
  await assert.rejects(lstat(operationLockPath), { code: "ENOENT" });
});

test("legacy keeper records never authorize a forced PID kill", {
  skip: process.platform !== "win32",
}, async (t) => {
  const { stateRoot, paths } = await fixture(t);
  await writeFile(paths.recordPath, JSON.stringify({
    schemaVersion: 1,
    pid: process.pid,
    revision: 5,
    nonce: NONCE,
    keeperPath: KEEPER_PATH,
    nodePath: NODE_PATH,
  }), { flag: "wx" });
  let terminated = false;
  const result = await stopWorkBuddyKeeper({
    stateRoot,
    timeoutMs: 0,
    terminateImpl: async () => { terminated = true; return { matched: true, killed: true }; },
  });
  assert.equal(terminated, false);
  assert.equal(result.stopped, false);
  assert.equal(result.identityUnverified, true);
  await assert.rejects(lstat(paths.recordPath), { code: "ENOENT" });
});
