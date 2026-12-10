import { execFile as callbackExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { DEFAULT_THEME_ID, NATIVE_THEME_ID, resolveStudioPaths } from "./constants.mjs";
import { createCommunityPreviewCache } from "./community-preview-cache.mjs";
import { validateImageMetadata } from "./image-metadata.mjs";
import { parseBoundedJson, readBoundedFile, RESOURCE_LIMITS } from "./resource-limits.mjs";
import { withOperationLock } from "./operation-lock.mjs";
import { readWindowsProcessIdentity } from "./process-identity.mjs";
import { compareAndUpdateStudioState, readSessionState, readStudioState } from "./state-store.mjs";
import { loadTheme } from "./theme-schema.mjs";
import { createSingleImageTheme, createSingleImageThemeFromBytes, listThemes, removeUserTheme } from "./theme-store.mjs";
import { ensurePrivateUpdateRoot } from "./update-control-cli.mjs";
import { createWindowsStudioCommunity, WINDOWS_STUDIO_COMMUNITY_ACTIONS } from "./windows-studio-community.mjs";
import { createWindowsImagePreviewConverter } from "./windows-image-preview.mjs";
import {
  isolatedWindowsPowerShellEnvironment,
  trustedWindowsPowerShellPath,
  windowsSecurityAdapter,
} from "./windows-secure-fs.mjs";

const execFile = promisify(callbackExecFile);
const THEME_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MIME = new Map([[".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"]]);
const PARAMS = Object.freeze({
  "skin-list": [],
  "skin-status": [],
  "skin-create": ["path", "name"],
  "skin-delete": ["themeId"],
  "skin-apply": ["themeId"],
  "skin-restore": [],
  "skin-pause": [],
  "skin-resume": [],
  "community-list": ["q", "sort", "offset"],
  "community-preview": ["id"],
  "community-install": ["id"],
});
const MUTATIONS = new Set(["skin-create", "skin-delete", "skin-apply", "skin-restore", "skin-pause", "skin-resume", "community-install"]);
const FLOW_MODES = Object.freeze({
  "skin-apply": ["active"],
  "skin-restore": ["native", "closed", "restoring"],
  "skin-pause": ["paused", "noop"],
  "skin-resume": ["active"],
});

export const WINDOWS_STUDIO_SKIN_ACTIONS = Object.freeze(Object.keys(PARAMS).filter((action) => action.startsWith("skin-")));

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value)
  && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const comparable = (path) => process.platform === "win32" ? path.toLowerCase() : path;
const samePath = (first, second) => comparable(first) === comparable(second);

function absolutePath(value, label) {
  if (typeof value !== "string" || !isAbsolute(value) || resolve(value) !== value || /[\0\r\n]/.test(value)) {
    throw new Error(`${label}必须是规范绝对路径`);
  }
  return value;
}

