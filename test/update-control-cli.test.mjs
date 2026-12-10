import test from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { ensurePrivateUpdateRoot, runUpdateControl } from "../src/update-control-cli.mjs";

const tick = async () => { for (let index = 0; index < 25; index++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const snapshot = () => ({
  policy: { paused: true, intervalMinutes: 60 },
  targets: [
    { id: "codex-desktop", currentVersion: "26.1111.2228.0", latestVersion: null },
    { id: "codex-cli", currentVersion: "1.0.0", latestVersion: "2.0.0" },
    { id: "workbuddy", currentVersion: "5.11.3", latestVersion: "5.11.4" },
  ],
  installTask: null,
});

function harness({ request: onRequest, close: onClose, ensure: onEnsure } = {}) {
  const requests = [], events = [], output = [];
  const current = snapshot();
  const options = {
    paths: { stateRoot: resolve(".cli-test-state") },
    write: (value) => output.push(value),
    ensureState: async (paths) => { events.push("ensure"); await onEnsure?.(paths); },
    createServices: async (options) => {
      events.push("create");
      return {
        request: async (input) => {
          requests.push(input); events.push(input.action);
          return await onRequest?.(input, current, options) || structuredClone(current);
        },
        close: async () => { events.push("close"); await onClose?.(current); },
      };
    },
  };
  return { options, requests, events, output, current };
}

test("help and an empty invocation do not initialize directories or services", async () => {
  for (const argv of [[], ["help"], ["--help"], ["-h"]]) {
    const h = harness({ ensure: () => assert.fail("help initialized state") });
    assert.equal(await runUpdateControl(argv, h.options), 0);
    assert.deepEqual(h.events, []);
    assert.match(h.output[0], /install <target>.*--confirm/);
    assert.match(h.output[0], /全部 Microsoft Store 应用/);
  }
});

test("unknown, incomplete and unconfirmed commands fail before creating state", async () => {
  const invalid = [
    ["unknown"], ["__proto__"], ["status", "codex-cli"], ["check", "unknown"], ["check", "codex-cli", "--shell"],
    ["install", "codex-cli", "--version", "2.0.0"],
    ["install", "codex-cli", "--version", "2.0.0", "--confirm", "--confirm"],
    ["install", "codex-cli", "--version", "2.0.0", "--confirm", "--force"],
    ["install", "codex-cli", "--version", "--confirm"],
    ["stage", "workbuddy"], ["stage", "workbuddy", "--version", "5.11.4", "--confirm"],
    ["pin", "codex-cli", "2.0.0"], ["ignore", "codex-cli", "2.0.0;whoami"],
    ["takeover", "workbuddy", "--enable", "--confirm"],
    ["takeover", "workbuddy", "--enable", "--acknowledge-scope", "workbuddy-cache"],
    ["takeover", "workbuddy", "--enable", "--disable", "--confirm", "--acknowledge-scope", "workbuddy-cache"],
    ["takeover", "workbuddy", "--enable", "--confirm", "--acknowledge-scope", "arbitrary"],
    ["import", "codex-cli", "C:\\Downloads\\Codex.msix", "--version", "1.0.0"],
    ["import", "codex-desktop", "Codex.msix", "--version", "26.1111.2228.0"],
    ["import", "codex-desktop", "C:\\Downloads\\Codex.exe", "--version", "26.1111.2228.0"],
    ["status", "--state-directory", "C:\\other"], ["check", "codex-cli\n"],
  ];
  for (const argv of invalid) {
    const h = harness({ ensure: () => assert.fail("invalid command initialized state") });
    assert.equal(await runUpdateControl(argv, h.options), 2, argv.join(" "));
    assert.deepEqual(h.events, [], argv.join(" "));
    assert.equal(JSON.parse(h.output[0]).ok, false);
  }
});

test("read commands and reversible version policy commands map to the exact service actions", async () => {
  const cases = [
    { argv: ["status"], request: { action: "update-status", params: {} } },
    { argv: ["check", "workbuddy"], request: { action: "update-check", params: { target: "workbuddy" } } },
    { argv: ["versions", "codex-cli"], request: { action: "update-versions", params: { target: "codex-cli" } } },
    { argv: ["unignore", "codex-cli", "2.0.0"], request: { action: "update-ignore", params: { target: "codex-cli", version: "2.0.0", ignored: false } } },
    { argv: ["unpin", "workbuddy"], request: { action: "update-pin", params: { target: "workbuddy", version: null } } },
  ];
  for (const item of cases) {
    const h = harness();
    assert.equal(await runUpdateControl(item.argv, h.options), 0);
    assert.deepEqual(h.requests, [item.request]);
    assert.equal(h.events.at(-1), "close");
    assert.equal(JSON.parse(h.output[0]).policy.paused, true);
  }
});

test("ignore validates the checked release or loads the historical catalog first", async () => {
  const latest = harness();
  assert.equal(await runUpdateControl(["ignore", "codex-cli", "2.0.0"], latest.options), 0);
  assert.deepEqual(latest.requests.map((input) => input.action), ["update-check", "update-ignore"]);
  assert.deepEqual(latest.requests.at(-1).params, { target: "codex-cli", version: "2.0.0", ignored: true });
  const historical = harness();
  assert.equal(await runUpdateControl(["ignore", "codex-cli", "0.9.0"], historical.options), 0);
  assert.deepEqual(historical.requests.map((input) => input.action), ["update-check", "update-versions", "update-ignore"]);
});

test("pin checks the installed version and refuses to invent an unknown version", async () => {
  for (const argv of [["pin", "workbuddy"], ["pin", "workbuddy", "--current"]]) {
    const h = harness();
    assert.equal(await runUpdateControl(argv, h.options), 0);
    assert.deepEqual(h.requests, [
      { action: "update-check", params: { target: "workbuddy" } },
      { action: "update-pin", params: { target: "workbuddy", version: "5.11.3" } },
    ]);
  }
  const missing = harness({ request: (_input, current) => { current.targets[2].currentVersion = null; } });
  assert.equal(await runUpdateControl(["pin", "workbuddy"], missing.options), 1);
  assert.equal(missing.requests.some((input) => input.action === "update-pin"), false);
  assert.match(JSON.parse(missing.output[0]).error, /无法确认当前版本/);
  assert.equal(missing.events.at(-1), "close");
});

test("takeover passes the explicit scope acknowledgement and import never installs", async () => {
  const takeover = harness();
  assert.equal(await runUpdateControl(["takeover", "codex-desktop", "--enable", "--confirm", "--acknowledge-scope", "all-store-apps"], takeover.options), 0);
  assert.deepEqual(takeover.requests, [{ action: "update-takeover", params: { target: "codex-desktop", enabled: true, confirmed: true, acknowledgedScope: "all-store-apps" } }]);
  const disable = harness();
  assert.equal(await runUpdateControl(["takeover", "workbuddy", "--disable", "--confirm", "--acknowledge-scope", "workbuddy-cache"], disable.options), 0);
  assert.deepEqual(disable.requests[0].params, { target: "workbuddy", enabled: false, confirmed: true, acknowledgedScope: "workbuddy-cache" });
  const imported = harness();
  assert.equal(await runUpdateControl(["import", "workbuddy", "C:\\Downloads\\WorkBuddy official.exe", "--version", "5.11.2"], imported.options), 0);
  assert.deepEqual(imported.requests, [{ action: "update-import", params: { target: "workbuddy", path: "C:\\Downloads\\WorkBuddy official.exe", version: "5.11.2" } }]);
});

test("stage refreshes the official catalog and archives the selected release without installing", async () => {
  const h = harness();
  assert.equal(await runUpdateControl(["stage", "workbuddy", "--version", "5.11.4"], h.options), 0);
  assert.deepEqual(h.requests, [
    { action: "update-check", params: { target: "workbuddy" } },
    { action: "update-versions", params: { target: "workbuddy" } },
    { action: "update-stage", params: { target: "workbuddy", version: "5.11.4" } },
  ]);
  assert.equal(h.events.at(-1), "close");
  assert.equal(JSON.parse(h.output[0]).installTask, null);
  assert.equal(h.current.targets[2].currentVersion, "5.11.3");
});

test("install waits for the transaction after close and verifies the final result", async () => {
  const gate = deferred();
  const h = harness({
    request: (input, current) => {
      if (input.action === "update-install") current.installTask = { target: input.params.target, version: input.params.version, status: "running" };
    },
    close: async (current) => { await gate.promise; current.installTask.status = "succeeded"; },
  });
  const running = runUpdateControl(["install", "codex-desktop", "--version", "26.1101.1000.0", "--confirm", "--allow-downgrade"], h.options);
  await tick();
  assert.deepEqual(h.requests.map((input) => input.action), ["update-check", "update-versions", "update-install"]);
  assert.deepEqual(h.requests[2].params, { target: "codex-desktop", version: "26.1101.1000.0", confirmed: true, allowDowngrade: true });
  assert.deepEqual(h.output, []);
  gate.resolve();
  assert.equal(await running, 0);
  assert.deepEqual(h.events.slice(-2), ["close", "update-status"]);
  assert.equal(JSON.parse(h.output[0]).installTask.status, "succeeded");
});

test("an asynchronous installation failure or an unconfirmed final state returns nonzero", async () => {
  for (const status of ["failed", "running", null]) {
    const h = harness({
      request: (input, current) => {
        if (input.action === "update-install") current.installTask = { target: input.params.target, version: input.params.version, status: "running" };
      },
      close: (current) => { current.installTask = status === null ? null : { ...current.installTask, status, error: "installer exited unsuccessfully" }; },
    });
    assert.equal(await runUpdateControl(["install", "codex-cli", "--version", "2.0.0", "--confirm"], h.options), 1);
    assert.equal(h.requests[2].params.allowDowngrade, false);
    const result = JSON.parse(h.output[0]);
    if (status === "failed") assert.equal(result.installTask.status, "failed");
    else assert.match(result.error, /不能报告安装成功/);
  }
});

test("service errors are reported only after service cleanup and privacy failures prevent startup", async () => {
  const broken = harness({ request: () => { throw new Error("客户端仍在运行"); } });
  assert.equal(await runUpdateControl(["check", "codex-desktop"], broken.options), 1);
  assert.equal(broken.events.at(-1), "close");
  assert.match(JSON.parse(broken.output[0]).error, /客户端仍在运行/);
  const privacy = harness({ ensure: () => { throw new Error("ACL verification failed"); } });
  assert.equal(await runUpdateControl(["status"], privacy.options), 1);
  assert.deepEqual(privacy.events, ["ensure"]);
  assert.match(JSON.parse(privacy.output[0]).error, /ACL verification failed/);
});

test("the default state belongs to Codex even when operating on WorkBuddy", async () => {
  const h = harness();
  delete h.options.paths;
  h.options.platform = "win32";
  h.options.home = resolve(".cli-test-home");
  h.options.env = { APPDATA: resolve(".cli-test-roaming") };
  let observed;
  h.options.ensureState = async (paths) => { observed = paths; };
  assert.equal(await runUpdateControl(["check", "workbuddy"], h.options), 0);
  assert.equal(observed.stateRoot, resolve(".cli-test-roaming", "HeiGeCodexSkinStudio"));
});

function virtualRoot({ exists = false, linked, canonical = true } = {}) {
  const root = resolve(".virtual-update-root");
  const nodes = new Map();
  let ancestor = dirname(root);
  while (true) {
    nodes.set(ancestor, { directory: true });
    if (dirname(ancestor) === ancestor) break;
    ancestor = dirname(ancestor);
  }
  if (exists) nodes.set(root, { directory: true });
  if (linked) nodes.set(linked === "root" ? root : dirname(root), { directory: true, symbolic: true });
  const events = [];
  const fs = {
    async lstat(path) {
      const node = nodes.get(path);
      if (!node) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return { isDirectory: () => node.directory, isSymbolicLink: () => node.symbolic === true, uid: 1000, mode: 0o700 };
    },
    async mkdir(path, options) { events.push(["mkdir", path, options.mode]); nodes.set(path, { directory: true }); },
    async realpath(path) { return canonical ? path : resolve(".different-update-root"); },
  };
  return { root, fs, events };
}

test("new Windows state uses private creation plus ACL protection and verification", async () => {
  const h = virtualRoot();
  const acl = [];
  await ensurePrivateUpdateRoot({ stateRoot: h.root }, { platform: "win32", fs: h.fs, security: {
    protectDirectory: async (path) => acl.push(["protect", path]),
    verifyDirectory: async (path) => acl.push(["verify", path]),
  } });
  assert.deepEqual(h.events, [["mkdir", h.root, 0o700]]);
  assert.deepEqual(acl, [["protect", h.root], ["verify", h.root], ["verify", h.root]]);
});

test("existing Windows state is verified without replacing its ACL and failures propagate", async () => {
  const h = virtualRoot({ exists: true });
  let protections = 0;
  await assert.rejects(ensurePrivateUpdateRoot({ stateRoot: h.root }, { platform: "win32", fs: h.fs, security: {
    protectDirectory: async () => { protections++; },
    verifyDirectory: async () => { throw new Error("private path ACL is not exact current-user only"); },
  } }), /ACL/);
  assert.equal(protections, 0);
  assert.deepEqual(h.events, []);
});

test("state initialization rejects links and noncanonical roots before using their contents", async () => {
  for (const linked of ["root", "ancestor"]) {
    const h = virtualRoot({ exists: true, linked });
    await assert.rejects(ensurePrivateUpdateRoot({ stateRoot: h.root }, { platform: "win32", fs: h.fs, security: {
      protectDirectory: () => assert.fail("protected a link"), verifyDirectory: () => assert.fail("accepted a link"),
    } }), /链接/);
    assert.deepEqual(h.events, []);
  }
  const other = virtualRoot({ exists: true, canonical: false });
  await assert.rejects(ensurePrivateUpdateRoot({ stateRoot: other.root }, { platform: "win32", fs: other.fs, security: {
    protectDirectory: () => assert.fail("protected a redirected root"), verifyDirectory: () => assert.fail("accepted a redirected root"),
  } }), /规范/);
});
