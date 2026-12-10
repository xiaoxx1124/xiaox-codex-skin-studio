// Read-only diagnosis of the exact built payload. Never starts, stops or applies a client.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { validateBuildBoundReport } from "./record-windows-exe-verification.mjs";

if (process.platform !== "win32" || process.argv.length !== 2) throw new Error("This read-only diagnostic requires Windows and no arguments.");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build = JSON.parse(await readFile(join(root, "output/WINDOWS-EXE-BUILD.json"), "utf8"));
const self = JSON.parse(await readFile(join(root, ".inspection/xiaox-exe-self-test.json"), "utf8"));
validateBuildBoundReport(build, self, { label: "read-only diagnosis self-test", mode: "self-test" });
const executableHash = createHash("sha256");
for await (const chunk of createReadStream(join(root, "output", build.exe))) executableHash.update(chunk);
assert.equal(executableHash.digest("hex"), build.sha256);
const payloadRoot = await realpath(self.payloadRoot);
const load = (name) => import(pathToFileURL(join(payloadRoot, "src", name)));
const output = join(root, ".inspection/xiaox-apply-readiness.json");
const report = { schemaVersion: 1, ok: false, checkedAt: new Date().toISOString(),
  product: build.product, version: build.version, executableSha256: build.sha256,
  payloadSha256: build.payloadSha256, payloadRoot, readOnly: true, realClientChanges: false,
  liveSkinApplyTested: false, clientRestarted: false, applyReady: false };
try {
  const { queryWindowsRuntimeSnapshot, classifyWindowsPreflightSnapshot } = await load("windows-runtime.mjs");
  const { resolveStudioPaths } = await load("constants.mjs");
  const { readStudioState, readSessionState } = await load("state-store.mjs");
  const paths = resolveStudioPaths({ product: "codex" });
  const snapshot = await queryWindowsRuntimeSnapshot({ port: 9341,
    powershellPath: join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    commonScriptPath: join(payloadRoot, "scripts/windows/lib/common.ps1") });
  // Offline preflight deliberately rejects occupied ports. A live owned
  // connection must instead use the online classifier and verify its owner.
  const runtime = classifyWindowsPreflightSnapshot(snapshot, { port: 9341, requirePort: snapshot.listeners.length > 0 });
  const [state, session] = await Promise.all([readStudioState(paths.statePath), readSessionState(paths.sessionPath)]);
  report.app = { kind: snapshot.app.kind, productName: snapshot.app.productName, packageFullName: snapshot.app.packageFullName };
  report.process = runtime.process;
  report.listenerCount = snapshot.listeners.length;
  report.localState = { initialized: state !== null, selectedThemeId: state?.selectedThemeId ?? null,
    persistenceEnabled: state?.persistenceEnabled ?? false, mode: session?.mode ?? "unknown", activeThemeId: session?.activeThemeId ?? null };
  report.applyReady = runtime.process !== null && snapshot.listeners.length > 0;
  report.status = report.applyReady ? "existing-cdp-ready"
    : runtime.process === null ? "client-closed-can-launch" : "running-client-needs-debug-launch";
  report.reason = report.applyReady ? "Existing owned CDP can be used without restarting; actual theme application remains untested."
    : runtime.process === null ? "No Codex is running. Studio can start Codex with its theme connection on the next explicit Apply."
      : "The running Codex has no owned CDP connection. Studio cannot change this renderer in place. No client was stopped or launched. Manually exit Codex when ready, then click Apply in Studio.";
  report.ok = true;
} catch (error) { report.error = String(error.message).slice(0, 2000); }
await writeFile(output, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ ...report, report: output }, null, 2));
process.exitCode = report.ok ? 0 : 1;
