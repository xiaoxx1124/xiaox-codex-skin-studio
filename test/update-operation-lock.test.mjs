import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdateTransactionRunner } from "../src/update-operation-lock.mjs";

test("update transactions use a separate process-identified lease for each scope", async (t) => {
  const stateRoot = await realpath(await mkdtemp(join(tmpdir(), "heige-update-lock-")));
  t.after(() => rm(stateRoot, { recursive: true, force: true }));
  const calls = [];
  const identify = async (pid) => ({ pid, executablePath: process.execPath, startedAt: "verified-start" });
  const run = createUpdateTransactionRunner({ stateRoot, platform: "win32", security: { protectDirectory: async () => {}, verifyDirectory: async () => {} }, identify,
    runLocked: async (options, action) => { calls.push(options); return action(); },
  });
  assert.equal(await run("installation", async () => 42), 42);
  await run("policy", async () => {});
  assert.equal(calls[0].lockPath, join(stateRoot, "update-operations", "installation", "operation.lock"));
  assert.equal(calls[1].lockPath, join(stateRoot, "update-operations", "policy", "operation.lock"));
  assert.equal(calls[0].identity.startedAt, "verified-start");
  assert.notEqual(calls[0].lockPath, join(stateRoot, "operation.lock"));
  await assert.rejects(run("../../outside", async () => assert.fail("invalid scope")));
});

test("update transactions refuse symlinked roots before claiming ownership", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "heige-update-symlink-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const linked = join(root, "linked");
  await symlink(root, linked, process.platform === "win32" ? "junction" : "dir");
  const run = createUpdateTransactionRunner({ stateRoot: linked, runLocked: async () => assert.fail("unsafe path reached lease") });
  await assert.rejects(run("policy", async () => {}), /不安全/);
});
