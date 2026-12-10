#!/usr/bin/env node
import { link, lstat, open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveStudioPaths } from "./constants.mjs";
import { acquireOperationLock } from "./operation-lock.mjs";
import { readProcessIdentity } from "./process-identity.mjs";
import { createWindowsWorkBuddySkins } from "./windows-workbuddy-skins.mjs";
import {
  clearWorkBuddyKeeperFiles, validateWorkBuddyKeeperLock,
  workBuddyKeeperPaths, writeWorkBuddyKeeperFailure, writeWorkBuddyKeeperReady, writeWorkBuddyKeeperRecord,
} from "./workbuddy-keeper-client.mjs";

const NONCE = /^[A-Za-z0-9_-]{32,128}$/;
const args = process.argv.slice(2);
if (args.length !== 3) throw new Error("WorkBuddy keeper requires state root, revision and nonce");
const requestedStateRoot = args[0];
const revision = Number(args[1]);
const nonce = args[2];
if (!/^[a-z]:\\/i.test(requestedStateRoot) || win32.normalize(requestedStateRoot) !== requestedStateRoot
  || requestedStateRoot.slice(2).includes(":") || basename(requestedStateRoot) !== "HeiGeCodexSkinStudio-workbuddy") {
  throw new Error("WorkBuddy keeper state root is invalid");
}
if (!Number.isSafeInteger(revision) || revision < 0 || !NONCE.test(nonce)) throw new Error("WorkBuddy keeper identity is invalid");

const env = process.env;
const paths = resolveStudioPaths({ product: "workbuddy", platform: "win32", env });
if (paths.stateRoot.toLowerCase() !== requestedStateRoot.toLowerCase()) throw new Error("WorkBuddy keeper state root does not belong to this user");
const payloadRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nodePath = join(payloadRoot, "runtime", "node.exe");
const keeperPath = fileURLToPath(import.meta.url);
const markerPaths = workBuddyKeeperPaths(paths.stateRoot);
const operationLockStateRoot = join(paths.stateRoot, "keeper-operation");
const operationLockPath = join(operationLockStateRoot, "operation.lock");

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function regularFile(path) {
  let info;
  try { info = await lstat(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > 16 * 1024) return null;
  return info;
}

async function readLockSnapshot() {
  let metadata;
  try { metadata = await lstat(markerPaths.lockPath, { bigint: true }); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size < 1 || metadata.size > 16 * 1024) return null;
  const raw = await readFile(markerPaths.lockPath, "utf8");
  const confirmed = await lstat(markerPaths.lockPath, { bigint: true });
  if (metadata.dev !== confirmed.dev || metadata.ino !== confirmed.ino) return null;
  let value;
  try { value = validateWorkBuddyKeeperLock(JSON.parse(raw)); }
  catch { value = null; }
  return { dev: confirmed.dev, ino: confirmed.ino, raw, value };
}

async function quarantineLock(snapshot) {
  const stalePath = `${markerPaths.lockPath}.${process.pid}.${nonce}.stale`;
  try { await rename(markerPaths.lockPath, stalePath); }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
  const moved = await lstat(stalePath, { bigint: true });
  if (moved.dev === snapshot.dev && moved.ino === snapshot.ino
    && await readFile(stalePath, "utf8") === snapshot.raw) return true;
  // rename won the race, but not for the artifact we inspected. Put that exact
  // replacement back before failing; never unlink a lock we did not claim.
  try {
    await link(stalePath, markerPaths.lockPath);
    await unlink(stalePath);
  } catch (error) {
    if (error.code !== "EEXIST") await rename(stalePath, markerPaths.lockPath).catch(() => {});
  }
  return false;
}

async function acquireMarkerLock(identity) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const temporaryPath = `${markerPaths.lockPath}.${process.pid}.${nonce}.tmp`;
    let handle = null;
    try {
      handle = await open(temporaryPath, "wx", 0o600);
      await handle.writeFile(JSON.stringify({
        schemaVersion: 2, pid: process.pid, nonce, startedAt: identity.startedAt,
      }));
      await handle.close();
      handle = null;
      // Publish a complete lock atomically. A competitor must never observe an
      // empty or partially written lock and mistake its live owner for stale.
      await link(temporaryPath, markerPaths.lockPath);
      const published = await readLockSnapshot();
      if (published?.value?.schemaVersion === 2 && published.value.pid === process.pid
        && published.value.nonce === nonce && published.value.startedAt === identity.startedAt) return;
      throw new Error("WorkBuddy keeper lock changed during publication");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    } finally {
      if (handle !== null) await handle.close().catch(() => {});
      await unlink(temporaryPath).catch(() => {});
    }
    const snapshot = await readLockSnapshot();
    if (snapshot === null) continue;
    const value = snapshot.value;
    if (value?.schemaVersion === 2) {
      const owner = await readProcessIdentity(value.pid).catch(() => null);
      if ((owner?.pid === value.pid && owner?.startedAt === value.startedAt)
        || (owner === null && pidAlive(value.pid))) {
        process.exitCode = 0;
        return "duplicate";
      }
    } else if (value !== null && pidAlive(value.pid)) {
      process.exitCode = 0;
      return "duplicate";
    }
    // Claim the exact stale inode by renaming it aside. If another replacement
    // won first, quarantineLock restores it and this attempt retries.
    if (!await quarantineLock(snapshot)) continue;
    await unlink(`${markerPaths.lockPath}.${process.pid}.${nonce}.stale`);
  }
  throw new Error("WorkBuddy keeper could not acquire its private lock");
}

