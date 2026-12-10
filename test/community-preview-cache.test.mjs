import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { createCommunityPreviewCache } from "../src/community-preview-cache.mjs";

function png(width = 640, height = 360) {
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

async function fixture(t, options = {}) {
  const parent = await realpath(tmpdir());
  const temporary = await realpath(await mkdtemp(join(parent, "xiaox-preview-cache-")));
  t.after(async () => {
    assert.equal(dirname(temporary).toLowerCase(), parent.toLowerCase());
    assert.match(temporary.slice(parent.length + 1), /^xiaox-preview-cache-/);
    await rm(temporary, { recursive: true, force: true });
  });
  const stateRoot = join(temporary, "private-state");
  const cacheRoot = join(stateRoot, "community-preview-cache");
  const ensured = [], protectedFiles = [], protectedBatches = [];
  const security = {
    protectDirectory: async () => {},
    verifyDirectory: async () => {},
    protectFile: async (path) => { protectedFiles.push(path); },
    verifyFile: async () => {},
    batch: async (operations) => {
      protectedBatches.push(operations);
      for (const operation of operations) {
        assert.deepEqual(Object.keys(operation).sort(), ["action", "path"]);
        assert.equal(operation.action, "protect-file");
        protectedFiles.push(operation.path);
      }
      return operations.map(() => ({ action: "protect-file", status: "ok" }));
    },
  };
  const ensureState = async (selected, settings) => {
    ensured.push({ selected, settings });
    await mkdir(selected.stateRoot, { recursive: true });
  };
  return {
    temporary,
    stateRoot,
    cacheRoot,
    ensured,
    protectedFiles,
    protectedBatches,
    security,
    cache: createCommunityPreviewCache({
      stateRoot,
      platform: "win32",
      security,
      ensureState,
      ...options,
    }),
  };
}

test("preview cache persists verified artwork and re-checks the private root only once", async (t) => {
  const h = await fixture(t);
  const bytes = png();
  const record = await h.cache.write("ver_12345678", bytes, "image/png");
  assert.equal(record.sha256, createHash("sha256").update(bytes).digest("hex"));
  const loaded = await h.cache.read("ver_12345678");
  assert.deepEqual(loaded, { bytes, mime: "image/png", extension: ".png" });
  assert.equal(h.ensured.length, 1);
  assert.equal(h.ensured[0].selected.stateRoot, h.cacheRoot);
  assert.equal(h.ensured[0].settings.platform, "win32");
  assert.equal(h.ensured[0].settings.security, h.security);
  assert.equal(h.protectedBatches.length, 1);
  assert.equal(h.protectedBatches[0].length, 2);
  assert.equal(h.protectedFiles.length, 2);
  assert(h.protectedFiles.every((path) => path.startsWith(h.cacheRoot)));
});

test("damaged or tampered records are misses and a later valid write repairs them", async (t) => {
  const h = await fixture(t);
  const id = "ver_12345678";
  const bytes = png();
  await h.cache.write(id, bytes, "image/png");
  const imagePath = join(h.cacheRoot, `${id}.image`);
  const recordPath = join(h.cacheRoot, `${id}.json`);
  await writeFile(imagePath, png(320, 180));
  assert.equal(await h.cache.read(id), null);

  await h.cache.write(id, bytes, "image/png");
  const record = JSON.parse(await readFile(recordPath, "utf8"));
  await writeFile(recordPath, JSON.stringify({ ...record, unexpected: true }));
  assert.equal(await h.cache.read(id), null);

  await h.cache.write(id, bytes, "image/png");
  assert.deepEqual(await h.cache.read(id), { bytes, mime: "image/png", extension: ".png" });
});

test("cache entry count is bounded and recently read entries survive trimming", async (t) => {
  let clock = Date.now() + 60_000;
  const h = await fixture(t, { maxEntries: 2, now: () => clock });
  await h.cache.write("ver_aaaaaaaa", png(10, 10), "image/png");
  await h.cache.write("ver_bbbbbbbb", png(20, 20), "image/png");
  clock += 10_000;
  assert.deepEqual((await h.cache.read("ver_aaaaaaaa")).bytes, png(10, 10));
  clock += 10_000;
  await h.cache.write("ver_cccccccc", png(30, 30), "image/png");

  await assert.rejects(() => lstat(join(h.cacheRoot, "ver_bbbbbbbb.json")), { code: "ENOENT" });
  await assert.rejects(() => lstat(join(h.cacheRoot, "ver_bbbbbbbb.image")), { code: "ENOENT" });
  assert.deepEqual((await h.cache.read("ver_aaaaaaaa")).bytes, png(10, 10));
  assert.deepEqual((await h.cache.read("ver_cccccccc")).bytes, png(30, 30));
});

test("invalid IDs, formats and impossible limits fail before creating a cache root", async (t) => {
  const h = await fixture(t);
  assert.throws(() => h.cache.write("../outside", png(), "image/png"), /ID/);
  await assert.rejects(h.cache.write("ver_12345678", png(), "image/svg+xml"), /输入无效/);
  await assert.rejects(h.cache.write("ver_12345678", Buffer.from("<svg/>"), "image/png"), /图片 header/);
  await assert.rejects(() => h.cache.read("ver_short"), /ID/);
  assert.equal(h.ensured.length, 0);
  await assert.rejects(() => lstat(h.cacheRoot), { code: "ENOENT" });
  assert.throws(() => createCommunityPreviewCache({ stateRoot: h.stateRoot, platform: "win32", maxEntries: 0 }), /条目上限/);
});
