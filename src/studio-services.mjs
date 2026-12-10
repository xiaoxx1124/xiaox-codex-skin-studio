import { startControlServer } from "./control-server.mjs";
import { createManagedUpdates, createUpdatePolicyStore } from "./managed-updates.mjs";
import { createUpdateAdapters } from "./update-adapters.mjs";
import { createUpdateProtection } from "./update-protection.mjs";
import { createUpdateTransactionRunner } from "./update-operation-lock.mjs";
import {
  listCommunityThemes,
  downloadCommunityArtworkPreview,
  downloadCommunityTheme,
} from "./community-themes.mjs";
import { createSingleImageThemeFromBytes } from "./theme-store.mjs";

const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");

export async function createStudioServices({ paths, withThemeLease = (action) => action(), withUpdateTransaction = paths.stateRoot ? createUpdateTransactionRunner({ stateRoot: paths.stateRoot }) : (_scope, action) => action(), adapters = createUpdateAdapters({ stateRoot: paths.stateRoot, withTransaction: withUpdateTransaction }), protection = paths.stateRoot ? createUpdateProtection({ stateRoot: paths.stateRoot }) : undefined, store = createUpdatePolicyStore(paths.stateRoot, { withTransaction: (action) => withUpdateTransaction("policy", action) }), communityDeps = {}, publishTheme = createSingleImageThemeFromBytes } = {}) {
  const updates = await createManagedUpdates({ store, adapters, protection, withTransaction: withUpdateTransaction });
  let libraryBusy = false;
  let catalogueEpoch = 0;
  const allowedPackages = new Map();
  const previewCache = new Map();
  const previewJobs = new Map();

  async function previewFor(params, signal) {
    signal?.throwIfAborted();
    const item = allowedPackages.get(params.id);
    if (!item) throw new Error("请先刷新主题列表；在线预览只允许当前目录的主题");
    const token = `${item.id}\0${item.sha256}`;
    const cached = previewCache.get(token);
    if (cached) {
      previewCache.delete(token);
      previewCache.set(token, cached);
      return cached;
    }
    if (previewJobs.has(token)) return previewJobs.get(token);
    const work = (async () => {
      const theme = await downloadCommunityArtworkPreview({ id: params.id, item }, { ...communityDeps, signal });
      const { bytes: _bytes, extension: _extension, ...preview } = theme;
      if (allowedPackages.get(params.id) === item) {
        previewCache.set(token, preview);
        while (previewCache.size > 16) previewCache.delete(previewCache.keys().next().value);
      }
      return preview;
    })();
    previewJobs.set(token, work);
    void work.then(() => previewJobs.delete(token), () => previewJobs.delete(token));
    return work;
  }

  return {
    async request(input, { signal, markCommitStarted = () => {} } = {}) {
      if (!exact(input, ["action", "params"]) || typeof input.action !== "string") throw new Error("请求格式无效");
      const { action, params } = input;
      signal?.throwIfAborted();
      if (action === "update-status" && exact(params, [])) return updates.status();
      if (action === "update-policy" && exact(params, ["paused", "intervalMinutes"])) { markCommitStarted(); return updates.setPolicy(params); }
      if (action === "update-check" && exact(params, ["target"])) return updates.check(params.target, { signal });
      if (action === "update-versions" && exact(params, ["target"])) return updates.listVersions(params.target, { signal });
      if (action === "update-ignore" && exact(params, ["target", "version", "ignored"])) { markCommitStarted(); return updates.setIgnored(params); }
      if (action === "update-pin" && exact(params, ["target", "version"])) { markCommitStarted(); return updates.setPinned(params); }
      if (action === "update-takeover" && exact(params, ["target", "enabled", "confirmed", "acknowledgedScope"])) { markCommitStarted(); return updates.setTakeover(params); }
      if (action === "update-install" && exact(params, ["target", "version", "confirmed", "allowDowngrade"])) { markCommitStarted(); return updates.installVersion(params); }
      if (action === "update-import" && exact(params, ["target", "path", "version"])) { markCommitStarted(); return updates.importInstaller(params, { signal }); }
      if (action === "update-stage" && exact(params, ["target", "version"])) { markCommitStarted(); return updates.stageVersion(params, { signal }); }
      if (action === "update-cli-install" && exact(params, ["version", "confirmed"])) { markCommitStarted(); return updates.installCli(params); }
      if (action === "community-list" && exact(params, ["q", "sort", "offset"])) {
        const epoch = ++catalogueEpoch;
        allowedPackages.clear();
        previewCache.clear();
        previewJobs.clear();
        const result = await listCommunityThemes(params, { ...communityDeps, signal });
        signal?.throwIfAborted();
        if (epoch !== catalogueEpoch) {
          const stale = new Error("主题目录请求已被更新请求取代");
          stale.code = "STALE_CATALOGUE";
          throw stale;
        }
        for (const item of result.items) {
          allowedPackages.delete(item.id);
          allowedPackages.set(item.id, { ...item, catalogueEpoch: epoch });
        }
        while (allowedPackages.size > 120) allowedPackages.delete(allowedPackages.keys().next().value);
        return result;
      }
      if (["community-preview", "community-install"].includes(action) && exact(params, ["id"])) {
        const item = allowedPackages.get(params.id);
        const sha256 = item?.sha256;
        if (!item || (action === "community-install" && !sha256)) throw new Error("请先刷新主题列表；没有校验摘要的包不能安装");
        if (action === "community-preview") return previewFor(params, signal);
        if (libraryBusy) throw new Error("主题操作正在进行，请稍后重试");
        libraryBusy = true;
        try {
          const theme = await downloadCommunityTheme({ id: params.id, sha256 }, { ...communityDeps, signal });
          signal?.throwIfAborted();
          const { bytes, extension, ...preview } = theme;
          const installed = await withThemeLease(async () => {
            signal?.throwIfAborted();
            markCommitStarted();
            return publishTheme({ bytes, extension, name: theme.name, colors: theme.colors, appearance: theme.appearance, previewFocus: theme.previewFocus,
              provenance: { ...theme.provenance, author: theme.author, license: theme.license }, storeRoot: paths.userThemesRoot });
          });
          return { ...preview, id: installed.id };
        } finally { libraryBusy = false; }
      }
      throw new Error("不支持的操作或参数");
    },
    async close() {
      const result = await updates.close();
      await Promise.allSettled([...previewJobs.values()]);
      allowedPackages.clear();
      previewCache.clear();
      previewJobs.clear();
      return result;
    },
  };
}

export async function startManagedControlServer(options, servicesOptions) {
  const services = await createStudioServices(servicesOptions);
  try {
    const server = await startControlServer({ ...options, studioRequest: (input, context) => services.request(input, context) });
    return { ...server, close: async () => { await server.close(); await services.close(); } };
  } catch (error) {
    await services.close();
    throw error;
  }
}
