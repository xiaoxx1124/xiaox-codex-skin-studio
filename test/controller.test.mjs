import assert from "node:assert/strict";
import test from "node:test";

import {
  CODEX_RENDERER_ORIGIN,
  DEFAULT_THEME_ID,
  NATIVE_THEME_ID,
} from "../src/constants.mjs";
import { createSkinController } from "../src/controller.mjs";

const CONTROL_TOKEN = Buffer.alloc(32, 6).toString("base64url");
const CURRENT_PROCESS = Object.freeze({
  pid: 4242,
  executablePath: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT",
  startedAt: "Fri Jul 17 08:00:00 2026",
});
const REPLACEMENT_PROCESS = Object.freeze({
  ...CURRENT_PROCESS,
  pid: 5252,
  startedAt: "Fri Jul 17 09:00:00 2026",
});

function clone(value) {
  return value === null || value === undefined ? value : structuredClone(value);
}

function studioState(overrides = {}) {
  return {
    schemaVersion: 2,
    persistenceEnabled: true,
    selectedThemeId: DEFAULT_THEME_ID,
    lastNonNativeThemeId: DEFAULT_THEME_ID,
    controlToken: CONTROL_TOKEN,
    lastTransitionNonce: null,
    revision: 1,
    ...overrides,
  };
}

function activeSession(overrides = {}) {
  return {
    schemaVersion: 1,
    mode: "active",
    process: clone(CURRENT_PROCESS),
    activeThemeId: DEFAULT_THEME_ID,
    keepUntilProcessExit: false,
    ...overrides,
  };
}

function nativeSession(overrides = {}) {
  return {
    schemaVersion: 1,
    mode: "native",
    process: null,
    activeThemeId: null,
    keepUntilProcessExit: false,
    ...overrides,
  };
}

function stateConflict(state) {
  const error = new Error("revision conflict");
  error.code = "REVISION_CONFLICT";
  error.persistenceEnabled = state.persistenceEnabled;
  error.revision = state.revision;
  return error;
}

function transitionSession(state, journal, currentProcess) {
  const matches = currentProcess !== null &&
    currentProcess.pid === journal.process.pid &&
    currentProcess.executablePath === journal.process.executablePath &&
    currentProcess.startedAt === journal.process.startedAt;
  if (!matches) return nativeSession();
  return activeSession({
    process: clone(journal.process),
    activeThemeId: state.selectedThemeId,
    keepUntilProcessExit: !journal.desiredPersistenceEnabled,
  });
}

function fixture(overrides = {}) {
  let state = studioState(overrides.state);
  let session = activeSession(overrides.session);
  let transition = clone(overrides.transition ?? null);
  let processIdentity = Object.hasOwn(overrides, "process")
    ? clone(overrides.process)
    : clone(CURRENT_PROCESS);
  let nativeProcessIdentity = Object.hasOwn(overrides, "nativeProcess")
    ? clone(overrides.nativeProcess)
    : null;
  let serverClosed = false;
  let backgroundRegistered = overrides.backgroundRegistered ?? state.persistenceEnabled;
  let backgroundIdentityVerified = false;
  const backgroundProcessIdentity = overrides.backgroundProcessIdentity ?? {
    pid: 8101,
    startedAt: "Fri Jul 17 16:00:00 2026",
  };
  let health = overrides.health ?? { healthy: true };
  const calls = {
    lease: [],
    leaseContext: [],
    probe: [],
    validatePort: [],
    server: [],
    close: 0,
    launch: [],
    inject: [],
    remove: [],
    inspect: [],
    register: [],
    unregister: [],
    inspectBackground: [],
    wake: [],
    handshake: [],
    preflight: [],
    prepareHandshake: [],
    cancelHandshake: [],
    logs: [],
    backgroundSequence: [],
    probeNative: [],
    restart: [],
    updateCheck: [],
    updateDelivery: [],
    themeDelivery: [],
  };
  let nonceIndex = 0;
  let journalWriteCount = 0;

  const deps = {
    backgroundProcess: overrides.backgroundProcess === true,
    allowInternalPersistenceEnable: overrides.allowInternalPersistenceEnable ?? true,
    withLease: async (operation, action, context) => {
      calls.lease.push(operation);
      calls.leaseContext.push(clone(context));
      if (overrides.lockFailure) throw new Error("LOCK_NOT_OWNED");
      const value = await action(Object.freeze({ operation }));
      if (overrides.releaseFailureAfterEnable && operation === "controller:set-persistence") {
        throw new Error("LOCK_RELEASE_FAILED");
      }
      if (overrides.releaseFailureAfterFinalize && operation === "controller:finalize-enable") {
        throw new Error("LOCK_RELEASE_FAILED_AFTER_FINALIZE");
      }
      return value;
    },
    readState: async () => {
      if (overrides.stateFailure) throw new Error("state corrupted");
      return clone(state);
    },
    readSession: async () => clone(session),
    readTransition: async () => clone(transition),
    writeJournal: async (value) => {
      journalWriteCount += 1;
      transition = clone(value);
      if (overrides.journalWriteFailureAfterCommit && journalWriteCount === 1) {
        throw new Error("journal sync result was indeterminate");
      }
    },
    compareAndUpdate: async ({ expectedRevision, mutate }) => {
      if (state.revision !== expectedRevision) throw stateConflict(state);
      state = {
        ...clone(mutate(clone(state))),
        revision: state.revision + 1,
      };
      return clone(state);
    },
    writeSession: async (value) => {
      session = clone(value);
    },
    clearJournal: async (nonce) => {
      assert.equal(transition?.nonce, nonce);
      assert.equal(transition?.stage, "session-committed");
      transition = null;
      return true;
    },
    recoverTransition: async ({ currentProcess }) => {
      if (transition === null) {
        return { state: clone(state), session: clone(session), recovered: false };
      }
      const committed = state.revision === transition.expectedRevision + 1 &&
        state.persistenceEnabled === transition.desiredPersistenceEnabled &&
        state.lastTransitionNonce === transition.nonce;
      if (transition.stage === "prepared" && state.revision === transition.expectedRevision) {
        state = {
          ...state,
          persistenceEnabled: transition.desiredPersistenceEnabled,
          lastTransitionNonce: transition.nonce,
          revision: state.revision + 1,
        };
      } else if (transition.stage === "prepared" && !committed) {
        throw new Error("TRANSITION_CONFLICT");
      } else if (!committed) {
        throw new Error("TRANSITION_CONFLICT");
      }
      transition = { ...transition, stage: "state-committed" };
      session = transitionSession(state, transition, currentProcess);
      transition = { ...transition, stage: "session-committed" };
      transition = null;
      return { state: clone(state), session: clone(session), recovered: true };
    },
    probeCurrentProcess: async () => {
      calls.probe.push(true);
      return clone(processIdentity);
    },
    ...(Object.hasOwn(overrides, "nativeProcess")
      ? {
        probeNativeProcess: async () => {
          calls.probeNative.push(true);
          if (overrides.probeNativeFailure) throw new Error("native probe failed");
          return clone(nativeProcessIdentity);
        },
      }
      : {}),
    ...(overrides.omitRestartIntoCdp === true
      ? {}
      : {
        restartIntoCdp: async (input) => {
          calls.restart.push(clone(input));
          if (overrides.restartFailure) throw new Error("relaunch failed");
          return { queued: true };
        },
      }),
    validatePortOwner: async (candidate, options) => {
      calls.validatePort.push({
        candidate: clone(candidate),
        options: clone(options),
      });
      if (overrides.wrongPortOwner) return false;
      return candidate !== null;
    },
    inspectSkin: async (input) => {
      calls.inspect.push(clone(input));
      if (health instanceof Error) throw health;
      return clone(health);
    },
    validateThemeSelection: overrides.validateThemeSelection ?? (async () => false),
    injectSkin: async (input) => {
      calls.inject.push(clone(input));
      if (overrides.injectFailure) throw new Error("inject failed");
      return clone(overrides.injectResult ?? {
        applied: 1,
        targets: input.targetIds ?? ["main"],
        failed: [],
      });
    },
    removeSkin: async (input) => {
      calls.remove.push(clone(input));
      if (overrides.removeFailure) throw new Error("remove failed");
      return { removed: 1 };
    },
    startControlServer: async (input) => {
      calls.server.push(input);
      if (overrides.serverFailure) throw new Error("server failed");
      return {
        host: "127.0.0.1",
        port: 43123,
        close: async () => {
          if (!serverClosed) {
            serverClosed = true;
            calls.close += 1;
          }
        },
      };
    },
    preflightEnable: async () => {
      calls.preflight.push(true);
      if (overrides.preflightFailure) throw new Error("preflight failed");
      return true;
    },
    prepareBackgroundHandshake: async (input) => {
      calls.backgroundSequence.push("prepare");
      calls.prepareHandshake.push(clone(input));
      return { notBefore: 12345 };
    },
    cancelBackgroundHandshake: async (input) => {
      calls.cancelHandshake.push(clone(input));
      if (overrides.cancelHandshakeFailure) throw new Error("request cancellation failed");
      return true;
    },
    registerBackground: async () => {
      calls.backgroundSequence.push("register");
      calls.register.push(true);
      if (overrides.registerFailure) throw new Error("后台控制器启动失败");
      backgroundRegistered = true;
      return {
        registered: true,
        started: overrides.registrationStarted === true,
      };
    },
    unregisterBackground: async () => {
      calls.unregister.push(true);
      backgroundRegistered = false;
      return { registered: false, loaded: false };
    },
    inspectBackground: async (expected) => {
      calls.inspectBackground.push(clone(expected));
      const ready = backgroundRegistered &&
        (backgroundIdentityVerified || overrides.backgroundReady !== false);
      return {
        registered: backgroundRegistered,
        running: backgroundRegistered,
        loaded: ready,
        processIdentity: ready
          ? clone(backgroundProcessIdentity)
          : null,
      };
    },
    wakeBackground: async () => {
      calls.backgroundSequence.push("wake");
      calls.wake.push(true);
      if (overrides.wakeFailure) throw new Error("后台控制器启动失败");
    },
    verifyBackgroundHandshake: async (input) => {
      calls.backgroundSequence.push("verify");
      calls.handshake.push(clone(input));
      if (overrides.handshakeFailure) throw new Error("后台控制器启动失败");
      backgroundIdentityVerified = true;
      return clone(backgroundProcessIdentity);
    },
    newTransitionNonce: () => `controller-transition-${++nonceIndex}`,
    fault: async (point) => {
      if (overrides.faultAt === point) throw new Error("SIMULATED_CRASH");
    },
    logger: {
      error: async (event, error) => {
        calls.logs.push({ event, message: error?.message });
        return overrides.logFailure ? false : true;
      },
      info: async () => true,
      warn: async (event, error) => {
        calls.logs.push({ event, message: error?.message });
        return true;
      },
    },
    launcherName: "HeiGe 皮肤启动器",
    currentVersion: "5.2.2",
    checkForUpdate: async () => {
      calls.updateCheck.push(true);
      if (overrides.updateCheckFailure) throw new Error("github unavailable");
      return clone(overrides.updateResult ?? {
        status: "latest",
        currentVersion: "5.2.2",
        latestVersion: "5.2.2",
        releaseUrl:
          "https://github.com/HeiGeAi/heige-codex-skin-studio/releases/tag/v5.2.2",
      });
    },
    deliverUpdateCheckResult: async (input) => {
      calls.updateDelivery.push(clone(input));
      if (overrides.updateDeliveryFailure) throw new Error("renderer disappeared");
      return { delivered: 1 };
    },
    deliverThemeSelectionResult: async (input) => {
      calls.themeDelivery.push(clone(input));
      if (overrides.themeDeliveryFailure) throw new Error("renderer disappeared");
      return { delivered: 1 };
    },
  };

  return {
    deps,
    calls,
    get state() { return clone(state); },
    get session() { return clone(session); },
    get transition() { return clone(transition); },
    get backgroundRegistered() { return backgroundRegistered; },
    setState(value) { state = { ...state, ...clone(value) }; },
    setProcess(value) { processIdentity = clone(value); },
    setNativeProcess(value) { nativeProcessIdentity = clone(value); },
    setHealth(value) { health = value; },
  };
}

