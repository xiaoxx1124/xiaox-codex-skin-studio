import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  applySkin,
  deliverThemeSelectionResult,
  deliverUpdateCheckResult,
  removeSkin,
  skinStatus,
} from "../src/injector.mjs";

function png(width, height, bytes = 24) {
  const result = Buffer.alloc(Math.max(bytes, 24));
  Buffer.from("89504e470d0a1a0a", "hex").copy(result, 0);
  result.writeUInt32BE(13, 8);
  result.write("IHDR", 12, "ascii");
  result.writeUInt32BE(width, 16);
  result.writeUInt32BE(height, 20);
  return result;
}

class FakeSession {
  static expressions = [];
  static commands = [];
  static options = [];
  static commandOptions = [];
  generation = null;
  static currentGeneration = null;
  constructor(url, options) {
    this.closed = false;
    FakeSession.options.push({ url, options });
  }
  async open() { return this; }
  async send(command, _params, options) { FakeSession.commands.push(command); FakeSession.commandOptions.push(options); }
  async evaluate(expression) {
    FakeSession.expressions.push(expression);
    if (expression.includes("const data =")) {
      this.generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
      FakeSession.currentGeneration = this.generation;
      return { installVersion: 1, generation: this.generation };
    }
    if (expression.includes("installed:")) {
      const generationEvidence = expression.includes("runtimeGeneration") ? {
        runtimeGeneration: FakeSession.currentGeneration,
        styleGeneration: FakeSession.currentGeneration,
        menuGeneration: FakeSession.currentGeneration,
      } : {};
      const installExpression = FakeSession.expressions.find((item) => item.includes("const data ="));
      return {
        installed: true,
        generation: FakeSession.currentGeneration,
        ...generationEvidence,
        mode: "active",
        themeId: installExpression?.includes('"activeId":null') ? null : "demo",
        menu: true,
        persistenceEnabled: true,
        revision: 7,
        renderVersion: 1, rendered: true, renderError: null,
      };
    }
    return true;
  }
  close() { this.closed = true; }
}

