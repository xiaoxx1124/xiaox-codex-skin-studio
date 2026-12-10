import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ZipFile } from "yazl";

import { createWindowsStudioSkins, WINDOWS_STUDIO_SKIN_ACTIONS } from "../src/windows-studio-skins.mjs";
import { resolveStudioPaths } from "../src/constants.mjs";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const wrapperSource = await readFile(new URL("../scripts/windows/studio-skin-action.ps1", import.meta.url));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const tick = () => new Promise((done) => setImmediate(done));
const deferred = () => { let resolvePromise; const promise = new Promise((done) => { resolvePromise = done; }); return { promise, resolve: resolvePromise }; };

function png(width = 640, height = 360) {
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function webp() {
  const bytes = Buffer.alloc(30);
  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(22, 4);
  bytes.write("WEBPVP8X", 8, "ascii");
  bytes.writeUInt32LE(10, 16);
  bytes.writeUIntLE(639, 24, 3);
  bytes.writeUIntLE(359, 27, 3);
  return bytes;
}

const jpeg = () => Buffer.from("ffd8ffc0000b080002000301011100ffd9", "hex");

async function theme(root, { id = "example-theme", name = "Example theme", bytes = png(), extension = ".png", extra = {} } = {}) {
  const path = join(root, id);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const manifest = { schemaVersion: 1, id, name, hero: `hero${extension}`, ...extra };
  await writeFile(join(path, "theme.json"), JSON.stringify(manifest), { mode: 0o600 });
  await writeFile(join(path, manifest.hero), bytes, { mode: 0o600 });
  return { id, name, bytes, manifest, path };
}

async function communityPackage({ bytes = png(), extension = ".png" } = {}) {
  const manifest = { schemaVersion: 1, id: "xiaox.community", name: "社区个人主题", image: `background${extension}`,
    appearance: "dark", colors: { accent: "#112233", panel: "#101010", text: "#ffffff" }, art: { focusX: 0.2, focusY: 0.8 } };
  const files = new Map([["theme.json", Buffer.from(JSON.stringify(manifest))], [manifest.image, bytes]]);
  files.set("manifest.json", Buffer.from(JSON.stringify({ packageVersion: 1, skinApiVersion: 1, themeId: manifest.id,
    publisher: { displayName: "测试作者" }, license: "Personal Use", files: [...files].map(([path, content]) => ({ path, bytes: content.length, sha256: digest(content) })) })));
  const archive = new ZipFile();
  const chunks = [];
  const done = new Promise((resolve, reject) => { archive.outputStream.on("data", (chunk) => chunks.push(chunk)); archive.outputStream.once("end", () => resolve(Buffer.concat(chunks))); archive.outputStream.once("error", reject); });
  for (const [path, content] of files) archive.addBuffer(content, path);
  archive.end();
  return done;
}

function communityTransport(bytes, requests, { artwork = png(), extension = ".png" } = {}) {
  return async (input, options) => {
    const url = new URL(input);
    requests.push({ url, options });
    assert.equal(url.origin, "https://api.dreamskin.cc");
    assert.equal(options.redirect, "error");
    if (url.pathname === "/v1/themes") return Response.json({ total: 1, items: [{ id: "ver_12345678", name: "社区个人主题",
      authorDisplayName: "测试作者", license: "Personal Use", packageSha256: digest(bytes), packageBytes: bytes.length }] });
    if (url.pathname === "/v1/themes/ver_12345678/preview") return Response.json({
      theme: { schemaVersion: 1, id: "xiaox.community", name: "社区个人主题", image: `background${extension}`,
        appearance: "dark", colors: { accent: "#112233", panel: "#101010", text: "#ffffff" }, art: { focusX: 0.2, focusY: 0.8 } },
      background: { url: url.href + "/background", mime: extension === ".webp" ? "image/webp" : "image/png" },
      safeCss: "*{display:none}",
    });
    if (url.pathname === "/v1/themes/ver_12345678/preview/thumbnail") return new Response(artwork);
    assert.equal(url.pathname, "/v1/themes/ver_12345678/download");
    return new Response(bytes);
  };
}

function flowResult(action, themeId) {
  return {
    schemaVersion: 1,
    action,
    mode: { "skin-apply": "active", "skin-pause": "paused", "skin-resume": "active", "skin-restore": "restoring" }[action],
    persistenceEnabled: false,
    themeId: themeId ?? null,
    completion: "complete",
    bootstrapIdempotent: false,
    ...(["skin-apply", "skin-restore"].includes(action) ? { reopenLauncher: { installed: action === "skin-apply", error: null } } : {}),
  };
}

async function fixture(t, overrides = {}) {
  const temporaryParent = await realpath(tmpdir());
  const temporary = await realpath(await mkdtemp(join(temporaryParent, "xiaox-studio-skins-")));
  t.after(async () => {
    // Cleanup is limited to this test's freshly created, verified temporary directory.
    assert.equal(dirname(temporary).toLowerCase(), temporaryParent.toLowerCase());
    assert.match(temporary.slice(temporaryParent.length + 1), /^xiaox-studio-skins-/);
    await rm(temporary, { recursive: true, force: true });
  });
  const payloadRoot = join(temporary, "payload");
  const stateRoot = join(temporary, "private");
  const paths = { stateRoot, statePath: join(stateRoot, "state.json"), sessionPath: join(stateRoot, "session.json"), userThemesRoot: join(stateRoot, "themes") };
  const bundledRoot = join(payloadRoot, "themes");
  const previewRoot = join(payloadRoot, "assets", "windows-previews");
  await mkdir(bundledRoot, { recursive: true });
  await mkdir(join(payloadRoot, "scripts", "windows", "lib"), { recursive: true });
  await mkdir(join(payloadRoot, "runtime"));
  await writeFile(join(payloadRoot, "scripts", "windows", "studio-skin-action.ps1"), wrapperSource);
  await writeFile(join(payloadRoot, "runtime", "node.exe"), "test fixture; never executed");
  const calls = [], protection = [], writes = [];
  const security = Object.fromEntries(["protectDirectory", "verifyDirectory", "protectFile", "verifyFile"].map((action) => [action, async (path) => { protection.push({ action, path }); }]));
  const ensureState = async (selected, options) => {
    writes.push({ path: selected.stateRoot, options });
    await mkdir(selected.stateRoot, { recursive: true, mode: 0o700 });
  };
  const options = {
    payloadRoot, paths, platform: "win32", security, ensureState, previewConverter: null,
    env: { ...process.env, SystemRoot: process.env.SystemRoot || "C:\\Windows" },
    readState: async () => null,
    readSession: async () => null,
    withLibraryLock: async (_operation, action) => action(),
    withCodexLock: async (_operation, action) => action(),
    withWorkBuddyLock: async (_operation, action) => action(),
    execFileImpl: async (executable, args, execution) => {
      calls.push({ executable, args, execution });
      const action = args[args.indexOf("-Action") + 1];
      const themeId = args.includes("-Theme") ? args[args.indexOf("-Theme") + 1] : undefined;
      return { stdout: JSON.stringify(flowResult(action, themeId)), stderr: "" };
    },
    ...overrides,
  };
  const service = createWindowsStudioSkins(options);
  t.after(() => service.close());
  const request = (action, params = {}) => service.request({ action, params });
  const addPreview = async (source, bytes = png(480, 300)) => {
    await mkdir(previewRoot, { recursive: true });
    const entry = { id: source.id, sourcePath: `themes/${source.id}/${source.manifest.hero}`, sourceSha256: digest(source.bytes),
      previewPath: `assets/windows-previews/${source.id}.png`, previewSha256: digest(bytes), width: 480, height: 300 };
    const index = { schemaVersion: 1, width: 480, height: 300, themes: [entry] };
    await writeFile(join(previewRoot, `${source.id}.png`), bytes);
    await writeFile(join(previewRoot, "index.json"), JSON.stringify(index));
    return { index, entry, bytes };
  };
  return { temporary, payloadRoot, bundledRoot, previewRoot, paths, service, request, options, calls, protection, writes, addPreview };
}

test("gallery and local status list validated themes without creating state, starting a client or leaking credentials", async (t) => {
  const h = await fixture(t, {
    readState: async () => ({ selectedThemeId: "example-theme", lastNonNativeThemeId: "example-theme", persistenceEnabled: true, revision: 5,
      controlToken: "secret-token", lastTransitionNonce: "secret-nonce" }),
    readSession: async () => ({ mode: "paused", activeThemeId: "example-theme", process: { pid: 123, executablePath: "secret-path" } }),
  });
  await theme(h.bundledRoot);
  const result = await h.request("skin-list");
  assert.equal(result.themes.length, 1);
  assert.equal(result.themes[0].origin, "bundled");
  assert.match(result.themes[0].previewDataUrl, /^data:image\/png;base64,/);
  assert.deepEqual(result.state, { initialized: true, selectedThemeId: "example-theme", lastNonNativeThemeId: "example-theme", persistenceEnabled: true,
    revision: 5, mode: "paused", activeThemeId: "example-theme" });
  assert.deepEqual(await h.request("skin-status"), { state: result.state });
  assert.doesNotMatch(JSON.stringify(result), /secret|controlToken|lastTransitionNonce|executablePath|"pid"/);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.writes, []);
  await assert.rejects(() => lstat(h.paths.stateRoot), { code: "ENOENT" });
});