test("new default-off boot unregisters without launching injecting or opening a server", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false, revision: 0 },
    session: nativeSession(),
    process: null,
    backgroundRegistered: true,
  });
  const result = await createSkinController(fx.deps).start();

  assert.deepEqual(result, {
    action: "unregister",
    mode: "native",
    persistenceEnabled: false,
    revision: 0,
  });
  assert.equal(fx.calls.server.length, 0);
  assert.equal(fx.calls.inject.length, 0);
  assert.equal(fx.calls.launch.length, 0);
  assert.equal(fx.calls.unregister.length, 1);
});

test("one-shot apply injects from a neutral retained native session", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: nativeSession({
      process: clone(CURRENT_PROCESS),
      keepUntilProcessExit: true,
    }),
    backgroundRegistered: false,
  });

  const result = await createSkinController(fx.deps).start();

  assert.equal(result.action, "inject");
  assert.equal(result.mode, "active");
  assert.equal(fx.calls.inject.length, 1);
  assert.equal(fx.session.mode, "active");
  assert.equal(fx.session.activeThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.session.keepUntilProcessExit, true);
  assert.equal(fx.calls.unregister.length, 0);
});

test("controller start forwards the claimed one-shot request to the operation-lease gate", async () => {
  const fx = fixture({ session: nativeSession() });
  const startupHandshake = {
    schemaVersion: 1,
    revision: 1,
    transitionNonce: "migration-ready",
    platform: "darwin",
    backgroundIdentity: "com.heige.codex-skin-controller",
    createdAt: "2026-07-17T08:00:01.000Z",
  };
  await createSkinController(fx.deps).start({ startupHandshake });
  assert.deepEqual(fx.calls.leaseContext[0], { startupHandshake });
});

test("legacy-on state starts one exact-origin endpoint and injects with a narrow descriptor", async () => {
  const fx = fixture({ session: nativeSession() });
  const result = await createSkinController(fx.deps).start();

  assert.equal(result.action, "inject");
  assert.equal(result.mode, "active");
  assert.equal(fx.calls.server.length, 1);
  assert.deepEqual(fx.calls.server[0].allowedOrigins, new Set([CODEX_RENDERER_ORIGIN]));
  assert.equal(fx.calls.server[0].token, CONTROL_TOKEN);
  assert.equal(fx.calls.inject.length, 1);
  assert.deepEqual(Object.keys(fx.calls.inject[0]).sort(), ["control", "process", "themeId"]);
  assert.deepEqual(fx.calls.inject[0].control, {
    available: true,
    persistenceEnabled: true,
    revision: 1,
    endpoint: "http://127.0.0.1:43123/v1/persistence",
    token: CONTROL_TOKEN,
    launcherName: "HeiGe 皮肤启动器",
  });
});

test("a fresh controller endpoint repairs an already active menu with the new descriptor", async () => {
  const fx = fixture();
  const result = await createSkinController(fx.deps).start();
  assert.equal(result.action, "repair");
  assert.equal(fx.calls.inspect.length, 0);
  assert.equal(fx.calls.inject.length, 1);
  assert.equal(
    fx.calls.inject[0].control.endpoint,
    "http://127.0.0.1:43123/v1/persistence",
  );
});

test("native appearance still repairs the menu when the controller endpoint changes", async () => {
  const fx = fixture({
    state: { selectedThemeId: NATIVE_THEME_ID },
    session: nativeSession({ process: clone(CURRENT_PROCESS) }),
  });
  const result = await createSkinController(fx.deps).start();
  assert.equal(result.action, "repair");
  assert.equal(result.mode, "native");
  assert.equal(fx.calls.inject.length, 1);
  assert.equal(fx.calls.inject[0].themeId, NATIVE_THEME_ID);
});

test("a healthy native renderer is not repeatedly repaired", async () => {
  const fx = fixture({
    state: { selectedThemeId: NATIVE_THEME_ID },
    session: nativeSession({ process: clone(CURRENT_PROCESS) }),
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth({
    statuses: [rendererStatus({ themeId: null, mode: "native" })],
  });
  const result = await controller.tick();
  assert.equal(result.action, "idle");
  assert.equal(result.mode, "native");
  assert.equal(fx.calls.inject.length, 1);
});

test("a stable healthy tick never acquires the durable operation lease", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.calls.lease.length = 0;
  fx.calls.leaseContext.length = 0;
  fx.calls.probe.length = 0;
  fx.calls.validatePort.length = 0;
  fx.calls.inspect.length = 0;

  const current = await controller.tick();

  assert.equal(current.action, "idle");
  assert.deepEqual(fx.calls.lease, []);
  assert.deepEqual(fx.calls.leaseContext, []);
  assert.equal(fx.calls.probe.length, 2, "the stable snapshot must retain its before/after race check");
  assert.deepEqual(fx.calls.validatePort, [{
    candidate: CURRENT_PROCESS,
    options: { reuseCurrentProcessSnapshot: true },
  }]);
  assert.equal(fx.calls.inspect.length, 1, "one healthy tick must scan the renderer only once");
  assert.equal(
    fx.calls.inspect[0].purpose,
    "renderer-control-request",
    "the combined health scan must still expose queued renderer requests",
  );
});

test("a retained session also stays on the one-scan lease-free healthy path", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    backgroundRegistered: false,
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.calls.lease.length = 0;
  fx.calls.inspect.length = 0;

  const current = await controller.tick();

  assert.equal(current.action, "idle");
  assert.equal(current.persistenceEnabled, false);
  assert.deepEqual(fx.calls.lease, []);
  assert.equal(fx.calls.inspect.length, 1);
});

test("a healthy tick discards unused trailing port proof", async () => {
  let discarded = 0;
  const fx = fixture();
  fx.deps.discardPortProof = () => {
    discarded += 1;
  };
  const controller = createSkinController(fx.deps);
  await controller.start();
  discarded = 0;

  const current = await controller.tick();

  assert.equal(current.action, "idle");
  assert.equal(discarded, 1);
});

test("an unhealthy fast snapshot falls back to the leased repair path", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.calls.lease.length = 0;
  fx.setHealth({ healthy: false });

  const current = await controller.tick();

  assert.equal(current.action, "repair");
  assert.deepEqual(fx.calls.lease, ["controller:tick"]);
});

test("turning persistence off keeps only the verified current process", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  const changed = await controller.setPersistence({ expectedRevision: 1, enabled: false });

  assert.equal(changed.persistenceEnabled, false);
  assert.equal(changed.revision, 2);
  assert.equal(fx.session.keepUntilProcessExit, true);
  assert.deepEqual(fx.session.process, CURRENT_PROCESS);

  fx.setProcess(REPLACEMENT_PROCESS);
  const result = await controller.tick();
  assert.equal(result.action, "unregister");
  assert.equal(fx.calls.inject.length, 0);
  assert.deepEqual(fx.session, nativeSession());
});

test("an unauthorised direct controller call cannot enable persistence", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    backgroundRegistered: false,
    allowInternalPersistenceEnable: false,
  });

  await assert.rejects(
    createSkinController(fx.deps).setPersistence({ expectedRevision: 1, enabled: true }),
    /顶部菜单.*皮肤常驻.*开关/,
  );

  assert.equal(fx.state.persistenceEnabled, false);
  assert.equal(fx.state.revision, 1);
  assert.equal(fx.transition, null);
  assert.equal(fx.calls.register.length, 0);
  assert.equal(fx.calls.prepareHandshake.length, 0);
});

test("the private control-server closure is the only ordinary false-to-true capability", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    backgroundRegistered: false,
    allowInternalPersistenceEnable: false,
  });
  const controller = createSkinController(fx.deps);
  await controller.start();

  const changed = await fx.calls.server[0].setPersistence({
    expectedRevision: 1,
    enabled: true,
  });

  assert.deepEqual(changed, { persistenceEnabled: true, revision: 2 });
  assert.equal(fx.state.persistenceEnabled, true);
});

test("foreground controller hands off only on the tick after the successful HTTP response finishes", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false, revision: 1 },
    session: activeSession({ keepUntilProcessExit: true }),
    backgroundRegistered: false,
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  const changed = await controller.setPersistence({ expectedRevision: 1, enabled: true });
  assert.deepEqual(changed, { persistenceEnabled: true, revision: 2 });
  assert.notEqual((await controller.tick()).action, "handoff");

  await fx.calls.server[0].onPersistenceResponseFinished(changed);
  const handedOff = await controller.tick();
  assert.equal(handedOff.action, "handoff");
  assert.equal(handedOff.persistenceEnabled, true);
  assert.deepEqual(
    fx.calls.leaseContext.find((_entry, index) =>
      fx.calls.lease[index] === "controller:set-persistence"),
    { desiredPersistenceEnabled: true, expectedRevision: 1 },
  );
});

test("same-value persistence request is idempotent even when its request revision is old", async () => {
  const fx = fixture();
  const result = await createSkinController(fx.deps).setPersistence({
    expectedRevision: 0,
    enabled: true,
  });
  assert.deepEqual(result, { persistenceEnabled: true, revision: 1 });
  assert.equal(fx.transition, null);
});

test("same-value enabled state repairs a missing background job without changing revision", async () => {
  const fx = fixture({ backgroundRegistered: false });
  const result = await createSkinController(fx.deps).setPersistence({
    expectedRevision: 0,
    enabled: true,
  });
  assert.deepEqual(result, { persistenceEnabled: true, revision: 1 });
  assert.equal(fx.calls.register.length, 1);
  assert.equal(fx.calls.wake.length, 1);
  assert.deepEqual(fx.calls.backgroundSequence.slice(0, 4), [
    "prepare",
    "register",
    "wake",
    "verify",
  ]);
  assert.equal(fx.calls.handshake[0].revision, 1);
  assert.deepEqual(fx.calls.cancelHandshake, []);
  assert.equal(fx.state.revision, 1);
});

test("a merely registered background job is not treated as an exact readiness ACK", async () => {
  const fx = fixture({ backgroundRegistered: true, backgroundReady: false });
  const result = await createSkinController(fx.deps).setPersistence({
    expectedRevision: 0,
    enabled: true,
  });
  assert.deepEqual(result, { persistenceEnabled: true, revision: 1 });
  assert.equal(fx.calls.register.length, 1);
  assert.equal(fx.calls.wake.length, 1);
  assert.equal(fx.calls.handshake.length, 1);
  assert.deepEqual(fx.calls.inspectBackground[0], {
    revision: 1,
    transitionNonce: fx.state.lastTransitionNonce,
  });
});

test("the already-running background controller does not restart itself for an idempotent enable", async () => {
  const fx = fixture({
    backgroundProcess: true,
    backgroundRegistered: true,
    backgroundReady: false,
  });
  assert.deepEqual(await createSkinController(fx.deps).setPersistence({
    expectedRevision: 0,
    enabled: true,
  }), { persistenceEnabled: true, revision: 1 });
  assert.equal(fx.calls.inspectBackground.length, 0);
  assert.equal(fx.calls.register.length, 0);
  assert.equal(fx.calls.wake.length, 0);
});

