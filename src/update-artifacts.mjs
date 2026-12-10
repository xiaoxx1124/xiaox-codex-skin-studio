import { constants } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readBoundedFile } from "./resource-limits.mjs";
import { isStableCatalogVersion } from "./update-catalog.mjs";
import { isolatedWindowsPowerShellEnvironment, trustedWindowsPowerShellPath } from "./windows-secure-fs.mjs";

const runFile = promisify(execFile);
const CODEX_PUBLISHER = "CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B";
const TENCENT_PUBLISHER = "Tencent Technology (Shenzhen) Company Limited";
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ARTIFACTS = 128;
const TARGETS = new Set(["codex-desktop", "workbuddy"]);
const HASH = /^[a-f0-9]{64}$/;

// This script receives paths only as base64 JSON data, never interpolated source.
// The same validation runs for imports, listings and immediately before installation.
export const INSTALLER_SCRIPT = String.raw`& {
param([string]$PayloadBase64)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
$file = [string]$payload.path
$item = Get-Item -LiteralPath $file -ErrorAction Stop
if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Installer must be a regular file' }
$signature = Get-AuthenticodeSignature -LiteralPath $file -ErrorAction Stop
if ([string]$signature.Status -cne 'Valid' -or $null -eq $signature.SignerCertificate) { throw 'Installer signature is not valid' }
$signer = $signature.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
$packageName = $null
$publisher = $null
$version = $null
$architecture = $null
$dependencies = @()
$productVersion = $null
if ([string]$payload.target -ceq 'codex-desktop') {
  if ([IO.Path]::GetExtension($file).ToLowerInvariant() -notin @('.msix', '.appx')) { throw 'Only plain MSIX/Appx packages are supported' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [IO.Compression.ZipFile]::OpenRead($file)
  try {
    $entry = $archive.GetEntry('AppxManifest.xml')
    if ($null -eq $entry -or $entry.Length -lt 1 -or $entry.Length -gt 262144) { throw 'Appx manifest is missing or oversized' }
    $settings = New-Object Xml.XmlReaderSettings
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $stream = $entry.Open()
    $reader = [Xml.XmlReader]::Create($stream, $settings)
    try {
      $xml = New-Object Xml.XmlDocument
      $xml.XmlResolver = $null
      $xml.Load($reader)
      $identity = $xml.SelectSingleNode("/*[local-name()='Package']/*[local-name()='Identity']")
      if ($null -eq $identity) { throw 'Appx package identity is missing' }
      $packageName = [string]$identity.Name
      $publisher = [string]$identity.Publisher
      $version = [string]$identity.Version
      $architecture = [string]$identity.ProcessorArchitecture
      $dependencies = @($xml.SelectNodes("/*[local-name()='Package']/*[local-name()='Dependencies']/*[local-name()='PackageDependency']") | ForEach-Object {
        [pscustomobject]@{ Name = [string]$_.Name; Publisher = [string]$_.Publisher; MinVersion = [string]$_.MinVersion; Architecture = [string]$_.ProcessorArchitecture }
      })
    } finally { $reader.Dispose(); $stream.Dispose() }
  } finally { $archive.Dispose() }
  if ($packageName -cne 'OpenAI.Codex' -or $publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B') { throw 'Package is not the expected official Codex identity' }
  if ($signature.SignerCertificate.Subject -ine $publisher) { throw 'Codex package signature does not match its publisher' }
  $installed = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop | Where-Object { $_.PackageFamilyName -ceq 'OpenAI.Codex_2p2nqsd0c76g0' })
  if ($installed.Count -ne 1 -or [string]$installed[0].Publisher -cne $publisher) { throw 'A unique trusted installed Codex package is required' }
  if ($architecture -ine 'neutral' -and $architecture -ine [string]$installed[0].Architecture) { throw 'Codex package architecture does not match the installed product' }
  if ([string]$payload.action -ceq 'install') {
    $installRoot = [IO.Path]::GetFullPath([string]$installed[0].InstallLocation).TrimEnd('\') + '\'
    $running = @(Get-CimInstance Win32_Process -Filter "Name='Codex.exe' OR Name='ChatGPT.exe'" -ErrorAction Stop | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.ExecutablePath) -or ([string]$_.ExecutablePath).StartsWith($installRoot, [StringComparison]::OrdinalIgnoreCase) })
    if ($running.Count -gt 0) { throw 'Close Codex before installing or downgrading; no process will be terminated automatically' }
    foreach ($dependency in $dependencies) {
      if ($dependency.Name -notmatch '^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$') { throw 'Appx dependency identity is invalid' }
      $minimum = if ([string]::IsNullOrWhiteSpace($dependency.MinVersion)) { [version]'0.0.0.0' } else { [version]::Parse($dependency.MinVersion) }
      $dependencyPackages = @(Get-AppxPackage -Name $dependency.Name -ErrorAction Stop | Where-Object {
        ([string]::IsNullOrWhiteSpace($dependency.Publisher) -or [string]$_.Publisher -ceq $dependency.Publisher) -and
        [version]$_.Version -ge $minimum -and
        ([string]::IsNullOrWhiteSpace($dependency.Architecture) -or [string]$_.Architecture -ieq $dependency.Architecture -or [string]$_.Architecture -ieq 'neutral')
      })
      if ($dependencyPackages.Count -eq 0) { throw ('Missing compatible Appx dependency: ' + $dependency.Name + ' >= ' + $minimum) }
    }
  }
} elseif ([string]$payload.target -ceq 'workbuddy') {
  if ([IO.Path]::GetExtension($file).ToLowerInvariant() -cne '.exe' -or $signer -cne 'Tencent Technology (Shenzhen) Company Limited') { throw 'Installer is not signed by the expected Tencent publisher' }
  if ([string]$item.VersionInfo.ProductName -notmatch '(?i)\bWorkBuddy\b') { throw 'Installer product is not WorkBuddy' }
  $productVersion = [string]$item.VersionInfo.ProductVersion
  if ($productVersion -match '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$') {
    $version = $Matches[1] + '.' + $Matches[2] + '.' + $Matches[3]
  } else { throw 'Installer does not expose a verifiable WorkBuddy product version' }
  if (-not [string]::IsNullOrWhiteSpace([string]$payload.productVersion) -and $productVersion.Split('.').Length -eq 4 -and $productVersion -cne [string]$payload.productVersion) { throw 'Installer build differs from the official selected release' }
  $publisher = $signer
  $packageName = 'WorkBuddy'
  if ([string]$payload.action -ceq 'install') {
    $exe = Get-Item -LiteralPath ([string]$payload.executablePath) -ErrorAction Stop
    if ($exe.Name -cne 'WorkBuddy.exe' -or ($exe.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Installed WorkBuddy path is invalid' }
    $installedSignature = Get-AuthenticodeSignature -LiteralPath $exe.FullName -ErrorAction Stop
    if ([string]$installedSignature.Status -cne 'Valid' -or $installedSignature.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -cne $signer) { throw 'Installed WorkBuddy publisher cannot be verified' }
    $running = @(Get-CimInstance Win32_Process -Filter "Name='WorkBuddy.exe'" -ErrorAction Stop)
    if ($running.Count -gt 0) { throw 'Close WorkBuddy before installing or downgrading; no process will be terminated automatically' }
  }
} else { throw 'Unknown installer target' }
if ($version -cne [string]$payload.version) { throw 'Installer product version differs from the selected version' }
if ([string]$payload.action -ceq 'install') {
  if ([string]$payload.target -ceq 'codex-desktop') {
    Add-AppxPackage -Path $file -ForceUpdateFromAnyVersion -ErrorAction Stop | Out-Null
  } else {
    # NSIS requires /D= to be the last argument. It treats the remaining text as a path.
    $arguments = @('/S', '--updated', '/UPDATE=1', ('/D=' + $exe.DirectoryName))
    $process = Start-Process -FilePath $file -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw ('WorkBuddy installer exited with code ' + $process.ExitCode) }
  }
}
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject ([ordered]@{ schemaVersion = 1; target = [string]$payload.target; version = $version; productVersion = $productVersion; packageName = $packageName; publisher = $publisher; signatureStatus = 'Valid'; architecture = $architecture })))
}`;

