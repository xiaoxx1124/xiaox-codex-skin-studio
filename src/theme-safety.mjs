// Pure function shared by Node and the injected renderer.
export function safeThemeColors(input = {}) {
  const defaults = { accent: "#24c9d7", secondary: "#ef8fd3", surface: "#f7fbff", text: "#17344f" };
  const opaqueHex = (value, fallback) => {
    if (typeof value !== "string" || !/^#(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value)) return fallback;
    const expanded = value.length <= 5 ? "#" + [...value.slice(1)].map((digit) => digit + digit).join("") : value;
    if (expanded.length === 7) return expanded;
    const alpha = Number.parseInt(expanded.slice(7, 9), 16) / 255;
    return "#" + [1, 3, 5].map((offset) => Math.round(
      Number.parseInt(expanded.slice(offset, offset + 2), 16) * alpha
      + Number.parseInt(fallback.slice(offset, offset + 2), 16) * (1 - alpha),
    ).toString(16).padStart(2, "0")).join("");
  };
  const colors = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) =>
    [key, opaqueHex(input?.[key], fallback)]));
  const luminance = (hex) => {
    const rgb = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
      .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  const mix = (first, second, amount) => "#" + [1, 3, 5].map((offset) => Math.round(
    Number.parseInt(first.slice(offset, offset + 2), 16) * (1 - amount)
    + Number.parseInt(second.slice(offset, offset + 2), 16) * amount,
  ).toString(16).padStart(2, "0")).join("");
  const contrast = (first, second) => {
    const a = luminance(first), b = luminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const appearance = luminance(colors.surface) > 0.179 ? "light" : "dark";
  const lift = appearance === "light" ? "#000000" : "#ffffff";
  const surfaces = {
    surface: colors.surface,
    surfaceSecondary: mix(colors.surface, lift, 0.025),
    surfaceTertiary: mix(colors.surface, lift, 0.05),
    surfaceElevated: mix(colors.surface, "#ffffff", 0.025),
    surfaceElevatedSecondary: mix(colors.surface, lift, 0.035),
  };
  const minimum = (text) => Math.min(...Object.values(surfaces).map((surface) => contrast(text, surface)));
  if (Math.max(minimum("#000000"), minimum("#ffffff")) < 4.5) {
    // Mid-gray surfaces can straddle the black/white crossover. Flatten only
    // these tiny decorative variations so every panel still has readable ink.
    for (const key of Object.keys(surfaces)) surfaces[key] = colors.surface;
  }
  const adjusted = minimum(colors.text) < 4.5;
  if (adjusted) colors.text = ["#111111", "#ffffff", "#000000"].find((candidate) => minimum(candidate) >= 4.5)
    ?? ["#000000", "#ffffff"].sort((a, b) => minimum(b) - minimum(a))[0];
  const muted = (amount) => {
    for (let step = amount; step >= 0; step -= 0.025) {
      const candidate = mix(colors.text, colors.surface, step);
      if (minimum(candidate) >= 4.5) return candidate;
    }
    return colors.text;
  };
  let link = colors.text;
  for (let step = 0; step <= 20; step += 1) {
    const candidate = mix(colors.accent, colors.text, step / 20);
    if (minimum(candidate) >= 4.5) { link = candidate; break; }
  }
  const onAccent = contrast("#111111", colors.accent) >= 4.5 ? "#111111"
    : contrast("#ffffff", colors.accent) >= 4.5 ? "#ffffff" : "#000000";
  return { colors, adjusted, appearance, palette: { ...surfaces, secondaryText: muted(0.2), tertiaryText: muted(0.3), link, onAccent } };
}

// These are never applied as colors: the renderer fills them from its own
// validated palette when generating a local custom theme from the CSS template.
export const THEME_PALETTE_SENTINELS = Object.freeze({
  surfaceSecondary: "#0b0c0d", surfaceTertiary: "#0e0f10", surfaceElevated: "#111213",
  surfaceElevatedSecondary: "#141516", secondaryText: "#171819", tertiaryText: "#1a1b1c",
  link: "#1d1e1f", onAccent: "#202122", appearance: "heige-theme-scheme-sentinel",
});