async function fixture() {
  FakeSession.currentGeneration = null;
  const root = await mkdtemp(join(tmpdir(), "heige-injector-"));
  await writeFile(join(root, "hero.png"), png(640, 360));
  return {
    loaded: {
      root,
      heroPath: join(root, "hero.png"),
      manifest: {
        id: "demo",
        name: "Demo",
        colors: { accent: "#19C9E5", secondary: "#ED6EC1", surface: "#F5F6FC", text: "#122C60" },
        copy: null,
      },
    },
    deps: {
      waitForRendererTargets: async () => [
        { id: "overlay", type: "page", url: "app://-/index.html?initialRoute=%2Favatar-overlay", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/overlay" },
        { id: "one", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/one" },
      ],
      fetchRendererTargets: async () => [
        { id: "overlay", type: "page", url: "app://-/index.html?initialRoute=%2Favatar-overlay", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/overlay" },
        { id: "one", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/one" },
      ],
      Session: FakeSession,
      currentVersion: "5.2.2",
    },
  };
}

test("applies the skin to the main window only, never the pet overlay", async () => {
  FakeSession.expressions = [];
  FakeSession.commands = [];
  FakeSession.runtimeGeneration = null;
  const { loaded, deps } = await fixture();
  const result = await applySkin({ loadedTheme: loaded, port: 9341, deps });
  assert.equal(result.applied, 1);
  assert.deepEqual(result.targets, ["one"]);
  assert.deepEqual(result.results.skipped.map(({ id, kind }) => ({ id, kind })), [
    { id: "overlay", kind: "overlay" },
  ]);
  assert.match(FakeSession.expressions[0], /heige-codex-skin-style/);
  assert.match(FakeSession.expressions[0], /data:image\/png;base64/);
  assert.deepEqual(FakeSession.commands, ["Page.bringToFront"]);
});

test("keeps waiting when only the pet overlay renderer exists", async () => {
  const { loaded, deps } = await fixture();
  deps.waitForRendererTargets = async () => [
    { id: "overlay", type: "page", url: "app://-/index.html?initialRoute=%2Favatar-overlay", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/overlay" },
  ];
  await assert.rejects(
    applySkin({ loadedTheme: loaded, port: 9341, deps: { ...deps, waitTimeoutMs: 30, pollMs: 5 } }),
    /主窗口/,
  );
});

test("injects the in-app switcher menu with every loaded theme", async () => {
  FakeSession.expressions = [];
  const { loaded, deps } = await fixture();
  loaded.manifest.previewFocus = { x: 50, y: 24 };
  const second = structuredClone(loaded);
  second.manifest.id = "night-city";
  second.manifest.name = "Night City";
  const result = await applySkin({ loadedTheme: loaded, themes: [loaded, second], port: 9341, deps });
  assert.deepEqual(result.menuThemes, ["demo", "night-city"]);
  assert.match(FakeSession.expressions[0], /heige-codex-skin-menu/);
  assert.match(FakeSession.expressions[0], /"activeId":"demo"/);
  assert.match(FakeSession.expressions[0], /"night-city"/);
  assert.match(FakeSession.expressions[0], /"previewFocus":\{"x":50,"y":24\}/);
});

test("keeps the menu resources while rendering the authoritative native selection", async () => {
  FakeSession.expressions = [];
  const { loaded, deps } = await fixture();

  await applySkin({ loadedTheme: loaded, activeId: null, port: 9341, deps });

  assert.match(FakeSession.expressions[0], /"activeId":null/);
  assert.match(FakeSession.expressions[0], /"id":"demo"/);
});

test("passes the read-only persistence control descriptor into every main menu", async () => {
  FakeSession.expressions = [];
  const { loaded, deps } = await fixture();
  const control = {
    available: true,
    persistenceEnabled: false,
    revision: 3,
    endpoint: "http://127.0.0.1:43123/v1/persistence",
    token: Buffer.alloc(32, 7).toString("base64url"),
    launcherName: "HeiGe 皮肤启动器",
  };
  await applySkin({ loadedTheme: loaded, port: 9341, control, deps });
  assert.match(FakeSession.expressions[0], /"persistenceEnabled":false/);
  assert.match(FakeSession.expressions[0], /127\.0\.0\.1:43123\/v1\/persistence/);
  assert.match(FakeSession.expressions[0], /persistence-switch/);
});

test("removes and checks the live style without persistent machinery", async () => {
  FakeSession.expressions = [];
  const { deps } = await fixture();
  FakeSession.currentGeneration = "a".repeat(32);
  assert.equal((await removeSkin({ port: 9341, deps })).removed, 2, "pause 要连宠物悬浮层一起清理");
  FakeSession.commands = [];
  const status = await skinStatus({ port: 9341, deps });
  assert.deepEqual(status.statuses, [{
    installed: true,
    generation: "a".repeat(32),
    mode: "active",
    themeId: "demo",
    menu: true,
    persistenceEnabled: true,
    revision: 7,
    renderVersion: 1, rendered: true, renderError: null,
  }]);
  assert.equal(status.results.succeeded[0].kind, "main");
  assert.match(FakeSession.expressions.at(-1), /const includeControlRequest = false/);
  assert.match(FakeSession.expressions[0], /remove\(\)/);
  assert.match(FakeSession.expressions[0], /heige-codex-skin-menu/);
  assert.match(FakeSession.expressions[0], /__heigeCodexSkinRuntime\?\.dispose/);
  assert.deepEqual(FakeSession.commands, [], "后台状态读取不得抢前台焦点");
});

test("status exposes renderer control requests only to an explicit internal caller", async () => {
  FakeSession.expressions = [];
  const { deps } = await fixture();

  await skinStatus({ port: 9341, includeControlRequest: true, deps });

  assert.match(FakeSession.expressions[0], /const includeControlRequest = true/);
  await assert.rejects(
    skinStatus({ port: 9341, includeControlRequest: "true", deps }),
    /includeControlRequest 必须是布尔值/,
  );
});

test("status discovery and evaluation share an explicit caller budget", async () => {
  const { deps } = await fixture();
  const observed = {};
  let clock = 0;
  await skinStatus({
    port: 9341,
    timeoutMs: 2_000,
    now: () => clock,
    deps: {
      ...deps,
      fetchRendererTargets: async (_port, options) => {
        observed.discovery = options.timeoutMs;
        clock += 500;
        return deps.fetchRendererTargets(_port, options);
      },
      Session: class extends FakeSession {
        async evaluate(expression, options) {
          observed.evaluation = options.timeoutMs;
          return super.evaluate(expression, options);
        }
      },
    },
  });
  assert.equal(observed.discovery, 2_000);
  assert.ok(observed.evaluation > 0 && observed.evaluation < 2_000);
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "100"]) {
    await assert.rejects(skinStatus({ port: 9341, timeoutMs: invalid, deps }), /timeoutMs/);
  }
});

test("status extracts only the exact renderer update request shape", async () => {
  FakeSession.expressions = [];
  const { deps } = await fixture();

  await skinStatus({ port: 9341, includeControlRequest: true, deps });

  const expression = FakeSession.expressions[0];
  assert.match(expression, /request\.action === "check-update"/);
  assert.match(expression, /"action", "capability", "generation", "requestId", "schemaVersion"/);
});

test("status extracts publish-user-theme and delete-user-theme for CDP fallback", async () => {
  FakeSession.expressions = [];
  const { deps } = await fixture();

  await skinStatus({ port: 9341, includeControlRequest: true, deps });

  const expression = FakeSession.expressions[0];
  assert.match(expression, /request\.action === "publish-user-theme"/);
  assert.match(expression, /request\.action === "delete-user-theme"/);
  assert.match(expression, /data:image\\\/\(\?:png\|jpeg\|webp\)/);
  assert.match(expression, /12_000_000/);
});

test("delivers an update result only through the current renderer callback", async () => {
  FakeSession.expressions = [];
  const { deps } = await fixture();
  const result = await deliverUpdateCheckResult({
    port: 9341,
    generation: "a".repeat(32),
    requestId: "b".repeat(32),
    result: {
      status: "latest",
      currentVersion: "5.2.2",
      latestVersion: "5.2.2",
      releaseUrl:
        "https://github.com/HeiGeAi/heige-codex-skin-studio/releases/tag/v5.2.2",
    },
    deps,
  });

  assert.equal(result.delivered, 1);
  assert.match(FakeSession.expressions.at(-1), /receiveUpdateCheckResult/);
  assert.match(FakeSession.expressions.at(-1), /"generation":"a{32}"/);
});

test("delivers a theme selection result through the current renderer callback", async () => {
  FakeSession.expressions = [];
  const { deps } = await fixture();
  const result = await deliverThemeSelectionResult({
    port: 9341,
    requestId: "b".repeat(32),
    themeId: "genshin-night",
    revision: 8,
    persistenceEnabled: false,
    deps,
  });

  assert.equal(result.delivered, 1);
  assert.match(FakeSession.expressions.at(-1), /receiveThemeSelectionResult/);
  assert.match(FakeSession.expressions.at(-1), /"themeId":"genshin-night"/);
  assert.match(FakeSession.expressions.at(-1), /"revision":8/);
});

test("rejects malformed update delivery before opening a renderer session", async () => {
  FakeSession.expressions = [];
  const { deps } = await fixture();
  await assert.rejects(
    deliverUpdateCheckResult({
      port: 9341,
      generation: "a".repeat(32),
      requestId: "b".repeat(32),
      result: {
        status: "latest",
        currentVersion: "5.2.2",
        latestVersion: "5.2.2",
        releaseUrl: "https://github.com/other/project/releases/tag/v5.2.2",
      },
      deps,
    }),
    /发布地址/,
  );
  assert.equal(FakeSession.expressions.length, 0);
});

test("renderer evaluation skips optional event-domain handshakes", async () => {
  FakeSession.expressions = [];
  FakeSession.options = [];
  const { deps } = await fixture();
  const result = await removeSkin({ port: 9341, product: "codex", deps });
  assert.equal(result.removed, 2);
  assert.equal(FakeSession.options.length, 2);
  assert.ok(FakeSession.options.every(({ options }) => options?.enableDomains === false));
});

test("best-effort foreground activation uses a short bounded command budget", async () => {
  FakeSession.expressions = [];
  FakeSession.options = [];
  FakeSession.commands = [];
  FakeSession.commandOptions = [];
  const { loaded, deps } = await fixture();
  await applySkin({ loadedTheme: loaded, port: 9341, deps });
  assert.deepEqual(FakeSession.commands, ["Page.bringToFront"]);
  assert.equal(FakeSession.commandOptions[0].timeoutMs, 750);
  assert.ok(FakeSession.options.every(({ options }) => options?.enableDomains === false));
});

test("target failures retain a sanitized command and failure kind", async () => {
  const { loaded, deps } = await fixture();
  class FailedSession {
    async open() { return this; }
    async send() {}
    async evaluate() {
      throw Object.assign(new Error("sensitive detail"), {
        cdpMethod: "Runtime.evaluate", kind: "timeout",
      });
    }
    close() {}
  }
  deps.Session = FailedSession;
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341,
    deps: { ...deps, operationTimeoutMs: 10 } }), (error) => {
    assert.equal(error.results.failed[0].error, "目标连接或执行失败（Runtime.evaluate:timeout）");
    assert.match(error.message, /Runtime\.evaluate:timeout/);
    assert.doesNotMatch(error.results.failed[0].error, /sensitive detail/);
    assert.doesNotMatch(error.message, /sensitive detail/);
    return true;
  });
});

