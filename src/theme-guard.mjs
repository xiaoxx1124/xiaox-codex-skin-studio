// Browser-only guard. It changes theme decoration, never host layout or inputs.
export function createThemeGuard({ document, style, later, note, safeColors }) {
  const selectors = [".composer-surface-chrome", ".app-shell-left-panel", '[data-app-shell-main-surface="default"]', ".main-surface"];
  const visible = (node) => {
    const rect = node.getBoundingClientRect();
    const css = document.defaultView.getComputedStyle(node);
    return rect.width > 0 && rect.height > 0 && css.display !== "none" && css.visibility !== "hidden" && Number(css.opacity || 1) !== 0;
  };
  let sequence = 0;
  let disabled = false;
  return {
    before() {
      disabled = false;
      return selectors.flatMap((selector) => [...document.querySelectorAll(selector)]).filter(visible);
    },
    after(previouslyVisible) {
      const current = ++sequence;
      later(() => {
        if (current !== sequence || !style.isConnected || !style.textContent) return;
        const root = document.documentElement;
        const palette = document.defaultView.getComputedStyle(root);
        const text = palette.getPropertyValue("--heige-text").trim();
        const surface = palette.getPropertyValue("--heige-surface").trim();
        const changed = previouslyVisible.some((node) => node.isConnected && !visible(node));
        if (changed) {
          // Remove this theme's host styling. Keep its identity, preventing a
          // controller health check from repeatedly reapplying a broken skin.
          style.textContent = "/* HeiGe theme disabled by readability guard */";
          disabled = true;
          note("主题影响了关键区域显示，已停用本次装饰。可切换原生界面或其他主题。");
          return;
        }
        // Avoid near-white-on-white user palettes and raise just the theme
        // reading surfaces' opacity. Existing layout and controls stay intact.
        const corrected = safeColors({ text, surface });
        if (/^#[a-f0-9]{6}$/i.test(text) && /^#[a-f0-9]{6}$/i.test(surface) && corrected.adjusted) {
          style.textContent += "\n:root { --heige-text: " + corrected.colors.text + " !important; --heige-readability-opacity: 98% !important; --heige-composer-opacity: 98% !important; }";
          note("检测到低对比度，已调整文字颜色并增强阅读区域遮罩。");
        }
      }, 120);
    },
    isDisabled() { return disabled; },
    cancel() { sequence += 1; },
  };
}
