import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdateAdapters } from "../src/update-adapters.mjs";

async function fixture(t, { wrongHash = false, wrongPublisher = false } = {}) {
  const stateRoot = await realpath(await mkdtemp(join(tmpdir(), "heige-workbuddy-stage-")));
  t.after(() => rm(stateRoot, { recursive: true, force: true }));
  const bytes = Buffer.from("mock official WorkBuddy installer; signature verification is isolated");
  const release = { productVersion: "5.12.0.43806934", url: "https://download.codebuddy.cn/workbuddy/saas/win32-x64-user/WorkBuddy-win32-x64-user-5.12.0.43806934-ecace0f7.exe", sha256hash: createHash("sha256").update(bytes).digest("hex") };
  const requests = [], inspections = [];
  let rejectFeed = false;
  const adapter = createUpdateAdapters({ platform: "win32", arch: "x64", stateRoot,
    resolveApp: async () => ({ source: "user", executablePath: "C:\\Programs\\WorkBuddy\\WorkBuddy.exe" }),
    readWorkBuddyVersion: async () => "5.11.3", readWorkBuddyLayout: async () => "win32-x64-user",
    run: async (_file, args) => {
      const input = JSON.parse(Buffer.from(args.at(-1), "base64").toString("utf8"));
      inspections.push(input);
      return { stdout: JSON.stringify({ schemaVersion: 1, target: input.target, version: input.version, productVersion: input.productVersion ?? input.version,
        signatureStatus: "Valid", packageName: "WorkBuddy", publisher: wrongPublisher ? "unexpected publisher" : "Tencent Technology (Shenzhen) Company Limited",
      }) };
    },
    fetchImpl: async (url, options) => {
      requests.push(String(url));
      assert.equal(options.redirect, "error");
      if (String(url) === release.url) return new Response(wrongHash ? Buffer.from("tampered bytes") : bytes);
      assert.match(String(url), /^https:\/\/www\.workbuddy\.cn\/v2\/update\?platform=workbuddy-win32-x64-user&version=5\.11\.3$/);
      if (rejectFeed) throw new Error("feed unavailable");
      return new Response(JSON.stringify(release));
    },
  });
  return { adapter, stateRoot, requests, inspections, failFeed: () => { rejectFeed = true; } };
}

test("WorkBuddy official download is staged through digest and signature validation without starting installation", async (t) => {
  const { adapter, requests, inspections, stateRoot } = await fixture(t);
  const before = await adapter.listVersions("workbuddy");
  assert.equal(before.versions[0].version, "5.12.0");
  assert.equal(before.versions[0].downloadable, true);
  assert.equal(before.versions[0].installable, false);
  assert.equal(JSON.stringify(before).includes("download.codebuddy.cn"), false);
  assert.equal(JSON.stringify(before).includes("sha256"), false);
  const after = await adapter.stageVersion("workbuddy", "5.12.0");
  assert.equal(after.versions[0].installable, true);
  assert.equal(after.versions[0].channel, "local-official");
  assert.ok(inspections.every((input) => input.productVersion === "5.12.0.43806934"));
  assert.ok(inspections.every((input) => input.action === "inspect"));
  assert.equal(requests.filter((url) => url.endsWith(".exe")).length, 1);
  assert.deepEqual(await readdir(join(stateRoot, "update-downloads", "workbuddy")), []);
});

test("WorkBuddy staging rejects digest and publisher substitutions before publishing an installable selection", async (t) => {
  for (const bad of [{ wrongHash: true }, { wrongPublisher: true }]) {
    const { adapter, inspections, stateRoot } = await fixture(t, bad);
    await adapter.listVersions("workbuddy");
    await assert.rejects(adapter.stageVersion("workbuddy", "5.12.0"), /摘要|腾讯 WorkBuddy/);
    const catalog = await adapter.listVersions("workbuddy");
    assert.equal(catalog.versions[0].installable, false);
    assert.equal(inspections.some((input) => input.action === "install"), false);
    assert.deepEqual(await readdir(join(stateRoot, "update-downloads", "workbuddy")), []);
  }
});

test("WorkBuddy downloads require a current authenticated catalog and remain separate from installation", async (t) => {
  const { adapter, requests, failFeed } = await fixture(t);
  await assert.rejects(adapter.stageVersion("workbuddy", "5.12.0"), /刷新版本目录/);
  await adapter.listVersions("workbuddy");
  await assert.rejects(adapter.stageVersion("workbuddy", "5.9.0"), /刷新版本目录/);
  await assert.rejects(adapter.stageVersion("codex-desktop", "26.1.1.0"), /没有可下载/);
  failFeed();
  const failed = await adapter.listVersions("workbuddy");
  assert.equal(failed.versions.length, 0);
  await assert.rejects(adapter.stageVersion("workbuddy", "5.12.0"), /刷新版本目录/);
  assert.equal(requests.some((url) => url.endsWith(".exe")), false);
});