test("installation acknowledgement is followed by lightweight verified render polling", async () => {
  const { loaded, deps } = await fixture();
  let sessions = 0;
  let probes = 0;
  let generation = null;
  class AckThenProbeSession {
    generation = null;
    constructor() { sessions++; }
    async open() {}
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        this.generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        generation = this.generation;
        return { installVersion: 1, generation: this.generation };
      }
      probes++;
      return { installed: true, menu: true, generation, runtimeGeneration: generation,
        styleGeneration: generation, menuGeneration: generation, themeId: "demo",
        renderVersion: 1, rendered: probes >= 2, renderError: null };
    }
    close() {}
  }
  deps.Session = AckThenProbeSession;
  const result = await applySkin({ loadedTheme: loaded, port: 9341, deps, probeIntervalMs: 1,
    wait: async () => {} });
  assert.equal(result.applied, 1);
  assert.equal(sessions, 3);
  assert.equal(probes, 2);
});

test("an installation timeout can be accepted only after a later matching render proof", async () => {
  const { loaded, deps } = await fixture();
  let clock = 0;
  let sessions = 0;
  let generation = null;
  class LateApplySession {
    constructor() { sessions++; }
    async open() {}
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        clock += 20;
        throw Object.assign(new Error("late ack"), { cdpMethod: "Runtime.evaluate", kind: "timeout" });
      }
      return { installed: true, menu: true, generation, runtimeGeneration: generation,
        styleGeneration: generation, menuGeneration: generation, themeId: "demo",
        renderVersion: 1, rendered: true, renderError: null };
    }
    close() {}
  }
  deps.Session = LateApplySession;
  const result = await applySkin({ loadedTheme: loaded, port: 9341,
    deps: { ...deps, operationTimeoutMs: 100 }, now: () => clock,
    wait: async (ms) => { clock += ms; }, probeIntervalMs: 1 });
  assert.equal(result.applied, 1);
  assert.equal(sessions, 2);
  assert.deepEqual(result.results.failed, []);
});