export function isDesktopPackageVersion(target, version) {
  if (target === "workbuddy") return isStableCatalogVersion(version);
  return target === "codex-desktop" && typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)
    && version.split(".").every((part) => Number(part) <= 65535);
}

function targetAndVersion(target, version) {
  if (!TARGETS.has(target) || !isDesktopPackageVersion(target, version)) throw new Error("安装包目标或版本格式无效");
}

function canonicalPath(path) {
  if (typeof path !== "string" || path.length > 4096 || !isAbsolute(path) || resolve(path) !== path || /[\0\r\n]/.test(path)) throw new Error("安装包路径必须是规范绝对路径");
  return path;
}

async function regularFile(path) {
  canonicalPath(path);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(path) !== path || info.size < 1 || info.size > MAX_ARTIFACT_BYTES) throw new Error("安装包必须是受限大小的真实普通文件");
  return info;
}

async function hashFile(path) {
  const before = await regularFile(path);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const hash = createHash("sha256");
  try {
    const chunk = Buffer.alloc(256 * 1024);
    let total = 0;
    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > MAX_ARTIFACT_BYTES) throw new Error("安装包超过大小限制");
      hash.update(chunk.subarray(0, bytesRead));
    }
    const after = await handle.stat();
    if (total !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) throw new Error("安装包在读取期间发生变化");
    return { sha256: hash.digest("hex"), bytes: total };
  } finally { await handle.close(); }
}

