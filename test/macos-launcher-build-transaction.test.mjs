import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out waiting for the delayed fake compiler");
}

test("native build waits for both architectures before failure cleanup", {
  skip: process.platform !== "darwin" && "the production build transaction requires /bin/zsh",
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "heige-build-transaction-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  const source = join(root, "native", "macos-launcher", "main.swift");
  const fakeBin = join(root, "fake-bin");
  await Promise.all([
    mkdir(scripts, { recursive: true }),
    mkdir(join(root, "assets", "launcher"), { recursive: true }),
    mkdir(join(source, ".."), { recursive: true }),
    mkdir(fakeBin, { recursive: true }),
  ]);
  await writeFile(source, "// deterministic build fixture\n");

  const eventLog = join(root, "events.txt");
  const swiftc = join(fakeBin, "swiftc");
  const xcrun = join(fakeBin, "xcrun");
  const lipo = join(fakeBin, "lipo");
  await writeFile(swiftc, `#!/bin/zsh
set -u
target=""
output=""
while (( $# > 0 )); do
  case "$1" in
    -target) target="$2"; shift 2 ;;
    -o) output="$2"; shift 2 ;;
    *) shift ;;
  esac
done
print -r -- "start:$target" >> "$HEIGE_TEST_EVENT_LOG"
print -r -- "temp:${"$"}{output:A:h}" >> "$HEIGE_TEST_EVENT_LOG"
if [[ "$target" == arm64-* ]]; then
  print -r -- "fail:arm64" >> "$HEIGE_TEST_EVENT_LOG"
  exit 42
fi
/bin/sleep 0.4
if [[ -d "${"$"}{output:A:h}" ]]; then
  print -r -- "x86-exit-before-cleanup" >> "$HEIGE_TEST_EVENT_LOG"
else
  print -r -- "cleanup-before-x86-exit" >> "$HEIGE_TEST_EVENT_LOG"
fi
print -r -- "exit:x86_64" >> "$HEIGE_TEST_EVENT_LOG"
exit 0
`, { mode: 0o755 });
  await writeFile(xcrun, `#!/bin/zsh
if [[ "$1" == "--find" ]]; then
  print -r -- "$HEIGE_TEST_SWIFTC"
else
  print -r -- "/fake-sdk"
fi
`, { mode: 0o755 });
  await writeFile(lipo, `#!/bin/zsh
print -r -- "unexpected-lipo" >> "$HEIGE_TEST_EVENT_LOG"
exit 99
`, { mode: 0o755 });

  const original = await readFile(join(repositoryRoot, "scripts", "build-macos-launcher.command"), "utf8");
  // Replace only absolute tool lookup paths; wait/trap transaction code runs verbatim.
  const build = original.replaceAll("/usr/bin/xcrun", xcrun).replaceAll("/usr/bin/lipo", lipo);
  const buildPath = join(scripts, "build-macos-launcher.command");
  await writeFile(buildPath, build, { mode: 0o755 });

  await assert.rejects(execFileAsync("/bin/zsh", [buildPath], {
    env: { ...process.env, HEIGE_TEST_EVENT_LOG: eventLog, HEIGE_TEST_SWIFTC: swiftc },
    timeout: 10_000,
  }));
  await waitFor(async () => (await readFile(eventLog, "utf8")).includes("exit:x86_64"));
  const events = await readFile(eventLog, "utf8");
  assert.match(events, /fail:arm64/);
  assert.match(events, /x86-exit-before-cleanup/);
  assert.doesNotMatch(events, /cleanup-before-x86-exit|unexpected-lipo/);
  const tempLine = events.split("\n").find((line) => line.startsWith("temp:"));
  assert.ok(tempLine);
  assert.equal(existsSync(tempLine.slice("temp:".length)), false, "EXIT trap cleans after the delayed compiler exits");
});
