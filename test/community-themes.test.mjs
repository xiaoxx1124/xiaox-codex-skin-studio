import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ZipFile } from "yazl";
import {
  downloadCommunityArtworkPreview, downloadCommunityPreview, downloadCommunityTheme,
  normalizeCommunityList, parseCommunityPackage,
} from "../src/community-themes.mjs";
import { readResponseBytes } from "../src/bounded-fetch.mjs";
import { safeThemeColors } from "../src/theme-safety.mjs";
import { createStudioServices } from "../src/studio-services.mjs";
import { RESOURCE_LIMITS } from "../src/resource-limits.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const PREVIEW_ID = "ver_12345678";
const PREVIEW_PATH = `/v1/themes/${PREVIEW_ID}/preview`;
const PREVIEW_BACKGROUND = `https://api.dreamskin.cc${PREVIEW_PATH}/background`;
const PREVIEW_THUMBNAIL = `https://api.dreamskin.cc${PREVIEW_PATH}/thumbnail`;
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
function png({ width = 640, height = 360 } = {}) {
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.writeUInt32BE(13, 8); bytes.write("IHDR", 12); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  return bytes;
}
function previewMetadata(overrides = {}) {
  return { theme: { schemaVersion: 1, id: "test.one", name: "在线主题", image: "background.png", appearance: "dark",
    colors: { text: "#111111", panel: "#111111", accent: "#112233" }, art: { focusX: 0, focusY: 1 } },
    background: { url: PREVIEW_BACKGROUND, mime: "image/png" },
    safeCss: "*{display:none} @import url(https://bad.invalid)", script: "throw Error('must not execute')", ...overrides };
}
function previewTransport({ metadata = previewMetadata(), artwork = png(), metadataResponse, artworkResponse } = {}) {
  const requests = [];
  return { requests, fetchImpl: async (input, init) => {
    const url = new URL(input);
    requests.push({ url, init });
    assert.equal(url.origin, "https://api.dreamskin.cc");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    if (url.pathname === PREVIEW_PATH) return metadataResponse ? metadataResponse() : Response.json(metadata);
    assert.equal(url.pathname, PREVIEW_PATH + "/thumbnail");
    return artworkResponse ? artworkResponse() : new Response(artwork);
  } };
}
async function fixture({ themeOverride = {}, extra = null, breakHash = false } = {}) {
  const image = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(image);
  image.writeUInt32BE(13, 8); image.write("IHDR", 12); image.writeUInt32BE(640, 16); image.writeUInt32BE(360, 20);
  const theme = { schemaVersion: 1, id: "test.one", name: "测试主题", image: "background.png", appearance: "dark", colors: { text: "#111111", panel: "#111111", accent: "#112233" }, art: { focusX: 0, focusY: 1 }, ...themeOverride };
  const files = new Map([["theme.json", Buffer.from(JSON.stringify(theme))], ["theme.css", Buffer.from("*{display:none} @import url(https://bad.invalid)")], ["background.png", image]]);
  const manifest = { packageVersion: 1, skinApiVersion: 1, themeId: "test.one", publisher: { displayName: "作者" }, license: "Personal Use", files: [...files].map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: breakHash ? "0".repeat(64) : sha(bytes) })) };
  files.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
  if (extra) files.set(extra, Buffer.from("unexpected"));
  const zip = new ZipFile(); const chunks = [];
  const result = new Promise((resolve, reject) => { zip.outputStream.on("data", (chunk) => chunks.push(chunk)); zip.outputStream.on("end", () => resolve(Buffer.concat(chunks))); zip.outputStream.on("error", reject); });
  for (const [name, bytes] of files) zip.addBuffer(bytes, name);
  zip.end(); return result;
}

