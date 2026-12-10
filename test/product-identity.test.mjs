import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("exposes the approved product identity and studio paths", async () => {
  const {
    CODEX_RENDERER_ORIGIN,
    DEFAULT_CDP_PORT,
    DEFAULT_THEME_ID,
    EXPECTED_BUNDLE_ID,
    EXPECTED_TEAM_ID,
    NATIVE_THEME_ID,
    PRODUCT_ID,
    PRODUCT_NAME,
    PRODUCT_FORK_VERSION,
    STATE_SCHEMA_VERSION,
    THEME_SCHEMA_VERSION,
    resolveStudioPaths,
  } = await import("../src/constants.mjs");

  assert.equal(PRODUCT_ID, "heige-codex-skin-studio");
  assert.equal(PRODUCT_NAME, "Xiaox Codex Skin Studio");
  const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  assert.equal(PRODUCT_FORK_VERSION, packageJson.forkVersion);
  assert.match(PRODUCT_FORK_VERSION, /^\d+\.\d+\.\d+-local$/);
  assert.equal(STATE_SCHEMA_VERSION, 2);
  assert.equal(THEME_SCHEMA_VERSION, 1);
  assert.equal(NATIVE_THEME_ID, "__heige_native__");
  assert.equal(CODEX_RENDERER_ORIGIN, "app://-");
  assert.equal(DEFAULT_THEME_ID, "miku-488137");
  assert.equal(DEFAULT_CDP_PORT, 9341);
  assert.equal(EXPECTED_BUNDLE_ID, "com.openai.codex");
  assert.equal(EXPECTED_TEAM_ID, "2DC432GLL2");
  const stateRoot = posix.join("/Users/example", "Library", "Application Support", "HeiGeCodexSkinStudio");
  assert.deepEqual(resolveStudioPaths({ home: "/Users/example", platform: "darwin", env: {} }), {
    installRoot: posix.join("/Users/example", ".codex", "heige-codex-skin-studio"),
    stateRoot,
    statePath: posix.join(stateRoot, "state.json"),
    sessionPath: posix.join(stateRoot, "session.json"),
    transitionPath: posix.join(stateRoot, "transition.json"),
    lockPath: posix.join(stateRoot, "operation.lock"),
    logPath: posix.join(stateRoot, "injector.log"),
    userThemesRoot: posix.join(stateRoot, "themes"),
  });
});

test("uses the approved package identity without ASAR runtime modules", async () => {
  const [packageJson, packageLock, readme] = await Promise.all([
    readFile(join(root, "package.json"), "utf8").then(JSON.parse),
    readFile(join(root, "package-lock.json"), "utf8").then(JSON.parse),
    readFile(join(root, "README.md"), "utf8"),
  ]);

  assert.equal(packageJson.name, "heige-codex-skin-studio");
  assert.equal(packageJson.version, "5.5.18");
  assert.equal(packageLock.version, "5.5.18");
  assert.equal(packageLock.packages?.[""]?.version, "5.5.18");
  assert.doesNotMatch(readme, /v\d+\.\d+\.\d+\s+for Windows/i);
  assert.match(readme, /releases\/latest/);
  assert.equal(packageJson.type, "module");
  assert.equal(existsSync(join(root, "src/asar.mjs")), false);
  assert.equal(existsSync(join(root, "src/theme-patch.mjs")), false);
});