async function copyInstaller(source, destination) {
  const before = await regularFile(source);
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let output;
  try {
    output = await open(destination, "wx", 0o600);
    const chunk = Buffer.alloc(256 * 1024);
    let total = 0;
    while (true) {
      const { bytesRead } = await input.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > MAX_ARTIFACT_BYTES) throw new Error("安装包超过大小限制");
      let offset = 0;
      while (offset < bytesRead) {
        const written = await output.write(chunk, offset, bytesRead - offset, null);
        if (!written.bytesWritten) throw new Error("安装包写入未完成");
        offset += written.bytesWritten;
      }
    }
    const after = await input.stat();
    if (total !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino) throw new Error("安装包在复制期间发生变化");
    await output.sync();
  } finally { await input.close(); await output?.close(); }
}

export function normalizeWorkBuddyProductVersion(value) {
  if (typeof value !== "string" || value.length > 60 || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/.test(value) || !value.split(".").every((part) => Number.isSafeInteger(Number(part)))) return null;
  const version = value.split(".").slice(0, 3).join(".");
  return isStableCatalogVersion(version) ? version : null;
}

function validateInspection(value, target, version, expectedProductVersion) {
  if (value?.schemaVersion !== 1 || value.target !== target || value.version !== version || value.signatureStatus !== "Valid") throw new Error("安装包校验器未返回有效身份");
  if (target === "codex-desktop" && (value.packageName !== "OpenAI.Codex" || value.publisher !== CODEX_PUBLISHER)) throw new Error("安装包不是预期的官方 Codex");
  if (target === "workbuddy") {
    if (value.packageName !== "WorkBuddy" || value.publisher !== TENCENT_PUBLISHER || normalizeWorkBuddyProductVersion(value.productVersion) !== version) throw new Error("安装包不是预期的腾讯 WorkBuddy 或产品版本无效");
    if (expectedProductVersion && value.productVersion.split(".").length === 4 && value.productVersion !== expectedProductVersion) throw new Error("安装包完整构建版本与已验证来源不一致");
  }
  return value;
}

