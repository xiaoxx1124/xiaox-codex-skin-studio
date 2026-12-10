import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

export const MAX_UPDATE_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;

function digestOptions({ algorithm, expectedDigest, encoding = "hex", maxBytes = MAX_UPDATE_DOWNLOAD_BYTES }) {
  if (!["sha256", "sha512"].includes(algorithm) || !["hex", "base64"].includes(encoding) || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_UPDATE_DOWNLOAD_BYTES) throw new Error("下载校验参数无效");
  const bytes = Buffer.from(expectedDigest ?? "", encoding);
  if (bytes.length !== (algorithm === "sha256" ? 32 : 64) || bytes.toString(encoding) !== expectedDigest) throw new Error("下载摘要格式无效");
  return { algorithm, expectedDigest, encoding, maxBytes };
}

export async function privateUpdateDownloadDirectory(stateRoot, target) {
  if (typeof stateRoot !== "string" || !isAbsolute(stateRoot) || resolve(stateRoot) !== stateRoot || !["codex-cli", "workbuddy"].includes(target)) throw new Error("未配置规范的私有下载目录");
  const requireDirectory = async (path) => {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) throw new Error("更新下载目录不安全");
  };
  await requireDirectory(stateRoot);
  let path = stateRoot;
  for (const component of ["update-downloads", target]) {
    path = join(path, component);
    await mkdir(path, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; });
    await requireDirectory(path);
  }
  return path;
}

export async function verifyDownloadedFile(path, options) {
  const { algorithm, expectedDigest, encoding, maxBytes } = digestOptions(options);
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || await realpath(path) !== path || before.size < 1 || before.size > maxBytes) throw new Error("下载缓存不是受限大小的真实普通文件");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const hash = createHash(algorithm);
    const chunk = Buffer.alloc(256 * 1024);
    let total = 0;
    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > maxBytes) throw new Error("下载缓存超过大小限制");
      hash.update(chunk.subarray(0, bytesRead));
    }
    const after = await handle.stat();
    if (total !== before.size || after.size !== before.size || after.ino !== before.ino || after.mtimeMs !== before.mtimeMs) throw new Error("下载缓存在读取期间发生变化");
    if (hash.digest(encoding) !== expectedDigest) throw new Error("下载内容摘要不匹配，已阻止安装");
    return { bytes: total };
  } finally { await handle.close(); }
}

// Stream to an exclusive private file; never buffer a complete installer in memory.
export async function downloadVerifiedUpdate(url, destination, { fetchImpl = globalThis.fetch, signal, timeoutMs = 300_000, ...options } = {}) {
  const { algorithm, expectedDigest, encoding, maxBytes } = digestOptions(options);
  const source = new URL(url);
  if (source.protocol !== "https:" || source.username || source.password || source.port || source.hash) throw new Error("安装包必须来自受信任的 HTTPS 地址");
  if (typeof destination !== "string" || !isAbsolute(destination) || resolve(destination) !== destination) throw new Error("下载目标路径无效");
  const timeout = AbortSignal.timeout(timeoutMs);
  const cancellation = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetchImpl(source.href, { redirect: "error", signal: cancellation, headers: { Accept: "application/octet-stream", "User-Agent": "HeiGe-Skin-Studio-Fork/1" } });
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(`安装包下载返回 HTTP ${response.status}`); }
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^[1-9]\d*$/.test(declared) || Number(declared) > maxBytes)) { await response.body?.cancel().catch(() => {}); throw new Error("安装包声明大小无效或超过限制"); }
  if (!response.body?.getReader) throw new Error("下载源不支持受限流式读取");
  const reader = response.body.getReader();
  let handle;
  let complete = false;
  const abort = () => { reader.cancel(cancellation.reason).catch(() => {}); };
  cancellation.addEventListener("abort", abort, { once: true });
  try {
    handle = await open(destination, "wx", 0o600);
    const hash = createHash(algorithm);
    let total = 0;
    while (true) {
      cancellation.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error("安装包超过下载大小限制");
      hash.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const written = await handle.write(value, offset, value.byteLength - offset, null);
        if (!written.bytesWritten) throw new Error("安装包下载未完整写入");
        offset += written.bytesWritten;
      }
    }
    cancellation.throwIfAborted();
    if (!total || (declared !== null && total !== Number(declared))) throw new Error("安装包下载长度不一致");
    if (hash.digest(encoding) !== expectedDigest) throw new Error("安装包下载摘要不匹配");
    await handle.sync();
    complete = true;
    return { bytes: total };
  } finally {
    cancellation.removeEventListener("abort", abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    await handle?.close();
    if (!complete && handle) await rm(destination, { force: true });
  }
}
