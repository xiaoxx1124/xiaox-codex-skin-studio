import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { runWindowsManagerBridge, WINDOWS_MANAGER_VERSION } from "../src/windows-manager-bridge.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

async function harness({ request = async () => ({ policy: { paused: true }, targets: [] }), close = async () => {}, ensureState = async () => {}, skinRequest = async () => ({ themes: [] }), skinClose = async () => {}, skinInitialize = async () => {} } = {}) {
  const input = new PassThrough();
  const signals = new EventEmitter();
  const output = [], errors = [], requests = [], events = [];
  const skinRequests = [], skinEvents = [], skinProducts = [], productRequests = [], productEvents = [];
  const sink = (list) => new Writable({ write(bytes, _encoding, next) { list.push(bytes.toString("utf8")); next(); } });
  const done = runWindowsManagerBridge({
    input, output: sink(output), errorOutput: sink(errors), signals,
    paths: { stateRoot: "test-only" }, ensureState: async (paths) => { events.push("ensure"); await ensureState(paths); },
    resolveProductPaths: (product) => ({ stateRoot: product === "codex" ? "test-only" : "test-workbuddy" }),
    createServices: async () => {
      events.push("create");
      return {
        request: async (value) => { requests.push(value); return request(value); },
        close: async () => { events.push("close"); await close(); events.push("closed"); },
      };
    },
    createSkins: async (options) => {
      skinProducts.push(options);
      await skinInitialize(options);
      skinEvents.push("create");
      productEvents.push({ product: options.product, event: "create" });
      return {
        request: async (value) => { skinRequests.push(value); productRequests.push({ product: options.product, ...value }); return skinRequest(value, options); },
        close: async () => {
          skinEvents.push("close"); productEvents.push({ product: options.product, event: "close" });
          await skinClose(options); skinEvents.push("closed"); productEvents.push({ product: options.product, event: "closed" });
        },
      };
    },
  });
  await tick();
  const send = (id, action, params = {}) => input.write(JSON.stringify({ id, action, params }) + "\n");
  const lines = () => output.join("").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { input, signals, done, output, errors, requests, events, skinRequests, skinEvents, skinProducts, productRequests, productEvents, send, lines };
}

test("Windows bridge initializes only its private services and ping never checks feeds", async () => {
  const h = await harness();
  assert.deepEqual(h.lines(), [{ event: "ready", version: WINDOWS_MANAGER_VERSION }]);
  assert.deepEqual(h.requests, []);
  h.send(1, "manager-ping");
  h.send(2, "update-status");
  h.input.end();
  assert.equal(await h.done, 0);
  assert.deepEqual(h.requests, [{ action: "update-status", params: {} }]);
  assert.deepEqual(h.lines().find((item) => item.id === 1).result, { version: WINDOWS_MANAGER_VERSION, transport: "stdio", protocolVersion: 1 });
  assert.deepEqual(h.events, ["ensure", "create", "close", "closed"]);
  assert.equal(h.errors.length, 0);
});

test("Windows bridge rejects unsupported operations, additional transport controls and malformed JSON", async () => {
  const h = await harness();
  const bad = [
    { id: 1, action: "community-install", params: { id: "anything" } },
    { id: 2, action: "__proto__", params: {} },
    { id: 3, action: "update-status", params: { paths: "elsewhere" } },
    { id: 4, action: "update-stage", params: { target: "workbuddy", version: "5.11.4", url: "https://example.com" } },
    { id: 5, action: "update-takeover", params: { target: "workbuddy", enabled: true, confirmed: true, acknowledgedScope: "workbuddy-cache", scriptPath: "other.ps1" } },
    { id: 6, action: "update-status", params: {}, token: "extra" },
    { id: 0, action: "update-status", params: {} },
    { id: 7, action: "update-status", params: [] },
    { id: 8, action: "manager-close", params: { force: true } },
  ];
  for (const value of bad) h.input.write(JSON.stringify(value) + "\n");
  h.input.write("not json\n");
  h.input.write(Buffer.from([0xff, 0x0a]));
  h.input.end();
  assert.equal(await h.done, 0);
  assert.deepEqual(h.requests, []);
  const failures = h.lines().filter((item) => item.ok === false);
  assert.equal(failures.length, bad.length + 2);
});

