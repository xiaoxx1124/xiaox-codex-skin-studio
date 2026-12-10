import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { applySkin, removeSkin } from "../src/injector.mjs";
import { readSessionState, readStudioState, validateSessionState, validateStudioState } from "../src/state-store.mjs";
import { classifyWorkBuddyTarget } from "../src/target-classifier.mjs";
import {
  classifyWindowsWorkBuddySnapshot, createWindowsWorkBuddySkins, queryWindowsWorkBuddySnapshot,
  runWindowsWorkBuddyLifecycle, validateWindowsWorkBuddySnapshot, WINDOWS_WORKBUDDY_CDP_PORT,
  windowsWorkBuddyPowerShellScript,
} from "../src/windows-workbuddy-skins.mjs";

const APP = Object.freeze({
  executablePath: "C:\\Program Files\\WorkBuddy\\WorkBuddy.exe",
  installPath: "C:\\Program Files\\WorkBuddy",
  resourcesPath: "C:\\Program Files\\WorkBuddy\\resources",
  productName: "WorkBuddy",
  signatureStatus: "Valid",
  signerSubject: "CN=Tencent Technology (Shenzhen) Company Limited, O=Tencent Technology (Shenzhen) Company Limited, C=CN",
  signerThumbprint: "a".repeat(40),
  fileVersion: "5.11.3.0",
});
const VERSIONED_APP = Object.freeze({
  ...APP,
  executablePath: "C:\\Program Files\\WorkBuddy\\versions\\5.12.3\\WorkBuddy-app.exe",
  resourcesPath: "C:\\Program Files\\WorkBuddy\\versions\\5.12.3\\resources",
});
const RENDERER = "file:///C:/Program%20Files/WorkBuddy/resources/app.asar/renderer/index.html";
const VERSIONED_RENDERER = "file:///C:/Program%20Files/WorkBuddy/versions/5.12.3/resources/app.asar/renderer/index.html";
const PROCESS = Object.freeze({ pid: 4242, executablePath: APP.executablePath, startedAt: "2026-11-20T01:02:03.1234567Z" });
const VERSIONED_PROCESS = Object.freeze({ ...PROCESS, executablePath: VERSIONED_APP.executablePath });
const VERSIONED_MAIN = Object.freeze({ ...VERSIONED_PROCESS, parentProcessId: 400 });
const VERSIONED_LISTENER = Object.freeze({ ...VERSIONED_PROCESS, processName: "WorkBuddy-app", localAddress: "127.0.0.1", localPort: 9342 });
const MAIN = Object.freeze({ ...PROCESS, parentProcessId: 400 });
const LISTENER = Object.freeze({ ...PROCESS, processName: "WorkBuddy", localAddress: "127.0.0.1", localPort: 9342 });
const snapshot = (overrides = {}) => ({ schemaVersion: 1, app: APP, processes: [MAIN], listeners: [LISTENER], ...overrides });
const stateFixture = (overrides = {}) => ({ schemaVersion: 2, persistenceEnabled: true, selectedThemeId: "demo", lastNonNativeThemeId: "demo",
  controlToken: Buffer.alloc(32, 7).toString("base64url"), lastTransitionNonce: null, revision: 3, ...overrides });
const sessionFixture = (overrides = {}) => ({ schemaVersion: 1, mode: "active", process: PROCESS, activeThemeId: "demo", keepUntilProcessExit: true, ...overrides });
const target = (url = RENDERER, extra = {}) => ({ id: "workbuddy-main", type: "page", url,
  webSocketDebuggerUrl: "ws://127.0.0.1:9342/devtools/page/workbuddy-main", ...extra });
const nextTick = () => new Promise((done) => setImmediate(done));
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

function png() {
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(640, 16);
  bytes.writeUInt32BE(360, 20);
  return bytes;
}