test("a renderer that never proves the selected paint still fails installation", async () => {
  const { loaded, deps } = await fixture();
  let clock = 0;
  let generation = null;
  deps.Session = class {
    generation = null;
    async open() {}
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        this.generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        generation = this.generation;
        return { installVersion: 1, generation: this.generation };
      }
      return { installed: true, menu: true, generation, runtimeGeneration: generation,
        styleGeneration: generation, menuGeneration: generation, themeId: "other",
        renderVersion: 1, rendered: true, renderError: null };
    }
    close() {}
  };
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341,
    deps: { ...deps, operationTimeoutMs: 20 }, now: () => clock,
    wait: async (ms) => { clock += ms; }, probeIntervalMs: 1 }),
  (error) => error.code === "ALL_MAIN_TARGETS_FAILED" && error.results.succeeded.length === 0);
});

test("an unresolved render confirmation keeps sanitized evidence without inventing a CDP timeout", async () => {
  const { loaded, deps } = await fixture();
  let clock = 0;
  let generation = null;
  deps.Session = class {
    async open() {}
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        return { installVersion: 1, generation };
      }
      return { installed: true, menu: true, generation, runtimeGeneration: generation,
        styleGeneration: generation, menuGeneration: generation, themeId: "demo",
        renderVersion: 1, rendered: false, renderError: "host-surface-hidden" };
    }
    close() {}
  };
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341,
    deps: { ...deps, operationTimeoutMs: 20 }, now: () => clock,
    wait: async (ms) => { clock += ms; }, probeIntervalMs: 1 }), (error) => {
    assert.equal(error.code, "ALL_MAIN_TARGETS_FAILED");
    assert.match(error.message, /客户端主界面尚未完成显示/);
    assert.equal(error.results.failed[0].renderError, "host-surface-hidden");
    assert.equal(error.results.failed[0].error, "客户端未返回可验证的皮肤生效结果");
    assert.deepEqual(error.results.failed[0].confirmation, {
      installed: true, menu: true, themeId: "demo", generationMatches: true,
      runtimeGenerationMatches: true, styleGenerationMatches: true,
      menuGenerationMatches: true, renderVersion: 1, rendered: false,
      renderError: "host-surface-hidden",
    });
    assert.doesNotMatch(JSON.stringify(error.results), /Runtime\.evaluate:timeout/);
    return true;
  });
});

