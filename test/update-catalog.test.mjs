import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdateAdapters } from "../src/update-adapters.mjs";
import { normalizeNpmArtifact, normalizeNpmCatalog } from "../src/update-catalog.mjs";

const packageBytes = (byte = 1) => Buffer.alloc(512, byte);
const integrity = (byte = 1) => "sha512-" + createHash("sha512").update(packageBytes(byte)).digest("base64");
const artifact = (version, overrides = {}) => ({
  name: "@openai/codex", version,
  dist: { tarball: `https://registry.npmjs.org/@openai/codex/-/codex-${version}.tgz`, integrity: integrity() },
  ...overrides,
});
const packument = () => ({
  name: "@openai/codex", "dist-tags": { latest: "2.1.0" },
  versions: { "1.0.0": artifact("1.0.0"), "2.1.0": artifact("2.1.0"), "2.0.0": artifact("2.0.0"), "3.0.0-beta.1": {} },
  time: { "1.0.0": "2025-01-02T03:04:05.000Z" },
});

function fixture({ localVersion = "2.0.0", exactMetadata = artifact, catalog = packument(), stateRoot, downloadBytes = packageBytes() } = {}) {
  const calls = [];
  const requests = [];
  const adapter = createUpdateAdapters({
    platform: "darwin", resolveApp: async () => { throw new Error("no fixture desktop"); },
    stateRoot,
    findNpm: async () => "C:/Node/npm-cli.js",
    run: async (file, args, options) => {
      calls.push({ file, args, options });
      return { stdout: JSON.stringify({ dependencies: localVersion ? { "@openai/codex": { version: localVersion } } : {} }) };
    },
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      assert.equal(options.redirect, "error");
      if (String(url) === "https://registry.npmjs.org/@openai%2fcodex") return new Response(JSON.stringify(catalog));
      if (String(url).endsWith(".tgz")) return new Response(downloadBytes);
      const version = String(url).split("/").pop();
      return new Response(JSON.stringify(exactMetadata(version)));
    },
  });
  return { adapter, calls, requests };
}

test("official CLI catalog lists historical stable releases in numeric descending order", async () => {
  const { adapter, requests } = fixture();
  const result = await adapter.listVersions("codex-cli");
  assert.equal(result.supported, true);
  assert.equal(result.currentVersion, "2.0.0");
  assert.equal(result.latestVersion, "2.1.0");
  assert.equal(result.channel, "npm");
  assert.deepEqual(result.versions.map((item) => item.version), ["2.1.0", "2.0.0", "1.0.0"]);
  assert.equal(result.versions[2].publishedAt, "2025-01-02T03:04:05.000Z");
  assert.ok(result.versions.every((item) => item.installable));
  assert.equal(requests[0].options.headers.Accept, "application/vnd.npm.install-v1+json");
  assert.equal(JSON.stringify(result).includes("tarball"), false);
});

test("a catalog-authenticated historical release is installed from verified local bytes for downgrade", async (t) => {
  const stateRoot = await realpath(await mkdtemp(join(tmpdir(), "heige-npm-download-")));
  t.after(() => rm(stateRoot, { recursive: true, force: true }));
  const { adapter, calls, requests } = fixture({ stateRoot });
  await adapter.listVersions("codex-cli");
  await adapter.installVersion("codex-cli", "1.0.0");
  const installation = calls.find((call) => call.args.includes("install"));
  const packagePath = installation.args.find((arg) => arg.endsWith(".tgz"));
  assert.ok(packagePath.startsWith(join(stateRoot, "update-downloads", "codex-cli")));
  assert.deepEqual(await readFile(packagePath), packageBytes());
  assert.equal(installation.args.some((arg) => arg.startsWith("@openai/codex@")), false);
  assert.ok(installation.args.includes("--registry=https://registry.npmjs.org"));
  assert.ok(installation.args.includes("--@openai:registry=https://registry.npmjs.org"));
  assert.ok(installation.args.includes("--ignore-scripts"));
  assert.equal(installation.options.shell, false);
  assert.equal(installation.options.windowsHide, true);
  assert.equal(requests[1].url, "https://registry.npmjs.org/@openai%2fcodex/1.0.0");
  assert.equal(requests[2].url, "https://registry.npmjs.org/@openai/codex/-/codex-1.0.0.tgz");
});

test("a tarball digest replacement is rejected even when metadata still matches the catalog", async (t) => {
  const stateRoot = await realpath(await mkdtemp(join(tmpdir(), "heige-npm-replacement-")));
  t.after(() => rm(stateRoot, { recursive: true, force: true }));
  const { adapter, calls } = fixture({ stateRoot, downloadBytes: packageBytes(2) });
  await adapter.listVersions("codex-cli");
  await assert.rejects(adapter.installVersion("codex-cli", "1.0.0"), /摘要不匹配/);
  assert.equal(calls.some((call) => call.args.includes("install")), false);
});

