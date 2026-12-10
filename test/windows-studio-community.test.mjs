import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ZipFile } from "yazl";

import { createWindowsStudioCommunity } from "../src/windows-studio-community.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise((done) => setImmediate(done));
const until = async (condition, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error("condition timed out");
    await tick();
  }
};

function image() {
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(640, 16);
  bytes.writeUInt32BE(360, 20);
  return bytes;
}

async function packageFixture({ name = "社区主题", extraFile } = {}) {
  const bytes = image();
  const definition = { schemaVersion: 1, id: "test.community", name, image: "background.png", appearance: "dark",
    colors: { accent: "#112233", panel: "#101010", text: "#111111" }, art: { focusX: 0.25, focusY: 0.75 } };
  const files = new Map([["theme.json", Buffer.from(JSON.stringify(definition))], ["background.png", bytes], ["theme.css", Buffer.from("*{display:none}")]]);
  files.set("manifest.json", Buffer.from(JSON.stringify({ packageVersion: 1, skinApiVersion: 1, themeId: definition.id,
    publisher: { displayName: "社区作者" }, license: "Personal Use", files: [...files].map(([path, content]) => ({ path, bytes: content.length, sha256: hash(content) })) })));
  if (extraFile) files.set(extraFile, Buffer.from("untrusted script"));
  const archive = new ZipFile();
  const chunks = [];
  const completed = new Promise((resolve, reject) => {
    archive.outputStream.on("data", (chunk) => chunks.push(chunk));
    archive.outputStream.once("end", () => resolve(Buffer.concat(chunks)));
    archive.outputStream.once("error", reject);
  });
  for (const [path, content] of files) archive.addBuffer(content, path);
  archive.end();
  return { zip: await completed, image: bytes, definition };
}

function remoteItem(bytes, { id = "ver_12345678", sha256 = hash(bytes) } = {}) {
  return { id, name: "社区主题", authorDisplayName: "作者", license: "Personal Use", packageSha256: sha256,
    packageBytes: bytes.length, downloadCount: 12,
    displayMeta: { appearance: "dark", colors: { panel: "#121212", text: "#111111" }, art: { focusX: 0.25, focusY: 0.75 } } };
}

async function harness(t, options = {}) {
  const sample = await packageFixture();
  const requests = [], previews = [], installs = [];
  let items = [remoteItem(sample.zip)];
  let total = 1;
  let failList = false;
  let bytes = sample.zip;
  let previewBytes = sample.image;
  let previewOverride = {};
  let failPreview = false;
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    requests.push({ url, init });
    assert.equal(url.origin, "https://api.dreamskin.cc");
    assert.equal(init.redirect, "error");
    if (url.pathname === "/v1/themes") return failList ? new Response("unavailable", { status: 503 }) : Response.json({ items, total });
    if (/^\/v1\/themes\/ver_[a-z0-9]+\/preview$/.test(url.pathname)) {
      return failPreview ? new Response("unavailable", { status: 503 }) : Response.json({
        theme: sample.definition,
        background: { url: url.href + "/background", mime: "image/png" },
        safeCss: "*{display:none} @import url(https://bad.invalid)", script: "throw Error('must never run')",
        ...previewOverride,
      });
    }
    if (/^\/v1\/themes\/ver_[a-z0-9]+\/preview\/thumbnail$/.test(url.pathname)) {
      return failPreview ? new Response("unavailable", { status: 503 }) : new Response(previewBytes);
    }
    assert.match(url.pathname, /^\/v1\/themes\/ver_[a-z0-9]+\/download$/);
    return new Response(bytes);
  };
  const service = createWindowsStudioCommunity({ communityDeps: { fetchImpl },
    makePreview: async (input) => { previews.push(input); return { previewDataUrl: `data:image/png;base64,${input.bytes.toString("base64")}`, previewUnavailable: false }; },
    installTheme: async (input) => { installs.push(input); return { id: "native-theme-12345678", theme: { id: "native-theme-12345678", origin: "user" } }; },
    ...options,
  });
  t.after(() => service.close());
  return {
    service, requests, previews, installs, sample,
    request: (action, params) => service.request({ action, params }),
    list: (params = { q: "", sort: "popular", offset: 0 }) => service.request({ action: "community-list", params }),
    set: (value) => {
      if (value.items) items = value.items;
      if (value.total !== undefined) total = value.total;
      if (value.bytes) bytes = value.bytes;
      if (value.previewBytes) previewBytes = value.previewBytes;
      if (value.previewOverride) previewOverride = value.previewOverride;
      if (value.failList !== undefined) failList = value.failList;
      if (value.failPreview !== undefined) failPreview = value.failPreview;
    },
  };
}