test("contrast correction preserves valid accents and fixes light and dark palettes", () => {
  assert.equal(safeThemeColors({ surface: "#ffffff", text: "#eeeeee" }).colors.text, "#111111");
  assert.equal(safeThemeColors({ surface: "#111111", text: "#222222" }).colors.text, "#ffffff");
  assert.equal(safeThemeColors({ surface: "#ffffff", text: "#111111" }).adjusted, false);
  assert.equal(safeThemeColors({ accent: "red;display:none" }).colors.accent, "#24c9d7");
});

test("community package converts native image/colors and never returns executable CSS", async () => {
  const result = parseCommunityPackage(await fixture());
  assert.equal(result.colors.text, "#ffffff"); assert.equal(result.colors.surface, "#111111");
  assert.equal(result.appearance, "dark"); assert.equal(result.license, "Personal Use");
  assert.deepEqual(result.previewFocus, { x: 0, y: 100 });
  assert.equal(result.css, undefined); assert.equal(result.adjusted, true);
});

test("package rejects extra executable files, manifest hash mismatch, and unknown schemas", async () => {
  assert.throws(() => parseCommunityPackage(Buffer.from("bad zip")));
  const extra = await fixture({ extra: "payload.js" }); assert.throws(() => parseCommunityPackage(extra), /不受支持/);
  const mismatch = await fixture({ breakHash: true }); assert.throws(() => parseCommunityPackage(mismatch), /摘要/);
  const schema = await fixture({ themeOverride: { schemaVersion: 2 } }); assert.throws(() => parseCommunityPackage(schema), /不兼容/);
});

test("download verifies whole-package digest and disallows redirect fallback", async () => {
  const bytes = await fixture(); let options;
  const fetchImpl = async (_url, input) => { options = input; return new Response(bytes); };
  const result = await downloadCommunityTheme({ id: "ver_12345678", sha256: sha(bytes) }, { fetchImpl });
  assert.equal(result.name, "测试主题"); assert.equal(options.redirect, "error");
  await assert.rejects(downloadCommunityTheme({ id: "ver_12345678", sha256: "0".repeat(64) }, { fetchImpl }), /SHA-256/);
  await assert.rejects(downloadCommunityTheme({ id: "../x", sha256: sha(bytes) }, { fetchImpl }), /ID/);
  await assert.rejects(downloadCommunityTheme({ id: "ver_12345678", sha256: "" }, { fetchImpl }), /SHA-256/);
});

test("online artwork preview fetches metadata and image only, with no archive or executable CSS", async () => {
  const transport = previewTransport();
  const result = await downloadCommunityPreview({ id: PREVIEW_ID }, transport);
  assert.deepEqual(transport.requests.map(({ url }) => url.href), [
    `https://api.dreamskin.cc${PREVIEW_PATH}`, PREVIEW_THUMBNAIL,
  ]);
  assert.equal(result.name, "在线主题");
  assert.equal(result.previewOnly, true);
  assert.equal(result.extension, ".png");
  assert.equal(result.appearance, "dark");
  assert.equal(result.colors.text, "#ffffff");
  assert.equal(result.adjusted, true);
  assert.deepEqual(result.previewFocus, { x: 0, y: 100 });
  assert.deepEqual(result.bytes, png());
  assert.equal(result.dataUrl, `data:image/png;base64,${png().toString("base64")}`);
  for (const key of ["css", "safeCss", "script", "provenance"]) assert.equal(result[key], undefined);
});

test("online artwork preview starts the fixed image request before metadata finishes", async () => {
  const metadataGate = deferred();
  const requests = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    requests.push(url.pathname);
    if (url.pathname === PREVIEW_PATH) {
      await metadataGate.promise;
      return Response.json(previewMetadata());
    }
    assert.equal(url.pathname, PREVIEW_PATH + "/thumbnail");
    return new Response(png());
  };
  const pending = downloadCommunityPreview({ id: PREVIEW_ID }, { fetchImpl });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(requests, [PREVIEW_PATH, PREVIEW_PATH + "/thumbnail"]);
  metadataGate.resolve();
  assert.deepEqual((await pending).bytes, png());
});

