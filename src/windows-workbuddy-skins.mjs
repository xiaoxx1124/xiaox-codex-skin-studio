import { execFile as callbackExecFile, spawn as callbackSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { CdpSession, fetchRendererTargets, waitForRendererTargets } from "./cdp-client.mjs";
import { NATIVE_THEME_ID, resolveStudioPaths } from "./constants.mjs";
import { applySkin, removeSkin, skinStatus } from "./injector.mjs";
import { readAsarEntry } from "./installed-app-version.mjs";
import { withOperationLock } from "./operation-lock.mjs";
import { productAppCandidates } from "./products.mjs";
import { RESOURCE_LIMITS } from "./resource-limits.mjs";
import { readWindowsProcessPathIdentity } from "./process-identity.mjs";
import {
  compareAndUpdateStudioState, createDefaultStudioState, readSessionState, readStudioState,
  readStudioStateAndSession,
  writeSessionState, writeStudioState,
} from "./state-store.mjs";
import { loadTheme } from "./theme-schema.mjs";
import { listThemes, resolveAndLoadTheme } from "./theme-store.mjs";
import { ensurePrivateUpdateRoot } from "./update-control-cli.mjs";
import { readCurrentPackageVersion } from "./update-check.mjs";
import { classifyWorkBuddyTarget } from "./target-classifier.mjs";
import {
  startWorkBuddyKeeper, stopWorkBuddyKeeper, workBuddyKeeperPaths,
} from "./workbuddy-keeper-client.mjs";
import {
  isolatedWindowsPowerShellEnvironment, trustedWindowsPowerShellPath, windowsSecurityAdapter,
} from "./windows-secure-fs.mjs";
import { persistentWindowsPowerShell } from "./windows-persistent-powershell.mjs";

const execFile = promisify(callbackExecFile);
export const WINDOWS_WORKBUDDY_CDP_PORT = 9342;
const PORT = WINDOWS_WORKBUDDY_CDP_PORT;
const THEME_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STARTED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,7}Z$/;
const SIGNER = /(?:^|,\s*)CN=Tencent Technology \(Shenzhen\) Company Limited(?:,|$)/;
const PARAMS = Object.freeze({ "skin-status": [], "skin-apply": ["themeId"], "skin-restore": [], "skin-pause": [], "skin-resume": [] });
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => plain(value) && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
const samePath = (first, second) => typeof first === "string" && typeof second === "string" && first.toLowerCase() === second.toLowerCase();
const sameProcess = (first, second) => first !== null && second !== null && first?.pid === second?.pid
  && samePath(first?.executablePath, second?.executablePath) && first?.startedAt === second?.startedAt;
const publicProcess = (value) => value === null ? null : ({ pid: value.pid, executablePath: value.executablePath, startedAt: value.startedAt });
const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

