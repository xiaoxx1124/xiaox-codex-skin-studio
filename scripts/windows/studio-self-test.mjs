// Read-only executable payload verification, isolated from the user's clients.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_FORK_VERSION, PRODUCT_NAME } from "../../src/constants.mjs";
import { createWindowsStudioSkins } from "../../src/windows-studio-skins.mjs";
import { WEBP_DECODER_SHA256 } from "../../src/windows-image-preview.mjs";
import { verifyWindowsNativeRuntimeFiles } from "../../src/windows-native-runtime.mjs";

const payloadRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// No directory is created. These paths cannot resolve to the user's normal state.
const pkg = JSON.parse(await readFile(join(payloadRoot, "package.json"), "utf8"));
assert.equal(PRODUCT_NAME, "Xiaox Codex Skin Studio");
assert.equal(pkg.displayName, PRODUCT_NAME);
assert.equal(pkg.forkVersion, PRODUCT_FORK_VERSION);
const products = {};
const isolatedRoot = join(payloadRoot, ".isolated-self-test-state-not-created");
const sharedUserThemesRoot = join(isolatedRoot, "HeiGeCodexSkinStudio", "themes");
for (const product of ["codex", "workbuddy"]) {
  const stateRoot = join(isolatedRoot, product === "codex" ? "HeiGeCodexSkinStudio" : "HeiGeCodexSkinStudio-workbuddy");
  const paths = { stateRoot, statePath: join(stateRoot, "state.json"), sessionPath: join(stateRoot, "session.json"), userThemesRoot: sharedUserThemesRoot };
  const skins = createWindowsStudioSkins({ payloadRoot, product, paths, readState: async () => null, readSession: async () => null });
  try {
    const gallery = await skins.request({ action: "skin-list", params: {} });
    assert.equal(gallery.themes.length, 13);
    assert.equal(gallery.state.initialized, false);
    assert.ok(gallery.themes.every((theme) => theme.origin === "bundled" && !theme.previewUnavailable && theme.previewDataUrl.startsWith("data:image/png;base64,")));
    products[product] = { themeCount: gallery.themes.length, pngPreviewCount: gallery.themes.length, stateInitialized: false };
  } finally { await skins.close(); }
}
const decoder = await readFile(join(payloadRoot, "runtime", "webp", "dwebp.exe"));
assert.equal(createHash("sha256").update(decoder).digest("hex"), WEBP_DECODER_SHA256);
const nativeRuntime = await verifyWindowsNativeRuntimeFiles(payloadRoot);
process.stdout.write(JSON.stringify({ ok: true, product: PRODUCT_NAME, version: pkg.forkVersion, themeCount: 13, pngPreviewCount: 13,
  products, independentProductLibraries: true, webpDecoderVerified: true, nativeRuntime, realClientChanges: false }));