async function fixture(t, dependencies = {}) {
  const temporaryParent = await realpath(tmpdir());
  const temporary = await realpath(await mkdtemp(join(temporaryParent, "xiaox-workbuddy-skins-")));
  const payloadRoot = join(temporary, "payload");
  const stateRoot = join(temporary, "HeiGeCodexSkinStudio-workbuddy");
  const paths = { stateRoot, statePath: join(stateRoot, "state.json"), sessionPath: join(stateRoot, "session.json"),
    userThemesRoot: join(temporary, "HeiGeCodexSkinStudio", "themes"), lockPath: join(stateRoot, "operation.lock") };
  const h = { temporary, payloadRoot, paths, events: [], state: null, session: null, current: snapshot(), installed: true,
    keeperStarts: [], keeperStops: [], launcher: [] };
  const themeRoot = join(payloadRoot, "themes", "demo");
  await mkdir(themeRoot, { recursive: true });
  await writeFile(join(themeRoot, "theme.json"), JSON.stringify({ schemaVersion: 1, id: "demo", name: "Demo", hero: "hero.png" }));
  await writeFile(join(themeRoot, "hero.png"), png());
  h.options = { payloadRoot, paths, platform: "win32", security: { verifyDirectory: async () => {} }, dependencies: {
    snapshot: async (options) => { h.events.push({ action: "snapshot", options }); return structuredClone(h.current); },
    lifecycle: async (action, options) => { h.events.push({ action, options });
      if (action === "close") { h.current = snapshot({ processes: [], listeners: [] }); return { schemaVersion: 1, action, accepted: true }; }
      h.current = snapshot(); return { schemaVersion: 1, action, pid: MAIN.pid };
    },
    verifyArchive: async (app) => { h.events.push({ action: "verifyArchive", app }); },
    ensureState: async () => { h.events.push({ action: "ensureState" }); },
    readIdentity: async () => ({ pid: process.pid, executablePath: process.execPath, startedAt: PROCESS.startedAt }),
    withLock: async (options, work) => { h.events.push({ action: "lock", options }); return work({ assertOwned: async () => { h.events.push({ action: "assertOwned" }); } }); },
    withLibraryLock: async (_operation, work) => work(),
    readState: async () => structuredClone(h.state),
    readSession: async () => structuredClone(h.session),
    writeState: async (_path, state) => { assert.equal(h.state, null); h.state = validateStudioState(state); h.events.push({ action: "writeState" }); return h.state; },
    updateState: async (_path, options) => { assert.equal(h.state.revision, options.expectedRevision); h.state = validateStudioState({ ...options.mutate(structuredClone(h.state)), revision: h.state.revision + 1 }); h.events.push({ action: "updateState" }); return h.state; },
    writeSession: async (_path, session) => { h.session = validateSessionState(session); h.events.push({ action: "writeSession" }); return h.session; },
    applySkin: async (options) => { h.events.push({ action: "applySkin", options }); return { applied: 1 }; },
    removeSkin: async (options) => { h.events.push({ action: "removeSkin", options }); return { removed: 1 }; },
    skinStatus: async (options) => { h.events.push({ action: "skinStatus", options }); return { statuses: [{ installed: h.installed, menu: h.installed }] }; },
    startKeeper: async (options) => { h.keeperStarts.push(options); h.events.push({ action: "startKeeper", options });
      return { schemaVersion: 1, pid: 9001, revision: options.revision, nonce: "a".repeat(43), keeperPath: "C:\\keeper.mjs", nodePath: "C:\\node.exe", reused: false }; },
    stopKeeper: async (options) => { h.keeperStops.push(options); h.events.push({ action: "stopKeeper", options }); return { stopped: true, forced: false }; },
    setLauncher: async (installed) => { h.launcher.push(installed); return { installed, error: null }; },
    ...dependencies,
  } };
  h.service = createWindowsWorkBuddySkins(h.options);
  h.request = (action, params = {}) => h.service.request({ action, params });
  t.after(async () => {
    await h.service.close();
    assert.equal(dirname(temporary).toLowerCase(), temporaryParent.toLowerCase());
    assert.ok(basename(temporary).startsWith("xiaox-workbuddy-skins-"));
    await rm(temporary, { recursive: true, force: true });
  });
  return h;
}

test("Windows WorkBuddy renderer requires the signed installation's exact canonical file entry", () => {
  assert.equal(classifyWorkBuddyTarget(target()), "unknown", "Windows requires a bound installation, never a generic suffix");
  for (const url of [RENDERER, `${RENDERER}?startupSnapshot=%7B%7D#/home`]) {
    assert.equal(classifyWorkBuddyTarget(target(url), { expectedRendererUrl: RENDERER }), "main");
  }
  for (const url of [
    "file:///C:/other/WorkBuddy/resources/app.asar/renderer/index.html",
    "file:///D:/Program%20Files/WorkBuddy/resources/app.asar/renderer/index.html",
    "file:///C:/Program%20Files/WorkBuddy/resources/app.asar/renderer/settings.html",
    "file:///C:/evil.html?entry=" + RENDERER,
    "file:///C:/evil.html#" + RENDERER,
    RENDERER.replace("index", "%69ndex"),
    RENDERER.replace("renderer/index", "renderer/sub/%2e%2e/index"),
    RENDERER.replace("renderer/index", "renderer/sub/../index"),
    RENDERER.replace("renderer/index", "renderer%2findex"),
    RENDERER.replace("file:///", "file://localhost/"),
    RENDERER.replace("file:///", "file://127.0.0.1:9342/"),
    RENDERER.replaceAll("/", "\\"),
    "http://127.0.0.1:9342/index.html",
    "app://-/index.html",
  ]) assert.equal(classifyWorkBuddyTarget(target(url), { expectedRendererUrl: RENDERER }), "unknown", url);
  assert.equal(classifyWorkBuddyTarget(target(RENDERER, { type: "worker" }), { expectedRendererUrl: RENDERER }), "unknown");
  assert.equal(classifyWorkBuddyTarget(target(), { expectedRendererUrl: `${RENDERER}?arbitrary=1` }), "unknown");
  assert.equal(classifyWorkBuddyTarget(target("file:///Applications/WorkBuddy.app/Contents/Resources/app.asar/renderer/index.html")), "main", "macOS default remains compatible");
});