test("native catalogue previews fetch only fixed artwork and reuse authenticated fields", async () => {
  const requests = [];
  const item = {
    id: PREVIEW_ID,
    name: "目录主题",
    author: "目录作者",
    license: "目录许可",
    colors: { accent: "#112233", secondary: "#445566", surface: "#101010", text: "#eeeeee" },
    appearance: "dark",
    previewFocus: { x: 25, y: 75 },
  };
  const result = await downloadCommunityArtworkPreview({ id: PREVIEW_ID, item }, {
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      requests.push({ url, init });
      return new Response(png());
    },
  });
  assert.deepEqual(requests.map(({ url }) => url.href), [PREVIEW_THUMBNAIL]);
  assert.equal(requests[0].init.redirect, "error");
  assert.deepEqual(result.bytes, png());
  assert.equal(result.name, item.name);
  assert.equal(result.author, item.author);
  assert.equal(result.license, item.license);
  assert.equal(result.appearance, "dark");
  assert.deepEqual(result.previewFocus, { x: 25, y: 75 });
  assert.equal(result.colors.text, "#eeeeee");
  assert.equal(result.previewOnly, true);
  assert.equal(Object.hasOwn(result, "dataUrl"), false);

  let called = false;
  await assert.rejects(downloadCommunityArtworkPreview({
    id: PREVIEW_ID,
    item: { ...item, id: "ver_other123" },
  }, { fetchImpl: async () => { called = true; return new Response(png()); } }), /元数据不完整/);
  assert.equal(called, false);
});

test("native artwork previews use a persistent cache and fall back to the fixed thumbnail after damage", async () => {
  const item = {
    id: PREVIEW_ID,
    name: "目录主题",
    colors: { surface: "#101010", text: "#eeeeee" },
    appearance: "dark",
    previewFocus: { x: 25, y: 75 },
  };
  let bytes = png();
  let reads = 0, writes = 0;
  const artworkCache = {
    read: async (id) => {
      assert.equal(id, PREVIEW_ID);
      reads += 1;
      return bytes === null ? null : { bytes, mime: "image/png", extension: ".png" };
    },
    write: async (id, value, mime) => {
      assert.equal(id, PREVIEW_ID);
      assert.equal(mime, "image/png");
      writes += 1;
      bytes = Buffer.from(value);
    },
  };
  let requests = 0;
  const network = { fetchImpl: async () => { requests += 1; return new Response(png()); }, artworkCache };
  const cached = await downloadCommunityArtworkPreview({ id: PREVIEW_ID, item }, network);
  assert.deepEqual(cached.bytes, png());
  assert.equal(requests, 0);
  assert.equal(reads, 1);
  assert.equal(writes, 0);

  bytes = null;
  const downloaded = await downloadCommunityArtworkPreview({ id: PREVIEW_ID, item }, network);
  assert.deepEqual(downloaded.bytes, png());
  assert.equal(requests, 1);
  assert.equal(reads, 2);
  assert.equal(writes, 1);
});

test("preview IDs and server-selected image URLs cannot escape the fixed resource origin or path", async () => {
  const invalid = previewTransport();
  await assert.rejects(downloadCommunityPreview({ id: "../outside" }, invalid), /ID/);
  assert.deepEqual(invalid.requests, []);
  for (const url of [
    "https://outside.invalid/image.png", "http://api.dreamskin.cc" + PREVIEW_PATH + "/background",
    "https://api.dreamskin.cc/v1/themes/ver_abcdefgh/preview/background",
    PREVIEW_BACKGROUND + "?redirect=https://outside.invalid", "//api.dreamskin.cc" + PREVIEW_PATH + "/background",
    "file:///C:/private.png", "data:image/png;base64,AAAA",
  ]) {
    const transport = previewTransport({ metadata: previewMetadata({ background: { url, mime: "image/png" } }) });
    await assert.rejects(downloadCommunityPreview({ id: PREVIEW_ID }, transport), /来源无效/);
    assert.deepEqual(transport.requests.map(({ url }) => url.pathname), [PREVIEW_PATH, PREVIEW_PATH + "/thumbnail"],
      "metadata may not redirect artwork beyond the fixed same-origin URL");
  }
});

