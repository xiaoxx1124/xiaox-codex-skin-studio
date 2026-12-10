import { downloadCommunityArtworkPreview, downloadCommunityTheme, listCommunityThemes } from "./community-themes.mjs";

const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^ver_[a-z0-9]{8,64}$/;
const ACTIONS = Object.freeze({ "community-list": ["q", "sort", "offset"], "community-preview": ["id"], "community-install": ["id"] });
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, keys) => plain(value) && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
const MAX_TRUSTED = 120;
const MAX_CACHED = 3;

export const WINDOWS_STUDIO_COMMUNITY_ACTIONS = Object.freeze(Object.keys(ACTIONS));

/** The native studio uses the original authenticated DreamSkin package reader. */
export function createWindowsStudioCommunity({ communityDeps = {}, makePreview, installTheme } = {}) {
  if (typeof makePreview !== "function" || typeof installTheme !== "function") throw new Error("社区主题需要经过校验的预览与私有发布入口");
  const allowed = new Map();
  const cache = new Map();
  const previewCache = new Map();
  const previewJobs = new Map();
  const pending = new Set();
  let query = null;
  let closing = false;
  let tail = Promise.resolve();
  let catalogueEpoch = 0;
  let closePromise;

  async function listing(params) {
    if (typeof params.q !== "string" || params.q.length > 64 || /[\u0000-\u001f\u007f]/.test(params.q)
      || !["popular", "recent", "favorites"].includes(params.sort) || !Number.isSafeInteger(params.offset)
      || params.offset < 0 || params.offset > 100000) throw new Error("主题库搜索最多 64 个单行字符，排序或页码无效");
    const nextQuery = JSON.stringify([params.q.trim(), params.sort]);
    if (query !== nextQuery || params.offset === 0) {
      allowed.clear();
      cache.clear();
      previewCache.clear();
      catalogueEpoch += 1;
    }
    query = nextQuery;
    let result;
    try { result = await listCommunityThemes(params, communityDeps); }
    catch (error) {
      allowed.clear();
      cache.clear();
      previewCache.clear();
      catalogueEpoch += 1;
      query = null;
      throw error;
    }
    for (const item of result.items) {
      allowed.delete(item.id);
      allowed.set(item.id, { ...item, catalogueEpoch });
      if (cache.get(item.id)?.sha256 !== item.sha256) cache.delete(item.id);
      if (previewCache.get(item.id)?.token !== `${catalogueEpoch}:${item.id}`) previewCache.delete(item.id);
    }
    while (allowed.size > MAX_TRUSTED) {
      const oldest = allowed.keys().next().value;
      allowed.delete(oldest);
      cache.delete(oldest);
      previewCache.delete(oldest);
    }
    const total = Math.max(result.total, result.offset + result.items.length);
    return { ...result, total, hasMore: result.items.length > 0 && result.offset + result.items.length < total };
  }

  async function packageFor(id) {
    if (typeof id !== "string" || !ID.test(id)) throw new Error("社区主题 ID 无效");
    const sha256 = allowed.get(id)?.sha256;
    if (!sha256 || !SHA256.test(sha256)) throw new Error("请先刷新主题库；没有当前目录校验摘要的主题不能下载或安装");
    let cached = cache.get(id);
    if (!cached || cached.sha256 !== sha256) {
      const { dataUrl: _originalDataUrl, ...theme } = await downloadCommunityTheme({ id, sha256 }, communityDeps);
      cached = { sha256, theme };
    }
    cache.delete(id);
    cache.set(id, cached);
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
    return cached.theme;
  }

  async function previewFor(params) {
    if (typeof params.id !== "string" || !ID.test(params.id)) throw new Error("社区主题 ID 无效");
    const item = allowed.get(params.id);
    if (!item) throw new Error("请先刷新主题库；在线预览只允许当前目录的主题");
    const token = `${item.catalogueEpoch}:${item.id}`;
    const cached = previewCache.get(params.id);
    if (cached?.token === token) {
      previewCache.delete(params.id);
      previewCache.set(params.id, cached);
      return cached.result;
    }
    if (previewJobs.has(token)) return previewJobs.get(token);

    const work = (async () => {
      const theme = await downloadCommunityArtworkPreview({ id: params.id, item }, communityDeps);
      const preview = await makePreview({ bytes: theme.bytes, extension: theme.extension, themeId: params.id, origin: "community" });
      const result = {
        id: params.id,
        name: theme.name,
        author: item.author,
        license: item.license,
        description: theme.compatibility,
        appearance: theme.appearance,
        colors: theme.colors,
        previewFocus: theme.previewFocus,
        previewDataUrl: preview.previewDataUrl,
        previewUnavailable: preview.previewUnavailable,
        adjusted: theme.adjusted,
        compatibility: theme.compatibility,
        sourceThemeId: theme.sourceThemeId,
        previewOnly: true,
      };
      const latest = allowed.get(params.id);
      if (!closing && latest?.catalogueEpoch === item.catalogueEpoch) {
        previewCache.delete(params.id);
        previewCache.set(params.id, { token, result, bytes: Buffer.byteLength(result.previewDataUrl ?? "") });
        const previewBytes = () => [...previewCache.values()].reduce((size, entry) => size + entry.bytes, 0);
        while (previewCache.size > 12 || previewBytes() > 24 * 1024 * 1024) previewCache.delete(previewCache.keys().next().value);
      }
      return result;
    })();
    previewJobs.set(token, work);
    pending.add(work);
    void work.then(() => pending.delete(work), () => pending.delete(work));
    void work.then(() => previewJobs.delete(token), () => previewJobs.delete(token));
    return work;
  }

  async function execute(action, params) {
    if (action === "community-list") return listing(params);
    if (action === "community-preview") return previewFor(params);
    const theme = await packageFor(params.id);
    const { id, theme: installedTheme } = await installTheme(theme);
    return { id, themeId: id, sourcePackageId: params.id, theme: installedTheme, applied: false };
  }

  return Object.freeze({
    request(input) {
      if (!exact(input, ["action", "params"]) || typeof input.action !== "string" || !Object.hasOwn(ACTIONS, input.action)
        || !exact(input.params, ACTIONS[input.action])) return Promise.reject(new Error("不支持的主题库操作或参数"));
      if (closing) return Promise.reject(new Error("主题库正在关闭，不再接受新操作"));
      if (input.action === "community-preview") return previewFor(input.params);
      const work = tail.then(() => execute(input.action, input.params));
      tail = work.catch(() => {});
      return work;
    },
    close() {
      if (!closePromise) {
        closing = true;
        closePromise = Promise.allSettled([tail, ...pending]).then(() => {
          allowed.clear();
          cache.clear();
          previewCache.clear();
          previewJobs.clear();
        });
      }
      return closePromise;
    },
  });
}
