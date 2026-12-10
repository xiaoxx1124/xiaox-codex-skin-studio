import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateAdapters, normalizeWorkBuddyRelease } from "../src/update-adapters.mjs";

test("npm adapter reads local metadata and uses an exact official registry endpoint", async () => {
  const calls = [];
  const adapter = createUpdateAdapters({ findNpm: async () => "C:/Node/npm-cli.js", run: async (file, args, options) => {
    calls.push({ file, args, options }); return { stdout: JSON.stringify({ dependencies: { "@openai/codex": { version: "1.0.0" } } }) };
  }, fetchImpl: async (url, options) => {
    assert.equal(String(url), "https://registry.npmjs.org/@openai%2fcodex/latest"); assert.equal(options.redirect, "error");
    return new Response(JSON.stringify({ name: "@openai/codex", version: "2.0.0" }));
  } });
  const result = await adapter.check("codex-cli");
  assert.equal(result.status, "update-available"); assert.equal(result.channel, "npm");
  assert.equal(calls[0].options.shell, false);
  await assert.rejects(adapter.installCli("2.0.0 & bad"), /版本无效/);
});

test("non-npm installations never become an automatic npm install offer", async () => {
  const adapter = createUpdateAdapters({ findNpm: async () => { throw new Error("absent"); }, fetchImpl: async () => new Response(JSON.stringify({ name: "@openai/codex", version: "2.0.0" })) });
  const result = await adapter.check("codex-cli");
  assert.equal(result.channel, "unknown"); assert.equal(result.status, "manual");
});

test("registry metadata cannot substitute another package", async () => {
  const adapter = createUpdateAdapters({ findNpm: async () => { throw new Error("absent"); }, fetchImpl: async () => new Response(JSON.stringify({ name: "malicious", version: "2.0.0" })) });
  await assert.rejects(adapter.check("codex-cli"), /无效版本/);
});

test("WorkBuddy uses its actual product version and the updater's fixed official feed", async () => {
  const requests = [];
  const adapter = createUpdateAdapters({ platform: "win32", arch: "x64",
    resolveApp: async () => ({ source: "user", executablePath: "C:/Programs/WorkBuddy/WorkBuddy.exe" }),
    readWorkBuddyVersion: async () => "5.11.3",
    readWorkBuddyLayout: async () => "win32-x64-user",
    readAppVersion: async () => { throw new Error("Electron binary version must not be used"); },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(JSON.stringify({ productVersion: "5.12.0.43806934", url: "https://untrusted.invalid/not-an-install-command.exe", sha256hash: "a".repeat(64) }));
    },
  });
  const checked = await adapter.check("workbuddy");
  assert.equal(checked.currentVersion, "5.11.3");
  assert.equal(checked.latestVersion, "5.12.0");
  assert.equal(checked.status, "update-available");
  assert.equal(requests[0].url, "https://www.workbuddy.cn/v2/update?platform=workbuddy-win32-x64-user&version=5.11.3");
  assert.equal(requests[0].options.redirect, "error");
  const catalog = await adapter.listVersions("workbuddy");
  assert.equal(catalog.versions[0].version, "5.12.0");
  assert.equal(catalog.versions[0].installable, false);
  assert.equal(JSON.stringify(catalog).includes("untrusted.invalid"), false);
  await assert.rejects(adapter.installVersion("workbuddy", "5.12.0"), /导入/);
});

test("WorkBuddy HTTP 204 means the installed product version is current", async () => {
  const adapter = createUpdateAdapters({ platform: "win32", arch: "x64",
    resolveApp: async () => ({ source: "user" }), readWorkBuddyVersion: async () => "5.11.3",
    readWorkBuddyLayout: async () => "win32-x64-user",
    fetchImpl: async () => new Response(null, { status: 204 }),
  });
  const result = await adapter.check("workbuddy");
  assert.equal(result.status, "latest");
  assert.equal(result.latestVersion, "5.11.3");
});

