import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createManagedUpdates, createUpdatePolicyStore } from "../src/managed-updates.mjs";
import { initialUpdatePolicy, normalizeUpdatePolicy } from "../src/update-policy.mjs";

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { resolve, promise }; };
async function harness({ paused = true, readError = null, writeError = null, checker, installer, adapters = {}, protection, withTransaction } = {}) {
  let persisted = { schemaVersion: 1, paused, intervalMinutes: 60 };
  const checks = []; const installs = []; const timers = new Set();
  const store = { read: async () => { if (readError) throw readError; return structuredClone(persisted); }, write: async (value) => { if (writeError) throw writeError; persisted = structuredClone(value); } };
  const manager = await createManagedUpdates({ store, now: () => 10000,
    protection, withTransaction,
    setTimer: (fn) => { timers.add(fn); return fn; }, clearTimer: (fn) => timers.delete(fn),
    adapters: { check: async (id, context) => { checks.push({ id, context }); return checker ? checker(id, context) : { status: "update-available", channel: "npm", currentVersion: "1.0.0", latestVersion: "2.0.0" }; },
      installCli: async (version) => { installs.push(version); if (installer) await installer(version); }, ...adapters },
  });
  return { manager, checks, installs, timers, store, persisted: () => persisted };
}

test("default pause prevents scheduling and all automatic targets; manual check works", async () => {
  const h = await harness();
  assert.equal(h.timers.size, 0);
  await h.manager.check("codex-cli", { automatic: true });
  assert.equal(h.checks.length, 0);
  await h.manager.check("codex-cli");
  assert.equal(h.checks.length, 1);
  assert.equal(h.manager.snapshot().policy.paused, true);
  await h.manager.close();
});

test("pause clears timer, persists, and survives creating a second manager", async () => {
  const h = await harness({ paused: false });
  assert.equal(h.timers.size, 1);
  await h.manager.setPolicy({ paused: true });
  assert.equal(h.timers.size, 0);
  assert.equal(h.persisted().paused, true);
  const reopened = await createManagedUpdates({ store: h.store, adapters: { check: () => assert.fail("automatic check") } });
  assert.equal(reopened.snapshot().policy.paused, true);
  await reopened.close(); await h.manager.close();
});

test("pause cancels an in-flight automatic check and discards its late result", async () => {
  const gate = deferred(); const started = deferred();
  const h = await harness({ paused: false, checker: async (_id, { signal }) => { started.resolve(signal); await gate.promise; return { status: "latest" }; } });
  const check = h.manager.check("codex-cli", { automatic: true });
  const signal = await started.promise;
  await h.manager.setPolicy({ paused: true });
  assert.equal(signal.aborted, true);
  gate.resolve(); await check;
  assert.equal(h.manager.snapshot().targets[1].status, "unchecked");
  await h.manager.close();
});

test("corrupt or unreadable policy fails closed and does not schedule", async () => {
  const h = await harness({ paused: false, readError: new Error("bad policy") });
  assert.equal(h.manager.snapshot().policy.paused, true);
  assert.match(h.manager.snapshot().policyError, /bad policy/);
  assert.equal(h.timers.size, 0); await h.manager.close();
});

test("failed policy save keeps automatic work paused", async () => {
  const h = await harness({ writeError: new Error("disk full") });
  await assert.rejects(h.manager.setPolicy({ paused: false }), /disk full/);
  assert.equal(h.manager.snapshot().policy.paused, true);
  assert.equal(h.timers.size, 0); await h.manager.close();
});

test("a pause persisted by another controller is checked before network work", async () => {
  const h = await harness({ paused: false });
  await h.store.write({ schemaVersion: 1, paused: true, intervalMinutes: 60 });
  await h.manager.check("workbuddy", { automatic: true });
  assert.equal(h.checks.length, 0); await h.manager.close();
});

