import { createHash } from "node:crypto";
import { setDefaultResultOrder } from "node:dns";
import { fetchBounded } from "./bounded-fetch.mjs";
import { unzipToMap } from "./community-zip.mjs";
import { validateImageMetadata } from "./image-metadata.mjs";
import { RESOURCE_LIMITS } from "./resource-limits.mjs";
import { safeThemeColors } from "./theme-safety.mjs";

export const COMMUNITY_ORIGIN = "https://api.dreamskin.cc";

// api.dreamskin.cc is dual-stack. On affected Windows networks Node's default
// "verbatim" order waits on an unusable IPv6 route before falling back, making
// the same catalogue request appear to hang. Prefer the IPv4 address first;
// loopback CDP continues to use its fixed 127.0.0.1 literals.
setDefaultResultOrder("ipv4first");
const ID = /^ver_[a-z0-9]{8,64}$/;
const SHA = /^[a-f0-9]{64}$/i;
const MEDIA = { "background.png": "image/png", "background.jpg": "image/jpeg", "background.jpeg": "image/jpeg", "background.webp": "image/webp" };
const text = (value, max = 100) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max) : "";
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const paletteInput = (colors) => ({ ...colors, surface: colors?.surface || colors?.panel || colors?.background });
const focus = (value) => Number.isFinite(value) ? Math.round(Math.max(0, Math.min(1, value)) * 100) : 50;

export function communityId(value) {
  if (typeof value !== "string" || !ID.test(value)) throw new Error("社区主题 ID 无效");
  return value;
}

export function normalizeCommunityList(data, options) {
  if (!data || !Array.isArray(data.items) || data.items.length > options.limit) throw new Error("主题库列表格式无效");
  return {
    total: count(data.total), ...options,
    items: data.items.map((item) => {
      const palette = safeThemeColors(paletteInput(item.displayMeta?.colors));
      return {
        id: communityId(item.id), name: text(item.name, 80) || "未命名主题",
        author: text(item.authorDisplayName, 80), license: text(item.license, 100),
        downloads: count(item.downloadCount), bytes: count(item.packageBytes),
        sha256: SHA.test(item.packageSha256 ?? "") ? item.packageSha256.toLowerCase() : "",
        colors: palette.colors, adjusted: palette.adjusted,
        appearance: ["light", "dark"].includes(item.displayMeta?.appearance) ? item.displayMeta.appearance : "system",
        previewFocus: { x: focus(item.displayMeta?.art?.focusX), y: focus(item.displayMeta?.art?.focusY) },
      };
    }),
  };
}

export async function listCommunityThemes(input = {}, deps = {}) {
  const options = {
    limit: 12,
    offset: Number.isSafeInteger(input.offset) && input.offset >= 0 && input.offset <= 100000 ? input.offset : 0,
    sort: ["popular", "recent", "favorites"].includes(input.sort) ? input.sort : "popular",
    q: text(input.q, 64).trim(),
  };
  const url = new URL("/v1/themes", COMMUNITY_ORIGIN);
  for (const [key, value] of Object.entries(options)) if (value !== "") url.searchParams.set(key, String(value));
  const bytes = await fetchBounded(url, { ...deps, maxBytes: 512 * 1024 });
  return normalizeCommunityList(JSON.parse(bytes.toString("utf8")), options);
}

