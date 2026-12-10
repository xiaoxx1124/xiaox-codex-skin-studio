import assert from "node:assert/strict";
import test from "node:test";
import { runControllerProcess, waitForAppliedSkin } from "../src/cli.mjs";

const hidden = { action: "error", mode: "error", persistenceEnabled: true, revision: 7,
  failureCode: "ALL_MAIN_TARGETS_FAILED", renderError: "host-surface-hidden", retryable: true };
const active = { action: "inject", mode: "active", persistenceEnabled: true, revision: 7 };
const status = (renderError = null) => ({ statuses: [{ installed: true, mode: "active", themeId: "fixture",
  renderVersion: 1, rendered: renderError === null, renderError }], failed: [],
  results: { succeeded: [{ id: "main" }], failed: [] } });

test("cold ephemeral startup retries hidden layout then hands off only after verified injection", async () => {
  const events = [];
  let attempts = 0;
  const result = await runControllerProcess({
    start: async () => { events.push("start"); return hidden; },
    tick: async () => { events.push("tick"); return ++attempts < 2 ? hidden : active; },
    setPersistence: async () => { events.push("handoff"); return active; },
    stop: async () => { events.push("stop"); },
  }, { ephemeralRuntime: true, wait: async () => { events.push("wait"); } });
  assert.equal(result.action, "handoff");
  assert.deepEqual(events, ["start", "wait", "tick", "wait", "tick", "handoff", "stop"]);
});

test("one-shot WorkBuddy startup also survives a transient invisible host", async () => {
  const events = [];
  const result = await runControllerProcess({
    start: async () => hidden,
    tick: async () => { events.push("tick"); return { ...active, persistenceEnabled: false }; },
    stop: async () => { events.push("stop"); },
  }, { once: true, ephemeralRuntime: true, wait: async () => {} });
  assert.equal(result.action, "inject");
  assert.deepEqual(events, ["tick", "stop"]);
});

test("startup wait is bounded and never converts a hidden window to success", async () => {
  let clock = 0, ticks = 0, stops = 0;
  const result = await runControllerProcess({
    start: async () => hidden,
    tick: async () => { ticks++; return hidden; },
    stop: async () => { stops++; },
  }, { ephemeralRuntime: true, startupRetryTimeoutMs: 2500, now: () => clock,
    wait: async (ms) => { clock += ms; } });
  assert.equal(result.action, "error");
  assert.equal(clock, 2500);
  assert.equal(ticks, 2);
  assert.equal(stops, 1);
});

test("nonretryable startup failure stops without another injection or handoff", async () => {
  for (const renderError of ["guard-disabled", "background-image-decode-failed", null]) {
    let stopped = false;
    const result = await runControllerProcess({
      start: async () => ({ ...hidden, renderError, retryable: false }),
      tick: async () => { assert.fail("fatal failure must not retry"); },
      setPersistence: async () => { assert.fail("unverified rendering must not hand off"); },
      stop: async () => { stopped = true; },
    }, { ephemeralRuntime: true, wait: async () => { assert.fail("fatal failure must not wait"); } });
    assert.equal(result.action, "error");
    assert.equal(stopped, true);
  }
});

test("background startup publishes no ready handshake until the cold host is verified", async () => {
  const events = [];
  const request = { revision: 7, transitionNonce: "startup-7", platform: "win32", backgroundIdentity: "fixture" };
  await runControllerProcess({
    start: async () => hidden,
    tick: async () => { events.push("verified"); return active; },
    stop: async () => { events.push("stop"); },
  }, { once: true, startupHandshake: request, paths: { stateRoot: "C:\\fixture" },
    readCurrentIdentity: async () => ({ pid: process.pid, startedAt: "fixture-start" }),
    publishHandshake: async (value) => { assert.equal(value.outcome, "ready"); events.push("publish"); },
    wait: async () => {} });
  assert.deepEqual(events, ["verified", "publish", "stop"]);
});

test("confirmation detects a dead controller promptly and keeps the specific render cause", async () => {
  let reads = 0;
  await assert.rejects(waitForAppliedSkin({ deps: { skinStatus: async () => { reads++; return status("host-surface-hidden"); } },
    port: 9341, themeId: "fixture", isControllerAlive: () => false,
    wait: async () => { assert.fail("must not wait 160 attempts for a dead process"); }, progress: () => {} }),
  (error) => error.code === "SKIN_RENDER_NOT_READY" && /主题连接已建立/.test(error.message));
  assert.equal(reads, 1);
});

test("confirmation accepts an active matching session even if ephemeral already handed off and exited", async () => {
  const processIdentity = { pid: 1, executablePath: "fixture", startedAt: "start" };
  assert.equal(await waitForAppliedSkin({ deps: { skinStatus: async () => status(),
    readAppliedSession: async () => ({ mode: "active", activeThemeId: "fixture", process: processIdentity }) },
    port: 9341, themeId: "fixture", processIdentity, isControllerAlive: () => false, progress: () => {} }), true);
});

test("confirmation retains decoder failure and reports missing durable commit separately", async () => {
  await assert.rejects(waitForAppliedSkin({ deps: { skinStatus: async () => status("background-image-decode-failed") },
    port: 9341, themeId: "fixture", isControllerAlive: () => false, progress: () => {} }),
  (error) => error.code === "SKIN_RENDER_FAILED" && /无法解码/.test(error.message));
  await assert.rejects(waitForAppliedSkin({ deps: { skinStatus: async () => status(), readAppliedSession: async () => null },
    port: 9341, themeId: "fixture", processIdentity: { pid: 1, executablePath: "fixture", startedAt: "start" },
    isControllerAlive: () => false, progress: () => {} }), /会话状态尚未提交/);
});

test("slow renderer polling has a wall-clock deadline instead of multiplying 160 expensive reads", async () => {
  let clock = 0, reads = 0;
  await assert.rejects(waitForAppliedSkin({ deps: { skinStatus: async () => {
    reads++; clock += 1500; return status("host-surface-hidden");
  } }, port: 9341, themeId: "fixture", timeoutMs: 3000, now: () => clock,
  wait: async (ms) => { clock += ms; }, progress: () => {} }),
  (error) => error.code === "SKIN_RENDER_NOT_READY");
  assert.equal(reads, 2);
});

test("confirmation gives each status read only its remaining outer budget", async () => {
  let clock = 0;
  const budgets = [];
  await assert.rejects(waitForAppliedSkin({
    deps: {
      skinStatus: async ({ timeoutMs }) => {
        budgets.push(timeoutMs);
        clock += 40_000;
        return status("host-surface-hidden");
      },
    },
    port: 9341,
    themeId: "fixture",
    now: () => clock,
    wait: async (ms) => { clock += ms; },
    progress: () => {},
  }), (error) => error.code === "SKIN_RENDER_NOT_READY");
  assert.deepEqual(budgets, [120_000, 79_750, 39_500]);
});

test("default confirmation attempts can cover the full two-minute cold-start budget", async () => {
  let clock = 0;
  let reads = 0;
  await assert.rejects(waitForAppliedSkin({
    deps: { skinStatus: async () => { reads++; return status("host-surface-hidden"); } },
    port: 9341,
    themeId: "fixture",
    now: () => clock,
    wait: async (ms) => { clock += ms; },
    progress: () => {},
  }), (error) => error.code === "SKIN_RENDER_NOT_READY");
  assert.equal(reads, 480);
  assert.equal(clock, 119_750);
});
