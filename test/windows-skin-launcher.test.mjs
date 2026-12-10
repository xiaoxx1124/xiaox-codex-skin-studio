import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { PRODUCT_FORK_VERSION } from "../src/constants.mjs";
import { WINDOWS_MANAGER_VERSION } from "../src/windows-manager-bridge.mjs";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");

test("package, skin runtime and native bridge use one fork version", async () => {
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  assert.equal(PRODUCT_FORK_VERSION, pkg.forkVersion);
  assert.equal(WINDOWS_MANAGER_VERSION, pkg.forkVersion);
  const nativeVersion = pkg.forkVersion.replace(/-local$/, "") + ".0";
  assert.ok((await readFile(join(root, "native", "windows-manager", "Program.cs"), "utf8")).includes(`AssemblyFileVersion("${nativeVersion}")`));
});

for (const [script, minimum] of [["skin-launcher.test.ps1", 18], ["native-skin-launcher.test.ps1", 8], ["controller-safety.test.ps1", 4]]) {
  test(`Windows ${script} verifies real entrypoints using isolated files and client fixtures`, { skip: process.platform !== "win32" }, async () => {
    const { stdout, stderr } = await run(join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(root, "test", "windows", script)],
      { cwd: root, windowsHide: true, timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
    assert.equal(stderr.trim(), "");
    const count = Number(/(\d+) tests passed/.exec(stdout)?.[1]);
    assert.ok(count >= minimum, `${script} did not complete its expected checks: ${stdout}`);
  });
}

test("WorkBuddy fixed launcher uses its own native executable, entrypoint, encoding and product route", async () => {
  const launcher = await readFile(join(root, "scripts", "windows", "lib", "skin-launcher.ps1"), "utf8");
  const entry = await readFile(join(root, "scripts", "windows", "open-workbuddy.ps1"), "utf8");
  const native = await readFile(join(root, "native", "windows-manager", "WorkBuddySkinLauncher.cs"), "utf8");
  const action = await readFile(join(root, "scripts", "windows", "studio-skin-action.ps1"), "utf8");
  for (const source of [launcher, entry, action]) assert.equal(source.charCodeAt(0), 0xfeff, "Windows PowerShell 5 requires a UTF-8 BOM");
  assert.match(launcher, /WorkBuddy（保留皮肤）\.lnk/);
  assert.match(launcher, /XiaoxWorkBuddyLauncher\.exe/);
  assert.match(launcher, /HeiGeCodexSkinStudio-workbuddy/);
  assert.match(launcher, /function Install-XiaoxSkinLauncher/);
  assert.match(launcher, /function Remove-XiaoxSkinLauncher/);
  assert.match(entry, /Get-XiaoxWorkBuddySkinLauncherRoute/);
  assert.match(entry, /Get-XiaoxSkinLauncherDefinition -Product workbuddy -Root/);
  assert.match(entry, /& \$node \$cli resume --app workbuddy/);
  assert.doesNotMatch(entry, /--app workbuddy resume/);
  assert.match(native, /open-workbuddy.ps1/);
  assert.match(native, /HEIGE_SKIN_APP"\] = "workbuddy"/);
  assert.match(action, /ValidateSet\("codex", "workbuddy"\)/);
  assert.match(action, /Install-XiaoxSkinLauncher -Root \$root -Product \$Product/);
  assert.match(action, /Remove-XiaoxSkinLauncher -Root \$root -Product \$Product/);
});

test("Studio creates the independent launch route only after verified Apply and removes it after restore", async () => {
  const source = await readFile(join(root, "scripts", "windows", "studio-skin-action.ps1"), "utf8");
  const completion = source.indexOf('if ($result.Completion -cne "complete")');
  assert.ok(completion >= 0 && source.indexOf("Install-XiaoxCodexSkinLauncher -Root $root", completion) > completion);
  assert.match(source, /Remove-XiaoxCodexSkinLauncher -Root \$root/);
  assert.match(source, /reopenLauncher/);
  assert.match(source, /皮肤已处理，但下次启动入口未能同步/);
  assert.doesNotMatch(source, /set-persistence["'\s]+true|Restart-Codex|Stop-Codex|Stop-Process/);
});
