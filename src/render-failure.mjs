// Only these renderer-owned reasons may cross the CDP/controller boundary.
// Never copy a renderer exception, stack, image URL or control capability.
export const RENDER_FAILURE_MESSAGES = Object.freeze({
  "guard-disabled": "主题影响了关键区域显示，已停用装饰。请改选其他主题或恢复原生界面。",
  "background-image-missing": "背景样式未在客户端生效，请重新应用或运行兼容检查。",
  "background-image-decode-failed": "客户端无法解码背景图片，请换一张 PNG、JPEG 或 WebP 图片。",
  "background-occluded-by-shell": "客户端原生界面遮住了背景，请运行兼容检查或切换主题。",
  "host-surface-hidden": "主题连接已建立，但客户端主界面尚未完成显示，请保持窗口打开后重试。",
  "render-verification-timeout": "客户端背景图片解码超时，请重新应用后重试。",
  "render-style-missing": "客户端未保留皮肤样式，请重新应用。",
  "render-style-changed": "验证时主题已切换，请重新应用所选主题。",
  "render-verification-cancelled": "背景验证已取消，请重新应用所选主题。",
});

export function knownRenderFailure(value) {
  return typeof value === "string" && Object.hasOwn(RENDER_FAILURE_MESSAGES, value) ? value : null;
}

export function controllerFailureDetails(error) {
  const failureCode = typeof error?.code === "string" && /^[A-Z_]{1,64}$/.test(error.code)
    ? error.code : null;
  const failed = error?.results?.failed;
  const reasons = Array.isArray(failed) ? failed.map((entry) => knownRenderFailure(entry?.renderError)) : [];
  // Every failed main target must report this specific, recoverable startup
  // condition. A port/identity/ACL/decoder/guard failure must never enable retry.
  const waitingForHost = failureCode === "ALL_MAIN_TARGETS_FAILED" && reasons.length > 0
    && reasons.every((reason) => reason === "host-surface-hidden");
  const renderError = reasons.length > 0 && reasons.every((reason) => reason !== null && reason === reasons[0])
    ? reasons[0] : null;
  return { failureCode, renderError, retryable: waitingForHost || failureCode === "NO_MAIN_RENDERER" };
}