test("legacy CLI install entry also uses verified bytes and cannot bypass the catalog", async (t) => {
  const stateRoot = await realpath(await mkdtemp(join(tmpdir(), "heige-npm-compat-")));
  t.after(() => rm(stateRoot, { recursive: true, force: true }));
  const { adapter, calls } = fixture({ stateRoot });
  await adapter.installCli("1.0.0");
  const installation = calls.find((call) => call.args.includes("install"));
  assert.ok(installation.args.some((arg) => arg.startsWith(stateRoot) && arg.endsWith(".tgz")));
  assert.equal(installation.args.some((arg) => arg.startsWith("@openai/codex@")), false);
  assert.ok(installation.args.includes("--@openai:registry=https://registry.npmjs.org"));
});

test("version installation rejects unlisted versions and canonicalization tricks before invoking npm", async () => {
  const { adapter, calls } = fixture();
  await assert.rejects(adapter.installVersion("codex-cli", "1.0.0"), /目录/);
  assert.equal(calls.length, 0);
  await adapter.listVersions("codex-cli");
  const count = calls.length;
  await assert.rejects(adapter.installVersion("codex-cli", "9.0.0"), /目录/);
  for (const version of ["01.0.0", "1.0.0 --force", "1.0.0;bad", "1.0.0-beta.1", "9007199254740992.0.0"]) {
    await assert.rejects(adapter.installVersion("codex-cli", version), /版本无效/);
  }
  assert.equal(calls.length, count);
});

test("changed artifact integrity is rejected before starting a package transaction", async () => {
  const { adapter, calls } = fixture({ exactMetadata: (version) => artifact(version, {
    dist: { tarball: `https://registry.npmjs.org/@openai/codex/-/codex-${version}.tgz`, integrity: integrity(2) },
  }) });
  await adapter.listVersions("codex-cli");
  await assert.rejects(adapter.installVersion("codex-cli", "1.0.0"), /摘要.*不一致/);
  assert.equal(calls.some((call) => call.args.includes("install")), false);
});

test("non-npm installations may browse but cannot be switched to the npm channel", async () => {
  const { adapter, calls } = fixture({ localVersion: null });
  const result = await adapter.listVersions("codex-cli");
  assert.equal(result.supported, true);
  assert.equal(result.channel, "unknown");
  assert.ok(result.versions.every((item) => !item.installable));
  await assert.rejects(adapter.installVersion("codex-cli", "1.0.0"), /安装渠道/);
  assert.equal(calls.some((call) => call.args.includes("install")), false);
});

test("desktop products report unavailable historical artifacts instead of fabricated choices", async () => {
  const { adapter, calls, requests } = fixture();
  for (const id of ["codex-desktop", "workbuddy"]) {
    const result = await adapter.listVersions(id);
    assert.equal(result.supported, false);
    assert.deepEqual(result.versions, []);
    assert.match(result.reason, /安装包/);
    await assert.rejects(adapter.installVersion(id, "1.0.0"), /签名安装包/);
  }
  await assert.rejects(adapter.listVersions("other"), /目标无效/);
  assert.equal(calls.length, 0);
  assert.equal(requests.length, 0);
});

test("catalog rejects package substitution, untrusted URLs, missing or malformed integrity", () => {
  assert.throws(() => normalizeNpmCatalog({ ...packument(), name: "other" }), /目录/);
  assert.throws(() => normalizeNpmArtifact(artifact("1.0.0", { name: "other" }), "1.0.0"), /无效包/);
  assert.throws(() => normalizeNpmArtifact(artifact("1.0.0", { version: "2.0.0" }), "1.0.0"), /无效包/);
  for (const tarball of [
    "https://registry.npmjs.org.evil.invalid/@openai/codex/-/codex-1.0.0.tgz",
    "http://registry.npmjs.org/@openai/codex/-/codex-1.0.0.tgz",
    "https://registry.npmjs.org/@openai/other/-/other-1.0.0.tgz",
    "https://registry.npmjs.org/@openai/codex/-/codex-1.0.0.tgz?redirect=evil",
  ]) assert.throws(() => normalizeNpmArtifact(artifact("1.0.0", { dist: { tarball, integrity: integrity() } }), "1.0.0"), /地址/);
  for (const digest of [undefined, "sha1-abc", "sha512-Zm9v", "sha512-" + "a".repeat(86) + "=="]) {
    assert.throws(() => normalizeNpmArtifact(artifact("1.0.0", { dist: { tarball: artifact("1.0.0").dist.tarball, integrity: digest } }), "1.0.0"), /摘要/);
  }
  assert.throws(() => normalizeNpmCatalog({ ...packument(), "dist-tags": { latest: "3.0.0" } }), /最新稳定/);
});

test("failed directory refresh invalidates previously authenticated install selections", async () => {
  // The injected fetch reads the changed packument on the second request.
  const mutableCatalog = packument();
  const changed = fixture({ catalog: mutableCatalog });
  await changed.adapter.listVersions("codex-cli");
  mutableCatalog.name = "other";
  await assert.rejects(changed.adapter.listVersions("codex-cli"), /目录/);
  await assert.rejects(changed.adapter.installVersion("codex-cli", "1.0.0"), /目录/);
  assert.equal(changed.calls.some((call) => call.args.includes("install")), false);
});