test("manual installs require an exact checked npm version and confirmation", async () => {
  const gate = deferred(); const started = deferred();
  const h = await harness({ installer: () => { started.resolve(); return gate.promise; } });
  await assert.rejects(h.manager.installCli({ version: "2.0.0", confirmed: true }), /先检查/);
  await h.manager.check("codex-cli");
  await assert.rejects(h.manager.installCli({ version: "2.0.0", confirmed: false }), /确认/);
  await assert.rejects(h.manager.installCli({ version: "2.0.0;bad", confirmed: true }), /先检查/);
  await h.manager.installCli({ version: "2.0.0", confirmed: true });
  await assert.rejects(h.manager.installCli({ version: "2.0.0", confirmed: true }), /正在进行/);
  await started.promise;
  assert.deepEqual(h.installs, ["2.0.0"]);
  assert.equal(h.manager.snapshot().policy.paused, true);
  gate.resolve(); await h.manager.close();
});

test("rapid resume then pause cannot let a slow save re-enable scheduling", async () => {
  const h = await harness(); const gate = deferred(); const original = h.store.write;
  let first = true;
  h.store.write = async (value) => { if (first) { first = false; await gate.promise; } await original(value); };
  const a = h.manager.setPolicy({ paused: false });
  const b = h.manager.setPolicy({ paused: true });
  gate.resolve(); await Promise.all([a, b]);
  assert.equal(h.manager.snapshot().policy.paused, true);
  assert.equal(h.timers.size, 0); await h.manager.close();
});

test("policy disk store handles first run, atomic persistence, and corruption", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "heige-updates-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createUpdatePolicyStore(root);
  assert.equal((await store.read()).paused, true);
  const policy = { schemaVersion: 1, paused: false, intervalMinutes: 30 };
  await store.write(policy); assert.deepEqual(await store.read(), normalizeUpdatePolicy(policy));
  assert.deepEqual(JSON.parse(await readFile(join(root, "managed-updates.json"), "utf8")), normalizeUpdatePolicy(policy));
  await writeFile(join(root, "managed-updates.json"), "broken");
  await assert.rejects(store.read());
});

test("ignored versions persist across restart and suppress only the matching release", async () => {
  let latestVersion = "2.0.0";
  const adapters = { check: async () => ({ status: "update-available", channel: "npm", currentVersion: "1.0.0", latestVersion }) };
  const h = await harness({ adapters });
  await h.manager.check("codex-cli");
  await h.manager.setIgnored({ target: "codex-cli", version: "2.0.0", ignored: true });
  assert.equal(h.manager.snapshot().targets[1].status, "ignored");
  assert.equal(h.manager.snapshot().targets[1].notificationSuppressed, true);
  const reopened = await createManagedUpdates({ store: h.store, adapters });
  await reopened.check("codex-cli");
  assert.equal(reopened.snapshot().targets[1].status, "ignored");
  latestVersion = "3.0.0";
  await reopened.check("codex-cli");
  assert.equal(reopened.snapshot().targets[1].status, "update-available");
  await reopened.setIgnored({ target: "codex-cli", version: "2.0.0", ignored: false });
  assert.deepEqual(reopened.snapshot().targets[1].ignoredVersions, []);
  await reopened.close(); await h.manager.close();
});

test("pinning uses an observed current version and reports external version drift", async () => {
  let currentVersion = "1.0.0";
  const h = await harness({ checker: async () => ({ status: "update-available", currentVersion, latestVersion: "2.0.0", channel: "npm" }) });
  await assert.rejects(h.manager.setPinned({ target: "codex-cli", version: "1.0.0" }), /先手动检查/);
  await h.manager.check("codex-cli");
  await h.manager.setPinned({ target: "codex-cli", version: "1.0.0" });
  assert.equal(h.manager.snapshot().targets[1].status, "pinned");
  await assert.rejects(h.manager.installCli({ version: "2.0.0", confirmed: true }), /解除固定/);
  currentVersion = "2.0.0";
  await h.manager.check("codex-cli");
  assert.equal(h.manager.snapshot().targets[1].status, "drift");
  await h.manager.setPinned({ target: "codex-cli", version: null });
  assert.equal(h.manager.snapshot().targets[1].pinnedVersion, null);
  await h.manager.close();
});