test("unknown WorkBuddy install layouts do not invent a platform feed", async () => {
  const adapter = createUpdateAdapters({ platform: "win32", arch: "x64",
    resolveApp: async () => ({ source: "user" }), readWorkBuddyVersion: async () => "5.11.3",
    readWorkBuddyLayout: async () => null,
    fetchImpl: async () => { throw new Error("must not call an unverified layout feed"); },
  });
  assert.equal((await adapter.check("workbuddy")).status, "manual");
});

test("official WorkBuddy builds normalize to product versions while download provenance stays backend-only", () => {
  const valid = { productVersion: "5.11.3.43806934", url: "https://download.codebuddy.cn/workbuddy/saas/win32-x64-user/WorkBuddy-win32-x64-user-5.11.3.43806934-ecace0f7.exe", sha256hash: "a".repeat(64) };
  assert.equal(normalizeWorkBuddyRelease(valid).version, "5.11.3");
  assert.deepEqual(normalizeWorkBuddyRelease(valid).artifact, { url: valid.url, sha256: valid.sha256hash, productVersion: valid.productVersion });
  for (const overrides of [{ url: valid.url.replace("download.codebuddy.cn", "download.codebuddy.cn.evil.invalid") }, { url: valid.url + "?redirect=evil" }, { url: valid.url.replace("win32-x64-user-5.11.3.43806934", "win32-x64-user-5.12.0.43806934") }, { sha256hash: "abc" }]) assert.equal(normalizeWorkBuddyRelease({ ...valid, ...overrides }).artifact, undefined);
  for (const version of ["05.11.3.43806934", "5.11.3.bad", "5.11.3.9007199254740992", "5.11.3-preview"]) assert.throws(() => normalizeWorkBuddyRelease({ ...valid, productVersion: version }), /产品版本/);
});

test("local current-version reads do not depend on any update feed", async () => {
  const adapter = createUpdateAdapters({ platform: "win32", arch: "x64", findNpm: async () => "C:/Node/npm-cli.js",
    run: async () => ({ stdout: JSON.stringify({ dependencies: { "@openai/codex": { version: "1.0.0" } } }) }),
    resolveApp: async () => ({ source: "user" }), readAppVersion: async () => "26.1111.2228.0",
    readWorkBuddyVersion: async () => "5.11.3", readWorkBuddyLayout: async () => "win32-x64-user",
    fetchImpl: async () => { throw new Error("local-only reads must not contact official sources"); },
  });
  assert.equal(await adapter.readCurrentVersion("codex-cli"), "1.0.0");
  assert.equal(await adapter.readCurrentVersion("codex-desktop"), "26.1111.2228.0");
  assert.equal(await adapter.readCurrentVersion("workbuddy"), "5.11.3");
  await assert.rejects(adapter.readCurrentVersion("other"), /目标无效/);
});

test("desktop installation only uses authenticated local archive selections", async () => {
  const imported = [];
  const installed = [];
  const adapter = createUpdateAdapters({ platform: "win32", arch: "x64",
    resolveApp: async () => ({ source: "store" }), readAppVersion: async () => "26.1111.2228.0",
    artifactStore: {
      list: async () => imported.map((entry) => ({ version: entry.version, installable: true, channel: "local-official" })),
      importInstaller: async (id, entry) => { imported.push({ id, ...entry }); },
      install: async (id, version) => { installed.push({ id, version }); },
    },
    fetchImpl: async () => { throw new Error("Codex catalog must not use unverified network feeds"); },
  });
  await assert.rejects(adapter.installVersion("codex-desktop", "26.1000.1.0"), /导入/);
  const catalog = await adapter.importInstaller("codex-desktop", { path: "C:\\official.msix", version: "26.1000.1.0" });
  assert.equal(catalog.canImport, true);
  assert.equal(catalog.currentVersion, "26.1111.2228.0");
  assert.equal(catalog.versions[0].installable, true);
  await adapter.installVersion("codex-desktop", "26.1000.1.0");
  assert.deepEqual(installed, [{ id: "codex-desktop", version: "26.1000.1.0" }]);
  await assert.rejects(adapter.installVersion("codex-desktop", "26.1000.2.0"), /导入/);
});
