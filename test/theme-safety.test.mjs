import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { Window } from "happy-dom";
import { buildSkinCss } from "../src/skin-css.mjs";
import { buildSkinMenuScript, CSS_SENTINELS } from "../src/skin-menu.mjs";
import { safeThemeColors, THEME_PALETTE_SENTINELS } from "../src/theme-safety.mjs";

const luminance = (hex) => {
  const rgb = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
};
const contrast = (first, second) => {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};
const assertReadable = (colors, label) => {
  const adaptive = safeThemeColors(colors);
  for (const key of ["surface", "surfaceSecondary", "surfaceTertiary", "surfaceElevated", "surfaceElevatedSecondary"]) {
    for (const text of [adaptive.colors.text, adaptive.palette.secondaryText, adaptive.palette.tertiaryText, adaptive.palette.link]) {
      assert.ok(contrast(text, adaptive.palette[key]) >= 4.5, `${label}: ${text} against ${key}=${adaptive.palette[key]}`);
    }
  }
  assert.ok(contrast(adaptive.palette.onAccent, adaptive.colors.accent) >= 4.5, `${label}: on-accent text`);
  return adaptive;
};

test("all bundled palettes have readable primary, secondary, tertiary, link and solid-button colors", async () => {
  const root = new URL("../themes/", import.meta.url);
  const directories = await readdir(root, { withFileTypes: true });
  let count = 0;
  for (const directory of directories) {
    if (!directory.isDirectory()) continue;
    const theme = JSON.parse(await readFile(new URL(`${directory.name}/theme.json`, root), "utf8"));
    const adaptive = assertReadable(theme.colors, theme.id);
    const css = buildSkinCss({ theme, heroDataUrl: "data:image/png;base64,AAAA" });
    assert.ok(css.includes(`color-scheme: ${adaptive.appearance}`));
    assert.ok(css.includes(`--heige-text-secondary: ${adaptive.palette.secondaryText}`));
    count += 1;
  }
  assert.equal(count, 13);
});

test("custom palettes around every gray crossover and deterministic color samples remain readable", () => {
  for (let value = 0; value <= 255; value += 1) {
    const gray = "#" + value.toString(16).padStart(2, "0").repeat(3);
    assertReadable({ surface: gray, text: gray, accent: gray }, `gray ${value}`);
  }
  let seed = 1729;
  const randomHex = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return "#" + (seed & 0xffffff).toString(16).padStart(6, "0");
  };
  for (let index = 0; index < 512; index += 1) {
    assertReadable({ surface: randomHex(), text: randomHex(), accent: randomHex() }, `sample ${index}`);
  }
});

test("valid short and alpha hex colors are normalized to opaque safe theme colors", () => {
  assert.equal(safeThemeColors({ accent: "#abc" }).colors.accent, "#aabbcc");
  assert.equal(safeThemeColors({ accent: "#abcd" }).colors.accent.length, 7);
  assert.equal(safeThemeColors({ accent: "#123456ff" }).colors.accent, "#123456");
  assert.equal(safeThemeColors({ accent: "#12345600" }).colors.accent, "#24c9d7");
  assertReadable({ surface: "#7777", text: "#eeeeee55", accent: "#ff09" }, "alpha palette");
});