test("an installation timeout cannot accept an older same-theme generation", async () => {
  const { loaded, deps } = await fixture();
  let clock = 0;
  let sessions = 0;
  class OldGenerationSession {
    constructor() { sessions++; }
    async open() {}
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        clock += 20;
        throw Object.assign(new Error("late ack"), { cdpMethod: "Runtime.evaluate", kind: "timeout" });
      }
      return { installed: true, menu: true, generation: "a".repeat(32), runtimeGeneration: "a".repeat(32),
        styleGeneration: "a".repeat(32), menuGeneration: "a".repeat(32), themeId: "demo",
        renderVersion: 1, rendered: true, renderError: null };
    }
    close() {}
  }
  deps.Session = OldGenerationSession;
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341,
    deps: { ...deps, operationTimeoutMs: 60 }, now: () => clock,
    wait: async (ms) => { clock += ms; }, probeIntervalMs: 1 }),
  (error) => error.code === "ALL_MAIN_TARGETS_FAILED" && error.results.succeeded.length === 0);
  assert.ok(sessions >= 2);
});

test("a transient hidden-host probe remains a retryable failure", async () => {
  const { loaded, deps } = await fixture();
  let clock = 0;
  class HiddenHostSession {
    static currentGeneration = null;
    async open() {}
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        HiddenHostSession.currentGeneration = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        return { installVersion: 1, generation: HiddenHostSession.currentGeneration };
      }
      return { installed: true, menu: true, generation: HiddenHostSession.currentGeneration, themeId: "demo",
        runtimeGeneration: HiddenHostSession.currentGeneration,
        styleGeneration: HiddenHostSession.currentGeneration,
        menuGeneration: HiddenHostSession.currentGeneration,
        renderVersion: 1, rendered: false, renderError: "host-surface-hidden" };
    }
    close() {}
  }
  deps.Session = HiddenHostSession;
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341,
    deps: { ...deps, operationTimeoutMs: 50 }, now: () => clock,
    wait: async (ms) => { clock += ms; }, probeIntervalMs: 1 }), (error) => {
    assert.equal(error.results.failed.length, 1);
    assert.equal(error.results.failed[0].renderError, "host-surface-hidden");
    return true;
  });
});

