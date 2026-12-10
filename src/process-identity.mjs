import { execFile as execFileCallback, spawn as spawnCallback } from "node:child_process";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  isolatedWindowsPowerShellEnvironment,
  trustedWindowsPowerShellPath,
} from "./windows-secure-fs.mjs";
import { persistentWindowsPowerShell } from "./windows-persistent-powershell.mjs";

const execFile = promisify(execFileCallback);
function identityWorker(env, spawnImpl) {
  const powershellPath = trustedWindowsPowerShellPath(env);
  return persistentWindowsPowerShell(`identity:${powershellPath}`, {
    powershellPath,
    env: isolatedWindowsPowerShellEnvironment(env),
    scriptPath: fileURLToPath(new URL("../scripts/windows/lib/windows-process-identity-probe.ps1", import.meta.url)),
    spawnImpl,
  });
}

function validPid(pid) {
  return Number.isSafeInteger(pid) && pid > 0;
}

function parseWorkerResult(output, label) {
  let value;
  try { value = JSON.parse(output); }
  catch (cause) { throw new Error(`${label} returned invalid JSON`, { cause }); }
  return value;
}

function validExecutablePath(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 32767
    && win32.isAbsolute(value) && win32.normalize(value) === value
    && !value.includes("\0") && !/[\r\n]/.test(value);
}

async function runIdentityWorker(action, payload, env, spawnImpl) {
  const output = await identityWorker(env, spawnImpl).run(JSON.stringify({ action, ...payload }));
  if (typeof output !== "string" || output.length === 0) throw new Error("Windows process identity worker returned no result");
  return parseWorkerResult(output, "Windows process identity worker");
}

export async function readWindowsProcessPathIdentity(pid, {
  env = process.env,
  spawnImpl = spawnCallback,
} = {}) {
  if (!validPid(pid) || pid > 2147483647) throw new TypeError("process identity pid must be positive");
  const value = await runIdentityWorker("read-path", { pid }, env, spawnImpl);
  if (value === null || (value?.matched === false && value.killed === false)) return null;
  if (value?.pid !== pid || typeof value.startedAt !== "string" || value.startedAt.length === 0
    || !validExecutablePath(value.executablePath)) {
    throw new Error("Windows process identity reader returned an invalid path identity");
  }
  return { pid, executablePath: value.executablePath, startedAt: value.startedAt };
}

export async function readWindowsProcessIdentity(pid, {
  env = process.env,
  spawnImpl = spawnCallback,
} = {}) {
  if (!validPid(pid) || pid > 2147483647) throw new TypeError("process identity pid must be positive");
  const value = await runIdentityWorker("read", { pid }, env, spawnImpl);
  if (value === null || (value?.matched === false && value.killed === false)) return null;
  if (value?.pid !== pid || typeof value.startedAt !== "string" || value.startedAt.length === 0) {
    throw new Error("Windows process identity reader returned an invalid result");
  }
  return { pid, startedAt: value.startedAt };
}