test("queued product settings preserve each other and the global pause choice", async () => {
  const h = await harness({ paused: false });
  await h.manager.check("codex-cli");
  await Promise.all([
    h.manager.setIgnored({ target: "codex-cli", version: "2.0.0", ignored: true }),
    h.manager.setPinned({ target: "codex-cli", version: "1.0.0" }),
    h.manager.setPolicy({ paused: true, intervalMinutes: 30 }),
  ]);
  const policy = h.persisted();
  assert.equal(policy.paused, true);
  assert.equal(policy.intervalMinutes, 30);
  assert.deepEqual(policy.targets["codex-cli"].ignoredVersions, ["2.0.0"]);
  assert.equal(policy.targets["codex-cli"].pinnedVersion, "1.0.0");
  assert.equal(h.timers.size, 0);
  await h.manager.close();
});

test("a historical version needs a trusted catalog and an explicit downgrade confirmation", async () => {
  let currentVersion = "2.0.0";
  const installed = [];
  const h = await harness({ adapters: {
    check: async () => ({ status: "latest", channel: "npm", currentVersion, latestVersion: "2.0.0" }),
    listVersions: async () => ({ supported: true, channel: "npm", currentVersion, versions: [{ version: "1.0.0", installable: true }] }),
    installVersion: async (target, version) => { installed.push({ target, version }); currentVersion = version; },
  } });
  await h.manager.check("codex-cli");
  await assert.rejects(h.manager.installVersion({ target: "codex-cli", version: "1.0.0", confirmed: true, allowDowngrade: true }), /版本目录/);
  await h.manager.listVersions("codex-cli");
  await assert.rejects(h.manager.installVersion({ target: "codex-cli", version: "1.0.0", confirmed: true, allowDowngrade: false }), /降级/);
  await assert.rejects(h.manager.installVersion({ target: "codex-cli", version: "0.9.0", confirmed: true, allowDowngrade: true }), /版本目录/);
  await h.manager.installVersion({ target: "codex-cli", version: "1.0.0", confirmed: true, allowDowngrade: true });
  await h.manager.close();
  assert.deepEqual(installed, [{ target: "codex-cli", version: "1.0.0" }]);
  assert.equal(h.manager.snapshot().installTask.status, "succeeded");
  assert.equal(h.manager.snapshot().policy.paused, true);
});

test("a second controller's persistent pin blocks installation before side effects", async () => {
  let calls = 0;
  const h = await harness({ installer: async () => { calls++; } });
  await h.manager.check("codex-cli");
  const disk = initialUpdatePolicy(); disk.targets["codex-cli"].pinnedVersion = "1.0.0";
  await h.store.write(disk);
  await h.manager.installCli({ version: "2.0.0", confirmed: true });
  await h.manager.close();
  assert.equal(calls, 0);
  assert.equal(h.manager.snapshot().installTask.status, "failed");
  assert.match(h.manager.snapshot().installTask.error, /磁盘策略/);
});

test("takeover requires scope confirmation and publishes only verified OS protection", async () => {
  let active = false, calls = 0;
  const h = await harness({ protection: {
    inspect: async () => ({ supported: true, active, scope: "all-store-apps", owned: true }),
    setEnabled: async (_target, enabled) => { calls++; active = enabled; return { supported: true, active, scope: "all-store-apps", owned: true }; },
  } });
  await assert.rejects(h.manager.setTakeover({ target: "codex-desktop", enabled: true, confirmed: true, acknowledgedScope: "single-app" }));
  assert.equal(calls, 0);
  await h.manager.setTakeover({ target: "codex-desktop", enabled: true, confirmed: true, acknowledgedScope: "all-store-apps" });
  assert.equal(h.manager.snapshot().targets[0].protection.active, true);
  assert.equal(h.persisted().targets["codex-desktop"].takeoverRequested, true);
  assert.equal(h.manager.snapshot().targets[2].takeoverRequested, false);
  await h.manager.close();
});

