import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

test("Windows bootstrap entrypoints pass cold-start, compensation and lifecycle fixtures", { skip: process.platform !== "win32" }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  // These tests inject process and launch providers. Policies are scoped by
  // each fixture, rather than inherited from the Codex hosting the test run.
  const env = { ...process.env };
  delete env.HEIGE_SKIN_NO_RESTART;
  const { stdout, stderr } = await promisify(execFile)(
    join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(root, "test", "windows", "entrypoints.test.ps1")],
    { cwd: root, env, windowsHide: true, timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
  assert.equal(stderr.trim(), "");
  assert.ok(Number(/(\d+) tests passed/.exec(stdout)?.[1]) >= 106, stdout);
});