export async function queryWindowsCdpOwnerRecords(port, {
  env = process.env,
  spawnImpl = spawnCallback,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError("Windows CDP port is invalid");
  const value = await runIdentityWorker("cdp-owner", { port }, env, spawnImpl);
  if (!Array.isArray(value) || value.length > 64) throw new Error("Windows CDP owner query did not return a bounded array");
  return value;
}

export async function readProcessIdentity(pid, {
  platform = process.platform,
  env = process.env,
  execFileImpl = execFile,
  spawnImpl = spawnCallback,
} = {}) {
  if (!validPid(pid)) throw new TypeError("process identity pid must be positive");
  if (platform === "win32") {
    if (execFileImpl === execFile) {
      return readWindowsProcessIdentity(pid, { env, spawnImpl });
    }
    const script = [
      "$ErrorActionPreference='Stop'",
      `$p=Get-Process -Id ${pid} -ErrorAction Stop`,
      "$o=[ordered]@{pid=[int]$p.Id;startedAt=$p.StartTime.ToUniversalTime().ToString('o')}",
      "[Console]::Out.Write(($o|ConvertTo-Json -Compress))",
    ].join(";");
    try {
      const { stdout } = await execFileImpl(trustedWindowsPowerShellPath(env), [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script,
      ], {
        env: isolatedWindowsPowerShellEnvironment(env),
        timeout: 5_000,
        maxBuffer: 16 * 1024,
        windowsHide: true,
        shell: false,
      });
      const value = JSON.parse(stdout);
      return value?.pid === pid && typeof value.startedAt === "string" && value.startedAt.length > 0
        ? { pid, startedAt: value.startedAt }
        : null;
    } catch (error) {
      if (error?.code === 1 || /Cannot find a process/i.test(String(error?.stderr ?? ""))) return null;
      throw error;
    }
  }
  try {
    const { stdout } = await execFileImpl("/bin/ps", ["-p", String(pid), "-o", "pid=,lstart="], {
      timeout: 5_000,
      maxBuffer: 16 * 1024,
    });
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(stdout);
    return match !== null && Number(match[1]) === pid
      ? { pid, startedAt: match[2] }
      : null;
  } catch (error) {
    if (error?.code === 1) return null;
    throw error;
  }
}

export function sameProcessIdentity(left, right) {
  return left?.pid === right?.pid && left?.startedAt === right?.startedAt;
}

export async function terminateProcessIdentity(pid, startedAt, {
  platform = process.platform,
  env = process.env,
  execFileImpl = execFile,
  spawnImpl = spawnCallback,
} = {}) {
  if (!validPid(pid)) throw new TypeError("process identity pid must be positive");
  if (typeof startedAt !== "string" || startedAt.length < 1 || startedAt.length > 64) {
    throw new TypeError("process identity startedAt must be a bounded string");
  }
  if (platform !== "win32") {
    const current = await readProcessIdentity(pid, { platform, env, execFileImpl });
    if (!sameProcessIdentity(current, { pid, startedAt })) {
      return { matched: false, killed: false };
    }
    try {
      process.kill(pid, "SIGTERM");
      return { matched: true, killed: true };
    } catch (error) {
      if (error?.code === "ESRCH") return { matched: true, killed: false };
      throw error;
    }
  }
  if (execFileImpl === execFile) {
    const value = await runIdentityWorker("terminate", { pid, startedAt }, env, spawnImpl);
    if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.matched !== "boolean" || typeof value.killed !== "boolean"
      || !value.matched || (value.killed && !value.matched)) {
      if (value?.matched === false && value.killed === false) return value;
      throw new Error("Windows process identity terminator returned an invalid result");
    }
    return value;
  }
  const script = [
    "$ErrorActionPreference='Stop'",
    `$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    "if ($null -eq $p) { [Console]::Out.Write('{\"matched\":false,\"killed\":false}'); exit 0 }",
    "$observed=$p.StartTime.ToUniversalTime().ToString('o')",
    `if ($observed -cne ${JSON.stringify(startedAt)}) { [Console]::Out.Write('{\"matched\":false,\"killed\":false}'); exit 0 }`,
    "try { if (-not $p.HasExited) { $p.Kill() }; $exited=$p.WaitForExit(5000) }",
    "catch { if (-not $p.HasExited) { throw }; $exited=$true }",
    "if (-not $exited) { throw 'process did not exit after identity-bound termination' }",
    "[Console]::Out.Write('{\"matched\":true,\"killed\":true}')",
  ].join(";");
  const { stdout, stderr = "" } = await execFileImpl(trustedWindowsPowerShellPath(env), [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script,
  ], {
    env: isolatedWindowsPowerShellEnvironment(env),
    timeout: 7_000,
    maxBuffer: 16 * 1024,
    windowsHide: true,
    shell: false,
  });
  if (String(stderr).trim().length !== 0) {
    throw new Error("Windows process identity terminator wrote unexpected stderr");
  }
  let value;
  try { value = JSON.parse(String(stdout)); }
  catch (cause) { throw new Error("Windows process identity terminator returned invalid JSON", { cause }); }
  if (!value || typeof value !== "object" || Array.isArray(value)
    || typeof value.matched !== "boolean" || typeof value.killed !== "boolean"
    || !value.matched || (value.killed && !value.matched)) {
    if (value?.matched === false && value?.killed === false) return value;
    throw new Error("Windows process identity terminator returned an invalid result");
  }
  return value;
}