test("Windows bridge bounds a line in bytes, recovers after oversized input and accepts split UTF-8", async () => {
  const h = await harness();
  const huge = Buffer.from(JSON.stringify({ id: 1, action: "update-import", params: { target: "workbuddy", path: "中".repeat(6000), version: "5.11.3" } }));
  h.input.write(huge.subarray(0, 7000));
  h.input.write(huge.subarray(7000));
  h.input.write("\n");
  const valid = Buffer.from(JSON.stringify({ id: 2, action: "update-import", params: { target: "workbuddy", path: "C:\\下载\\WorkBuddy.exe", version: "5.11.3" } }) + "\r\n");
  const split = valid.indexOf(Buffer.from("下")) + 1;
  h.input.write(valid.subarray(0, split));
  h.input.write(valid.subarray(split));
  h.input.end();
  assert.equal(await h.done, 0);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].params.path, "C:\\下载\\WorkBuddy.exe");
  assert.match(h.lines().find((item) => item.ok === false).message, /16 KiB/);
});

test("Windows bridge forwards the exact action and surfaces service validation errors without a stack", async () => {
  const h = await harness({ request: async (value) => {
    assert.deepEqual(value, { action: "update-install", params: { target: "workbuddy", version: "5.11.2", confirmed: true, allowDowngrade: false } });
    throw new Error("降级需要单独明确确认");
  } });
  h.send(1, "update-install", { target: "workbuddy", version: "5.11.2", confirmed: true, allowDowngrade: false });
  h.input.end();
  assert.equal(await h.done, 0);
  assert.deepEqual(h.lines()[1], { id: 1, ok: false, message: "降级需要单独明确确认" });
});

test("Windows bridge close stops new commands and drains accepted requests and installs before acknowledgement", async () => {
  const requestGate = deferred(), closeGate = deferred();
  const h = await harness({ request: async () => requestGate.promise, close: () => closeGate.promise });
  h.send(1, "update-install", { target: "workbuddy", version: "5.11.4", confirmed: true, allowDowngrade: false });
  h.send(2, "manager-close");
  h.send(3, "update-status");
  await tick();
  assert.equal(h.requests.length, 1);
  assert.equal(h.events.includes("close"), false);
  assert.equal(h.lines().some((item) => item.id === 2), false);
  assert.match(h.lines().find((item) => item.id === 3).message, /关闭/);
  requestGate.resolve({ installTask: { status: "running" } });
  await tick();
  assert.equal(h.events.includes("close"), true);
  assert.equal(h.lines().some((item) => item.id === 2), false);
  closeGate.resolve();
  assert.equal(await h.done, 0);
  assert.deepEqual(h.lines().at(-1), { id: 2, ok: true, result: { closed: true } });
});

test("Windows bridge processes status while another request waits and rejects an active duplicate id", async () => {
  const gate = deferred();
  const h = await harness({ request: async ({ action }) => action === "update-stage" ? gate.promise : { state: "available" } });
  h.send(1, "update-stage", { target: "workbuddy", version: "5.11.4" });
  h.send(2, "update-status");
  h.send(1, "update-status");
  await tick();
  assert.deepEqual(h.lines().find((item) => item.id === 2).result, { state: "available" });
  assert.match(h.lines().find((item) => item.id === 1).message, /编号/);
  gate.resolve({ staged: true });
  h.input.end();
  assert.equal(await h.done, 0);
});

test("Windows bridge EOF and termination signals drain services rather than force exit", async () => {
  for (const terminate of ["eof", "SIGTERM", "SIGINT"]) {
    const gate = deferred();
    const h = await harness({ close: () => gate.promise });
    if (terminate === "eof") h.input.end(); else h.signals.emit(terminate);
    await tick();
    assert.deepEqual(h.events, ["ensure", "create", "close"]);
    gate.resolve();
    assert.equal(await h.done, 0);
    assert.equal(h.signals.listenerCount("SIGTERM"), 0);
    assert.equal(h.input.listenerCount("data"), 0);
  }
});

test("Windows bridge initialization failures do not expose a stack or create a service", async () => {
  const h = await harness({ ensureState: async () => { throw new Error("SECRET_INTERNAL_STACK"); } });
  assert.equal(await h.done, 1);
  assert.deepEqual(h.events, ["ensure"]);
  assert.equal(h.lines()[0].event, "fatal");
  assert.doesNotMatch(h.output.join("") + h.errors.join(""), /SECRET_INTERNAL_STACK/);
});