test("modern neutral surfaces and controls use paired tokens while semantic terminal and diff colors are preserved", () => {
  const css = buildSkinCss({ theme: { id: "paired" }, heroDataUrl: "data:image/png;base64,AAAA" });
  for (const name of ["surface", "surface-secondary", "surface-tertiary", "surface-elevated", "surface-elevated-secondary", "surface-card", "surface-canvas", "surface-recovery", "codex-application-menu", "background-execution-output", "text-execution-traceback", "background-callout-surface", "background-primary-soft", "background-primary-soft-active", "background-secondary-soft", "background-secondary-solid", "background-tooltip"]) {
    assert.match(css, new RegExp(`--color-${name}: var\\(--heige-[a-z-]+\\) !important;`));
  }
  for (const name of ["background-accent-solid", "background-accent-solid-hover", "background-accent-solid-active", "background-accent-action", "background-accent-action-hover", "background-accent-action-active"]) {
    assert.ok(css.includes(`--color-${name}: var(--heige-accent) !important;`));
  }
  assert.ok(css.includes("--color-text-primary-solid: var(--heige-surface) !important;"));
  assert.ok(css.includes("--color-text-accent-solid: var(--heige-on-accent) !important;"));
  for (const selector of ['[data-codex-approval-surface]', '[data-summary-panel-variant]', '[role="menu"]', '[role="dialog"]']) {
    assert.ok(css.includes(selector));
  }
  assert.match(css, /\[data-app-action-sidebar-project-row\]\s*\{[^}]*color:\s*var\(--heige-text\)\s*!important/s);
  assert.match(css, /\[data-app-action-sidebar-project-row\]\s+\[data-marquee-text\],\s*\[data-app-action-sidebar-project-row\]\s+\[data-marquee-text\]\s+\*\s*\{[^}]*color:\s*var\(--heige-text\)\s*!important/s);
  assert.doesNotMatch(css, /--color-(?:codex-terminal|codex-diff|text-(?:success|danger|caution|info))[a-z-]*\s*:/);
});

test("the actual injected custom-theme path resolves derived palette sentinels once using the user's palette", async () => {
  const bytes = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  bytes.writeUInt32BE(13, 8); bytes.write("IHDR", 12); bytes.writeUInt32BE(1, 16); bytes.writeUInt32BE(1, 20);
  const hero = "data:image/png;base64," + bytes.toString("base64");
  const template = buildSkinCss({
    theme: { id: CSS_SENTINELS.id, colors: Object.fromEntries(["accent", "secondary", "surface", "text"].map((key) => [key, CSS_SENTINELS[key]])) },
    heroDataUrl: CSS_SENTINELS.hero, paletteTemplate: true,
  });
  for (const colors of [
    { accent: "#0b0c0d", secondary: "#010203", surface: "#fef3e7", text: "#18222f" },
    { accent: "#88ddff", secondary: "#f0aadd", surface: "#091322", text: "#e1eeff" },
  ]) {
    const window = new Window({ url: "app://-/index.html" });
    try {
      window.localStorage.setItem("heigeCodexCustomTheme", JSON.stringify({ name: "custom", dataUrl: hero, colors }));
      window.localStorage.setItem("heigeCodexSkinSelected", "custom-upload");
      const verified = window.eval(buildSkinMenuScript({ styleId: "palette-test-style", menuId: "palette-test-menu", currentVersion: "5.5.18", activeId: null, entries: [{ id: "unused", css: "html{}" }], preferStored: true, cssTemplate: template }));
      const css = window.document.getElementById("palette-test-style").textContent;
      const adaptive = assertReadable(colors, "custom renderer");
      assert.ok(css.includes(`--heige-accent: ${colors.accent};`), "real colors equal to a sentinel must not be replaced twice");
      assert.ok(css.includes(`--heige-secondary: ${colors.secondary};`));
      assert.ok(css.includes(`--heige-surface: ${colors.surface};`));
      assert.ok(css.includes(`color-scheme: ${adaptive.appearance}`));
      assert.ok(css.includes(`--heige-text-secondary: ${adaptive.palette.secondaryText};`));
      assert.ok(css.includes(`--heige-surface-elevated: ${adaptive.palette.surfaceElevated};`));
      assert.ok(css.includes(hero));
      for (const [key, sentinel] of Object.entries(THEME_PALETTE_SENTINELS)) {
        if (Object.values(colors).includes(sentinel)) continue;
        assert.ok(!css.includes(sentinel), `unresolved ${key} sentinel`);
      }
      await verified;
    } finally {
      window.__heigeCodexSkinRuntime?.dispose();
      await window.happyDOM.close();
    }
  }
});
