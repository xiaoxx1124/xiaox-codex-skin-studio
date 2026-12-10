import { spawn as callbackSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join, win32 } from "node:path";

import {
  readProcessIdentity, sameProcessIdentity, terminateProcessIdentity,
} from "./process-identity.mjs";
import { isolatedWindowsPowerShellEnvironment } from "./windows-secure-fs.mjs";
import { resolveStudioPaths } from "./constants.mjs";

export const WORKBUDDY_KEEPER_RECORD_FILE = "keeper.json";
export const WORKBUDDY_KEEPER_READY_FILE = "keeper-ready.json";
export const WORKBUDDY_KEEPER_STOP_FILE = "keeper-stop.json";
export const WORKBUDDY_KEEPER_LOCK_FILE = "keeper.lock";
export const WORKBUDDY_KEEPER_ERROR_FILE = "keeper-error.json";

const NONCE = /^[A-Za-z0-9_-]{32,128}$/;
const STARTED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,7}Z$/;
const exact = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
const wait = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
const failureText = (value) => {
  if (typeof value !== "string") return "WorkBuddy 固定主题守护进程异常退出";
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text.slice(0, 500) || "WorkBuddy 固定主题守护进程异常退出";
};

function canonicalWindowsPath(value, label) {
  if (typeof value !== "string" || !/^[a-z]:\\/i.test(value) || win32.normalize(value) !== value
    || value.slice(2).includes(":") || /[\0\r\n]/.test(value)) throw new Error(`${label}必须是规范的本地 Windows 路径`);
  return value;
}

export function workBuddyKeeperPaths(stateRoot) {
  stateRoot = canonicalWindowsPath(stateRoot, "WorkBuddy 守护状态目录");
  if (basename(stateRoot) !== "HeiGeCodexSkinStudio-workbuddy") throw new Error("WorkBuddy 守护进程不得使用其他产品状态目录");
  return Object.freeze({
    recordPath: join(stateRoot, WORKBUDDY_KEEPER_RECORD_FILE),
    readyPath: join(stateRoot, WORKBUDDY_KEEPER_READY_FILE),
    stopPath: join(stateRoot, WORKBUDDY_KEEPER_STOP_FILE),
    lockPath: join(stateRoot, WORKBUDDY_KEEPER_LOCK_FILE),
    errorPath: join(stateRoot, WORKBUDDY_KEEPER_ERROR_FILE),
  });
}

async function regularFile(path, maxBytes = 16 * 1024) {
  let info;
  try { info = await lstat(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1 || info.size > maxBytes) throw new Error("WorkBuddy 守护文件不是安全的普通文件");
  return info;
}

export async function readWorkBuddyKeeperJson(path, validator) {
  if (await regularFile(path) === null) return null;
  let value;
  try { value = JSON.parse((await readFile(path)).toString("utf8")); }
  catch { throw new Error("WorkBuddy 守护文件不是有效 JSON"); }
  return validator(value);
}

async function removeRegularFile(path) {
  const info = await regularFile(path);
  if (info === null) return;
  await unlink(path);
}

async function writeJsonAtomic(path, value) {
  const temporary = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value), { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } catch (error) {
    await removeRegularFile(temporary).catch(() => {});
    throw error;
  }
}

export function validateWorkBuddyKeeperRecord(value) {
  const legacy = value?.schemaVersion === 1
    && exact(value, ["schemaVersion", "pid", "revision", "nonce", "keeperPath", "nodePath"]);
  const current = value?.schemaVersion === 2
    && exact(value, ["schemaVersion", "pid", "revision", "nonce", "keeperPath", "nodePath", "startedAt"]);
  if ((!legacy && !current) || !Number.isSafeInteger(value.pid) || value.pid < 1
    || !Number.isSafeInteger(value.revision) || value.revision < 0 || !NONCE.test(value.nonce ?? "")) {
    throw new Error("WorkBuddy 守护进程记录无效");
  }
  if (current && !STARTED_AT.test(value.startedAt ?? "")) throw new Error("WorkBuddy 守护进程记录无效");
  canonicalWindowsPath(value.keeperPath, "WorkBuddy 守护脚本路径");
  canonicalWindowsPath(value.nodePath, "WorkBuddy 守护运行时路径");
  return { ...value };
}

export function validateWorkBuddyKeeperReady(value) {
  const legacy = value?.schemaVersion === 1 && exact(value, ["schemaVersion", "pid", "revision", "nonce"]);
  const current = value?.schemaVersion === 2
    && exact(value, ["schemaVersion", "pid", "revision", "nonce", "startedAt"]);
  if ((!legacy && !current) || !Number.isSafeInteger(value.pid) || value.pid < 1
    || !Number.isSafeInteger(value.revision) || value.revision < 0 || !NONCE.test(value.nonce ?? "")) {
    throw new Error("WorkBuddy 守护进程就绪响应无效");
  }
  if (current && !STARTED_AT.test(value.startedAt ?? "")) throw new Error("WorkBuddy 守护进程就绪响应无效");
  return { ...value };
}