test("online preview uses authenticated catalogue metadata and fixed artwork before a separately verified package install", async (t) => {
  const h = await harness(t);
  await assert.rejects(() => h.request("community-preview", { id: "ver_12345678" }), /刷新主题库/);
  assert.equal(h.requests.length, 0);
  const list = await h.list({ q: "动漫", sort: "recent", offset: 0 });
  assert.equal(list.limit, 12);
  assert.equal(list.hasMore, false);
  assert.equal(h.requests[0].url.searchParams.get("q"), "动漫");
  assert.equal(h.requests[0].url.searchParams.get("sort"), "recent");
  const preview = await h.request("community-preview", { id: list.items[0].id });
  assert.equal(preview.id, "ver_12345678");
  assert.equal(preview.name, "社区主题");
  assert.equal(preview.author, "作者");
  assert.equal(preview.license, "Personal Use");
  assert.equal(preview.appearance, "dark");
  assert.equal(preview.adjusted, true);
  assert.deepEqual(preview.previewFocus, { x: 25, y: 75 });
  assert.match(preview.previewDataUrl, /^data:image\/png;base64,/);
  assert.equal(preview.css, undefined);
  assert.equal(preview.safeCss, undefined);
  assert.equal(preview.script, undefined);
  assert.equal(preview.previewOnly, true);
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.requests.slice(1).map(({ url }) => url.pathname), [
    "/v1/themes/ver_12345678/preview/thumbnail",
  ]);
  assert.equal(h.installs.length, 0, "looking at artwork must never publish a local theme");
  assert.deepEqual(h.previews[0].bytes, h.sample.image);
  assert.deepEqual(await h.request("community-preview", { id: list.items[0].id }), preview);
  assert.equal(h.requests.length, 2, "reselecting a cached preview must not download artwork again");
  const installed = await h.request("community-install", { id: list.items[0].id });
  assert.deepEqual(installed, { id: "native-theme-12345678", themeId: "native-theme-12345678", sourcePackageId: "ver_12345678",
    theme: { id: "native-theme-12345678", origin: "user" }, applied: false });
  assert.equal(h.requests.length, 3);
  assert.equal(h.requests[2].url.pathname, "/v1/themes/ver_12345678/download", "the archive is downloaded only after install is requested");
  assert.equal(h.installs.length, 1);
  assert.deepEqual(h.installs[0].bytes, h.sample.image);
  assert.deepEqual(h.installs[0].provenance, { provider: "dreamskin", packageId: "ver_12345678", sha256: hash(h.sample.zip) });
  assert.equal(h.installs[0].css, undefined);
  assert.equal(h.installs[0].dataUrl, undefined);
  await h.request("community-install", { id: list.items[0].id });
  assert.equal(h.requests.length, 3, "a repeated install reuses only an independently verified archive");
});