test("failed same-value repair preserves the user's enabled preference and revision", async () => {
  const fx = fixture({ backgroundRegistered: false, handshakeFailure: true });
  const originalState = fx.state;
  const originalSession = fx.session;
  await assert.rejects(createSkinController(fx.deps).setPersistence({
    expectedRevision: 0,
    enabled: true,
  }), (error) => {
    assert.equal(error.code, "BACKGROUND_START_FAILED");
    assert.deepEqual(error.state, { persistenceEnabled: true, revision: 1 });
    assert.match(error.cause.message, /后台控制器启动失败/);
    return true;
  });
  assert.deepEqual(fx.state, originalState);
  assert.deepEqual(fx.session, originalSession);
  assert.equal(fx.transition, null);
  assert.equal(fx.calls.unregister.length, 0);
  assert.equal(fx.calls.lease.includes("controller:compensate-unacked-enable"), false);
  assert.deepEqual(fx.calls.cancelHandshake, [{ notBefore: 12345 }]);
});

test("a failed background start cancels the exact preparation result owned by that call", async () => {
  const fx = fixture({ backgroundRegistered: false, registerFailure: true });
  const ownedRequest = Object.freeze({
    notBefore: 12345,
    request: Object.freeze({ revision: 1, transitionNonce: "owned-start-request" }),
  });
  fx.deps.prepareBackgroundHandshake = async () => ownedRequest;
  let cancelled;
  fx.deps.cancelBackgroundHandshake = async (value) => { cancelled = value; };
  await assert.rejects(createSkinController(fx.deps).setPersistence({
    expectedRevision: 0,
    enabled: true,
  }), (error) => error.code === "BACKGROUND_START_FAILED");
  assert.equal(cancelled, ownedRequest);
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.state.revision, 1);
  assert.equal(fx.calls.unregister.length, 0);
});

test("a failed preparation has no authority to cancel another pending request", async () => {
  const fx = fixture({ backgroundRegistered: false });
  fx.deps.prepareBackgroundHandshake = async () => {
    const error = new Error("a background start request is already pending");
    error.code = "BACKGROUND_START_REQUEST_PENDING";
    throw error;
  };
  await assert.rejects(createSkinController(fx.deps).setPersistence({
    expectedRevision: 0,
    enabled: true,
  }), (error) => error.code === "BACKGROUND_START_FAILED");
  assert.deepEqual(fx.calls.cancelHandshake, []);
  assert.equal(fx.calls.register.length, 0);
  assert.equal(fx.state.persistenceEnabled, true);
});

test("request cancellation failure retains both causes without revoking an enabled state", async () => {
  const fx = fixture({
    backgroundRegistered: false,
    registerFailure: true,
    cancelHandshakeFailure: true,
  });
  const originalState = fx.state;
  const originalSession = fx.session;
  await assert.rejects(createSkinController(fx.deps).setPersistence({
    expectedRevision: 0,
    enabled: true,
  }), (error) => {
    assert.equal(error.code, "BACKGROUND_START_FAILED");
    assert.ok(error.cause instanceof AggregateError);
    assert.equal(error.cause.errors.length, 2);
    assert.match(error.cause.errors[0].message, /后台控制器启动失败/);
    assert.match(error.cause.errors[1].message, /request cancellation failed/);
    return true;
  });
  assert.deepEqual(fx.state, originalState);
  assert.deepEqual(fx.session, originalSession);
  assert.equal(fx.calls.unregister.length, 0);
});

test("same-value repair failure never enters an outer install's compensation authority", async () => {
  const fx = fixture({ backgroundRegistered: false, handshakeFailure: true });
  const withLease = fx.deps.withLease;
  let compensationAttempts = 0;
  fx.deps.withLease = (operation, action, context) => {
    if (operation === "controller:compensate-unacked-enable") {
      compensationAttempts += 1;
      const error = new Error("outer install owns rollback");
      error.code = "MACOS_INSTALL_IN_PROGRESS";
      throw error;
    }
    return withLease(operation, action, context);
  };
  await assert.rejects(createSkinController(fx.deps).setPersistence({
    expectedRevision: 1,
    enabled: true,
  }), (error) => {
    assert.equal(error.code, "BACKGROUND_START_FAILED");
    assert.deepEqual(error.state, { persistenceEnabled: true, revision: 1 });
    assert.equal(error.cause instanceof AggregateError, false);
    return true;
  });
  assert.equal(compensationAttempts, 0);
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.state.revision, 1);
  assert.equal(fx.transition, null);
});

for (const [scenario, options, configure] of [
  ["lease release before registration", { releaseFailureAfterEnable: true }],
  ["handshake preparation", {}, (fx) => {
    fx.deps.prepareBackgroundHandshake = async () => { throw new Error("prepare failed"); };
  }],
  ["registration", { registerFailure: true }],
  ["wake", { wakeFailure: true }],
  ["post-handshake inspection", {}, (fx) => {
    fx.deps.inspectBackground = async () => ({ registered: true, loaded: false });
  }],
  ["finalize lease release", { releaseFailureAfterFinalize: true }],
]) {
  test(`same-value repair preserves state and session after failed ${scenario}`, async () => {
    const fx = fixture({ backgroundRegistered: false, ...options });
    configure?.(fx);
    const originalState = fx.state;
    const originalSession = fx.session;
    await assert.rejects(createSkinController(fx.deps).setPersistence({
      expectedRevision: 0,
      enabled: true,
    }), (error) => {
      assert.equal(error.code, "BACKGROUND_START_FAILED");
      assert.deepEqual(error.state, { persistenceEnabled: true, revision: 1 });
      assert.ok(error.cause instanceof Error);
      return true;
    });
    assert.deepEqual(fx.state, originalState);
    assert.deepEqual(fx.session, originalSession);
    assert.equal(fx.transition, null);
    assert.equal(fx.calls.unregister.length, 0);
    assert.equal(fx.calls.lease.includes("controller:compensate-unacked-enable"), false);
    assert.equal(fx.calls.cancelHandshake.length,
      ["lease release before registration", "handshake preparation"].includes(scenario) ? 0 : 1);
  });
}

test("same-value background migration can retry after a failed handshake without toggling persistence", async () => {
  const fx = fixture({ backgroundRegistered: false, backgroundReady: false });
  const verify = fx.deps.verifyBackgroundHandshake;
  let attempts = 0;
  fx.deps.verifyBackgroundHandshake = async (input) => {
    if (++attempts === 1) throw new Error("first background start failed");
    return verify(input);
  };
  const controller = createSkinController(fx.deps);
  const originalState = fx.state;
  const originalSession = fx.session;
  await assert.rejects(controller.setPersistence({ expectedRevision: 0, enabled: true }),
    (error) => error.code === "BACKGROUND_START_FAILED");
  assert.deepEqual(await controller.setPersistence({ expectedRevision: 0, enabled: true }),
    { persistenceEnabled: true, revision: 1 });
  assert.deepEqual(fx.state, originalState);
  assert.deepEqual(fx.session, originalSession);
  assert.equal(fx.transition, null);
  assert.equal(fx.calls.unregister.length, 0);
  assert.equal(fx.calls.register.length, 2);
});

test("a different-value stale revision fails before writing a transition", async () => {
  const fx = fixture();
  await assert.rejects(
    createSkinController(fx.deps).setPersistence({ expectedRevision: 0, enabled: false }),
    (error) => error.code === "REVISION_CONFLICT",
  );
  assert.equal(fx.transition, null);
});

test("an indeterminate disable journal publication is recovered before ACK", async () => {
  const fx = fixture({ journalWriteFailureAfterCommit: true });
  const changed = await createSkinController(fx.deps).setPersistence({
    expectedRevision: 1,
    enabled: false,
  });
  assert.deepEqual(changed, { persistenceEnabled: false, revision: 2 });
  assert.equal(fx.session.keepUntilProcessExit, true);
  assert.equal(fx.transition, null);
});

test("pause survives ticks and resume restores the same verified process", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);

  assert.deepEqual(await controller.pause(), { mode: "paused" });
  assert.equal(fx.calls.remove.length, 1);
  assert.equal((await controller.tick()).action, "paused");
  assert.equal(fx.calls.inject.length, 0);

  assert.deepEqual(await controller.resume(), { mode: "active" });
  assert.equal(fx.calls.inject.length, 1);
  assert.equal(fx.session.mode, "active");
  assert.deepEqual(fx.session.process, CURRENT_PROCESS);
});

test("pause does not publish paused state before skin removal succeeds", async () => {
  const fx = fixture({ removeFailure: true });
  const before = fx.session;

  await assert.rejects(createSkinController(fx.deps).pause(), /remove failed/);

  assert.deepEqual(fx.session, before);
  assert.equal(fx.session.mode, "active");
});

test("resume rejects a replaced process without injecting", async () => {
  const fx = fixture({
    session: activeSession({ mode: "paused", activeThemeId: null }),
    process: REPLACEMENT_PROCESS,
  });
  await assert.rejects(createSkinController(fx.deps).resume(), /same verified process/i);
  assert.equal(fx.calls.inject.length, 0);
});

test("state token process port and lease failures are fail-closed", async (t) => {
  const cases = [
    ["state", { stateFailure: true }],
    ["token", { state: { controlToken: "" } }],
    ["identity", { process: [CURRENT_PROCESS, REPLACEMENT_PROCESS] }],
    ["port", { wrongPortOwner: true }],
    ["lock", { lockFailure: true }],
  ];
  for (const [name, options] of cases) {
    await t.test(name, async () => {
      const fx = fixture(options);
      const result = await createSkinController(fx.deps).start();
      assert.equal(result.action, "error");
      assert.equal(result.mode, "error");
      assert.equal(fx.calls.inject.length, 0);
      assert.equal(fx.calls.register.length, 0);
      assert.equal(fx.calls.unregister.length, 0);
      assert.equal(fx.calls.server.length, 0);
      assert.equal(fx.calls.launch.length, 0);
    });
  }
});

test("a healthy tick resets the consecutive health failure count", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(new Error("temporary health failure"));
  const failed = await controller.tick();
  assert.equal(failed.action, "error");
  assert.equal(failed.consecutiveFailures, 1);

  fx.setHealth({ healthy: true });
  const healthy = await controller.tick();
  assert.equal(healthy.action, "idle");
  assert.equal(healthy.consecutiveFailures, 0);
});

test("cold injection preserves the renderer cause, revalidates ownership, and commits active only after recovery", async () => {
  const fx = fixture({ session: activeSession({ mode: "native", activeThemeId: null }) });
  const inject = fx.deps.injectSkin;
  let tries = 0;
  fx.deps.injectSkin = async (input) => {
    if (++tries === 1) {
      const error = new Error("host layout pending");
      error.code = "ALL_MAIN_TARGETS_FAILED";
      error.results = { failed: [{ renderError: "host-surface-hidden" }] };
      throw error;
    }
    return inject(input);
  };
  const controller = createSkinController(fx.deps);
  const pending = await controller.start();
  assert.equal(pending.action, "error");
  assert.equal(pending.renderError, "host-surface-hidden");
  assert.equal(pending.retryable, true);
  assert.equal(fx.session.mode, "native", "failed injection must not publish an active session");
  const probes = fx.calls.validatePort.length;
  const applied = await controller.tick();
  assert.equal(applied.mode, "active");
  assert.equal(fx.session.mode, "active");
  assert.ok(fx.calls.validatePort.length > probes, "retry must recheck exact port ownership");
  await controller.stop();
});