test("WorkBuddy 5.12.3 versioned resources layout is accepted and resolved to its own renderer entry", () => {
  const versionedSnapshot = { schemaVersion: 1, app: VERSIONED_APP, processes: [VERSIONED_MAIN], listeners: [VERSIONED_LISTENER] };
  assert.deepEqual(classifyWindowsWorkBuddySnapshot(versionedSnapshot), { app: VERSIONED_APP, process: VERSIONED_PROCESS, cdpReady: true });
  assert.equal(classifyWorkBuddyTarget(target(VERSIONED_RENDERER), { expectedRendererUrl: VERSIONED_RENDERER }), "main");
  assert.equal(classifyWorkBuddyTarget(target(RENDERER), { expectedRendererUrl: VERSIONED_RENDERER }), "unknown",
    "old flat renderer entry must not match a versioned installation");
  const attacks = [
    { ...VERSIONED_APP, resourcesPath: "C:\\Program Files\\WorkBuddy\\resources" },
    { ...APP, resourcesPath: "C:\\Program Files\\WorkBuddy\\versions\\5.12.3\\resources" },
    { ...VERSIONED_APP, executablePath: "C:\\Program Files\\WorkBuddy\\versions\\5.12.3\\WorkBuddy.exe" },
    { ...VERSIONED_APP, executablePath: "C:\\Program Files\\WorkBuddy\\versions\\latest\\WorkBuddy-app.exe", resourcesPath: "C:\\Program Files\\WorkBuddy\\versions\\latest\\resources" },
    { ...VERSIONED_APP, executablePath: "C:\\Other\\WorkBuddy\\versions\\5.12.3\\WorkBuddy-app.exe", resourcesPath: "C:\\Other\\WorkBuddy\\versions\\5.12.3\\resources" },
  ];
  for (const app of attacks) assert.throws(() => validateWindowsWorkBuddySnapshot({ ...versionedSnapshot, app }), /WorkBuddy|归档目录|归属/);
  assert.throws(() => validateWindowsWorkBuddySnapshot({ ...versionedSnapshot, processes: [MAIN] }), /不属于已签名安装/);
  const { resourcesPath, ...withoutResources } = APP;
  assert.throws(() => validateWindowsWorkBuddySnapshot(snapshot({ app: withoutResources })), /WorkBuddy/);
});

test("WorkBuddy runtime binds official signature, install path, unique process, PID/start and IPv4 loopback 9342", () => {
  assert.equal(WINDOWS_WORKBUDDY_CDP_PORT, 9342);
  assert.deepEqual(classifyWindowsWorkBuddySnapshot(snapshot()), { app: APP, process: PROCESS, cdpReady: true });
  assert.deepEqual(classifyWindowsWorkBuddySnapshot(snapshot({ processes: [], listeners: [] }), { requirePort: false }), { app: APP, process: null, cdpReady: false });
  const attacks = [
    snapshot({ app: { ...APP, signatureStatus: "NotSigned" } }),
    snapshot({ app: { ...APP, signerSubject: "CN=Fake Tencent Technology (Shenzhen) Company Limited" } }),
    snapshot({ app: { ...APP, executablePath: "C:\\Codex\\Codex.exe" } }),
    snapshot({ processes: [{ ...MAIN, executablePath: "C:\\Other\\WorkBuddy.exe" }] }),
    snapshot({ processes: [MAIN, { ...MAIN, pid: 4444 }] }),
    snapshot({ processes: [MAIN, MAIN] }),
    snapshot({ processes: [{ ...MAIN, parentProcessId: 4343 }, { ...MAIN, pid: 4343, parentProcessId: MAIN.pid }] }),
    snapshot({ listeners: [{ ...LISTENER, pid: 4444 }] }),
    snapshot({ listeners: [{ ...LISTENER, startedAt: "2026-11-20T01:02:04.1234567Z" }] }),
    snapshot({ listeners: [{ ...LISTENER, executablePath: "C:\\Codex\\Codex.exe", processName: "Codex" }] }),
    snapshot({ listeners: [{ ...LISTENER, localAddress: "0.0.0.0" }] }),
    snapshot({ listeners: [{ ...LISTENER, localAddress: "::1" }] }),
    snapshot({ listeners: [{ ...LISTENER, localPort: 9341 }] }),
    snapshot({ listeners: [LISTENER, LISTENER] }),
    snapshot({ app: null, processes: [], listeners: [] }),
  ];
  for (const input of attacks) assert.throws(() => classifyWindowsWorkBuddySnapshot(input), /WorkBuddy|9342/);
  assert.throws(() => classifyWindowsWorkBuddySnapshot(snapshot({ listeners: [] })), { code: "WORKBUDDY_CDP_NOT_OWNED" });
  assert.throws(() => validateWindowsWorkBuddySnapshot({ ...snapshot(), unexpected: true }));
});

test("local WorkBuddy skin status reads only its own state without discovery, directories, CDP or credentials", async (t) => {
  const h = await fixture(t);
  assert.deepEqual(await h.request("skin-status"), { state: { initialized: false, selectedThemeId: null, lastNonNativeThemeId: null,
    persistenceEnabled: false, revision: 0, mode: "unknown", activeThemeId: null } });
  h.state = stateFixture(); h.session = sessionFixture({ mode: "paused", activeThemeId: null });
  const status = await h.request("skin-status");
  assert.equal(status.state.mode, "paused");
  assert.equal(status.state.selectedThemeId, "demo");
  assert.doesNotMatch(JSON.stringify(status), /controlToken|executablePath|startedAt|signer|"pid"/);
  assert.deepEqual(h.events, []);
  assert.equal(h.keeperStarts.length, 0);
});

test("WorkBuddy applies a legacy user-library theme without moving its independent state", async (t) => {
  const h = await fixture(t);
  const legacyRoot = join(h.paths.stateRoot, "themes", "legacy-demo");
  await mkdir(legacyRoot, { recursive: true });
  await writeFile(join(legacyRoot, "theme.json"), JSON.stringify({ schemaVersion: 1, id: "legacy-demo", name: "Legacy Demo", hero: "hero.png" }));
  await writeFile(join(legacyRoot, "hero.png"), png());
  const result = await h.request("skin-apply", { themeId: "legacy-demo" });
  assert.equal(result.mode, "active");
  assert.equal(h.state.selectedThemeId, "legacy-demo");
  assert.equal(h.options.paths.userThemesRoot, join(h.temporary, "HeiGeCodexSkinStudio", "themes"));
  assert.equal(h.events.find((entry) => entry.action === "lock").options.stateRoot, h.paths.stateRoot);
  assert.equal((await lstat(legacyRoot)).isDirectory(), true, "compatibility reads leave the old library intact");
});

