import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join, delimiter, isAbsolute } from "node:path";
import { lstat, readFile, realpath, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fetchBounded, readResponseBytes } from "./bounded-fetch.mjs";
import { compareStableVersions } from "./update-check.mjs";
import { readCodexVersion, resolveCodexApp } from "./codex-app.mjs";
import {
  CODEX_NPM_METADATA,
  NPM_CATALOG_MAX_BYTES,
  isStableCatalogVersion,
  normalizeNpmArtifact,
  normalizeNpmCatalog,
} from "./update-catalog.mjs";
import { readInstalledCodexStoreVersion, readInstalledWorkBuddyVersion, readWorkBuddyUpdateLayout } from "./installed-app-version.mjs";
import { createUpdateArtifactStore } from "./update-artifacts.mjs";
import { downloadVerifiedUpdate, privateUpdateDownloadDirectory, verifyDownloadedFile } from "./update-download.mjs";

const runFile = promisify(execFile);
export const OFFICIAL_UPDATE_URLS = Object.freeze({
  "codex-desktop": "https://chatgpt.com/codex",
  "codex-cli": "https://developers.openai.com/codex/cli/",
  workbuddy: "https://www.codebuddy.cn/work/",
});

// Invoke npm's JS entry using Node, never npm.cmd through a shell.
export async function resolveNpmCli({ env = process.env, node = process.execPath } = {}) {
  const roots = [dirname(node), ...(env.PATH ?? env.Path ?? "").split(delimiter)].filter((path) => isAbsolute(path));
  const candidates = roots.flatMap((root) => [join(root, "node_modules", "npm", "bin", "npm-cli.js"), join(root, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")]);
  for (const candidate of candidates) {
    try {
      const canonical = await realpath(candidate);
      const packageFile = join(dirname(dirname(canonical)), "package.json");
      const metadata = JSON.parse(await readFile(packageFile, "utf8"));
      if (metadata.name === "npm") return canonical;
    } catch {}
  }
  throw new Error("未找到 npm 安装；请使用原安装渠道更新 Codex CLI");
}

export function normalizeWorkBuddyRelease(value) {
  const productVersion = value?.productVersion ?? value?.version;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/.exec(productVersion ?? "");
  const version = match?.slice(1, 4).join(".");
  if (!isStableCatalogVersion(version) || productVersion.length > 60 || !match.slice(1).filter(Boolean).every((part) => Number.isSafeInteger(Number(part)))) throw new Error("WorkBuddy 官方源返回了无效产品版本");
  const result = { version, productVersion };
  // The renderer never receives this descriptor. Only the observed official
  // HTTPS CDN, expected product/layout path and a complete SHA-256 can be staged.
  try {
    const url = new URL(value.url);
    const path = `/workbuddy/saas/win32-x64-user/WorkBuddy-win32-x64-user-${productVersion}-`;
    if (url.protocol === "https:" && url.hostname === "download.codebuddy.cn" && !url.port && !url.username && !url.password && !url.hash && !url.search && url.pathname.startsWith(path) && /^[a-f0-9]{8}\.exe$/.test(url.pathname.slice(path.length)) && /^[a-f0-9]{64}$/.test(value.sha256hash ?? "")) {
      result.artifact = { url: url.href, sha256: value.sha256hash, productVersion };
    }
  } catch {}
  return result;
}

export function createUpdateAdapters({ run = runFile, fetchImpl = globalThis.fetch, platform = process.platform, arch = process.arch, env = process.env, findNpm = resolveNpmCli,
  stateRoot, resolveApp = resolveCodexApp, readAppVersion = readCodexVersion, readWorkBuddyVersion = readInstalledWorkBuddyVersion, readWorkBuddyLayout = readWorkBuddyUpdateLayout, artifactStore, withTransaction = (_scope, action) => action(),
} = {}) {
  const npm = async (args, options = {}) => run(process.execPath, [await findNpm({ env }), ...args], {
    shell: false, windowsHide: true, maxBuffer: 512 * 1024, timeout: 20000, ...options,
  });
  let npmArtifacts = new Map();
  const workBuddyArtifacts = new Map();
  const desktopVersions = new Map();
  const archive = artifactStore ?? (stateRoot && platform === "win32" ? createUpdateArtifactStore({ stateRoot, platform, env, run, withTransaction,
    resolveWorkBuddy: () => resolveApp({ product: "workbuddy", platform, env }),
  }) : null);
  const localCli = async ({ signal } = {}) => {
    try {
      const { stdout } = await npm(["list", "--global", "--depth=0", "--json", "--ignore-scripts"], { signal });
      const version = JSON.parse(stdout)?.dependencies?.["@openai/codex"]?.version;
      return { version: isStableCatalogVersion(version) ? version : null, error: null };
    } catch (error) {
      if (signal?.aborted) signal.throwIfAborted();
      return { version: null, error: error.code === "ABORT_ERR" ? "检查已取消" : "无法读取全局 npm 安装" };
    }
  };
  const installCli = async (version, options = {}) => {
    if (!isStableCatalogVersion(version)) throw new Error("CLI 版本无效");
    if (!npmArtifacts.has(version)) await api.listVersions("codex-cli", options);
    return api.installVersion("codex-cli", version, options);
  };
  const stageNpm = (artifact, { signal } = {}) => withTransaction("artifacts", async () => {
    const directory = await privateUpdateDownloadDirectory(stateRoot, "codex-cli");
    const expectedDigest = artifact.integrity.slice("sha512-".length);
    const options = { algorithm: "sha512", encoding: "base64", expectedDigest, maxBytes: 256 * 1024 * 1024 };
    const path = join(directory, Buffer.from(expectedDigest, "base64").toString("hex") + ".tgz");
    try { await lstat(path); await verifyDownloadedFile(path, options); return path; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const temporary = join(directory, `.download-${randomUUID()}.tgz`);
    try {
      await downloadVerifiedUpdate(artifact.tarball, temporary, { ...options, fetchImpl, signal });
      signal?.throwIfAborted();
      await rename(temporary, path);
      await verifyDownloadedFile(path, options);
      return path;
    } finally { await rm(temporary, { force: true }); }
  });
  const localDesktop = async (id, { signal } = {}) => {
    if (!["codex-desktop", "workbuddy"].includes(id)) throw new Error("更新目标无效");
    const product = id === "workbuddy" ? "workbuddy" : "codex";
    let currentVersion = null;
    let channel = "unknown";
    let updateLayout = null;
    const boundedRun = (file, args, options = {}) => run(file, args, { ...options, signal, timeout: 10000, windowsHide: true, maxBuffer: 64 * 1024 });
    try {
      const app = await resolveApp({ product, platform, env });
      currentVersion = id === "workbuddy" ? await readWorkBuddyVersion(app, { platform }) : await readAppVersion({ ...app, platform, env, exec: boundedRun });
      channel = app.source;
      if (id === "workbuddy") updateLayout = await readWorkBuddyLayout(app, { platform, arch });
    } catch (error) { if (signal?.aborted) signal.throwIfAborted(); }
    if (!currentVersion && platform === "win32" && id === "codex-desktop") {
      try {
        currentVersion = await readInstalledCodexStoreVersion({ run: boundedRun, env, signal });
        if (currentVersion) channel = "Microsoft Store / MSIX";
      } catch (error) { if (signal?.aborted) signal.throwIfAborted(); }
    }
    return { currentVersion: typeof currentVersion === "string" ? currentVersion.slice(0, 60) : null, channel, updateLayout };
  };
  const workBuddyLatest = async ({ currentVersion, updateLayout }, { signal } = {}) => {
    if (platform !== "win32" || arch !== "x64" || updateLayout !== "win32-x64-user" || !isStableCatalogVersion(currentVersion)) return null;
    const response = await fetchImpl(`https://www.workbuddy.cn/v2/update?platform=workbuddy-${updateLayout}&version=${currentVersion}`, {
      redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
      headers: { Accept: "application/json", "User-Agent": "HeiGe-Skin-Studio-Fork/1" },
    });
    if (response.status === 204) { await response.body?.cancel().catch(() => {}); return currentVersion; }
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(`WorkBuddy 官方服务返回 HTTP ${response.status}`); }
    const release = normalizeWorkBuddyRelease(JSON.parse((await readResponseBytes(response, 128 * 1024)).toString("utf8")));
    if (release.artifact) workBuddyArtifacts.set(release.version, release.artifact);
    return release.version;
  };
  const api = {
    async readCurrentVersion(id, { signal } = {}) {
      if (id === "codex-cli") return (await localCli({ signal })).version;
      return (await localDesktop(id, { signal })).currentVersion;
    },
    async check(id, { signal } = {}) {
      if (id === "codex-cli") {
        const { version: local, error: npmError } = await localCli({ signal });
        const latest = JSON.parse((await fetchBounded("https://registry.npmjs.org/@openai%2fcodex/latest", { fetchImpl, signal, maxBytes: 128 * 1024 })).toString("utf8"));
        if (latest.name !== "@openai/codex" || !isStableCatalogVersion(latest.version)) throw new Error("npm 官方源返回了无效版本");
        return {
          status: local ? (compareStableVersions(local, latest.version) < 0 ? "update-available" : "latest") : "manual",
          channel: local ? "npm" : "unknown", currentVersion: local, latestVersion: latest.version,
          note: local ? "仅更新检测到的 npm 全局安装；不会切换其他渠道" : (npmError || "未检测到 npm 全局安装；请通过原安装渠道更新"),
        };
      }
      const local = await localDesktop(id, { signal });
      const { currentVersion, channel } = local;
      const latestVersion = id === "workbuddy" ? await workBuddyLatest(local, { signal }) : null;
      return {
        status: latestVersion ? (compareStableVersions(currentVersion, latestVersion) < 0 ? "update-available" : "latest") : "manual", channel, currentVersion, latestVersion,
        note: latestVersion ? "最新版本来自 WorkBuddy 官方更新源；选择版本安装需先导入可验证的官方签名安装包。" : "未接入稳定的官方版本目录；可导入官方签名安装包管理历史版本，或到原渠道检查更新。",
      };
    },
    async listVersions(id, { signal } = {}) {
      if (id !== "codex-cli") {
        if (!["codex-desktop", "workbuddy"].includes(id)) throw new Error("更新目标无效");
        desktopVersions.delete(id);
        if (id === "workbuddy") workBuddyArtifacts.clear();
        const local = await localDesktop(id, { signal });
        const versions = archive ? await archive.list(id, { signal }) : [];
        let latestVersion = null;
        let remoteError = null;
        if (id === "workbuddy") {
          try { latestVersion = await workBuddyLatest(local, { signal }); }
          catch (error) { if (signal?.aborted) signal.throwIfAborted(); remoteError = "官方版本检查失败；本地已校验安装包仍可使用。"; }
        }
        if (latestVersion && !versions.some((item) => item.version === latestVersion)) versions.push({ version: latestVersion, channel: "official-feed", installable: false, downloadable: Boolean(archive && stateRoot && workBuddyArtifacts.has(latestVersion)), source: "WorkBuddy 官方更新源；尚未归档签名安装包" });
        versions.sort((left, right) => {
          const a = left.version.split(".").map(Number), b = right.version.split(".").map(Number);
          for (let index = 0; index < Math.max(a.length, b.length); index++) if ((a[index] ?? 0) !== (b[index] ?? 0)) return (b[index] ?? 0) - (a[index] ?? 0);
          return 0;
        });
        desktopVersions.set(id, new Set(versions.filter((item) => item.installable).map((item) => item.version)));
        return { target: id, supported: Boolean(archive || latestVersion), ...local, latestVersion, versions, canImport: Boolean(archive),
          reason: ["历史版本通过导入官方签名安装包添加；安装前需手动退出目标客户端，管理器不会强制关闭进程。", archive ? "" : "当前平台或私有存储未配置，不能导入安装包。", remoteError].filter(Boolean).join(" ") };
      }
      npmArtifacts = new Map();
      const { version: currentVersion, error } = await localCli({ signal });
      // The abbreviated packument contains all versions and their SRI without readme/history bulk.
      const metadata = await fetchBounded(CODEX_NPM_METADATA, { signal, maxBytes: NPM_CATALOG_MAX_BYTES,
        fetchImpl: (url, options) => fetchImpl(url, { ...options, headers: { ...options.headers, Accept: "application/vnd.npm.install-v1+json" } }),
      });
      const catalog = normalizeNpmCatalog(JSON.parse(metadata.toString("utf8")));
      signal?.throwIfAborted();
      npmArtifacts = catalog.artifacts;
      return { target: id, supported: true, channel: currentVersion ? "npm" : "unknown", currentVersion,
        latestVersion: catalog.latestVersion, versions: catalog.versions.map((item) => ({ ...item, installable: currentVersion !== null })),
        ...(currentVersion ? {} : { reason: error || "未检测到 npm 全局安装；可查看目录，但不会切换现有安装渠道。" }),
      };
    },
    async installVersion(id, version, { signal } = {}) {
      if (id !== "codex-cli") {
        if (!archive || !desktopVersions.get(id)?.has(version)) throw new Error("请先导入官方签名安装包并刷新版本目录，再选择可安装的版本");
        return archive.install(id, version, { signal });
      }
      if (!isStableCatalogVersion(version)) throw new Error("CLI 版本无效");
      const expected = npmArtifacts.get(version);
      if (!expected) throw new Error("请先刷新版本目录并选择目录中的版本");
      const { version: currentVersion } = await localCli({ signal });
      if (!currentVersion) throw new Error("未检测到 npm 全局安装；不能切换其他安装渠道");
      const metadata = JSON.parse((await fetchBounded(`${CODEX_NPM_METADATA}/${version}`, { fetchImpl, signal, maxBytes: 256 * 1024 })).toString("utf8"));
      const actual = normalizeNpmArtifact(metadata, version);
      if (actual.integrity !== expected.integrity || actual.tarball !== expected.tarball) throw new Error("安装包摘要与版本目录不一致，请刷新目录后重试");
      const path = await stageNpm(actual, { signal });
      signal?.throwIfAborted();
      // The selected main package is installed from its verified bytes. npm no
      // longer resolves @openai/codex@version a second time during installation.
      await npm(["install", "--global", path, "--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org", "--@openai:registry=https://registry.npmjs.org"], { timeout: 300000, ...(signal ? { signal } : {}) });
    },
    async importInstaller(id, input, { signal } = {}) {
      if (!["codex-desktop", "workbuddy"].includes(id) || !archive) throw new Error("此目标或平台不支持本地安装包导入");
      await archive.importInstaller(id, input, { signal });
      return api.listVersions(id, { signal });
    },
    async stageVersion(id, version, { signal } = {}) {
      if (id !== "workbuddy" || !archive || !stateRoot || !isStableCatalogVersion(version)) throw new Error("该目标或版本没有可下载的官方安装包");
      const release = workBuddyArtifacts.get(version);
      if (!release) throw new Error("请先刷新版本目录并选择可下载的官方版本");
      const directory = await privateUpdateDownloadDirectory(stateRoot, "workbuddy");
      const temporary = join(directory, `.download-${randomUUID()}.exe`);
      try {
        await downloadVerifiedUpdate(release.url, temporary, { fetchImpl, signal, algorithm: "sha256", expectedDigest: release.sha256, timeoutMs: 15 * 60_000 });
        signal?.throwIfAborted();
        await archive.importInstaller("workbuddy", { path: temporary, version, productVersion: release.productVersion }, { signal });
      } finally { await rm(temporary, { force: true }); }
      return api.listVersions("workbuddy", { signal });
    },
    installCli,
  };
  return api;
}