export function validateWorkBuddyKeeperFailure(value) {
  if (!exact(value, ["schemaVersion", "revision", "nonce", "message"])
    || value.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0
    || !NONCE.test(value.nonce ?? "") || typeof value.message !== "string" || value.message.length < 1
    || value.message.length > 500 || /[\u0000-\u001f\u007f]/.test(value.message)) {
    throw new Error("WorkBuddy 守护进程失败记录无效");
  }
  return { ...value };
}

export function validateWorkBuddyKeeperLock(value) {
  const legacy = value?.schemaVersion === 1 && exact(value, ["schemaVersion", "pid", "nonce"]);
  const current = value?.schemaVersion === 2 && exact(value, ["schemaVersion", "pid", "nonce", "startedAt"]);
  if ((!legacy && !current) || !Number.isSafeInteger(value.pid) || value.pid < 1
    || !NONCE.test(value.nonce ?? "")) {
    throw new Error("WorkBuddy 守护进程锁记录无效");
  }
  if (current && !STARTED_AT.test(value.startedAt ?? "")) throw new Error("WorkBuddy 守护进程锁记录无效");
  return { ...value };
}

export async function writeWorkBuddyKeeperRecord({
  stateRoot, pid, revision, nonce, keeperPath, nodePath, startedAt,
}) {
  const paths = workBuddyKeeperPaths(stateRoot);
  const record = validateWorkBuddyKeeperRecord({
    schemaVersion: 2, pid, revision, nonce, keeperPath, nodePath, startedAt,
  });
  await writeJsonAtomic(paths.recordPath, record);
  return record;
}

export async function writeWorkBuddyKeeperReady({ stateRoot, pid, revision, nonce, startedAt }) {
  const paths = workBuddyKeeperPaths(stateRoot);
  const ready = validateWorkBuddyKeeperReady({ schemaVersion: 2, pid, revision, nonce, startedAt });
  await writeJsonAtomic(paths.readyPath, ready);
  return ready;
}

export async function writeWorkBuddyKeeperFailure({ stateRoot, revision, nonce, message }) {
  const paths = workBuddyKeeperPaths(stateRoot);
  const failure = validateWorkBuddyKeeperFailure({
    schemaVersion: 1,
    revision,
    nonce,
    message: failureText(message),
  });
  await writeJsonAtomic(paths.errorPath, failure);
  return failure;
}

export async function clearWorkBuddyKeeperFiles(stateRoot, { nonce = null } = {}) {
  const paths = workBuddyKeeperPaths(stateRoot);
  if (nonce !== null) {
    const record = await readWorkBuddyKeeperJson(paths.recordPath, validateWorkBuddyKeeperRecord).catch(() => null);
    if (record !== null && record.nonce !== nonce) return;
    const lock = await readWorkBuddyKeeperJson(paths.lockPath, validateWorkBuddyKeeperLock).catch(() => null);
    if (lock !== null && lock.nonce !== nonce) return;
  }
  await Promise.all([paths.recordPath, paths.readyPath, paths.lockPath].map((path) => removeRegularFile(path).catch(() => {})));
}

export async function clearWorkBuddyKeeperFailure(stateRoot) {
  const paths = workBuddyKeeperPaths(stateRoot);
  await removeRegularFile(paths.errorPath).catch(() => {});
}

function processLikelyAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function verifiedKeeperIdentity(record, readIdentityImpl) {
  if (record?.schemaVersion !== 2) return null;
  const identity = await readIdentityImpl(record.pid);
  return sameProcessIdentity(record, identity) ? identity : null;
}

async function reusableKeeperRecord(record, { revision, keeperPath, nodePath }, readIdentityImpl) {
  if (record?.revision !== revision || record.keeperPath !== keeperPath || record.nodePath !== nodePath) return false;
  if (record.schemaVersion === 2) return await verifiedKeeperIdentity(record, readIdentityImpl) !== null;
  // A legacy record cannot prove process identity. It may be reused while its recorded PID
  // is alive, but it must never authorize a forced kill.
  return processLikelyAlive(record.pid);
}

