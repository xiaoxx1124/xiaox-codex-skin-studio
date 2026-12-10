import assert from "node:assert/strict";
import { lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

// The Windows security adapter is replaced only by this isolated filesystem test.
if (process.platform === "win32") process.env.NODE_ENV = "test";

import { acquireOperationLock } from "../src/operation-lock.mjs";

const identity = { pid: 31_002, startedAt: "2026-07-17T00:01:00.000Z" };

function fakeWindowsSecurity() {
  return {
    async protectDirectory() {},
    async protectFile() {},
    async migrateDirectory() {},
    async migrateFile() {},
    async verifyDirectory() {},
    async verifyFile() {},
  };
}

async function fixture(t, label) {
  const root = await realpath(await mkdtemp(join(tmpdir(), `xiaox-${label}-`)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stateRoot = join(root, "state");
  return { lockPath: join(stateRoot, "operation.lock"), stateRoot };
}

test("Windows operation lock retries transient directory-sharing errors on release", async (t) => {
  if (process.platform !== "win32") return t.skip("requires Windows path and rename semantics");
  const { lockPath, stateRoot } = await fixture(t, "lock-release-retry");
  let attempts = 0;
  const lease = await acquireOperationLock({
    lockPath,
    stateRoot,
    operation: "restore",
    identity,
    platform: "win32",
    windowsSecurity: fakeWindowsSecurity(),
    testHooks: {
      "before-windows-release-rename": async () => {
        attempts += 1;
        if (attempts < 3) {
          const error = new Error("temporary Windows directory sharing violation");
          error.code = "EPERM";
          throw error;
        }
      },
    },
  });

  assert.equal(await lease.release(), true);
  assert.equal(attempts, 3);
  assert.deepEqual(await readdir(stateRoot), []);
});

test("Windows release bounds persistent sharing retries and keeps ownership recoverable", async (t) => {
  if (process.platform !== "win32") return t.skip("requires Windows path and rename semantics");
  const { lockPath, stateRoot } = await fixture(t, "lock-release-exhausted");
  let attempts = 0;
  let rejectRename = true;
  const lease = await acquireOperationLock({
    lockPath,
    stateRoot,
    operation: "restore",
    identity,
    platform: "win32",
    windowsSecurity: fakeWindowsSecurity(),
    testHooks: {
      "before-windows-release-rename": async () => {
        attempts += 1;
        if (rejectRename) {
          const error = new Error("persistent Windows directory sharing violation");
          error.code = "EBUSY";
          throw error;
        }
      },
    },
  });

  await assert.rejects(lease.release(), (error) => error.code === "LOCK_RELEASE_FAILED");
  assert.equal(attempts, 4);
  assert.equal((await lstat(lockPath)).isDirectory(), true, "failed release must retain the lock owner");
  rejectRename = false;
  assert.equal(await lease.release(), true, "the same lease can finish after the transient blocker clears");
  assert.deepEqual(await readdir(stateRoot), []);
});