test("injection cannot commit a session after the authoritative theme changes", async () => {
  const fx = fixture({ session: nativeSession() });
  let stateDuringInject;
  const inject = fx.deps.injectSkin;
  fx.deps.injectSkin = async (input) => {
    const result = await inject(input);
    stateDuringInject = fx.state;
    fx.setState({ selectedThemeId: "genshin-night", revision: 2 });
    return result;
  };
  const result = await createSkinController(fx.deps).start();
  assert.equal(stateDuringInject.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.revision, 2);
  assert.equal(result.action, "repair");
  assert.equal(result.revision, 1);
  assert.equal(fx.session.mode, "native");
  assert.equal(fx.session.activeThemeId, null);
});

test("injection cannot commit a session after the host process is replaced", async () => {
  const fx = fixture({ session: nativeSession() });
  let processAfterInject;
  const inject = fx.deps.injectSkin;
  fx.deps.injectSkin = async (input) => {
    const result = await inject(input);
    processAfterInject = REPLACEMENT_PROCESS;
    fx.setProcess(REPLACEMENT_PROCESS);
    return result;
  };
  const result = await createSkinController(fx.deps).start();
  assert.deepEqual(processAfterInject, REPLACEMENT_PROCESS);
  assert.equal(fx.state.revision, 1);
  assert.equal(result.action, "repair");
  assert.equal(fx.session.mode, "native");
  assert.equal(fx.session.activeThemeId, null);
});

test("startup retries cannot be enabled by fatal or mixed renderer failures", async () => {
  for (const reasons of [["guard-disabled"], ["background-image-decode-failed"], ["host-surface-hidden", "guard-disabled"], [null]]) {
    const fx = fixture();
    fx.deps.injectSkin = async () => {
      const error = new Error("unverified renderer");
      error.code = "ALL_MAIN_TARGETS_FAILED";
      error.results = { failed: reasons.map((renderError) => ({ renderError })) };
      throw error;
    };
    const controller = createSkinController(fx.deps);
    assert.equal((await controller.start()).retryable, false);
    await controller.stop();
  }
});

test("one failed repair tick increments the consecutive failure count only once", async () => {
  const fx = fixture({ health: { healthy: false }, injectFailure: true });
  const failed = await createSkinController(fx.deps).tick();
  assert.equal(failed.action, "error");
  assert.equal(failed.consecutiveFailures, 1);
});

function rendererStatus(overrides = {}) {
  return {
    installed: true,
    generation: "a".repeat(32),
    mode: "active",
    themeId: DEFAULT_THEME_ID,
    menu: true,
    persistenceEnabled: true,
    revision: 1,
    renderVersion: 1,
    rendered: true,
    renderError: null,
    ...overrides,
  };
}

function rendererRequestHealth(request, overrides = {}) {
  const value = rendererStatus({
    controlRequest: request,
    ...overrides,
  });
  return {
    statuses: [value],
    failed: [],
    results: {
      succeeded: [{ id: "main", value }],
      failed: [],
      skipped: [],
    },
  };
}

test("a manual update request checks once and replies without state mutation or reinjection", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  const injectsBefore = fx.calls.inject.length;
  const leasesBefore = fx.calls.lease.length;
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "7".repeat(32),
    action: "check-update",
    capability: CONTROL_TOKEN,
    generation: "a".repeat(32),
  }));

  const result = await controller.tick();

  assert.equal(result.action, "idle");
  assert.equal(result.revision, 1);
  assert.equal(fx.calls.updateCheck.length, 1);
  assert.deepEqual(fx.calls.updateDelivery, [{
    generation: "a".repeat(32),
    requestId: "7".repeat(32),
    result: {
      status: "latest",
      currentVersion: "5.2.2",
      latestVersion: "5.2.2",
      releaseUrl:
        "https://github.com/HeiGeAi/heige-codex-skin-studio/releases/tag/v5.2.2",
    },
  }]);
  assert.equal(fx.calls.inject.length, injectsBefore);
  assert.equal(fx.calls.lease.length, leasesBefore);
  assert.equal(fx.state.revision, 1);
});

test("a failed update check returns a safe retry result to the same generation", async () => {
  const fx = fixture({ updateCheckFailure: true });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "6".repeat(32),
    action: "check-update",
    capability: CONTROL_TOKEN,
    generation: "a".repeat(32),
  }));

  const result = await controller.tick();

  assert.equal(result.action, "idle");
  assert.deepEqual(fx.calls.updateDelivery, [{
    generation: "a".repeat(32),
    requestId: "6".repeat(32),
    result: {
      status: "error",
      currentVersion: "5.2.2",
    },
  }]);
});

test("an update request with a foreign generation is ignored before networking", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "5".repeat(32),
    action: "check-update",
    capability: CONTROL_TOKEN,
    generation: "b".repeat(32),
  }));

  const result = await controller.tick();

  assert.equal(result.action, "idle");
  assert.equal(fx.calls.updateCheck.length, 0);
  assert.equal(fx.calls.updateDelivery.length, 0);
});

test("a polled menu request disables persistence and reinjects the current session ACK", async () => {
  const fx = fixture({ backgroundProcess: true });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "b".repeat(32),
    action: "set-persistence",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    persistenceEnabled: false,
  }));

  const result = await controller.tick();

  assert.equal(result.action, "repair");
  assert.equal(result.persistenceEnabled, false);
  assert.equal(result.revision, 2);
  assert.equal(fx.state.persistenceEnabled, false);
  assert.equal(fx.session.keepUntilProcessExit, true);
  assert.equal(fx.calls.unregister.length, 0);
  assert.equal(fx.calls.inject.length, 2);
});

test("the retained background controller re-enables persistence without restarting itself", async () => {
  const fx = fixture({ backgroundProcess: true });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "b".repeat(32),
    action: "set-persistence",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    persistenceEnabled: false,
  }));
  const disabled = await controller.tick();
  assert.equal(disabled.persistenceEnabled, false);
  assert.equal(disabled.revision, 2);

  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "c".repeat(32),
    action: "set-persistence",
    capability: CONTROL_TOKEN,
    expectedRevision: 2,
    persistenceEnabled: true,
  }, {
    persistenceEnabled: false,
    revision: 2,
  }));
  const enabled = await controller.tick();

  assert.equal(enabled.action, "repair");
  assert.equal(enabled.persistenceEnabled, true);
  assert.equal(enabled.revision, 3);
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.session.keepUntilProcessExit, false);
  assert.equal(fx.backgroundRegistered, true);
  assert.equal(fx.calls.unregister.length, 0);
  assert.equal(fx.calls.register.length, 0);
  assert.equal(fx.calls.wake.length, 0);
  assert.equal(fx.calls.handshake.length, 0);
});

test("a polled menu request is the only non-internal path that can re-enable persistence", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false, revision: 1 },
    session: activeSession({ keepUntilProcessExit: true }),
    backgroundRegistered: false,
    allowInternalPersistenceEnable: false,
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "c".repeat(32),
    action: "set-persistence",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    persistenceEnabled: true,
  }, {
    persistenceEnabled: false,
  }));

  const result = await controller.tick();

  assert.equal(result.action, "handoff");
  assert.equal(result.persistenceEnabled, true);
  assert.equal(result.revision, 2);
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.calls.register.length, 1);
  assert.equal(fx.calls.wake.length, 1);
  assert.equal(fx.calls.handshake.length, 1);
});

test("a polled menu theme request commits and reinjects the authoritative selection", async () => {
  const selected = "genshin-night";
  const fx = fixture({
    validateThemeSelection: async (themeId) => themeId === selected,
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "d".repeat(32),
    action: "set-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    themeId: selected,
  }));

  const result = await controller.tick();

  assert.equal(result.action, "repair");
  assert.equal(result.revision, 2);
  assert.equal(fx.state.selectedThemeId, selected);
  assert.equal(fx.state.lastNonNativeThemeId, selected);
  assert.equal(fx.calls.inject.at(-1).themeId, selected);
  assert.equal(fx.calls.inject.at(-1).preferStored, false);
  assert.deepEqual(fx.calls.themeDelivery, [{
    requestId: "d".repeat(32),
    themeId: selected,
    revision: 2,
    persistenceEnabled: true,
  }]);
});

test("delete-user-theme is drained even when session theme lags the launcher state", async () => {
  const userThemeId = "my-lake-0123456789abcdef";
  const fx = fixture({
    state: {
      selectedThemeId: "genshin-night",
      lastNonNativeThemeId: "genshin-night",
    },
    session: activeSession({
      activeThemeId: DEFAULT_THEME_ID,
      keepUntilProcessExit: true,
    }),
    validateThemeSelection: async (themeId) => (
      themeId === "genshin-night" ||
      themeId === DEFAULT_THEME_ID ||
      themeId === userThemeId
    ),
  });
  const removed = [];
  fx.deps.removeUserTheme = async ({ id }) => {
    removed.push(id);
  };
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "f".repeat(32),
    action: "delete-user-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    themeId: userThemeId,
  }, {
    themeId: "genshin-night",
    revision: 1,
  }));

  const result = await controller.tick();

  assert.deepEqual(removed, [userThemeId]);
  assert.deepEqual(fx.calls.themeDelivery, [{
    requestId: "f".repeat(32),
    themeId: "genshin-night",
    revision: 1,
    persistenceEnabled: true,
  }]);
  assert.equal(result.interactive, true);
});

test("selected theme deletion repairs both products before removing the shared resource", async () => {
  const userThemeId = "my-lake-0123456789abcdef";
  const fx = fixture({
    state: {
      selectedThemeId: userThemeId,
      lastNonNativeThemeId: userThemeId,
    },
    session: activeSession({ activeThemeId: userThemeId }),
    validateThemeSelection: async () => true,
  });
  const events = [];
  const compareAndUpdate = fx.deps.compareAndUpdate;
  fx.deps.compareAndUpdate = async (...args) => {
    events.push("codex-cas");
    return compareAndUpdate(...args);
  };
  fx.deps.coordinateUserThemeDeletion = async ({ id }) => {
    assert.equal(id, userThemeId);
    events.push("workbuddy-repaired");
  };
  fx.deps.removeUserTheme = async ({ id }) => {
    assert.equal(id, userThemeId);
    events.push("shared-resource-removed");
  };
  const controller = createSkinController(fx.deps);
  await controller.start();

  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "1".repeat(32),
    action: "delete-user-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    themeId: userThemeId,
  }, { themeId: userThemeId, revision: 1 }));
  const result = await controller.tick();

  assert.equal(result.interactive, true);
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.lastNonNativeThemeId, DEFAULT_THEME_ID);
  assert.deepEqual(events, ["codex-cas", "workbuddy-repaired", "shared-resource-removed"]);
});

test("theme deletion re-reads under the lease before any cross-product or disk removal", async () => {
  const userThemeId = "my-lake-0123456789abcdef";
  const fx = fixture({
    state: {
      selectedThemeId: userThemeId,
      lastNonNativeThemeId: userThemeId,
    },
    validateThemeSelection: async () => true,
  });
  const withLease = fx.deps.withLease;
  const compareAndUpdate = fx.deps.compareAndUpdate;
  fx.deps.withLease = async (operation, action) => withLease(operation, async (lease) => {
    if (operation === "controller:set-theme-selection") {
      await compareAndUpdate({ expectedRevision: 1, mutate: (state) => state });
    }
    return action(lease);
  });
  const events = [];
  fx.deps.coordinateUserThemeDeletion = async () => { events.push("workbuddy-repaired"); };
  fx.deps.removeUserTheme = async () => { events.push("shared-resource-removed"); };
  const controller = createSkinController(fx.deps);
  await controller.start();

  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "2".repeat(32),
    action: "delete-user-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    themeId: userThemeId,
  }, { themeId: userThemeId, revision: 1 }));
  await controller.tick();
  assert.deepEqual(events, []);
  assert.equal(fx.state.selectedThemeId, userThemeId);
  assert.ok(fx.calls.logs.some((entry) =>
    entry.event === "renderer_control_request_failed" &&
    entry.message === "state revision is 2"));
});