async function requestKeeperStop(stateRoot, {
  reason = "stop", revision = null, readIdentityImpl = readProcessIdentity,
} = {}) {
  const paths = workBuddyKeeperPaths(stateRoot);
  const record = await readWorkBuddyKeeperJson(paths.recordPath, validateWorkBuddyKeeperRecord).catch(() => null);
  const lock = await readWorkBuddyKeeperJson(paths.lockPath, validateWorkBuddyKeeperLock).catch(() => null);
  let owner = null;
  if (lock !== null) {
    if (lock.schemaVersion === 2 && await verifiedKeeperIdentity(lock, readIdentityImpl) !== null) {
      owner = lock;
    } else if (lock.schemaVersion === 1 && processLikelyAlive(lock.pid)) {
      owner = lock;
    }
  }
  if (owner === null && record !== null) {
    if (record.schemaVersion === 2 && await verifiedKeeperIdentity(record, readIdentityImpl) !== null) {
      owner = record;
    } else if (record.schemaVersion === 1 && processLikelyAlive(record.pid)) {
      owner = record;
    }
  }
  if (owner === null) {
    if (record !== null) await clearWorkBuddyKeeperFiles(stateRoot, { nonce: record.nonce }).catch(() => {});
    if (lock !== null) await clearWorkBuddyKeeperFiles(stateRoot, { nonce: lock.nonce }).catch(() => {});
    return null;
  }
  const marker = {
    schemaVersion: 1,
    pid: owner.pid,
    nonce: owner.nonce,
    revision: revision ?? owner.revision ?? 0,
    reason: reason === "replace" ? "replace" : "stop",
    requestedAt: new Date().toISOString(),
  };
  await removeRegularFile(paths.stopPath).catch(() => {});
  await writeJsonAtomic(paths.stopPath, marker);
  return { record: owner, marker, identityBound: owner.schemaVersion === 2 };
}

export async function stopWorkBuddyKeeper({
  stateRoot,
  reason = "stop",
  revision = null,
  timeoutMs = 3_500,
  readIdentityImpl = readProcessIdentity,
  terminateImpl = terminateProcessIdentity,
} = {}) {
  const requested = await requestKeeperStop(stateRoot, { reason, revision, readIdentityImpl });
  if (requested === null) return { stopped: true, forced: false };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processLikelyAlive(requested.record.pid)) {
      const paths = workBuddyKeeperPaths(stateRoot);
      await removeRegularFile(paths.stopPath).catch(() => {});
      await clearWorkBuddyKeeperFiles(stateRoot, { nonce: requested.record.nonce }).catch(() => {});
      return { stopped: true, forced: false };
    }
    await wait(100);
  }
  const paths = workBuddyKeeperPaths(stateRoot);
  if (!requested.identityBound) {
    // Legacy v1 records lack a start time. Preserve safety by refusing a PID-only
    // force kill; the cooperative stop marker remains the only termination path.
    await clearWorkBuddyKeeperFiles(stateRoot, { nonce: requested.record.nonce }).catch(() => {});
    await removeRegularFile(paths.stopPath).catch(() => {});
    return { stopped: false, forced: false, identityUnverified: true };
  }
  const currentRecord = await readWorkBuddyKeeperJson(paths.recordPath, validateWorkBuddyKeeperRecord).catch(() => null);
  const currentLock = await readWorkBuddyKeeperJson(paths.lockPath, validateWorkBuddyKeeperLock).catch(() => null);
  const currentNonce = currentRecord?.nonce === requested.record.nonce
    || currentLock?.nonce === requested.record.nonce
    ? requested.record.nonce
    : currentLock?.nonce ?? currentRecord?.nonce ?? null;
  if (currentNonce !== requested.record.nonce) {
    await removeRegularFile(paths.stopPath).catch(() => {});
    return { stopped: currentNonce === null, forced: false, replaced: currentNonce !== null };
  }
  const live = await verifiedKeeperIdentity(requested.record, readIdentityImpl);
  if (live === null) {
    await clearWorkBuddyKeeperFiles(stateRoot, { nonce: requested.record.nonce }).catch(() => {});
    await removeRegularFile(paths.stopPath).catch(() => {});
    return { stopped: true, forced: false };
  }
  const terminated = await terminateImpl(requested.record.pid, requested.record.startedAt);
  await clearWorkBuddyKeeperFiles(stateRoot, { nonce: requested.record.nonce }).catch(() => {});
  await removeRegularFile(paths.stopPath).catch(() => {});
  if (!terminated?.matched) return { stopped: true, forced: false, replaced: true };
  return { stopped: terminated.killed === true, forced: true };
}

function keeperEnvironment(env) {
  return Object.fromEntries(Object.entries(isolatedWindowsPowerShellEnvironment(env)).filter(([key]) =>
    !/^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|HEIGE_TEST_)/i.test(key)));
}

