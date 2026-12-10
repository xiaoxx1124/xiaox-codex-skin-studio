import test from "node:test";
import assert from "node:assert/strict";
import { PRODUCT_FORK_VERSION } from "../src/constants.mjs";
import { menuWindow, jsonResponse } from "./helpers/menu-window.mjs";

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const state = (paused = true) => ({ policy: { paused, intervalMinutes: 60 }, targets: [
  { id: "codex-desktop", status: "manual", note: "到商店检查" },
  { id: "codex-cli", status: "update-available", currentVersion: "1.0.0", latestVersion: "2.0.0", channel: "npm" },
  { id: "workbuddy", status: "manual" },
], installTask: null });

test("new controls stay inside the existing theme center without startup requests", async (t) => {
  const requests = [];
  const page = await menuWindow({ fetch: async (_url, opts) => { requests.push(JSON.parse(opts.body)); return jsonResponse(200, { ok: true, result: state() }); } });
  t.after(() => page.window.happyDOM.abort());
  assert.equal(requests.length, 0);
  assert.equal(page.panel.querySelector("h2").textContent, "Xiaox Codex Skin Studio");
  assert.equal(page.trigger.title, "Xiaox Codex Skin Studio");
  assert.equal(page.panel.querySelector('[data-heige-role="studio-fork-version"]').textContent, `v${PRODUCT_FORK_VERSION} · 基于 HeiGe Codex Skin Studio`);
  assert.ok(page.panel.querySelector('[data-heige-role="managed-updates"]'));
  assert.ok(page.panel.querySelector('[data-heige-role="community-library"]'));
  const details = page.panel.querySelector('[data-heige-role="managed-updates"]');
  assert.equal(details.open, false);
  assert.equal(page.panel.querySelector('[data-heige-role="community-library"]').open, false);
  const gallery = page.panel.querySelector('[data-heige-role="theme-grid"]');
  assert.ok(gallery.children.length > 0);
  assert.ok(gallery.compareDocumentPosition(details) & page.window.Node.DOCUMENT_POSITION_FOLLOWING);
  details.open = true; details.dispatchEvent(new page.window.Event("toggle")); await flush();
  assert.equal(requests[0].action, "update-status");
  assert.equal(page.panel.querySelectorAll('[data-heige-role="update-target"]').length, 3);
  assert.match(page.panel.textContent, /独立更新器/);
});

test("pause toggle and version-pinned install require distinct explicit clicks", async (t) => {
  const requests = []; let paused = true;
  const page = await menuWindow({ fetch: async (_url, opts) => {
    const input = JSON.parse(opts.body); requests.push(input);
    if (input.action === "update-policy") paused = input.params.paused;
    return jsonResponse(200, { ok: true, result: state(paused) });
  } });
  t.after(() => page.window.happyDOM.abort());
  const details = page.panel.querySelector('[data-heige-role="managed-updates"]');
  details.open = true; details.dispatchEvent(new page.window.Event("toggle")); await flush();
  page.panel.querySelector('[data-heige-role="update-pause"]').click(); await flush();
  assert.equal(requests.find((r) => r.action === "update-policy").params.paused, false);
  const card = page.panel.querySelector('[data-target="codex-cli"]');
  [...card.querySelectorAll("button")].find((b) => b.textContent === "更新 CLI").click(); await flush();
  assert.equal(requests.some((r) => r.action === "update-cli-install"), false);
  [...card.querySelectorAll("button")].find((b) => b.textContent === "确认本次更新").click(); await flush();
  assert.deepEqual(requests.find((r) => r.action === "update-cli-install").params, { version: "2.0.0", confirmed: true });
});

