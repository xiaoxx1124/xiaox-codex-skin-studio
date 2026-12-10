import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { arch, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const sourceUrl = new URL("../native/macos-launcher/main.swift", import.meta.url);
const sourcePath = fileURLToPath(sourceUrl);

test("ProcessRunner uses a monotonic deadline and only its owned process group", async () => {
  const source = await readFile(sourceUrl, "utf8");
  assert.match(source, /case timeout\(TimeInterval\)/);
  assert.match(source, /DispatchTime\.now\(\)\.uptimeNanoseconds/);
  assert.match(source, /POSIX_SPAWN_SETPGROUP/);
  assert.match(source, /kill\(-pid, SIGKILL\)/);
  assert.match(source, /waitpid\(pid, &status, WNOHANG \| WNOWAIT\)/);
  assert.match(source, /group\.wait\(timeout:/);
  const waitForProcess = source.match(/private static func waitForProcess\([\s\S]*?\n    \}/)?.[0];
  assert.ok(waitForProcess, "waitForProcess implementation not found");
  assert.doesNotMatch(waitForProcess, /terminateOwnedProcessGroup|reapAfterTermination/);
  assert.doesNotMatch(source, /process\.waitUntilExit\(\)/);
  assert.doesNotMatch(source, /group\.wait\(\)/);
});

test("mixed repair outcomes reload only successful products and retain failures", async () => {
  const source = await readFile(sourceUrl, "utf8");
  assert.match(source, /struct RepairOutcome/);
  assert.match(source, /failures\.isEmpty \? \.queued : \.reload/);
  assert.match(source, /case \.reload:\s*self\.loadState\(definition\)/);
  assert.match(source, /case \.failure\(let failure\):\s*self\.cards\[definition\.id\]\?\.showActionFailure\(failure\)/);
  assert.match(source, /if failures\.isEmpty && !successes\.isEmpty \{ NSApp\.terminate\(nil\) \}/);
  assert.match(source, /case \.failure\(let error\):\s*self\.actionInFlight = false\s*card\.showActionFailure/);
});

test("native launcher executes deterministic timeout and mixed-repair regressions", {
  skip: process.platform === "darwin" ? false : "requires Swift/AppKit on macOS",
}, async (t) => {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "native-launcher-regression-"));
  t.after(async () => { await rm(temporaryDirectory, { recursive: true, force: true }); });

  const hangingFixture = path.join(temporaryDirectory, "never-exits.zsh");
  await writeFile(hangingFixture, `#!/bin/zsh
/bin/sleep 60 &
child=$!
print -r -- "$$ $child" > "$1"
print -r -- "fixture stdout"
print -u2 -r -- "fixture stderr"
while true; do /bin/sleep 60; done
`);
  const exitFixture = path.join(temporaryDirectory, "exit-status.zsh");
  await writeFile(exitFixture, `#!/bin/zsh
print -r -- "stdout-compatible"
print -u2 -r -- "stderr-compatible"
exit 7
`);
  const exitedPipeFixture = path.join(temporaryDirectory, "exited-leader-open-pipes.zsh");
  await writeFile(exitedPipeFixture, `#!/bin/zsh
setopt NO_HUP
/bin/sleep 60 &
child=$!
print -r -- "$$ $child" > "$1"
exit 0
`);
  await Promise.all([
    chmod(hangingFixture, 0o700),
    chmod(exitFixture, 0o700),
    chmod(exitedPipeFixture, 0o700),
  ]);

  const harnessPath = path.join(temporaryDirectory, "LauncherRegressionHarness.swift");
  await writeFile(harnessPath, `import AppKit
import Darwin
import Foundation

enum HarnessFailure: Error {
    case assertion(String)
}

func expect(_ condition: @autoclosure () -> Bool, _ message: String) throws {
    if !condition() { throw HarnessFailure.assertion(message) }
}

@main
struct LauncherRegressionHarness {
    static func main() {
        do {
            try run()
            print("native launcher regressions passed")
        } catch {
            FileHandle.standardError.write(Data("\\(error)\\n".utf8))
            exit(1)
        }
    }

    static func run() throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let pidFile = root.appendingPathComponent("fixture-pids.txt")
        let started = DispatchTime.now().uptimeNanoseconds
        var didTimeout = false
        // A generation change models numeric PID/PGID reuse immediately after reap.
        // The old double-termination path records signals for generations [0, 1].
        var processGeneration = 0
        var timeoutSignals: [Int] = []
        var timeoutReaps = 0
        var timeoutOperations = ProcessRunner.Operations.system
        timeoutOperations.terminateGroup = { pid in
            timeoutSignals.append(processGeneration)
            ProcessRunner.Operations.system.terminateGroup(pid)
        }
        timeoutOperations.reap = { pid in
            timeoutReaps += 1
            ProcessRunner.Operations.system.reap(pid)
            processGeneration += 1
        }
        do {
            _ = try ProcessRunner.run(
                executable: root.appendingPathComponent("never-exits.zsh"),
                arguments: [pidFile.path],
                currentDirectory: root,
                timeout: 0.3,
                operations: timeoutOperations
            )
        } catch let error as LauncherError {
            if case .timeout = error {
                didTimeout = true
            } else {
                throw error
            }
        }
        let elapsed = Double(DispatchTime.now().uptimeNanoseconds - started) / 1_000_000_000
        try expect(didTimeout, "never-exiting fixture did not return LauncherError.timeout")
        try expect(elapsed < 5, "timeout returned too late: \\(elapsed)")
        try expect(timeoutSignals == [0], "timeout signaled a reused PID/PGID generation: \\(timeoutSignals)")
        try expect(timeoutReaps == 1, "timeout reaped the child more than once: \\(timeoutReaps)")

        let pids = try String(contentsOf: pidFile, encoding: .utf8)
            .split(whereSeparator: { $0.isWhitespace })
            .compactMap { Int32($0) }
        try expect(pids.count == 2, "fixture did not publish parent and child PIDs")
        for pid in pids {
            var alive = true
            for _ in 0..<100 {
                if kill(pid, 0) == -1 && errno == ESRCH {
                    alive = false
                    break
                }
                usleep(20_000)
            }
            try expect(!alive, "owned fixture process survived timeout: \\(pid)")
        }

        var normalExitSignals = 0
        var normalExitReaps = 0
        var normalExitOperations = ProcessRunner.Operations.system
        normalExitOperations.terminateGroup = { pid in
            normalExitSignals += 1
            ProcessRunner.Operations.system.terminateGroup(pid)
        }
        normalExitOperations.reap = { pid in
            ProcessRunner.Operations.system.reap(pid)
            normalExitReaps += 1
        }
        let output = try ProcessRunner.run(
            executable: root.appendingPathComponent("exit-status.zsh"),
            arguments: [],
            currentDirectory: root,
            timeout: 2,
            operations: normalExitOperations
        )
        try expect(output.status == 7, "exit status compatibility changed")
        try expect(String(decoding: output.stdout, as: UTF8.self).contains("stdout-compatible"), "stdout compatibility changed")
        try expect(String(decoding: output.stderr, as: UTF8.self).contains("stderr-compatible"), "stderr compatibility changed")
        try expect(normalExitSignals == 0, "normal EOF unexpectedly signaled its process group")
        try expect(normalExitReaps == 1, "normal EOF did not reap exactly once: \\(normalExitReaps)")

        var nonEintrSignals = 0
        var nonEintrReaps = 0
        var nonEintrOperations = ProcessRunner.Operations.system
        nonEintrOperations.wait = { _, _ in
            errno = ECHILD
            return -1
        }
        nonEintrOperations.terminateGroup = { pid in
            nonEintrSignals += 1
            ProcessRunner.Operations.system.terminateGroup(pid)
        }
        nonEintrOperations.reap = { pid in
            nonEintrReaps += 1
            ProcessRunner.Operations.system.reap(pid)
        }
        do {
            _ = try ProcessRunner.run(
                executable: root.appendingPathComponent("never-exits.zsh"),
                arguments: [pidFile.path],
                currentDirectory: root,
                timeout: 2,
                operations: nonEintrOperations
            )
            try expect(false, "injected non-EINTR wait error unexpectedly succeeded")
        } catch let error as NSError {
            try expect(error.domain == NSPOSIXErrorDomain && error.code == Int(ECHILD), "non-EINTR error changed: \\(error)")
        }
        try expect(nonEintrSignals == 1, "non-EINTR path terminated more than once: \\(nonEintrSignals)")
        try expect(nonEintrReaps == 1, "non-EINTR path reaped more than once: \\(nonEintrReaps)")

        // If the normal wait reaps the leader, this probe observes ECHILD and
        // advances the generation. A pipe timeout must still signal generation 0.
        var exitedPipeGeneration = 0
        var exitedPipeSignals: [Int] = []
        var exitedPipeReaps = 0
        var exitedPipeOperations = ProcessRunner.Operations.system
        exitedPipeOperations.wait = { pid, status in
            let result = ProcessRunner.Operations.system.wait(pid, &status)
            if result == pid {
                var probeStatus: Int32 = 0
                let probe = waitpid(pid, &probeStatus, WNOHANG | WNOWAIT)
                if probe == -1 && errno == ECHILD { exitedPipeGeneration += 1 }
            }
            return result
        }
        exitedPipeOperations.terminateGroup = { pid in
            exitedPipeSignals.append(exitedPipeGeneration)
            ProcessRunner.Operations.system.terminateGroup(pid)
        }
        exitedPipeOperations.reap = { pid in
            ProcessRunner.Operations.system.reap(pid)
            exitedPipeGeneration += 1
            exitedPipeReaps += 1
        }
        var exitedPipeDidTimeOut = false
        do {
            _ = try ProcessRunner.run(
                executable: root.appendingPathComponent("exited-leader-open-pipes.zsh"),
                arguments: [pidFile.path],
                currentDirectory: root,
                timeout: 0.3,
                operations: exitedPipeOperations
            )
        } catch LauncherError.timeout {
            exitedPipeDidTimeOut = true
        }
        try expect(exitedPipeDidTimeOut, "exited leader with open pipes did not time out")
        try expect(exitedPipeSignals == [0], "signal followed normal leader reap/PGID generation advance: \\(exitedPipeSignals)")
        try expect(exitedPipeReaps == 1, "exited-leader pipe timeout reaped more than once: \\(exitedPipeReaps)")
        let exitedPipePids = try String(contentsOf: pidFile, encoding: .utf8)
            .split(whereSeparator: { $0.isWhitespace })
            .compactMap { pid_t($0) }
        try expect(exitedPipePids.count == 2, "exited-leader fixture did not publish parent and child PIDs")
        for ownedPid in exitedPipePids {
            var alive = true
            for _ in 0..<100 {
                if kill(ownedPid, 0) == -1 && errno == ESRCH {
                    alive = false
                    break
                }
                usleep(20_000)
            }
            try expect(!alive, "exited-leader fixture process survived: \\(ownedPid)")
        }

        let codexSuccess = RepairOutcome(successes: ["Codex"], failures: ["WorkBuddy：injected failure"])
        try expect(codexSuccess.action(for: .codex) == .reload, "Codex success was not reloaded")
        try expect(codexSuccess.action(for: .workbuddy) == .failure("WorkBuddy：injected failure"), "WorkBuddy failure was lost")
        let workbuddySuccess = RepairOutcome(successes: ["WorkBuddy"], failures: ["Codex：injected failure"])
        try expect(workbuddySuccess.action(for: .workbuddy) == .reload, "WorkBuddy success was not reloaded")
        try expect(workbuddySuccess.action(for: .codex) == .failure("Codex：injected failure"), "Codex failure was lost")

        _ = NSApplication.shared
        NSApp.setActivationPolicy(.prohibited)
        let codex = ProductDefinition.all.first { $0.id == .codex }!
        let workbuddy = ProductDefinition.all.first { $0.id == .workbuddy }!
        let codexCard = ProductCardView(definition: codex)
        codexCard.showRepairQueued()
        try expect(controlsEnabled(codexCard) == false, "fixture precondition: queued card should be disabled")
        codexCard.showReady(state(for: codex))
        try expect(controlsEnabled(codexCard) == true, "reloaded Codex controls stayed disabled")
        codexCard.showOpening()
        codexCard.showActionFailure(LauncherError.timeout(0.3).localizedDescription)
        try expect(controlsEnabled(codexCard) == true, "timeout did not restore Codex controls")
        let codexErrorLabel = Mirror(reflecting: codexCard).descendant("errorLabel") as? NSTextField
        try expect(codexErrorLabel?.isHidden == false, "timeout error was hidden")
        try expect(codexErrorLabel?.stringValue.contains("超时") == true, "timeout error was not explicit")

        let workbuddyCard = ProductCardView(definition: workbuddy)
        workbuddyCard.showReady(state(for: workbuddy))
        workbuddyCard.showRepairing()
        workbuddyCard.showActionFailure("WorkBuddy：injected failure")
        try expect(controlsEnabled(workbuddyCard) == true, "failed WorkBuddy controls were not restored")
        let errorLabel = Mirror(reflecting: workbuddyCard).descendant("errorLabel") as? NSTextField
        try expect(errorLabel?.isHidden == false, "failed WorkBuddy error was hidden")
        try expect(errorLabel?.stringValue.contains("injected failure") == true, "failed WorkBuddy error changed")
    }

    static func state(for definition: ProductDefinition) -> LauncherProductState {
        LauncherProductState(
            schemaVersion: 1,
            product: definition.id.rawValue,
            productName: definition.title,
            appInstalled: true,
            appPath: "/Applications/Fixture.app",
            themeId: "fixture",
            themeName: "Fixture",
            mode: definition.id == .codex ? "session" : "one-shot"
        )
    }

    static func controlsEnabled(_ card: ProductCardView) -> Bool? {
        let mirror = Mirror(reflecting: card)
        let action = mirror.descendant("actionButton") as? NSButton
        let close = mirror.descendant("closeButton") as? NSButton
        guard let action, let close else { return nil }
        return action.isEnabled && close.isEnabled
    }
}
`);

  const { stdout: swiftcPath } = await execFileAsync("/usr/bin/xcrun", ["--find", "swiftc"]);
  const { stdout: sdkPath } = await execFileAsync("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-path"]);
  const executablePath = path.join(temporaryDirectory, "launcher-regression");
  const target = arch() === "arm64" ? "arm64-apple-macos13.0" : "x86_64-apple-macos13.0";
  // @main cannot share a module with a file literally named main.swift.
  const sourceCopyPath = path.join(temporaryDirectory, "LauncherSource.swift");
  await copyFile(sourcePath, sourceCopyPath);
  await execFileAsync(swiftcPath.trim(), [
    "-swift-version", "5",
    "-D", "NATIVE_LAUNCHER_TESTING",
    "-sdk", sdkPath.trim(),
    "-target", target,
    sourceCopyPath,
    harnessPath,
    "-o", executablePath,
  ], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
  const { stdout } = await execFileAsync(executablePath, [temporaryDirectory], {
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  assert.match(stdout, /native launcher regressions passed/);
});
