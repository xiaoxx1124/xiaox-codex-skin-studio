import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { createRenderHealth } from "../src/render-health.mjs";
import { buildSkinMenuScript } from "../src/skin-menu.mjs";
import { skinStatus } from "../src/injector.mjs";

const SOURCE = "data:image/png;base64,iVBORw0KGgo=";
const OK = { renderVersion: 1, rendered: true, renderError: null };
function fixture(t, { selector = "#root", decoder = "success", timeoutMs = 25, settleMs = 1, hostWaitMs = timeoutMs } = {}) {
  const window = new Window({ url: "app://-/index.html" });
  const document = window.document;
  document.body.innerHTML = '<div id="root"><main>fixture</main></div>';
  const root = document.getElementById("root");
  for (const node of [root, document.body]) node.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600 });
  const style = document.createElement("style");
  style.textContent = selector + '{background-image:url("' + SOURCE + '")}';
  document.head.append(style);
  let decodeCount = 0;
  window.Image = class FixtureImage {
    naturalWidth = 640; naturalHeight = 360;
    set src(value) { this.value = value; }
    decode() {
      decodeCount += 1;
      return decoder === "timeout" ? new Promise(() => {}) : decoder === "fail" ? Promise.reject(new Error("not an image")) : Promise.resolve();
    }
  };
  let themeId = "fixture", disabled = false;
  const health = createRenderHealth({ document, style, currentThemeId: () => themeId, isCurrent: () => true,
    guard: { isDisabled: () => disabled }, backgroundSelector: selector, timeoutMs, settleMs, hostWaitMs });
  t.after(async () => { health.dispose(); await window.happyDOM.abort(); });
  return { window, document, root, style, health, get decodeCount() { return decodeCount; },
    setDisabled: (value) => { disabled = value; }, setTheme: (value) => { themeId = value; } };
}

for (const selector of ["body", "#root"]) test(`verifies the primary ${selector} image and caches only decoded bytes`, async (t) => {
  const f = fixture(t, { selector });
  assert.deepEqual(await f.health.verify(), OK);
  assert.deepEqual(await f.health.verify(), OK);
  assert.equal(f.decodeCount, 1);
  f.document.querySelector(selector).style.backgroundImage = "none";
  assert.equal((await f.health.verify()).renderError, "background-image-missing", "computed CSS is checked after cache hit");
});

test("a valid menu image cannot stand in for the primary background", async (t) => {
  const f = fixture(t, { selector: "body" });
  f.style.textContent = '#menu{background-image:url("' + SOURCE + '")}';
  f.document.body.insertAdjacentHTML("beforeend", '<div id="menu"></div>');
  assert.equal((await f.health.verify()).renderError, "background-image-missing");
  assert.equal(f.decodeCount, 0);
});

for (const attribute of ['data-app-shell-surface-backing="true"', 'data-app-shell-frame="true" data-app-shell-page-surface="true"']) {
  test(`detects a visible native backing instead of falsely acknowledging a decoded image: ${attribute}`, async (t) => {
    const f = fixture(t, { selector: "body" });
    assert.deepEqual(await f.health.verify(), OK);
    const backing = f.document.createElement("div");
    for (const part of attribute.matchAll(/([a-z-]+)="([a-z]+)"/g)) backing.setAttribute(part[1], part[2]);
    backing.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600 });
    f.root.append(backing);
    backing.style.backgroundImage = "none";
    backing.style.backgroundColor = "#fff";
    assert.equal((await f.health.verify()).renderError, "background-occluded-by-shell");
    backing.style.backgroundColor = "transparent";
    assert.deepEqual(await f.health.verify(), OK);
    backing.style.backgroundImage = "linear-gradient(#fff, #fff)";
    assert.equal((await f.health.verify()).renderError, "background-occluded-by-shell");
  });
}

test("rejects the WorkBuddy 5.11 white scroll-content layer instead of acknowledging a hidden theme", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await f.health.verify(), OK);
  const surface = f.document.createElement("div");
  surface.className = "teams-grid-scroll-content";
  surface.getBoundingClientRect = () => ({ x: 0, y: 0, width: 800, height: 600 });
  surface.style.backgroundColor = "rgb(255, 255, 255)";
  f.root.append(surface);
  assert.equal((await f.health.verify()).renderError, "background-occluded-by-shell");
  surface.style.backgroundColor = "transparent";
  assert.deepEqual(await f.health.verify(), OK);
});

test("rejects a computed image not belonging to the owned theme stylesheet", async (t) => {
  const f = fixture(t);
  f.root.style.backgroundImage = 'url("data:image/png;base64,AAAA")';
  assert.equal((await f.health.verify()).renderError, "background-image-missing");
});