test("preview metadata is schema and MIME checked before fetching artwork", async () => {
  const base = previewMetadata();
  for (const metadata of [null, {}, { ...base, theme: { ...base.theme, schemaVersion: 2 } },
    { ...base, theme: { ...base.theme, image: "payload.svg" } },
    { ...base, background: { ...base.background, mime: "image/svg+xml" } },
    { ...base, background: { ...base.background, mime: "image/jpeg" } },
  ]) {
    const transport = previewTransport({ metadata });
    await assert.rejects(downloadCommunityPreview({ id: PREVIEW_ID }, transport), /不兼容|来源无效/);
    assert.equal(transport.requests.length, 2);
  }
  const badJson = previewTransport({ metadataResponse: () => new Response("{bad json") });
  await assert.rejects(downloadCommunityPreview({ id: PREVIEW_ID }, badJson), SyntaxError);
  assert.equal(badJson.requests.length, 2);
});

test("preview redirects and HTTP failures fail closed without an archive fallback", async () => {
  for (const status of [302, 404, 503]) {
    const metadataFailure = previewTransport({ metadataResponse: () => new Response("", { status, headers: { location: "https://outside.invalid" } }) });
    await assert.rejects(downloadCommunityPreview({ id: PREVIEW_ID }, metadataFailure), new RegExp(`HTTP ${status}`));
    assert.equal(metadataFailure.requests.length, 2);
    const artworkFailure = previewTransport({ artworkResponse: () => new Response("", { status, headers: { location: "https://outside.invalid" } }) });
    await assert.rejects(downloadCommunityPreview({ id: PREVIEW_ID }, artworkFailure), new RegExp(`HTTP ${status}`));
    assert.equal(artworkFailure.requests.length, 2);
  }
});

test("preview enforces independent metadata and image byte limits before buffering oversized bodies", async () => {
  let metadataCancelled = false, artworkCancelled = false;
  const oversized = (limit, cancelled) => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(1)); }, cancel: cancelled,
  }), { headers: { "content-length": String(limit + 1) } });
  const metadata = previewTransport({ metadataResponse: () => oversized(128 * 1024, () => { metadataCancelled = true; }) });
  await assert.rejects(downloadCommunityPreview({ id: PREVIEW_ID }, metadata), /大小/);
  assert.equal(metadataCancelled, true);
  assert.equal(metadata.requests.length, 2);
  const artwork = previewTransport({ artworkResponse: () => oversized(RESOURCE_LIMITS.assetBytes, () => { artworkCancelled = true; }) });
  await assert.rejects(downloadCommunityPreview({ id: PREVIEW_ID }, artwork), /大小/);
  assert.equal(artworkCancelled, true);
  assert.equal(artwork.requests.length, 2);
});

test("preview rejects non-raster payloads, MIME mismatches and oversized image dimensions", async () => {
  for (const artwork of [Buffer.from("<svg onload='bad()'/>"), png({ width: RESOURCE_LIMITS.imageWidth + 1 }), png({ width: 8000, height: 8000 })]) {
    const transport = previewTransport({ artwork });
    await assert.rejects(downloadCommunityPreview({ id: PREVIEW_ID }, transport), /图片 header|width|pixel/);
  }
  const jpegMetadata = previewMetadata();
  jpegMetadata.theme.image = "background.jpg";
  jpegMetadata.background.mime = "image/jpeg";
  const converted = await downloadCommunityPreview({ id: PREVIEW_ID }, previewTransport({
    metadata: jpegMetadata,
    artwork: png(),
  }));
  assert.equal(converted.extension, ".png", "the thumbnail container may differ from the source artwork");
  assert.match(converted.dataUrl, /^data:image\/png;base64,/);
});