test("a stale renderer failure cannot be attributed to the current installation", async () => {
  const { loaded, deps } = await fixture();
  let clock = 0;
  let probes = 0;
  class StaleFailureSession {
    static currentGeneration = null;
    async open() {}
    async send() {}
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        StaleFailureSession.currentGeneration = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        return { installVersion: 1, generation: StaleFailureSession.currentGeneration };
      }
      probes++;
      if (probes === 1) return { installed: true, menu: true, generation: "a".repeat(32),
        runtimeGeneration: "a".repeat(32), styleGeneration: "a".repeat(32), menuGeneration: "a".repeat(32),
        themeId: "demo", renderVersion: 1, rendered: false, renderError: "guard-disabled" };
      return { installed: true, menu: true, generation: StaleFailureSession.currentGeneration,
        runtimeGeneration: StaleFailureSession.currentGeneration, styleGeneration: StaleFailureSession.currentGeneration,
        menuGeneration: StaleFailureSession.currentGeneration, themeId: "demo",
        renderVersion: 1, rendered: true, renderError: null };
    }
    close() {}
  }
  deps.Session = StaleFailureSession;
  const result = await applySkin({ loadedTheme: loaded, port: 9341, deps, now: () => clock,
    wait: async (ms) => { clock += ms; }, probeIntervalMs: 1 });
  assert.equal(result.applied, 1);
  assert.equal(probes, 2);
  assert.deepEqual(result.results.failed, []);
});

test("renderer operations stop starting targets after their total deadline", async () => {
  const { loaded, deps } = await fixture();
  let clock = 0;
  let opened = 0;
  class SlowFirstSession {
    generation = null;
    async open() { clock += 2; opened++; return this; }
    async send() {}
    async evaluate(expression) {
      clock += 10;
      if (!expression.includes("const data =")) return { installed: true, menu: true, generation: this.generation,
        runtimeGeneration: this.generation, styleGeneration: this.generation, menuGeneration: this.generation,
        themeId: "demo", renderVersion: null, rendered: false, renderError: null };
      this.generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
      return { installVersion: 1, generation: this.generation };
    }
    close() {}
  }
  deps.Session = SlowFirstSession;
  deps.operationTimeoutMs = 1;
  deps.waitForRendererTargets = async () => [
    { id: "one", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/one" },
    { id: "two", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/two" },
  ];
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341, deps, now: () => clock,
    wait: async (ms) => { clock += ms; } }), (error) => {
    assert.equal(opened, 1, "a later target must not start after the operation deadline");
    assert.deepEqual(error.results.failed.map(({ id }) => id).sort(), ["one", "two"]);
    assert.equal(error.results.failed.find(({ id }) => id === "two").error, "目标连接或执行失败（deadline:timeout）");
    assert.equal(error.results.failed.find(({ id }) => id === "one").error, "目标连接或执行失败（deadline:timeout）");
    return true;
  });
});

test("one dead target does not abort injection into the survivors", async () => {
  const { loaded, deps } = await fixture();
  class FlakySession {
    static currentGeneration = null;
    constructor(url) { this.url = url; }
    generation = null;
    async open() { if (this.url.endsWith("/dead")) throw new Error("connection refused"); return this; }
    async evaluate(expression) {
      if (expression.includes("const data =")) {
        this.generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        FlakySession.currentGeneration = this.generation;
        return { installVersion: 1, generation: this.generation };
      }
      return { installed: true, menu: true, generation: FlakySession.currentGeneration,
        runtimeGeneration: FlakySession.currentGeneration, styleGeneration: FlakySession.currentGeneration,
        menuGeneration: FlakySession.currentGeneration, themeId: "demo",
        renderVersion: 1, rendered: true, renderError: null };
    }
    close() {}
  }
  deps.waitForRendererTargets = async () => [
    { id: "dead", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/dead" },
    { id: "alive", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/alive" },
  ];
  deps.Session = FlakySession;
  const result = await applySkin({ loadedTheme: loaded, port: 9341, deps });
  assert.equal(result.applied, 1, "存活窗口仍被注入");
  assert.deepEqual(result.targets, ["alive"]);
  assert.deepEqual(result.failed, ["dead"]);
  assert.equal(result.results.failed[0].error, "目标连接或执行失败（unknown:failed）");
  assert.equal("webSocketDebuggerUrl" in result.results.failed[0], false);
});

test("apply throws only when every target fails", async () => {
  const { loaded, deps } = await fixture();
  class DeadSession {
    async open() { throw new Error("all dead"); }
    async evaluate() { return true; }
    close() {}
  }
  deps.Session = DeadSession;
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341, deps }), /注入失败/);
});

