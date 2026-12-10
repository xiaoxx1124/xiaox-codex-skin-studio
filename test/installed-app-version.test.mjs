import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAsarEntry, readInstalledCodexStoreVersion, readInstalledWorkBuddyVersion, readWorkBuddyUpdateLayout, CODEX_STORE_VERSION_SCRIPT } from "../src/installed-app-version.mjs";

function asar(entries) {
  const files = {};
  const payloads = [];
  let offset = 0;
  for (const [name, bytes] of Object.entries(entries)) {
    files[name] = { offset: String(offset), size: bytes.length };
    payloads.push(bytes); offset += bytes.length;
  }
  const json = Buffer.from(JSON.stringify({ files }));
  const headerSize = 8 + json.length + (4 - (json.length % 4)) % 4;
  const header = Buffer.alloc(8 + headerSize);
  header.writeUInt32LE(4, 0); header.writeUInt32LE(headerSize, 4);
  header.writeUInt32LE(headerSize - 4, 8); header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return Buffer.concat([header, ...payloads]);
}

test("installed WorkBuddy version comes from the product package, independently of Electron", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "heige-asar-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "resources"));
  const metadata = Buffer.from(JSON.stringify({ name: "@genie/workbuddy-desktop", version: "5.11.3" }));
  const path = join(root, "resources", "app.asar");
  await writeFile(path, asar({ "package.json": metadata }));
  assert.deepEqual(await readAsarEntry(path, "package.json"), metadata);
  assert.equal(await readInstalledWorkBuddyVersion({ executablePath: join(root, "WorkBuddy.exe") }, { platform: "win32" }), "5.11.3");
  await assert.rejects(readAsarEntry(path, "../package.json"), /路径/);
  await assert.rejects(readAsarEntry(path, "package.json", { maxEntryBytes: 5 }), /大小/);
  const damaged = asar({ "package.json": metadata });
  damaged.writeUInt32LE(0xfffffff0, 4);
  await writeFile(path, damaged);
  await assert.rejects(readAsarEntry(path, "package.json"), /目录头/);
});

test("installed WorkBuddy version reads the versioned 5.12.3 layout without executing the product", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "heige-asar-versioned-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const versionDirectory = join(root, "versions", "5.12.3");
  await mkdir(join(versionDirectory, "resources"), { recursive: true });
  const metadata = Buffer.from(JSON.stringify({ name: "@genie/workbuddy-desktop", version: "5.12.3" }));
  const archive = join(versionDirectory, "resources", "app.asar");
  await writeFile(archive, asar({ "package.json": metadata }));
  const stub = { executablePath: join(root, "WorkBuddy.exe") };
  assert.equal(await readInstalledWorkBuddyVersion(stub, { platform: "win32" }), "5.12.3", "the launcher stub resolves the installed version directory");
  assert.equal(await readInstalledWorkBuddyVersion({ executablePath: join(versionDirectory, "WorkBuddy-app.exe"), resourcesPath: join(versionDirectory, "resources") }, { platform: "win32" }), "5.12.3",
    "the verified snapshot's own resources directory is used as-is");
  // 旧归档仍然优先，避免同一安装同时存在两套布局时读到错误的版本目录。
  await mkdir(join(root, "resources"), { recursive: true });
  const legacyMetadata = Buffer.from(JSON.stringify({ name: "@genie/workbuddy-desktop", version: "5.11.3" }));
  await writeFile(join(root, "resources", "app.asar"), asar({ "package.json": legacyMetadata }));
  assert.equal(await readInstalledWorkBuddyVersion(stub, { platform: "win32" }), "5.11.3");
});

test("managed WorkBuddy downloads require the observed NSIS user installation layout", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "heige-workbuddy-layout-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = { executablePath: join(root, "WorkBuddy.exe") };
  assert.equal(await readWorkBuddyUpdateLayout(app, { platform: "win32", arch: "x64" }), null);
  await writeFile(join(root, "Uninstall WorkBuddy.exe"), "mock NSIS uninstaller marker");
  assert.equal(await readWorkBuddyUpdateLayout(app, { platform: "win32", arch: "x64" }), "win32-x64-user");
  assert.equal(await readWorkBuddyUpdateLayout(app, { platform: "win32", arch: "arm64" }), null);
});

test("Codex local fallback uses bounded Appx identity and protected manifest queries", async () => {
  const calls = [];
  const run = async (file, args, options) => { calls.push({ file, args, options }); return { stdout: "26.1111.2228.0\r\n" }; };
  assert.equal(await readInstalledCodexStoreVersion({ run, env: { SystemRoot: "C:\\Windows" } }), "26.1111.2228.0");
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.windowsHide, true);
  assert.deepEqual(calls[0].args.slice(0, 6), [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command",
  ]);
  assert.equal(calls[0].options.timeout, 10000);
  assert.equal(calls[0].args.at(-1), CODEX_STORE_VERSION_SCRIPT);
  assert.match(CODEX_STORE_VERSION_SCRIPT, /PackageFamilyName -ceq 'OpenAI.Codex_2p2nqsd0c76g0'/);
  assert.match(CODEX_STORE_VERSION_SCRIPT, /identity.Publisher -cne \$publisher/);
  assert.match(CODEX_STORE_VERSION_SCRIPT, /DtdProcessing\]::Prohibit/);
  assert.doesNotMatch(CODEX_STORE_VERSION_SCRIPT, /Start-Process|Stop-Process|Add-AppxPackage/);
  assert.equal(await readInstalledCodexStoreVersion({ run: async () => ({ stdout: "37.10.3-43" }) }), null);
  assert.equal(await readInstalledCodexStoreVersion({ run: async () => ({ stdout: "26.65536.0.0" }) }), null);
});