async function acquireLock(identity) {
  let lease;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      lease = await acquireOperationLock({
        stateRoot: operationLockStateRoot,
        lockPath: operationLockPath,
        operation: "workbuddy-keeper",
        identity,
        platform: "win32",
        readProcessIdentity,
      });
      break;
    } catch (error) {
      if (error?.code === "LOCK_HELD") {
        process.exitCode = 0;
        return "duplicate";
      }
      // A competitor may quarantine the same stale directory between our
      // rename and inode verification. That claim is gone, so retry the full
      // predecessor/quarantine protocol instead of treating it as ownership.
      const transient = ["LOCK_DISAPPEARED", "LOCK_ARTIFACT_CHANGED", "LOCK_MALFORMED"].includes(error?.code)
        || (error?.code === "LOCK_PERMISSIONS" && error.message.includes(".stale."));
      if (!transient || attempt === 3) throw error;
    }
  }
  try {
    const marker = await acquireMarkerLock(identity);
    if (marker === "duplicate") {
      await lease.release();
      return marker;
    }
    return lease;
  } catch (error) {
    await lease.release().catch(() => {});
    throw error;
  }
}

let controller = new AbortController();
let cleanupNonce = nonce;
let operationLease = null;
let failure = null;

async function main() {
  const identity = await readProcessIdentity(process.pid);
  if (identity === null || identity.pid !== process.pid || typeof identity.startedAt !== "string") {
    throw new Error("WorkBuddy keeper could not establish its process identity");
  }
  const lock = await acquireLock(identity);
  if (lock === "duplicate") return;
  operationLease = lock;
  const service = createWindowsWorkBuddySkins({
    payloadRoot,
    paths,
    platform: "win32",
    env,
    keeperMode: true,
  });
  try {
    const initial = await service.request({ action: "skin-status", params: {} });
    if (initial.state.mode !== "active" || initial.state.persistenceEnabled !== true) {
      process.exitCode = 0;
      return;
    }
    await writeWorkBuddyKeeperRecord({
      stateRoot: paths.stateRoot,
      pid: process.pid,
      revision,
      nonce,
      keeperPath,
      nodePath,
      startedAt: identity.startedAt,
    });
    let stopMonitor = null;
    let stopMonitorRunning = false;
    const pollStopMarker = async () => {
      if (stopMonitorRunning || controller.signal.aborted) return;
      stopMonitorRunning = true;
      try {
        const stopInfo = await regularFile(markerPaths.stopPath);
        if (stopInfo !== null) {
          let marker = null;
          try { marker = JSON.parse((await readFile(markerPaths.stopPath)).toString("utf8")); } catch {}
          if (marker?.pid === process.pid || marker?.nonce === nonce) controller.abort();
        }
      } catch {
        controller.abort();
      } finally {
        stopMonitorRunning = false;
        if (!controller.signal.aborted) {
          stopMonitor = setTimeout(() => { void pollStopMarker(); }, 1_000);
          stopMonitor.unref?.();
        }
      }
    };
    stopMonitor = setTimeout(() => { void pollStopMarker(); }, 1_000);
    stopMonitor.unref?.();
    const onSignal = () => controller.abort();
    process.once("SIGTERM", onSignal);
    process.once("SIGINT", onSignal);
    await writeWorkBuddyKeeperReady({
      stateRoot: paths.stateRoot, pid: process.pid, revision, nonce, startedAt: identity.startedAt,
    });
    await service.runKeeper({ signal: controller.signal });
    if (stopMonitor !== null) clearTimeout(stopMonitor);
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGINT", onSignal);
  } finally {
    await service.close();
  }
}

try {
  await main();
} catch (error) {
  failure = error;
} finally {
  if (failure !== null) {
    await writeWorkBuddyKeeperFailure({
      stateRoot: paths.stateRoot,
      revision,
      nonce,
      message: failure?.message ?? String(failure),
    }).catch(() => {});
  }
  await clearWorkBuddyKeeperFiles(paths.stateRoot, { nonce: cleanupNonce }).catch(() => {});
  if (operationLease !== null) {
    await operationLease.release();
    operationLease = null;
  }
}
if (failure !== null) throw failure;