for (const value of [true, false, undefined, { renderVersion: 1, rendered: false, renderError: "background-image-missing" },
  { renderVersion: 1, rendered: false, renderError: "guard-disabled" },
  { renderVersion: 1, rendered: false, renderError: "host-surface-hidden" }]) {
  test(`a renderer response without verified paint is never counted as applied: ${JSON.stringify(value)}`, async () => {
    const { loaded, deps } = await fixture();
    deps.Session = class { async open() {} async evaluate() { return value; } close() {} };
    await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341, deps }), (error) => {
      assert.equal(error.code, "ALL_MAIN_TARGETS_FAILED");
      assert.equal(error.results.succeeded.length, 0);
      assert.equal(error.results.failed[0].renderError, value?.renderError);
      assert.doesNotMatch(error.message, /data:image|base64|secret/);
      return true;
    });
  });
}

test("unknown renderer failure details cannot leak through the structured startup result", async () => {
  const { loaded, deps } = await fixture();
  deps.Session = class { async open() {} async evaluate() {
    return { renderVersion: 1, rendered: false, renderError: "secret-data:image/png;base64,AAAA" };
  } close() {} };
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341, deps }), (error) => {
    assert.equal(error.results.failed[0].renderError, undefined);
    assert.doesNotMatch(JSON.stringify(error.results) + error.message, /secret|data:image|base64/);
    return true;
  });
});

