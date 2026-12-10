// Browser-only evidence that the selected background can actually be painted.
// The function is serialized into the verified renderer; keep dependencies explicit.
export function createRenderHealth({ document, style, currentThemeId, isCurrent, guard, backgroundSelector = "#root", timeoutMs = 2500, settleMs = 160, hostWaitMs = 1500 }) {
  const view = document.defaultView;
  let result = { renderVersion: 1, rendered: false, renderError: null };
  let revision = 0;
  let disposed = false;
  let decoded = null;
  let inFlight = null;
  const pending = new Set();
  const evidence = (rendered, renderError = null) => ({ renderVersion: 1, rendered, renderError });
  const finish = (value, expected) => {
    if (expected === revision && !disposed && isCurrent()) result = value;
    return value;
  };
  const wait = (milliseconds) => new Promise((resolve) => {
    const task = { timer: null, cancel: null };
    task.cancel = () => { clearTimeout(task.timer); pending.delete(task); resolve(); };
    task.timer = setTimeout(task.cancel, milliseconds);
    pending.add(task);
  });
  const hostVisible = (host) => {
    if (!host?.isConnected) return false;
    const rect = host.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return false;
    for (let node = host; node; node = node.parentElement) {
      const css = view.getComputedStyle(node);
      if (css.display === "none" || css.visibility === "hidden" || css.visibility === "collapse"
        || Number(css.opacity || "1") === 0 || css.contentVisibility === "hidden") return false;
    }
    return true;
  };
  const decode = (source) => new Promise((resolve) => {
    let image;
    try { image = new view.Image(); }
    catch { resolve("background-image-decode-failed"); return; }
    let settled = false;
    const task = { timer: null, cancel: null };
    const complete = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(task.timer);
      pending.delete(task);
      image.onload = null;
      image.onerror = null;
      // Release the decoder and its data URL after retaining only the evidence.
      try { image.src = ""; } catch {}
      resolve(error);
    };
    const loaded = () => complete(image.naturalWidth > 0 && image.naturalHeight > 0 ? null : "background-image-decode-failed");
    task.cancel = () => complete("render-verification-cancelled");
    task.timer = setTimeout(() => complete("render-verification-timeout"), timeoutMs);
    pending.add(task);
    image.onload = loaded;
    image.onerror = () => complete("background-image-decode-failed");
    try {
      image.src = source;
      if (typeof image.decode === "function") void image.decode().then(loaded, () => complete("background-image-decode-failed"));
      else if (image.complete && image.naturalWidth > 0) loaded();
    } catch { complete("background-image-decode-failed"); }
  });
  const read = () => {
    if (disposed || !isCurrent()) return { error: "render-verification-cancelled" };
    const themeId = currentThemeId();
    if (themeId === null) return { native: true, themeId };
    if (guard.isDisabled()) return { error: "guard-disabled" };
    if (!style.isConnected || !style.textContent) return { error: "render-style-missing" };
    const host = document.querySelector(backgroundSelector);
    if (!hostVisible(host) || !hostVisible(document.getElementById("root"))) return { error: "host-surface-hidden" };
    // Image decode alone is insufficient: new Codex shells and WorkBuddy build
    // rolls can paint a solid structural layer over the themed host. These
    // semantic surfaces must have been cleared by our stylesheet, including on
    // a cached verification.
    for (const surface of document.querySelectorAll(
      '[data-app-shell-surface-backing], [data-app-shell-frame][data-app-shell-page-surface], ' +
      '.teams-grid-scroll-content',
    )) {
      if (!hostVisible(surface)) continue;
      const css = view.getComputedStyle(surface);
      if ((css.backgroundImage && css.backgroundImage !== "none")
        || (css.backgroundColor && !["transparent", "rgba(0, 0, 0, 0)"].includes(css.backgroundColor))) {
        return { error: "background-occluded-by-shell" };
      }
    }
    const background = view.getComputedStyle(host).backgroundImage;
    const match = /url\(\s*["']?(data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+)["']?\s*\)/.exec(background);
    if (!match || !style.textContent.includes(match[1])) return { error: "background-image-missing" };
    return { themeId, css: style.textContent, source: match[1], host };
  };
  const verify = async () => {
    const expectedRevision = revision;
    let snapshot = read();
    if (snapshot.error === "host-surface-hidden") {
      // The main page exists before Electron/React gives it a visible layout.
      // Wait for real geometry; never ACK a hidden host or skip image decoding.
      // Keep this budget + settle + decode below the CDP evaluation deadline.
      const deadline = Date.now() + hostWaitMs;
      while (snapshot.error === "host-surface-hidden" && Date.now() < deadline) {
        await wait(Math.min(50, Math.max(1, deadline - Date.now())));
        if (expectedRevision !== revision || disposed || !isCurrent()) return evidence(false, "render-verification-cancelled");
        snapshot = read();
      }
    }
    if (snapshot.error) return Promise.resolve(finish(evidence(false, snapshot.error), revision));
    if (snapshot.native) return Promise.resolve(finish(evidence(true), revision));
    if (decoded?.themeId === snapshot.themeId && decoded.css === snapshot.css && decoded.source === snapshot.source) {
      return Promise.resolve(finish(evidence(decoded.error === null, decoded.error), revision));
    }
    if (inFlight?.revision === revision && inFlight.themeId === snapshot.themeId
      && inFlight.css === snapshot.css && inFlight.source === snapshot.source) return inFlight.promise;
    const expected = revision;
    const task = { revision: expected, themeId: snapshot.themeId, css: snapshot.css, source: snapshot.source, promise: null };
    task.promise = (async () => {
      // Theme guard runs after 120 ms. Never ACK before it can reject styling.
      await wait(settleMs);
      const settled = read();
      if (expected !== revision || disposed || !isCurrent()) return evidence(false, "render-verification-cancelled");
      if (settled.error) return finish(evidence(false, settled.error), expected);
      if (settled.native || settled.themeId !== snapshot.themeId || settled.source !== snapshot.source) {
        return finish(evidence(false, "render-style-changed"), expected);
      }
      const error = await decode(settled.source);
      const final = read();
      if (expected !== revision || disposed || !isCurrent()) return evidence(false, "render-verification-cancelled");
      if (final.error) return finish(evidence(false, final.error), expected);
      if (final.themeId !== settled.themeId || final.css !== settled.css || final.source !== settled.source) {
        return finish(evidence(false, "render-style-changed"), expected);
      }
      decoded = { themeId: settled.themeId, css: settled.css, source: settled.source, error };
      return finish(evidence(error === null, error), expected);
    })().finally(() => { if (inFlight === task) inFlight = null; });
    inFlight = task;
    return task.promise;
  };
  return {
    verify,
    status: () => ({ ...result }),
    invalidate() {
      revision += 1;
      result = evidence(false);
      decoded = null;
      for (const task of [...pending]) task.cancel();
    },
    dispose() {
      disposed = true;
      revision += 1;
      decoded = null;
      for (const task of [...pending]) task.cancel();
    },
  };
}