test("failed verification never records a successful takeover and external policies cannot be removed", async () => {
  let external = false, calls = 0;
  const h = await harness({ protection: {
    inspect: async () => ({ supported: true, active: external, owned: !external, scope: "workbuddy-cache" }),
    setEnabled: async () => { calls++; return { supported: true, active: false, reason: "ACL verification failed", scope: "workbuddy-cache" }; },
  } });
  await assert.rejects(h.manager.setTakeover({ target: "workbuddy", enabled: true, confirmed: true, acknowledgedScope: "workbuddy-cache" }), /verification/);
  assert.equal(h.manager.snapshot().targets[2].protection.active, false);
  assert.equal(h.manager.snapshot().targets[2].takeoverRequested, false);
  external = true;
  await assert.rejects(h.manager.setTakeover({ target: "workbuddy", enabled: false, confirmed: true, acknowledgedScope: "workbuddy-cache" }), /其他系统策略/);
  assert.equal(calls, 1);
  await h.manager.close();
});

test("an installer exit code alone cannot report success if the installed version differs", async () => {
  const h = await harness({ adapters: {
    listVersions: async () => ({ supported: true, currentVersion: "1.0.0", versions: [{ version: "2.0.0", installable: true }] }),
    installVersion: async () => {},
  } });
  await h.manager.listVersions("codex-cli");
  await h.manager.installVersion({ target: "codex-cli", version: "2.0.0", confirmed: true, allowDowngrade: false });
  await h.manager.close();
  assert.equal(h.manager.snapshot().installTask.status, "failed");
  assert.match(h.manager.snapshot().installTask.error, /版本与目标不一致/);
  const quick = await harness();
  await quick.manager.check("codex-cli");
  await quick.manager.installCli({ version: "2.0.0", confirmed: true });
  await quick.manager.close();
  assert.equal(quick.manager.snapshot().installTask.status, "failed");
  assert.match(quick.manager.snapshot().installTask.error, /版本与目标不一致/);
});

test("two controllers merge per-product changes under the policy transaction", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "heige-policy-merge-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  let queue = Promise.resolve();
  const withTransaction = (action) => { const next = queue.then(action); queue = next.catch(() => {}); return next; };
  const aStore = createUpdatePolicyStore(root, { withTransaction });
  const bStore = createUpdatePolicyStore(root, { withTransaction });
  await aStore.write(initialUpdatePolicy());
  const adapters = { check: async () => ({ status: "update-available", currentVersion: "1.0.0", latestVersion: "2.0.0" }) };
  const a = await createManagedUpdates({ store: aStore, adapters });
  const b = await createManagedUpdates({ store: bStore, adapters });
  await a.check("codex-cli"); await b.check("workbuddy");
  await Promise.all([
    a.setIgnored({ target: "codex-cli", version: "2.0.0", ignored: true }),
    b.setPinned({ target: "workbuddy", version: "1.0.0" }),
  ]);
  const actual = await aStore.read();
  assert.deepEqual(actual.targets["codex-cli"].ignoredVersions, ["2.0.0"]);
  assert.equal(actual.targets.workbuddy.pinnedVersion, "1.0.0");
  await a.close(); await b.close();
});

test("a failed policy write keeps automatic work paused until an explicit resume", async () => {
  const h = await harness({ paused: false });
  await h.manager.check("codex-cli");
  const write = h.store.write;
  h.store.write = async () => { throw new Error("disk busy"); };
  await assert.rejects(h.manager.setIgnored({ target: "codex-cli", version: "2.0.0", ignored: true }), /disk busy/);
  h.store.write = write;
  await h.manager.setPinned({ target: "codex-cli", version: "1.0.0" });
  assert.equal(h.persisted().paused, true);
  assert.equal(h.timers.size, 0);
  await h.manager.setPolicy({ paused: false });
  assert.equal(h.timers.size, 1);
  await h.manager.close();
});