test("all real bundled skins have verified PNG previews for the native Windows gallery", async (t) => {
  const h = await fixture(t);
  const service = createWindowsStudioSkins({ ...h.options, payloadRoot: repositoryRoot });
  t.after(() => service.close());
  const result = await service.request({ action: "skin-list", params: {} });
  assert.equal(result.themes.length, 13);
  assert.equal(new Set(result.themes.map(({ id }) => id)).size, 13);
  for (const item of result.themes) {
    assert.equal(item.origin, "bundled");
    assert.equal(item.previewUnavailable, false);
    assert.match(item.previewDataUrl, /^data:image\/png;base64,/);
  }
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.writes, []);
});

test("gallery uses the PNG only when its manifest, source and preview SHA-256 agree", async (t) => {
  const h = await fixture(t);
  const source = await theme(h.bundledRoot, { bytes: webp(), extension: ".webp" });
  const preview = await h.addPreview(source);
  const result = await h.request("skin-list");
  assert.equal(result.themes[0].previewDataUrl, `data:image/png;base64,${preview.bytes.toString("base64")}`);
  await writeFile(join(h.previewRoot, `${source.id}.png`), png(479, 300));
  await assert.rejects(() => h.request("skin-list"), /完整性校验/);
  await writeFile(join(h.previewRoot, `${source.id}.png`), preview.bytes);
  preview.entry.sourceSha256 = "0".repeat(64);
  await writeFile(join(h.previewRoot, "index.json"), JSON.stringify(preview.index));
  await assert.rejects(() => h.request("skin-list"), /源图不匹配/);
  preview.entry.previewPath = "../../outside.png";
  await writeFile(join(h.previewRoot, "index.json"), JSON.stringify(preview.index));
  await assert.rejects(() => h.request("skin-list"), /无效主题/);
  assert.deepEqual(h.calls, []);
});

test("user themes keep their validated image MIME and origin, with an explicit WebP preview fallback", async (t) => {
  const h = await fixture(t);
  await theme(h.bundledRoot);
  await theme(h.paths.userThemesRoot, { id: "user-jpeg", bytes: jpeg(), extension: ".jpg", extra: { origin: "bundled" } });
  await theme(h.paths.userThemesRoot, { id: "user-webp", bytes: webp(), extension: ".webp" });
  await mkdir(join(h.paths.userThemesRoot, "incomplete"));
  await writeFile(join(h.paths.userThemesRoot, "incomplete", "theme.json"), "{");
  const result = await h.request("skin-list");
  assert.equal(result.themes.length, 3);
  const userJpeg = result.themes.find(({ id }) => id === "user-jpeg");
  assert.equal(userJpeg.origin, "user");
  assert.equal(userJpeg.previewUnavailable, false);
  assert.match(userJpeg.previewDataUrl, /^data:image\/jpeg;base64,/);
  const userWebp = result.themes.find(({ id }) => id === "user-webp");
  assert.equal(userWebp.origin, "user");
  assert.equal(userWebp.previewUnavailable, true);
  assert.match(userWebp.previewDataUrl, /^data:image\/webp;base64,/);
  assert(h.protection.some(({ action, path }) => action === "verifyDirectory" && path === h.paths.userThemesRoot));
  assert.deepEqual(h.writes, []);
});