// Kept inside the EXE's verified payload. This entry never accepts script text,
// arbitrary process names, a configurable debugging port, or a force-kill flag.
export const windowsWorkBuddyPowerShellScript = String.raw`{
param([string]$PayloadBase64)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
Import-Module -Name (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json -ErrorAction Stop
if ([string]$payload.action -cnotin @('snapshot','launch','close')) { throw 'Unsupported WorkBuddy lifecycle action' }
function Assert-RealLocalPath([string]$Path, [bool]$Directory) {
  if ($Path -notmatch '^[a-zA-Z]:\\' -or $Path.Substring(2).Contains(':') -or [IO.Path]::GetFullPath($Path) -cne $Path) { throw 'WorkBuddy path must be a canonical local path' }
  $drive = New-Object IO.DriveInfo -ArgumentList ([IO.Path]::GetPathRoot($Path))
  if ($drive.DriveType -ne [IO.DriveType]::Fixed) { throw 'WorkBuddy must be installed on a local fixed drive' }
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ([bool]$item.PSIsContainer -ne $Directory) { throw 'WorkBuddy path type differs from the expected installation layout' }
  $current = $item
  while ($null -ne $current) {
    if (($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'WorkBuddy installation must not contain reparse points' }
    $parent = if ($current.PSIsContainer) { $current.Parent } else { $current.Directory }
    $current = $parent
  }
  return $item
}
function Assert-OfficialBinary([string]$Path, $Item) {
  if ([string]$Item.VersionInfo.ProductName -cne 'WorkBuddy') { throw 'WorkBuddy executable product identity is invalid' }
  $signature = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $Path -ErrorAction Stop
  if ([string]$signature.Status -cne 'Valid' -or [string]$signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN=Tencent Technology \(Shenzhen\) Company Limited(?:,|$)') {
    throw 'WorkBuddy executable does not have a valid official Tencent signature'
  }
  return $signature
}
function Resolve-VersionDirectory([string]$InstallRoot, [string]$ProductVersion) {
  $versions = [IO.Path]::Combine($InstallRoot, 'versions')
  if (-not (Test-Path -LiteralPath $versions -PathType Container)) { return $null }
  if ($ProductVersion -and $ProductVersion -notmatch '[\\/:*?"<>|]') {
    $exact = [IO.Path]::Combine($versions, $ProductVersion)
    if ((Test-Path -LiteralPath ([IO.Path]::Combine($exact, 'resources', 'app.asar')) -PathType Leaf) -and
      (Test-Path -LiteralPath ([IO.Path]::Combine($exact, 'WorkBuddy-app.exe')) -PathType Leaf)) { return [IO.Path]::GetFullPath($exact) }
  }
  $found = @(Get-ChildItem -LiteralPath $versions -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^\d+(?:\.\d+)+$' -and
      (Test-Path -LiteralPath ([IO.Path]::Combine($_.FullName, 'resources', 'app.asar')) -PathType Leaf) -and
      (Test-Path -LiteralPath ([IO.Path]::Combine($_.FullName, 'WorkBuddy-app.exe')) -PathType Leaf) } |
    ForEach-Object { [pscustomobject]@{ path = $_.FullName; order = $_.Name } })
  if ($found.Count -eq 0) { return $null }
  return @($found | Sort-Object { [version]$_.order } -Descending)[0].path
}
# WorkBuddy 5.12.3 起安装目录下只有启动壳 WorkBuddy.exe，真正的界面进程是
# versions\<版本>\WorkBuddy-app.exe，归档在同一版本目录的 resources 下。旧版两者合一。
function Read-VerifiedApp([string]$Path) {
  $name = [IO.Path]::GetFileName($Path)
  if ($name -cne 'WorkBuddy.exe' -and $name -cne 'WorkBuddy-app.exe') { throw 'WorkBuddy executable name is invalid' }
  $item = Assert-RealLocalPath $Path $false
  $signature = Assert-OfficialBinary $Path $item
  $executable = $item
  $versionDirectory = $null
  $installRoot = $item.DirectoryName
  if ($name -ceq 'WorkBuddy-app.exe') {
    $versionDirectory = $item.DirectoryName
    $versions = [IO.Path]::GetDirectoryName($versionDirectory)
    if ([IO.Path]::GetFileName($versions) -cne 'versions' -or [IO.Path]::GetFileName($versionDirectory) -notmatch '^\d+(?:\.\d+)+$') {
      throw 'WorkBuddy versioned layout is not canonical'
    }
    $installRoot = [IO.Path]::GetDirectoryName($versions)
    if (-not (Test-Path -LiteralPath ([IO.Path]::Combine($installRoot, 'WorkBuddy.exe')) -PathType Leaf)) { throw 'WorkBuddy launcher is missing' }
  } elseif (-not (Test-Path -LiteralPath ([IO.Path]::Combine($installRoot, 'resources', 'app.asar')) -PathType Leaf)) {
    $versionDirectory = Resolve-VersionDirectory $installRoot ([string]$item.VersionInfo.ProductVersion)
    if ($null -eq $versionDirectory) { throw 'WorkBuddy 安装目录下没有可用的 app.asar 归档' }
    $appPath = [IO.Path]::Combine($versionDirectory, 'WorkBuddy-app.exe')
    $executable = Assert-RealLocalPath $appPath $false
    $signature = Assert-OfficialBinary $appPath $executable
  }
  $resourcesPath = [IO.Path]::GetDirectoryName($executable.FullName)
  if ($null -ne $versionDirectory) {
    if ([IO.Path]::GetDirectoryName($executable.FullName) -ine $versionDirectory) { throw 'WorkBuddy 界面进程不在版本目录内' }
    $resourcesPath = [IO.Path]::Combine($versionDirectory, 'resources')
  } else {
    if ($executable.FullName -ine ([IO.Path]::Combine($installRoot, 'WorkBuddy.exe'))) { throw 'WorkBuddy 安装目录归属不匹配' }
    $resourcesPath = [IO.Path]::Combine($installRoot, 'resources')
  }
  $archive = [IO.Path]::Combine($resourcesPath, 'app.asar')
  $null = Assert-RealLocalPath $archive $false
  return [pscustomobject][ordered]@{
    executablePath = $executable.FullName
    installPath = $installRoot
    resourcesPath = $resourcesPath
    productName = 'WorkBuddy'
    signatureStatus = 'Valid'
    signerSubject = [string]$signature.SignerCertificate.Subject
    signerThumbprint = [string]$signature.SignerCertificate.Thumbprint
    fileVersion = [string]$executable.VersionInfo.ProductVersion
  }
}
$records = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='WorkBuddy.exe' OR Name='WorkBuddy-app.exe'" -ErrorAction Stop)
$candidates = New-Object System.Collections.Generic.List[string]
if ($null -ne $payload.expectedApp) {
  $candidates.Add([string]$payload.expectedApp.executablePath)
} else {
  foreach ($candidate in @($payload.candidates)) { if ($candidate) { $candidates.Add([string]$candidate) } }
  foreach ($record in $records) { if ($record.ExecutablePath) { $candidates.Add([string]$record.ExecutablePath) } }
  foreach ($key in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
    foreach ($entry in @(Get-ItemProperty -Path $key -ErrorAction SilentlyContinue | Where-Object { [string]$_.DisplayName -ceq 'WorkBuddy' })) {
      if ($entry.InstallLocation) { $candidates.Add([IO.Path]::Combine([string]$entry.InstallLocation, 'WorkBuddy.exe')) }
    }
  }
}
$app = $null
foreach ($candidate in $candidates) {
  if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
  $app = Read-VerifiedApp $candidate
  break
}
if ($null -ne $payload.expectedApp) {
  if ($null -eq $app -or [string]$app.executablePath -ine [string]$payload.expectedApp.executablePath -or
    [string]$app.signerThumbprint -cne [string]$payload.expectedApp.signerThumbprint -or [string]$app.fileVersion -cne [string]$payload.expectedApp.fileVersion) {
    throw 'WorkBuddy installation identity changed during the operation'
  }
}
$processes = @()
foreach ($record in $records) {
  if ($null -eq $app -or -not $record.ExecutablePath) {
    throw 'A different or inaccessible WorkBuddy process conflicts with the verified installation'
  }
  # 版本化布局下安装根的 WorkBuddy.exe 只是启动壳，会在转交界面进程后退出；它不承载界面，
  # 也不参与进程身份，因此允许它以安装根内的规范路径短暂存在。
  if ([IO.Path]::GetFileName([string]$record.ExecutablePath) -ceq 'WorkBuddy.exe' -and
    [string]$record.ExecutablePath -ine [string]$app.executablePath -and
    [IO.Path]::GetDirectoryName([string]$record.ExecutablePath) -ieq [string]$app.installPath) { continue }
  if ([string]$record.ExecutablePath -ine [string]$app.executablePath) {
    throw 'A different or inaccessible WorkBuddy process conflicts with the verified installation'
  }
  $live = Get-Process -Id ([int]$record.ProcessId) -ErrorAction Stop
  if ([string]$live.Path -ine [string]$app.executablePath -or [Math]::Abs($live.StartTime.ToUniversalTime().Ticks - $record.CreationDate.ToUniversalTime().Ticks) -gt 10) {
    throw 'WorkBuddy process identity changed while probing'
  }
  $processes += [pscustomobject][ordered]@{
    pid = [int]$live.Id
    parentProcessId = [int]$record.ParentProcessId
    executablePath = [string]$live.Path
    startedAt = $live.StartTime.ToUniversalTime().ToString('o')
  }
}
$connections = @()
try {
  Import-Module -Name (Join-Path $PSHOME 'Modules\NetTCPIP\NetTCPIP.psd1') -ErrorAction Stop
  $connections = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { [int]$_.LocalPort -eq 9342 })
} catch {
  $netstat = Join-Path $env:SystemRoot 'System32\netstat.exe'
  $lines = @(& $netstat -ano -p tcp 2>&1)
  if ($LASTEXITCODE -ne 0) { throw 'Cannot determine WorkBuddy debugging port ownership' }
  foreach ($line in $lines) {
    if ([string]$line -notmatch '^\s*TCP\s+(\S+):9342\s+\S+\s+LISTENING\s+(\d+)\s*$') { continue }
    $connections += [pscustomobject]@{ LocalAddress = [string]$Matches[1]; LocalPort = 9342; OwningProcess = [int]$Matches[2] }
  }
}
$listeners = @()
foreach ($connection in $connections) {
  $owner = Get-Process -Id ([int]$connection.OwningProcess) -ErrorAction Stop
  if (-not $owner.Path) { throw 'WorkBuddy debugging port owner is inaccessible' }
  $listeners += [pscustomobject][ordered]@{
    pid = [int]$owner.Id
    executablePath = [string]$owner.Path
    startedAt = $owner.StartTime.ToUniversalTime().ToString('o')
    processName = [string]$owner.ProcessName
    localAddress = [string]$connection.LocalAddress
    localPort = [int]$connection.LocalPort
  }
}
if ([string]$payload.action -ceq 'snapshot') {
  [Console]::Out.Write((ConvertTo-Json -InputObject ([pscustomobject][ordered]@{
    schemaVersion = 1; app = $app; processes = [object[]]$processes; listeners = [object[]]$listeners
  }) -Depth 7 -Compress))
  return
}
if ($null -eq $app) { throw 'Official WorkBuddy installation was not found' }
if ($listeners.Count -gt 0) { throw 'WorkBuddy debugging port changed before lifecycle operation' }
if ([string]$payload.action -ceq 'launch') {
  if ($processes.Count -ne 0 -or $null -ne $payload.expectedProcess) { throw 'WorkBuddy must be fully exited before launching with a debugging port' }
  $env:WORKBUDDY_REMOTE_DEBUGGING_PORT = '9342'
  # Hide only this helper PowerShell process at the Node boundary. The WorkBuddy
  # child must remain a normal visible desktop window.
  $started = Start-Process -FilePath ([string]$app.executablePath) -ArgumentList @('--remote-debugging-address=127.0.0.1') -WorkingDirectory ([IO.Path]::GetDirectoryName([string]$app.executablePath)) -WindowStyle Normal -PassThru -ErrorAction Stop
  [Console]::Out.Write((ConvertTo-Json -InputObject ([pscustomobject]@{ schemaVersion = 1; action = 'launch'; pid = [int]$started.Id }) -Compress))
  return
}
$expected = $payload.expectedProcess
if ($null -eq $expected) { throw 'WorkBuddy graceful exit requires an exact process identity' }
$ids = @($processes | ForEach-Object { [int]$_.pid })
$roots = @($processes | Where-Object { $ids -notcontains [int]$_.parentProcessId })
if ($roots.Count -ne 1 -or [int]$roots[0].pid -ne [int]$expected.pid -or [string]$roots[0].executablePath -ine [string]$expected.executablePath -or [string]$roots[0].startedAt -cne [string]$expected.startedAt) {
  throw 'WorkBuddy main process identity changed before graceful exit'
}
$live = Get-Process -Id ([int]$expected.pid) -ErrorAction Stop
if ([string]$live.Path -ine [string]$expected.executablePath -or $live.StartTime.ToUniversalTime().ToString('o') -cne [string]$expected.startedAt) { throw 'WorkBuddy process was replaced before graceful exit' }
if ($live.MainWindowHandle -eq [IntPtr]::Zero -or -not $live.CloseMainWindow()) {
  throw 'WorkBuddy has no closable main window; please use its Exit menu, then apply the theme again'
}
[Console]::Out.Write('{"schemaVersion":1,"action":"close","accepted":true}')
} catch {
  [Console]::Error.Write([string]$_.Exception.Message)
  throw
}`;