test("a partially successful system operation is re-inspected even when its response fails", async () => {
  let active = false;
  const h = await harness({ protection: {
    inspect: async () => ({ supported: true, active, scope: "workbuddy-cache", owned: active }),
    setEnabled: async () => { active = true; throw new Error("connection lost after applying ACL"); },
  } });
  await assert.rejects(h.manager.setTakeover({ target: "workbuddy", enabled: true, confirmed: true, acknowledgedScope: "workbuddy-cache" }));
  assert.equal(h.manager.snapshot().targets[2].protection.active, true);
  assert.equal(h.manager.snapshot().targets[2].takeoverRequested, false);
  await h.manager.close();
});

test("local protection remains available when the remote version service fails", async () => {
  const h = await harness({ checker: () => { throw new Error("official feed unavailable"); }, protection: {
    inspect: async () => ({ supported: true, active: true, owned: true, scope: "workbuddy-cache" }),
  } });
  await h.manager.check("workbuddy");
  const state = h.manager.snapshot().targets[2];
  assert.equal(state.status, "error");
  assert.match(state.error, /feed unavailable/);
  assert.equal(state.protection.active, true);
  await h.manager.close();
});

test("download staging requires an advertised official version and never starts installation", async () => {
  const calls = [];
  const h = await harness({ adapters: {
    listVersions: async () => ({ supported: true, versions: [{ version: "2.0.0", downloadable: true, installable: false }] }),
    stageVersion: async (id, version) => {
      calls.push([id, version]);
      return { supported: true, versions: [{ version, installable: true }] };
    },
    installVersion: () => assert.fail("staging must not install"),
  } });
  await assert.rejects(h.manager.stageVersion({ target: "workbuddy", version: "2.0.0" }), /刷新版本目录/);
  await h.manager.listVersions("workbuddy");
  await assert.rejects(h.manager.stageVersion({ target: "workbuddy", version: "1.0.0" }), /刷新版本目录/);
  const result = await h.manager.stageVersion({ target: "workbuddy", version: "2.0.0" });
  assert.deepEqual(calls, [["workbuddy", "2.0.0"]]);
  assert.equal(result.targets[2].catalog.versions[0].installable, true);
  assert.equal(result.installTask, null);
  await h.manager.close();
});

test("closing drains an accepted import and refuses conflicting local mutations", async () => {
  const gate = deferred(); const started = deferred();
  const h = await harness({ adapters: {
    importInstaller: async () => { started.resolve(); await gate.promise; return { versions: [{ version: "1.0.0", installable: true }] }; },
  } });
  const imported = h.manager.importInstaller({ target: "workbuddy", path: "C:\\Downloads\\WorkBuddy.exe", version: "1.0.0" });
  await started.promise;
  await assert.rejects(h.manager.check("workbuddy"), /正在进行/);
  let closed = false;
  const closing = h.manager.close().then(() => { closed = true; });
  await Promise.resolve(); assert.equal(closed, false);
  gate.resolve(); await imported; await closing;
  assert.equal(h.manager.snapshot().targets[2].catalog.versions[0].installable, true);
});