test("creating a skin publishes privately in the existing user library and never applies it", async (t) => {
  const h = await fixture(t);
  const source = join(h.temporary, "用户选图.png");
  await writeFile(source, png());
  const result = await h.request("skin-create", { path: source, name: "我的新主题" });
  assert.equal(result.applied, false);
  assert.equal(result.theme.id, result.themeId);
  assert.equal(result.theme.origin, "user");
  const destination = join(h.paths.userThemesRoot, result.themeId);
  assert.deepEqual(await readFile(join(destination, "hero.png")), png());
  assert.equal(JSON.parse(await readFile(join(destination, "theme.json"), "utf8")).name, "我的新主题");
  assert.deepEqual(h.writes.map(({ path }) => path), [h.paths.stateRoot, h.paths.userThemesRoot]);
  assert(h.protection.some(({ action, path }) => action === "protectDirectory" && path.startsWith(h.paths.userThemesRoot + sep)));
  assert.equal(h.protection.filter(({ action }) => action === "protectFile").length, 2);
  assert.deepEqual(h.calls, []);
  await assert.rejects(() => lstat(h.paths.statePath), { code: "ENOENT" });
});

test("downloaded themes can be deleted without touching bundled themes or invoking a client flow", async (t) => {
  const h = await fixture(t);
  const downloaded = await theme(h.paths.userThemesRoot, { id: "downloaded-theme", name: "Downloaded" });
  const bundled = await theme(h.bundledRoot, { id: "bundled-theme", name: "Bundled" });
  assert.deepEqual(await h.request("skin-delete", { themeId: downloaded.id }), { themeId: downloaded.id, removed: true, restored: false });
  await assert.rejects(() => lstat(downloaded.path), { code: "ENOENT" });
  assert.equal((await lstat(bundled.path)).isDirectory(), true);
  assert.deepEqual((await h.request("skin-list")).themes.map(({ id }) => id), [bundled.id]);
  assert.deepEqual(h.calls, []);
});

test("deletion refuses bundled-only themes and restores an active downloaded theme first", async (t) => {
  let currentState = { selectedThemeId: "downloaded-theme", lastNonNativeThemeId: "downloaded-theme", revision: 1 };
  let currentSession = { mode: "active", activeThemeId: "downloaded-theme" };
  const h = await fixture(t, {
    readState: async () => currentState,
    readSession: async () => currentSession,
    updateState: async (_path, { expectedRevision, mutate }) => {
      assert.equal(currentState.revision, expectedRevision);
      currentState = { ...mutate(currentState), revision: currentState.revision + 1 };
      currentSession = { mode: "restoring", activeThemeId: null };
      return currentState;
    },
  });
  await mkdir(h.paths.stateRoot, { recursive: true });
  await writeFile(h.paths.statePath, JSON.stringify(currentState));
  await writeFile(h.paths.sessionPath, JSON.stringify(currentSession));
  const bundled = await theme(h.bundledRoot, { id: "bundled-theme" });
  const downloaded = await theme(h.paths.userThemesRoot, { id: "downloaded-theme" });
  await assert.rejects(() => h.request("skin-delete", { themeId: bundled.id }), /找不到用户主题/);
  assert.equal((await lstat(bundled.path)).isDirectory(), true);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(await h.request("skin-delete", { themeId: downloaded.id }), { themeId: downloaded.id, removed: true, restored: true });
  await assert.rejects(() => lstat(downloaded.path), { code: "ENOENT" });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].args[h.calls[0].args.indexOf("-Action") + 1], "skin-restore");
  assert.equal(h.calls[0].args.includes("-Theme"), false);
});

test("deletion passes genuine Codex and WorkBuddy leases to every reference repair", async (t) => {
  const codexLease = { kind: "codex-lease" }, workBuddyLease = { kind: "workbuddy-lease" };
  let codexState = { selectedThemeId: null, lastNonNativeThemeId: "downloaded-theme", persistenceEnabled: false, revision: 1 };
  let workBuddyState = { selectedThemeId: null, lastNonNativeThemeId: "downloaded-theme", persistenceEnabled: true, revision: 3 };
  const h = await fixture(t, {
    readState: async () => ({ ...codexState }),
    readOtherState: async () => ({ ...workBuddyState }),
    updateState: async (_path, { lease, expectedRevision, mutate }) => {
      assert.equal(lease, codexLease);
      assert.equal(expectedRevision, codexState.revision);
      codexState = { ...mutate(codexState), revision: codexState.revision + 1 };
      return codexState;
    },
    updateOtherState: async (_path, { lease, expectedRevision, mutate }) => {
      assert.equal(lease, workBuddyLease);
      assert.equal(expectedRevision, workBuddyState.revision);
      workBuddyState = { ...mutate(workBuddyState), revision: workBuddyState.revision + 1 };
      return workBuddyState;
    },
    withCodexLock: async (_operation, action) => action(codexLease),
    withWorkBuddyLock: async (_operation, action) => action(workBuddyLease),
  });
  const downloaded = await theme(h.paths.userThemesRoot, { id: "downloaded-theme" });
  const workBuddyPaths = { stateRoot: join(h.temporary, "HeiGeCodexSkinStudio-workbuddy") };
  workBuddyPaths.statePath = join(workBuddyPaths.stateRoot, "state.json");
  await mkdir(h.paths.stateRoot, { recursive: true });
  await mkdir(workBuddyPaths.stateRoot, { recursive: true });
  await writeFile(h.paths.statePath, JSON.stringify(codexState));
  await writeFile(workBuddyPaths.statePath, JSON.stringify(workBuddyState));
  assert.deepEqual(await h.request("skin-delete", { themeId: downloaded.id }),
    { themeId: downloaded.id, removed: true, restored: false });
  assert.notEqual(codexState.lastNonNativeThemeId, downloaded.id);
  assert.notEqual(workBuddyState.lastNonNativeThemeId, downloaded.id);
  await assert.rejects(() => lstat(downloaded.path), { code: "ENOENT" });
});