test("overlay success cannot hide total main-window failure", async () => {
  const { deps } = await fixture();
  class MainDeadSession {
    constructor(url) { this.url = url; }
    async open() {
      if (this.url.endsWith("/main-dead")) throw new Error("connection refused");
      return this;
    }
    async evaluate() { return true; }
    close() {}
  }
  deps.Session = MainDeadSession;
  deps.fetchRendererTargets = async () => [
    { id: "main-dead", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/main-dead" },
    { id: "overlay-alive", type: "page", url: "app://-/index.html?initialRoute=%2Favatar-overlay", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/overlay-alive" },
  ];
  await assert.rejects(removeSkin({ port: 9341, deps }), (error) => {
    assert.equal(error.code, "ALL_MAIN_TARGETS_FAILED");
    assert.equal(error.results.failed[0].id, "main-dead");
    assert.equal(error.results.succeeded[0].id, "overlay-alive");
    assert.equal("webSocketDebuggerUrl" in error.results.failed[0], false);
    return true;
  });
});

test("status and remove fail when no exact main renderer exists", async () => {
  const { deps } = await fixture();
  const constructed = [];
  deps.Session = class RecordingSession {
    constructor(url) { constructed.push(url); }
    async open() { return this; }
    async evaluate() { return true; }
    close() {}
  };
  deps.fetchRendererTargets = async () => [
    { id: "overlay", type: "page", url: "app://-/index.html?initialRoute=%2Favatar-overlay", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/overlay" },
    { id: "local-page", type: "page", url: "http://127.0.0.1:5175/", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/local-page" },
  ];
  await assert.rejects(skinStatus({ port: 9341, deps }), (error) => error.code === "NO_MAIN_RENDERER");
  await assert.rejects(removeSkin({ port: 9341, deps }), (error) => {
    assert.equal(error.code, "NO_MAIN_RENDERER");
    assert.deepEqual(error.results.skipped.map(({ id }) => id), ["local-page"]);
    return true;
  });
  assert.equal(constructed.some((url) => url.endsWith("/local-page")), false);
});

test("status reports safe per-target evidence when every exact main fails", async () => {
  const { deps } = await fixture();
  deps.fetchRendererTargets = async () => [
    { id: "dead", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/dead" },
  ];
  deps.Session = class DeadSession {
    async open() { throw new Error("ws://127.0.0.1:9341/private-path secret stack"); }
    close() {}
  };
  await assert.rejects(skinStatus({ port: 9341, deps }), (error) => {
    assert.equal(error.code, "ALL_MAIN_TARGETS_FAILED");
    assert.deepEqual(error.results.failed, [{
      id: "dead",
      url: "app://-/index.html",
      kind: "main",
      error: "目标连接或执行失败（unknown:failed）",
    }]);
    assert.doesNotMatch(JSON.stringify(error.results), /private-path|secret|stack|webSocketDebuggerUrl/);
    return true;
  });
});

test("rejects compressed dimension bombs before CDP evaluation", async () => {
  FakeSession.expressions = [];
  const { loaded, deps } = await fixture();
  await writeFile(loaded.heroPath, png(8000, 8000, 1024));
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341, deps }), /像素|pixel/i);
  assert.equal(FakeSession.expressions.length, 0);
});

test("uses the validated load snapshot if an asset path changes before injection", async () => {
  FakeSession.expressions = [];
  const { loaded, deps } = await fixture();
  loaded.assetBuffers = { hero: png(640, 360), logo: null, polaroid: null };
  await writeFile(loaded.heroPath, png(8000, 8000, 1024));
  const result = await applySkin({ loadedTheme: loaded, port: 9341, deps });
  assert.equal(result.applied, 1);
  assert.equal(FakeSession.expressions.length, 2);
  assert.match(FakeSession.expressions[0], /const data =/);
  assert.match(FakeSession.expressions[1], /installed: Boolean/);
});

test("rejects an oversized in-memory snapshot before encoding or CDP evaluation", async () => {
  FakeSession.expressions = [];
  const { loaded, deps } = await fixture();
  loaded.assetBuffers = {
    hero: new Uint8Array((8 * 1024 * 1024) + 1),
    logo: null,
    polaroid: null,
  };
  await assert.rejects(applySkin({ loadedTheme: loaded, port: 9341, deps }), /8 MiB|8388608/);
  assert.equal(FakeSession.expressions.length, 0);
});

test("apply target allowlist evaluates only selected exact main renderers", async () => {
  const { loaded, deps } = await fixture();
  const evaluated = [];
  deps.waitForRendererTargets = async () => [
    { id: "healthy", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/healthy" },
    { id: "drifted", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9341/devtools/page/drifted" },
  ];
  deps.Session = class RecordingSession {
    static currentGeneration = null;
    constructor(url) { this.id = url.split("/").at(-1); }
    generation = null;
    async open() { return this; }
    async evaluate(expression) {
      evaluated.push(this.id);
      if (expression.includes("const data =")) {
        this.generation = /"generation":"([a-f0-9]{32})"/.exec(expression)?.[1];
        RecordingSession.currentGeneration = this.generation;
        return { installVersion: 1, generation: this.generation };
      }
      return { installed: true, menu: true, generation: RecordingSession.currentGeneration,
        runtimeGeneration: RecordingSession.currentGeneration, styleGeneration: RecordingSession.currentGeneration,
        menuGeneration: RecordingSession.currentGeneration, themeId: "demo",
        renderVersion: 1, rendered: true, renderError: null };
    }
    close() {}
  };
  const result = await applySkin({
    loadedTheme: loaded,
    port: 9341,
    targetIds: ["drifted"],
    deps,
  });
  assert.deepEqual(evaluated, ["drifted", "drifted"]);
  assert.deepEqual(result.targets, ["drifted"]);
  assert.deepEqual(result.results.skipped.map(({ id }) => id), ["healthy"]);
});

test("apply target allowlist fails closed when no selected main exists", async () => {
  const { loaded, deps } = await fixture();
  let sessions = 0;
  deps.Session = class NeverSession { constructor() { sessions += 1; } };
  await assert.rejects(
    applySkin({ loadedTheme: loaded, port: 9341, targetIds: ["missing"], deps }),
    (error) => error.code === "NO_SELECTED_MAIN_RENDERER",
  );
  assert.equal(sessions, 0);
});

test("apply target allowlist rejects malformed and duplicate IDs before resource or CDP work", async () => {
  const { loaded, deps } = await fixture();
  let waits = 0;
  deps.waitForRendererTargets = async () => { waits += 1; return []; };
  for (const targetIds of ["one", [""], ["one", "one"], [1]]) {
    await assert.rejects(
      applySkin({ loadedTheme: loaded, port: 9341, targetIds, deps }),
      /targetIds|renderer ID/,
    );
  }
  assert.equal(waits, 0);
});
