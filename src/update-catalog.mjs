import { compareStableVersions, parseStableVersion } from "./update-check.mjs";

export const CODEX_NPM_PACKAGE = "@openai/codex";
export const CODEX_NPM_REGISTRY = "https://registry.npmjs.org";
export const CODEX_NPM_METADATA = `${CODEX_NPM_REGISTRY}/@openai%2fcodex`;
export const NPM_CATALOG_MAX_BYTES = 16 * 1024 * 1024;
const MAX_VERSIONS = 10_000;

export function isStableCatalogVersion(value) {
  if (typeof value !== "string" || value.length > 60) return false;
  try { parseStableVersion(value); return true; } catch { return false; }
}

// A renderer may select a version, but cannot supply a registry, package or URL.
export function normalizeNpmArtifact(value, version) {
  if (!isStableCatalogVersion(version) || value?.name !== CODEX_NPM_PACKAGE || value.version !== version) {
    throw new Error("npm 官方源返回了无效包或版本");
  }
  const expectedTarball = `${CODEX_NPM_REGISTRY}/@openai/codex/-/codex-${version}.tgz`;
  if (value.dist?.tarball !== expectedTarball) throw new Error("npm 包下载地址不是预期的官方地址");
  const integrity = value.dist?.integrity;
  if (typeof integrity !== "string" || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity)) {
    throw new Error("npm 包缺少有效的 SHA-512 完整性摘要");
  }
  const encoded = integrity.slice("sha512-".length);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length !== 64 || bytes.toString("base64") !== encoded) throw new Error("npm 包完整性摘要无效");
  return { version, tarball: expectedTarball, integrity };
}

export function normalizeNpmCatalog(value) {
  if (value?.name !== CODEX_NPM_PACKAGE || !value.versions || typeof value.versions !== "object" || Array.isArray(value.versions)) {
    throw new Error("npm 官方源返回了无效版本目录");
  }
  const entries = Object.entries(value.versions);
  if (entries.length > MAX_VERSIONS) throw new Error("npm 版本目录超过数量限制");
  const artifacts = new Map();
  for (const [version, metadata] of entries) {
    if (!isStableCatalogVersion(version)) continue;
    // Reject a corrupt stable entry rather than offering an unverified artifact.
    artifacts.set(version, normalizeNpmArtifact(metadata, version));
  }
  const latestVersion = value["dist-tags"]?.latest;
  if (!isStableCatalogVersion(latestVersion) || !artifacts.has(latestVersion)) throw new Error("npm 目录的最新稳定版本无效");
  const versions = [...artifacts.keys()].sort((left, right) => compareStableVersions(right, left)).map((version) => {
    const timestamp = value.time?.[version];
    const publishedAt = typeof timestamp === "string" && timestamp.length <= 40 && Number.isFinite(Date.parse(timestamp))
      ? new Date(timestamp).toISOString() : null;
    return { version, channel: "npm", publishedAt, installable: true };
  });
  return { latestVersion, versions, artifacts };
}