function inside(root, path) {
  const part = relative(root, path);
  return part !== "" && part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

// A local gallery read never follows a junction to a different library or executable.
async function realDirectory(path, { optional = false } = {}) {
  const ancestors = [];
  let current = path;
  while (true) {
    ancestors.unshift(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const candidate of ancestors) {
    let info;
    try { info = await lstat(candidate); }
    catch (error) { if (optional && error.code === "ENOENT") return false; throw error; }
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("工作室目录及其祖先不得是链接或非目录");
  }
  if (!samePath(await realpath(path), path)) throw new Error("工作室目录必须是真实规范目录");
  return true;
}

async function realFile(path, maxBytes, label) {
  await realDirectory(dirname(path));
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || !samePath(await realpath(path), path)) {
    throw new Error(`${label}必须是真实普通文件`);
  }
  const loaded = await readBoundedFile(path, { maxBytes, label });
  const after = await lstat(path);
  if (!after.isFile() || after.isSymbolicLink() || info.dev !== loaded.stat.dev || info.ino !== loaded.stat.ino
    || after.dev !== loaded.stat.dev || after.ino !== loaded.stat.ino || !samePath(await realpath(path), path)) {
    throw new Error(`${label}在读取期间发生变化`);
  }
  return loaded.bytes;
}

function safeFlowResult(value, action, themeId) {
  const hasLauncher = plain(value) && Object.hasOwn(value, "reopenLauncher");
  if (!exact(value, ["schemaVersion", "action", "mode", "persistenceEnabled", "themeId", "completion", "bootstrapIdempotent", ...(hasLauncher ? ["reopenLauncher"] : [])])
    || value.schemaVersion !== 1 || value.action !== action || !FLOW_MODES[action].includes(value.mode)
    || value.completion !== "complete" || typeof value.bootstrapIdempotent !== "boolean"
    || (value.persistenceEnabled !== null && typeof value.persistenceEnabled !== "boolean")
    || value.themeId !== (themeId ?? null)
    || (action === "skin-apply" && typeof value.persistenceEnabled !== "boolean")
    || (action === "skin-restore" && value.persistenceEnabled !== false)) throw new Error("皮肤操作未返回可验证的完成结果，请重新读取本地状态");
  if (hasLauncher && (!["skin-apply", "skin-restore"].includes(action)
    || !exact(value.reopenLauncher, ["installed", "error"])
    || typeof value.reopenLauncher.installed !== "boolean"
    || (value.reopenLauncher.error !== null && (typeof value.reopenLauncher.error !== "string"
      || value.reopenLauncher.error.length < 1 || value.reopenLauncher.error.length > 400 || /[\0\r\n]/.test(value.reopenLauncher.error)))
    || (value.reopenLauncher.error === null && value.reopenLauncher.installed !== (action === "skin-apply")))) {
    throw new Error("下次启动入口未返回可验证的配置结果");
  }
  return value;
}

function skinFailureMessage(error) {
  const text = String(error?.stderr || error?.message || "请重新读取本地状态").trim();
  // Bootstrap failures contain a title, recovery guidance, then raw diagnostics.
  // The native dialog needs the first two; shell commands do not belong there.
  const bootstrap = /^\[(abort-[a-z-]+)\]\s*([^\r\n]+)\r?\n([^\r\n]+)/.exec(text);
  if (bootstrap) return `皮肤操作失败：${bootstrap[2]}\n${bootstrap[3]}`.slice(0, 800);
  if (/Command failed:|\$ErrorActionPreference|\s-Command\s|\bparam\s*\(/i.test(text)) {
    return "皮肤操作失败：本机皮肤流程未能完成。请重新读取状态后重试。";
  }
  return `皮肤操作失败：${text.slice(0, 800)}`;
}

function flowEnvironment(env) {
  const clean = Object.fromEntries(Object.entries(isolatedWindowsPowerShellEnvironment(env)).filter(([name]) =>
    !/^HEIGE_TEST_/i.test(name) && !/^(?:HEIGE_SKIN_APP|HEIGE_CODEX_SKIN_PORT|HEIGE_WINDOWS_APP_IDENTITY|NODE_OPTIONS|NODE_PATH)$/i.test(name)));
  // Studio never owns the user's decision to close an existing Codex session.
  // A closed client may still be launched; an already-owned CDP stays usable.
  return { ...clean, HEIGE_SKIN_APP: "codex", HEIGE_SKIN_NO_RESTART: "1" };
}

/** Local skin features for the Xiaox Windows studio; client control stays in the original Windows flows. */
export function createWindowsStudioSkins({
  payloadRoot,
  product = "codex",
  platform = process.platform,
  env = process.env,
  paths = resolveStudioPaths({ product, platform, env }),
  security,
  ensureState = ensurePrivateUpdateRoot,
  execFileImpl = execFile,
  readState = readStudioState,
  readSession = readSessionState,
  updateState = compareAndUpdateStudioState,
  readOtherState = readStudioState,
  readOtherSession = readSessionState,
  updateOtherState = compareAndUpdateStudioState,
  createWorkBuddySkins = async (options) => {
    const { createWindowsWorkBuddySkins } = await import("./windows-workbuddy-skins.mjs");
    return createWindowsWorkBuddySkins(options);
  },
  communityDeps = {},
  communityCache,
  previewConverter,
  withLibraryLock,
  withCodexLock,
  withWorkBuddyLock,
} = {}) {
  if (!["codex", "workbuddy"].includes(product)) throw new Error("皮肤产品必须是 codex 或 workbuddy");
  payloadRoot = absolutePath(payloadRoot, "工作室资源目录");
  const stateRoot = absolutePath(paths?.stateRoot, "工作室状态目录");
  const userRoot = absolutePath(paths?.userThemesRoot, "用户主题目录");
  const sharedStateRoot = product === "codex" ? stateRoot : join(dirname(stateRoot), "HeiGeCodexSkinStudio");
  const legacyUserRoot = join(dirname(stateRoot), "HeiGeCodexSkinStudio-workbuddy", "themes");
  if (!samePath(userRoot, join(sharedStateRoot, "themes")) || !samePath(paths.statePath ?? "", join(stateRoot, "state.json"))
    || !samePath(paths.sessionPath ?? "", join(stateRoot, "session.json"))) {
    throw new Error("皮肤状态必须独立保存，用户主题必须位于共享私有目录");
  }
  if (previewConverter === undefined) previewConverter = createWindowsImagePreviewConverter({ payloadRoot, paths, platform, env, security, ensureState });
  if (previewConverter !== null && typeof previewConverter !== "function") throw new Error("主题预览转换入口无效");
  const bundledRoot = join(payloadRoot, "themes");
  const previewRoot = join(payloadRoot, "assets", "windows-previews");
  const scriptPath = join(payloadRoot, "scripts", "windows", "studio-skin-action.ps1");
  const runtimePath = join(payloadRoot, "runtime", "node.exe");
  let closing = false;
  let closePromise;
  let mutationQueue = Promise.resolve();
  let workBuddyService;
  const pending = new Set();
  const adapter = () => platform === "win32" ? security ?? windowsSecurityAdapter() : undefined;
  const studioOperationLock = async (lockRoot, operation, action) => {
    const identify = (pid) => readWindowsProcessIdentity(pid, { env });
    const identity = await identify(process.pid);
    if (identity === null) throw new Error("无法核实主题库事务的进程身份");
    for (let attempt = 0; ; attempt += 1) {
      let actionStarted = false;
      try {
        return await withOperationLock({
          platform: "win32",
          stateRoot: lockRoot,
          lockPath: join(lockRoot, "operation.lock"),
          operation: `studio:${operation}`,
          identity,
          readProcessIdentity: identify,
          compactionThreshold: 8,
        }, async (lease) => {
          actionStarted = true;
          return action(lease);
        });
      } catch (error) {
        if (actionStarted || error?.code !== "LOCK_HELD" || attempt >= 6) throw error;
        await new Promise((done) => setTimeout(done, [50, 100, 200, 400, 800, 1600][attempt]));
      }
    }
  };
  const sharedLibraryLock = withLibraryLock ?? ((operation, action) =>
    studioOperationLock(join(sharedStateRoot, "theme-library-operation"), operation, action));
  const codexReferenceLock = withCodexLock ?? ((operation, action) =>
    studioOperationLock(pathsFor("codex").stateRoot, operation, action));
  const workBuddyReferenceLock = withWorkBuddyLock ?? ((operation, action) =>
    studioOperationLock(pathsFor("workbuddy").stateRoot, operation, action));
  const workBuddy = () => {
    workBuddyService ??= Promise.resolve().then(() => createWorkBuddySkins({ payloadRoot, paths, env, platform, security }));
    return workBuddyService;
  };

  async function privateUserRoot({ create = false } = {}) {
    if (create) await ensureState({ ...paths, stateRoot: userRoot }, { platform, security: adapter() });
    if (!await realDirectory(userRoot, { optional: !create })) return false;
    if (platform === "win32") await adapter().verifyDirectory(userRoot);
    return true;
  }

  async function privateUserRoots() {
    const roots = [];
    if (await privateUserRoot()) roots.push(userRoot);
    // Compatibility with releases that stored WorkBuddy downloads in its own state directory.
    // New writes go only to userRoot; deletion removes both copies so old themes never reappear.
    if (!samePath(legacyUserRoot, userRoot) && await realDirectory(legacyUserRoot, { optional: true })) {
      if (platform === "win32") await adapter().verifyDirectory(legacyUserRoot);
      roots.push(legacyUserRoot);
    }
    return roots;
  }

  async function localStatus() {
    if (product === "workbuddy") {
      const service = await workBuddy();
      const { state } = await service.request({ action: "skin-status", params: {} });
      return {
        initialized: state.initialized,
        selectedThemeId: state.selectedThemeId,
        lastNonNativeThemeId: state.lastNonNativeThemeId,
        persistenceEnabled: state.persistenceEnabled,
        revision: state.revision,
        mode: state.mode,
        activeThemeId: state.activeThemeId,
      };
    }
    const [state, session] = await Promise.all([readState(paths.statePath), readSession(paths.sessionPath)]);
    // Do not return control tokens, transition nonces, or executable/process identities to the UI.
    return {
      initialized: state !== null,
      selectedThemeId: state?.selectedThemeId ?? null,
      lastNonNativeThemeId: state?.lastNonNativeThemeId ?? null,
      persistenceEnabled: state?.persistenceEnabled ?? false,
      revision: state?.revision ?? 0,
      mode: session?.mode ?? "unknown",
      activeThemeId: session?.activeThemeId ?? null,
    };
  }

  async function imagePreview({ bytes, extension, themeId, origin }) {
    let mime = MIME.get(extension.toLowerCase());
    validateImageMetadata(bytes, { expectedMime: mime });
    if (mime === "image/webp" && previewConverter) {
      const converted = await previewConverter({ bytes, mime, themeId, origin });
      if (!converted || !Buffer.isBuffer(converted.bytes) || !["image/png", "image/jpeg"].includes(converted.mime)
        || converted.bytes.length > RESOURCE_LIMITS.assetBytes) throw new Error("主题预览转换没有返回有效 PNG 或 JPEG 图片");
      validateImageMetadata(converted.bytes, { expectedMime: converted.mime });
      bytes = converted.bytes;
      mime = converted.mime;
    }
    return { previewDataUrl: `data:${mime};base64,${bytes.toString("base64")}`, previewUnavailable: mime === "image/webp" };
  }

  async function previewIndex() {
    let bytes;
    try { bytes = await realFile(join(previewRoot, "index.json"), RESOURCE_LIMITS.manifestBytes, "内置预览目录"); }
    catch (error) { if (error.code === "ENOENT") return new Map(); throw error; }
    const value = parseBoundedJson(bytes);
    if (!plain(value) || value.schemaVersion !== 1 || !Array.isArray(value.themes) || value.themes.length > 256) {
      throw new Error("内置预览目录格式无效");
    }
    const index = new Map();
    for (const entry of value.themes) {
      if (!plain(entry) || !THEME_ID.test(entry.id ?? "") || index.has(entry.id)
        || !SHA256.test(entry.sourceSha256 ?? "") || !SHA256.test(entry.previewSha256 ?? "")
        || entry.previewPath !== `assets/windows-previews/${entry.id}.png`
        || typeof entry.sourcePath !== "string" || !Number.isSafeInteger(entry.width) || !Number.isSafeInteger(entry.height)
        || entry.width < 1 || entry.height < 1 || entry.width > 2048 || entry.height > 2048) {
        throw new Error("内置预览目录包含无效主题");
      }
      index.set(entry.id, entry);
    }
    return index;
  }

  async function themeMetadata(loaded, origin, previews = new Map(), preparedPreview) {
    const { manifest, assetBuffers } = loaded;
    const originalMime = MIME.get(extname(manifest.hero).toLowerCase());
    let bytes = assetBuffers.hero;
    let mime = originalMime;
    const entry = origin === "bundled" ? previews.get(manifest.id) : null;
    if (entry) {
      if (entry.sourcePath !== relative(payloadRoot, loaded.heroPath).split(sep).join("/")
        || entry.sourceSha256 !== digest(bytes)) throw new Error("内置预览与主题源图不匹配");
      const png = await realFile(join(previewRoot, `${manifest.id}.png`), RESOURCE_LIMITS.assetBytes, "内置主题预览");
      const metadata = validateImageMetadata(png, { expectedMime: "image/png" });
      if (digest(png) !== entry.previewSha256 || metadata.width !== entry.width || metadata.height !== entry.height) {
        throw new Error("内置主题预览完整性校验失败");
      }
      bytes = png;
      mime = "image/png";
    }
    const preview = preparedPreview ?? await imagePreview({ bytes, extension: mime === "image/png" ? ".png" : extname(manifest.hero), themeId: manifest.id, origin });
    return {
      id: manifest.id,
      name: manifest.name,
      origin,
      appearance: manifest.appearance,
      colors: manifest.colors,
      previewFocus: manifest.previewFocus,
      thumbnailFocus: manifest.thumbnailFocus,
      thumbnailZoom: manifest.thumbnailZoom,
      ...preview,
    };
  }

  function privateThemeHooks(extension) {
    return { beforePublish: async ({ temporary }) => {
      if (!inside(userRoot, temporary) || !samePath(dirname(temporary), userRoot)) throw new Error("主题暂存目录越界");
      const securityAdapter = adapter();
      if (securityAdapter) {
        await securityAdapter.protectDirectory(temporary);
        await securityAdapter.protectFile(join(temporary, "theme.json"));
        await securityAdapter.protectFile(join(temporary, `hero${extension}`));
        await securityAdapter.verifyDirectory(temporary);
      }
    } };
  }

  const artworkCache = communityDeps.artworkCache ?? (communityCache === null ? null
    : communityCache ?? (platform === "win32"
      ? createCommunityPreviewCache({ stateRoot, platform, security: adapter(), ensureState })
      : null));
  const community = createWindowsStudioCommunity({
    communityDeps: artworkCache === null ? communityDeps : { ...communityDeps, artworkCache },
    makePreview: imagePreview,
    installTheme: async (theme) => {
      const preview = await imagePreview({ bytes: theme.bytes, extension: theme.extension, themeId: theme.provenance.packageId, origin: "community" });
      await ensureState(paths, { platform, security: adapter() });
      await privateUserRoot({ create: true });
      const installed = await createSingleImageThemeFromBytes({
        bytes: theme.bytes,
        extension: theme.extension,
        name: theme.name,
        colors: theme.colors,
        appearance: theme.appearance,
        previewFocus: theme.previewFocus,
        provenance: { ...theme.provenance, author: theme.author, license: theme.license },
        storeRoot: userRoot,
        hooks: privateThemeHooks(theme.extension),
      });
      return { id: installed.id, theme: await themeMetadata(await loadTheme(installed.path), "user", new Map(), preview) };
    },
  });

  async function loadKnownTheme(id) {
    if (typeof id !== "string" || id.length > 128 || !THEME_ID.test(id)) throw new Error("主题 ID 格式无效");
    await realDirectory(payloadRoot);
    await realDirectory(bundledRoot);
    const userRoots = await privateUserRoots();
    for (const [root, origin] of [[bundledRoot, "bundled"], ...userRoots.map((root) => [root, "user"])]) {
      const candidate = join(root, id);
      if (!await realDirectory(candidate, { optional: true })) continue;
      const loaded = await loadTheme(candidate);
      if (loaded.manifest.id !== id) throw new Error("主题目录与主题 ID 不匹配");
      return { loaded, origin };
    }
    throw new Error(`找不到主题：${id}`);
  }

  async function loadUserTheme(id) {
    if (typeof id !== "string" || id.length > 128 || !THEME_ID.test(id)) throw new Error("主题 ID 格式无效");
    for (const root of await privateUserRoots()) {
      const candidate = join(root, id);
      if (!await realDirectory(candidate, { optional: true })) continue;
      const loaded = await loadTheme(candidate);
      if (loaded.manifest.id !== id) throw new Error("主题目录与主题 ID 不匹配");
      return loaded;
    }
    throw new Error(`找不到用户主题：${id}`);
  }

  function pathsFor(target) {
    return target === product ? paths : resolveStudioPaths({ product: target, platform, env });
  }

  async function referencesFor(target, targetPaths) {
    if (target === product) return localStatus();
    // Reading the other product must not construct its client adapter or start a keeper.
    const [state, session] = await Promise.all([
      readOtherState(targetPaths.statePath), readOtherSession(targetPaths.sessionPath),
    ]);
    return { selectedThemeId: state?.selectedThemeId ?? null, activeThemeId: session?.activeThemeId ?? null,
      lastNonNativeThemeId: state?.lastNonNativeThemeId ?? null };
  }

  async function restoreFor(target, targetPaths) {
    if (target === product) return runFlow("skin-restore", {});
    if (target === "workbuddy") {
      const service = await createWorkBuddySkins({ payloadRoot, paths: targetPaths, env, platform, security });
      try {
        return safeFlowResult(await service.request({ action: "skin-restore", params: {} }), "skin-restore");
      } finally { await service.close(); }
    }
    return runFlow("skin-restore", {}, "codex");
  }

  async function repairReference(targetPaths, themeId, lease) {
    const currentProduct = samePath(targetPaths.statePath, paths.statePath);
    const read = currentProduct ? readState : readOtherState;
    const update = currentProduct ? updateState : updateOtherState;
    if (currentProduct) {
      try { await lstat(targetPaths.statePath); } catch (error) { if (error.code === "ENOENT") return; throw error; }
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const state = await read(targetPaths.statePath);
      if (state === null) return;
      const selected = state.selectedThemeId === themeId;
      if (!selected && state.lastNonNativeThemeId !== themeId) return;
      try {
        await update(targetPaths.statePath, { lease, expectedRevision: state.revision, mutate: (before) => ({
          ...before,
          selectedThemeId: selected ? NATIVE_THEME_ID : before.selectedThemeId,
          lastNonNativeThemeId: before.lastNonNativeThemeId === themeId ? DEFAULT_THEME_ID : before.lastNonNativeThemeId,
          persistenceEnabled: selected ? false : before.persistenceEnabled,
        }) });
        return;
      } catch (error) { if (error?.code !== "REVISION_CONFLICT") throw error; }
    }
    throw new Error("主题引用正在变化，请重新删除");
  }

  async function deleteTheme(params) {
    const { themeId } = params;
    await loadUserTheme(themeId);
    const targets = ["codex", "workbuddy"].map((target) => ({ target, paths: pathsFor(target) }));
    const references = await Promise.all(targets.map(({ target, paths: selectedPaths }) => referencesFor(target, selectedPaths)));
    let restored = false;
    // Restore in stable product order; neither client is left pointing at removed artwork.
    for (let index = 0; index < targets.length; index++) {
      const reference = references[index];
      if (reference.selectedThemeId === themeId || reference.activeThemeId === themeId) {
        await restoreFor(targets[index].target, targets[index].paths);
        restored = true;
      }
    }
    // The outer shared lease blocks new applies. Hold both product state
    // leases in stable order while repairing references, rechecking and unlinking.
    return codexReferenceLock("skin-delete:final-references", async (codexLease) => {
      return workBuddyReferenceLock("skin-delete:final-references", async (workBuddyLease) => {
        for (const { target, paths: selectedPaths } of targets) {
          await repairReference(selectedPaths, themeId, target === "codex" ? codexLease : workBuddyLease);
        }
        const remaining = await Promise.all(targets.map(({ target, paths: selectedPaths }) => referencesFor(target, selectedPaths)));
        if (remaining.some((reference) => [reference.selectedThemeId, reference.activeThemeId, reference.lastNonNativeThemeId].includes(themeId))) {
          throw new Error("主题仍被 Codex 或 WorkBuddy 引用，已保留资源，请重新读取状态后重试");
        }
        const roots = (await privateUserRoots()).reverse();
        for (const root of roots) {
          if (await realDirectory(join(root, themeId), { optional: true })) await removeUserTheme({ storeRoot: root, id: themeId });
        }
        return { themeId, removed: true, restored };
      });
    });
  }

  async function gallery() {
    await realDirectory(payloadRoot);
    await realDirectory(bundledRoot);
    const roots = [[bundledRoot, "bundled"], ...(await privateUserRoots()).map((root) => [root, "user"])];
    const previews = await previewIndex();
    const themes = [];
    const seen = new Set();
    let previewBytes = 0;
    for (const [root, origin] of roots) {
      for (const item of await listThemes({ roots: [root] })) {
        if (typeof item.id !== "string" || item.id.length > 128 || !THEME_ID.test(item.id) || seen.has(item.id)) continue;
        if (!samePath(item.path, join(root, item.id)) || !inside(root, item.path)) continue;
        let loaded;
        try {
          await realDirectory(item.path);
          loaded = await loadTheme(item.path);
        } catch { continue; } // Keep the usable gallery available if a user theme is half copied.
        if (loaded.manifest.id !== item.id) continue;
        const metadata = await themeMetadata(loaded, origin, previews);
        previewBytes += Buffer.byteLength(metadata.previewDataUrl, "utf8");
        if (previewBytes > RESOURCE_LIMITS.menuBytes || themes.length >= 256) throw new Error("主题图库超过本地预览资源上限");
        seen.add(item.id);
        themes.push(metadata);
      }
    }
    return { themes, state: await localStatus() };
  }

  async function createTheme(params) {
    const imagePath = absolutePath(params.path, "素材图片路径");
    if (imagePath.length > 2048 || !MIME.has(extname(imagePath).toLowerCase())
      || (process.platform === "win32" && (!/^[a-z]:\\/i.test(imagePath) || imagePath.slice(2).includes(":")))) {
      throw new Error("素材必须是本地 PNG、JPG、JPEG 或 WebP 图片");
    }
    if (typeof params.name !== "string" || !params.name.trim() || params.name.trim().length > 80 || /[\0\r\n]/.test(params.name)) {
      throw new Error("主题名必须是 1 到 80 个字符的单行文本");
    }
    // Check every source component before the bounded theme publisher opens the file.
    await realFile(imagePath, RESOURCE_LIMITS.assetBytes, "素材图片");
    await ensureState(paths, { platform, security: adapter() });
    await privateUserRoot({ create: true });
    const installed = await createSingleImageTheme({
      imagePath,
      name: params.name,
      storeRoot: userRoot,
      hooks: privateThemeHooks(extname(imagePath).toLowerCase()),
    });
    const loaded = await loadTheme(installed.path);
    return { themeId: installed.id, theme: await themeMetadata(loaded, "user"), applied: false };
  }

  async function runFlow(action, params, targetProduct = product) {
    if (platform !== "win32") throw new Error("此工作室入口仅支持 Windows 皮肤流程");
    if (action === "skin-apply" && targetProduct !== "workbuddy") await loadKnownTheme(params.themeId);
    if (targetProduct === "workbuddy") {
      return safeFlowResult(await (await workBuddy()).request({ action, params }), action, params.themeId);
    }
    await realDirectory(payloadRoot);
    // The executable validates its payload; still reject replacement links at the invocation boundary.
    await realFile(scriptPath, 128 * 1024, "皮肤操作入口");
    await realDirectory(dirname(runtimePath));
    const runtime = await lstat(runtimePath);
    if (!runtime.isFile() || runtime.isSymbolicLink() || !samePath(await realpath(runtimePath), runtimePath)) throw new Error("随包 Node.js 运行时无效");
    const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Action", action];
    if (action === "skin-apply") args.push("-Theme", params.themeId);
    let stdout;
    try {
      const result = await execFileImpl(trustedWindowsPowerShellPath(env), args, {
        cwd: payloadRoot,
        env: flowEnvironment(env),
        windowsHide: true,
        timeout: 300_000,
        maxBuffer: 1024 * 1024,
        shell: false,
      });
      if (String(result.stderr ?? "").trim()) throw new Error("皮肤操作入口返回了意外错误输出");
      stdout = String(result.stdout).replace(/^\uFEFF/, "");
    } catch (error) {
      throw new Error(skinFailureMessage(error));
    }
    let result;
    try { result = parseBoundedJson(Buffer.from(stdout), { maxBytes: 64 * 1024 }); }
    catch { throw new Error("皮肤操作返回无效 JSON，请重新读取本地状态"); }
    const verified = safeFlowResult(result, action, params.themeId);
    if (["skin-apply", "skin-restore"].includes(action) && !Object.hasOwn(verified, "reopenLauncher")) {
      throw new Error("皮肤操作未返回下次启动入口的配置结果，请使用完整新版工作室");
    }
    return verified;
  }

  async function execute(action, params) {
    if (action === "skin-list") return gallery();
    if (action === "skin-status") return { state: await localStatus() };
    if (action === "skin-create") return sharedLibraryLock(action, () => createTheme(params));
    if (action === "skin-delete") return sharedLibraryLock(action, () => deleteTheme(params));
    if (action === "community-install") return sharedLibraryLock(action, () => community.request({ action, params }));
    if (WINDOWS_STUDIO_COMMUNITY_ACTIONS.includes(action)) return community.request({ action, params });
    // WorkBuddy already owns the same shared lease in its service; nested acquisition self-deadlocks.
    if (action === "skin-apply" && product === "codex") return sharedLibraryLock(action, () => runFlow(action, params));
    return runFlow(action, params);
  }

  return Object.freeze({
    request(input) {
      if (!exact(input, ["action", "params"]) || typeof input.action !== "string" || !Object.hasOwn(PARAMS, input.action)
        || !exact(input.params, PARAMS[input.action])) return Promise.reject(new Error("不支持的皮肤操作或参数"));
      if (closing) return Promise.reject(new Error("工作室正在关闭，不再接受皮肤操作"));
      const { action, params } = input;
      const work = MUTATIONS.has(action) ? mutationQueue.then(() => execute(action, params)) : execute(action, params);
      if (MUTATIONS.has(action)) mutationQueue = work.catch(() => {});
      pending.add(work);
      void work.then(() => pending.delete(work), () => pending.delete(work));
      return work;
    },
    close() {
      if (!closePromise) {
        closing = true;
        closePromise = Promise.allSettled([...pending]).then(async () => {
          await community.close();
          if (workBuddyService) await (await workBuddyService).close();
        });
      }
      return closePromise;
    },
  });
}