test("applying a WorkBuddy skin calls the actual product injector contract and writes separate standard state/session", async (t) => {
  const h = await fixture(t);
  const result = await h.request("skin-apply", { themeId: "demo" });
  assert.deepEqual(result, { schemaVersion: 1, action: "skin-apply", mode: "active", persistenceEnabled: true,
    themeId: "demo", completion: "complete", bootstrapIdempotent: true, reopenLauncher: { installed: true, error: null } });
  assert.deepEqual(h.launcher, [true]);
  const applied = h.events.find((entry) => entry.action === "applySkin").options;
  assert.equal(applied.product, "workbuddy");
  assert.equal(applied.port, 9342);
  assert.equal(applied.rendererUrl, RENDERER);
  assert.equal(applied.control, null);
  assert.equal(applied.loadedTheme.manifest.id, "demo");
  assert.equal(h.state.selectedThemeId, "demo");
  assert.equal(h.state.persistenceEnabled, true);
  assert.deepEqual(h.session, sessionFixture());
  assert.equal(h.keeperStarts.length, 1);
  assert.equal(h.keeperStarts[0].revision, h.state.revision);
  assert.equal(h.keeperStarts[0].stateRoot, h.paths.stateRoot);
  assert.ok(h.events.find((entry) => entry.action === "lock").options.stateRoot.endsWith("HeiGeCodexSkinStudio-workbuddy"));
  assert.equal(h.events.some((entry) => entry.action === "launch" || entry.action === "close"), false, "owned existing CDP attaches without a restart");
});

test("WorkBuddy versioned installation applies against its versioned renderer entry", async (t) => {
  const h = await fixture(t);
  h.current = { schemaVersion: 1, app: VERSIONED_APP, processes: [VERSIONED_MAIN], listeners: [VERSIONED_LISTENER] };
  const result = await h.request("skin-apply", { themeId: "demo" });
  assert.equal(result.mode, "active");
  const applied = h.events.find((entry) => entry.action === "applySkin").options;
  assert.equal(applied.rendererUrl, VERSIONED_RENDERER);
  assert.equal(h.session.process.executablePath, VERSIONED_APP.executablePath);
});

test("WorkBuddy fixed-launcher failures preserve the applied theme and report route state honestly", async (t) => {
  const calls = [];
  const h = await fixture(t, {
    setLauncher: undefined,
    execFile: async (file, args) => {
      calls.push({ file, args });
      if (calls.length === 1) throw new Error("shortcut denied");
      return { stdout: "", stderr: "" };
    },
  });
  const applied = await h.request("skin-apply", { themeId: "demo" });
  assert.equal(applied.mode, "active");
  assert.equal(applied.reopenLauncher.installed, false);
  assert.match(applied.reopenLauncher.error, /shortcut denied/);
  assert.equal(h.state.selectedThemeId, "demo");
  const restored = await h.request("skin-restore");
  assert.deepEqual(restored.reopenLauncher, { installed: false, error: null });
  assert.deepEqual(calls.map((call) => call.args[call.args.indexOf("-Action") + 1]), ["launcher-install", "launcher-remove"]);
  for (const call of calls) assert.equal(call.args[call.args.indexOf("-Product") + 1], "workbuddy");
});

test("apply launches closed WorkBuddy and gracefully restarts only the verified native WorkBuddy identity", async (t) => {
  for (const native of [false, true]) {
    const h = await fixture(t);
    h.current = snapshot({ processes: native ? [MAIN] : [], listeners: [] });
    await h.request("skin-apply", { themeId: "demo" });
    const lifecycle = h.events.filter((entry) => entry.action === "launch" || entry.action === "close");
    assert.deepEqual(lifecycle.map((entry) => entry.action), native ? ["close", "launch"] : ["launch"]);
    for (const entry of lifecycle) assert.deepEqual(entry.options.app, APP);
    if (native) assert.deepEqual(lifecycle[0].options.process, PROCESS);
    assert.equal(h.session.mode, "active");
  }
});

test("foreign, exposed, stale and ambiguous WorkBuddy ownership fails before launch, injection or state commit", async (t) => {
  const attacks = [
    snapshot({ listeners: [{ ...LISTENER, processName: "Codex", executablePath: "C:\\Codex\\Codex.exe" }] }),
    snapshot({ listeners: [{ ...LISTENER, localAddress: "0.0.0.0" }] }),
    snapshot({ listeners: [{ ...LISTENER, startedAt: "2026-11-20T02:00:00.0000000Z" }] }),
    snapshot({ processes: [MAIN, { ...MAIN, pid: 9999 }] }),
    snapshot({ app: { ...APP, signatureStatus: "UnknownError" } }),
  ];
  for (const attack of attacks) {
    const h = await fixture(t); h.current = attack;
    await assert.rejects(h.request("skin-apply", { themeId: "demo" }));
    assert.equal(h.state, null);
    assert.equal(h.session, null);
    assert.equal(h.events.some((entry) => ["applySkin", "removeSkin", "launch", "close"].includes(entry.action)), false);
  }
});