test("community labels are inert text, preview is opt-in, and failures keep local themes", async (t) => {
  const requests = [];
  const page = await menuWindow({ fetch: async (_url, opts) => {
    const input = JSON.parse(opts.body); requests.push(input);
    if (input.action === "community-list") return jsonResponse(200, { ok: true, result: { total: 1, items: [{ id: "ver_12345678", name: '<img src=x onerror="bad()">', author: "作者", license: "个人使用", downloads: 1, bytes: 100, sha256: "a".repeat(64), colors: { accent: "#112233" } }] } });
    return jsonResponse(400, { ok: false, message: "SHA-256 校验失败" });
  } });
  t.after(() => page.window.happyDOM.abort());
  const details = page.panel.querySelector('[data-heige-role="community-library"]');
  details.open = true; details.dispatchEvent(new page.window.Event("toggle")); await flush();
  assert.equal(details.querySelectorAll("img").length, 0);
  assert.match(details.textContent, /<img src=x/);
  const before = page.themeId;
  [...details.querySelectorAll("button")].find((b) => b.textContent === "安装").click(); await flush();
  assert.match(details.textContent, /SHA-256 校验失败/);
  assert.equal(page.themeId, before);
});

test("entry animation can be skipped and stays inside the panel", async (t) => {
  const page = await menuWindow(); t.after(() => page.window.happyDOM.abort());
  page.trigger.click();
  const skip = page.panel.querySelector('[data-heige-role="skip-intro"]');
  assert.ok(skip); skip.click();
  assert.equal(page.panel.dataset.heigeEnter, undefined);
  assert.equal(page.panel.querySelector('[data-heige-role="skip-intro"]'), null);
});

const catalog = () => ({
  supported: true, channel: "npm", currentVersion: "1.0.0", latestVersion: "2.0.0",
  versions: ["2.0.0", "1.0.0", "0.9.0"].map((version) => ({ version, channel: "npm", installable: true })),
});

async function updatePage(t, { targetId = "codex-cli", target = {}, respond } = {}) {
  const requests = [];
  const current = state();
  Object.assign(current.targets.find((item) => item.id === targetId), { ignoredVersions: [], pinnedVersion: null, ...target });
  const page = await menuWindow({ fetch: async (_url, opts) => {
    const input = JSON.parse(opts.body);
    requests.push(input);
    const response = await respond?.(input, current);
    return response || jsonResponse(200, { ok: true, result: current });
  } });
  t.after(() => page.window.happyDOM.abort());
  const details = page.panel.querySelector('[data-heige-role="managed-updates"]');
  details.open = true;
  details.dispatchEvent(new page.window.Event("toggle"));
  await flush();
  return { page, requests, current, card: () => [...page.panel.querySelectorAll('[data-heige-role="update-target"]')].find((node) => node.dataset.target === targetId) };
}

