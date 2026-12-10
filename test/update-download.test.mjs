import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadVerifiedUpdate, privateUpdateDownloadDirectory, verifyDownloadedFile } from "../src/update-download.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "heige-stream-update-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = await privateUpdateDownloadDirectory(root, "workbuddy");
  return { root, directory, path: join(directory, "download.exe") };
}

test("installation payloads stream to exclusive private files and are verified before publication", async (t) => {
  const { path } = await fixture(t);
  const bytes = Buffer.alloc(4096, 7);
  let request;
  const options = { algorithm: "sha256", expectedDigest: sha256(bytes), maxBytes: 8192 };
  await downloadVerifiedUpdate("https://official.example/package.exe", path, { ...options, fetchImpl: async (url, input) => {
    request = { url, input };
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes.subarray(0, 1000)); controller.enqueue(bytes.subarray(1000)); controller.close(); } }));
  } });
  assert.equal(request.input.redirect, "error");
  assert.deepEqual(await readFile(path), bytes);
  assert.deepEqual(await verifyDownloadedFile(path, options), { bytes: bytes.length });
});

test("wrong downloaded digests remove temporary bytes and never leave an installable file", async (t) => {
  const { path } = await fixture(t);
  await assert.rejects(downloadVerifiedUpdate("https://official.example/package.exe", path, {
    algorithm: "sha256", expectedDigest: sha256(Buffer.from("expected")), fetchImpl: async () => new Response("replacement"),
  }), /摘要不匹配/);
  await assert.rejects(access(path), /ENOENT/);
});

test("streamed payloads stop at the byte cap even without a Content-Length header", async (t) => {
  const { path } = await fixture(t);
  let cancelled = false;
  await assert.rejects(downloadVerifiedUpdate("https://official.example/package.exe", path, {
    algorithm: "sha256", expectedDigest: sha256(Buffer.from("x")), maxBytes: 10,
    fetchImpl: async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.alloc(11)); }, cancel() { cancelled = true; } })),
  }), /大小限制/);
  assert.equal(cancelled, true);
  await assert.rejects(access(path), /ENOENT/);
});

test("invalid length declarations and redirects are rejected before creating a destination", async (t) => {
  const { path } = await fixture(t);
  for (const response of [new Response("x", { headers: { "content-length": "999" } }), new Response("x", { status: 302 }), new Response("x", { headers: { "content-length": "-1" } })]) {
    await assert.rejects(downloadVerifiedUpdate("https://official.example/package.exe", path, {
      algorithm: "sha256", expectedDigest: sha256(Buffer.from("x")), maxBytes: 10, fetchImpl: async () => response,
    }));
    await assert.rejects(access(path), /ENOENT/);
  }
});

test("cancellation drains the reader and cleans partial downloads", async (t) => {
  const { path } = await fixture(t);
  const controller = new AbortController();
  let cancelStream;
  const started = new Promise((resolve) => { cancelStream = resolve; });
  const downloading = downloadVerifiedUpdate("https://official.example/package.exe", path, {
    algorithm: "sha256", expectedDigest: sha256(Buffer.from("x")), signal: controller.signal,
    fetchImpl: async () => new Response(new ReadableStream({ start(stream) { stream.enqueue(Buffer.from("x")); cancelStream(); } })),
  });
  await started;
  controller.abort(new Error("cancelled by caller"));
  await assert.rejects(downloading, /cancelled/);
  await assert.rejects(access(path), /ENOENT/);
});