test("Windows studio bridge routes skins separately and rejects additional action parameters", async () => {
  const h = await harness({ skinRequest: async ({ action }) => ({ action, themes: [{ id: "actual-theme" }] }) });
  h.send(1, "skin-list");
  h.send(2, "skin-create", { path: "C:\\Pictures\\wallpaper.png", name: "我的主题" });
  h.send(3, "skin-apply", { themeId: "actual-theme" });
  h.send(4, "skin-apply", { themeId: "actual-theme", scriptPath: "untrusted.ps1" });
  h.send(5, "skin-status");
  h.input.end();
  assert.equal(await h.done, 0);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.skinRequests.map(({ action }) => action), ["skin-list", "skin-create", "skin-apply", "skin-status"]);
  assert.equal(h.lines().find(({ id }) => id === 4).ok, false);
  assert.equal(h.lines().find(({ id }) => id === 1).result.themes[0].id, "actual-theme");
  assert.deepEqual(h.skinEvents, ["create", "close", "closed"]);
});

test("Windows studio bridge drains accepted skin work and both services on close", async () => {
  const workGate = deferred(), skinGate = deferred(), updateGate = deferred();
  const h = await harness({ skinRequest: () => workGate.promise, skinClose: () => skinGate.promise, close: () => updateGate.promise });
  h.send(1, "skin-apply", { themeId: "actual-theme" });
  h.send(2, "manager-close");
  await tick();
  assert.deepEqual(h.skinEvents, ["create"]);
  assert.equal(h.events.includes("close"), false);
  workGate.resolve({ applied: true });
  await tick();
  assert.equal(h.events.includes("close"), true);
  assert.equal(h.skinEvents.includes("close"), true);
  updateGate.resolve();
  await tick();
  assert.equal(h.lines().some(({ id }) => id === 2), false);
  skinGate.resolve();
  assert.equal(await h.done, 0);
  assert.equal(h.lines().at(-1).result.closed, true);
});

test("Windows studio bridge closes update services when skin initialization fails", async () => {
  const h = await harness({ skinInitialize: async () => { throw new Error("PRIVATE_SKIN_INIT"); } });
  assert.equal(await h.done, 1);
  assert.deepEqual(h.events, ["ensure", "create", "close", "closed"]);
  assert.equal(h.lines()[0].event, "fatal");
  assert.doesNotMatch(h.output.join("") + h.errors.join(""), /PRIVATE_SKIN_INIT/);
});

test("Windows bridge isolates target libraries and strips product before service dispatch", async () => {
  const h = await harness({ skinRequest: async ({ action }, { product, paths }) => ({ action, product, stateRoot: paths.stateRoot }) });
  assert.deepEqual(h.skinProducts.map(({ product }) => product), ["codex"]);
  h.send(1, "skin-status", { product: "workbuddy" });
  h.send(2, "skin-list", { product: "codex" });
  h.send(3, "community-list", { product: "workbuddy", q: "山水", sort: "recent", offset: 12 });
  h.send(4, "community-preview", { product: "codex", id: "ver_abcdefgh" });
  h.send(5, "community-install", { product: "workbuddy", id: "ver_abcdefgh" });
  h.input.end();
  assert.equal(await h.done, 0);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.skinProducts.map(({ product, paths }) => ({ product, paths })), [
    { product: "codex", paths: { stateRoot: "test-only" } },
    { product: "workbuddy", paths: { stateRoot: "test-workbuddy" } },
  ]);
  assert.deepEqual(h.productRequests.find(({ action }) => action === "community-list"), {
    product: "workbuddy", action: "community-list", params: { q: "山水", sort: "recent", offset: 12 },
  });
  assert.ok(h.skinRequests.every(({ params }) => !Object.hasOwn(params, "product")));
  assert.equal(h.lines().find(({ id }) => id === 1).result.stateRoot, "test-workbuddy");
  assert.equal(h.lines().find(({ id }) => id === 4).result.stateRoot, "test-only");
  assert.deepEqual(h.productEvents.filter(({ event }) => event === "closed").map(({ product }) => product).sort(), ["codex", "workbuddy"]);
});