test("ignoring a release suppresses its quick update and can restore its reminder", async (t) => {
  const h = await updatePage(t, { respond: (input, current) => {
    if (input.action !== "update-ignore") return;
    current.targets[1].ignoredVersions = input.params.ignored ? [input.params.version] : [];
    current.targets[1].status = input.params.ignored ? "ignored" : "update-available";
  } });
  h.card().querySelector('[data-heige-role="update-ignore"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-ignore").params, { target: "codex-cli", version: "2.0.0", ignored: true });
  assert.match(h.card().textContent, /已忽略此版本/);
  assert.equal([...h.card().querySelectorAll("button")].some((node) => node.textContent === "更新 CLI"), false);
  const restore = [...h.card().querySelectorAll("button")].find((node) => node.textContent === "恢复 2.0.0 的提醒");
  assert.ok(restore);
  restore.click();
  await flush();
  assert.deepEqual(h.requests.filter((input) => input.action === "update-ignore").at(-1).params, { target: "codex-cli", version: "2.0.0", ignored: false });
  assert.match(h.card().textContent, /有可用更新/);
  assert.ok([...h.card().querySelectorAll("button")].find((node) => node.textContent === "更新 CLI"));
});

test("pinning the current release restricts installation until it is explicitly unpinned", async (t) => {
  const h = await updatePage(t, { target: { catalog: catalog() }, respond: (input, current) => {
    if (input.action !== "update-pin") return;
    current.targets[1].pinnedVersion = input.params.version;
    current.targets[1].status = input.params.version ? "pinned" : "update-available";
  } });
  h.card().querySelector('[data-heige-role="update-pin"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-pin").params, { target: "codex-cli", version: "1.0.0" });
  assert.match(h.card().textContent, /管理器固定版本：1\.0\.0/);
  let select = h.card().querySelector('[data-heige-role="update-version-select"]');
  select.value = "0.9.0";
  select.dispatchEvent(new h.page.window.Event("change"));
  assert.equal(h.card().querySelector('[data-heige-role="update-install-version"]').disabled, true);
  h.card().querySelector('[data-heige-role="update-pin"]').click();
  await flush();
  assert.deepEqual(h.requests.filter((input) => input.action === "update-pin").at(-1).params, { target: "codex-cli", version: null });
  select = h.card().querySelector('[data-heige-role="update-version-select"]');
  select.value = "0.9.0";
  select.dispatchEvent(new h.page.window.Event("change"));
  assert.equal(h.card().querySelector('[data-heige-role="update-install-version"]').disabled, false);
});

test("version selection loads on demand and a downgrade requires a separate confirmation", async (t) => {
  const h = await updatePage(t, { respond: (input, current) => {
    if (input.action === "update-versions") current.targets[1].catalog = catalog();
  } });
  assert.equal(h.requests.some((input) => input.action === "update-versions"), false);
  h.card().querySelector('[data-heige-role="update-load-versions"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-versions").params, { target: "codex-cli" });
  const select = h.card().querySelector('[data-heige-role="update-version-select"]');
  select.value = "0.9.0";
  select.dispatchEvent(new h.page.window.Event("change"));
  h.card().querySelector('[data-heige-role="update-install-version"]').click();
  await flush();
  assert.equal(h.requests.some((input) => input.action === "update-install"), false);
  const confirm = h.card().querySelector('[data-heige-role="update-install-version-confirm"]');
  assert.equal(confirm.textContent, "确认降级到 0.9.0");
  assert.match(confirm.parentElement.textContent, /从 1\.0\.0 安装至 0\.9\.0，来源：npm/);
  assert.match(confirm.parentElement.textContent, /较新版本的数据可能无法被旧版本读取/);
  confirm.click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-install").params, { target: "codex-cli", version: "0.9.0", confirmed: true, allowDowngrade: true });
  assert.equal(h.current.policy.paused, true);
});

test("changing an installation selection invalidates its pending confirmation", async (t) => {
  const h = await updatePage(t, { target: { catalog: catalog() } });
  const select = h.card().querySelector('[data-heige-role="update-version-select"]');
  h.card().querySelector('[data-heige-role="update-install-version"]').click();
  const confirm = h.card().querySelector('[data-heige-role="update-install-version-confirm"]');
  assert.match(confirm.textContent, /2\.0\.0/);
  select.value = "0.9.0";
  select.dispatchEvent(new h.page.window.Event("change"));
  confirm.click();
  await flush();
  assert.equal(h.requests.some((input) => input.action === "update-install"), false);
  h.card().querySelector('[data-heige-role="update-install-version"]').click();
  confirm.click();
  await flush();
  assert.equal(h.requests.find((input) => input.action === "update-install").params.version, "0.9.0");
});

test("an unfamiliar release format never grants downgrade permission by default", async (t) => {
  const h = await updatePage(t, { target: {
    currentVersion: "37.10.3-43", latestVersion: "37.10.3-44",
    catalog: { supported: true, channel: "official", latestVersion: "37.10.3-44", versions: ["37.10.3-44", "37.10.3-42"].map((version) => ({ version, channel: "official", installable: true })) },
  } });
  const select = h.card().querySelector('[data-heige-role="update-version-select"]');
  select.value = "37.10.3-42";
  select.dispatchEvent(new h.page.window.Event("change"));
  h.card().querySelector('[data-heige-role="update-install-version"]').click();
  const allowance = h.card().querySelector('[data-heige-role="update-allow-downgrade"]');
  assert.equal(allowance.checked, false);
  assert.equal(allowance.parentElement.hidden, false);
  assert.match(allowance.parentElement.parentElement.textContent, /当前版本顺序无法确认/);
  allowance.checked = true;
  h.card().querySelector('[data-heige-role="update-install-version-confirm"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-install").params, { target: "codex-cli", version: "37.10.3-42", confirmed: true, allowDowngrade: true });
});

test("unknown and unsupported takeover capabilities cannot trigger a takeover", async (t) => {
  const h = await updatePage(t);
  assert.match(h.card().textContent, /先手动检查以探测接管能力/);
  const unknown = h.card().querySelector('[data-heige-role="update-takeover"]');
  assert.equal(unknown.disabled, true);
  unknown.click();
  await flush();
  assert.equal(h.requests.some((input) => input.action === "update-takeover"), false);

  const other = await updatePage(t, { target: { protection: { supported: false, active: false, status: "unsupported", reason: "当前 Store 渠道不支持单产品阻断" }, catalog: { supported: false, reason: "没有经过验证的历史包" } } });
  assert.match(other.card().textContent, /当前 Store 渠道不支持单产品阻断/);
  assert.match(other.card().textContent, /没有经过验证的历史包/);
  assert.equal(other.card().querySelector('[data-heige-role="update-takeover"]').disabled, true);
  assert.equal(other.card().querySelector('[data-heige-role="update-install-version"]'), null);
});

test("takeover and restoration require explicit confirmation and show verified active state", async (t) => {
  const h = await updatePage(t, {
    target: { takeoverRequested: true, protection: { supported: true, active: false, status: "available", scope: "product-updater" } },
    respond: (input, current) => {
      if (input.action === "update-takeover") current.targets[1].protection.active = input.params.enabled;
    },
  });
  assert.equal(h.card().querySelector('[data-heige-role="update-protection-state"]').textContent, "未接管客户端自动更新");
  h.card().querySelector('[data-heige-role="update-takeover"]').click();
  await flush();
  assert.equal(h.requests.some((input) => input.action === "update-takeover"), false);
  h.card().querySelector('[data-heige-role="update-takeover-confirm"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-takeover").params, { target: "codex-cli", enabled: true, confirmed: true, acknowledgedScope: "product-updater" });
  assert.match(h.card().querySelector('[data-heige-role="update-protection-state"]').textContent, /已接管/);
  h.card().querySelector('[data-heige-role="update-takeover"]').click();
  await flush();
  assert.equal(h.requests.filter((input) => input.action === "update-takeover").length, 1);
  h.card().querySelector('[data-heige-role="update-takeover-confirm"]').click();
  await flush();
  assert.deepEqual(h.requests.filter((input) => input.action === "update-takeover").at(-1).params, { target: "codex-cli", enabled: false, confirmed: true, acknowledgedScope: "product-updater" });
  assert.equal(h.card().querySelector('[data-heige-role="update-protection-state"]').textContent, "未接管客户端自动更新");
});

test("a failed takeover keeps the product visibly unmanaged", async (t) => {
  const h = await updatePage(t, {
    target: { protection: { supported: true, active: false, status: "available", scope: "product-updater" } },
    respond: (input) => input.action === "update-takeover" ? jsonResponse(400, { ok: false, message: "阻断验证失败" }) : null,
  });
  h.card().querySelector('[data-heige-role="update-takeover"]').click();
  h.card().querySelector('[data-heige-role="update-takeover-confirm"]').click();
  await flush();
  assert.match(h.page.panel.querySelector('[data-heige-role="studio-error"]').textContent, /阻断验证失败/);
  assert.equal(h.card().querySelector('[data-heige-role="update-protection-state"]').textContent, "未接管客户端自动更新");
});

test("Store takeover discloses its system-wide scope and acknowledges it only on confirmation", async (t) => {
  const h = await updatePage(t, { target: { protection: { supported: true, active: false, scope: "all-store-apps", requiresElevation: true } } });
  h.card().querySelector('[data-heige-role="update-takeover"]').click();
  const confirm = h.card().querySelector('[data-heige-role="update-takeover-confirm"]');
  assert.match(confirm.parentElement.textContent, /影响所有 Microsoft Store 应用的自动更新/);
  assert.match(confirm.parentElement.textContent, /管理员权限.*UAC/);
  assert.equal(h.requests.some((input) => input.action === "update-takeover"), false);
  confirm.click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-takeover").params, { target: "codex-cli", enabled: true, confirmed: true, acknowledgedScope: "all-store-apps" });
});

test("an existing system policy is not presented as owned or removable by the manager", async (t) => {
  const h = await updatePage(t, { target: { protection: { supported: true, active: true, owned: false, scope: "all-store-apps" } } });
  assert.match(h.card().querySelector('[data-heige-role="update-protection-state"]').textContent, /现有系统策略.*非本工具设置/);
  const takeover = h.card().querySelector('[data-heige-role="update-takeover"]');
  assert.equal(takeover.disabled, true);
  takeover.click();
  await flush();
  assert.equal(h.requests.some((input) => input.action === "update-takeover"), false);
});

test("desktop import validates and adds a local package without starting its installation", async (t) => {
  const h = await updatePage(t, {
    targetId: "codex-desktop", target: { currentVersion: "26.1111.2228.0" },
    respond: (input, current) => {
      if (input.action !== "update-import") return;
      current.targets[0].catalog = { supported: true, channel: "local-official", versions: [{ version: "26.1101.1000.0", channel: "local-official", installable: true }] };
    },
  });
  const importer = h.card().querySelector('[data-heige-role="update-import"]');
  assert.equal(importer.open, false);
  assert.equal(h.page.panel.querySelector('[data-target="codex-cli"] [data-heige-role="update-import"]'), null);
  assert.equal(h.requests.some((input) => input.action === "update-import"), false);
  importer.open = true;
  const path = importer.querySelector('[data-heige-role="update-import-path"]');
  const version = importer.querySelector('[data-heige-role="update-import-version"]');
  assert.equal(path.maxLength, 2048);
  assert.equal(path.placeholder, "C:\\Downloads\\Codex.msix");
  path.value = '"C:\\Downloads\\Codex-old.msix"';
  version.value = "26.1101.1000.0";
  importer.querySelector('[data-heige-role="update-import-submit"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-import").params, { target: "codex-desktop", path: "C:\\Downloads\\Codex-old.msix", version: "26.1101.1000.0" });
  assert.equal(h.requests.some((input) => input.action === "update-install"), false);
  assert.match(h.card().querySelector('[data-heige-role="update-import-result"]').textContent, /尚未运行安装/);
  const select = h.card().querySelector('[data-heige-role="update-version-select"]');
  assert.equal(select.value, "26.1101.1000.0");
  h.card().querySelector('[data-heige-role="update-install-version"]').click();
  const confirmation = h.card().querySelector('[data-heige-role="update-install-version-confirm"]');
  assert.match(confirmation.parentElement.textContent, /先手动退出 Codex 桌面端/);
  assert.match(confirmation.parentElement.textContent, /客户端仍在运行时会拒绝安装/);
  assert.equal(h.requests.some((input) => input.action === "update-install"), false);
});

test("a rejected local installer preserves the existing catalog and import draft", async (t) => {
  const h = await updatePage(t, {
    targetId: "workbuddy", target: { currentVersion: "5.11.3", catalog: { supported: true, channel: "local-official", versions: [{ version: "5.11.3", installable: true }] } },
    respond: (input) => input.action === "update-import" ? jsonResponse(400, { ok: false, message: "安装包签名或产品身份不符合要求" }) : null,
  });
  let importer = h.card().querySelector('[data-heige-role="update-import"]');
  importer.open = true;
  assert.equal(importer.querySelector('[data-heige-role="update-import-version"]').placeholder, "例如 5.11.3");
  importer.querySelector('[data-heige-role="update-import-path"]').value = "C:\\Downloads\\WorkBuddy-old.exe";
  importer.querySelector('[data-heige-role="update-import-version"]').value = "5.11.2";
  importer.querySelector('[data-heige-role="update-import-submit"]').click();
  await flush();
  assert.match(h.page.panel.querySelector('[data-heige-role="studio-error"]').textContent, /安装包签名或产品身份不符合要求/);
  const options = [...h.card().querySelectorAll('[data-heige-role="update-version-select"] option')];
  assert.deepEqual(options.map((option) => option.value), ["5.11.3"]);
  importer = h.card().querySelector('[data-heige-role="update-import"]');
  assert.equal(importer.open, true);
  assert.equal(importer.querySelector('[data-heige-role="update-import-path"]').value, "C:\\Downloads\\WorkBuddy-old.exe");
  assert.equal(importer.querySelector('[data-heige-role="update-import-version"]').value, "5.11.2");
  assert.equal(h.card().querySelector('[data-heige-role="update-import-result"]'), null);
  assert.equal(h.requests.some((input) => input.action === "update-install"), false);
});

test("local import rejects an incomplete path, wrong package type and oversized path before sending", async (t) => {
  const h = await updatePage(t, { targetId: "codex-desktop" });
  const importer = h.card().querySelector('[data-heige-role="update-import"]');
  importer.open = true;
  const path = importer.querySelector('[data-heige-role="update-import-path"]');
  const version = importer.querySelector('[data-heige-role="update-import-version"]');
  const submit = importer.querySelector('[data-heige-role="update-import-submit"]');
  version.value = "26.1101.1000.0";
  path.value = "Codex.msix";
  submit.click();
  assert.match(importer.querySelector('[data-heige-role="studio-error"]').textContent, /完整路径/);
  path.value = "C:\\Downloads\\Codex.exe";
  submit.click();
  assert.match(importer.querySelector('[data-heige-role="studio-error"]').textContent, /\.msix.*\.appx/);
  path.value = "C:\\" + "x".repeat(2048) + ".msix";
  submit.click();
  assert.match(importer.querySelector('[data-heige-role="studio-error"]').textContent, /最多 2048/);
  await flush();
  assert.equal(h.requests.some((input) => input.action === "update-import"), false);
});

test("an official downloadable release is staged before a separate installation confirmation", async (t) => {
  const h = await updatePage(t, { targetId: "workbuddy", target: {
    currentVersion: "5.11.2", latestVersion: "5.11.3", catalog: { supported: true, latestVersion: "5.11.3",
      versions: [{ version: "5.11.3", channel: "official-feed", installable: false, downloadable: true }] },
  }, respond: (input, current) => {
    if (input.action === "update-stage") current.targets[2].catalog.versions[0].installable = true;
  } });
  assert.equal(h.card().querySelector('[data-heige-role="update-version-select"] option').disabled, false);
  assert.equal(h.card().querySelector('[data-heige-role="update-install-version"]').disabled, true);
  assert.match(h.card().textContent, /此操作不会运行安装/);
  h.card().querySelector('[data-heige-role="update-stage-version"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-stage").params, { target: "workbuddy", version: "5.11.3" });
  assert.equal(h.requests.some((input) => input.action === "update-install"), false);
  assert.equal(h.card().querySelector('[data-heige-role="update-install-version"]').disabled, false);
  assert.equal(h.card().querySelector('[data-heige-role="update-stage-version"]').hidden, true);
  h.card().querySelector('[data-heige-role="update-install-version"]').click();
  assert.equal(h.requests.some((input) => input.action === "update-install"), false);
  h.card().querySelector('[data-heige-role="update-install-version-confirm"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-install").params, { target: "workbuddy", version: "5.11.3", confirmed: true, allowDowngrade: false });
});

test("owned protection backups remain restorable when a newer updater is unsupported", async (t) => {
  const h = await updatePage(t, { targetId: "workbuddy", target: {
    protection: { supported: false, active: false, owned: true, scope: "workbuddy-cache", status: "recovery-needed", reason: "更新器已变化，请恢复原权限" },
  } });
  const restore = h.card().querySelector('[data-heige-role="update-takeover"]');
  assert.equal(restore.disabled, false);
  assert.equal(restore.textContent, "恢复接管前设置");
  restore.click();
  assert.match(h.card().querySelector('[data-heige-role="update-takeover-confirm"]').parentElement.textContent, /从备份恢复.*外部改动/);
  h.card().querySelector('[data-heige-role="update-takeover-confirm"]').click();
  await flush();
  assert.deepEqual(h.requests.find((input) => input.action === "update-takeover").params, { target: "workbuddy", enabled: false, confirmed: true, acknowledgedScope: "workbuddy-cache" });
});
