import { lstat, mkdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withOperationLock } from "./operation-lock.mjs";
import { readProcessIdentity } from "./process-identity.mjs";
import { windowsSecurityAdapter } from "./windows-secure-fs.mjs";

const scopes = new Set(["policy", "installation", "protection", "artifacts"]);

// Share the existing process-identity/lease implementation across the panel and
// standalone CLI. Each scope has its own operation.lock, never the theme lock.
export function createUpdateTransactionRunner({ stateRoot, platform = process.platform, env = process.env,
  runLocked = withOperationLock, identify = readProcessIdentity, security = platform === "win32" ? windowsSecurityAdapter() : null } = {}) {
  return async (scope, action) => {
    if (!scopes.has(scope) || typeof action !== "function") throw new Error("更新事务类型无效");
    if (typeof stateRoot !== "string" || resolve(stateRoot) !== stateRoot) throw new Error("更新事务目录必须是规范绝对路径");
    const info = await lstat(stateRoot);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(stateRoot) !== stateRoot) throw new Error("更新事务目录不安全");
    const parent = join(stateRoot, "update-operations");
    let created = false;
    try { await mkdir(parent, { mode: 0o700 }); created = true; }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const parentInfo = await lstat(parent);
    if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || await realpath(parent) !== parent) throw new Error("更新事务锁目录不安全");
    if (security) {
      if (created) await security.protectDirectory(parent);
      else await security.verifyDirectory(parent);
    }
    const root = join(parent, scope);
    const identity = await identify(process.pid, { platform, env });
    if (!identity) throw new Error("无法核实更新事务进程身份");
    return runLocked({ stateRoot: root, lockPath: join(root, "operation.lock"), operation: `updates:${scope}`,
      platform, identity, readProcessIdentity: (pid) => identify(pid, { platform, env }), compactionThreshold: 8,
    }, action);
  };
}