// DreamSkin exposes artwork separately from the downloadable archive. Preview
// only these fixed same-origin resources; never evaluate its CSS or follow a
// server-supplied image URL. Installing still verifies the whole ZIP digest.
export async function downloadCommunityPreview({ id }, deps = {}) {
  communityId(id);
  const prefix = `/v1/themes/${id}/preview`;
  const expectedUrl = new URL(`${prefix}/background`, COMMUNITY_ORIGIN).href;
  const thumbnailUrl = new URL(`${prefix}/thumbnail`, COMMUNITY_ORIGIN).href;
  // DreamSkin's public gallery uses a fixed 640x360 thumbnail for cards. Fetch
  // that derivative together with metadata instead of the much larger original
  // background. Both endpoints are fixed, same-origin resources.
  const [metadata, bytes] = await Promise.all([
    fetchBounded(new URL(prefix, COMMUNITY_ORIGIN), { ...deps, maxBytes: 128 * 1024 }),
    fetchBounded(new URL(thumbnailUrl), { ...deps, maxBytes: RESOURCE_LIMITS.assetBytes }),
  ]);
  const info = JSON.parse(metadata.toString("utf8"));
  const theme = info?.theme;
  const mime = info?.background?.mime;
  if (theme?.schemaVersion !== 1 || typeof theme.id !== "string" || !Object.values(MEDIA).includes(mime)
    || info?.background?.url !== expectedUrl || MEDIA[theme.image] !== mime) throw new Error("在线预览格式不兼容或图片来源无效");
  // The thumbnail may intentionally use JPEG even when the full artwork is PNG
  // or WebP. Validate the derivative by its actual raster container.
  const metadataImage = validateImageMetadata(bytes);
  const palette = safeThemeColors(paletteInput(theme.colors));
  return { bytes, extension: metadataImage.mime === "image/jpeg" ? ".jpg" : metadataImage.mime === "image/webp" ? ".webp" : ".png",
    dataUrl: `data:${metadataImage.mime};base64,${bytes.toString("base64")}`,
    name: text(theme.name, 80) || "社区主题", colors: palette.colors,
    appearance: ["light", "dark"].includes(theme.appearance) ? theme.appearance : "system",
    previewFocus: { x: focus(theme.art?.focusX), y: focus(theme.art?.focusY) },
    adjusted: palette.adjusted, sourceThemeId: text(theme.id, 100), previewOnly: true,
    compatibility: "在线图片预览；尚未下载或安装主题包。安装时会独立校验完整主题包。" };
}

// Native Windows Studio already has authenticated catalogue metadata. Fetch
// only the fixed artwork resource and reuse those catalogue fields, avoiding a
// second JSON round trip for every selected card.
export async function downloadCommunityArtworkPreview({ id, item }, deps = {}) {
  communityId(id);
  if (!item || item.id !== id || typeof item.name !== "string" || item.name.length > 80
    || !item.colors || typeof item.colors !== "object" || Array.isArray(item.colors)
    || !["light", "dark", "system"].includes(item.appearance)
    || !item.previewFocus || !Number.isInteger(item.previewFocus.x) || !Number.isInteger(item.previewFocus.y)
    || item.previewFocus.x < 0 || item.previewFocus.x > 100
    || item.previewFocus.y < 0 || item.previewFocus.y > 100) {
    throw new Error("当前主题库元数据不完整，拒绝加载在线预览");
  }
  const thumbnailUrl = new URL(`/v1/themes/${id}/preview/thumbnail`, COMMUNITY_ORIGIN);
  let cached = null;
  if (deps.artworkCache && typeof deps.artworkCache.read === "function") {
    try { cached = await deps.artworkCache.read(id); } catch {}
  }
  let bytes = cached?.bytes;
  if (!Buffer.isBuffer(bytes)) {
    bytes = await fetchBounded(thumbnailUrl, {
      ...deps,
      maxBytes: RESOURCE_LIMITS.assetBytes,
    });
  }
  const metadata = validateImageMetadata(bytes);
  if (cached && (cached.mime !== metadata.mime
    || cached.extension !== (metadata.mime === "image/jpeg" ? ".jpg" : metadata.mime === "image/webp" ? ".webp" : ".png"))) {
    cached = null;
  }
  if (!cached && deps.artworkCache && typeof deps.artworkCache.write === "function") {
    try { await deps.artworkCache.write(id, bytes, metadata.mime); } catch {}
  }
  const palette = safeThemeColors(item.colors);
  return {
    bytes,
    extension: metadata.mime === "image/jpeg" ? ".jpg" : metadata.mime === "image/webp" ? ".webp" : ".png",
    name: text(item.name, 80) || "社区主题",
    author: text(item.author, 80),
    license: text(item.license, 100),
    colors: palette.colors,
    appearance: item.appearance,
    previewFocus: { ...item.previewFocus },
    adjusted: item.adjusted === true || palette.adjusted,
    sourceThemeId: id,
    previewOnly: true,
    compatibility: "在线图片预览；尚未下载或安装主题包。安装时会独立校验完整主题包。",
  };
}