for (const kind of ["zero", "hidden-ancestor", "zero-opacity"]) test(`rejects ${kind} host geometry or visibility`, async (t) => {
  const f = fixture(t);
  if (kind === "zero") f.root.getBoundingClientRect = () => ({ width: 0, height: 600 });
  if (kind === "hidden-ancestor") f.document.body.style.display = "none";
  if (kind === "zero-opacity") f.document.documentElement.style.opacity = "0";
  assert.equal((await f.health.verify()).renderError, "host-surface-hidden");
  assert.equal(f.decodeCount, 0);
});

for (const selector of ["body", "#root"]) test(`cold ${selector} layout waits for a mounted visible host before decoding and ACK`, async (t) => {
  const f = fixture(t, { selector, hostWaitMs: 150 });
  f.root.remove();
  let settled = false;
  const pending = f.health.verify().then((value) => { settled = true; return value; });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(settled, false, "a discoverable page is not yet a visible application");
  assert.equal(f.decodeCount, 0);
  f.document.body.append(f.root);
  assert.deepEqual(await pending, OK);
  assert.equal(f.decodeCount, 1);
});

test("cold host recovery still rejects an undecodable image", async (t) => {
  const f = fixture(t, { decoder: "fail", hostWaitMs: 150 });
  f.root.style.display = "none";
  const pending = f.health.verify();
  await new Promise((resolve) => setTimeout(resolve, 5));
  f.root.style.display = "";
  assert.equal((await pending).renderError, "background-image-decode-failed");
  assert.equal(f.decodeCount, 1);
});

test("theme invalidation cancels a pending host wait without ACKing the next revision", async (t) => {
  const f = fixture(t, { hostWaitMs: 1000 });
  f.root.remove();
  const pending = f.health.verify();
  f.health.invalidate();
  f.document.body.append(f.root);
  assert.equal((await pending).renderError, "render-verification-cancelled");
  assert.equal(f.decodeCount, 0);
  assert.equal(f.health.status().rendered, false);
  assert.deepEqual(await f.health.verify(), OK);
});

for (const decoder of ["fail", "timeout"]) test(`actual decoder ${decoder} cannot be acknowledged as applied`, async (t) => {
  const f = fixture(t, { decoder });
  const report = await f.health.verify();
  assert.equal(report.rendered, false);
  assert.equal(report.renderError, decoder === "fail" ? "background-image-decode-failed" : "render-verification-timeout");
});

test("waits for the readability guard and reports its disabled state", async (t) => {
  const f = fixture(t, { settleMs: 15 });
  const pending = f.health.verify();
  f.setDisabled(true);
  assert.equal((await pending).renderError, "guard-disabled");
  assert.equal(f.decodeCount, 0);
});

test("native selection needs no image decode and disposing cancels pending verification", async (t) => {
  const f = fixture(t, { settleMs: 30 });
  f.setTheme(null);
  assert.deepEqual(await f.health.verify(), OK);
  f.setTheme("fixture");
  const pending = f.health.verify();
  f.health.dispose();
  assert.equal((await pending).renderError, "render-verification-cancelled");
  assert.equal(f.decodeCount, 0);
});

test("the generated production menu awaits the same render contract on body", async (t) => {
  const f = fixture(t, { selector: "body" });
  f.style.remove();
  const generation = "a".repeat(32);
  const applied = await f.window.eval(buildSkinMenuScript({ entries: [{ id: "fixture", name: "fixture",
    css: 'body{background-image:url("' + SOURCE + '")}' }], activeId: "fixture", generation,
    styleId: "heige-codex-skin-style", menuId: "heige-codex-skin-menu", currentVersion: "5.5.18" }));
  assert.deepEqual(JSON.parse(JSON.stringify(applied)), { installVersion: 1, generation });
  const renderHealth = await f.window.__heigeCodexSkinRuntime.verifyRendered();
  assert.deepEqual(JSON.parse(JSON.stringify(renderHealth)), OK);
  const status = f.window.__heigeCodexSkinRuntime.status();
  assert.equal(status.renderVersion, 1);
  assert.equal(status.rendered, true);
  assert.equal(status.renderError, null);
  class RendererSession {
    async open() {}
    async evaluate(expression) { return f.window.eval(expression); }
    close() {}
  }
  const queried = await skinStatus({ port: 9341, deps: {
    Session: RendererSession,
    fetchRendererTargets: async () => [{ id: "verified", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/verified" }],
  } });
  assert.equal(queried.statuses[0].renderVersion, 1);
  assert.equal(queried.statuses[0].installed, true);
  assert.equal(queried.statuses[0].rendered, true);
  assert.equal(queried.statuses[0].renderError, null);
  assert.equal(f.decodeCount, 1, "production skinStatus reuses the exact decoded theme evidence");
  f.window.__heigeCodexSkinRuntime.dispose();
});
