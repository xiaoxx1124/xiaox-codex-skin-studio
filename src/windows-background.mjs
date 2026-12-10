import { spawn as spawnCallback } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, normalize, parse, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const WINDOWS_PRODUCTION_TASK = "HeiGe Codex Skin Studio Controller";
export const WINDOWS_TEST_TASK = /^HeiGe Codex Skin Studio Test [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IDENTITY_FILE = "controller-identity.json";
const IDENTITY_BYTES = 16 * 1024;
const V1_IDENTITY_KEYS = ["schemaVersion", "taskName", "appIdentityToken"];
const V2_IDENTITY_KEYS = ["schemaVersion", "taskName", "appIdentityToken", "nodePath"];

function canonicalPath(value, label) {
  if (typeof value !== "string" || value.includes("\0") || /[\r\n]/.test(value) ||
      !isAbsolute(value) || normalize(value) !== value) {
    throw new Error(`${label} must be a canonical absolute path`);
  }
  return value;
}

function assertTaskName(taskName) {
  if (typeof taskName !== "string" ||
      (taskName !== WINDOWS_PRODUCTION_TASK && !WINDOWS_TEST_TASK.test(taskName))) {
    throw new Error(`Windows controller task name is not allowed: ${JSON.stringify(taskName)}`);
  }
  return taskName;
}

function identityPath(stateDirectory) {
  return join(canonicalPath(stateDirectory, "Windows controller state directory"), IDENTITY_FILE);
}

function schtasksPath(env) {
  if (typeof env.SystemRoot !== "string" || !env.SystemRoot.trim()) throw new Error("SystemRoot is required for task cleanup");
  return win32.join(env.SystemRoot, "System32", "schtasks.exe");
}

async function readRegularFile(path) {
  let handle;
  try {
    const before = await lstat(path);
    if (before.isSymbolicLink() || !before.isFile() || before.size <= 0 || before.size > IDENTITY_BYTES) {
      throw new Error("Windows controller identity file must be a small regular file");
    }
    handle = await open(path, "r");
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size !== before.size || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error("Windows controller identity file changed while opening");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (bytes.byteLength !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) {
      throw new Error("Windows controller identity file changed while reading");
    }
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    let document;
    try { document = JSON.parse(decoded); } catch (cause) { throw new Error("Windows controller identity file is invalid", { cause }); }
    if (decoded.trim() !== JSON.stringify(document)) throw new Error("Windows controller identity file must contain canonical JSON");
    return document;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

async function writeIdentityFile(stateDirectory, document, { security = null } = {}) {
  canonicalPath(stateDirectory, "Windows controller state directory");
  await mkdir(stateDirectory, { recursive: true });
  const path = identityPath(stateDirectory);
  const root = await lstat(stateDirectory);
  if (root.isSymbolicLink() || !root.isDirectory()) throw new Error("Windows controller state directory is not a real directory");
  const encoded = JSON.stringify(document);
  if (Buffer.byteLength(encoded, "utf8") > IDENTITY_BYTES) throw new Error("Windows controller identity is too large");
  let handle;
  try {
    handle = await open(path, "wx", 0o600);
    await handle.writeFile(encoded, "utf8");
    await handle.sync();
  } finally {
    await handle?.close();
  }
  if (security !== null) {
    try { await security.protectFile(path); }
    catch (error) { await unlink(path).catch(() => {}); throw error; }
  }
  return path;
}

async function replaceIdentityFile(stateDirectory, previousDocument, document, { security = null } = {}) {
  canonicalPath(stateDirectory, "Windows controller state directory");
  const path = identityPath(stateDirectory);
  const root = await lstat(stateDirectory);
  if (root.isSymbolicLink() || !root.isDirectory()) throw new Error("Windows controller state directory is not a real directory");
  const encoded = JSON.stringify(document);
  if (Buffer.byteLength(encoded, "utf8") > IDENTITY_BYTES) throw new Error("Windows controller identity is too large");
  const temporary = `${path}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(encoded, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    if (security !== null) await security.protectFile(temporary);

    const current = await readRegularFile(path);
    if (current === null) throw new Error("Windows controller identity changed during schema migration");
    if (JSON.stringify(current) === JSON.stringify(document)) {
      if (security !== null) await security.protectFile(path);
      return path;
    }
    if (JSON.stringify(current) !== JSON.stringify(previousDocument)) {
      throw new Error("Windows controller identity changed during schema migration");
    }
    await rename(temporary, path);
    if (security !== null) await security.protectFile(path);
    return path;
  } finally {
    await handle?.close();
    await unlink(temporary).catch(() => {});
  }
}

async function protectStateDirectory(stateDirectory, security) {
  canonicalPath(stateDirectory, "Windows controller state directory");
  await mkdir(stateDirectory, { recursive: true });
  const queue = [stateDirectory];
  const seen = new Set();
  while (queue.length > 0) {
    const directory = queue.shift();
    let metadata;
    try { metadata = await lstat(directory); }
    catch (error) { if (error?.code === "ENOENT") continue; throw error; }
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw new Error("Windows controller state directory contains an unsafe path");
    const key = `${metadata.dev}:${metadata.ino}`;
    if (seen.has(key)) throw new Error("Windows controller state directory contains a cycle");
    seen.add(key);
    await security.protectDirectory(directory);
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch (error) { if (error?.code === "ENOENT") continue; throw error; }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      let current;
      try { current = await lstat(path); }
      catch (error) { if (error?.code === "ENOENT") continue; throw error; }
      if (current.isSymbolicLink()) throw new Error("Windows controller state directory cannot contain a reparse point");
      if (current.isDirectory()) queue.push(path);
      else if (current.isFile()) await security.protectFile(path);
      else throw new Error("Windows controller state directory contains an unsupported item");
    }
  }
}

function defaultStateDirectory(env) {
  if (typeof env.APPDATA === "string" && env.APPDATA) return canonicalPath(join(env.APPDATA, "HeiGeCodexSkinStudio"), "Windows default state directory");
  if (typeof env.USERPROFILE === "string" && env.USERPROFILE) {
    return canonicalPath(join(env.USERPROFILE, "AppData", "Roaming", "HeiGeCodexSkinStudio"), "Windows default state directory");
  }
  throw new Error("Windows default state directory is unavailable");
}

export function assertWindowsBackgroundRequest({ taskName, stateDirectory, env = process.env } = {}) {
  assertTaskName(taskName);
  const selected = canonicalPath(stateDirectory, "Windows controller state directory");
  const root = win32.parse(selected).root;
  if (selected.toLowerCase() === root.toLowerCase()) throw new Error("Windows controller state directory cannot be a filesystem root");
  if (taskName === WINDOWS_PRODUCTION_TASK) {
    const expected = defaultStateDirectory(env);
    if (selected.toLowerCase() !== expected.toLowerCase()) throw new Error("Windows production controller must use the default state directory");
  } else {
    const expected = defaultStateDirectory(env).toLowerCase();
    if (selected.toLowerCase() === expected) throw new Error("Windows isolated controller cannot use the production state directory");
  }
  return { taskName, stateDirectory: selected };
}

export async function readWindowsBackgroundIdentity({ stateDirectory, env = process.env, security = null, decodeIdentity } = {}) {
  canonicalPath(stateDirectory, "Windows controller state directory");
  if (typeof decodeIdentity !== "function") throw new TypeError("decodeIdentity is required");
  const document = await readRegularFile(identityPath(stateDirectory));
  if (document === null) throw new Error("Windows controller identity file is missing");
  const expectedKeys = document?.schemaVersion === 2 ? V2_IDENTITY_KEYS : V1_IDENTITY_KEYS;
  if (document === null || typeof document !== "object" || Array.isArray(document) ||
      Object.keys(document).sort().join("\0") !== expectedKeys.sort().join("\0") ||
      (document.schemaVersion !== 1 && document.schemaVersion !== 2) ||
      (document.taskName !== WINDOWS_PRODUCTION_TASK && !WINDOWS_TEST_TASK.test(document.taskName))) {
    throw new Error("Windows controller identity file schema is invalid");
  }
  if (document.schemaVersion === 2) assertBoundNodePath(document.nodePath);
  const token = document.appIdentityToken;
  if (typeof token !== "string" || token.length === 0 || token.length > IDENTITY_BYTES * 2 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error("Windows controller identity token is invalid");
  }
  decodeIdentity(token);
  if (security !== null) await security.protectFile(identityPath(stateDirectory));
  const inherited = env.HEIGE_WINDOWS_APP_IDENTITY;
  if (inherited !== undefined && inherited !== token) throw new Error("controller app identity token conflicts with the inherited identity");
  return Object.freeze({
    taskName: document.taskName,
    appIdentityToken: token,
    ...(document.schemaVersion === 2 ? { schemaVersion: 2, nodePath: document.nodePath } : { schemaVersion: 1 }),
  });
}

async function assertRegularWindowsExecutable(path, label) {
  canonicalPath(path, label);
  if (extname(path).toLowerCase() !== ".exe") throw new Error(`${label} must identify an EXE file`);
  let metadata;
  try { metadata = await lstat(path); }
  catch (error) {
    if (error?.code === "ENOENT") throw new Error(`${label} must identify an existing regular file`);
    throw error;
  }
  if (metadata.isSymbolicLink() || !metadata.isFile()) throw new Error(`${label} must identify a non-reparse regular file`);
  let handle;
  try {
    handle = await open(path, "r");
    const header = Buffer.alloc(2);
    if ((await handle.read(header, 0, header.length, 0)).bytesRead !== header.length ||
        header[0] !== 0x4d || header[1] !== 0x5a) {
      throw new Error(`${label} must identify a Windows executable`);
    }
  } finally {
    await handle?.close();
  }
  return path;
}

function assertBoundNodePath(path) {
  canonicalPath(path, "Windows controller bound Node path");
  const root = parse(path).root;
  if (path.length <= root.length || extname(path).toLowerCase() !== ".exe" || path.startsWith("\\\\")) {
    throw new Error("Windows controller bound Node path must be a canonical local EXE path");
  }
  return path;
}

export async function writeWindowsBackgroundIdentity({ taskName, stateDirectory, appIdentityToken, nodePath, decodeIdentity, security = null } = {}) {
  assertTaskName(taskName);
  if (typeof decodeIdentity !== "function") throw new TypeError("decodeIdentity is required");
  if (typeof appIdentityToken !== "string" || appIdentityToken.length === 0 || appIdentityToken.length > IDENTITY_BYTES * 2 || !/^[A-Za-z0-9_-]+$/.test(appIdentityToken)) {
    throw new Error("Windows controller identity token is invalid");
  }
  decodeIdentity(appIdentityToken);
  if (nodePath !== undefined) assertBoundNodePath(nodePath);
  if (nodePath !== undefined) await assertRegularWindowsExecutable(nodePath, "Windows controller bound Node path");
  const path = identityPath(stateDirectory);
  const existing = await readRegularFile(path);
  if (existing !== null) {
    const schemaVersion = nodePath === undefined ? 1 : 2;
    const expectedKeys = schemaVersion === 2 ? V2_IDENTITY_KEYS : V1_IDENTITY_KEYS;
    const existingKeys = Object.keys(existing).sort().join("\0");
    if (existingKeys !== V1_IDENTITY_KEYS.slice().sort().join("\0") &&
        existingKeys !== V2_IDENTITY_KEYS.slice().sort().join("\0")) {
      throw new Error("Windows controller identity conflicts with the existing task binding");
    }
    if (existing.taskName !== taskName || existing.appIdentityToken !== appIdentityToken) {
      throw new Error("Windows controller identity conflicts with the existing task binding");
    }
    if (schemaVersion === 2 && existing.schemaVersion === 1) {
      const previousDocument = {
        schemaVersion: 1,
        taskName: existing.taskName,
        appIdentityToken: existing.appIdentityToken,
      };
      if (JSON.stringify(existing) !== JSON.stringify(previousDocument)) {
        throw new Error("Windows controller identity conflicts with the existing task binding");
      }
      return replaceIdentityFile(stateDirectory, previousDocument, {
        schemaVersion: 2, taskName, appIdentityToken, nodePath,
      }, { security });
    }
    if (schemaVersion === 2 && existing.schemaVersion === 2 && existing.nodePath !== nodePath) {
      const previousDocument = {
        schemaVersion: 2,
        taskName: existing.taskName,
        appIdentityToken: existing.appIdentityToken,
        nodePath: assertBoundNodePath(existing.nodePath),
      };
      if (JSON.stringify(existing) !== JSON.stringify(previousDocument)) {
        throw new Error("Windows controller identity conflicts with the existing task binding");
      }
      return replaceIdentityFile(stateDirectory, previousDocument, {
        schemaVersion: 2, taskName, appIdentityToken, nodePath,
      }, { security });
    }
    if (existing.schemaVersion !== schemaVersion ||
        (schemaVersion === 2 && existing.nodePath !== nodePath)) {
      throw new Error("Windows controller identity conflicts with the existing task binding");
    }
    if (security !== null) await security.protectFile(path);
    return path;
  }
  const document = nodePath === undefined
    ? { schemaVersion: 1, taskName, appIdentityToken }
    : { schemaVersion: 2, taskName, appIdentityToken, nodePath };
  return writeIdentityFile(stateDirectory, document, { security });
}

export async function protectWindowsBackgroundState({ stateDirectory, security } = {}) {
  if (security === null || typeof security.protectDirectory !== "function" || typeof security.protectFile !== "function") {
    throw new TypeError("Windows background state protection requires a security adapter");
  }
  await protectStateDirectory(stateDirectory, security);
}

async function deleteExactTask({ taskName, env, spawnImpl, timeoutMs = 15_000 } = {}) {
  assertTaskName(taskName);
  const file = schtasksPath(env);
  const args = ["/Delete", "/TN", taskName, "/F"];
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnImpl(file, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...env },
        timeout: timeoutMs,
      });
    } catch (cause) { reject(cause); return; }
    let settled = false;
    let stderr = "";
    const finish = (error, result = null) => {
      if (settled) return;
      settled = true;
      if (error) reject(error); else resolve(result);
    };
    child.stderr?.setEncoding?.("utf8");
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(0, 8192);
    });
    child.once("error", (error) => finish(error));
    child.once("exit", (code, signal) => {
      if (signal) { finish(new Error("Windows scheduled task cleanup was terminated")); return; }
      if (code === 0) { finish(null, { deleted: true }); return; }
      const detail = stderr.trim();
      if (/cannot find the (?:file|path) specified|系统找不到指定的(?:文件|路径)|找不到指定的(?:文件|路径)/i.test(detail)) {
        finish(null, { deleted: false, exitCode: code });
        return;
      }
      const error = new Error(
        `Windows scheduled task cleanup failed with exit code ${code}${detail ? `: ${detail.slice(0, 2048)}` : ""}`,
      );
      error.exitCode = code;
      error.stderr = stderr;
      finish(error);
    });
  });
}

export async function runWindowsBackgroundEntry(input = {}, deps = {}) {
  if (input.platform !== "win32") return null;
  if (input.background !== true) return null;
  const { taskName, stateDirectory, port } = input;
  const {
    env = process.env,
    productionController, runController, decodeIdentity = () => {},
    repositoryRoot = ROOT,
    security = null, protectState = protectWindowsBackgroundState,
    spawnImpl = spawnCallback,
    readIdentity = readWindowsBackgroundIdentity,
    removeTask = deleteExactTask,
  } = deps;
  if (typeof productionController !== "function" || typeof runController !== "function") throw new TypeError("Windows background controller dependencies are required");
  const selected = assertWindowsBackgroundRequest({ taskName, stateDirectory, env });
  env.HEIGE_SKIN_NO_RESTART = "1";
  const cliPath = join(repositoryRoot, "src", "cli.mjs");
  let cliMissing = false;
  try {
    const metadata = await lstat(cliPath);
    cliMissing = metadata.isSymbolicLink() || !metadata.isFile();
  } catch (error) { if (error?.code !== "ENOENT") throw error; cliMissing = true; }
  if (cliMissing) {
    await removeTask({ taskName: selected.taskName, env, spawnImpl });
    return { action: "unregister", mode: "inactive", persistenceEnabled: false, selfRemoved: true };
  }
  await protectState({ stateDirectory: selected.stateDirectory, security });
  const identity = await readIdentity({ stateDirectory: selected.stateDirectory, env, security, decodeIdentity });
  if (identity.taskName !== selected.taskName) throw new Error("Windows controller identity task does not match the scheduled action");
  const previousIdentity = env.HEIGE_WINDOWS_APP_IDENTITY;
  env.HEIGE_WINDOWS_APP_IDENTITY = identity.appIdentityToken;
  let controller;
  try {
    controller = await productionController({
      port, paths: input.paths, roots: input.roots, deps: input.deps,
      background: true, platform: "win32", taskName: selected.taskName,
    });
  } finally {
    if (previousIdentity === undefined) delete env.HEIGE_WINDOWS_APP_IDENTITY;
    else env.HEIGE_WINDOWS_APP_IDENTITY = previousIdentity;
  }
  const result = await runController(controller, {
    backgroundRuntime: { platform: "win32", backgroundIdentity: selected.taskName },
    // The scheduled controller must remain alive after publishing its startup
    // handshake. The foreground controller verifies that exact PID is still
    // running before it hands off the current session to background control.
    once: false,
  });
  if (result?.action === "unregister") await removeTask({ taskName: selected.taskName, env, spawnImpl });
  return result;
}
