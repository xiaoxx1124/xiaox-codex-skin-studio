import { execFile as callbackExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

import { validateImageMetadata } from "./image-metadata.mjs";
import { readBoundedFile, RESOURCE_LIMITS } from "./resource-limits.mjs";
import { ensurePrivateUpdateRoot } from "./update-control-cli.mjs";
import { windowsSecurityAdapter } from "./windows-secure-fs.mjs";

const execFile = promisify(callbackExecFile);
export const WEBP_DECODER_SHA256 = "17c1488bf84b7834e9aa908bb40afd0be2e55d57567d210e96336c56bb6ae993";
const PREVIEW_SIDE = 960;
const comparable = (value) => process.platform === "win32" ? value.toLowerCase() : value;
const samePath = (first, second) => comparable(first) === comparable(second);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function absolute(value) {
  if (typeof value !== "string" || !isAbsolute(value) || resolve(value) !== value || /[\0\r\n]/.test(value)) {
    throw new Error("图片预览需要规范绝对路径");
  }
  return value;
}

async function directory(path) {
  for (let current = path; ; current = dirname(current)) {
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("图片预览目录不能是链接或非目录");
    if (dirname(current) === current) break;
  }
  if (!samePath(await realpath(path), path)) throw new Error("图片预览目录不是规范真实路径");
}

async function regularFile(path, maxBytes) {
  await directory(dirname(path));
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || !samePath(await realpath(path), path)) {
    throw new Error("图片预览文件不能是链接或非普通文件");
  }
  const loaded = await readBoundedFile(path, { maxBytes, label: "图片预览文件" });
  const after = await lstat(path);
  if (!after.isFile() || after.isSymbolicLink() || before.dev !== loaded.stat.dev || before.ino !== loaded.stat.ino
    || after.dev !== loaded.stat.dev || after.ino !== loaded.stat.ino || !samePath(await realpath(path), path)) {
    throw new Error("图片预览文件在读取时发生变化");
  }
  return loaded.bytes;
}

/** Decode only bounded WebP previews; stored theme artwork stays byte-for-byte intact. */
export function createWindowsImagePreviewConverter({
  payloadRoot,
  paths,
  platform = process.platform,
  env = process.env,
  security,
  ensureState = ensurePrivateUpdateRoot,
  execFileImpl = execFile,
} = {}) {
  payloadRoot = absolute(payloadRoot);
  const stateRoot = absolute(paths?.stateRoot);
  const decoder = join(payloadRoot, "runtime", "webp", "dwebp.exe");
  let initialized;
  const adapter = () => platform === "win32" ? security ?? windowsSecurityAdapter() : undefined;
  const initialize = () => {
    initialized ??= (async () => {
      if (platform !== "win32") throw new Error("WebP 原生预览解码器仅支持 Windows");
      const bytes = await regularFile(decoder, 2 * 1024 * 1024);
      if (digest(bytes) !== WEBP_DECODER_SHA256) throw new Error("WebP 预览解码器摘要不匹配");
      await ensureState(paths, { platform, security: adapter() });
      await directory(stateRoot);
    })();
    return initialized;
  };

  return async ({ bytes, mime }) => {
    if (!Buffer.isBuffer(bytes) || !["image/png", "image/jpeg", "image/webp"].includes(mime)) {
      throw new Error("图片预览格式无效");
    }
    const metadata = validateImageMetadata(bytes, { expectedMime: mime });
    if (mime !== "image/webp") return { bytes, mime };
    await initialize();
    const job = await mkdtemp(join(stateRoot, ".preview-"));
    const input = join(job, "input.webp"), output = join(job, "preview.png");
    try {
      await adapter()?.protectDirectory(job);
      await directory(job);
      await writeFile(input, bytes, { flag: "wx", mode: 0o600 });
      const ratio = Math.min(1, PREVIEW_SIDE / Math.max(metadata.width, metadata.height));
      const width = Math.max(1, Math.round(metadata.width * ratio));
      const height = Math.max(1, Math.round(metadata.height * ratio));
      const systemRoot = env.SystemRoot || "C:\\Windows";
      const childEnv = { SystemRoot: systemRoot, WINDIR: systemRoot, PATH: join(systemRoot, "System32"), TEMP: job, TMP: job };
      try {
        await execFileImpl(decoder, [input, "-quiet", "-resize", String(width), String(height), "-o", output], {
          cwd: job, env: childEnv, shell: false, windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024,
        });
      } catch {
        throw new Error("WebP 预览解码失败；图片可能已损坏或为不支持的动画");
      }
      const preview = await regularFile(output, RESOURCE_LIMITS.assetBytes);
      const decoded = validateImageMetadata(preview, { expectedMime: "image/png" });
      if (decoded.width !== width || decoded.height !== height) throw new Error("WebP 预览解码尺寸不匹配");
      return { bytes: preview, mime: "image/png" };
    } finally {
      // Delete only the two fixed files in this call's freshly created job.
      // Never traverse a directory tree or a replaced junction during cleanup.
      if (!samePath(dirname(job), stateRoot) || !/^\.preview-[a-zA-Z0-9]+$/.test(job.slice(stateRoot.length + 1))) {
        throw new Error("图片预览临时目录越界");
      }
      await directory(job);
      for (const path of [input, output]) {
        let info;
        try { info = await lstat(path); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
        if (!info.isFile() || info.isSymbolicLink()) throw new Error("图片预览清理对象不是普通文件");
        await unlink(path);
      }
      await rmdir(job);
    }
  };
}