for (const action of ["import", "stage"]) test(`${action} publishes observed local versions before a confirmed install`, async () => {
  let currentVersion = "1.0.0";
  const installs = [];
  const catalog = () => ({ supported: true, channel: "verified-local", currentVersion,
    latestVersion: "2.0.0", versions: [{ version: "2.0.0", installable: true }] });
  const h = await harness({ adapters: {
    readCurrentVersion: async () => currentVersion,
    listVersions: async () => ({ supported: true, versions: [{ version: "2.0.0", downloadable: true, installable: false }] }),
    importInstaller: async () => catalog(),
    stageVersion: async () => catalog(),
    installVersion: async (target, version) => { installs.push([target, version]); currentVersion = version; },
  } });
  try {
    if (action === "stage") await h.manager.listVersions("workbuddy");
    const result = action === "import"
      ? await h.manager.importInstaller({ target: "workbuddy", path: "C:\\Downloads\\WorkBuddy.exe", version: "2.0.0" })
      : await h.manager.stageVersion({ target: "workbuddy", version: "2.0.0" });
    const state = result.targets.find(({ id }) => id === "workbuddy");
    assert.equal(state.currentVersion, "1.0.0");
    assert.equal(state.latestVersion, "2.0.0");
    assert.equal(state.channel, "verified-local");
    assert.equal(result.installTask, null, "catalog publication alone must never install");
    await h.manager.installVersion({ target: "workbuddy", version: "2.0.0", confirmed: true });
    await h.manager.close();
    assert.deepEqual(installs, [["workbuddy", "2.0.0"]]);
    assert.equal(h.manager.snapshot().installTask.status, "succeeded");
  } finally { await h.manager.close(); }
});

test("pin and protection changes share the installation lock and recheck the current release", async () => {
  let currentVersion = "1.0.0";
  const scopes = [];
  const h = await harness({ withTransaction: async (scope, action) => { scopes.push(scope); return action(); },
    adapters: { readCurrentVersion: async () => currentVersion },
    protection: { inspect: async () => ({ supported: true, active: false, owned: true, scope: "workbuddy-cache" }),
      setEnabled: async () => ({ supported: true, active: true, owned: true, scope: "workbuddy-cache" }) },
  });
  await h.manager.check("workbuddy");
  scopes.length = 0;
  currentVersion = "2.0.0";
  await assert.rejects(h.manager.setPinned({ target: "workbuddy", version: "1.0.0" }), /当前版本已变化/);
  assert.equal(h.persisted().targets?.workbuddy?.pinnedVersion ?? null, null);
  await h.manager.setTakeover({ target: "workbuddy", enabled: true, confirmed: true, acknowledgedScope: "workbuddy-cache" });
  assert.deepEqual(scopes, ["installation", "installation", "protection"]);
  await h.manager.close();
});

test("a newly observed higher version cannot turn an upgrade into an unconfirmed downgrade", async () => {
  let calls = 0;
  const h = await harness({ adapters: {
    readCurrentVersion: async () => "3.0.0",
    listVersions: async () => ({ supported: true, currentVersion: "1.0.0", versions: [{ version: "2.0.0", installable: true }] }),
    installVersion: async () => { calls++; },
  } });
  await h.manager.listVersions("codex-cli");
  await h.manager.installVersion({ target: "codex-cli", version: "2.0.0", confirmed: true, allowDowngrade: false });
  await h.manager.close();
  assert.equal(calls, 0);
  assert.equal(h.manager.snapshot().installTask.status, "failed");
  assert.match(h.manager.snapshot().installTask.error, /操作会降级/);
});

test("a pending version check cannot publish stale protection after a takeover change", async () => {
  const gate = deferred(); const started = deferred(); let active = true;
  const h = await harness({ checker: async () => { started.resolve(); await gate.promise; return { status: "manual" }; }, protection: {
    inspect: async () => ({ supported: true, active, owned: true, scope: "workbuddy-cache" }),
    setEnabled: async (_target, enabled) => { active = enabled; return { supported: true, active, owned: true, scope: "workbuddy-cache" }; },
  } });
  const pending = h.manager.check("workbuddy"); await started.promise;
  await assert.rejects(h.manager.setTakeover({ target: "workbuddy", enabled: false, confirmed: true, acknowledgedScope: "workbuddy-cache" }), /版本检查正在进行/);
  gate.resolve(); await pending;
  await h.manager.setTakeover({ target: "workbuddy", enabled: false, confirmed: true, acknowledgedScope: "workbuddy-cache" });
  assert.equal(h.manager.snapshot().targets[2].protection.active, false);
  await h.manager.close();
});