test("different online previews run concurrently while duplicate in-flight requests are shared", async (t) => {
  const gates = new Map(), starts = [];
  const h = await harness(t, { makePreview: async ({ themeId }) => {
    starts.push(themeId);
    const gate = deferred();
    gates.set(themeId, gate);
    await gate.promise;
    return { previewDataUrl: "data:image/png;base64,", previewUnavailable: false };
  } });
  h.set({ total: 2, items: [
    remoteItem(h.sample.zip, { id: "ver_aaaaaaaa" }),
    remoteItem(h.sample.zip, { id: "ver_bbbbbbbb" }),
  ] });
  await h.list();
  const first = h.request("community-preview", { id: "ver_aaaaaaaa" });
  const duplicate = h.request("community-preview", { id: "ver_aaaaaaaa" });
  const second = h.request("community-preview", { id: "ver_bbbbbbbb" });
  await until(() => starts.length === 2);
  assert.deepEqual(starts.sort(), ["ver_aaaaaaaa", "ver_bbbbbbbb"]);
  assert.equal(h.requests.filter(({ url }) => url.pathname.endsWith("/preview/thumbnail")).length, 2,
    "the duplicate request must share the same in-flight preview rather than download again");
  gates.get("ver_aaaaaaaa").resolve();
  gates.get("ver_bbbbbbbb").resolve();
  const [a, duplicateResult, b] = await Promise.all([first, duplicate, second]);
  assert.equal(a.id, "ver_aaaaaaaa");
  assert.deepEqual(duplicateResult, a);
  assert.equal(b.id, "ver_bbbbbbbb");
});

test("failed directory refresh and changed digests invalidate previously cached packages", async (t) => {
  const h = await harness(t);
  await h.list();
  await h.request("community-preview", { id: "ver_12345678" });
  await h.request("community-install", { id: "ver_12345678" });
  h.set({ failList: true });
  await assert.rejects(() => h.list(), /HTTP 503/);
  const requests = h.requests.length;
  await assert.rejects(() => h.request("community-install", { id: "ver_12345678" }), /刷新主题库/);
  assert.equal(h.requests.length, requests);
  h.set({ failList: false, items: [remoteItem(h.sample.zip, { sha256: "0".repeat(64) })] });
  await h.list();
  const beforePreview = h.requests.length;
  assert.equal((await h.request("community-preview", { id: "ver_12345678" })).previewOnly, true);
  assert.equal(h.requests.length, beforePreview + 1, "refresh invalidates the old artwork preview too");
  await assert.rejects(() => h.request("community-install", { id: "ver_12345678" }), /SHA-256/);
  assert.equal(h.installs.length, 1, "a changed digest can never reuse the previously verified package");
});

test("pagination accumulates only authenticated entries for the same search and a new search removes old trust", async (t) => {
  const h = await harness(t);
  h.set({ total: 25 });
  assert.equal((await h.list()).hasMore, true);
  h.set({ items: [remoteItem(h.sample.zip, { id: "ver_abcdefgh" })] });
  await h.list({ q: "", sort: "popular", offset: 12 });
  await h.request("community-preview", { id: "ver_12345678" });
  h.set({ total: 0 });
  const normalized = await h.list({ q: "new search", sort: "recent", offset: 0 });
  assert.equal(normalized.total, 1, "an inconsistent API count cannot be smaller than the current page");
  assert.equal(normalized.hasMore, false);
  await assert.rejects(() => h.request("community-preview", { id: "ver_12345678" }), /刷新主题库/);
});

test("additional URLs, paths, scripts, malformed IDs and invalid search options fail before network or publishing", async (t) => {
  const h = await harness(t);
  for (const request of [
    { action: "community-list", params: { q: "", sort: "popular", offset: 0, url: "https://outside.invalid" } },
    { action: "community-list", params: { q: "x".repeat(65), sort: "popular", offset: 0 } },
    { action: "community-list", params: { q: "bad\nsearch", sort: "popular", offset: 0 } },
    { action: "community-list", params: { q: "", sort: "unknown", offset: 0 } },
    { action: "community-list", params: { q: "", sort: "recent", offset: -1 } },
    { action: "community-install", params: { id: "ver_12345678", storeRoot: "outside" } },
    { action: "community-preview", params: { id: "../../outside" } },
    { action: "__proto__", params: {} },
  ]) await assert.rejects(() => h.service.request(request));
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.installs, []);
});