test("Windows bridge rejects ambiguous community targets, unknown products and transport injection", async () => {
  const h = await harness();
  const bad = [
    ["skin-list", { product: "other" }],
    ["skin-status", { product: null }],
    ["skin-apply", { product: "workbuddy", themeId: "one", rendererUrl: "file:///other" }],
    ["community-list", { q: "", sort: "popular", offset: 0 }],
    ["community-preview", { product: "other", id: "ver_abcdefgh" }],
    ["community-install", { product: "workbuddy", id: "ver_abcdefgh", sha256: "a".repeat(64) }],
    ["community-install", { product: "workbuddy", id: "ver_abcdefgh", paths: { stateRoot: "elsewhere" } }],
    ["update-status", { product: "workbuddy" }],
    ["manager-close", { product: "workbuddy" }],
  ];
  bad.forEach(([action, params], index) => h.send(index + 1, action, params));
  h.input.end();
  assert.equal(await h.done, 0);
  assert.deepEqual(h.skinRequests, []);
  assert.deepEqual(h.requests, []);
  assert.equal(h.skinProducts.length, 1);
  assert.equal(h.lines().filter(({ ok }) => ok === false).length, bad.length);
});

test("Windows bridge forwards native user-theme deletion to the selected product", async () => {
  const h = await harness({ skinRequest: async ({ action, params }) => ({ action, deleted: action === "skin-delete", themeId: params.themeId }) });
  h.send(1, "skin-delete", { themeId: "lock" });
  h.send(2, "skin-delete", { product: "workbuddy", themeId: "shared-theme" });
  h.send(3, "skin-delete", { themeId: "lock", paths: { stateRoot: "elsewhere" } });
  h.input.end();
  assert.equal(await h.done, 0);
  assert.deepEqual(h.productRequests, [
    { product: "codex", action: "skin-delete", params: { themeId: "lock" } },
    { product: "workbuddy", action: "skin-delete", params: { themeId: "shared-theme" } },
  ]);
  assert.deepEqual(h.lines().find(({ id }) => id === 1), {
    id: 1, ok: true, result: { action: "skin-delete", deleted: true, themeId: "lock" },
  });
  assert.deepEqual(h.lines().find(({ id }) => id === 2), {
    id: 2, ok: true, result: { action: "skin-delete", deleted: true, themeId: "shared-theme" },
  });
  assert.equal(h.lines().find(({ id }) => id === 3).ok, false);
});

test("Windows bridge shares lazy target initialization and drains it plus community work before close", async () => {
  const initializeGate = deferred(), requestGate = deferred(), closeGate = deferred();
  const h = await harness({
    skinInitialize: ({ product }) => product === "workbuddy" ? initializeGate.promise : undefined,
    skinRequest: async ({ action }) => action === "community-install" ? requestGate.promise : { state: {} },
    skinClose: ({ product }) => product === "workbuddy" ? closeGate.promise : undefined,
  });
  h.send(1, "community-install", { product: "workbuddy", id: "ver_abcdefgh" });
  h.send(2, "skin-status", { product: "workbuddy" });
  h.send(3, "manager-close");
  await tick();
  assert.equal(h.skinProducts.filter(({ product }) => product === "workbuddy").length, 1);
  assert.equal(h.productEvents.some(({ event }) => event === "close"), false);
  initializeGate.resolve();
  await tick();
  assert.equal(h.lines().find(({ id }) => id === 2).ok, true);
  assert.equal(h.lines().some(({ id }) => id === 3), false);
  requestGate.resolve({ themeId: "community-installed", applied: false });
  await tick();
  assert.equal(h.productEvents.some(({ product, event }) => product === "workbuddy" && event === "close"), true);
  assert.equal(h.lines().some(({ id }) => id === 3), false);
  closeGate.resolve();
  assert.equal(await h.done, 0);
  assert.equal(h.lines().at(-1).id, 3);
  assert.equal(h.productEvents.filter(({ event }) => event === "closed").length, 2);
});

test("Windows bridge reports a lazy target failure and still drains available services", async () => {
  const h = await harness({ skinInitialize: ({ product }) => {
    if (product === "workbuddy") throw new Error("WorkBuddy 入口暂时不可用");
  } });
  h.send(1, "skin-list", { product: "workbuddy" });
  await tick();
  h.send(2, "skin-list", { product: "codex" });
  h.send(3, "manager-close");
  assert.equal(await h.done, 0);
  assert.match(h.lines().find(({ id }) => id === 1).message, /WorkBuddy/);
  assert.equal(h.lines().find(({ id }) => id === 2).ok, true);
  assert.deepEqual(h.productEvents, [
    { product: "codex", event: "create" },
    { product: "codex", event: "close" },
    { product: "codex", event: "closed" },
  ]);
});