export async function startWorkBuddyKeeper({
  payloadRoot,
  stateRoot,
  revision,
  env = process.env,
  spawnImpl = callbackSpawn,
  timeoutMs = 12_000,
  readIdentityImpl = readProcessIdentity,
  terminateImpl = terminateProcessIdentity,
} = {}) {
  payloadRoot = canonicalWindowsPath(payloadRoot, "WorkBuddy 随包资源目录");
  const paths = workBuddyKeeperPaths(stateRoot);
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("WorkBuddy 守护 revision 无效");
  const expected = resolveStudioPaths({ product: "workbuddy", platform: "win32", env });
  if (expected.stateRoot.toLowerCase() !== stateRoot.toLowerCase()) throw new Error("WorkBuddy 守护状态目录与当前用户不匹配");
  const nodePath = canonicalWindowsPath(join(payloadRoot, "runtime", "node.exe"), "WorkBuddy 守护运行时路径");
  const keeperPath = canonicalWindowsPath(join(payloadRoot, "src", "workbuddy-keeper.mjs"), "WorkBuddy 守护脚本路径");
  for (const [path, label] of [[nodePath, "WorkBuddy 守护运行时"], [keeperPath, "WorkBuddy 守护脚本"]]) {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${label}必须是真实普通文件`);
  }
  const current = await readWorkBuddyKeeperJson(paths.recordPath, validateWorkBuddyKeeperRecord).catch(() => null);
  if (current !== null && await reusableKeeperRecord(
    current,
    { revision, keeperPath, nodePath },
    readIdentityImpl,
  )) {
    return { ...current, reused: true };
  }
  if (current !== null) {
    await stopWorkBuddyKeeper({
      stateRoot, reason: "replace", revision, readIdentityImpl, terminateImpl,
    }).catch(() => {});
  }
  await removeRegularFile(paths.readyPath).catch(() => {});
  await removeRegularFile(paths.stopPath).catch(() => {});
  await removeRegularFile(paths.errorPath).catch(() => {});
  const nonce = randomBytes(24).toString("base64url");
  let child;
  try {
    child = spawnImpl(nodePath, [keeperPath, stateRoot, String(revision), nonce], {
      cwd: payloadRoot,
      env: keeperEnvironment(env),
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      shell: false,
    });
  } catch (error) {
    throw new Error(`无法启动 WorkBuddy 固定主题守护进程：${error.message}`, { cause: error });
  }
  if (!child || !Number.isSafeInteger(child.pid) || child.pid < 1) throw new Error("WorkBuddy 固定主题守护进程没有返回有效 PID");
  let spawnError = null;
  child.once?.("error", (error) => { spawnError = error; });
  child.unref?.();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnError) throw new Error(`WorkBuddy 固定主题守护进程启动失败：${spawnError.message}`);
    if (child.exitCode !== null && child.exitCode !== undefined) {
      const duplicate = await readWorkBuddyKeeperJson(paths.recordPath, validateWorkBuddyKeeperRecord).catch(() => null);
      if (duplicate !== null && await reusableKeeperRecord(
        duplicate,
        { revision, keeperPath, nodePath },
        readIdentityImpl,
      )) return { ...duplicate, reused: true };
      const failure = await readWorkBuddyKeeperJson(paths.errorPath, validateWorkBuddyKeeperFailure).catch(() => null);
      throw new Error(`WorkBuddy 固定主题守护进程在就绪前退出${failure ? `：${failure.message}` : ""}`);
    }
    const ready = await readWorkBuddyKeeperJson(paths.readyPath, validateWorkBuddyKeeperReady).catch(() => null);
    if (ready !== null && ready.schemaVersion === 2
      && ready.pid === child.pid && ready.revision === revision && ready.nonce === nonce) {
      const record = await readWorkBuddyKeeperJson(paths.recordPath, validateWorkBuddyKeeperRecord);
      if (record === null || record.schemaVersion !== 2 || record.pid !== child.pid
        || record.revision !== revision || record.nonce !== nonce || record.startedAt !== ready.startedAt) {
        throw new Error("WorkBuddy 固定主题守护进程 ACK 与进程记录不一致");
      }
      const childIdentity = await readIdentityImpl(child.pid);
      if (!sameProcessIdentity(record, childIdentity)) {
        throw new Error("WorkBuddy 固定主题守护进程 PID 已发生复用");
      }
      return { ...record, reused: false };
    }
    await wait(100);
  }
  try { child.kill("SIGTERM"); } catch {}
  const failure = await readWorkBuddyKeeperJson(paths.errorPath, validateWorkBuddyKeeperFailure).catch(() => null);
  throw new Error(`WorkBuddy 固定主题守护进程启动超时${failure ? `：${failure.message}` : ""}`);
}