test("missing directory hashes and executable package additions are never installable", async (t) => {
  const h = await harness(t);
  h.set({ items: [remoteItem(h.sample.zip, { sha256: "" })] });
  await h.list();
  assert.equal((await h.request("community-preview", { id: "ver_12345678" })).previewOnly, true,
    "a missing archive digest must not prevent a separate image-only preview");
  assert.equal(h.requests.some(({ url }) => url.pathname.endsWith("/download")), false);
  await assert.rejects(() => h.request("community-install", { id: "ver_12345678" }), /校验摘要/);
  const malicious = await packageFixture({ extraFile: "payload.js" });
  h.set({ items: [remoteItem(malicious.zip)], bytes: malicious.zip });
  await h.list();
  await assert.rejects(() => h.request("community-install", { id: "ver_12345678" }), /不受支持/);
  assert.equal(h.previews.length, 1);
  assert.deepEqual(h.installs, []);
});

test("a failed online preview never falls back to downloading or installing the archive", async (t) => {
  const h = await harness(t);
  await h.list();
  h.set({ failPreview: true });
  await assert.rejects(() => h.request("community-preview", { id: "ver_12345678" }), /HTTP 503/);
  assert.equal(h.requests.some(({ url }) => url.pathname.endsWith("/download")), false);
  assert.deepEqual(h.previews, []);
  assert.deepEqual(h.installs, []);
  h.set({ failPreview: false });
  assert.equal((await h.request("community-preview", { id: "ver_12345678" })).previewOnly, true,
    "a retry must recover instead of caching a failed preview");
});

test("fixed artwork paths reject malformed preview images before native decoding or package publishing", async (t) => {
  const h = await harness(t);
  await h.list();
  h.set({ previewBytes: Buffer.from("<svg onload='bad()'/>") });
  await assert.rejects(() => h.request("community-preview", { id: "ver_12345678" }), /图片 header/);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests.at(-1).url.href, "https://api.dreamskin.cc/v1/themes/ver_12345678/preview/thumbnail");
  assert.deepEqual(h.previews, []);
  assert.deepEqual(h.installs, []);
  assert.equal(h.requests.some(({ url }) => url.origin !== "https://api.dreamskin.cc" || url.pathname.endsWith("/download")), false);
});

test("fresh catalogue metadata and artwork replace cached preview labels after refresh", async (t) => {
  const h = await harness(t);
  await h.list();
  await h.request("community-preview", { id: "ver_12345678" });
  h.set({ items: [{ ...remoteItem(h.sample.zip), name: "更新后的在线图片", authorDisplayName: "新作者", license: "新许可" }] });
  await h.list();
  const refreshed = await h.request("community-preview", { id: "ver_12345678" });
  assert.equal(refreshed.name, "更新后的在线图片");
  assert.equal(refreshed.author, "新作者");
  assert.equal(refreshed.license, "新许可");
  assert.equal(h.requests.filter(({ url }) => url.pathname.endsWith("/preview/thumbnail")).length, 2);
});

test("online previews do not block verified installs, and close drains every accepted preview", async (t) => {
  const gate = deferred(), started = deferred();
  let installCount = 0;
  const h = await harness(t, { makePreview: async () => {
    started.resolve();
    await gate.promise;
    return { previewDataUrl: "data:image/png;base64,", previewUnavailable: false };
  }, installTheme: async () => { installCount++; return { id: "native-id", theme: {} }; } });
  await h.list();
  const preview = h.request("community-preview", { id: "ver_12345678" });
  const install = h.request("community-install", { id: "ver_12345678" });
  await started.promise;
  await install;
  assert.equal(installCount, 1, "preview artwork must not serialize the independently verified archive install");
  let closed = false;
  const close = h.service.close().then(() => { closed = true; });
  await tick();
  assert.equal(closed, false);
  await assert.rejects(() => h.list(), /正在关闭/);
  gate.resolve();
  await Promise.all([preview, install, close]);
  assert.equal(installCount, 1);
  assert.equal(closed, true);
});