test("settled requestId cannot be reused by a renderer capability context", async () => {
  const fx = fixture({ validateThemeSelection: async () => true });
  const controller = createSkinController(fx.deps);
  await controller.start();
  const requestId = "5".repeat(32);
  await controller.setThemeSelection({
    expectedRevision: 1,
    themeId: "genshin-night",
    requestId,
  });
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId,
    action: "set-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    themeId: "genshin-night",
  }, { themeId: "genshin-night", revision: 1 }));

  await controller.tick();

  assert.equal(fx.state.revision, 2);
  assert.equal(fx.state.selectedThemeId, "genshin-night");
  assert.ok(fx.calls.logs.some((entry) =>
    entry.event === "renderer_control_request_failed" &&
    entry.message.includes("requestId was already used")));
});

test("set-theme is drained even when an enable journal is still pending", async () => {
  const selected = "genshin-night";
  const fx = fixture({
    validateThemeSelection: async (themeId) => themeId === selected || themeId === DEFAULT_THEME_ID,
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  await fx.deps.writeJournal({
    schemaVersion: 1,
    operation: "enable-persistence",
    expectedRevision: 1,
    process: clone(CURRENT_PROCESS),
    desiredPersistenceEnabled: true,
    nonce: "pending-enable-theme-drain",
    stage: "session-committed",
  });
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "e".repeat(32),
    action: "set-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    themeId: selected,
  }));

  const result = await controller.tick();

  assert.equal(fx.state.selectedThemeId, selected);
  assert.deepEqual(fx.calls.themeDelivery, [{
    requestId: "e".repeat(32),
    themeId: selected,
    revision: 2,
    persistenceEnabled: true,
  }]);
  assert.equal(result.interactive, true);
});

test("serializes overlapping controller lease operations before theme selection", async () => {
  const selected = "genshin-night";
  const fx = fixture({
    validateThemeSelection: async (themeId) => themeId === selected,
  });
  let activeOperation = null;
  fx.deps.withLease = async (operation, action) => {
    if (activeOperation !== null) {
      const error = new Error(`operation ${activeOperation} is held`);
      error.code = "LOCK_HELD";
      throw error;
    }
    activeOperation = operation;
    try {
      return await action(Object.freeze({ operation }));
    } finally {
      activeOperation = null;
    }
  };
  let releaseRemove;
  let markRemoveStarted;
  const removeStarted = new Promise((resolve) => { markRemoveStarted = resolve; });
  const removeGate = new Promise((resolve) => { releaseRemove = resolve; });
  fx.deps.removeSkin = async () => {
    markRemoveStarted();
    await removeGate;
    return { removed: 1 };
  };
  const controller = createSkinController(fx.deps);

  const pause = controller.pause();
  await removeStarted;
  const themeOutcome = controller.setThemeSelection({
    expectedRevision: 1,
    themeId: selected,
  }).then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  const settledBeforeRelease = await Promise.race([
    themeOutcome.then(() => true),
    new Promise((resolve) => setImmediate(() => resolve(false))),
  ]);
  releaseRemove();
  await pause;
  const outcome = await themeOutcome;

  assert.equal(settledBeforeRelease, false);
  assert.equal(outcome.error, undefined);
  assert.deepEqual(outcome.value, {
    persistenceEnabled: true,
    revision: 2,
    selectedThemeId: selected,
    lastNonNativeThemeId: selected,
  });
  assert.equal(fx.state.selectedThemeId, selected);
});

test("retries bounded live lock contention before theme selection", async () => {
  const selected = "genshin-night";
  const fx = fixture({
    validateThemeSelection: async (themeId) => themeId === selected,
  });
  let attempts = 0;
  fx.deps.withLease = async (operation, action) => {
    attempts += 1;
    if (attempts < 3) {
      const error = new Error("another trusted process is finishing");
      error.code = "LOCK_HELD";
      throw error;
    }
    return action(Object.freeze({ operation }));
  };

  const changed = await createSkinController(fx.deps).setThemeSelection({
    expectedRevision: 1,
    themeId: selected,
  });

  assert.equal(attempts, 3);
  assert.deepEqual(changed, {
    persistenceEnabled: true,
    revision: 2,
    selectedThemeId: selected,
    lastNonNativeThemeId: selected,
  });
});

test("does not retry non-contention lease failures during theme selection", async () => {
  const selected = "genshin-night";
  const fx = fixture({
    validateThemeSelection: async (themeId) => themeId === selected,
  });
  let attempts = 0;
  const failure = new Error("lock chain is corrupt");
  failure.code = "LOCK_CHAIN_CORRUPT";
  fx.deps.withLease = async () => {
    attempts += 1;
    throw failure;
  };

  await assert.rejects(
    createSkinController(fx.deps).setThemeSelection({
      expectedRevision: 1,
      themeId: selected,
    }),
    (error) => error === failure,
  );
  assert.equal(attempts, 1);
});

test("an idempotent polled theme request replaces a local quick image with the formal selection", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "9".repeat(32),
    action: "set-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    themeId: DEFAULT_THEME_ID,
  }, {
    themeId: "custom-upload",
  }));

  const result = await controller.tick();

  assert.equal(result.action, "repair");
  assert.equal(result.revision, 1);
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.calls.inject.length, 2);
  assert.equal(fx.calls.inject.at(-1).themeId, DEFAULT_THEME_ID);
  assert.equal(fx.calls.inject.at(-1).preferStored, false);
});

test("a polled menu request with the wrong capability cannot mutate state", async () => {
  const fx = fixture({ backgroundProcess: true });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "e".repeat(32),
    action: "set-persistence",
    capability: Buffer.alloc(32, 9).toString("base64url"),
    expectedRevision: 1,
    persistenceEnabled: false,
  }));

  const result = await controller.tick();

  assert.equal(result.action, "idle");
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.state.revision, 1);
  assert.equal(fx.transition, null);
  assert.equal(fx.calls.logs.at(-1).event, "renderer_control_request_failed");
});

test("a non-canonical base64url alias of the control capability is rejected", async () => {
  const fx = fixture({ backgroundProcess: true });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "8".repeat(32),
    action: "set-persistence",
    capability: `${CONTROL_TOKEN.slice(0, -1)}Z`,
    expectedRevision: 1,
    persistenceEnabled: false,
  }));

  const result = await controller.tick();

  assert.equal(result.action, "idle");
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.state.revision, 1);
  assert.equal(fx.transition, null);
  assert.equal(fx.calls.logs.at(-1).event, "renderer_control_request_failed");
});

test("conflicting requests from multiple renderers fail closed without choosing a winner", async () => {
  const disable = {
    schemaVersion: 1,
    requestId: "f".repeat(32),
    action: "set-persistence",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    persistenceEnabled: false,
  };
  const theme = {
    schemaVersion: 1,
    requestId: "a".repeat(32),
    action: "set-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    themeId: "genshin-night",
  };
  const left = rendererStatus({ controlRequest: disable });
  const right = rendererStatus({ controlRequest: theme });
  const fx = fixture({
    backgroundProcess: true,
    health: {
      statuses: [left, right],
      failed: [],
      results: {
        succeeded: [
          { id: "left", value: left },
          { id: "right", value: right },
        ],
        failed: [],
        skipped: [],
      },
    },
  });
  const controller = createSkinController(fx.deps);
  await controller.start();

  const result = await controller.tick();

  assert.equal(result.action, "idle");
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.revision, 1);
  assert.equal(fx.transition, null);
});

test("a divergent formal renderer is repaired from authoritative state without a reverse CAS", async () => {
  const selected = "genshin-night";
  const fx = fixture({
    validateThemeSelection: async (themeId) => themeId === selected,
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth({
    statuses: [rendererStatus({ themeId: selected })],
    failed: [],
    results: {
      succeeded: [{ id: "main", value: rendererStatus({ themeId: selected }) }],
      failed: [],
      skipped: [],
    },
  });

  const result = await controller.tick();

  assert.equal(result.action, "repair");
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.lastNonNativeThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.revision, 1);
  assert.equal(fx.session.activeThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.calls.inject.at(-1).themeId, DEFAULT_THEME_ID);
  assert.equal(fx.calls.inject.at(-1).control.revision, 1);
});

test("a theme transition pending renderer is not repaired for revision lag", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  const injectBefore = fx.calls.inject.length;
  const pending = rendererStatus({
    themeId: "genshin-night",
    revision: 1,
    themeTransitionPending: true,
  });
  fx.setHealth({
    statuses: [pending],
    failed: [],
    results: {
      succeeded: [{ id: "main", value: pending }],
      failed: [],
      skipped: [],
    },
  });

  const result = await controller.tick();

  assert.equal(result.action, "idle");
  assert.equal(fx.calls.inject.length, injectBefore);
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.revision, 1);
});

test("a revision-lagging renderer without a theme transition is still repaired", async () => {
  const fx = fixture({
    state: { revision: 8 },
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  const lagging = rendererStatus({
    themeId: DEFAULT_THEME_ID,
    revision: 7,
  });
  fx.setHealth({
    statuses: [lagging],
    failed: [],
    results: {
      succeeded: [{ id: "main", value: lagging }],
      failed: [],
      skipped: [],
    },
  });

  const result = await controller.tick();

  assert.equal(result.action, "repair");
  assert.equal(fx.calls.inject.at(-1).themeId, DEFAULT_THEME_ID);
  assert.equal(fx.calls.inject.at(-1).control.revision, 8);
});

test("a divergent native renderer is repaired without changing the formal selection", async () => {
  const lastNonNativeThemeId = "genshin-night";
  const fx = fixture({
    state: { lastNonNativeThemeId },
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  const native = rendererStatus({ mode: "native", themeId: null });
  fx.setHealth({
    statuses: [native],
    failed: [],
    results: {
      succeeded: [{ id: "main", value: native }],
      failed: [],
      skipped: [],
    },
  });

  const result = await controller.tick();

  assert.equal(result.mode, "active");
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.lastNonNativeThemeId, lastNonNativeThemeId);
  assert.equal(fx.state.revision, 1);
  assert.equal(fx.session.mode, "active");
  assert.equal(fx.session.activeThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.calls.inject.at(-1).themeId, DEFAULT_THEME_ID);
});

test("the menu theme endpoint commits a verified selection before acknowledging it", async () => {
  const selected = "genshin-night";
  const fx = fixture({
    validateThemeSelection: async (themeId) => themeId === selected,
  });
  const controller = createSkinController(fx.deps);
  await controller.start();

  const changed = await fx.calls.server[0].setThemeSelection({
    expectedRevision: 1,
    themeId: selected,
  });

  assert.deepEqual(changed, {
    persistenceEnabled: true,
    revision: 2,
    selectedThemeId: selected,
    lastNonNativeThemeId: selected,
  });
  assert.equal(fx.state.selectedThemeId, selected);
  assert.equal(fx.state.lastNonNativeThemeId, selected);
  assert.equal(fx.session.activeThemeId, selected);
});

test("the menu native endpoint preserves the last formal launcher theme", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();

  const changed = await fx.calls.server[0].setThemeSelection({
    expectedRevision: 1,
    themeId: NATIVE_THEME_ID,
  });

  assert.equal(changed.selectedThemeId, NATIVE_THEME_ID);
  assert.equal(changed.lastNonNativeThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.lastNonNativeThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.session.mode, "native");
  assert.equal(fx.session.activeThemeId, null);
});

test("the menu theme endpoint rejects the local quick-image sentinel", async () => {
  const fx = fixture({ validateThemeSelection: async () => true });
  const controller = createSkinController(fx.deps);
  await controller.start();

  await assert.rejects(
    fx.calls.server[0].setThemeSelection({
      expectedRevision: 1,
      themeId: "custom-upload",
    }),
    /themeId is invalid/,
  );
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
});

test("a committed theme remains authoritative when its derived session cache write fails", async () => {
  const selected = "genshin-night";
  const fx = fixture({
    validateThemeSelection: async (themeId) => themeId === selected,
  });
  const originalWriteSession = fx.deps.writeSession;
  fx.deps.writeSession = async (...args) => {
    if (fx.state.revision > 1) throw new Error("session cache unavailable");
    return originalWriteSession(...args);
  };
  const controller = createSkinController(fx.deps);
  await controller.start();

  const changed = await fx.calls.server[0].setThemeSelection({
    expectedRevision: 1,
    themeId: selected,
  });

  assert.equal(changed.selectedThemeId, selected);
  assert.equal(fx.state.selectedThemeId, selected);
  assert.equal(fx.calls.logs.at(-1).event, "theme_session_cache_write_failed");
});

test("a custom-upload renderer is repaired back to the durable launcher theme", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  const injectsBefore = fx.calls.inject.length;
  fx.setHealth({
    statuses: [rendererStatus({ themeId: "custom-upload" })],
    failed: [],
    results: {
      succeeded: [{ id: "main", value: rendererStatus({ themeId: "custom-upload" }) }],
      failed: [],
      skipped: [],
    },
  });

  const result = await controller.tick();

  assert.equal(result.action, "repair");
  assert.equal(fx.calls.inject.length, injectsBefore + 1);
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.lastNonNativeThemeId, DEFAULT_THEME_ID);
});