test("WorkBuddy apply delegates to its existing shared lease without a Studio outer lease", async (t) => {
  const h = await fixture(t);
  const paths = {
    stateRoot: join(h.temporary, "HeiGeCodexSkinStudio-workbuddy"),
    userThemesRoot: join(h.temporary, "HeiGeCodexSkinStudio", "themes"),
    runtimePath: h.options.paths.runtimePath,
    scriptPath: h.options.paths.scriptPath,
  };
  paths.statePath = join(paths.stateRoot, "state.json");
  paths.sessionPath = join(paths.stateRoot, "session.json");
  const events = [];
  const studio = createWindowsStudioSkins({
    ...h.options,
    product: "workbuddy",
    paths,
    withLibraryLock: async (_operation, action) => {
      events.push("studio-outer-lease");
      return action();
    },
    createWorkBuddySkins: async () => ({
      request: async ({ action, params }) => {
        events.push("workbuddy-service");
        return flowResult(action, params.themeId);
      },
      close: async () => {},
    }),
  });
  t.after(() => studio.close());
  const result = await studio.request({ action: "skin-apply", params: { themeId: "downloaded-theme" } });
  assert.equal(result.mode, "active");
  assert.deepEqual(events, ["workbuddy-service"]);
});

test("deletion keeps the final no-reference recheck and unlink atomic with ordinary Codex selection", async (t) => {
  let currentState = null;
  let currentSession = { mode: "native", activeThemeId: null };
  let stateReads = 0;
  const order = [];
  let codexTail = Promise.resolve();
  const withCodexLock = async (operation, action) => {
    const predecessor = codexTail;
    let release;
    codexTail = new Promise((resolve) => { release = resolve; });
    await predecessor;
    order.push(`${operation}:acquire`);
    try { return await action(); }
    finally {
      order.push(`${operation}:release`);
      release();
    }
  };
  const h = await fixture(t, {
    readState: async () => {
      stateReads += 1;
      return currentState === null ? null : { ...currentState };
    },
    readSession: async () => ({ ...currentSession }),
    withLibraryLock: async (_operation, action) => {
      order.push("shared:acquire");
      try { return await action(); } finally { order.push("shared:release"); }
    },
    withCodexLock,
  });
  const downloaded = await theme(h.paths.userThemesRoot, { id: "downloaded-theme" });
  let selection;
  let selectionChecked;
  const checked = new Promise((resolve) => { selectionChecked = resolve; });
  const verifyDirectory = h.options.security.verifyDirectory;
  h.options.security.verifyDirectory = async (path) => {
    await verifyDirectory(path);
    // This is the private-root verification after the final referencesFor()
    // calls, hence a selection starts after deletion observed no references.
    if (path !== h.paths.userThemesRoot || stateReads !== 2 || selection !== undefined) return;
    order.push("selection:start-after-final-recheck");
    selection = withCodexLock("ordinary-codex-selection", async () => {
      let exists = true;
      try { await lstat(downloaded.path); }
      catch (error) { if (error.code === "ENOENT") exists = false; else throw error; }
      selectionChecked();
      if (!exists) {
        order.push("selection:resource-missing");
        return false;
      }
      currentState = {
        selectedThemeId: downloaded.id,
        lastNonNativeThemeId: downloaded.id,
        revision: 1,
      };
      currentSession = { mode: "active", activeThemeId: downloaded.id };
      order.push("selection:committed");
      return true;
    });
    // Let an unprotected selection finish its filesystem check; a correctly
    // blocked selection resumes only after deletion releases the Codex lease.
    await Promise.race([checked, tick()]);
  };

  assert.deepEqual(await h.request("skin-delete", { themeId: downloaded.id }),
    { themeId: downloaded.id, removed: true, restored: false });
  assert.ok(selection, "the interleaving selection must actually run");
  assert.equal(await selection, false, "selection must not commit after the artwork was removed");
  assert.equal(currentState, null);
  assert.equal(currentSession.activeThemeId, null);
  await assert.rejects(() => lstat(downloaded.path), { code: "ENOENT" });
  const sharedAcquire = order.indexOf("shared:acquire");
  const deleteAcquire = order.indexOf("skin-delete:final-references:acquire");
  const deleteRelease = order.indexOf("skin-delete:final-references:release");
  const selectionAcquire = order.indexOf("ordinary-codex-selection:acquire");
  assert.ok(sharedAcquire >= 0 && sharedAcquire < deleteAcquire, "shared→Codex order must be preserved");
  assert.ok(deleteAcquire < order.indexOf("selection:start-after-final-recheck"));
  assert.ok(deleteRelease < selectionAcquire, "selection must wait for final reference check and unlink");
});

test("independent managers serialize live applies through the shared library lease", async (t) => {
  const gate = deferred(), started = deferred();
  const h = await fixture(t);
  await theme(h.bundledRoot);
  const { withLibraryLock: _testLock, execFileImpl: _fixtureExec, ...sharedOptions } = h.options;
  let leaseTail = Promise.resolve();
  const withLibraryLock = async (_operation, action) => {
    const predecessor = leaseTail;
    let release;
    leaseTail = new Promise((resolve) => { release = resolve; });
    await predecessor;
    try { return await action(); } finally { release(); }
  };
  let calls = 0;
  const options = { ...sharedOptions, withLibraryLock, execFileImpl: async (_executable, args) => {
    calls += 1;
    if (calls === 1) { started.resolve(); await gate.promise; }
    return { stdout: JSON.stringify(flowResult("skin-apply", "example-theme")), stderr: "" };
  } };
  const firstManager = createWindowsStudioSkins(options);
  const secondManager = createWindowsStudioSkins(options);
  t.after(async () => { await firstManager.close(); await secondManager.close(); });
  const first = firstManager.request({ action: "skin-apply", params: { themeId: "example-theme" } });
  await started.promise;
  const second = secondManager.request({ action: "skin-apply", params: { themeId: "example-theme" } });
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(calls, 1, "the second independent manager must wait for the shared lease");
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(calls, 2);
});

test("native theme panel confirms deletion and enables it only for downloaded themes", async () => {
  const source = await readFile(new URL("../native/windows-manager/StudioThemePanel.cs", import.meta.url), "utf8");
  assert.match(source, /ConfirmAction\([\s\S]*?"确认删除已下载主题"\)/);
  assert.match(source, /"skin-delete"/);
  assert.match(source, /delete\.Enabled = [^;]*Str\(selected, "origin"\) == "user"/);
  assert.match(source, /内置主题不可删除/);
  assert.match(source, /共享已下载与个人主题/);
});

