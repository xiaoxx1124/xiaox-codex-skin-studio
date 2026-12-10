import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { createSkinController } from "../src/controller.mjs";
import { applySkin } from "../src/injector.mjs";
import { loadTheme } from "../src/theme-schema.mjs";
import { fileURLToPath } from "node:url";
import { runControllerProcess } from "../src/cli.mjs";

test("production injection and controller recover from a cold unmounted host before committing active", async (t) => {
  const window = new Window({ url: "app://-/index.html" });
  t.after(async () => { window.__heigeCodexSkinRuntime?.dispose(); await window.happyDOM.abort(); });
  const { document } = window;
  document.body.getBoundingClientRect = () => ({ width: 800, height: 600 });
  let decoded = 0;
  window.Image = class {
    naturalWidth = 1280; naturalHeight = 720;
    set src(value) { this.value = value; }
    decode() { decoded++; return Promise.resolve(); }
  };
  const theme = await loadTheme(fileURLToPath(new URL("../themes/caishen-readable", import.meta.url)));
  const identity = { pid: 42, executablePath: "C:\\fixture\\Codex.exe", startedAt: "cold-fixture" };
  const state = { schemaVersion: 2, persistenceEnabled: false, selectedThemeId: theme.manifest.id,
    lastNonNativeThemeId: theme.manifest.id, revision: 3, controlToken: Buffer.alloc(32, 7).toString("base64url") };
  let session = { schemaVersion: 1, mode: "native", process: identity, activeThemeId: null, keepUntilProcessExit: true };
  let injected = 0, owned = 0, activeCommits = 0;
  const failures = [];
  class RendererSession {
    async open() {}
    async evaluate(expression) { return window.eval(expression); }
    close() {}
  }
  const controller = createSkinController({
    readState: async () => structuredClone(state), readSession: async () => structuredClone(session),
    readTransition: async () => null, recoverTransition: async () => ({ state, recovered: false }),
    withLease: async (_operation, action) => action({}),
    writeSession: async (value) => { assert.equal(decoded, 1); activeCommits++; session = value; },
    probeCurrentProcess: async () => identity,
    validatePortOwner: async (value) => { assert.deepEqual(value, identity); owned++; return true; },
    supportsControlChannel: false,
    logger: { error: async (_event, error) => { failures.push(error.message); }, info: async () => {}, warn: async () => {} },
    injectSkin: async () => {
      injected++;
      return applySkin({ loadedTheme: theme, port: 9341, currentVersion: "5.5.18", deps: { Session: RendererSession,
        waitForRendererTargets: async () => [{ id: "cold-main", type: "page", url: "app://-/index.html",
          webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/cold-main" }] } });
    },
    removeSkin: async () => assert.fail("startup must not restore or close the client"),
    registerBackground: async () => assert.fail("session-only startup needs no background"),
    unregisterBackground: async () => assert.fail("the retained current process must remain active"),
    inspectBackground: async () => null, wakeBackground: async () => {}, verifyBackgroundHandshake: async () => null,
  });
  let mounts = 0;
  const result = await runControllerProcess(controller, { once: true, ephemeralRuntime: true, wait: async () => {
    mounts++;
    if (mounts === 1) {
      assert.equal(injected, 1);
      assert.equal(decoded, 0, "an unmounted host must not be acknowledged by image decode alone");
      assert.equal(activeCommits, 0);
      assert.equal(session.mode, "native");
      const root = document.createElement("div"); root.id = "root";
      root.innerHTML = "<main>mounted client</main>";
      root.getBoundingClientRect = () => ({ width: 800, height: 600 });
      document.body.append(root);
    }
  } });
  assert.equal(result.action, "inject", failures.join("; "));
  assert.equal(result.mode, "active");
  assert.equal(injected, 2);
  assert.ok(owned >= 2, "every injection must revalidate process/port ownership");
  assert.equal(activeCommits, 1);
  assert.equal(session.activeThemeId, theme.manifest.id);
  assert.deepEqual(JSON.parse(JSON.stringify(await window.__heigeCodexSkinRuntime.verifyRendered())),
    { renderVersion: 1, rendered: true, renderError: null });
  assert.equal(decoded, 1, "cached ACK still belongs to the verified image");
});
