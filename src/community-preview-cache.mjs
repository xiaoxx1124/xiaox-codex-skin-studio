import { createHash, randomBytes } from "node:crypto";
import { lstat, readdir, rename, unlink, utimes, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import { validateImageMetadata } from "./image-metadata.mjs";
import { parseBoundedJson, readBoundedFile } from "./resource-limits.mjs";
import { ensurePrivateUpdateRoot } from "./update-control-cli.mjs";
import { windowsSecurityAdapter } from "./windows-secure-fs.mjs";

const ID = /^ver_[a-z0-9]{8,64}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MIME_EXTENSION = new Map([
  ["image/jpeg", ".jpg"],
  ["image/png", ".png"],
  ["image/webp", ".webp"],
]);
const MAX_THUMBNAIL_BYTES = 512 * 1024;
const DEFAULT_MAX_ENTRIES = 128;
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value)
  && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function regularFile(path) {
  try {
    const info = await lstat(path);
    return info.isFile() && !info.isSymbolicLink() ? info : null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function replaceRegularFile(temporary, destination) {
  const current = await lstat(destination).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (current !== null) {
    if (!current.isFile() || current.isSymbolicLink()) {
      throw new Error("主题预览缓存目标不是安全普通文件");
    }
    await unlink(destination);
  }
  await rename(temporary, destination);
}

function validateRecord(value, id) {
  if (!exact(value, ["schemaVersion", "id", "mime", "extension", "width", "height", "sha256", "bytes"])
    || value.schemaVersion !== 1 || value.id !== id
    || !MIME_EXTENSION.has(value.mime)
    || value.extension !== MIME_EXTENSION.get(value.mime)
    || !Number.isSafeInteger(value.width) || value.width < 1
    || !Number.isSafeInteger(value.height) || value.height < 1
    || !SHA256.test(value.sha256 ?? "")
    || !Number.isSafeInteger(value.bytes) || value.bytes < 1 || value.bytes > MAX_THUMBNAIL_BYTES) {
    throw new Error("主题预览缓存记录无效");
  }
  return { ...value };
}

/**
 * Immutable DreamSkin version previews are cached in the product's private
 * state root. Every file is bounded, hash checked and decoded before reuse.
 */
export function createCommunityPreviewCache({
  stateRoot,
  platform = process.platform,
  security,
  ensureState = ensurePrivateUpdateRoot,
  maxEntries = DEFAULT_MAX_ENTRIES,
  now = Date.now,
} = {}) {
  if (typeof stateRoot !== "string" || !isAbsolute(stateRoot) || resolve(stateRoot) !== stateRoot
    || /[\0\r\n]/.test(stateRoot)) throw new Error("主题预览缓存根目录必须是规范绝对路径");
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 4096) {
    throw new Error("主题预览缓存条目上限无效");
  }
  if (typeof now !== "function") throw new Error("主题预览缓存时钟无效");
  const cacheRoot = join(stateRoot, "community-preview-cache");
  const adapter = platform === "win32" ? security ?? windowsSecurityAdapter() : null;
  const writes = new Map();
  let readyPromise = null;
  let trimPromise = null;

  async function ready() {
    if (readyPromise === null) {
      const attempt = Promise.resolve().then(() => ensureState(
        { stateRoot: cacheRoot },
        { platform, security: adapter },
      )).then(async () => {
        const info = await lstat(cacheRoot);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("主题预览缓存不是安全目录");
      });
      readyPromise = attempt;
      void attempt.catch(() => {
        if (readyPromise === attempt) readyPromise = null;
      });
    }
    return readyPromise;
  }

  function paths(id) {
    if (typeof id !== "string" || !ID.test(id)) throw new Error("主题预览缓存 ID 无效");
    return {
      image: join(cacheRoot, `${id}.image`),
      record: join(cacheRoot, `${id}.json`),
    };
  }

  async function read(id) {
    const target = paths(id);
    await ready();
    const recordInfo = await regularFile(target.record);
    if (recordInfo === null || recordInfo.size > 16 * 1024) return null;
    let record;
    try {
      record = validateRecord(parseBoundedJson((await readBoundedFile(target.record, {
        maxBytes: 16 * 1024,
        label: "主题预览缓存记录",
      })).bytes), id);
      const imageInfo = await regularFile(target.image);
      if (imageInfo === null || imageInfo.size !== record.bytes) return null;
      const { bytes } = await readBoundedFile(target.image, {
        maxBytes: MAX_THUMBNAIL_BYTES,
        label: "主题预览缓存图片",
      });
      const metadata = validateImageMetadata(bytes, { expectedMime: record.mime });
      if (metadata.width !== record.width || metadata.height !== record.height
        || bytes.length !== record.bytes || digest(bytes) !== record.sha256) return null;
      // Record mtimes provide a deterministic LRU approximation across launches.
      await utimes(target.record, new Date(now()), new Date(now())).catch(() => {});
      return { bytes, mime: record.mime, extension: record.extension };
    } catch {
      // A damaged cache entry is an optimization miss, never a preview failure.
      return null;
    }
  }

  async function writeUnlocked(id, bytes, mime) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_THUMBNAIL_BYTES
      || !MIME_EXTENSION.has(mime)) throw new Error("主题预览缓存输入无效");
    const metadata = validateImageMetadata(bytes, { expectedMime: mime });
    const record = validateRecord({
      schemaVersion: 1,
      id,
      mime,
      extension: MIME_EXTENSION.get(mime),
      width: metadata.width,
      height: metadata.height,
      sha256: digest(bytes),
      bytes: bytes.length,
    }, id);
    await ready();
    const target = paths(id);
    const suffix = `${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
    const temporaryImage = `${target.image}.${suffix}`;
    const temporaryRecord = `${target.record}.${suffix}`;
    try {
      await writeFile(temporaryImage, bytes, { flag: "wx", mode: 0o600 });
      await writeFile(temporaryRecord, JSON.stringify(record), { encoding: "utf8", flag: "wx", mode: 0o600 });
      // The temporary files keep their private ACL through rename. Protecting
      // both in one batch avoids two redundant PowerShell helpers per write.
      if (adapter?.batch) {
        await adapter.batch([
          { action: "protect-file", path: temporaryImage },
          { action: "protect-file", path: temporaryRecord },
        ]);
      } else if (adapter) {
        await Promise.all([
          adapter.protectFile(temporaryImage),
          adapter.protectFile(temporaryRecord),
        ]);
      }
      await replaceRegularFile(temporaryImage, target.image);
      await replaceRegularFile(temporaryRecord, target.record);
      await trim().catch(() => {});
      return { ...record };
    } finally {
      await unlink(temporaryImage).catch(() => {});
      await unlink(temporaryRecord).catch(() => {});
    }
  }

  function write(id, bytes, mime) {
    paths(id);
    const previous = writes.get(id) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(() => writeUnlocked(id, bytes, mime));
    writes.set(id, work);
    void work.then(
      () => { if (writes.get(id) === work) writes.delete(id); },
      () => { if (writes.get(id) === work) writes.delete(id); },
    );
    return work;
  }

  async function trimNow() {
    const names = await readdir(cacheRoot);
    const entries = [];
    for (const name of names) {
      const match = /^(ver_[a-z0-9]{8,64})\.json$/.exec(name);
      if (!match || ID.test(match[1]) === false) continue;
      const record = join(cacheRoot, name);
      const info = await regularFile(record);
      if (info !== null) entries.push({ id: match[1], record, mtimeMs: info.mtimeMs });
    }
    if (entries.length <= maxEntries) return;
    entries.sort((first, second) => first.mtimeMs - second.mtimeMs || first.id.localeCompare(second.id));
    for (const entry of entries.slice(0, entries.length - maxEntries)) {
      await unlink(entry.record).catch(() => {});
      await unlink(join(cacheRoot, `${entry.id}.image`)).catch(() => {});
    }
  }

  function trim() {
    if (trimPromise === null) {
      const work = trimNow();
      trimPromise = work;
      void work.then(
        () => { if (trimPromise === work) trimPromise = null; },
        () => { if (trimPromise === work) trimPromise = null; },
      );
    }
    return trimPromise;
  }

  return Object.freeze({ cacheRoot, read, write });
}
