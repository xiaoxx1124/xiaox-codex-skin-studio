import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdateArtifactStore, INSTALLER_SCRIPT, isDesktopPackageVersion, normalizeWorkBuddyProductVersion } from "../src/update-artifacts.mjs";

const CODEX_PUBLISHER = "CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B";
const TENCENT_PUBLISHER = "Tencent Technology (Shenzhen) Company Limited";

async function fixture(t, { inspection = (value) => value, rejectInstall = false } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "heige-artifacts-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const store = createUpdateArtifactStore({ stateRoot: root, platform: "win32", env: { SystemRoot: "C:\\Windows" },
    resolveWorkBuddy: async () => ({ executablePath: "C:\\Programs\\WorkBuddy\\WorkBuddy.exe" }),
    run: async (file, args, options) => {
      const input = JSON.parse(Buffer.from(args.at(-1), "base64").toString("utf8"));
      calls.push({ file, args, input, options, script: args.at(-2) });
      if (input.action === "install" && rejectInstall) throw new Error("Close target before installing");
      return { stdout: JSON.stringify(inspection({ schemaVersion: 1, target: input.target, version: input.version,
        productVersion: input.target === "workbuddy" ? input.productVersion ?? input.version : null,
        signatureStatus: "Valid", packageName: input.target === "codex-desktop" ? "OpenAI.Codex" : "WorkBuddy",
        publisher: input.target === "codex-desktop" ? CODEX_PUBLISHER : TENCENT_PUBLISHER, architecture: "x64",
      })) };
    },
  });
  const source = join(root, "official.msix");
  await writeFile(source, "simulated package bytes; signature checks are mocked");
  return { root, source, calls, store };
}

test("signed desktop artifacts are copied, indexed and independently reverified for every operation", async (t) => {
  const { root, source, calls, store } = await fixture(t);
  await store.importInstaller("codex-desktop", { path: source, version: "26.1111.2228.0" });
  assert.equal(calls.length, 1);
  const catalog = await store.list("codex-desktop");
  assert.equal(catalog[0].version, "26.1111.2228.0");
  assert.equal(catalog[0].installable, true);
  assert.equal(calls.length, 2);
  await writeFile(source, "original source changed after import");
  await store.install("codex-desktop", "26.1111.2228.0");
  assert.equal(calls.at(-1).input.action, "install");
  assert.equal(calls.at(-1).options.shell, false);
  assert.equal(calls.at(-1).options.windowsHide, true);
  assert.ok(calls.every((call) => call.options.shell === false && call.options.windowsHide === true));
  for (const call of calls) {
    assert.deepEqual([call.file, ...call.args.slice(0, 5)], [
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
    ]);
  }
  assert.ok(calls.at(-1).input.path.startsWith(join(root, "update-artifacts", "codex-desktop")));
  assert.notEqual(calls.at(-1).input.path, source);
  const manifest = JSON.parse(await readFile(join(root, "update-artifacts", "index.json"), "utf8"));
  assert.equal(manifest.artifacts.length, 1);
  assert.equal(Object.hasOwn(manifest.artifacts[0], "path"), false);
});

test("signature, publisher and product version failures never publish an installable artifact", async (t) => {
  for (const replacement of [{ signatureStatus: "NotSigned" }, { publisher: "other" }, { packageName: "OpenAI.Other" }, { version: "26.1.1.0" }]) {
    const { root, source, store } = await fixture(t, { inspection: (value) => ({ ...value, ...replacement }) });
    await assert.rejects(store.importInstaller("codex-desktop", { path: source, version: "26.1111.2228.0" }));
    assert.deepEqual(await store.list("codex-desktop"), []);
    assert.deepEqual(await readdir(join(root, "update-artifacts", "codex-desktop")), []);
  }
});

test("archive tampering is rejected before any installation process starts", async (t) => {
  const { root, source, calls, store } = await fixture(t);
  await store.importInstaller("codex-desktop", { path: source, version: "26.1111.2228.0" });
  const manifest = JSON.parse(await readFile(join(root, "update-artifacts", "index.json"), "utf8"));
  const entry = manifest.artifacts[0];
  await writeFile(join(root, "update-artifacts", entry.target, entry.sha256 + entry.extension), "modified");
  await assert.rejects(store.install("codex-desktop", entry.version), /摘要不匹配/);
  await assert.rejects(store.list("codex-desktop"), /摘要不匹配/);
  assert.equal(calls.some((call) => call.input.action === "install"), false);
});