export function createUpdateArtifactStore({ stateRoot, platform = process.platform, env = process.env, run = runFile, withTransaction = (_scope, action) => action(), resolveWorkBuddy = async () => { throw new Error("未配置 WorkBuddy 安装路径"); } } = {}) {
  let operations = Promise.resolve();
  const supported = () => {
    if (platform !== "win32") throw new Error("本地桌面安装包管理目前仅支持 Windows");
    if (!stateRoot) throw new Error("未配置私有安装包存储目录");
    canonicalPath(stateRoot);
  };
  const requireDirectory = async (path) => {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) throw new Error("安装包存储目录不安全");
  };
  const root = () => join(stateRoot, "update-artifacts");
  const prepare = async () => {
    supported();
    await requireDirectory(stateRoot);
    await mkdir(root(), { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; });
    await requireDirectory(root());
  };
  const productRoot = async (target) => {
    if (!TARGETS.has(target)) throw new Error("安装包目标无效");
    const path = join(root(), target);
    await mkdir(path, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; });
    await requireDirectory(path);
    return path;
  };
  const load = async () => {
    await prepare();
    const path = join(root(), "index.json");
    try {
      await regularFile(path);
      const value = JSON.parse((await readBoundedFile(path, { maxBytes: 128 * 1024, label: "安装包目录" })).bytes.toString("utf8"));
      if (value?.schemaVersion !== 1 || !Array.isArray(value.artifacts) || value.artifacts.length > MAX_ARTIFACTS) throw new Error("安装包目录格式无效");
      const seen = new Set();
      for (const item of value.artifacts) {
        targetAndVersion(item.target, item.version);
        if (item.productVersion !== undefined && (item.target !== "workbuddy" || normalizeWorkBuddyProductVersion(item.productVersion) !== item.version)) throw new Error("安装包目录构建版本无效");
        if (!HASH.test(item.sha256 ?? "") || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > MAX_ARTIFACT_BYTES || ![".exe", ".msix", ".appx"].includes(item.extension) || (item.target === "workbuddy") !== (item.extension === ".exe")) throw new Error("安装包目录条目无效");
        const key = item.target + ":" + item.version;
        if (seen.has(key)) throw new Error("安装包目录存在重复版本");
        seen.add(key);
      }
      return value.artifacts;
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  const save = async (artifacts) => {
    const temporary = join(root(), `.index-${randomUUID()}.tmp`);
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(JSON.stringify({ schemaVersion: 1, artifacts }) + "\n"); await handle.sync(); }
    finally { await handle.close(); }
    try { await rename(temporary, join(root(), "index.json")); }
    finally { await rm(temporary, { force: true }); }
  };
  const inspect = async (target, path, version, { signal, action = "inspect", executablePath = null, productVersion = null } = {}) => {
    const payload = Buffer.from(JSON.stringify({ target, path, version, action, executablePath, productVersion }), "utf8").toString("base64");
    let output;
    try {
      output = await run(trustedWindowsPowerShellPath(env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", INSTALLER_SCRIPT, payload], {
        env: isolatedWindowsPowerShellEnvironment(env), timeout: action === "install" ? 10 * 60_000 : 30_000, maxBuffer: 64 * 1024, windowsHide: true, shell: false,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (action === "install" && (error.killed || error.code === "ETIMEDOUT")) throw new Error("等待安装器超时；外部安装事务可能仍在进行，请核实完成后再重试");
      throw error;
    }
    const { stdout, stderr = "" } = output;
    if (String(stderr).trim()) throw new Error("安装包验证或安装返回了错误输出");
    return validateInspection(JSON.parse(String(stdout)), target, version, productVersion);
  };
  const verified = async (item, options) => {
    const path = join(await productRoot(item.target), item.sha256 + item.extension);
    const actual = await hashFile(path);
    if (actual.sha256 !== item.sha256 || actual.bytes !== item.bytes) throw new Error("已归档安装包摘要不匹配，已阻止安装");
    await inspect(item.target, path, item.version, { ...options, productVersion: item.productVersion ?? null });
    return path;
  };
  const serialize = (operation) => {
    const next = operations.then(() => withTransaction("artifacts", operation));
    operations = next.catch(() => {});
    return next;
  };
  return {
    async list(target, options = {}) {
      if (!TARGETS.has(target)) throw new Error("安装包目标无效");
      const artifacts = await load();
      const result = [];
      for (const item of artifacts.filter((item) => item.target === target)) {
        options.signal?.throwIfAborted();
        await verified(item, options);
        result.push({ version: item.version, channel: "local-official", installable: true, importedAt: item.importedAt, source: "已校验的本地官方签名安装包" });
      }
      return result;
    },
    importInstaller(target, { path, version, productVersion }, options = {}) {
      targetAndVersion(target, version);
      if (productVersion !== undefined && (target !== "workbuddy" || normalizeWorkBuddyProductVersion(productVersion) !== version)) throw new Error("安装包来源构建版本无效");
      canonicalPath(path);
      const extension = extname(path).toLowerCase();
      if ((target === "workbuddy" && extension !== ".exe") || (target === "codex-desktop" && ![".msix", ".appx"].includes(extension))) throw new Error("此产品的安装包类型不受支持");
      return serialize(async () => {
        const artifacts = await load();
        const directory = await productRoot(target);
        const staging = join(directory, `.import-${randomUUID()}${extension}`);
        try {
          options.signal?.throwIfAborted();
          await copyInstaller(path, staging);
          const digest = await hashFile(staging);
          const inspected = await inspect(target, staging, version, { ...options, productVersion });
          const existing = artifacts.find((item) => item.target === target && item.version === version);
          if (existing && (existing.sha256 !== digest.sha256 || existing.extension !== extension)) throw new Error("该版本已归档不同的安装包，不能静默替换");
          if (existing) { await verified(existing, options); return; }
          if (artifacts.length >= MAX_ARTIFACTS) throw new Error("安装包归档已达数量上限");
          const destination = join(directory, digest.sha256 + extension);
          try { await lstat(destination); throw new Error("安装包归档路径已存在但未登记"); }
          catch (error) { if (error.code !== "ENOENT") throw error; }
          options.signal?.throwIfAborted();
          await rename(staging, destination);
          const entry = { target, version, ...digest, extension, importedAt: new Date().toISOString(), ...(target === "workbuddy" ? { productVersion: inspected.productVersion } : {}) };
          try { await save([...artifacts, entry]); }
          catch (error) { await rm(destination, { force: true }); throw error; }
        } finally { await rm(staging, { force: true }); }
      });
    },
    install(target, version, options = {}) {
      targetAndVersion(target, version);
      return serialize(async () => {
        const artifacts = await load();
        const item = artifacts.find((entry) => entry.target === target && entry.version === version);
        if (!item) throw new Error("请先导入该版本的官方签名安装包");
        const path = await verified(item, options);
        const app = target === "workbuddy" ? await resolveWorkBuddy() : null;
        options.signal?.throwIfAborted();
        await inspect(target, path, version, { ...options, action: "install", executablePath: app?.executablePath ?? null, productVersion: item.productVersion ?? null });
      });
    },
  };
}