test("an owned guard can restore its backup after the updated client is no longer recognized", async () => {
  let owned = true;
  const h = await harness({ protection: {
    inspect: async () => ({ supported: false, active: false, owned, scope: "workbuddy-cache", status: "recovery-needed" }),
    setEnabled: async (_target, enabled) => { assert.equal(enabled, false); owned = false; return { supported: false, active: false, owned, scope: "workbuddy-cache" }; },
  } });
  await assert.rejects(h.manager.setTakeover({ target: "workbuddy", enabled: true, confirmed: true, acknowledgedScope: "workbuddy-cache" }));
  const result = await h.manager.setTakeover({ target: "workbuddy", enabled: false, confirmed: true, acknowledgedScope: "workbuddy-cache" });
  assert.equal(result.targets[2].protection.owned, false);
  assert.equal(result.targets[2].takeoverRequested, false);
  await h.manager.close();
});

test("automatic policy I/O cannot slip a check into an accepted desktop installation", async () => {
  const reading = deferred(), readGate = deferred(), installing = deferred(), installGate = deferred();
  let currentVersion = "1.0.0";
  const h = await harness({ paused: false, adapters: {
    readCurrentVersion: async () => currentVersion,
    listVersions: async () => ({ supported: true, currentVersion, versions: [{ version: "2.0.0", installable: true }] }),
    installVersion: async () => { installing.resolve(); await installGate.promise; currentVersion = "2.0.0"; },
  } });
  await h.manager.listVersions("workbuddy");
  const read = h.store.read;
  h.store.read = async () => { reading.resolve(); await readGate.promise; return read(); };
  const automatic = h.manager.check("workbuddy", { automatic: true });
  await reading.promise;
  await h.manager.installVersion({ target: "workbuddy", version: "2.0.0", confirmed: true, allowDowngrade: false });
  readGate.resolve(); await installing.promise; await automatic;
  assert.equal(h.checks.length, 0);
  assert.equal(h.manager.snapshot().installTask.status, "running");
  installGate.resolve(); await h.manager.close();
  assert.equal(h.manager.snapshot().installTask.status, "succeeded");
});

test("parallel target checks serialize their protection probes without colliding on the shared lease", async () => {
  const gate = deferred(), started = deferred(); let active = 0, maximum = 0;
  const h = await harness({ withTransaction: async (scope, action) => {
    if (scope === "protection") {
      if (active) throw new Error("LOCK_BUSY");
      active++; maximum = Math.max(maximum, active);
      try { return await action(); } finally { active--; }
    }
    return action();
  }, protection: { inspect: async () => { started.resolve(); await gate.promise; return { supported: true, active: true, owned: true }; } } });
  const pending = Promise.all(["codex-desktop", "codex-cli", "workbuddy"].map((id) => h.manager.check(id)));
  await started.promise; gate.resolve(); await pending;
  assert.equal(maximum, 1);
  assert.equal(h.manager.snapshot().targets.every((target) => target.protection.active === true), true);
  await h.manager.close();
});

test("status rereads local system protection after restart without contacting version feeds", async () => {
  let inspections = 0;
  const h = await harness({ checker: () => assert.fail("status must remain independent of update feeds"), protection: {
    inspect: async (id) => { inspections++; return { supported: id !== "codex-cli", active: id === "workbuddy", owned: id === "workbuddy", scope: "workbuddy-cache" }; },
  } });
  assert.equal(h.manager.snapshot().targets[2].protection, undefined);
  const result = await h.manager.status();
  assert.equal(result.targets[2].protection.active, true);
  assert.equal(result.targets[2].takeoverRequested, false);
  assert.equal(inspections, 3);
  await h.manager.close();
  assert.equal((await h.manager.status()).targets[2].protection.active, true);
  assert.equal(inspections, 3);
});
