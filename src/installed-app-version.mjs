import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { dirname, join, basename, isAbsolute } from "node:path";
import { isolatedWindowsPowerShellEnvironment, trustedWindowsPowerShellPath } from "./windows-secure-fs.mjs";
import { isStableCatalogVersion } from "./update-catalog.mjs";

async function readExact(handle, length, position) {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const result = await handle.read(bytes, offset, length - offset, position + offset);
    if (result.bytesRead === 0) throw new Error("ASAR 文件已截断");
    offset += result.bytesRead;
  }
  return bytes;
}

// Inspect an installed archive without loading or executing any of its JavaScript.
export async function readAsarEntry(archivePath, entryPath, { maxEntryBytes = 256 * 1024, maxHeaderBytes = 8 * 1024 * 1024 } = {}) {
  if (typeof entryPath !== "string" || !entryPath || entryPath.includes("\\") || entryPath.split("/").some((part) => !part || [".", ".."].includes(part))) throw new Error("ASAR 条目路径无效");
  if (!Number.isSafeInteger(maxEntryBytes) || maxEntryBytes < 1 || maxEntryBytes > 8 * 1024 * 1024 || !Number.isSafeInteger(maxHeaderBytes) || maxHeaderBytes < 8 || maxHeaderBytes > 16 * 1024 * 1024) throw new Error("ASAR 读取预算无效");
  const handle = await open(archivePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 16) throw new Error("ASAR 不是普通归档文件");
    const prefix = await readExact(handle, 16, 0);
    const headerSize = prefix.readUInt32LE(4);
    const jsonSize = prefix.readUInt32LE(12);
    if (prefix.readUInt32LE(0) !== 4 || headerSize < 8 || headerSize > maxHeaderBytes || jsonSize < 2 || jsonSize > headerSize - 8 || headerSize + 8 > before.size) throw new Error("ASAR 目录头无效或超过限制");
    let entry = JSON.parse((await readExact(handle, jsonSize, 16)).toString("utf8"));
    for (const component of entryPath.split("/")) {
      if (!entry?.files || !Object.hasOwn(entry.files, component)) throw new Error("ASAR 中没有所需条目");
      entry = entry.files[component];
      if (!entry || typeof entry !== "object" || entry.link || entry.unpacked) throw new Error("ASAR 条目不能是链接或外置文件");
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > maxEntryBytes || typeof entry.offset !== "string" || !/^(0|[1-9]\d*)$/.test(entry.offset)) throw new Error("ASAR 条目大小或位置无效");
    const position = headerSize + 8 + Number(entry.offset);
    if (!Number.isSafeInteger(position) || position < headerSize + 8 || position + entry.size > before.size) throw new Error("ASAR 条目超出文件边界");
    const bytes = await readExact(handle, entry.size, position);
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) throw new Error("ASAR 在读取期间发生变化");
    return bytes;
  } finally { await handle.close(); }
}

async function isRegularFile(path) {
  try { const info = await lstat(path); return info.isFile() && !info.isSymbolicLink(); }
  catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return false; throw error; }
}

function versionOrder(name) {
  const parts = name.split(".").map((part) => Number(part));
  return parts.every((part) => Number.isSafeInteger(part)) ? parts : null;
}

// WorkBuddy 5.12.3 起把归档放到 versions\<version>\resources\app.asar，
// 旧版仍是 <install>\resources\app.asar。只读探测，不执行安装内容。
export async function windowsWorkBuddyResourcesRoot(app) {
  if (typeof app?.resourcesPath === "string" && app.resourcesPath) return app.resourcesPath;
  const install = dirname(app.executablePath);
  const legacy = join(install, "resources");
  if (await isRegularFile(join(legacy, "app.asar"))) return legacy;
  let entries;
  try { entries = await readdir(join(install, "versions"), { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return legacy; throw error; }
  const ranked = entries
    .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+)+$/.test(entry.name) && versionOrder(entry.name) !== null)
    .sort((first, second) => {
      const a = versionOrder(first.name), b = versionOrder(second.name);
      for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
        const diff = (b[index] ?? 0) - (a[index] ?? 0);
        if (diff !== 0) return diff;
      }
      return 0;
    });
  for (const entry of ranked) {
    const candidate = join(install, "versions", entry.name, "resources");
    if (await isRegularFile(join(candidate, "app.asar"))) return candidate;
  }
  return legacy;
}

export async function readInstalledWorkBuddyVersion(app, { platform = process.platform } = {}) {
  const archive = platform === "darwin" ? join(app.appPath, "Contents", "Resources", "app.asar") : join(await windowsWorkBuddyResourcesRoot(app), "app.asar");
  const metadata = JSON.parse((await readAsarEntry(archive, "package.json", { maxEntryBytes: 128 * 1024 })).toString("utf8"));
  if (metadata.name !== "@genie/workbuddy-desktop" || !isStableCatalogVersion(metadata.version)) throw new Error("WorkBuddy 产品元数据无效");
  return metadata.version;
}