test("import is idempotent and a different package cannot silently replace the same version", async (t) => {
  const { root, source, store } = await fixture(t);
  const selection = { path: source, version: "26.1111.2228.0" };
  await store.importInstaller("codex-desktop", selection);
  await store.importInstaller("codex-desktop", selection);
  assert.equal((await store.list("codex-desktop")).length, 1);
  await writeFile(source, "different official package bytes for the same version");
  await assert.rejects(store.importInstaller("codex-desktop", selection), /不能静默替换/);
  assert.equal((await store.list("codex-desktop")).length, 1);
  assert.equal((await readdir(join(root, "update-artifacts", "codex-desktop"))).length, 1);
});

test("WorkBuddy uses its exact archived version and verified installed destination", async (t) => {
  const { root, calls, store } = await fixture(t);
  const path = join(root, "official.exe");
  await writeFile(path, "simulated Tencent installer");
  await store.importInstaller("workbuddy", { path, version: "5.10.1" });
  await store.install("workbuddy", "5.10.1");
  assert.equal(calls.at(-1).input.executablePath, "C:\\Programs\\WorkBuddy\\WorkBuddy.exe");
  assert.equal(calls.at(-1).input.version, "5.10.1");
});

test("a running target or failed package manager is reported as failure without terminating processes", async (t) => {
  const { source, store } = await fixture(t, { rejectInstall: true });
  await store.importInstaller("codex-desktop", { path: source, version: "26.1111.2228.0" });
  await assert.rejects(store.install("codex-desktop", "26.1111.2228.0"), /Close target/);
  assert.equal((await store.list("codex-desktop")).length, 1);
});

test("only supported canonical product versions and package extensions are accepted", async (t) => {
  const { source, store } = await fixture(t);
  assert.equal(isDesktopPackageVersion("codex-desktop", "26.1111.2228.0"), true);
  assert.equal(isDesktopPackageVersion("codex-desktop", "26.1111.2228"), false);
  assert.equal(isDesktopPackageVersion("codex-desktop", "26.65536.0.0"), false);
  assert.equal(isDesktopPackageVersion("workbuddy", "5.11.3"), true);
  assert.equal(isDesktopPackageVersion("workbuddy", "5.11.3.0"), false);
  assert.equal(normalizeWorkBuddyProductVersion("5.11.3.43806934"), "5.11.3");
  assert.equal(normalizeWorkBuddyProductVersion("5.11.3.9007199254740992"), null);
  assert.throws(() => store.importInstaller("workbuddy", { path: source, version: "5.11.3" }), /类型/);
  assert.throws(() => store.importInstaller("codex-desktop", { path: "relative.msix", version: "26.1.1.0" }), /绝对路径/);
  await assert.rejects(store.install("codex-desktop", "26.1.1.0"), /先导入/);
});

test("official full WorkBuddy build provenance is retained and checked on every archive use", async (t) => {
  const { root, calls, store } = await fixture(t);
  const path = join(root, "official.exe");
  await writeFile(path, "simulated official WorkBuddy installer");
  await store.importInstaller("workbuddy", { path, version: "5.11.3", productVersion: "5.11.3.43806934" });
  await store.list("workbuddy");
  assert.equal(calls.at(-1).input.productVersion, "5.11.3.43806934");
  const manifest = JSON.parse(await readFile(join(root, "update-artifacts", "index.json"), "utf8"));
  assert.equal(manifest.artifacts[0].version, "5.11.3");
  assert.equal(manifest.artifacts[0].productVersion, "5.11.3.43806934");
  const wrong = await fixture(t, { inspection: (value) => ({ ...value, productVersion: "5.11.3.43806935" }) });
  const wrongPath = join(wrong.root, "official.exe");
  await writeFile(wrongPath, "different build");
  await assert.rejects(wrong.store.importInstaller("workbuddy", { path: wrongPath, version: "5.11.3", productVersion: "5.11.3.43806934" }), /构建版本/);
});

test("installer scripts use fixed commands and keep paths out of source text", () => {
  assert.match(INSTALLER_SCRIPT, /FromBase64String\(\$PayloadBase64\)/);
  assert.match(INSTALLER_SCRIPT, /Get-AuthenticodeSignature -LiteralPath \$file/);
  assert.match(INSTALLER_SCRIPT, /DtdProcessing\]::Prohibit/);
  assert.match(INSTALLER_SCRIPT, /Add-AppxPackage -Path \$file -ForceUpdateFromAnyVersion/);
  assert.doesNotMatch(INSTALLER_SCRIPT, /ForceApplicationShutdown|Stop-Process|taskkill|Invoke-Expression|cmd\.exe/);
  assert.match(INSTALLER_SCRIPT, /@\('\/S', '--updated', '\/UPDATE=1', \('\/D='/);
  assert.match(INSTALLER_SCRIPT, /-WindowStyle Hidden -Wait -PassThru/);
});
