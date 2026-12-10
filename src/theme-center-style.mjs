export const THEME_CENTER_STYLE = String.raw`
#heige-codex-skin-menu {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  pointer-events: none;
  color: #17344f;
  font: 500 13px/1.4 ui-rounded, "SF Pro Rounded", system-ui, sans-serif;
  user-select: none;
}
#heige-codex-skin-menu [hidden] { display: none !important; }
#heige-codex-skin-menu button { font: inherit; }
#heige-codex-skin-menu button:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--heige-accent, #19c9e5) 78%, #17344f);
  outline-offset: 2px;
}
[data-heige-role="menu-trigger"] {
  pointer-events: auto;
  position: fixed;
  top: 9px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 30px;
  height: 30px;
  padding: 0 10px 0 5px;
  border: 1px solid color-mix(in srgb, var(--heige-accent, #19c9e5) 25%, transparent);
  border-radius: 999px;
  background: rgba(255,255,255,.78);
  box-shadow: 0 6px 22px rgba(26,111,126,.16);
  backdrop-filter: blur(18px) saturate(1.06);
  color: #17344f;
  cursor: pointer;
  -webkit-app-region: no-drag;
}
[data-heige-role="menu-trigger"]:hover {
  border-color: color-mix(in srgb, var(--heige-accent, #19c9e5) 52%, transparent);
  box-shadow: 0 8px 26px rgba(26,111,126,.21);
}
[data-heige-role="menu-trigger"][data-hidden="true"] {
  display: block;
  border: 0;
}
[data-heige-role="menu-trigger-preview"] {
  width: 19px;
  height: 19px;
  flex: none;
  border-radius: 50%;
  background-position: center;
  background-size: cover;
  box-shadow: 0 0 0 2px rgba(255,255,255,.82);
}
[data-heige-role="theme-center-backdrop"] {
  pointer-events: auto;
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 48px 16px 16px;
  background: rgba(17,35,47,.22);
  backdrop-filter: blur(7px) saturate(.94);
  -webkit-app-region: no-drag;
}
[data-heige-role="theme-center"] {
  width: min(70vw,1100px);
  min-width: min(760px,calc(100vw - 32px));
  height: min(760px,calc(100vh - 72px));
  display: grid;
  grid-template-rows: auto minmax(0,1fr) auto;
  overflow: hidden;
  border: 1px solid rgba(255,255,255,.82);
  border-radius: 26px;
  background:
    radial-gradient(circle at 94% 0,rgba(23,206,210,.15),transparent 29%),
    radial-gradient(circle at 2% 100%,rgba(238,108,187,.11),transparent 28%),
    rgba(246,251,251,.9);
  box-shadow: 0 30px 80px rgba(27,76,97,.25);
  backdrop-filter: blur(32px) saturate(1.08);
}
[data-heige-role="theme-center-header"],
[data-heige-role="theme-center-footer"] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 0 24px;
  background: rgba(248,252,255,.64);
}
[data-heige-role="theme-center-header"] {
  padding-top: 14px;
  padding-bottom: 14px;
  border-bottom: 1px solid rgba(23,77,102,.1);
}
[data-heige-role="studio-brand"] { min-width: 0; }
[data-heige-role="studio-brand"] h2 { overflow-wrap: anywhere; }
[data-heige-role="studio-fork-version"] {
  margin-top: 4px;
  color: #3b6478;
  font-size: 10px;
  line-height: 1.35;
}
[data-heige-role="theme-center-footer"] {
  position: relative;
  flex-wrap: wrap;
  gap: 10px 16px;
  padding-top: 10px;
  padding-bottom: 10px;
  border-top: 1px solid rgba(23,77,102,.1);
}
[data-heige-role="transparency-section"] {
  display: grid;
  grid-template-columns: auto minmax(0,1fr) 76px;
  align-items: center;
  gap: 4px 12px;
  flex: 1 0 100%;
  min-width: 0;
  color: #17344f;
  font-weight: 750;
}
[data-heige-role="transparency-slider"] {
  width: 100%;
  min-width: 0;
  margin: 0;
  accent-color: #087d8a;
  cursor: pointer;
  -webkit-app-region: no-drag;
}
[data-heige-role="transparency-slider"]:focus-visible {
  outline: 2px solid #087d8a;
  outline-offset: 3px;
  border-radius: 4px;
}
[data-heige-role="transparency-value"] { text-align: right; font-size: 11px; }
[data-heige-role="transparency-help"] {
  grid-column: 1 / -1;
  font-size: 11px;
  font-weight: 400;
  color: rgba(23,52,79,.78);
}
[data-heige-role="readability-section"] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 1 260px;
  min-width: 190px;
  gap: 14px;
  padding-right: 16px;
  border-right: 1px solid rgba(23,77,102,.1);
}
[data-heige-role="theme-center-scroll"] {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 20px 24px 24px;
}
[data-heige-role="current-theme-hero"] {
  min-height: 112px;
  display: flex;
  align-items: end;
  justify-content: space-between;
  padding: 18px;
  border-radius: 18px;
  background-position: center;
  background-size: cover;
  box-shadow: 0 15px 35px rgba(29,97,120,.2);
  color: #fff;
}
[data-heige-role="update-bar"] {
  min-height: 42px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 10px 0 0;
  padding: 7px 8px 7px 13px;
  border: 1px solid rgba(25,122,139,.12);
  border-radius: 13px;
  background: rgba(255,255,255,.58);
  box-shadow: 0 6px 18px rgba(33,128,142,.05);
}
[data-heige-role="update-version"] {
  min-width: 0;
  color: rgba(23,52,79,.76);
  font-size: 11px;
  font-weight: 700;
}
[data-heige-role="update-check"] {
  flex: none;
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid color-mix(in srgb, var(--heige-accent, #19c9e5) 25%, transparent);
  border-radius: 9px;
  background: rgba(255,255,255,.76);
  color: #135d70;
  cursor: pointer;
  font-size: 10px;
  font-weight: 750;
}
[data-heige-role="update-check"]:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--heige-accent, #19c9e5) 52%, transparent);
  background: rgba(255,255,255,.96);
}
[data-heige-role="update-check"]:disabled {
  cursor: default;
  opacity: .62;
}
[data-heige-role="quick-actions"] {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin: 10px 0 20px;
}
[data-heige-role="appearance-help"] {
  margin: 10px 0 0;
  padding: 9px 12px;
  border: 1px solid rgba(25,122,139,.12);
  border-radius: 12px;
  background: rgba(255,255,255,.48);
  color: rgba(23,52,79,.7);
  font-size: 10px;
  line-height: 1.55;
}
[data-heige-role="theme-grid"] {
  display: grid;
  grid-template-columns:repeat(3,minmax(0,1fr));
  gap: 10px;
}
[data-heige-role="theme-option"],
[data-heige-role="native-option"],
[data-heige-role="upload-trigger"] {
  min-width: 0;
  border: 1px solid rgba(25,122,139,.13);
  border-radius: 15px;
  background: rgba(255,255,255,.62);
  color: inherit;
  cursor: pointer;
}
[data-heige-role="native-option"],
[data-heige-role="upload-trigger"] {
  justify-content: flex-start;
  padding: 11px 14px !important;
  box-shadow: 0 8px 20px rgba(33,128,142,.07);
}
[data-heige-role="native-option"]:hover,
[data-heige-role="upload-trigger"]:hover,
[data-heige-role="theme-option"]:hover {
  border-color: color-mix(in srgb, var(--heige-accent, #19c9e5) 42%, transparent);
  background: rgba(255,255,255,.86);
}
[data-heige-role="theme-option"] {
  display: grid;
  grid-template-columns: 92px minmax(0,1fr) 20px;
  gap: 10px;
  padding: 7px;
  text-align: left;
  box-shadow: 0 8px 18px rgba(33,128,142,.055);
}
[data-heige-role="theme-option"][aria-pressed="true"] {
  border-color: #13b7bd;
  box-shadow: 0 0 0 3px rgba(237,110,193,.16),0 10px 24px rgba(33,128,142,.12);
}
[data-heige-role="theme-option"]:disabled,
[data-heige-role="native-option"]:disabled {
  opacity: .58;
  cursor: wait;
  filter: grayscale(.12);
}
[data-heige-role="theme-preview"] {
  width: 92px;
  height: 62px;
  border-radius: 11px;
  background-position: center;
  background-size: cover;
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.24);
}
[data-heige-role="theme-check"] {
  align-self: center;
  display: grid;
  place-items: center;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: #13aeb6;
  color: #fff;
  font-size: 11px;
  box-shadow: 0 4px 10px rgba(19,174,182,.24);
}
[data-heige-role="custom-theme-grid"] [data-heige-role="theme-option"] {
  max-width: 350px;
}
[data-heige-role="custom-delete"] {
  border: 1px solid rgba(113,58,49,.12) !important;
  background: rgba(255,255,255,.6) !important;
}
[data-heige-role="persistence-section"] {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
}
[data-heige-role="persistence-helper"] {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
[data-heige-role="persistence-confirmation"],
[data-heige-role="persistence-alert"] {
  position: absolute;
  right: 24px;
  bottom: 68px;
  z-index: 2;
  width: min(360px,calc(100vw - 48px));
  box-shadow: 0 16px 42px rgba(27,76,97,.22);
}
[data-heige-role="hide-trigger"] {
  flex: none;
  width: auto !important;
  min-height: 34px !important;
  padding: 6px 10px !important;
  border: 1px solid rgba(23,77,102,.1) !important;
  border-radius: 10px;
  background: rgba(255,255,255,.54);
}
[data-heige-role="hide-trigger"] span:first-child {
  display: none;
}
[data-heige-role="save-state"] {
  border-radius: 999px;
  padding: 6px 9px;
  font-size: 11px;
  font-weight: 750;
}
[data-heige-role="save-state"][data-state="saved"] {
  background: rgba(17,173,171,.1);
  color: #087875;
}
[data-heige-role="save-state"][data-state="saving"] {
  background: rgba(224,170,62,.12);
  color: #7a5a12;
}
[data-heige-role="save-state"][data-state="local"] {
  background: rgba(23,52,79,.08);
  color: #3d556b;
}
[data-heige-role="save-state"][data-state="error"] {
  background: rgba(187,72,50,.1);
  color: #713a31;
}
[data-heige-role="studio-extensions"] { display: grid; gap: 10px; margin-top: 18px; }
[data-heige-role="studio-extensions"] details {
  border: 1px solid rgba(23,77,102,.14); border-radius: 16px; background: rgba(255,255,255,.5); padding: 12px;
}
[data-heige-role="studio-extensions"] summary { font-weight: 750; cursor: pointer; padding: 3px 0; }
[data-heige-role="studio-extensions"] p { margin: 7px 0; overflow-wrap: anywhere; }
[data-heige-role="studio-extensions"] button,
[data-heige-role="studio-extensions"] select,
[data-heige-role="studio-extensions"] input,
[data-heige-role="skip-intro"] {
  font: inherit; color: #17344f; background: #f8fcff; border: 1px solid #aac3ce; border-radius: 9px; padding: 7px 10px; min-height: 34px;
}
[data-heige-role="studio-extensions"] button { cursor: pointer; }
[data-heige-role="studio-extensions"] button:disabled { opacity: .55; cursor: default; }
[data-heige-role="studio-extensions"] input { min-width: 100px; flex: 1 1 160px; user-select: text; }
[data-heige-role="studio-extensions"] :is(a,input,select,summary):focus-visible { outline: 2px solid #087875; outline-offset: 2px; }
[data-heige-role="studio-extensions"] a { color: #075b79; text-decoration: underline; }
[data-heige-role="studio-actions"] { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin: 8px 0; }
[data-heige-role="studio-note"] { font-size: 11px; color: #496375; }
[data-heige-role="studio-error"] { color: #9b2d21; }
[data-heige-role="studio-badge"] { display: inline-block; margin-left: 8px; padding: 2px 7px; border-radius: 10px; background: #e6f4f4; font-size: 11px; }
[data-heige-role="update-targets"], [data-heige-role="community-grid"] { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(230px,100%),1fr)); gap: 9px; }
[data-heige-role="update-target"], [data-heige-role="community-card"] { min-width: 0; padding: 12px; border: 1px solid #d4e0e6; border-radius: 12px; background: #f7fbff; }
[data-heige-role="studio-confirmation"] { border: 1px solid #c39c50; border-radius: 9px; padding: 9px; background: #fff8e8; }
[data-heige-role="community-palette"] { display: flex; height: 42px; margin-bottom: 9px; overflow: hidden; border-radius: 8px; }
[data-heige-role="community-palette"] span { flex: 1; }
[data-heige-role="community-preview"] { padding: 12px; border: 1px solid #d4e0e6; border-radius: 12px; margin-bottom: 10px; }
[data-heige-role="community-preview"] img { display: block; max-width: 100%; max-height: 280px; object-fit: contain; margin: 9px auto; border-radius: 9px; }
[data-heige-role="theme-safety-note"] { color: #604200; background: #fff5d9; padding: 10px; border-radius: 10px; }

/* Theme Center is part of the selected product, so its chrome must use the
   same semantic palette as the client. These overrides sit last so the panel
   remains readable for every light and dark theme, including user themes whose
   surface and text colors differ from the bundled defaults. */
#heige-codex-skin-menu {
  --heige-panel-line: color-mix(in srgb, var(--heige-accent, #19c9e5) 24%, transparent);
  --heige-panel-line-soft: color-mix(in srgb, var(--heige-accent, #19c9e5) 14%, transparent);
  --heige-panel-muted: color-mix(in srgb, var(--heige-text, #17344f) 74%, transparent);
  --heige-panel-hero-shadow: color-mix(in srgb, var(--heige-accent, #19c9e5) 20%, transparent);
  color: var(--heige-text, #17344f);
}
[data-heige-role="menu-trigger"] {
  border-color: var(--heige-panel-line);
  background: color-mix(in srgb, var(--heige-surface, #f5f6fc) 82%, transparent);
  box-shadow: 0 6px 22px var(--heige-panel-hero-shadow);
  color: var(--heige-text, #17344f);
}
[data-heige-role="menu-trigger"]:hover {
  border-color: color-mix(in srgb, var(--heige-accent, #19c9e5) 52%, transparent);
  box-shadow: 0 8px 26px color-mix(in srgb, var(--heige-accent, #19c9e5) 25%, transparent);
}
[data-heige-role="menu-trigger-preview"] {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--heige-surface, #f5f6fc) 84%, transparent);
}
[data-heige-role="theme-center"] {
  border-color: var(--heige-panel-line);
  background:
    radial-gradient(circle at 94% 0, color-mix(in srgb, var(--heige-accent, #19c9e5) 18%, transparent), transparent 29%),
    radial-gradient(circle at 2% 100%, color-mix(in srgb, var(--heige-secondary, #ed6ec1) 14%, transparent), transparent 28%),
    color-mix(in srgb, var(--heige-surface, #f5f6fc) 94%, transparent);
  box-shadow: 0 30px 80px var(--heige-panel-hero-shadow);
  color: var(--heige-text, #17344f);
}
[data-heige-role="theme-center-header"],
[data-heige-role="theme-center-footer"] {
  background: color-mix(in srgb, var(--heige-surface, #f5f6fc) 78%, transparent);
  border-color: var(--heige-panel-line-soft);
}
[data-heige-role="studio-fork-version"],
[data-heige-role="update-version"],
[data-heige-role="appearance-help"],
[data-heige-role="transparency-help"],
[data-heige-role="studio-note"],
[data-heige-role="theme-center"] [id$="-description"],
[data-heige-role="theme-center"] [id$="-readability-state"],
[data-heige-role="theme-center"] [id$="-persistence-state"] {
  color: var(--heige-panel-muted) !important;
}
[data-heige-role="transparency-section"] {
  color: var(--heige-text, #17344f);
}
[data-heige-role="transparency-slider"] {
  accent-color: var(--heige-accent, #19c9e5);
}
[data-heige-role="transparency-slider"]:focus-visible {
  outline-color: var(--heige-accent, #19c9e5);
}
[data-heige-role="readability-section"] {
  border-color: var(--heige-panel-line-soft);
}
[data-heige-role="theme-center"] [id$="-readability-title"],
[data-heige-role="theme-center"] [id$="-persistence-title"] {
  color: var(--heige-text, #17344f) !important;
}
[data-heige-role="theme-center-close"],
[data-heige-role="hide-trigger"] {
  border-color: var(--heige-panel-line) !important;
  background: color-mix(in srgb, var(--heige-surface, #f5f6fc) 72%, transparent) !important;
  color: var(--heige-text, #17344f) !important;
}
[data-heige-role="theme-center-close"]:hover,
[data-heige-role="hide-trigger"]:hover {
  background: color-mix(in srgb, var(--heige-accent, #19c9e5) 18%, var(--heige-surface, #f5f6fc)) !important;
}
[data-heige-role="current-theme-hero"] {
  box-shadow: 0 15px 35px var(--heige-panel-hero-shadow);
}
[data-heige-role="update-bar"],
[data-heige-role="appearance-help"],
[data-heige-role="theme-option"],
[data-heige-role="native-option"],
[data-heige-role="upload-trigger"],
[data-heige-role="studio-extensions"] details,
[data-heige-role="update-target"],
[data-heige-role="community-card"],
[data-heige-role="community-preview"] {
  border-color: var(--heige-panel-line-soft);
  background: color-mix(in srgb, var(--heige-surface, #f5f6fc) 76%, transparent);
  color: var(--heige-text, #17344f);
  box-shadow: 0 8px 20px color-mix(in srgb, var(--heige-accent, #19c9e5) 7%, transparent);
}
[data-heige-role="update-check"] {
  border-color: var(--heige-panel-line);
  background: color-mix(in srgb, var(--heige-surface, #f5f6fc) 82%, transparent);
  color: var(--heige-text, #17344f);
}
[data-heige-role="update-check"]:hover:not(:disabled),
[data-heige-role="native-option"]:hover,
[data-heige-role="upload-trigger"]:hover,
[data-heige-role="theme-option"]:hover {
  border-color: color-mix(in srgb, var(--heige-accent, #19c9e5) 48%, transparent);
  background: color-mix(in srgb, var(--heige-accent, #19c9e5) 14%, var(--heige-surface, #f5f6fc));
}
[data-heige-role="theme-option"][aria-pressed="true"] {
  border-color: var(--heige-accent, #19c9e5);
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--heige-secondary, #ed6ec1) 20%, transparent),
    0 10px 24px var(--heige-panel-hero-shadow);
}
[data-heige-role="theme-check"] {
  background: var(--heige-accent, #13aeb6);
  color: var(--heige-on-accent, #ffffff);
  box-shadow: 0 4px 10px color-mix(in srgb, var(--heige-accent, #13aeb6) 28%, transparent);
}
[data-heige-role="custom-delete"] {
  border-color: color-mix(in srgb, var(--heige-text, #17344f) 18%, transparent) !important;
  background: color-mix(in srgb, var(--heige-surface, #f5f6fc) 68%, transparent) !important;
  color: color-mix(in srgb, var(--heige-text, #17344f) 68%, #b3483d) !important;
}
[data-heige-role="save-state"][data-state] {
  color: var(--heige-text, #17344f) !important;
}
[data-heige-role="save-state"][data-state="saved"] {
  background: color-mix(in srgb, var(--heige-accent, #19c9e5) 14%, transparent);
}
[data-heige-role="save-state"][data-state="saving"] {
  background: color-mix(in srgb, var(--heige-secondary, #ed6ec1) 16%, transparent);
}
[data-heige-role="save-state"][data-state="local"] {
  background: color-mix(in srgb, var(--heige-text, #17344f) 10%, transparent);
}
[data-heige-role="save-state"][data-state="error"] {
  background: color-mix(in srgb, #e05c4b 18%, transparent);
}
[data-heige-role="studio-extensions"] :is(button, select, input, summary),
[data-heige-role="skip-intro"] {
  border-color: var(--heige-panel-line) !important;
  background: color-mix(in srgb, var(--heige-surface, #f5f6fc) 84%, transparent);
  color: var(--heige-text, #17344f);
}
[data-heige-role="studio-extensions"] a {
  color: var(--heige-accent, #075b79);
}
[data-heige-role="studio-badge"] {
  background: color-mix(in srgb, var(--heige-accent, #19c9e5) 14%, transparent);
  color: var(--heige-text, #17344f);
}
[data-heige-role="studio-error"],
[data-heige-role="upload-alert"],
[data-heige-role="persistence-confirmation"] {
  color: color-mix(in srgb, var(--heige-text, #17344f) 70%, #c94b3c) !important;
}
[data-heige-role="persistence-confirmation"],
[data-heige-role="persistence-alert"] {
  border-color: color-mix(in srgb, #d76a58 28%, transparent);
  background: color-mix(in srgb, var(--heige-surface, #f5f6fc) 94%, #c94b3c);
  box-shadow: 0 16px 42px var(--heige-panel-hero-shadow);
}
[data-heige-role="studio-confirmation"],
[data-heige-role="theme-safety-note"] {
  border-color: color-mix(in srgb, var(--heige-secondary, #ed6ec1) 32%, transparent);
  background: color-mix(in srgb, var(--heige-secondary, #ed6ec1) 12%, var(--heige-surface, #f5f6fc));
  color: var(--heige-text, #17344f);
}
@keyframes heige-panel-enter { from { opacity: .45; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
[data-heige-role="theme-center"][data-heige-enter="true"] { animation: heige-panel-enter 240ms ease-out; }
@media (prefers-reduced-motion: reduce) { [data-heige-role="theme-center"][data-heige-enter] { animation: none; } }
@media (max-width:979px) {
  [data-heige-role="theme-center"] { width: calc(100vw - 32px); min-width: 0; }
  [data-heige-role="theme-grid"] { grid-template-columns: repeat(2,minmax(0,1fr)); }
}
@media (max-width:679px) {
  [data-heige-role="theme-center-backdrop"] { padding: 42px 8px 8px; }
  [data-heige-role="theme-center"] { width: 100%; min-width: 0; height: 100%; border-radius: 18px; }
  [data-heige-role="theme-grid"],
  [data-heige-role="quick-actions"] { grid-template-columns: 1fr; }
  [data-heige-role="theme-center-header"],
  [data-heige-role="theme-center-footer"] { padding-right: 14px; padding-left: 14px; }
  [data-heige-role="readability-section"] { flex: 1 0 100%; min-width: 0; padding-right: 0; border-right: 0; }
  [data-heige-role="persistence-section"] { flex: 1 1 180px; }
  [data-heige-role="theme-center-scroll"] { padding: 14px; }
  [data-heige-role="hide-trigger"] span:last-child { font-size: 0; }
  [data-heige-role="hide-trigger"] span:last-child::after { content: "隐藏入口"; font-size: 11px; }
}
`;