function windowsPath(value, label) {
  if (typeof value !== "string" || !/^[a-z]:\\/i.test(value) || win32.normalize(value) !== value
    || value.slice(2).includes(":") || /[\0\r\n]/.test(value) || value.length > 2048) throw new Error(`${label}必须是规范的本地 Windows 路径`);
  return value;
}

function studioPath(value, label) {
  if (typeof value !== "string" || !isAbsolute(value) || resolve(value) !== value || /[\0\r\n]/.test(value)) throw new Error(`${label}必须是规范绝对路径`);
  return value;
}

function workBuddyEnvironment(env) {
  return Object.fromEntries(Object.entries(isolatedWindowsPowerShellEnvironment(env)).filter(([key]) =>
    !/^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|WORKBUDDY_REMOTE_DEBUGGING_PORT)$/i.test(key) && !/^HEIGE_/i.test(key)));
}

function validProcess(value, listener = false) {
  if (!exact(value, listener
    ? ["pid", "executablePath", "startedAt", "processName", "localAddress", "localPort"]
    : ["pid", "parentProcessId", "executablePath", "startedAt"])
    || !Number.isSafeInteger(value.pid) || value.pid < 1 || !STARTED_AT.test(value.startedAt ?? "")
    || (!listener && (!Number.isSafeInteger(value.parentProcessId) || value.parentProcessId < 0))) throw new Error("WorkBuddy 进程身份快照无效");
  windowsPath(value.executablePath, "WorkBuddy 进程路径");
  if (listener && (typeof value.processName !== "string" || typeof value.localAddress !== "string" || value.localPort !== PORT)) throw new Error("WorkBuddy 端口快照无效");
  return { ...value };
}

export function validateWindowsWorkBuddySnapshot(value) {
  if (!exact(value, ["schemaVersion", "app", "processes", "listeners"]) || value.schemaVersion !== 1
    || !Array.isArray(value.processes) || !Array.isArray(value.listeners) || value.processes.length > 512 || value.listeners.length > 16) throw new Error("WorkBuddy 运行态快照无效");
  const app = value.app;
  if (app !== null) {
    if (!exact(app, ["executablePath", "installPath", "resourcesPath", "productName", "signatureStatus", "signerSubject", "signerThumbprint", "fileVersion"])
      || app.productName !== "WorkBuddy" || app.signatureStatus !== "Valid" || !SIGNER.test(app.signerSubject ?? "")
      || !/^[A-Fa-f0-9]{40,64}$/.test(app.signerThumbprint ?? "") || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(app.fileVersion ?? "")) throw new Error("WorkBuddy 官方签名或产品身份无效");
    windowsPath(app.executablePath, "WorkBuddy 安装路径");
    windowsPath(app.installPath, "WorkBuddy 安装目录");
    windowsPath(app.resourcesPath, "WorkBuddy 归档目录");
    // 只接受两种可执行文件位置：旧版安装根 WorkBuddy.exe，或
    // 新版 versions\<版本>\WorkBuddy-app.exe（安装根 WorkBuddy.exe 只是启动壳）。
    const executableName = win32.basename(app.executablePath);
    const executableDirectory = win32.dirname(app.executablePath);
    const legacyExecutable = executableName === "WorkBuddy.exe" && samePath(executableDirectory, app.installPath);
    const versionedExecutable = executableName === "WorkBuddy-app.exe"
      && /^\d+(?:\.\d+)+$/.test(win32.basename(executableDirectory))
      && samePath(win32.dirname(executableDirectory), win32.join(app.installPath, "versions"));
    if (!legacyExecutable && !versionedExecutable) throw new Error("WorkBuddy 安装目录归属不匹配");
    if (!samePath(app.resourcesPath, win32.join(executableDirectory, "resources"))) throw new Error("WorkBuddy 归档目录不在已签名的安装目录内");
  }
  const processes = value.processes.map((entry) => validProcess(entry));
  const listeners = value.listeners.map((entry) => validProcess(entry, true));
  if (processes.some((entry) => app === null || !samePath(entry.executablePath, app.executablePath))) throw new Error("存在不属于已签名安装的 WorkBuddy 进程");
  return { schemaVersion: 1, app: app === null ? null : { ...app }, processes, listeners };
}

function rootProcess(snapshot) {
  const byPid = new Map();
  for (const entry of snapshot.processes) {
    if (byPid.has(entry.pid)) throw new Error("WorkBuddy 进程 PID 重复");
    byPid.set(entry.pid, entry);
  }
  if (byPid.size === 0) return null;
  const roots = [...byPid.values()].filter((entry) => !byPid.has(entry.parentProcessId));
  if (roots.length !== 1) throw new Error("WorkBuddy 主进程不唯一，不能接管皮肤");
  for (const entry of byPid.values()) {
    const visited = new Set();
    let current = entry;
    while (byPid.has(current.parentProcessId)) {
      if (visited.has(current.pid)) throw new Error("WorkBuddy 进程树包含循环");
      visited.add(current.pid);
      current = byPid.get(current.parentProcessId);
    }
    if (current.pid !== roots[0].pid) throw new Error("WorkBuddy 进程树归属不完整");
  }
  return publicProcess(roots[0]);
}

