import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { validateImageMetadata } from "../src/image-metadata.mjs";
import { createWindowsImagePreviewConverter } from "../src/windows-image-preview.mjs";

const payloadRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const art = await readFile(join(payloadRoot, "themes", "wuthering-tide", "hero.webp"));
const png = await readFile(join(payloadRoot, "assets", "windows-previews", "wuthering-tide.png"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const onlyWindows = { skip: process.platform !== "win32" };

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const temporary = await realpath(await mkdtemp(join(parent, "xiaox-image-preview-")));
  t.after(async () => {
    assert.equal(dirname(temporary).toLowerCase(), parent.toLowerCase());
    assert.match(temporary.slice(parent.length + 1), /^xiaox-image-preview-/);
    await rm(temporary, { recursive: true, force: true });
  });
  return { temporary, paths: { stateRoot: join(temporary, "private") } };
}

test("native PNG previews pass through without creating state or invoking a decoder", async (t) => {
  const { paths } = await fixture(t);
  const convert = createWindowsImagePreviewConverter({ payloadRoot, paths,
    ensureState: () => { throw new Error("must not initialize"); },
    execFileImpl: () => { throw new Error("must not execute"); } });
  const result = await convert({ bytes: png, mime: "image/png" });
  assert.equal(result.bytes, png);
  assert.equal(result.mime, "image/png");
  await assert.rejects(readdir(paths.stateRoot), { code: "ENOENT" });
});

test("production bundled WebP decoder produces a bounded PNG and cleans its private job", onlyWindows, async (t) => {
  const { paths } = await fixture(t);
  const before = hash(art);
  const convert = createWindowsImagePreviewConverter({ payloadRoot, paths });
  const result = await convert({ bytes: art, mime: "image/webp", themeId: "wuthering-tide", origin: "user" });
  const image = validateImageMetadata(result.bytes, { expectedMime: "image/png" });
  assert.equal(result.mime, "image/png");
  assert.ok(Math.max(image.width, image.height) <= 960);
  assert.ok(result.bytes.length > 1000);
  assert.equal(hash(art), before);
  assert.deepEqual(await readdir(paths.stateRoot), []);
});

test("preview decoder rejects a replaced executable before creating any private state", onlyWindows, async (t) => {
  const { temporary, paths } = await fixture(t);
  const alteredPayload = join(temporary, "payload");
  await mkdir(join(alteredPayload, "runtime", "webp"), { recursive: true });
  await writeFile(join(alteredPayload, "runtime", "webp", "dwebp.exe"), "untrusted executable");
  const convert = createWindowsImagePreviewConverter({ payloadRoot: alteredPayload, paths,
    ensureState: () => { throw new Error("must not initialize"); },
    execFileImpl: () => { throw new Error("must not execute"); } });
  await assert.rejects(convert({ bytes: art, mime: "image/webp" }), /摘要不匹配/);
  await assert.rejects(readdir(paths.stateRoot), { code: "ENOENT" });
});

test("preview rejects an invalid or MIME-mismatched image before invoking native code", async (t) => {
  const { paths } = await fixture(t);
  const convert = createWindowsImagePreviewConverter({ payloadRoot, paths,
    ensureState: () => { throw new Error("must not initialize"); },
    execFileImpl: () => { throw new Error("must not execute"); } });
  await assert.rejects(convert({ bytes: Buffer.from("not an image"), mime: "image/webp" }), /header|图片/);
  await assert.rejects(convert({ bytes: png, mime: "image/webp" }), /MIME/);
  await assert.rejects(convert({ bytes: art, mime: "text/html" }), /格式无效/);
  await assert.rejects(readdir(paths.stateRoot), { code: "ENOENT" });
});

test("corrupt WebP decoding fails cleanly without leaving input artwork on disk", onlyWindows, async (t) => {
  const { paths } = await fixture(t);
  const invalid = Buffer.alloc(30);
  invalid.write("RIFF", 0, "ascii"); invalid.writeUInt32LE(22, 4);
  invalid.write("WEBPVP8X", 8, "ascii"); invalid.writeUInt32LE(10, 16);
  invalid.writeUIntLE(639, 24, 3); invalid.writeUIntLE(359, 27, 3);
  const convert = createWindowsImagePreviewConverter({ payloadRoot, paths });
  await assert.rejects(convert({ bytes: invalid, mime: "image/webp" }), /解码失败/);
  assert.deepEqual(await readdir(paths.stateRoot), []);
});

test("decoder output with unexpected dimensions is rejected and cleaned", onlyWindows, async (t) => {
  const { paths } = await fixture(t);
  let called = false;
  const convert = createWindowsImagePreviewConverter({ payloadRoot, paths, execFileImpl: async (file, args, options) => {
    called = true;
    assert.equal(file, join(payloadRoot, "runtime", "webp", "dwebp.exe"));
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.ok(options.timeout <= 15000);
    assert.equal(dirname(args[0]), options.cwd);
    assert.equal(dirname(args.at(-1)), options.cwd);
    await writeFile(args.at(-1), png);
    return { stdout: "", stderr: "" };
  } });
  await assert.rejects(convert({ bytes: art, mime: "image/webp" }), /尺寸不匹配/);
  assert.equal(called, true);
  assert.deepEqual(await readdir(paths.stateRoot), []);
});
