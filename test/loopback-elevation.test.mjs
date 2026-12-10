import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("loopback elevation treats apostrophes in paths as data, never PowerShell source", async () => {
  const bat = await readFile(new URL("../scripts/windows/enable-loopback.bat", import.meta.url), "utf8");
  const ps1 = await readFile(new URL("../scripts/windows/enable-loopback.ps1", import.meta.url), "utf8");
  assert.doesNotMatch(bat, /-Command\b/i);
  assert.match(bat, /-File "%~dp0enable-loopback\.ps1" -Elevate/);
  assert.match(ps1, /\$PSCommandPath/);
  assert.match(ps1, /-Verb RunAs -WindowStyle Hidden -Wait -PassThru/);
  assert.match(ps1, /\$child\.ExitCode -ne 0/);
});