test("streamed oversized responses are cancelled without reading the rest", async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(12)); }, cancel() { cancelled = true; } }));
  await assert.rejects(readResponseBytes(response, 10), /大小限制/);
  assert.equal(cancelled, true);
  await assert.rejects(readResponseBytes(new Response("x", { headers: { "content-length": "-1" } }), 10));
});

test("library list adapts real surface fields and bounds untrusted labels", () => {
  const list = normalizeCommunityList({ total: 1, items: [{ id: "ver_12345678", name: "x".repeat(500), displayMeta: { colors: { panel: "#101010", text: "#fafafa" }, appearance: "light", art: { focusX: 1.4, focusY: -1 } } }] }, { limit: 12 });
  assert.equal(list.items[0].name.length, 80); assert.equal(list.items[0].colors.surface, "#101010");
  assert.equal(list.items[0].appearance, "light");
  assert.deepEqual(list.items[0].previewFocus, { x: 100, y: 0 });
  assert.throws(() => normalizeCommunityList({ items: [{ id: "../bad" }] }, { limit: 12 }), /ID/);
});

test("service accepts only fixed actions and packages authenticated by the catalogue", async () => {
  const service = await createStudioServices({ paths: {}, store: { read: async () => ({ paused: true, schemaVersion: 1, intervalMinutes: 60 }) }, adapters: {} });
  await assert.rejects(service.request({ action: "exec", params: { cmd: "bad" } }), /不支持/);
  await assert.rejects(service.request({ action: "update-status", params: { path: "x" } }), /不支持/);
  await assert.rejects(service.request({ action: "community-install", params: { id: "ver_12345678" } }), /刷新/);
  await service.close();
});

test("the browser studio reuses catalogue metadata, previews only the thumbnail, and caches the result", async (t) => {
  const archive = await fixture();
  const requests = [], published = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    requests.push(url.pathname);
    assert.equal(url.origin, "https://api.dreamskin.cc");
    assert.equal(init.redirect, "error");
    if (url.pathname === "/v1/themes") return Response.json({ total: 1, items: [{ id: PREVIEW_ID, packageSha256: sha(archive) }] });
    if (url.pathname === PREVIEW_PATH + "/thumbnail") return new Response(png());
    assert.equal(url.pathname, `/v1/themes/${PREVIEW_ID}/download`);
    return new Response(archive);
  };
  const service = await createStudioServices({ paths: {}, store: { read: async () => ({ paused: true, schemaVersion: 1, intervalMinutes: 60 }) }, adapters: {},
    communityDeps: { fetchImpl }, publishTheme: async (input) => { published.push(input); return { id: "installed-test" }; } });
  t.after(() => service.close());
  const request = (action, params) => service.request({ action, params });
  await request("community-list", { q: "", sort: "popular", offset: 0 });
  const preview = await request("community-preview", { id: PREVIEW_ID });
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.author, "");
  assert.equal(preview.license, "");
  assert.equal(preview.css, undefined);
  assert.equal(preview.safeCss, undefined);
  assert.deepEqual(published, []);
  assert.deepEqual(requests, ["/v1/themes", PREVIEW_PATH + "/thumbnail"]);
  const warmPreview = await request("community-preview", { id: PREVIEW_ID });
  assert.deepEqual(warmPreview, preview);
  assert.deepEqual(requests, ["/v1/themes", PREVIEW_PATH + "/thumbnail"], "an in-memory preview cache must avoid a second network request");
  const installed = await request("community-install", { id: PREVIEW_ID });
  assert.equal(installed.id, "installed-test");
  assert.equal(requests.at(-1), `/v1/themes/${PREVIEW_ID}/download`);
  assert.equal(published.length, 1);
  assert.equal(published[0].css, undefined);
  assert.equal(published[0].safeCss, undefined);
});