export function parseCommunityPackage(bytes) {
  const files = unzipToMap(bytes, { maxFiles: 12, maxEntrySize: RESOURCE_LIMITS.assetBytes, maxTotalSize: 12 * 1024 * 1024 });
  const allowed = new Set(["manifest.json", "theme.json", "theme.css", ...Object.keys(MEDIA)]);
  for (const name of files.keys()) if (!allowed.has(name)) throw new Error(`主题包包含不受支持的文件：${name}`);
  const json = (name) => {
    const value = files.get(name);
    if (!value || value.length > 64 * 1024) throw new Error(`${name} 缺失或过大`);
    const parsed = JSON.parse(value.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${name} 无效`);
    return parsed;
  };
  const manifest = json("manifest.json");
  const theme = json("theme.json");
  if (manifest.packageVersion !== 1 || manifest.skinApiVersion !== 1 || manifest.themeId !== theme.id || !Array.isArray(manifest.files)) throw new Error("主题清单版本或主题身份不兼容");
  const declared = new Set();
  for (const file of manifest.files) {
    if (!file || !allowed.has(file.path) || file.path === "manifest.json" || declared.has(file.path) || !SHA.test(file.sha256 ?? "")) throw new Error("主题文件清单无效");
    const content = files.get(file.path);
    if (!content || content.length !== file.bytes || createHash("sha256").update(content).digest("hex") !== file.sha256.toLowerCase()) throw new Error("主题文件摘要或大小不匹配");
    declared.add(file.path);
  }
  if ([...files.keys()].some((name) => name !== "manifest.json" && !declared.has(name))) throw new Error("主题包包含未声明的文件");
  const backgrounds = [...files.keys()].filter((name) => MEDIA[name]);
  if (theme.schemaVersion !== 1 || typeof theme.id !== "string" || backgrounds.length !== 1 || theme.image !== backgrounds[0]) {
    throw new Error("主题包格式不兼容：只支持 schemaVersion 1 单背景主题");
  }
  const background = backgrounds[0];
  const image = files.get(background);
  validateImageMetadata(image, { expectedMime: MEDIA[background] });
  const palette = safeThemeColors(paletteInput(theme.colors));
  // Community CSS is never evaluated; regenerate from the native template.
  return {
    bytes: image, extension: background.slice(background.lastIndexOf(".")),
    name: text(theme.name, 80) || "社区主题", colors: palette.colors,
    dataUrl: `data:${MEDIA[background]};base64,${image.toString("base64")}`,
    adjusted: palette.adjusted, sourceThemeId: text(manifest.themeId || theme.id, 100),
    appearance: ["light", "dark"].includes(theme.appearance) ? theme.appearance : "system",
    previewFocus: { x: focus(theme.art?.focusX), y: focus(theme.art?.focusY) },
    author: text(manifest.publisher?.displayName, 80), license: text(manifest.license, 150),
    compatibility: "已转换为 HeiGe 原生单背景主题；社区 CSS、布局与动画未执行",
  };
}

export async function downloadCommunityTheme({ id, sha256 }, deps = {}) {
  communityId(id);
  if (typeof sha256 !== "string" || !SHA.test(sha256)) throw new Error("服务未提供有效 SHA-256，拒绝安装；请刷新主题列表");
  const bytes = await fetchBounded(new URL(`/v1/themes/${id}/download`, COMMUNITY_ORIGIN), {
    ...deps, maxBytes: 16 * 1024 * 1024, timeoutMs: 45000,
  });
  if (createHash("sha256").update(bytes).digest("hex") !== sha256.toLowerCase()) throw new Error("主题包 SHA-256 不匹配，已拒绝");
  return { ...parseCommunityPackage(bytes), provenance: { provider: "dreamskin", packageId: id, sha256: sha256.toLowerCase() } };
}