test("graceful WorkBuddy exit cancellation or replacement never escalates to killing or launches a duplicate", async (t) => {
  let clock = 0;
  const h = await fixture(t, { now: () => clock, sleep: async () => { clock += 30_000; },
    lifecycle: async () => ({ schemaVersion: 1, action: "close", accepted: true }) });
  h.current = snapshot({ listeners: [] });
  await assert.rejects(h.request("skin-apply", { themeId: "demo" }), /尚未正常退出/);
  assert.equal(h.events.some((entry) => ["applySkin", "launch"].includes(entry.action)), false);
  assert.equal(h.state, null);
  assert.doesNotMatch(windowsWorkBuddyPowerShellScript, /Stop-Process|taskkill|\.Kill\(|-Force\s+-PassThru/);
  assert.match(windowsWorkBuddyPowerShellScript, /CloseMainWindow\(\)/);
});

test("pause removes the real WorkBuddy skin, resume reapplies the saved theme, restore disables session reinjection", async (t) => {
  const h = await fixture(t);
  await h.request("skin-apply", { themeId: "demo" });
  assert.equal((await h.request("skin-pause")).mode, "paused");
  assert.equal(h.session.mode, "paused");
  assert.equal(h.state.selectedThemeId, "demo");
  assert.equal(h.keeperStarts.length, 1);
  assert.equal(h.events.filter((entry) => entry.action === "removeSkin").length, 1);
  assert.equal((await h.request("skin-resume")).mode, "active");
  assert.equal(h.events.filter((entry) => entry.action === "applySkin").length, 2);
  assert.equal(h.keeperStarts.length, 2);
  const restored = await h.request("skin-restore");
  assert.equal(restored.mode, "native");
  assert.equal(restored.persistenceEnabled, false);
  assert.deepEqual(restored.reopenLauncher, { installed: false, error: null });
  assert.deepEqual(h.launcher, [true, false]);
  assert.equal(h.state.persistenceEnabled, false);
  assert.equal(h.state.selectedThemeId, "__heige_native__");
  assert.equal(h.state.lastNonNativeThemeId, "demo");
  assert.equal(h.session.activeThemeId, null);
  assert.equal(h.keeperStops.length >= 4, true);
});

test("offline restore never starts a client, handles an uninstalled WorkBuddy and preserves last theme", async (t) => {
  const h = await fixture(t); h.state = stateFixture(); h.session = sessionFixture();
  h.current = snapshot({ app: null, processes: [], listeners: [] });
  const restored = await h.request("skin-restore");
  assert.equal(restored.mode, "closed");
  assert.deepEqual(restored.reopenLauncher, { installed: false, error: null });
  assert.deepEqual(h.launcher, [false]);
  assert.equal(h.state.persistenceEnabled, false);
  assert.equal(h.state.lastNonNativeThemeId, "demo");
  assert.equal(h.events.some((entry) => ["launch", "close", "applySkin", "removeSkin"].includes(entry.action)), false);
});

test("closing the manager preserves the active lease and a fresh manager restarts the independent keeper", async (t) => {
  const h = await fixture(t);
  await h.request("skin-apply", { themeId: "demo" });
  const stopsBeforeClose = h.keeperStops.length;
  await h.service.close();
  assert.equal(h.state.persistenceEnabled, true);
  assert.equal(h.session.mode, "active");
  assert.equal(h.session.keepUntilProcessExit, true);
  assert.equal(h.keeperStops.length, stopsBeforeClose, "manager close must leave the detached keeper running");
  const reopened = createWindowsWorkBuddySkins(h.options);
  await reopened.request({ action: "skin-status", params: {} });
  assert.equal(h.keeperStarts.length, 2);
  await reopened.close();
  assert.equal(h.events.some((entry) => ["launch", "close"].includes(entry.action)), false);
});

test("EXE close preserves the detached keeper for applied and paused themes", async (t) => {
  for (const paused of [false, true]) {
    const h = await fixture(t);
    await h.request("skin-apply", { themeId: "demo" });
    if (paused) await h.request("skin-pause");
    const before = h.events.filter((entry) => entry.action === "removeSkin").length;
    const stops = h.keeperStops.length;
    await h.service.close();
    assert.equal(h.keeperStops.length, stops);
    assert.equal(h.state.persistenceEnabled, true);
    assert.equal(h.state.selectedThemeId, "demo");
    assert.equal(h.session.mode, paused ? "paused" : "active");
    assert.equal(h.session.keepUntilProcessExit, true);
    assert.equal(h.events.filter((entry) => entry.action === "removeSkin").length, before, "closing does not remove the user's applied skin");
    assert.equal(h.events.some((entry) => ["launch", "close"].includes(entry.action)), false);
  }
});

test("closing or a stale port cannot reset another operation's newer WorkBuddy revision or process identity", async (t) => {
  for (const change of ["revision", "process"]) {
    const h = await fixture(t);
    await h.request("skin-apply", { themeId: "demo" });
    if (change === "revision") h.state = stateFixture({ revision: h.state.revision + 1, selectedThemeId: "newer-theme", lastNonNativeThemeId: "newer-theme" });
    if (change === "process") h.session = sessionFixture({ process: { ...PROCESS, pid: 9999 } });
    const savedState = structuredClone(h.state), savedSession = structuredClone(h.session);
    await h.service.close();
    assert.deepEqual(h.state, savedState);
    assert.deepEqual(h.session, savedSession);
    assert.equal(h.state.persistenceEnabled, true);
    assert.equal(h.events.filter((entry) => entry.action === "applySkin").length, 1);
  }
});

test("WorkBuddy apply nests its private lease inside the shared library lease and close drains both", async (t) => {
  const order = [];
  const entered = deferred(), release = deferred();
  const h = await fixture(t, {
    withLibraryLock: async (_operation, work) => {
      order.push("shared:acquire");
      try { return await work(); } finally { order.push("shared:release"); }
    },
    withLock: async (_options, work) => {
      order.push("workbuddy:acquire");
      try { return await work({ assertOwned: async () => {} }); }
      finally { order.push("workbuddy:release"); }
    },
    applySkin: async () => {
      entered.resolve();
      await release.promise;
      return { applied: 1 };
    },
  });
  const applying = h.request("skin-apply", { themeId: "demo" });
  await entered.promise;
  let closed = false;
  const closing = h.service.close().then(() => { closed = true; });
  await nextTick();
  assert.equal(closed, false, "service close waits for the shared apply operation");
  assert.deepEqual(order.slice(0, 2), ["shared:acquire", "workbuddy:acquire"]);
  release.resolve();
  await Promise.all([applying, closing]);
  assert.deepEqual(order.slice(0, 4), [
    "shared:acquire",
    "workbuddy:acquire",
    "workbuddy:release",
    "shared:release",
  ]);
});

test("mutation queue and close drain prevent a later operation overtaking an unfinished skin apply", async (t) => {
  const entered = deferred(), release = deferred();
  const h = await fixture(t, { applySkin: async () => { entered.resolve(); await release.promise; return { applied: 1 }; } });
  const applying = h.request("skin-apply", { themeId: "demo" });
  await entered.promise;
  const restoring = h.request("skin-restore");
  let closed = false;
  const close = h.service.close().then(() => { closed = true; });
  await nextTick();
  assert.equal(closed, false);
  assert.equal(h.events.some((entry) => entry.action === "removeSkin"), false);
  await assert.rejects(h.request("skin-status"), /关闭/);
  release.resolve();
  await Promise.all([applying, restoring, close]);
  assert.equal(h.state.persistenceEnabled, false);
  assert.equal(h.session.mode, "native");
  assert.equal(h.keeperStops.length >= 2, true);
});

test("malformed native requests and mixed Codex state paths are refused before discovery or writes", async (t) => {
  const h = await fixture(t);
  for (const input of [
    { action: "skin-apply", params: { themeId: "../demo" } },
    { action: "skin-apply", params: { themeId: "demo", rendererUrl: RENDERER } },
    { action: "skin-apply", params: { themeId: "demo", port: 9341 } },
    { action: "skin-restore", params: { product: "codex" } },
    { action: "skin-pause", params: { force: true } },
    { action: "skin-resume", params: {}, extra: true },
    { action: "__proto__", params: {} },
  ]) await assert.rejects(h.service.request(input));
  await assert.rejects(h.request("skin-apply", { themeId: "missing" }), /找不到/);
  assert.deepEqual(h.events, []);
  assert.throws(() => createWindowsWorkBuddySkins({ ...h.options, paths: { ...h.paths, stateRoot: join(h.temporary, "HeiGeCodexSkinStudio") } }), /不得复用 Codex/);
});

test("actual injector applies and removes Windows WorkBuddy CSS only on the bound renderer, with verified ownership before evaluation", async (t) => {
  const expressions = [], opens = [];
  let generation = null;
  class Session {
    async open() { opens.push("open"); return this; }
    async send() {}
    async evaluate(expression) {
      expressions.push(expression);
      if (expression.includes("const data =")) {
        generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        assert.match(generation ?? "", /^[a-f0-9]{32}$/);
        return { installVersion: 1, generation };
      }
      if (expression.includes("runtimeGeneration")) {
        return { installed: true, menu: true, generation, runtimeGeneration: generation,
          styleGeneration: generation, menuGeneration: generation, themeId: "demo",
          renderVersion: 1, rendered: true, renderError: null };
      }
      return true;
    }
    close() {}
  }
  const h = await fixture(t, { applySkin, removeSkin, Session,
    waitForRendererTargets: async () => [target(), target("file:///C:/evil.html", { id: "evil" }), target("app://-/index.html", { id: "codex" })],
    fetchRendererTargets: async () => [target(), target("file:///C:/evil.html", { id: "evil" })],
  });
  await h.request("skin-apply", { themeId: "demo" });
  assert.equal(expressions.length, 2);
  assert.match(expressions[0], /HEIGE_WORKBUDDY_SKIN:demo/);
  assert.match(expressions[0], /"control":null/);
  assert.match(expressions[0], /Xiaox Codex Skin Studio/);
  assert.match(expressions[1], /runtimeGeneration/);
  assert.ok(h.events.filter((entry) => entry.action === "snapshot").length >= 5);
  await h.request("skin-restore");
  assert.equal(expressions.length, 3);
  assert.match(expressions[2], /dispose/);
  assert.equal(opens.length, 3);
});

test("an owner swap after target discovery prevents the actual injector from evaluating even a valid renderer", async (t) => {
  let h, evaluations = 0;
  class Session { async open() { return this; } async send() {} async evaluate() { evaluations += 1; return { renderVersion: 1, rendered: true, renderError: null }; } close() {} }
  h = await fixture(t, { applySkin, Session, waitForRendererTargets: async () => {
    h.current = snapshot({ listeners: [{ ...LISTENER, pid: 9999 }] });
    return [target()];
  } });
  await assert.rejects(h.request("skin-apply", { themeId: "demo" }), /9342|WorkBuddy/);
  assert.equal(evaluations, 0);
  assert.equal(h.state, null);
});

test("production PowerShell invocation is bounded, fixed-port, signed-path-only and strips inherited execution overrides", async () => {
  const calls = [];
  const env = { ...process.env, SystemRoot: process.env.SystemRoot || "C:\\Windows", HEIGE_WORKBUDDY_APP: APP.executablePath,
    NODE_OPTIONS: "--import evil.mjs", NODE_PATH: "evil", ELECTRON_RUN_AS_NODE: "1", WORKBUDDY_REMOTE_DEBUGGING_PORT: "9341", PSModulePath: "evil" };
  const execFileImpl = async (executable, args, options) => {
    calls.push({ executable, args, options });
    const request = JSON.parse(Buffer.from(args.at(-1), "base64").toString("utf8"));
    const value = request.action === "snapshot" ? snapshot() : request.action === "launch"
      ? { schemaVersion: 1, action: "launch", pid: PROCESS.pid } : { schemaVersion: 1, action: "close", accepted: true };
    return { stdout: JSON.stringify(value), stderr: "" };
  };
  assert.deepEqual(await queryWindowsWorkBuddySnapshot({ env, execFileImpl }), snapshot());
  await runWindowsWorkBuddyLifecycle("launch", { app: APP, env, execFileImpl });
  await runWindowsWorkBuddyLifecycle("close", { app: APP, process: PROCESS, env, execFileImpl });
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.match(call.executable, /\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    assert.equal(call.args.includes("-WindowStyle"), true);
    assert.equal(call.args[call.args.indexOf("-WindowStyle") + 1], "Hidden");
    assert.equal(call.options.windowsHide, true);
    assert.equal(call.options.shell, false);
    assert.equal(call.options.timeout, 25_000);
    assert.equal(call.args[call.args.indexOf("-Command") + 1], windowsWorkBuddyPowerShellScript);
    for (const name of ["NODE_OPTIONS", "NODE_PATH", "ELECTRON_RUN_AS_NODE", "WORKBUDDY_REMOTE_DEBUGGING_PORT", "PSModulePath", "HEIGE_WORKBUDDY_APP"]) assert.equal(Object.hasOwn(call.options.env, name), false);
  }
  assert.match(windowsWorkBuddyPowerShellScript, /\$env:WORKBUDDY_REMOTE_DEBUGGING_PORT = '9342'/);
  assert.match(windowsWorkBuddyPowerShellScript, /remote-debugging-address=127\.0\.0\.1/);
  assert.match(windowsWorkBuddyPowerShellScript, /Get-AuthenticodeSignature/);
  assert.match(windowsWorkBuddyPowerShellScript, /-WindowStyle Normal/);
  assert.doesNotMatch(windowsWorkBuddyPowerShellScript, /-WindowStyle Hidden/);
  assert.doesNotMatch(windowsWorkBuddyPowerShellScript, /Origin|Stop-Process|taskkill|Codex\.exe|ChatGPT\.exe/);
  await assert.rejects(queryWindowsWorkBuddySnapshot({ env, execFileImpl: async () => ({ stdout: JSON.stringify(snapshot()), stderr: "unexpected" }) }));
  await assert.rejects(queryWindowsWorkBuddySnapshot({ env, execFileImpl: async () => ({ stdout: "{}junk", stderr: "" }) }));
});

test("production WorkBuddy skin operations read their lease identity through the shared hidden worker", async (t) => {
  const h = await fixture(t);
  const dependencies = { ...h.options.dependencies };
  for (const name of ["readIdentity", "withLock", "ensureState", "readState", "readSession", "writeState", "updateState", "writeSession"]) delete dependencies[name];
  let generation = null;
  class Session {
    async open() { return this; }
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        assert.match(generation ?? "", /^[a-f0-9]{32}$/);
        return { installVersion: 1, generation };
      }
      if (expression.includes("runtimeGeneration")) {
        return { installed: true, menu: true, generation, runtimeGeneration: generation,
          styleGeneration: generation, menuGeneration: generation, themeId: "demo",
          renderVersion: 1, rendered: true, renderError: null };
      }
      return true;
    }
    close() {}
  }
  const children = [];
  const spawnImpl = (_file, _args, _options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream.ref = () => stream;
      stream.unref = () => stream;
    }
    child.ref = () => child;
    child.unref = () => child;
    child.kill = () => { child.killed = true; child.emit("exit", null, "SIGTERM"); return true; };
    let input = "";
    const writes = [];
    child.stdin.setEncoding("utf8");
    child.stdin.on("data", (chunk) => {
      input += chunk;
      let newline;
      while ((newline = input.indexOf("\n")) >= 0) {
        const line = input.slice(0, newline).trim();
        input = input.slice(newline + 1);
        writes.push(line);
        if (writes.length === 1) {
          child.stdout.write('{"schemaVersion":1,"ok":true,"ready":true}\n');
          continue;
        }
        const request = JSON.parse(Buffer.from(line, "base64").toString("utf8"));
        let result;
        if (request.action === "read-path") {
          result = { pid: process.pid, executablePath: process.execPath, startedAt: "2026-12-01T00:00:00.0000000Z" };
        } else {
          result = { matched: false, killed: false };
        }
        child.stdout.write(JSON.stringify(result) + "\n");
      }
    });
    child.writes = writes;
    child.killed = false;
    children.push(child);
    return child;
  };
  const service = createWindowsWorkBuddySkins({ ...h.options, security: undefined,
    dependencies: { ...dependencies, spawn: spawnImpl, applySkin, removeSkin, Session,
      waitForRendererTargets: async () => [target()], fetchRendererTargets: async () => [target()] } });
  try {
    await service.request({ action: "skin-apply", params: { themeId: "demo" } });
    assert.equal(children.length, 1);
    assert.equal(children[0].killed, false);
    const requests = children[0].writes.slice(1).map((line) => JSON.parse(Buffer.from(line, "base64").toString("utf8")));
    assert.ok(requests.some((request) => request.action === "read-path"));
    assert.ok(requests.every((request) => request.action === "read-path"));
  } finally {
    await service.close();
    const { closeWindowsPowerShellWorkers } = await import("../src/windows-persistent-powershell.mjs");
    await closeWindowsPowerShellWorkers();
  }
});