export function classifyWindowsWorkBuddySnapshot(input, { requirePort = true } = {}) {
  const snapshot = validateWindowsWorkBuddySnapshot(input);
  if (snapshot.app === null) throw new Error("未找到具有官方腾讯签名的 WorkBuddy 安装");
  const process = rootProcess(snapshot);
  if (snapshot.listeners.length === 0) {
    if (requirePort) {
      const error = new Error("WorkBuddy 的 127.0.0.1:9342 调试端口尚未开放");
      error.code = "WORKBUDDY_CDP_NOT_OWNED";
      throw error;
    }
  } else {
    const listener = snapshot.listeners[0];
    // 5.12.3 起界面进程更名为 WorkBuddy-app.exe，进程名随之变化。
    const listenerName = String(listener.processName).toLowerCase();
    if (snapshot.listeners.length !== 1 || listener.localAddress !== "127.0.0.1" || listener.localPort !== PORT
      || (listenerName !== "workbuddy" && listenerName !== "workbuddy-app") || !sameProcess(listener, process)
      || !samePath(listener.executablePath, snapshot.app.executablePath)) throw new Error("9342 端口不属于唯一、已核实的本机 WorkBuddy 主进程，已拒绝连接");
  }
  return { app: snapshot.app, process, cdpReady: snapshot.listeners.length === 1 };
}

async function invokePowerShell(payload, { env = process.env, execFileImpl = execFile, spawnImpl = callbackSpawn } = {}) {
  if (execFileImpl === execFile) {
    const worker = persistentWindowsPowerShell(`workbuddy:${trustedWindowsPowerShellPath(env)}`, {
      powershellPath: trustedWindowsPowerShellPath(env),
      env: workBuddyEnvironment(env),
      scriptPath: fileURLToPath(new URL("../scripts/windows/lib/windows-workbuddy-probe.ps1", import.meta.url)),
      spawnImpl,
    });
    const output = await worker.run(JSON.stringify(payload));
    if (typeof output !== "string" || Buffer.byteLength(output) > 256 * 1024) throw new Error("WorkBuddy 安全探测返回了无效输出");
    try { return JSON.parse(output.replace(/^\uFEFF/, "")); }
    catch { throw new Error("WorkBuddy 安全探测没有返回有效 JSON"); }
  }
  const { stdout, stderr = "" } = await execFileImpl(trustedWindowsPowerShellPath(env), [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", windowsWorkBuddyPowerShellScript,
    Buffer.from(JSON.stringify(payload), "utf8").toString("base64"),
  ], { env: workBuddyEnvironment(env), timeout: 25_000, maxBuffer: 256 * 1024, windowsHide: true, shell: false });
  if (String(stderr).trim() || typeof stdout !== "string" || Buffer.byteLength(stdout) > 256 * 1024) throw new Error("WorkBuddy 安全探测返回了无效输出");
  try { return JSON.parse(stdout.replace(/^\uFEFF/, "")); }
  catch { throw new Error("WorkBuddy 安全探测没有返回有效 JSON"); }
}

export async function queryWindowsWorkBuddySnapshot({ env = process.env, execFileImpl = execFile, spawnImpl = callbackSpawn, expectedApp = null } = {}) {
  const explicit = env.HEIGE_WORKBUDDY_APP;
  const candidates = explicit ? [windowsPath(explicit, "WorkBuddy 显式安装路径")]
    : productAppCandidates("workbuddy", { platform: "win32", env }).map((path) => windowsPath(path, "WorkBuddy 候选路径"));
  return validateWindowsWorkBuddySnapshot(await invokePowerShell({ action: "snapshot", candidates, expectedApp }, { env, execFileImpl, spawnImpl }));
}

export async function runWindowsWorkBuddyLifecycle(action, { app, process = null, env = globalThis.process.env, execFileImpl = execFile, spawnImpl = callbackSpawn } = {}) {
  if (!["launch", "close"].includes(action)) throw new Error("不支持的 WorkBuddy 生命周期操作");
  const result = await invokePowerShell({ action, candidates: [], expectedApp: app, expectedProcess: process }, { env, execFileImpl, spawnImpl });
  if (action === "launch") {
    if (!exact(result, ["schemaVersion", "action", "pid"]) || result.schemaVersion !== 1 || result.action !== action
      || !Number.isSafeInteger(result.pid) || result.pid < 1) throw new Error("WorkBuddy 启动结果未通过校验");
  } else if (!exact(result, ["schemaVersion", "action", "accepted"]) || result.schemaVersion !== 1 || result.action !== action || result.accepted !== true) throw new Error("WorkBuddy 正常退出请求未通过校验");
  return result;
}

function rendererUrl(app) {
  return new URL(`file:///${win32.join(app.resourcesPath, "app.asar", "renderer", "index.html").replaceAll("\\", "/").split("/").map((part, index) => index === 0 ? part : encodeURIComponent(part)).join("/")}`).href;
}

async function verifyArchive(app) {
  const archive = win32.join(app.resourcesPath, "app.asar");
  const metadata = JSON.parse((await readAsarEntry(archive, "package.json", { maxEntryBytes: 128 * 1024 })).toString("utf8"));
  const page = (await readAsarEntry(archive, "renderer/index.html", { maxEntryBytes: 512 * 1024 })).toString("utf8");
  if (metadata.name !== "@genie/workbuddy-desktop" || !/^\d+\.\d+\.\d+$/.test(metadata.version ?? "")
    || !/^\s*<!doctype html>/i.test(page) || !/<title>WorkBuddy<\/title>/i.test(page)) throw new Error("WorkBuddy 归档或 renderer 产品身份无效");
}

async function readWindowsIdentity(pid, { env, execFileImpl, spawnImpl }) {
  if (execFileImpl === execFile) {
    return readWindowsProcessPathIdentity(pid, { env, spawnImpl });
  }
  const script = String.raw`& { param([int]$ProcessId) $ErrorActionPreference='Stop'; $p=Get-Process -Id $ProcessId -ErrorAction SilentlyContinue; if($null -eq $p){[Console]::Out.Write('null');return}; [Console]::Out.Write((ConvertTo-Json -InputObject ([pscustomobject]@{pid=[int]$p.Id;executablePath=[string]$p.Path;startedAt=$p.StartTime.ToUniversalTime().ToString('o')}) -Compress)) }`;
  const { stdout, stderr = "" } = await execFileImpl(trustedWindowsPowerShellPath(env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script, String(pid)],
    { env: workBuddyEnvironment(env), windowsHide: true, timeout: 10_000, maxBuffer: 16 * 1024, shell: false });
  if (String(stderr).trim()) throw new Error("WorkBuddy 工作室进程身份读取失败");
  const value = JSON.parse(stdout);
  if (value === null) return null;
  if (!exact(value, ["pid", "executablePath", "startedAt"]) || value.pid !== pid || !STARTED_AT.test(value.startedAt ?? "")) throw new Error("工作室进程身份无效");
  windowsPath(value.executablePath, "工作室进程路径");
  return value;
}