// The shipped updater uses -user for NSIS/Inno and -archive for portable
// layouts. Only the observed NSIS user layout is offered for managed downloads.
export async function readWorkBuddyUpdateLayout(app, { platform = process.platform, arch = process.arch } = {}) {
  if (platform !== "win32" || arch !== "x64" || typeof app?.executablePath !== "string" || !isAbsolute(app.executablePath) || basename(app.executablePath) !== "WorkBuddy.exe") return null;
  try {
    const info = await lstat(join(dirname(app.executablePath), "Uninstall WorkBuddy.exe"));
    return info.isFile() && !info.isSymbolicLink() ? "win32-x64-user" : null;
  } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// Registered Appx metadata is preferred. In restricted sessions Get-AppxPackage
// may return nothing; then inspect only the protected WindowsApps package of a
// currently running Codex process. No application is started by this query.
export const CODEX_STORE_VERSION_SCRIPT = String.raw`& {
$ErrorActionPreference = 'Stop'
$publisher = 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'
$packages = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -ceq 'OpenAI.Codex' -and $_.Publisher -ceq $publisher -and $_.PackageFamilyName -ceq 'OpenAI.Codex_2p2nqsd0c76g0'
})
if ($packages.Count -eq 1) { [Console]::Out.Write([string]$packages[0].Version); return }
if ($packages.Count -gt 1) { throw 'Codex package identity is ambiguous' }
$windowsApps = [IO.Path]::Combine([Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFiles), 'WindowsApps') + '\'
$roots = @{}
foreach ($process in @(Get-Process -Name 'ChatGPT','Codex' -ErrorAction SilentlyContinue)) {
  $path = [string]$process.Path
  if ([string]::IsNullOrWhiteSpace($path) -or -not $path.StartsWith($windowsApps, [StringComparison]::OrdinalIgnoreCase)) { continue }
  if ($path -notmatch '\\WindowsApps\\OpenAI\.Codex_\d+\.\d+\.\d+\.\d+_(?:x64|arm64|x86|neutral)__2p2nqsd0c76g0\\app\\(?:ChatGPT|Codex)\.exe$') { continue }
  $root = [IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($path))
  $roots[$root] = $true
}
if ($roots.Count -ne 1) { return }
$rootPath = [string]@($roots.Keys)[0]
$rootItem = Get-Item -LiteralPath $rootPath -ErrorAction Stop
if (-not $rootItem.PSIsContainer -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Codex package root is invalid' }
$manifest = Get-Item -LiteralPath ([IO.Path]::Combine($rootPath, 'AppxManifest.xml')) -ErrorAction Stop
if ($manifest.PSIsContainer -or ($manifest.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $manifest.Length -lt 1 -or $manifest.Length -gt 262144) { throw 'Codex package manifest is invalid' }
$settings = New-Object Xml.XmlReaderSettings
$settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
$settings.XmlResolver = $null
$reader = [Xml.XmlReader]::Create($manifest.FullName, $settings)
try {
  $xml = New-Object Xml.XmlDocument
  $xml.XmlResolver = $null
  $xml.Load($reader)
  $identity = $xml.SelectSingleNode("/*[local-name()='Package']/*[local-name()='Identity']")
  if ($null -eq $identity -or [string]$identity.Name -cne 'OpenAI.Codex' -or [string]$identity.Publisher -cne $publisher) { throw 'Codex package identity is invalid' }
  $version = [string]$identity.Version
  if ($rootItem.Name -cne ('OpenAI.Codex_' + $version + '_' + [string]$identity.ProcessorArchitecture + '__2p2nqsd0c76g0')) { throw 'Codex package folder differs from its manifest identity' }
  [Console]::Out.Write($version)
} finally { $reader.Dispose() }
}`;

export async function readInstalledCodexStoreVersion({ run, env = process.env, signal } = {}) {
  if (typeof run !== "function") throw new Error("未配置本地版本读取器");
  const { stdout, stderr = "" } = await run(trustedWindowsPowerShellPath(env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", CODEX_STORE_VERSION_SCRIPT], {
    env: isolatedWindowsPowerShellEnvironment(env), signal, timeout: 10000, windowsHide: true, shell: false, maxBuffer: 64 * 1024,
  });
  if (String(stderr).trim()) throw new Error("Codex 本地包版本读取失败");
  const version = String(stdout).trim();
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) && version.split(".").every((part) => Number(part) <= 65535) ? version : null;
}