test("tick repairs only missing stale or divergent renderer targets", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth({
    statuses: [rendererStatus(), rendererStatus({ themeId: "wrong-theme" })],
    failed: ["missing"],
    results: {
      succeeded: [
        { id: "healthy", value: rendererStatus() },
        { id: "drifted", value: rendererStatus({ themeId: "wrong-theme" }) },
        { id: "stale", value: rendererStatus({ generation: null }) },
      ],
      failed: [{ id: "missing", error: "目标连接或执行失败" }],
      skipped: [],
    },
  });

  const result = await controller.tick();
  assert.equal(result.action, "repair");
  assert.deepEqual(result.healthyTargets, ["healthy"]);
  assert.deepEqual(result.repairedTargets, ["drifted", "stale", "missing"]);
  assert.deepEqual(fx.calls.inject.at(-1).targetIds, ["drifted", "stale", "missing"]);
});

test("active markers without a verified rendered background trigger repair", async () => {
  for (const fields of [{ renderVersion: undefined, rendered: undefined }, { renderVersion: 0 },
    { rendered: false, renderError: "background-image-decode-failed" }]) {
    const fx = fixture();
    const controller = createSkinController(fx.deps);
    await controller.start();
    fx.setHealth({ results: { succeeded: [{ id: "main", value: rendererStatus(fields) }], failed: [] } });
    const observed = await controller.tick();
    assert.equal(observed.action, "repair");
    assert.deepEqual(fx.calls.inject.at(-1).targetIds, ["main"]);
  }
});

test("a guard-disabled theme reports failure without repeated host reinjection", async () => {
  for (const selective of [true, false]) {
    const fx = fixture();
    const controller = createSkinController(fx.deps);
    await controller.start();
    const blocked = rendererStatus({ rendered: false, renderError: "guard-disabled" });
    fx.setHealth(selective ? { results: { succeeded: [{ id: "main", value: blocked }], failed: [] } } : { statuses: [blocked] });
    const count = fx.calls.inject.length;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const observed = await controller.tick();
      assert.equal(observed.action, "error");
      assert.equal(observed.mode, "error");
      assert.equal(observed.renderError, "guard-disabled");
    }
    assert.equal(fx.calls.inject.length, count);
    await fx.deps.compareAndUpdate({ expectedRevision: fx.state.revision,
      mutate: (current) => ({ ...current, selectedThemeId: "another-theme", lastNonNativeThemeId: "another-theme" }) });
    assert.equal((await controller.tick()).action, "repair", "a new theme is allowed to replace the rejected theme");
    assert.equal(fx.calls.inject.at(-1).themeId, "another-theme");
  }
});

test("native renderer health does not require a background image contract", async () => {
  const fx = fixture({ state: { selectedThemeId: NATIVE_THEME_ID }, session: nativeSession({ process: clone(CURRENT_PROCESS) }) });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth({ statuses: [rendererStatus({ mode: "native", themeId: null, renderVersion: undefined, rendered: undefined })] });
  assert.equal((await controller.tick()).action, "idle");
});

test("a partially failed selective repair never reinjects a healthy window", async () => {
  const fx = fixture({
    injectResult: {
      applied: 1,
      targets: ["drifted"],
      failed: ["missing"],
    },
  });
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth({
    results: {
      succeeded: [
        { id: "healthy", value: rendererStatus() },
        { id: "drifted", value: rendererStatus({ revision: 0 }) },
      ],
      failed: [{ id: "missing", error: "目标连接或执行失败" }],
      skipped: [],
    },
  });

  const result = await controller.tick();
  assert.deepEqual(fx.calls.inject.at(-1).targetIds, ["drifted", "missing"]);
  assert.deepEqual(result.healthyTargets, ["healthy"]);
  assert.deepEqual(result.repairedTargets, ["drifted"]);
  assert.deepEqual(result.failedTargets, ["missing"]);
  assert.equal(fx.calls.inject.at(-1).targetIds.includes("healthy"), false);
});

test("an all-target status failure still repairs only the identified main targets", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  const statusError = new Error("all status probes failed");
  statusError.code = "ALL_MAIN_TARGETS_FAILED";
  statusError.results = {
    succeeded: [],
    failed: [
      { id: "left", error: "目标连接或执行失败" },
      { id: "right", error: "目标连接或执行失败" },
    ],
    skipped: [],
  };
  fx.setHealth(statusError);

  const result = await controller.tick();
  assert.equal(result.action, "repair");
  assert.deepEqual(fx.calls.inject.at(-1).targetIds, ["left", "right"]);
  assert.deepEqual(result.repairedTargets, ["left", "right"]);
});

test("malformed or duplicate renderer status IDs fail closed before repair", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  const injectsBefore = fx.calls.inject.length;
  fx.setHealth({
    results: {
      succeeded: [
        { id: "same", value: rendererStatus() },
        { id: "same", value: rendererStatus({ revision: 0 }) },
      ],
      failed: [],
      skipped: [],
    },
  });
  const result = await controller.tick();
  assert.equal(result.action, "error");
  assert.equal(fx.calls.inject.length, injectsBefore);
});

for (const faultAt of ["after-journal", "after-state-cas", "after-session-write"]) {
  test(`disable recovers after crash at ${faultAt}`, async () => {
    const fx = fixture({ faultAt });
    await assert.rejects(
      createSkinController(fx.deps).setPersistence({ expectedRevision: 1, enabled: false }),
      /SIMULATED_CRASH/,
    );

    fx.deps.fault = async () => {};
    const recovered = await createSkinController(fx.deps).start();
    assert.equal(recovered.persistenceEnabled, false);
    assert.equal(recovered.revision, 2);
    assert.equal(fx.session.keepUntilProcessExit, true);
    assert.deepEqual(fx.session.process, CURRENT_PROCESS);
    assert.equal(fx.transition, null);
  });
}

test("startup completes a pending enable journal before considering self-unregister", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    transition: {
      schemaVersion: 1,
      operation: "enable-persistence",
      expectedRevision: 1,
      process: clone(CURRENT_PROCESS),
      desiredPersistenceEnabled: true,
      nonce: "pending-enable-1",
      stage: "prepared",
    },
    backgroundRegistered: true,
  });
  const result = await createSkinController(fx.deps).start();
  assert.equal(result.persistenceEnabled, true);
  assert.equal(result.revision, 2);
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.session.keepUntilProcessExit, false);
  assert.equal(fx.transition, null);
  assert.equal(fx.calls.unregister.length, 0);
});

test("enable background registration failure compensates to authoritative false with two revisions", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    registerFailure: true,
    backgroundRegistered: false,
  });

  await assert.rejects(
    createSkinController(fx.deps).setPersistence({ expectedRevision: 1, enabled: true }),
    (error) => {
      assert.equal(error.code, "BACKGROUND_START_FAILED");
      assert.deepEqual(error.state, { persistenceEnabled: false, revision: 3 });
      return true;
    },
  );
  assert.equal(fx.state.persistenceEnabled, false);
  assert.equal(fx.state.revision, 3);
  assert.equal(fx.backgroundRegistered, false);
  assert.equal(fx.transition, null);
  assert.equal(fx.calls.unregister.length, 1);
});

test("an indeterminate prepared-journal write is inspected and compensated before enable returns", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    journalWriteFailureAfterCommit: true,
    backgroundRegistered: false,
  });

  await assert.rejects(
    createSkinController(fx.deps).setPersistence({ expectedRevision: 1, enabled: true }),
    (error) => {
      assert.equal(error.code, "BACKGROUND_START_FAILED");
      assert.deepEqual(error.state, { persistenceEnabled: false, revision: 3 });
      return true;
    },
  );
  assert.equal(fx.state.persistenceEnabled, false);
  assert.equal(fx.state.revision, 3);
  assert.equal(fx.transition, null);
});

test("enable ACK follows registration wake handshake and clears current-session retention", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    backgroundRegistered: false,
  });
  const result = await createSkinController(fx.deps).setPersistence({
    expectedRevision: 1,
    enabled: true,
  });

  assert.deepEqual(result, { persistenceEnabled: true, revision: 2 });
  assert.equal(fx.calls.preflight.length, 1);
  assert.equal(fx.calls.register.length, 1);
  assert.equal(fx.calls.wake.length, 1);
  assert.deepEqual(fx.calls.prepareHandshake, [{
    revision: 2,
    transitionNonce: "controller-transition-1",
  }]);
  assert.deepEqual(fx.calls.handshake, [{
    revision: 2,
    transitionNonce: "controller-transition-1",
    handshakeRequest: { notBefore: 12345 },
  }]);
  assert.equal(fx.session.keepUntilProcessExit, false);
  assert.equal(fx.transition, null);
});

test("enable publishes its one-shot request before bootstrap and never wakes that new process twice", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    backgroundRegistered: false,
    registrationStarted: true,
  });

  assert.deepEqual(await createSkinController(fx.deps).setPersistence({
    expectedRevision: 1,
    enabled: true,
  }), { persistenceEnabled: true, revision: 2 });

  assert.deepEqual(fx.calls.backgroundSequence, [
    "prepare",
    "register",
    "verify",
  ]);
  assert.equal(fx.calls.wake.length, 0);
});

test("authorized persistence enable returns the exact acknowledged background identity", async () => {
  const fx = fixture({ state: { persistenceEnabled: false } });
  assert.deepEqual(await createSkinController(fx.deps).setPersistence({
    expectedRevision: 1,
    enabled: true,
    includeProcessIdentity: true,
  }), {
    persistenceEnabled: true,
    revision: 2,
    processIdentity: {
      pid: 8101,
      startedAt: "Fri Jul 17 16:00:00 2026",
    },
  });
});