test("keeper reconnects closed CDP sessions and coalesces page-load reinjection", {
  timeout: 15_000,
}, async (t) => {
  const h = await fixture(t);
  h.state = stateFixture();
  h.session = sessionFixture();
  const sessions = [];
  let injected = 0;
  let activeSession = null;
  const waitFor = async (condition, message) => {
    const deadline = Date.now() + 5_000;
    while (!condition()) {
      if (Date.now() >= deadline) throw new Error(message);
      await new Promise((done) => setTimeout(done, 10));
    }
  };
  class Session {
    constructor(url, options) {
      this.url = url;
      assert.deepEqual(options, { enableDomains: false });
      this.closed = false;
      this.installed = false;
      this.loadListeners = new Set();
      this.closeListeners = new Set();
      sessions.push(this);
      activeSession = this;
    }
    on(method, listener) {
      assert.equal(method, "Page.loadEventFired");
      this.loadListeners.add(listener);
      return () => this.loadListeners.delete(listener);
    }
    onClose(listener) {
      this.closeListeners.add(listener);
      return () => this.closeListeners.delete(listener);
    }
    async open() { return this; }
    async send(method, _params, options) {
      assert.equal(method, "Page.enable");
      assert.equal(options.timeoutMs, 750);
      throw new Error("Page.enable did not answer");
    }
    async evaluate(expression) {
      assert.match(expression, /verifyRendered/);
      return {
        installed: this.installed,
        menu: this.installed,
        theme: this.installed ? "demo" : null,
        rendered: this.installed,
        expected: "demo",
      };
    }
    emitLoad() {
      for (const listener of [...this.loadListeners]) listener({ timestamp: Date.now() });
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      for (const listener of [...this.closeListeners]) listener(new Error("closed by test"));
    }
  }
  const service = createWindowsWorkBuddySkins({
    ...h.options,
    keeperMode: true,
    dependencies: {
      ...h.options.dependencies,
      Session,
      fetchRendererTargets: async () => [target()],
      readCurrentPackageVersion: async () => "0.4.9",
      sleep: async () => new Promise((done) => setTimeout(done, 20)),
      applySkin: async (options) => {
        assert.equal(options.product, "workbuddy");
        assert.equal(options.activeId, "demo");
        injected += 1;
        activeSession.installed = true;
        return { applied: 1 };
      },
    },
  });
  const controller = new AbortController();
  const running = service.runKeeper({ signal: controller.signal });
  try {
    await waitFor(() => injected === 1, "keeper did not perform the initial injection");
    assert.equal(sessions.length, 1);
    activeSession.installed = false;
    activeSession.emitLoad();
    activeSession.emitLoad();
    await waitFor(() => injected === 2, "page-load reinjection was not applied");
    await new Promise((done) => setTimeout(done, 80));
    assert.equal(injected, 2, "duplicate load events must not run overlapping injections");

    sessions[0].close();
    await waitFor(() => sessions.length === 2 && injected === 3,
      "keeper did not reconnect after its CDP session closed");
  } finally {
    controller.abort();
    await running;
    await service.close();
  }
});

