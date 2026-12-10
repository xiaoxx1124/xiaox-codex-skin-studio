import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startControlServer } from "../src/control-server.mjs";
import { createStudioServices } from "../src/studio-services.mjs";
import { initialUpdatePolicy } from "../src/update-policy.mjs";

const token = Buffer.alloc(32, 9).toString("base64url");
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const send = (server, overrides = {}, input = { action: "update-status", params: {} }, path = "/v1/studio") => new Promise((resolve, reject) => {
  const body = JSON.stringify(input);
  const outgoing = http.request({ hostname: "127.0.0.1", port: server.port, path, method: "POST", agent: false,
    headers: { Origin: "app://-", "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "X-HeiGe-Control-Token": token, ...overrides },
  }, (incoming) => { const chunks = []; incoming.on("data", (chunk) => chunks.push(chunk)); incoming.on("end", () => resolve({ status: incoming.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) })); });
  outgoing.on("error", reject); outgoing.end(body);
});

test("studio imports accept bounded Unicode paths without enlarging the persistence route", async (t) => {
  const server = await startControlServer({ token, allowedOrigins: new Set(["app://-"]), readState: async () => ({}), setPersistence: async () => ({}), setThemeSelection: async () => ({}), studioRequest: async (input) => input });
  t.after(() => server.close());
  const input = { action: "update-import", params: { target: "codex-desktop", path: "C:\\下载\\" + "字".repeat(1800) + ".msix", version: "26.1111.2228.0" } };
  assert.equal((await send(server, {}, input)).status, 200);
  assert.equal((await send(server, {}, input, "/v1/persistence")).status, 413);
  const tooLarge = { action: "update-import", params: { ...input.params, path: "x".repeat(17 * 1024) } };
  assert.equal((await send(server, {}, tooLarge)).status, 413);
});

test("version actions use authenticated service routes with strict parameters and durable state", async (t) => {
  let policy = initialUpdatePolicy();
  const service = await createStudioServices({ paths: {}, protection: undefined,
    store: { read: async () => structuredClone(policy), write: async (next) => { policy = structuredClone(next); } },
    adapters: {
      check: async () => ({ status: "update-available", channel: "npm", currentVersion: "1.0.0", latestVersion: "2.0.0" }),
      listVersions: async () => ({ supported: true, versions: [{ version: "1.0.0", installable: true }], currentVersion: "1.0.0" }),
      stageVersion: () => assert.fail("a renderer cannot add unadvertised download URLs"),
    },
  });
  const server = await startControlServer({ token, allowedOrigins: new Set(["app://-"]), readState: async () => ({}), setPersistence: async () => ({}), setThemeSelection: async () => ({}), studioRequest: (input, context) => service.request(input, context) });
  t.after(async () => { await server.close(); await service.close(); });
  assert.equal((await send(server, {}, { action: "update-check", params: { target: "codex-cli" } })).status, 200);
  const ignored = await send(server, {}, { action: "update-ignore", params: { target: "codex-cli", version: "2.0.0", ignored: true } });
  assert.equal(ignored.body.result.targets[1].status, "ignored");
  assert.deepEqual(policy.targets["codex-cli"].ignoredVersions, ["2.0.0"]);
  const pinned = await send(server, {}, { action: "update-pin", params: { target: "codex-cli", version: "1.0.0" } });
  assert.equal(pinned.body.result.targets[1].pinnedVersion, "1.0.0");
  const catalog = await send(server, {}, { action: "update-versions", params: { target: "codex-cli" } });
  assert.equal(catalog.body.result.targets[1].catalog.versions[0].version, "1.0.0");
  for (const input of [
    { action: "update-ignore", params: { target: "codex-cli", version: "2.0.0", ignored: true, url: "https://bad.invalid" } },
    { action: "update-install", params: { target: "codex-cli", version: "1.0.0", confirmed: false, allowDowngrade: true } },
    { action: "update-takeover", params: { target: "codex-desktop", enabled: true, confirmed: true } },
    { action: "update-pin", params: { target: "unknown", version: "1.0.0" } },
    { action: "update-stage", params: { target: "workbuddy", version: "2.0.0", url: "https://evil.invalid/setup.exe" } },
    { action: "update-stage", params: { target: "workbuddy", version: "2.0.0" } },
  ]) assert.equal((await send(server, {}, input)).status, 400);
});

test("studio routes keep the exact origin, host, and capability checks", async (t) => {
  let calls = 0;
  const server = await startControlServer({ token, allowedOrigins: new Set(["app://-"]), readState: async () => ({}), setPersistence: async () => ({}), setThemeSelection: async () => ({}), studioRequest: async (input) => { calls++; return input; } });
  t.after(() => server.close());
  assert.equal((await send(server, { Origin: "null" })).status, 403);
  assert.equal((await send(server, { Origin: "https://evil.invalid" })).status, 403);
  assert.equal((await send(server, { "X-HeiGe-Control-Token": "bad" })).status, 401);
  assert.equal((await send(server, { Host: "evil.invalid" })).status, 400);
  assert.equal(calls, 0);
  const response = await send(server);
  assert.equal(response.status, 200); assert.equal(response.body.result.action, "update-status");
  assert.equal(calls, 1);
});

test("older browser community listings cannot overwrite a newer catalogue epoch", async (t) => {
  const policy = initialUpdatePolicy();
  const oldStarted = deferred();
  const newStarted = deferred();
  const releaseOld = deferred();
  const releaseNew = deferred();
  const item = (id, name) => ({
    id,
    name,
    authorDisplayName: "Author",
    license: "Test",
    downloadCount: 1,
    packageBytes: 1,
    packageSha256: "a".repeat(64),
    displayMeta: { colors: { accent: "#112233", surface: "#ffffff", text: "#111111" }, appearance: "dark", art: {} },
  });
  const fetchImpl = async (url) => {
    const query = new URL(url).searchParams.get("q");
    if (query === "old") {
      oldStarted.resolve();
      await releaseOld.promise;
      return new Response(JSON.stringify({ total: 1, items: [item("ver_aaaaaaaa", "old")] }));
    }
    newStarted.resolve();
    await releaseNew.promise;
    return new Response(JSON.stringify({ total: 1, items: [item("ver_bbbbbbbb", "new")] }));
  };
  const service = await createStudioServices({
    paths: {},
    protection: undefined,
    store: { read: async () => structuredClone(policy), write: async () => {} },
    adapters: {},
    communityDeps: { fetchImpl },
  });
  t.after(() => service.close());

  const request = (params) => service.request({ action: "community-list", params });
  const old = request({ q: "old", sort: "popular", offset: 0 });
  await oldStarted.promise;
  const current = request({ q: "new", sort: "popular", offset: 0 });
  await newStarted.promise;
  releaseNew.resolve();
  assert.equal((await current).items[0].id, "ver_bbbbbbbb");
  releaseOld.resolve();
  await assert.rejects(() => old, (error) => error?.code === "STALE_CATALOGUE");
  await assert.rejects(
    () => service.request({ action: "community-preview", params: { id: "ver_aaaaaaaa" } }),
    /请先刷新主题列表/,
  );
});