async function realDirectory(path, { optional = false } = {}) {
  let current = path;
  while (true) {
    let info;
    try { info = await lstat(current); } catch (error) { if (optional && error.code === "ENOENT") return false; throw error; }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("WorkBuddy 主题目录及祖先不得是链接或非目录");
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (!samePath(await realpath(path), path)) throw new Error("WorkBuddy 主题目录不是规范真实路径");
  return true;
}

/** Native-stdio controlled Windows WorkBuddy skins; no renderer HTTP channel. */
export function createWindowsWorkBuddySkins({
  payloadRoot,
  paths = resolveStudioPaths({ product: "workbuddy" }),
  env = process.env,
  platform = process.platform,
  security,
  keeperMode = false,
  dependencies = {},
} = {}) {
  payloadRoot = studioPath(payloadRoot, "WorkBuddy 工作室资源目录");
  studioPath(paths?.stateRoot, "WorkBuddy 工作室状态目录");
  if (basename(paths.stateRoot) !== "HeiGeCodexSkinStudio-workbuddy") throw new Error("WorkBuddy 不得复用 Codex 或其他产品的状态目录");
  for (const [key, file] of [["statePath", "state.json"], ["sessionPath", "session.json"]]) {
    if (!samePath(paths[key], join(paths.stateRoot, file))) throw new Error("WorkBuddy 状态必须位于独立私有目录");
  }
  const sharedUserRoot = join(dirname(paths.stateRoot), "HeiGeCodexSkinStudio", "themes");
  if (!samePath(paths.userThemesRoot, sharedUserRoot)) throw new Error("WorkBuddy 必须使用 Codex 共享用户主题库");
  // Old WorkBuddy themes remain readable and deletable; new downloads use sharedUserRoot.
  const legacyUserRoot = join(paths.stateRoot, "themes");
  const lockPath = paths.lockPath ?? join(paths.stateRoot, "operation.lock");
  if (!samePath(lockPath, join(paths.stateRoot, "operation.lock"))) throw new Error("WorkBuddy 操作锁目录无效");
  const run = dependencies.execFile ?? execFile;
  const setLauncher = dependencies.setLauncher ?? (async (installed) => {
    try {
      await run(trustedWindowsPowerShellPath(env), [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", join(payloadRoot, "scripts", "windows", "studio-skin-action.ps1"),
        "-Action", installed ? "launcher-install" : "launcher-remove",
        "-Product", "workbuddy",
      ], {
        env: workBuddyEnvironment(env),
        windowsHide: true,
        timeout: 120000,
        maxBuffer: 1024 * 1024,
        shell: false,
      });
      return { installed, error: null };
    } catch (error) {
      const detail = String(error?.stderr || error?.message || "启动入口配置失败")
        .trim().replace(/[\0\r\n]+/g, " ").slice(0, 400);
      return { installed: !installed, error: detail || "启动入口配置失败" };
    }
  });
  const spawn = dependencies.spawn ?? callbackSpawn;
  const adapter = security ?? (platform === "win32" ? windowsSecurityAdapter() : undefined);
  const readState = dependencies.readState ?? readStudioState;
  const readSession = dependencies.readSession ?? readSessionState;
  const readPair = dependencies.readState || dependencies.readSession
    ? async (statePath, sessionPath) => ({
        state: await readState(statePath),
        session: await readSession(sessionPath),
      })
    : readStudioStateAndSession;
  const writeState = dependencies.writeState ?? writeStudioState;
  const updateState = dependencies.updateState ?? compareAndUpdateStudioState;
  const writeSession = dependencies.writeSession ?? writeSessionState;
  const snapshot = dependencies.snapshot ?? ((options) => queryWindowsWorkBuddySnapshot({ ...options, env, execFileImpl: run, spawnImpl: spawn }));
  const lifecycle = dependencies.lifecycle ?? ((action, options) => runWindowsWorkBuddyLifecycle(action, { ...options, env, execFileImpl: run, spawnImpl: spawn }));
  const archive = dependencies.verifyArchive ?? verifyArchive;
  const ensureState = dependencies.ensureState ?? ensurePrivateUpdateRoot;
  const lock = dependencies.withLock ?? withOperationLock;
  const readIdentity = dependencies.readIdentity ?? ((pid) => readWindowsIdentity(pid, { env, execFileImpl: run, spawnImpl: spawn }));
  const libraryLock = dependencies.withLibraryLock ?? (async (operation, action) => {
    const lockRoot = join(dirname(paths.stateRoot), "HeiGeCodexSkinStudio", "theme-library-operation");
    const identity = await readIdentity(process.pid);
    if (identity === null) throw new Error("无法核实共享主题库事务的进程身份");
    for (let attempt = 0; ; attempt += 1) {
      let actionStarted = false;
      try {
        return await withOperationLock({
          platform: "win32",
          stateRoot: lockRoot,
          lockPath: join(lockRoot, "operation.lock"),
          operation: `workbuddy:${operation}`,
          identity,
          readProcessIdentity: readIdentity,
          compactionThreshold: 8,
        }, async () => {
          actionStarted = true;
          return action();
        });
      } catch (error) {
        if (actionStarted || error?.code !== "LOCK_HELD" || attempt >= 6) throw error;
        await new Promise((done) => setTimeout(done, [50, 100, 200, 400, 800, 1600][attempt]));
      }
    }
  });
  const inject = dependencies.applySkin ?? applySkin;
  const remove = dependencies.removeSkin ?? removeSkin;
  const inspect = dependencies.skinStatus ?? skinStatus;
  const loadThemes = dependencies.loadThemes ?? knownThemes;
  const loadActiveThemes = dependencies.loadActiveThemes
    ?? (dependencies.loadThemes ? dependencies.loadThemes : activeTheme);
  const packageVersion = dependencies.readCurrentPackageVersion ?? readCurrentPackageVersion;
  const sleep = dependencies.sleep ?? pause;
  const now = dependencies.now ?? Date.now;
  const startKeeper = dependencies.startKeeper ?? (keeperMode ? null : startWorkBuddyKeeper);
  const stopKeeper = dependencies.stopKeeper ?? stopWorkBuddyKeeper;
  const keeperPaths = workBuddyKeeperPaths(paths.stateRoot);
  let closing = false;
  let closePromise;
  let queue = Promise.resolve();
  let keeperRevision = null;
  let keeperPromise = null;
  const pending = new Set();

  async function knownThemes(themeId) {
    if (!THEME_ID.test(themeId ?? "") || themeId.length > 128) throw new Error("WorkBuddy 主题 ID 无效");
    const bundledRoot = join(payloadRoot, "themes");
    await realDirectory(payloadRoot);
    await realDirectory(bundledRoot);
    const roots = [[bundledRoot, "bundled"]];
    for (const root of [paths.userThemesRoot, legacyUserRoot]) {
      if (await realDirectory(root, { optional: true })) {
        if (adapter) await adapter.verifyDirectory(root);
        roots.push([root, "user"]);
      }
    }
    const themes = [], seen = new Set();
    let total = 0;
    for (const [root, origin] of roots) {
      for (const item of await listThemes({ roots: [root] })) {
        if (!THEME_ID.test(item.id) || seen.has(item.id) || !samePath(item.path, join(root, item.id))) continue;
        await realDirectory(item.path);
        const loaded = await loadTheme(item.path);
        if (loaded.manifest.id !== item.id) throw new Error("WorkBuddy 主题目录和 ID 不匹配");
        total += loaded.manifestBytes + Object.values(loaded.assetBuffers).reduce((sum, bytes) => sum + (bytes?.byteLength ?? 0), 0);
        if (total > RESOURCE_LIMITS.menuBytes || themes.length >= 256) throw new Error("WorkBuddy 主题库超过资源上限");
        seen.add(item.id);
        themes.push({ ...loaded, origin });
      }
    }
    const selected = themes.find((entry) => entry.manifest.id === themeId);
    if (!selected) throw new Error(`找不到 WorkBuddy 主题：${themeId}`);
    return { loadedTheme: selected, themes };
  }

  async function activeTheme(themeId) {
    if (!THEME_ID.test(themeId ?? "") || themeId.length > 128) throw new Error("WorkBuddy 主题 ID 无效");
    const bundledRoot = join(payloadRoot, "themes");
    await realDirectory(payloadRoot);
    await realDirectory(bundledRoot);
    const roots = [[bundledRoot, "bundled"]];
    for (const root of [paths.userThemesRoot, legacyUserRoot]) {
      if (await realDirectory(root, { optional: true })) {
        if (adapter) await adapter.verifyDirectory(root);
        roots.push([root, "user"]);
      }
    }
    const { loadedTheme } = await resolveAndLoadTheme({
      roots: roots.map(([root]) => root),
      id: themeId,
    });
    const root = roots.find(([candidate]) => samePath(dirname(loadedTheme.root), candidate));
    if (!root) throw new Error("WorkBuddy 主题目录和 ID 不匹配");
    const total = loadedTheme.manifestBytes
      + Object.values(loadedTheme.assetBuffers).reduce((sum, bytes) => sum + (bytes?.byteLength ?? 0), 0);
    if (total > RESOURCE_LIMITS.menuBytes) throw new Error("WorkBuddy 主题超过资源上限");
    const selected = { ...loadedTheme, origin: root[1] };
    return { loadedTheme: selected, themes: [selected] };
  }

  async function ensureKeeperForState(state, session, { force = false } = {}) {
    if (keeperMode || startKeeper === null || closing) return null;
    const active = state?.persistenceEnabled === true && Number.isSafeInteger(state.revision) && state.revision >= 0
      && typeof state.selectedThemeId === "string" && session?.mode === "active"
      && session.activeThemeId === state.selectedThemeId && session.process !== null
      && Number.isSafeInteger(session.process?.pid);
    if (!active) {
      if (keeperRevision !== null) {
        await stopKeeper({ stateRoot: paths.stateRoot, reason: "inactive" }).catch(() => {});
        keeperRevision = null;
        keeperPromise = null;
      }
      return null;
    }
    if (!force && keeperRevision === state.revision && keeperPromise !== null) return keeperPromise;
    keeperRevision = state.revision;
    const work = Promise.resolve().then(() => startKeeper({
      payloadRoot,
      stateRoot: paths.stateRoot,
      revision: state.revision,
      env,
    }));
    keeperPromise = work;
    void work.catch(() => {
      if (keeperPromise === work) {
        keeperRevision = null;
        keeperPromise = null;
      }
    });
    return work;
  }

  async function localStatus() {
    const { state, session } = await readPair(paths.statePath, paths.sessionPath);
    await ensureKeeperForState(state, session);
    return { state: {
      initialized: state !== null,
      selectedThemeId: state?.selectedThemeId ?? null,
      lastNonNativeThemeId: state?.lastNonNativeThemeId ?? null,
      persistenceEnabled: state?.persistenceEnabled ?? false,
      revision: state?.revision ?? 0,
      mode: session?.mode ?? "unknown",
      activeThemeId: session?.activeThemeId ?? null,
    } };
  }

  async function withLease(action, work) {
    await ensureState(paths, { platform, security: adapter });
    const identity = await readIdentity(process.pid);
    if (identity === null) throw new Error("无法核实 WorkBuddy 工作室自身进程身份");
    // The production lease deliberately creates its own trusted ACL adapter;
    // operation-lock rejects any explicit Windows security override in production.
    return lock({ platform, stateRoot: paths.stateRoot, lockPath, operation: `workbuddy:${action}`, identity, readProcessIdentity: readIdentity }, work);
  }

  async function observed(expectedApp = null) {
    const value = validateWindowsWorkBuddySnapshot(await snapshot({ expectedApp }));
    if (expectedApp && (!samePath(value.app?.executablePath, expectedApp.executablePath)
      || value.app?.signerThumbprint !== expectedApp.signerThumbprint || value.app?.fileVersion !== expectedApp.fileVersion)) throw new Error("WorkBuddy 安装身份在操作期间发生变化");
    return value;
  }

  async function ready() {
    let current = classifyWindowsWorkBuddySnapshot(await observed(), { requirePort: false });
    await archive(current.app);
    if (current.cdpReady) return current;
    const app = current.app;
    if (current.process !== null) {
      const expected = current.process;
      await lifecycle("close", { app, process: expected });
      const deadline = now() + 25_000;
      while (true) {
        current = classifyWindowsWorkBuddySnapshot(await observed(app), { requirePort: false });
        if (current.cdpReady) throw new Error("WorkBuddy 在正常退出期间开放了调试端口，请重新应用");
        if (current.process === null) break;
        if (!sameProcess(current.process, expected)) throw new Error("WorkBuddy 主进程已被替换，已停止重启流程");
        if (now() >= deadline) throw new Error("WorkBuddy 尚未正常退出；请处理客户端退出确认或从托盘选择退出，再应用皮肤");
        await sleep(500);
      }
    }
    const launched = await lifecycle("launch", { app, process: null });
    const deadline = now() + 35_000;
    while (true) {
      current = classifyWindowsWorkBuddySnapshot(await observed(app), { requirePort: false });
      if (current.process !== null && current.process.pid !== launched.pid) throw new Error("WorkBuddy 启动进程与调试端口归属不一致");
      if (current.cdpReady) return current;
      if (now() >= deadline) throw new Error("WorkBuddy 已启动，但未在 127.0.0.1:9342 开放调试端口");
      await sleep(500);
    }
  }

  function rendererDependencies(owner) {
    const verify = async () => {
      const fresh = classifyWindowsWorkBuddySnapshot(await observed(owner.app));
      if (!sameProcess(fresh.process, owner.process)) throw new Error("WorkBuddy 进程身份已变化，已拒绝皮肤操作");
    };
    const Session = dependencies.Session ?? CdpSession;
    class OwnedSession extends Session {
      async open() { await verify(); return super.open(); }
      async evaluate(expression, options) { await verify(); return super.evaluate(expression, options); }
    }
    return {
      Session: OwnedSession,
      waitForRendererTargets: async (port, options) => {
        if (port !== PORT) throw new Error("WorkBuddy 只允许本机 9342 端口");
        await verify();
        const result = await (dependencies.waitForRendererTargets ?? waitForRendererTargets)(PORT, options);
        await verify();
        return result;
      },
      fetchRendererTargets: async (port) => {
        if (port !== PORT) throw new Error("WorkBuddy 只允许本机 9342 端口");
        await verify();
        const result = await (dependencies.fetchRendererTargets ?? fetchRendererTargets)(PORT);
        await verify();
        return result;
      },
    };
  }

  function injectionOptions(owner, deps = rendererDependencies(owner)) {
    return { port: PORT, product: "workbuddy", rendererUrl: rendererUrl(owner.app), deps };
  }

  async function save(lease, { current, selectedThemeId, mode, owner, persistenceEnabled }) {
    let state = current;
    if (state === null) {
      state = createDefaultStudioState({ themeId: selectedThemeId,
        token: randomBytes(32).toString("base64url") });
      // A restore with no prior WorkBuddy state is handled without initialization.
      await writeState(paths.statePath, state, { lease });
    }
    state = await updateState(paths.statePath, { lease, expectedRevision: state.revision, mutate: (before) => ({
      ...before,
      persistenceEnabled,
      selectedThemeId,
      lastNonNativeThemeId: selectedThemeId === NATIVE_THEME_ID ? before.lastNonNativeThemeId : selectedThemeId,
    }) });
    await writeSession(paths.sessionPath, { schemaVersion: 1, mode, process: owner,
      activeThemeId: mode === "active" ? selectedThemeId : null, keepUntilProcessExit: persistenceEnabled && owner !== null }, { lease });
    return state;
  }

  function flowResult(action, mode, persistenceEnabled, themeId = null) {
    return { schemaVersion: 1, action, mode, persistenceEnabled, themeId, completion: "complete", bootstrapIdempotent: true };
  }

  async function keeperStopMarkerPresent() {
    try {
      const info = await lstat(keeperPaths.stopPath);
      return info.isFile() && !info.isSymbolicLink();
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
  }

  async function bindKeeperProcess(owner) {
    await withLease("keeper-bind", async (lease) => {
      const { state, session } = await readPair(paths.statePath, paths.sessionPath);
      if (!state?.persistenceEnabled || session?.mode !== "active"
        || session.activeThemeId !== state.selectedThemeId) return;
      if (sameProcess(session.process, owner.process)) return;
      await lease.assertOwned();
      await writeSession(paths.sessionPath, { ...session, process: owner.process, keepUntilProcessExit: true }, { lease });
    });
  }

  async function keeperMainTarget(owner) {
    const expectedRendererUrl = rendererUrl(owner.app);
    const rawTargets = await (dependencies.fetchRendererTargets ?? fetchRendererTargets)(PORT);
    const targets = rawTargets.filter((target) =>
      classifyWorkBuddyTarget(target, { expectedRendererUrl }) === "main");
    if (targets.length !== 1) throw new Error("WorkBuddy 固定主题守护进程未找到唯一的已验证主窗口");
    return targets[0];
  }

  function bindPersistentSession(owner, target, session) {
    class BoundSession {
      constructor(url) {
        if (url !== target.webSocketDebuggerUrl) throw new Error("WorkBuddy 固定主题目标在注入期间发生变化");
      }
      async open() {
        if (session.closed) throw new Error("WorkBuddy 固定主题 CDP 连接已关闭");
        return this;
      }
      async send(method, params, options) {
        if (session.closed) throw new Error("WorkBuddy 固定主题 CDP 连接已关闭");
        return session.send(method, params, options);
      }
      async evaluate(expression, options) {
        if (session.closed) throw new Error("WorkBuddy 固定主题 CDP 连接已关闭");
        return session.evaluate(expression, options);
      }
      close() {}
    }
    return {
      Session: BoundSession,
      waitForRendererTargets: async (port) => {
        if (port !== PORT || session.closed) throw new Error("WorkBuddy 固定主题 CDP 连接不可用");
        return [target];
      },
      fetchRendererTargets: async (port) => {
        if (port !== PORT || session.closed) throw new Error("WorkBuddy 固定主题 CDP 连接不可用");
        return [target];
      },
    };
  }

  async function keeperPresence(session, themeId) {
    return session.evaluate(`(async () => {
      const styleId = "heige-codex-skin-style";
      const menuId = "heige-codex-skin-menu";
      const installed = Boolean(document.getElementById(styleId));
      const menu = Boolean(document.getElementById(menuId));
      const theme = document.documentElement.dataset.heigeCodexSkin ?? null;
      let rendered = false;
      try {
        const evidence = await window.__heigeCodexSkinRuntime?.verifyRendered?.();
        rendered = evidence?.renderVersion === 1 && evidence?.rendered === true && evidence?.renderError === null;
      } catch {}
      return { installed, menu, theme, rendered, expected: ${JSON.stringify(themeId)} };
    })()`, { timeoutMs: 5_000 });
  }

  async function runKeeper({ signal = null } = {}) {
    if (!keeperMode) throw new Error("WorkBuddy 固定主题守护运行模式未启用");
    let session = null;
    let owner = null;
    let target = null;
    let lastHeartbeat = 0;
    let scheduled = null;
    let ensurePromise = null;
    let ensureAgain = false;
    const stopped = () => closing || signal?.aborted === true;
    const closeSession = () => {
      try { session?.close(); } catch {}
      session = null;
      owner = null;
      target = null;
      lastHeartbeat = 0;
    };

    async function performEnsure() {
      if (stopped() || session === null || session.closed) return false;
      const { state, session: sessionState } = await readPair(paths.statePath, paths.sessionPath);
      if (!state?.persistenceEnabled || sessionState?.mode !== "active" || sessionState.activeThemeId !== state.selectedThemeId) return false;
      const presence = await keeperPresence(session, state.selectedThemeId);
      if (presence?.installed === true && presence.menu === true && presence.theme === state.selectedThemeId
        && presence.rendered === true) {
        lastHeartbeat = now();
        return false;
      }
      const themes = await loadActiveThemes(state.selectedThemeId);
      if (stopped() || session === null || session.closed) return false;
      const applied = await inject({
        ...themes,
        ...injectionOptions(owner, bindPersistentSession(owner, target, session)),
        currentVersion: await packageVersion(),
        activeId: state.selectedThemeId,
        preferStored: true,
        control: null,
      });
      if (!Number.isSafeInteger(applied?.applied) || applied.applied < 1) throw new Error("WorkBuddy 固定主题补注入未完成");
      lastHeartbeat = now();
      return true;
    }

    function ensureNow() {
      if (ensurePromise !== null) {
        ensureAgain = true;
        return ensurePromise;
      }
      const work = performEnsure();
      ensurePromise = work;
      void work.finally(() => {
        if (ensurePromise !== work) return;
        ensurePromise = null;
        if (ensureAgain && !stopped()) {
          ensureAgain = false;
          scheduleEnsure();
        }
      }).catch(() => {});
      return work;
    }

    function scheduleEnsure(delay = 120) {
      if (stopped() || scheduled !== null) return;
      if (ensurePromise !== null) {
        ensureAgain = true;
        return;
      }
      scheduled = setTimeout(() => {
        scheduled = null;
        void ensureNow().catch(() => {});
      }, delay);
    }

    try {
      while (!stopped()) {
        if (await keeperStopMarkerPresent()) break;
        const { state, session: sessionState } = await readPair(paths.statePath, paths.sessionPath);
        if (!state?.persistenceEnabled || sessionState?.mode !== "active"
          || sessionState.activeThemeId !== state.selectedThemeId) break;
        if (session !== null && !session.closed) {
          if (now() - lastHeartbeat >= 8_000) {
            try { await ensureNow(); }
            catch { closeSession(); }
          }
          // State/session reads on Windows include an exact ACL verification batch.
          // Polling once per second is enough for pause/restore while avoiding
          // overlapping 500-750 ms ACL helper invocations.
          await sleep(1_000);
          continue;
        }
        closeSession();

        let candidates;
        try { candidates = await (dependencies.fetchRendererTargets ?? fetchRendererTargets)(PORT); }
        catch {
          await sleep(1_000);
          continue;
        }
        if (!Array.isArray(candidates) || candidates.length === 0) {
          await sleep(1_000);
          continue;
        }
        try {
          const current = classifyWindowsWorkBuddySnapshot(await observed(), { requirePort: true });
          await archive(current.app);
          target = await keeperMainTarget(current);
          const Session = dependencies.Session ?? CdpSession;
          session = new Session(target.webSocketDebuggerUrl, { enableDomains: false });
          if (typeof session.on !== "function" || typeof session.onClose !== "function") {
            throw new Error("WorkBuddy 固定主题 CDP 会话缺少事件监听能力");
          }
          session.on("Page.loadEventFired", () => scheduleEnsure());
          session.onClose(() => { closeSession(); });
          await session.open();
          // Runtime.evaluate does not need event domains. Re-enabling Page on
          // every reconnect can stall while the renderer is busy; the periodic
          // presence check already repairs navigation and theme resets.
          try { await session.send("Page.enable", {}, { timeoutMs: 750 }); } catch {}
          if (session.closed) throw new Error("WorkBuddy 固定主题 CDP 会话立即关闭");
          owner = current;
          await bindKeeperProcess(owner);
          await ensureNow();
        } catch {
          closeSession();
          await sleep(1_000);
        }
      }
      return { schemaVersion: 1, mode: "stopped" };
    } finally {
      if (scheduled !== null) clearTimeout(scheduled);
      closeSession();
    }
  }

  async function execute(action, params) {
    if (action === "skin-status") return localStatus();
    if (platform !== "win32") throw new Error("WorkBuddy 工作室皮肤控制仅支持 Windows");
    const run = async () => {
      // Load only after the shared lease is held. A deletion may finish while
      // an apply is queued; preloaded bytes must not resurrect a deleted ref.
      const chosen = action === "skin-apply" ? await loadThemes(params.themeId) : null;
      return withLease(action, async (lease) => {
      const state = await readState(paths.statePath);
      if (action === "skin-apply" || action === "skin-resume") {
        const themeId = action === "skin-apply" ? params.themeId : state?.lastNonNativeThemeId;
        if (!themeId) throw new Error("WorkBuddy 尚无可恢复的主题，请先应用一个主题");
        const themes = chosen ?? await loadThemes(themeId);
        await stopKeeper({ stateRoot: paths.stateRoot, reason: "replace", revision: state?.revision ?? 0 }).catch(() => {});
        keeperRevision = null;
        keeperPromise = null;
        try {
          const owner = await ready();
          await lease.assertOwned();
          const applied = await inject({ ...themes, ...injectionOptions(owner), currentVersion: await packageVersion(), activeId: themeId, preferStored: false, control: null });
          if (!Number.isSafeInteger(applied?.applied) || applied.applied < 1) throw new Error("WorkBuddy 未完成主窗口皮肤注入");
          const saved = await save(lease, { current: state, selectedThemeId: themeId, mode: "active", owner: owner.process, persistenceEnabled: true });
          const savedSession = { schemaVersion: 1, mode: "active", process: owner.process, activeThemeId: themeId, keepUntilProcessExit: true };
          await ensureKeeperForState(saved, savedSession, { force: true });
          const result = flowResult(action, "active", true, action === "skin-apply" ? themeId : null);
          if (action === "skin-apply") result.reopenLauncher = await setLauncher(true);
          return result;
        } catch (error) {
          const latestState = await readState(paths.statePath).catch(() => null);
          const latestSession = await readSession(paths.sessionPath).catch(() => null);
          await ensureKeeperForState(latestState, latestSession, { force: true }).catch(() => {});
          throw error;
        }
      }
      await stopKeeper({ stateRoot: paths.stateRoot, reason: "replace", revision: state?.revision ?? 0 }).catch(() => {});
      keeperRevision = null;
      keeperPromise = null;
      const raw = await observed();
      const current = raw.app === null && raw.processes.length === 0 && raw.listeners.length === 0
        ? { app: null, process: null, cdpReady: false }
        : classifyWindowsWorkBuddySnapshot(raw, { requirePort: false });
      if (current.cdpReady) {
        await archive(current.app);
        await lease.assertOwned();
        const removed = await remove(injectionOptions(current));
        if (!Number.isSafeInteger(removed?.removed) || removed.removed < 1) throw new Error("WorkBuddy 未完成主窗口皮肤清理");
      }
      if (action === "skin-pause") {
        if (state === null || current.process === null || !current.cdpReady) return flowResult(action, "noop", state?.persistenceEnabled ?? false);
        await writeSession(paths.sessionPath, { schemaVersion: 1, mode: "paused", process: current.process, activeThemeId: null, keepUntilProcessExit: true }, { lease });
        return flowResult(action, "paused", state.persistenceEnabled);
      }
      if (state !== null) await save(lease, { current: state, selectedThemeId: NATIVE_THEME_ID, mode: "native", owner: current.process, persistenceEnabled: false });
        return { ...flowResult(action, current.process === null ? "closed" : "native", false), reopenLauncher: await setLauncher(false) };
      });
    };
    if (action === "skin-apply" || action === "skin-resume") return libraryLock(action, run);
    return run();
  }

  function enqueue(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    pending.add(result);
    void result.then(() => pending.delete(result), () => pending.delete(result));
    return result;
  }

  return Object.freeze({
    request(input) {
      if (!exact(input, ["action", "params"]) || !Object.hasOwn(PARAMS, input.action) || !exact(input.params, PARAMS[input.action])) return Promise.reject(new Error("不支持的 WorkBuddy 皮肤操作或参数"));
      if (closing) return Promise.reject(new Error("WorkBuddy 皮肤控制正在关闭"));
      if (input.action === "skin-apply" && (!THEME_ID.test(input.params.themeId ?? "") || input.params.themeId.length > 128)) return Promise.reject(new Error("WorkBuddy 主题 ID 无效"));
      return enqueue(() => execute(input.action, input.params));
    },
    close() {
      if (!closePromise) {
        closing = true;
        // This service may be the short-lived manager bridge. Its lease ends
        // here, while the detached WorkBuddy keeper continues independently.
        closePromise = Promise.allSettled([...pending]).then(() => {});
      }
      return closePromise;
    },
    runKeeper(options) {
      if (!keeperMode) return Promise.reject(new Error("WorkBuddy 固定主题守护运行模式未启用"));
      return runKeeper(options);
    },
  });
}