test("real Windows private state and operation lease integrate with the WorkBuddy adapter using only fixture CDP", {
  skip: process.platform !== "win32",
  timeout: 240_000,
}, async (t) => {
  const h = await fixture(t);
  const dependencies = { ...h.options.dependencies };
  for (const name of ["ensureState", "readIdentity", "withLock", "readState", "readSession", "writeState", "updateState", "writeSession"]) delete dependencies[name];
  let generation = null;
  class Session {
    async open() { return this; }
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        assert.match(generation ?? "", /^[a-f0-9]{32}$/);
        return { installVersion: 1, generation };
      }
      if (expression.includes("runtimeGeneration")) {
        return { installed: true, menu: true, generation, runtimeGeneration: generation,
          styleGeneration: generation, menuGeneration: generation, themeId: "demo",
          renderVersion: 1, rendered: true, renderError: null };
      }
      return true;
    }
    close() {}
  }
  const service = createWindowsWorkBuddySkins({ ...h.options, security: undefined,
    dependencies: { ...dependencies, applySkin, removeSkin, Session,
      waitForRendererTargets: async () => [target()], fetchRendererTargets: async () => [target()] } });
  const request = (action, params = {}) => service.request({ action, params });
  try {
    await request("skin-apply", { themeId: "demo" });
    const active = await readStudioState(h.paths.statePath);
    assert.equal(active.selectedThemeId, "demo");
    assert.equal(active.persistenceEnabled, true);
    assert.equal((await readSessionState(h.paths.sessionPath)).mode, "active");
    await request("skin-pause");
    assert.equal((await readSessionState(h.paths.sessionPath)).mode, "paused");
    await request("skin-resume");
    assert.equal((await readSessionState(h.paths.sessionPath)).mode, "active");
    await request("skin-restore");
    const restored = await readStudioState(h.paths.statePath);
    assert.equal(restored.persistenceEnabled, false);
    assert.equal(restored.lastNonNativeThemeId, "demo");
    assert.equal((await readSessionState(h.paths.sessionPath)).mode, "native");
    assert.equal(h.events.some((entry) => ["launch", "close"].includes(entry.action)), false);
  } finally { await service.close(); }
});