test("malformed requests, theme/path injection and unsupported products fail before subprocess or writes", async (t) => {
  const h = await fixture(t);
  const requests = [
    { action: "skin-delete", params: { themeId: "../outside" } },
    { action: "skin-delete", params: { themeId: "example-theme", storeRoot: "elsewhere" } },
    { action: "skin-apply", params: { themeId: "../outside" } },
    { action: "skin-apply", params: { themeId: "example-theme; Start-Process calc" } },
    { action: "skin-apply", params: { themeId: "missing-theme" } },
    { action: "skin-apply", params: { themeId: "example-theme", app: "workbuddy" } },
    { action: "skin-apply", params: { themeId: "example-theme", scriptPath: "outside.ps1" } },
    { action: "skin-pause", params: { port: 1234 } },
    { action: "skin-restore", params: { env: {} } },
    { action: "skin-create", params: { path: "relative.png", name: "Unsafe" } },
    { action: "skin-create", params: { path: join(h.temporary, "x.exe"), name: "Unsafe" } },
    { action: "skin-create", params: { path: join(h.temporary, "x.png"), name: "bad\nname" } },
    { action: "skin-create", params: { path: join(h.temporary, "x.png"), name: "Unsafe", storeRoot: h.temporary } },
    { action: "skin-list", params: [], token: "unexpected" },
    { action: "workbuddy-apply", params: {} },
    { action: "__proto__", params: {} },
  ];
  for (const input of requests) await assert.rejects(() => h.service.request(input));
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.writes, []);
  assert.deepEqual([...WINDOWS_STUDIO_SKIN_ACTIONS].sort(), ["skin-list", "skin-status", "skin-create", "skin-delete", "skin-apply", "skin-restore", "skin-pause", "skin-resume"].sort());
  assert.throws(() => createWindowsStudioSkins({ ...h.options, paths: { ...h.paths, userThemesRoot: join(h.temporary, "elsewhere") } }), /私有目录/);
});