test("enable releases the operation lease before wake and exact background handshake", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    backgroundRegistered: false,
  });
  let tail = Promise.resolve();
  let backgroundStart = null;
  let backgroundAcquired = false;
  const activeOperations = new Set();
  fx.deps.withLease = async (operation, action) => {
    const previous = tail;
    let release;
    tail = new Promise((resolve) => { release = resolve; });
    await previous;
    activeOperations.add(operation);
    fx.calls.lease.push(operation);
    try {
      return await action(Object.freeze({ operation }));
    } finally {
      activeOperations.delete(operation);
      release();
    }
  };
  fx.deps.wakeBackground = async () => {
    fx.calls.wake.push(true);
    backgroundStart = fx.deps.withLease("controller:background-start", async () => {
      backgroundAcquired = true;
      return true;
    });
  };
  fx.deps.verifyBackgroundHandshake = async ({ revision, transitionNonce }) => {
    assert.equal(
      activeOperations.has("controller:set-persistence"),
      false,
      "foreground must not hold the operation lease while waiting for ACK",
    );
    await Promise.race([
      backgroundStart,
      new Promise((_, reject) => setTimeout(
        () => reject(new Error("background start could not acquire the shared lease")),
        50,
      )),
    ]);
    assert.equal(revision, 2);
    assert.equal(transitionNonce, "controller-transition-1");
    return { pid: 8101, startedAt: "Fri Jul 17 16:00:00 2026" };
  };

  const result = await createSkinController(fx.deps).setPersistence({
    expectedRevision: 1,
    enabled: true,
  });
  assert.deepEqual(result, { persistenceEnabled: true, revision: 2 });
  assert.equal(backgroundAcquired, true);
});

test("enable handshake failure compensates after the enabled CAS and unregisters", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    handshakeFailure: true,
    backgroundRegistered: false,
  });
  await assert.rejects(
    createSkinController(fx.deps).setPersistence({ expectedRevision: 1, enabled: true }),
    (error) => {
      assert.equal(error.code, "BACKGROUND_START_FAILED");
      assert.deepEqual(error.state, { persistenceEnabled: false, revision: 3 });
      return true;
    },
  );
  assert.equal(fx.calls.handshake.length, 1);
  assert.equal(fx.calls.unregister.length, 1);
  assert.equal(fx.backgroundRegistered, false);
  assert.equal(fx.transition, null);
});

test("an unacknowledged enable caused by lease-release failure is compensated off", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    releaseFailureAfterEnable: true,
    backgroundRegistered: false,
  });
  await assert.rejects(
    createSkinController(fx.deps).setPersistence({ expectedRevision: 1, enabled: true }),
    (error) => {
      assert.equal(error.code, "BACKGROUND_START_FAILED");
      assert.deepEqual(error.state, { persistenceEnabled: false, revision: 3 });
      return true;
    },
  );
  assert.equal(fx.state.persistenceEnabled, false);
  assert.equal(fx.state.revision, 3);
  assert.equal(fx.backgroundRegistered, false);
  assert.equal(fx.calls.lease.includes("controller:compensate-unacked-enable"), true);
});

test("finalize lease-release failure is compensated by a new exact lease", async () => {
  const fx = fixture({
    state: { persistenceEnabled: false },
    session: activeSession({ keepUntilProcessExit: true }),
    releaseFailureAfterFinalize: true,
    backgroundRegistered: false,
  });
  await assert.rejects(
    createSkinController(fx.deps).setPersistence({ expectedRevision: 1, enabled: true }),
    (error) => {
      assert.equal(error.code, "BACKGROUND_START_FAILED");
      assert.deepEqual(error.state, { persistenceEnabled: false, revision: 3 });
      return true;
    },
  );
  assert.equal(fx.calls.lease.includes("controller:finalize-enable"), true);
  assert.equal(fx.calls.lease.includes("controller:compensate-unacked-enable"), true);
  assert.equal(fx.backgroundRegistered, false);
});

test("restore disables persistence removes skin unregisters and closes the endpoint", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  const result = await controller.restore();

  assert.deepEqual(result, { mode: "restoring", persistenceEnabled: false });
  assert.equal(fx.state.persistenceEnabled, false);
  assert.equal(fx.session.mode, "restoring");
  assert.equal(fx.session.keepUntilProcessExit, false);
  assert.equal(fx.calls.remove.length, 1);
  assert.equal(fx.calls.unregister.length, 1);
  assert.equal(fx.calls.close, 1);
});

test("restore keeps a retryable retained session when skin removal fails", async () => {
  const fx = fixture({ removeFailure: true });
  const controller = createSkinController(fx.deps);
  await controller.start();

  await assert.rejects(controller.restore(), /remove failed/);

  assert.equal(fx.state.persistenceEnabled, false);
  assert.equal(fx.session.mode, "active");
  assert.equal(fx.session.keepUntilProcessExit, true);
  assert.deepEqual(fx.session.process, CURRENT_PROCESS);
  assert.equal(fx.calls.unregister.length, 0);
  assert.equal(fx.calls.close, 0);
});

test("stop is idempotent and closes the control endpoint exactly once", async () => {
  const fx = fixture();
  const controller = createSkinController(fx.deps);
  await controller.start();
  assert.deepEqual(await controller.stop(), { stopped: true });
  assert.deepEqual(await controller.stop(), { stopped: true });
  assert.equal(fx.calls.close, 1);
});

// ---- 常驻承诺：原生启动的 Codex 必须被后台控制器拉回皮肤模式 ----

const NATIVE_PROCESS = {
  pid: 4242,
  executablePath: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT",
  startedAt: "Fri Jul 17 17:00:00 2026",
};

test("background controller relaunches a natively started Codex into CDP while persistence is on", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3, selectedThemeId: DEFAULT_THEME_ID },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
  });
  const result = await createSkinController(fx.deps).start();

  assert.deepEqual(result, {
    action: "relaunch",
    mode: "native",
    persistenceEnabled: true,
    revision: 3,
  });
  assert.equal(fx.calls.restart.length, 1);
  assert.deepEqual(fx.calls.restart[0], {
    process: NATIVE_PROCESS,
    themeId: DEFAULT_THEME_ID,
  });
  assert.equal(fx.calls.inject.length, 0);
  assert.equal(fx.calls.unregister.length, 0);
});

test("controller relaunches one exact native process at most once", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
  });
  const controller = createSkinController(fx.deps);
  assert.equal((await controller.start()).action, "relaunch");
  assert.equal((await controller.tick()).action, "wait-for-app");
  assert.equal((await controller.tick()).action, "wait-for-app");
  assert.equal(fx.calls.restart.length, 1);
});

test("controller relaunches again once a different native process appears", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
  });
  const controller = createSkinController(fx.deps);
  assert.equal((await controller.start()).action, "relaunch");
  assert.equal((await controller.tick()).action, "wait-for-app");
  fx.setNativeProcess({ ...NATIVE_PROCESS, pid: 4343, startedAt: "Fri Jul 17 17:05:00 2026" });
  assert.equal((await controller.tick()).action, "relaunch");
  assert.equal(fx.calls.restart.length, 2);
  assert.equal(fx.calls.restart[1].process.pid, 4343);
});

test("controller never relaunches while persistence is off", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: false, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
    backgroundRegistered: true,
  });
  assert.equal((await createSkinController(fx.deps).start()).action, "unregister");
  assert.equal(fx.calls.restart.length, 0);
});

test("controller waits without relaunching when no Codex process exists at all", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: null,
  });
  assert.equal((await createSkinController(fx.deps).start()).action, "wait-for-app");
  assert.equal(fx.calls.restart.length, 0);
});

test("ephemeral controller never relaunches Codex", async () => {
  const fx = fixture({
    backgroundProcess: false,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
  });
  assert.equal((await createSkinController(fx.deps).start()).action, "wait-for-app");
  assert.equal(fx.calls.restart.length, 0);
  assert.equal(fx.calls.probeNative.length, 0);
});

test("controller keeps waiting and stays quiet when the relaunch dependency is absent", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
    omitRestartIntoCdp: true,
  });
  assert.equal((await createSkinController(fx.deps).start()).action, "wait-for-app");
  assert.equal(fx.calls.restart.length, 0);
});

test("a no-restart persistent controller waits for native Codex and restores the stored theme after a theme-enabled reopen", async () => {
  const storedThemeId = "user-stored-background";
  const reopenedProcess = {
    pid: 7262,
    executablePath: "C:\\Program Files\\Codex\\Codex.exe",
    startedAt: "2026-11-21T12:03:04.0000000Z",
  };
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 8, selectedThemeId: storedThemeId },
    session: activeSession({ activeThemeId: storedThemeId }),
    process: null,
    nativeProcess: NATIVE_PROCESS,
    omitRestartIntoCdp: true,
  });
  const controller = createSkinController(fx.deps);

  assert.deepEqual(await controller.start(), {
    action: "wait-for-app", mode: "native", persistenceEnabled: true, revision: 8,
  });
  assert.equal((await controller.tick()).action, "wait-for-app");
  assert.equal(fx.calls.restart.length, 0);
  assert.equal(fx.calls.probeNative.length, 0);
  assert.equal(fx.calls.inject.length, 0);
  assert.equal(fx.calls.unregister.length, 0);
  assert.equal(fx.state.selectedThemeId, storedThemeId);
  assert.equal(fx.session.mode, "native");

  // The user exits Codex and opens it through a theme-enabled launch entry.
  // Reconnecting to that new identity must not require the manager or restart.
  fx.setNativeProcess(null);
  fx.setProcess(reopenedProcess);
  assert.equal((await controller.tick()).action, "inject");
  assert.equal(fx.calls.inject.length, 1);
  assert.equal(fx.calls.inject[0].themeId, storedThemeId);
  assert.deepEqual(fx.session.process, reopenedProcess);
  assert.equal(fx.session.mode, "active");
  assert.equal(fx.session.activeThemeId, storedThemeId);
  assert.equal(fx.session.keepUntilProcessExit, false);
  assert.equal(fx.state.persistenceEnabled, true);
  assert.equal(fx.calls.restart.length, 0);
  await controller.stop();
});

test("a failing relaunch degrades to waiting instead of erroring or looping", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
    restartFailure: true,
  });
  const controller = createSkinController(fx.deps);
  assert.equal((await controller.start()).action, "wait-for-app");
  assert.equal((await controller.tick()).action, "wait-for-app");
  assert.equal(fx.calls.restart.length, 1);
  assert.ok(fx.calls.logs.some((entry) => entry.event === "relaunch_failed"));
});

test("a failing native probe degrades to waiting instead of erroring", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
    probeNativeFailure: true,
  });
  assert.equal((await createSkinController(fx.deps).start()).action, "wait-for-app");
  assert.equal(fx.calls.restart.length, 0);
});

test("repeated relaunches that never restore CDP stop after the failure budget", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
  });
  const controller = createSkinController(fx.deps);
  // 每次重启后 Codex 都换了身份却依旧没有 CDP：单靠身份去重会无限重启。
  assert.equal((await controller.start()).action, "relaunch");
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    fx.setNativeProcess({ ...NATIVE_PROCESS, pid: 5000 + attempt, startedAt: `Fri Jul 17 18:0${attempt}:00 2026` });
    await controller.tick();
  }
  assert.equal(fx.calls.restart.length, 3);
  assert.equal((await controller.tick()).action, "wait-for-app");
});

