import { HEX_COLOR } from "./constants.mjs";
import { safeThemeColors, THEME_PALETTE_SENTINELS } from "./theme-safety.mjs";

// 50 档是旧版视觉基准；数值越大，遮罩越通透。百分比下限保护文字阅读。
export const TRANSPARENCY = {
  defaultValue: 50,
  minOpacity: 60,
  factor: 0.4,
  surfaces: {
    surface: 90,
    panel: 94,
    "root-side": 96,
    "root-bottom": 78,
    sidebar: 88,
    main: 74,
    readability: 90,
    composer: 80,
  },
};

const DEFAULT_COLORS = {
  accent: "#24c9d7",
  secondary: "#ef8fd3",
  surface: "#f7fbff",
  text: "#17344f",
};

function color(value, fallback) {
  const result = value ?? fallback;
  if (!HEX_COLOR.test(result)) throw new Error(`无效主题颜色：${result}`);
  return result;
}

function copy(value, fallback = "") {
  return JSON.stringify(typeof value === "string" ? value : fallback);
}

const DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i;

export function buildSkinCss({ theme, heroDataUrl, logoDataUrl = null, polaroidDataUrl = null, paletteTemplate = false }) {
  if (!DATA_URL.test(heroDataUrl)) {
    throw new Error("hero 必须是本地 PNG、JPEG 或 WebP 数据");
  }
  if (logoDataUrl !== null && !DATA_URL.test(logoDataUrl)) {
    throw new Error("logo 必须是本地 PNG、JPEG 或 WebP 数据");
  }
  if (polaroidDataUrl !== null && !DATA_URL.test(polaroidDataUrl)) {
    throw new Error("polaroid 必须是本地 PNG、JPEG 或 WebP 数据");
  }
  const suppliedColors = {
    accent: color(theme.colors?.accent, DEFAULT_COLORS.accent),
    secondary: color(theme.colors?.secondary, DEFAULT_COLORS.secondary),
    surface: color(theme.colors?.surface, DEFAULT_COLORS.surface),
    text: color(theme.colors?.text, DEFAULT_COLORS.text),
  };
  const adaptive = safeThemeColors(suppliedColors);
  const colors = paletteTemplate ? suppliedColors : adaptive.colors;
  const palette = paletteTemplate ? THEME_PALETTE_SENTINELS : adaptive.palette;
  const appearance = paletteTemplate ? THEME_PALETTE_SENTINELS.appearance : adaptive.appearance;
  const id = String(theme.id ?? "custom").replace(/[^a-z0-9_-]/gi, "");

  return `/* HEIGE_CODEX_SKIN:${id} */
:root {
  color-scheme: ${appearance} !important;
  --heige-accent: ${colors.accent};
  --heige-secondary: ${colors.secondary};
  --heige-surface: ${colors.surface};
  --heige-text: ${colors.text};
  --heige-native-light-ink: var(--heige-text);
  --heige-surface-secondary: ${palette.surfaceSecondary};
  --heige-surface-tertiary: ${palette.surfaceTertiary};
  --heige-surface-elevated: ${palette.surfaceElevated};
  --heige-surface-elevated-secondary: ${palette.surfaceElevatedSecondary};
  --heige-text-secondary: ${palette.secondaryText};
  --heige-text-tertiary: ${palette.tertiaryText};
  --heige-link: ${palette.link};
  --heige-on-accent: ${palette.onAccent};
  /* All neutral panel tokens are paired with the same validated text palette.
   * Approval, menu, goal/status and side panels must never inherit a native
   * dark surface while their text has already switched to a light theme. */
  --color-surface: var(--heige-surface) !important;
  --color-surface-secondary: var(--heige-surface-secondary) !important;
  --color-surface-tertiary: var(--heige-surface-tertiary) !important;
  --color-surface-elevated: var(--heige-surface-elevated) !important;
  --color-surface-elevated-secondary: var(--heige-surface-elevated-secondary) !important;
  --color-surface-card: var(--heige-surface-secondary) !important;
  --color-surface-canvas: var(--heige-surface-secondary) !important;
  --color-surface-recovery: var(--heige-surface-secondary) !important;
  --color-codex-application-menu: var(--heige-surface-elevated) !important;
  --color-codex-application-menu-selection: var(--heige-surface-tertiary) !important;
  --color-background-execution-output: var(--heige-surface-secondary) !important;
  --color-background-execution-traceback: var(--heige-surface-secondary) !important;
  --color-background-callout: var(--heige-surface-secondary) !important;
  --color-background-callout-surface: var(--heige-surface-secondary) !important;
  --color-background-tooltip: var(--heige-surface-elevated) !important;
  --color-background-tooltip-classic: var(--heige-surface-elevated) !important;
  --color-background-page-search: var(--heige-surface-elevated) !important;
  --color-background-artifact-preview: var(--heige-surface-secondary) !important;
  --color-background-activity-current: var(--heige-surface-secondary) !important;
  --color-background-activity-control: var(--heige-surface-tertiary) !important;
  --color-background-activity-control-hover: var(--heige-surface-elevated-secondary) !important;
  --color-background-activity-input: var(--heige-surface-secondary) !important;
  --color-background-activity-soft: var(--heige-surface-secondary) !important;
  --color-background-primary-soft: var(--heige-surface-secondary) !important;
  --color-background-primary-soft-alt: var(--heige-surface-tertiary) !important;
  --color-background-primary-soft-hover: var(--heige-surface-tertiary) !important;
  --color-background-primary-soft-active: var(--heige-surface-elevated-secondary) !important;
  --color-background-primary-soft-alpha: var(--heige-surface-secondary) !important;
  --color-background-primary-soft-alpha-hover: var(--heige-surface-tertiary) !important;
  --color-background-primary-soft-alpha-active: var(--heige-surface-elevated-secondary) !important;
  --color-background-secondary-soft: var(--heige-surface-secondary) !important;
  --color-background-secondary-soft-alt: var(--heige-surface-tertiary) !important;
  --color-background-secondary-soft-hover: var(--heige-surface-tertiary) !important;
  --color-background-secondary-soft-active: var(--heige-surface-elevated-secondary) !important;
  --color-background-secondary-soft-alpha: var(--heige-surface-secondary) !important;
  --color-background-secondary-soft-alpha-hover: var(--heige-surface-tertiary) !important;
  --color-background-secondary-soft-alpha-active: var(--heige-surface-elevated-secondary) !important;
  --color-background-secondary-solid: var(--heige-surface-secondary) !important;
  --color-background-secondary-solid-hover: var(--heige-surface-tertiary) !important;
  --color-background-secondary-solid-active: var(--heige-surface-elevated-secondary) !important;
  --color-background-neutral-soft-alpha: var(--heige-surface-secondary) !important;
  --color-background-neutral-solid: var(--heige-text) !important;
  --color-background-neutral-solid-hover: var(--heige-text-secondary) !important;
  --color-text-neutral-solid: var(--heige-surface) !important;
  --color-background-primary-solid: var(--heige-text) !important;
  --color-text-primary-solid: var(--heige-surface) !important;
  --color-text-inverse: var(--heige-surface) !important;
  --color-background-primary-solid-hover: var(--heige-text-secondary) !important;
  --color-background-primary-solid-active: var(--heige-text) !important;
  --color-background-accent-solid: var(--heige-accent) !important;
  --color-background-accent-solid-hover: var(--heige-accent) !important;
  --color-background-accent-solid-active: var(--heige-accent) !important;
  --color-background-accent-action: var(--heige-accent) !important;
  --color-background-accent-action-hover: var(--heige-accent) !important;
  --color-background-accent-action-active: var(--heige-accent) !important;
  --color-text-accent-solid: var(--heige-on-accent) !important;
  --color-text-accent-action: var(--heige-on-accent) !important;
  --color-text-on-accent: var(--heige-on-accent) !important;
  --color-text-accent: var(--heige-link) !important;
  --color-text-accent-hover: var(--heige-link) !important;
  --color-text-accent-outline: var(--heige-link) !important;
  --color-text-accent-outline-hover: var(--heige-link) !important;
  --color-text-accent-ghost: var(--heige-link) !important;
  --color-text-accent-ghost-hover: var(--heige-link) !important;
  --color-text-accent-soft: var(--heige-link) !important;
  --color-text-accent-soft-alt: var(--heige-link) !important;
  --color-text-execution-output: var(--heige-text) !important;
  --color-text-execution-traceback: var(--heige-text) !important;
  --color-text-execution-output-label: var(--heige-text-secondary) !important;
  --color-text-tooltip: var(--heige-text) !important;
  --color-text-tooltip-classic: var(--heige-text) !important;
  --color-text-tooltip-secondary: var(--heige-text-secondary) !important;
  --color-text-tooltip-tertiary: var(--heige-text-tertiary) !important;
  --color-text-tooltip-description: var(--heige-text-secondary) !important;
  --color-text-tooltip-shortcut: var(--heige-text-secondary) !important;
  --color-text-chatgpt-recovery: var(--heige-text-secondary) !important;
  --color-text-mode-toggle-primary: var(--heige-text) !important;
  --color-text-mode-toggle-inactive: var(--heige-text-secondary) !important;
  --color-text-activity-context: var(--heige-text-secondary) !important;
  --color-text-activity-control: var(--heige-text-secondary) !important;
  --color-text-activity-control-active: var(--heige-text) !important;
  --color-codex-icon: var(--heige-text-secondary) !important;
  --color-codex-icon-active: var(--heige-text) !important;
  --color-background-surface: color-mix(in srgb, var(--heige-surface) var(--heige-surface-opacity, 90%), transparent) !important;
  --color-background-panel: color-mix(in srgb, var(--heige-surface) var(--heige-panel-opacity, 94%), transparent) !important;
  --color-background-button-primary: var(--heige-accent) !important;
  --color-text-button-primary: var(--heige-on-accent) !important;
  --color-text-button-outline: var(--heige-text) !important;
  --color-text-foreground: var(--heige-text) !important;
  --color-text: var(--heige-text) !important;
  --color-text-emphasis: var(--heige-text) !important;
  /* Current Codex uses primary/secondary text tokens; older builds used
   * foreground. Override neutral text only, preserving semantic status ink. */
  --color-text-primary: var(--heige-text) !important;
  --color-text-primary-surface: var(--heige-text) !important;
  --color-text-primary-outline: var(--heige-text) !important;
  --color-text-primary-ghost: var(--heige-text) !important;
  --color-text-primary-ghost-hover: var(--heige-text) !important;
  --color-text-primary-outline-hover: var(--heige-text) !important;
  --color-text-primary-soft: var(--heige-text) !important;
  --color-text-primary-soft-alt: var(--heige-text) !important;
  --color-text-secondary: var(--heige-text-secondary) !important;
  --color-text-tertiary: var(--heige-text-tertiary) !important;
  --color-text-secondary-solid: var(--heige-text-secondary) !important;
  --color-text-secondary-outline: var(--heige-text-secondary) !important;
  --color-text-secondary-outline-hover: var(--heige-text) !important;
  --color-text-secondary-ghost: var(--heige-text-secondary) !important;
  --color-text-secondary-ghost-hover: var(--heige-text) !important;
  --color-text-secondary-soft: var(--heige-text) !important;
  --color-text-secondary-soft-alt: var(--heige-text) !important;
  --color-text-disabled: var(--heige-text-tertiary) !important;
  --color-text-composer-primary: var(--heige-text) !important;
  --color-text-composer-secondary: var(--heige-text-secondary) !important;
  --color-background-composer-surface: color-mix(in srgb, var(--heige-surface) var(--heige-composer-opacity, 80%), transparent) !important;
  --color-background-composer-action-bar: color-mix(in srgb, var(--heige-surface) var(--heige-composer-opacity, 80%), transparent) !important;
  --color-border: color-mix(in srgb, var(--heige-accent) 45%, transparent) !important;
}

/* Keep the large data URL out of var()-containing declarations. Chromium can
 * reject those at parse time for user images above its variable-token limit.
 * The body paints the image; the transparent root paints only the adjustable
 * veils. Both layers disappear when this owned stylesheet is removed. */
body {
  background: url(${JSON.stringify(heroDataUrl)}) right center / cover no-repeat !important;
}

/* Recent app-shell builds add a solid backing sibling underneath <main>,
 * plus a frame-wide tint. The image cannot show through either layer. Scope
 * this to the native shell; dialogs and content panels retain paired colors. */
[data-app-shell-surface-backing],
[data-app-shell-frame][data-app-shell-page-surface] {
  background: transparent !important;
}

#root {
  color: var(--heige-text) !important;
  background:
    linear-gradient(90deg, color-mix(in srgb, var(--heige-surface) var(--heige-root-side-opacity, 96%), transparent) 0 22%, transparent 46%),
    linear-gradient(180deg, transparent 0 45%, color-mix(in srgb, var(--heige-surface) var(--heige-root-bottom-opacity, 78%), transparent) 78% 100%) !important;
}

#root::before {
  position: fixed;
  z-index: 0;
  top: 76px;
  left: max(380px, 24vw);
  content: ${copy(theme.copy?.brand)};
  color: var(--heige-accent);
  font: 800 clamp(16px, 2vw, 30px)/1.2 ui-rounded, system-ui;
  text-shadow: 0 2px 10px white;
  pointer-events: none;
}

#root::after {
  position: fixed;
  z-index: 0;
  top: 120px;
  left: max(380px, 24vw);
  max-width: 42vw;
  content: ${copy(theme.copy?.headline)};
  color: var(--heige-text);
  font: 750 clamp(18px, 2.7vw, 42px)/1.15 ui-rounded, system-ui;
  text-shadow: 0 2px 12px white;
  pointer-events: none;
}

.app-shell-left-panel {
  position: relative;
  z-index: 2;
  background: color-mix(in srgb, var(--heige-surface) var(--heige-sidebar-opacity, 88%), transparent) !important;
  border-right: 1px solid color-mix(in srgb, var(--heige-accent) 45%, transparent) !important;
  /* 常驻侧栏覆盖动态背景，禁用背景采样以避免滚动和流式输出逐帧重合成。 */
  backdrop-filter: none !important;
}

.main-surface,
.browser-main-surface,
[data-app-shell-main-surface="default"] {
  position: relative;
  z-index: 1;
  background: linear-gradient(180deg, transparent 0 40%, color-mix(in srgb, var(--heige-surface) var(--heige-main-opacity, 74%), transparent) 100%) !important;
}

[data-local-conversation-final-assistant],
[data-response-annotation-conversation] {
  background: transparent !important;
  border-color: transparent !important;
  box-shadow: none !important;
  backdrop-filter: none !important;
}

:root[data-heige-readability="on"] [data-response-annotation-conversation] {
  box-sizing: border-box;
  color: var(--heige-text) !important;
  background: color-mix(in srgb, var(--heige-surface) var(--heige-readability-opacity, 90%), transparent) !important;
  border: 1px solid color-mix(in srgb, var(--heige-accent) 18%, transparent) !important;
  border-radius: 22px;
  padding: 14px 16px 12px;
  box-shadow: none !important;
  backdrop-filter: none !important;
}

/* 保护代码块结构边界与操作按钮清晰度，防止命令与正文混成一大块 */
[data-response-annotation-conversation] pre,
[data-local-conversation-final-assistant] pre {
  box-sizing: border-box;
  background-color: var(--heige-surface-secondary) !important;
  color: var(--heige-text) !important;
  border: 1px solid color-mix(in srgb, var(--heige-accent) 20%, transparent) !important;
  border-radius: 8px;
}

.composer-surface-chrome,
[data-user-message-bubble] {
  color: var(--heige-text) !important;
  border: 1px solid color-mix(in srgb, var(--heige-accent) 24%, transparent) !important;
  /* 半透明色保留层次，禁用 blur：气泡移动和流式输出时不能持续采样背景。 */
  background: color-mix(in srgb, var(--heige-surface) var(--heige-composer-opacity, 80%), transparent) !important;
  box-shadow: 0 8px 24px color-mix(in srgb, var(--heige-accent) 12%, transparent) !important;
  backdrop-filter: none !important;
}

/* Critical decision controls and floating panels use opaque paired surfaces.
 * Only their neutral tokens/containers are themed: ANSI, diff and semantic
 * success/danger text retain their existing per-token colors. */
[data-codex-approval-surface],
[data-summary-panel-variant],
[data-pip-obstacle="thread-summary-panel"],
[role="menu"],
[role="listbox"],
[role="dialog"],
[role="tooltip"] {
  color: var(--heige-text) !important;
  background-color: var(--heige-surface-elevated) !important;
  border-color: color-mix(in srgb, var(--heige-text) 22%, transparent) !important;
}

[data-app-action-sidebar-thread-active="true"] {
  background: linear-gradient(90deg, color-mix(in srgb, var(--heige-accent) 22%, transparent), color-mix(in srgb, var(--heige-secondary) 16%, transparent)) !important;
}

/* Project rows use direct light utility colors in recent Codex builds rather
 * than the neutral text tokens. Keep the row label/icon pair readable on the
 * themed sidebar while leaving the row's own active/hover backgrounds intact. */
[data-app-action-sidebar-project-row] {
  color: var(--heige-text) !important;
}

[data-app-action-sidebar-project-row] [data-marquee-text],
[data-app-action-sidebar-project-row] [data-marquee-text] * {
  color: var(--heige-text) !important;
}

[data-app-action-sidebar-project-row] svg {
  color: var(--heige-text-secondary) !important;
}

/* Preset themes also define neutral utility colors directly, bypassing the
 * older --color-text-* tokens. Keep navigation labels paired with the sidebar
 * palette across light and dark artwork, while leaving semantic ink alone. */
.app-shell-left-panel .text-default,
.app-shell-left-panel .text-emphasis,
.app-shell-left-panel .text-fade-truncate {
  color: var(--heige-text) !important;
}
.app-shell-left-panel .text-codex-description {
  color: var(--heige-text-secondary) !important;
}

/* 非当前任务不常驻展示共享工作区的 PR 状态，悬停时仍可检查。
 * 直接命中 svg 而不做父级反向匹配：流式输出高频改 DOM 时反向失效扫描代价最高。 */
[data-app-action-sidebar-thread-active="false"] svg[class*="pr-status-dot-color"] {
  opacity: 0 !important;
}

[data-app-action-sidebar-thread-active="false"]:hover svg[class*="pr-status-dot-color"] {
  opacity: 1 !important;
}

/*
 * 兼容旧版的中性文字及雾面按钮；实体按钮仍使用自己的配对令牌。
 */
[data-pip-obstacle="thread-summary-panel"] .text-fade-truncate,
[data-pip-obstacle="thread-summary-panel"] .text-token-foreground {
  color: var(--heige-native-light-ink) !important;
}

div.no-drag.pointer-events-auto button.bg-token-bg-fog {
  color: var(--heige-native-light-ink) !important;
  background-color: var(--heige-surface-elevated) !important;
}
${logoDataUrl === null ? "" : `
/* 侧栏工作区标题换品牌 Logo，按钮仍可点开模式切换 */
.app-shell-left-panel button[aria-haspopup="menu"][aria-label*="ChatGPT"] {
  background: url(${JSON.stringify(logoDataUrl)}) left center / contain no-repeat !important;
  width: 214px;
  height: 78px !important;
  margin: 4px 0 0;
}
.app-shell-left-panel button[aria-haspopup="menu"][aria-label*="ChatGPT"] > span,
.app-shell-left-panel button[aria-haspopup="menu"][aria-label*="ChatGPT"] > svg {
  visibility: hidden;
}
`}${polaroidDataUrl === null ? "" : `
/* 右下角拍立得挂件，点击穿透 */
body::after {
  content: "";
  position: fixed;
  right: 20px;
  bottom: 24px;
  width: 200px;
  height: 300px;
  background: url(${JSON.stringify(polaroidDataUrl)}) center / contain no-repeat;
  pointer-events: none;
  z-index: 15;
  filter: drop-shadow(0 12px 26px color-mix(in srgb, var(--heige-text) 24%, transparent));
}
`}`;
}
