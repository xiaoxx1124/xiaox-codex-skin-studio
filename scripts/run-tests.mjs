import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const testDirectory = fileURLToPath(new URL("../test", import.meta.url));

// These suites exercise launchd, plutil, Swift, POSIX process identity and
// macOS installation transactions. They remain in the full Linux CI matrix,
// but cannot provide meaningful native acceptance on a Windows host.
const darwinOnlyTests = new Set([
  "install-transaction.test.mjs",
  "legacy-migration-coordinator.test.mjs",
  "live-macos-acceptance-adapters.test.mjs",
  "macos-app-repair.test.mjs",
  "macos-install-coordinator.test.mjs",
  "macos-install-journal.test.mjs",
  "macos-launch-agent.integration.test.mjs",
  "macos-launch-agent.test.mjs",
  "macos-launcher-recovery.test.mjs",
  "macos-launcher-scripts.test.mjs",
  "macos-launcher.test.mjs",
  "macos-state-root.test.mjs",
  "native-macos-launcher.test.mjs",
  "scripts.test.mjs",
]);

const files = (await readdir(testDirectory, { withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name.endsWith(".test.mjs"))
  .map((entry) => entry.name)
  .filter((name) => process.platform !== "win32" || !darwinOnlyTests.has(name))
  .sort((left, right) => left.localeCompare(right, "en"))
  .map((name) => fileURLToPath(new URL(`../test/${name}`, import.meta.url)));

if (files.length === 0) throw new Error("No test files were selected");

// Several real Windows suites spawn ACL and PowerShell workers with finite
// deadlines. Running every file at the machine's CPU count can starve those
// workers and produce false timeouts, so serialize only the Windows host run.
const args = ["--test", ...process.argv.slice(2)];
if (process.platform === "win32") args.push("--test-concurrency=1");
args.push(...files);

const child = spawn(process.execPath, args, {
  stdio: "inherit",
  shell: false,
  windowsHide: true,
});
child.once("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  if (signal) console.error(`Test runner received ${signal}`);
  process.exitCode = code ?? 1;
});
