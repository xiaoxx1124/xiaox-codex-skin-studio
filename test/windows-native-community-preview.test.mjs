import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const run = promisify(execFile);
test("production WinForms gallery previews before install and rejects stale page, product and close responses", { skip: process.platform !== "win32", timeout: 90_000 }, async t => {
  await mkdir(join(root, ".inspection"), { recursive: true });
  const temporary = await mkdtemp(join(root, ".inspection", "native-community-preview-"));
  t.after(() => {
    assert.equal(dirname(temporary).toLowerCase(), join(root, ".inspection").toLowerCase());
    assert.match(basename(temporary), /^native-community-preview-[A-Za-z0-9]+$/);
    return rm(temporary, { recursive: true, force: true });
  });
  const buildInfo = join(temporary, "BuildInfo.cs");
  await writeFile(buildInfo, 'namespace HeiGe.WindowsManager { internal static class BuildInfo { internal const string Version="fixture"; internal const string NodeVersion="fixture"; internal const string PayloadSha256="' + "0".repeat(64) + '"; } }');
  const executable = join(temporary, "NativeCommunityPreviewFixture.exe");
  const sources = ["Program.cs", "ManagerForm.cs", "StudioThemePanel.cs", "CommunityThemePanel.cs"].map(name => join(root, "native", "windows-manager", name));
  const compile = await run(join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), [
    "/nologo", "/langversion:5", "/codepage:65001", "/target:exe", "/platform:x64", "/utf8output", "/main:NativeCommunityPreviewFixture", `/out:${executable}`,
    ...["System.Windows.Forms", "System.Drawing", "System.Web.Extensions", "System.IO.Compression", "System.IO.Compression.FileSystem"].map(name => `/r:${name}.dll`),
    ...sources, buildInfo, join(root, "test", "windows", "native-community-preview.test.cs"),
  ], { windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 });
  assert.equal(compile.stderr, "");
  const result = await run(executable, [root, process.execPath], { windowsHide: true, timeout: 45_000, maxBuffer: 1024 * 1024 });
  assert.equal(result.stderr, "");
  const report = JSON.parse(result.stdout.trim());
  assert.equal(report.ok, true);
  assert.equal(report.requestsVerified, 14);
  assert.equal(report.routineModalDialogs, 0);
  assert.equal(report.routineErrorInlineVerified, true);
  assert.equal(report.confirmationsRequired, true);
  assert.equal(report.realClientChanges, false);
  assert.equal(report.networkRequests, false);
  assert.equal(report.appDataWrites, false);
});