test("gallery and apply reject a user library redirected outside the private state directory", async (t) => {
  const h = await fixture(t);
  const outside = join(h.temporary, "outside");
  await mkdir(outside);
  await mkdir(h.paths.stateRoot);
  try { await symlink(outside, h.paths.userThemesRoot, process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { if (["EPERM", "EACCES"].includes(error.code)) { t.skip("test environment cannot create a local fixture junction"); return; } throw error; }
  await assert.rejects(() => h.request("skin-list"), /不得是链接/);
  await assert.rejects(() => h.request("skin-apply", { themeId: "example-theme" }), /不得是链接/);
  assert.deepEqual(h.calls, []);
});

test("all skin mutations call the fixed PowerShell wrapper with a bounded, isolated environment", async (t) => {
  const h = await fixture(t, { env: { ...process.env, SystemRoot: process.env.SystemRoot || "C:\\Windows", HEIGE_SKIN_APP: "workbuddy", HEIGE_CODEX_SKIN_PORT: "1",
    HEIGE_SKIN_NO_RESTART: "0", HEIGE_TEST_WINDOWS_STATE_ROOT: "elsewhere", HEIGE_TEST_WINDOWS_TASK_NAME: "unexpected", NODE_OPTIONS: "--import evil.mjs", NODE_PATH: "outside", PSModulePath: "outside" } });
  await theme(h.bundledRoot);
  for (const action of ["skin-apply", "skin-pause", "skin-resume", "skin-restore"]) {
    const params = action === "skin-apply" ? { themeId: "example-theme" } : {};
    const result = await h.request(action, params);
    assert.deepEqual(result, flowResult(action, params.themeId));
  }
  assert.equal(h.calls.length, 4);
  for (const { executable, args, execution } of h.calls) {
    assert.match(executable, /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    assert.deepEqual(args.slice(0, 10), ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", join(h.payloadRoot, "scripts", "windows", "studio-skin-action.ps1"), "-Action"]);
    assert.equal(execution.windowsHide, true);
    assert.equal(execution.cwd, h.payloadRoot);
    assert.equal(execution.timeout, 300_000);
    assert.equal(execution.shell, false);
    assert.equal(execution.env.HEIGE_SKIN_APP, "codex");
    assert.equal(execution.env.HEIGE_SKIN_NO_RESTART, "1", "Studio must not inherit permission to restart an existing Codex");
    for (const key of Object.keys(execution.env)) assert(!/^(?:HEIGE_TEST_|HEIGE_CODEX_SKIN_PORT$|NODE_OPTIONS$|NODE_PATH$|PSModulePath$)/i.test(key));
    assert(!args.some((value) => /SkipDoctor|SkipBootstrap|CliProvider|--app|--port/.test(value)));
  }
  assert.deepEqual(h.calls[0].args.slice(10), ["skin-apply", "-Theme", "example-theme"]);
  for (const call of h.calls.slice(1)) assert.equal(call.args.length, 11);
  assert.deepEqual(h.writes, []);
});

test("subprocess failures and unverifiable completion are surfaced instead of reported as applied", async (t) => {
  for (const [label, outcome, pattern] of [
    ["invalid JSON", async () => ({ stdout: "not json", stderr: "" }), /无效 JSON/],
    ["unexpected stderr", async () => ({ stdout: "{}", stderr: "unexpected" }), /意外错误输出/],
    ["mismatched action", async () => ({ stdout: JSON.stringify(flowResult("skin-pause")), stderr: "" }), /可验证/],
    ["missing completion", async () => ({ stdout: JSON.stringify({ ...flowResult("skin-apply", "example-theme"), completion: "pending" }), stderr: "" }), /可验证/],
    ["process failure", async () => { const error = new Error("child failed"); error.stderr = "归属校验失败"; throw error; }, /归属校验失败/],
  ]) await t.test(label, async (inner) => {
    const h = await fixture(inner, { execFileImpl: outcome });
    await theme(h.bundledRoot);
    await assert.rejects(() => h.request("skin-apply", { themeId: "example-theme" }), pattern);
  });
});

test("native skin failures show concise recovery guidance without raw nested shell diagnostics", async (t) => {
  for (const stderr of [
    "[abort-ambiguous] Codex 进程归属不唯一\n请退出多余桌面端后重试。\n详情：Command failed: powershell.exe -Command & { param(...) $INTERNAL_SCRIPT }",
    "Command failed: powershell.exe -Command & { param(...) $INTERNAL_SCRIPT }",
  ]) {
    const h = await fixture(t, { execFileImpl: async () => { const error = new Error("child failed"); error.stderr = stderr; throw error; } });
    await theme(h.bundledRoot);
    await assert.rejects(h.request("skin-apply", { themeId: "example-theme" }), (error) => {
      assert.match(error.message, /皮肤操作失败/);
      if (stderr.startsWith("[abort-ambiguous]")) assert.match(error.message, /请退出多余桌面端后重试/);
      assert.doesNotMatch(error.message, /Command failed|powershell.exe|INTERNAL_SCRIPT|param\(|详情/);
      assert.ok(error.message.length < 200);
      return true;
    });
  }
});

test("close drains serialized client mutations while local status remains readable during an operation", async (t) => {
  const gate = deferred(), started = deferred();
  let count = 0;
  const h = await fixture(t, { execFileImpl: async (_executable, args) => {
    const action = args[args.indexOf("-Action") + 1];
    count++;
    if (count === 1) { started.resolve(); await gate.promise; }
    return { stdout: JSON.stringify(flowResult(action, action === "skin-apply" ? "example-theme" : undefined)), stderr: "" };
  } });
  await theme(h.bundledRoot);
  const apply = h.request("skin-apply", { themeId: "example-theme" });
  const pause = h.request("skin-pause");
  await started.promise;
  const status = await h.request("skin-status");
  assert.equal(status.state.mode, "unknown");
  assert.equal(count, 1);
  let drained = false;
  const close = h.service.close().then(() => { drained = true; });
  await tick();
  assert.equal(drained, false);
  await assert.rejects(() => h.request("skin-list"), /正在关闭/);
  gate.resolve();
  await Promise.all([apply, pause, close]);
  assert.equal(count, 2);
  assert.equal(drained, true);
});

test("the real PowerShell wrapper emits one JSON document while exercising only fixture flows", { skip: process.platform !== "win32" }, async (t) => {
  const h = await fixture(t);
  await theme(h.bundledRoot);
  // These functions are written only into the verified temporary fixture. No real
  // entrypoints/common scripts, CDP code, installed client or actual node.exe run.
  const stub = `
function New-FixtureResult {
  param([string]$Mode)
  Write-Host "fixture progress must not reach stdout"
  return [pscustomobject]@{ Mode=$Mode; PersistenceEnabled=$false; Completion="complete"; BootstrapIdempotent=$false }
}
function Assert-FixtureArguments {
  param([string]$Root,[int]$Port)
  if ($Port -ne 9341) { throw "unexpected port" }
  if (-not (Test-Path -LiteralPath (Join-Path $Root "runtime/node.exe") -PathType Leaf)) { throw "wrong fixture root" }
  if ((($env:Path -split ';')[0]) -cne (Join-Path $Root "runtime")) { throw "bundled runtime not first on child PATH" }
}
function Invoke-HeiGeApplyFlow { param($Root,$Theme,$Port) Assert-FixtureArguments $Root $Port; if ($Theme -cne "example-theme") { throw "wrong theme" }; New-FixtureResult "active" }
function Invoke-HeiGePauseFlow { param($Root,$Port) Assert-FixtureArguments $Root $Port; New-FixtureResult "paused" }
function Invoke-HeiGeResumeFlow { param($Root,$Port) Assert-FixtureArguments $Root $Port; New-FixtureResult "active" }
function Invoke-HeiGeRestoreFlow { param($Root,$Port) Assert-FixtureArguments $Root $Port; New-FixtureResult "restoring" }
`;
  await writeFile(join(h.payloadRoot, "scripts", "windows", "lib", "entrypoints.ps1"), stub, "utf8");
  await writeFile(join(h.payloadRoot, "scripts", "windows", "lib", "skin-launcher.ps1"), `
function Install-XiaoxCodexSkinLauncher { param($Root); Assert-FixtureArguments $Root 9341; return [pscustomobject]@{ Installed=$true } }
function Remove-XiaoxCodexSkinLauncher { param($Root); Assert-FixtureArguments $Root 9341; return [pscustomobject]@{ Removed=$true } }
`, "utf8");
  const { execFileImpl: _fake, ...realProcessOptions } = h.options;
  const service = createWindowsStudioSkins(realProcessOptions);
  t.after(() => service.close());
  for (const action of ["skin-apply", "skin-pause", "skin-resume", "skin-restore"]) {
    const themeId = action === "skin-apply" ? "example-theme" : undefined;
    const result = await service.request({ action, params: themeId ? { themeId } : {} });
    assert.deepEqual(result, flowResult(action, themeId));
  }
  assert.deepEqual(h.calls, []);
  const source = wrapperSource.toString("utf8");
  assert.match(source, /Invoke-HeiGeApplyFlow -Root \$root -Theme \$Theme -Port 9341/);
  assert.doesNotMatch(source, /SkipDoctor|SkipBootstrap|CliProvider|\.mjs["']?\s+apply/);
});

test("startup launcher failures remain separate from a verified live theme apply", async (t) => {
  const reported = { ...flowResult("skin-apply", "example-theme"), reopenLauncher: { installed: false, error: "桌面入口配置失败，请重试。" } };
  const h = await fixture(t, { execFileImpl: async () => ({ stdout: JSON.stringify(reported), stderr: "" }) });
  await theme(h.bundledRoot);
  const result = await h.request("skin-apply", { themeId: "example-theme" });
  assert.equal(result.mode, "active");
  assert.deepEqual(result.reopenLauncher, reported.reopenLauncher);
});

test("Codex apply rejects missing or malformed next-launch configuration evidence", async (t) => {
  for (const value of [undefined, {}, { installed: "yes", error: null }, { installed: false, error: null },
    { installed: true, error: "line\nbreak" }, { installed: true, error: null, target: "unexpected" }]) {
    const result = flowResult("skin-apply", "example-theme");
    if (value === undefined) delete result.reopenLauncher;
    else result.reopenLauncher = value;
    const h = await fixture(t, { execFileImpl: async () => ({ stdout: JSON.stringify(result), stderr: "" }) });
    await theme(h.bundledRoot);
    await assert.rejects(() => h.request("skin-apply", { themeId: "example-theme" }), /启动入口/);
  }
});

test("product defaults share downloads and creation while keeping runtime state independent", async (t) => {
  const h = await fixture(t);
  await theme(h.bundledRoot);
  const env = { ...h.options.env, APPDATA: join(h.temporary, "appdata") };
  const codexPaths = resolveStudioPaths({ product: "codex", platform: "win32", env });
  const workbuddyPaths = resolveStudioPaths({ product: "workbuddy", platform: "win32", env });
  const otherStates = new Map();
  const otherStateDeps = {
    readOtherState: async (path) => otherStates.get(path) ?? null,
    readOtherSession: async () => null,
    updateOtherState: async (path, { expectedRevision, mutate }) => {
      const current = otherStates.get(path);
      assert.equal(current.revision, expectedRevision);
      const next = { ...mutate(current), revision: current.revision + 1 };
      otherStates.set(path, next);
      return next;
    },
  };
  const childCalls = [], childOptions = [];
  const workBuddyState = { initialized: true, selectedThemeId: "workbuddy-stored", lastNonNativeThemeId: "workbuddy-stored",
    persistenceEnabled: true, revision: 2, mode: "active", activeThemeId: "workbuddy-stored", controlToken: "must not cross UI" };
  const createWorkBuddySkins = async (options) => {
    childOptions.push(options);
    return {
      request: async ({ action, params }) => {
        childCalls.push({ action, params });
        if (action === "skin-status") return { state: workBuddyState };
        return { ...flowResult(action, params.themeId), persistenceEnabled: action !== "skin-restore" };
      },
      close: async () => { childCalls.push({ action: "close" }); },
    };
  };
  const codex = createWindowsStudioSkins({ ...h.options, ...otherStateDeps, env, paths: undefined, createWorkBuddySkins });
  const workbuddy = createWindowsStudioSkins({ ...h.options, ...otherStateDeps, env, paths: undefined, product: "workbuddy", createWorkBuddySkins });
  t.after(async () => { await codex.close(); await workbuddy.close(); });
  assert.notEqual(codexPaths.stateRoot, workbuddyPaths.stateRoot);
  assert.equal(codexPaths.userThemesRoot, workbuddyPaths.userThemesRoot);
  assert.notEqual(codexPaths.statePath, workbuddyPaths.statePath);
  assert.notEqual(codexPaths.sessionPath, workbuddyPaths.sessionPath);
  const source = join(h.temporary, "source.png");
  await writeFile(source, png());
  const savedCodex = await codex.request({ action: "skin-create", params: { path: source, name: "Codex only" } });
  const savedWorkbuddy = await workbuddy.request({ action: "skin-create", params: { path: source, name: "WorkBuddy only" } });
  assert.equal(childCalls.length, 0, "creating a theme must not create the client adapter or probe a client");
  const codexLibrary = await codex.request({ action: "skin-list", params: {} });
  const workbuddyLibrary = await workbuddy.request({ action: "skin-list", params: {} });
  const expectedThemes = [savedCodex.themeId, savedWorkbuddy.themeId].sort();
  assert.deepEqual(codexLibrary.themes.filter(({ origin }) => origin === "user").map(({ id }) => id).sort(), expectedThemes);
  assert.deepEqual(workbuddyLibrary.themes.filter(({ origin }) => origin === "user").map(({ id }) => id).sort(), expectedThemes);
  assert.equal(childOptions.length, 1);
  assert.equal(childOptions[0].paths.stateRoot, workbuddyPaths.stateRoot);
  assert.equal(codexLibrary.state.initialized, false);
  assert.equal(workbuddyLibrary.state.selectedThemeId, "workbuddy-stored");
  assert.equal(workbuddyLibrary.state.controlToken, undefined);
  const result = await workbuddy.request({ action: "skin-apply", params: { themeId: savedCodex.themeId } });
  assert.equal(result.mode, "active");
  assert.equal(result.persistenceEnabled, true);
  assert.equal(childCalls.filter(({ action }) => action === "skin-apply").length, 1);
  Object.assign(workBuddyState, { selectedThemeId: savedCodex.themeId, lastNonNativeThemeId: savedCodex.themeId, activeThemeId: savedCodex.themeId });
  otherStates.set(workbuddyPaths.statePath, { schemaVersion: 1, persistenceEnabled: true,
    selectedThemeId: savedCodex.themeId, lastNonNativeThemeId: savedCodex.themeId,
    controlToken: "a".repeat(43), lastTransitionNonce: null, revision: 2 });
  assert.deepEqual(await codex.request({ action: "skin-delete", params: { themeId: savedCodex.themeId } }),
    { themeId: savedCodex.themeId, removed: true, restored: true });
  assert.equal(childCalls.filter(({ action }) => action === "skin-restore").length, 1, "the other product restores through its own adapter");
  const repaired = otherStates.get(workbuddyPaths.statePath);
  assert.notEqual(repaired.selectedThemeId, savedCodex.themeId);
  assert.notEqual(repaired.lastNonNativeThemeId, savedCodex.themeId);
  await assert.rejects(() => lstat(join(codexPaths.userThemesRoot, savedCodex.themeId)), { code: "ENOENT" });
  assert.equal((await lstat(join(workbuddyPaths.userThemesRoot, savedWorkbuddy.themeId))).isDirectory(), true);
  assert.deepEqual(await workbuddy.request({ action: "skin-delete", params: { themeId: savedWorkbuddy.themeId } }),
    { themeId: savedWorkbuddy.themeId, removed: true, restored: false });
  await assert.rejects(() => lstat(join(workbuddyPaths.userThemesRoot, savedWorkbuddy.themeId)), { code: "ENOENT" });
  assert.equal(childOptions.length, 2);
  assert.deepEqual(h.calls, [], "WorkBuddy must never use the Codex PowerShell wrapper");
  for (const product of [null, "other", { id: "codex" }]) assert.throws(() => createWindowsStudioSkins({ ...h.options, product }), /皮肤产品/);
});

test("legacy WorkBuddy themes appear in both galleries and delete without resurrection", async (t) => {
  const h = await fixture(t);
  await theme(h.bundledRoot);
  const env = { ...h.options.env, APPDATA: join(h.temporary, "appdata") };
  const codexPaths = resolveStudioPaths({ product: "codex", platform: "win32", env });
  const workbuddyPaths = resolveStudioPaths({ product: "workbuddy", platform: "win32", env });
  const legacy = await theme(join(workbuddyPaths.stateRoot, "themes"), { id: "legacy-workbuddy", name: "Legacy WorkBuddy" });
  const createWorkBuddySkins = async () => ({
    request: async ({ action, params }) => action === "skin-status"
      ? { state: { initialized: false, selectedThemeId: null, activeThemeId: null } }
      : { ...flowResult(action, params.themeId), persistenceEnabled: action === "skin-apply" },
    close: async () => {},
  });
  const codex = createWindowsStudioSkins({ ...h.options, env, paths: undefined });
  const workbuddy = createWindowsStudioSkins({ ...h.options, env, paths: undefined, product: "workbuddy", createWorkBuddySkins });
  t.after(async () => { await codex.close(); await workbuddy.close(); });
  for (const service of [codex, workbuddy]) {
    const list = await service.request({ action: "skin-list", params: {} });
    assert(list.themes.some(({ id, origin }) => id === legacy.id && origin === "user"));
  }
  assert.equal((await workbuddy.request({ action: "skin-apply", params: { themeId: legacy.id } })).mode, "active");
  assert.deepEqual(await codex.request({ action: "skin-delete", params: { themeId: legacy.id } }),
    { themeId: legacy.id, removed: true, restored: false });
  await assert.rejects(() => lstat(legacy.path), { code: "ENOENT" });
  assert.deepEqual(h.calls, []);
});

test("community installation uses the shared private library, preserves attribution and does not apply", async (t) => {
  const h = await fixture(t);
  const packageBytes = await communityPackage();
  const network = [];
  const communityDeps = { fetchImpl: communityTransport(packageBytes, network) };
  const env = { ...h.options.env, APPDATA: join(h.temporary, "appdata") };
  const codex = createWindowsStudioSkins({ ...h.options, env, paths: undefined, communityDeps });
  const workbuddy = createWindowsStudioSkins({ ...h.options, env, paths: undefined, product: "workbuddy", communityDeps,
    createWorkBuddySkins: async () => { throw new Error("community import must not construct a client flow"); } });
  t.after(async () => { await codex.close(); await workbuddy.close(); });
  const request = (service, action, params) => service.request({ action, params });
  const list = await request(codex, "community-list", { q: "", sort: "popular", offset: 0 });
  assert.equal(list.items.length, 1);
  await assert.rejects(() => request(workbuddy, "community-install", { id: list.items[0].id }), /刷新主题库/);
  await assert.rejects(() => request(workbuddy, "community-preview", { id: list.items[0].id }), /刷新主题库/);
  await request(workbuddy, "community-list", { q: "", sort: "popular", offset: 0 });
  const preview = await request(workbuddy, "community-preview", { id: list.items[0].id });
  assert.equal(preview.author, "测试作者");
  assert.equal(preview.license, "Personal Use");
  assert.match(preview.previewDataUrl, /^data:image\/png;base64,/);
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.safeCss, undefined);
  assert.equal(network.some(({ url }) => url.pathname.endsWith("/download")), false, "preview must not fetch the install archive");
  assert(h.writes.length > 0 && h.writes.every(({ path }) => path.endsWith(sep + "community-preview-cache")),
    "PNG preview may populate only its private artwork cache, never either product theme library");
  const installed = await request(workbuddy, "community-install", { id: list.items[0].id });
  assert.equal(network.filter(({ url }) => url.pathname.endsWith("/download")).length, 1);
  assert.equal(installed.applied, false);
  assert.equal(installed.id, installed.themeId);
  assert.equal(installed.theme.origin, "user");
  const workbuddyPaths = resolveStudioPaths({ product: "workbuddy", platform: "win32", env });
  const codexPaths = resolveStudioPaths({ product: "codex", platform: "win32", env });
  const stored = JSON.parse(await readFile(join(workbuddyPaths.userThemesRoot, installed.themeId, "theme.json"), "utf8"));
  assert.deepEqual(stored.provenance, { provider: "dreamskin", packageId: list.items[0].id, sha256: digest(packageBytes), author: "测试作者", license: "Personal Use" });
  assert.deepEqual(stored.previewFocus, { x: 20, y: 80 });
  assert.equal(stored.appearance, "dark");
  assert.deepEqual(await readFile(join(workbuddyPaths.userThemesRoot, installed.themeId, "hero.png")), png());
  await assert.rejects(() => lstat(codexPaths.statePath), { code: "ENOENT" });
  await assert.rejects(() => lstat(codexPaths.sessionPath), { code: "ENOENT" });
  assert.deepEqual(h.calls, []);
  assert(h.protection.some(({ action, path }) => action === "protectFile" && path.startsWith(workbuddyPaths.userThemesRoot)));
  assert(h.writes.every(({ path }) => path.startsWith(workbuddyPaths.stateRoot) || path.startsWith(codexPaths.userThemesRoot)));
});

test("WebP previews use verified converter output while installed source bytes remain original", async (t) => {
  const packageBytes = await communityPackage({ bytes: webp(), extension: ".webp" });
  const converted = [];
  const network = [];
  const h = await fixture(t, { communityDeps: { fetchImpl: communityTransport(packageBytes, network, { artwork: webp(), extension: ".webp" }) }, previewConverter: async (input) => {
    converted.push(input);
    return { bytes: png(480, 300), mime: "image/png" };
  } });
  await h.request("community-list", { q: "", sort: "popular", offset: 0 });
  const preview = await h.request("community-preview", { id: "ver_12345678" });
  assert.equal(preview.previewUnavailable, false);
  assert.match(preview.previewDataUrl, /^data:image\/png;base64,/);
  assert.equal(preview.previewOnly, true);
  assert.equal(network.some(({ url }) => url.pathname.endsWith("/download")), false);
  assert(h.writes.length > 0 && h.writes.every(({ path }) => path.endsWith(sep + "community-preview-cache")),
    "an image-only preview may populate only its private artwork cache");
  const installed = await h.request("community-install", { id: "ver_12345678" });
  assert.equal(network.filter(({ url }) => url.pathname.endsWith("/download")).length, 1);
  assert.equal(installed.theme.previewUnavailable, false);
  assert.deepEqual(await readFile(join(h.paths.userThemesRoot, installed.themeId, "hero.webp")), webp());
  assert(converted.every(({ bytes, mime }) => bytes.equals(webp()) && mime === "image/webp"));
  assert.deepEqual(h.calls, []);
});

test("a failed community image decode leaves no installed theme or state directory", async (t) => {
  const packageBytes = await communityPackage({ bytes: webp(), extension: ".webp" });
  const h = await fixture(t, { communityDeps: { fetchImpl: communityTransport(packageBytes, []) }, previewConverter: async () => { throw new Error("cannot decode source image"); } });
  await h.request("community-list", { q: "", sort: "popular", offset: 0 });
  await assert.rejects(() => h.request("community-install", { id: "ver_12345678" }), /cannot decode source/);
  assert.deepEqual(h.writes, []);
  await assert.rejects(() => lstat(h.paths.stateRoot), { code: "ENOENT" });
});