test("a relaunch that restores CDP refills the budget for the next native start", async () => {
  const fx = fixture({
    backgroundProcess: true,
    state: { persistenceEnabled: true, revision: 3 },
    session: nativeSession(),
    process: null,
    nativeProcess: NATIVE_PROCESS,
  });
  const controller = createSkinController(fx.deps);
  assert.equal((await controller.start()).action, "relaunch");

  // 重启生效：Codex 带着 CDP 回来，控制器完成注入。
  fx.setProcess(REPLACEMENT_PROCESS);
  fx.setNativeProcess(null);
  assert.equal((await controller.tick()).action, "inject");

  // 用户随后又正常重启了一次 Codex，必须照样被接管。
  fx.setProcess(null);
  fx.setNativeProcess({ ...NATIVE_PROCESS, pid: 6161, startedAt: "Fri Jul 17 19:00:00 2026" });
  assert.equal((await controller.tick()).action, "relaunch");
  assert.equal(fx.calls.restart.length, 2);
});

test("a renderer publish cannot join a settled HTTP publish with a different request context", async () => {
  const fx = fixture();
  let creates = 0;
  const removed = [];
  fx.deps.createUserThemeFromBytes = async () => {
    creates += 1;
    return {
      id: "user-request-binding",
      createdNew: creates === 1,
      exclusivelyOwned: creates === 1,
    };
  };
  fx.deps.userThemeHasReferences = async () => false;
  fx.deps.removeUserTheme = async ({ id }) => { removed.push(id); };
  fx.deps.validateThemeSelection = async (id) => id === "user-request-binding";
  const controller = createSkinController(fx.deps);
  await controller.start();
  const requestId = "1".repeat(32);
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const published = await fx.calls.server[0].publishUserTheme({
    expectedRevision: 1,
    name: "相同主题",
    imageBytes: bytes,
    extension: ".png",
    requestId,
  });
  assert.equal(published.revision, 2);
  assert.equal(fx.state.selectedThemeId, "user-request-binding");

  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId,
    action: "publish-user-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 2,
    name: "相同主题",
    image: "data:image/png;base64," + bytes.toString("base64"),
  }, { themeId: "user-request-binding", revision: 2 }));
  await controller.tick();

  assert.equal(creates, 2, "publishing reaches the store before selection requestId arbitration");
  assert.equal(fx.state.selectedThemeId, "user-request-binding", "the conflicting renderer request never selects again");
  assert.deepEqual(removed, []);
  assert.equal(fx.state.revision, 2);
  assert.ok(fx.calls.logs.some((entry) =>
    entry.event === "renderer_control_request_failed" &&
    entry.message === "requestId was already used for a different theme selection"
  ));
});

test("selected user theme deletion keeps the shared lease outside Codex and removes resources after commit", async () => {
  const fx = fixture({
    state: { selectedThemeId: "user-delete-me", lastNonNativeThemeId: "user-delete-me" },
  });
  const order = [];
  const codexLease = fx.deps.withLease;
  fx.deps.withThemeLibraryLease = async (_operation, work) => {
    order.push("shared:acquire");
    try { return await work(); } finally { order.push("shared:release"); }
  };
  fx.deps.withLease = async (operation, work, context) => {
    order.push("codex:acquire");
    try { return await codexLease(operation, work, context); }
    finally { order.push("codex:release"); }
  };
  fx.deps.validateThemeSelection = async (id) => id === DEFAULT_THEME_ID;
  fx.deps.coordinateUserThemeDeletion = async ({ id }) => {
    assert.equal(id, "user-delete-me");
    assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID, "Codex references are repaired first");
    order.push("workbuddy:restore-and-recheck");
  };
  fx.deps.removeUserTheme = async ({ id }) => {
    assert.equal(id, "user-delete-me");
    order.push("resource:remove");
  };
  const controller = createSkinController(fx.deps);
  await controller.start();
  order.length = 0;

  const result = await fx.calls.server[0].deleteUserTheme({
    expectedRevision: 1,
    themeId: "user-delete-me",
  });

  assert.equal(result.selectedThemeId, DEFAULT_THEME_ID);
  assert.deepEqual(order, [
    "shared:acquire",
    "codex:acquire",
    "workbuddy:restore-and-recheck",
    "resource:remove",
    "codex:release",
    "shared:release",
  ]);
});

test("publish compensation holds the Codex lease from its live reference recheck through removal", async () => {
  const fx = fixture({ state: { revision: 2 } });
  const themeId = "user-publish-cleanup-race";
  const order = [];
  const baseLease = fx.deps.withLease;
  let leaseTail = Promise.resolve();
  fx.deps.withThemeLibraryLease = async (_operation, work) => {
    order.push("shared:acquire");
    try { return await work(); } finally { order.push("shared:release"); }
  };
  fx.deps.withLease = async (operation, work, context) => {
    const predecessor = leaseTail;
    let release;
    leaseTail = new Promise((resolve) => { release = resolve; });
    await predecessor;
    order.push(`${operation}:acquire`);
    try { return await baseLease(operation, work, context); }
    finally {
      order.push(`${operation}:release`);
      release();
    }
  };
  fx.deps.createUserThemeFromBytes = async () => ({
    id: themeId,
    createdNew: true,
    exclusivelyOwned: true,
  });
  let resourcePresent = true;
  let referenceChecked;
  const checked = new Promise((resolve) => { referenceChecked = resolve; });
  let allowRemoval;
  const removalGate = new Promise((resolve) => { allowRemoval = resolve; });
  fx.deps.userThemeHasReferences = async ({ id }) => {
    const [state, session] = await Promise.all([fx.deps.readState(), fx.deps.readSession()]);
    const referenced = [state.selectedThemeId, state.lastNonNativeThemeId, session.activeThemeId].includes(id);
    order.push(`references:${referenced}`);
    referenceChecked();
    return referenced;
  };
  fx.deps.removeUserTheme = async () => {
    order.push("remove:start");
    await removalGate;
    resourcePresent = false;
    order.push("remove:end");
  };
  fx.deps.validateThemeSelection = async (id) => {
    order.push(`validate:${id}:${resourcePresent}`);
    return id === DEFAULT_THEME_ID || resourcePresent;
  };
  const controller = createSkinController(fx.deps);
  await controller.start();
  order.length = 0;

  const publishOutcome = fx.calls.server[0].publishUserTheme({
    expectedRevision: 1,
    name: "并发清理",
    imageBytes: Buffer.from([1, 2, 3]),
    extension: ".png",
  }).then((value) => ({ value }), (error) => ({ error }));
  await checked;
  const selectionOutcome = fx.calls.server[0].setThemeSelection({
    expectedRevision: 2,
    themeId,
  }).then((value) => ({ value }), (error) => ({ error }));
  // Without the cleanup lease this ordinary selection commits while removal is paused.
  await new Promise((resolve) => setImmediate(resolve));
  allowRemoval();
  const [published, selected] = await Promise.all([publishOutcome, selectionOutcome]);

  assert.equal(published.error?.code, "REVISION_CONFLICT");
  assert.match(selected.error?.message ?? "", /theme selection is not installed or valid/);
  assert.equal(resourcePresent, false);
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.equal(fx.state.revision, 2);
  const cleanupAcquire = order.indexOf("controller:publish-user-theme-cleanup:acquire");
  const cleanupRelease = order.indexOf("controller:publish-user-theme-cleanup:release");
  assert.ok(cleanupAcquire >= 0 && cleanupAcquire < order.indexOf("references:false"));
  assert.ok(order.indexOf("remove:end") < cleanupRelease);
  assert.ok(order.lastIndexOf("controller:set-theme-selection:acquire") > cleanupRelease,
    "ordinary selection must wait until the resource removal has finished");
});

test("a publish that loses the revision race removes the orphaned user theme", async () => {
  const fx = fixture({ state: { revision: 2 } });
  const createdThemes = [];
  const removedThemes = [];
  fx.deps.createUserThemeFromBytes = async (input) => {
    createdThemes.push(clone(input));
    return {
      id: "user-orphaned-theme",
      createdNew: true,
      exclusivelyOwned: true,
    };
  };
  fx.deps.userThemeHasReferences = async () => false;
  fx.deps.removeUserTheme = async ({ id }) => {
    removedThemes.push(id);
    return { removed: true };
  };
  const controller = createSkinController(fx.deps);
  await controller.start();
  const image = "data:image/png;base64," +
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString("base64");
  // renderer 以 revision 1 发起发布，控制器状态已前进到 revision 2：CAS 必冲突。
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "d".repeat(32),
    action: "publish-user-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    name: "冲突的主题",
    image,
  }));

  await controller.tick();

  assert.equal(createdThemes.length, 1, "the theme is written to disk before the CAS");
  assert.deepEqual(removedThemes, ["user-orphaned-theme"], "the orphan must be compensated");
  assert.equal(fx.state.selectedThemeId, DEFAULT_THEME_ID);
  assert.ok(
    fx.calls.logs.some((entry) => entry.event === "renderer_control_request_failed"),
    "the original publish failure must still surface",
  );
});

test("publish compensation preserves a pre-existing theme with the same deterministic id", async () => {
  const fx = fixture({ state: { revision: 2 } });
  const removedThemes = [];
  fx.deps.createUserThemeFromBytes = async () => ({
    id: "user-existing-theme",
    createdNew: false,
    exclusivelyOwned: false,
  });
  fx.deps.removeUserTheme = async ({ id }) => { removedThemes.push(id); };
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "3".repeat(32),
    action: "publish-user-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    name: "已有主题",
    image: "data:image/png;base64," + Buffer.from([1, 2, 3, 4]).toString("base64"),
  }));

  await controller.tick();
  assert.deepEqual(removedThemes, []);
});

test("publish compensation preserves a new theme referenced by another product", async () => {
  const fx = fixture({ state: { revision: 2 } });
  const removedThemes = [];
  fx.deps.createUserThemeFromBytes = async () => ({
    id: "user-cross-product-theme",
    createdNew: true,
    exclusivelyOwned: true,
  });
  fx.deps.userThemeHasReferences = async ({ id }) => {
    assert.equal(id, "user-cross-product-theme");
    return true;
  };
  fx.deps.removeUserTheme = async ({ id }) => { removedThemes.push(id); };
  const controller = createSkinController(fx.deps);
  await controller.start();
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "4".repeat(32),
    action: "publish-user-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    name: "另一产品正在使用",
    image: "data:image/png;base64," + Buffer.from([1, 2, 3, 4]).toString("base64"),
  }));

  await controller.tick();
  assert.deepEqual(removedThemes, []);
});

test("a failed orphan cleanup is logged without masking the publish error", async () => {
  const fx = fixture({ state: { revision: 2 } });
  fx.deps.createUserThemeFromBytes = async () => ({
    id: "user-stuck-theme",
    createdNew: true,
    exclusivelyOwned: true,
  });
  fx.deps.userThemeHasReferences = async () => false;
  fx.deps.removeUserTheme = async () => {
    throw new Error("cleanup failed");
  };
  const controller = createSkinController(fx.deps);
  await controller.start();
  const image = "data:image/png;base64," +
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString("base64");
  fx.setHealth(rendererRequestHealth({
    schemaVersion: 1,
    requestId: "e".repeat(32),
    action: "publish-user-theme",
    capability: CONTROL_TOKEN,
    expectedRevision: 1,
    name: "清理失败的主题",
    image,
  }));

  await controller.tick();

  assert.ok(
    fx.calls.logs.some((entry) => entry.event === "user_theme_publish_cleanup_failed"),
    "cleanup failure must be logged",
  );
  assert.ok(
    fx.calls.logs.some((entry) => entry.event === "renderer_control_request_failed"),
    "the publish error must not be masked by the cleanup failure",
  );
});
