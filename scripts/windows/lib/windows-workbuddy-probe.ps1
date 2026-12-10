param([string]$PayloadBase64)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json -ErrorAction Stop
try {
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
Import-Module -Name (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
if ([string]$request.action -cnotin @('snapshot','launch','close')) { throw 'Unsupported WorkBuddy lifecycle action' }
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
if ($null -ne $request.expectedApp) {
  $candidates.Add([string]$request.expectedApp.executablePath)
} else {
  foreach ($candidate in @($request.candidates)) { if ($candidate) { $candidates.Add([string]$candidate) } }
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
if ($null -ne $request.expectedApp) {
  if ($null -eq $app -or [string]$app.executablePath -ine [string]$request.expectedApp.executablePath -or
    [string]$app.signerThumbprint -cne [string]$request.expectedApp.signerThumbprint -or [string]$app.fileVersion -cne [string]$request.expectedApp.fileVersion) {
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
if ([string]$request.action -ceq 'snapshot') {
  [Console]::Out.Write((ConvertTo-Json -InputObject ([pscustomobject][ordered]@{
    schemaVersion = 1; app = $app; processes = [object[]]$processes; listeners = [object[]]$listeners
  }) -Depth 7 -Compress))
  return
}
if ($null -eq $app) { throw 'Official WorkBuddy installation was not found' }
if ($listeners.Count -gt 0) { throw 'WorkBuddy debugging port changed before lifecycle operation' }
if ([string]$request.action -ceq 'launch') {
  if ($processes.Count -ne 0 -or $null -ne $request.expectedProcess) { throw 'WorkBuddy must be fully exited before launching with a debugging port' }
  $env:WORKBUDDY_REMOTE_DEBUGGING_PORT = '9342'
  # Hide only this helper PowerShell process at the Node boundary. The WorkBuddy
  # child must remain a normal visible desktop window.
  $started = Start-Process -FilePath ([string]$app.executablePath) -ArgumentList @('--remote-debugging-address=127.0.0.1') -WorkingDirectory ([IO.Path]::GetDirectoryName([string]$app.executablePath)) -WindowStyle Normal -PassThru -ErrorAction Stop
  [Console]::Out.Write((ConvertTo-Json -InputObject ([pscustomobject]@{ schemaVersion = 1; action = 'launch'; pid = [int]$started.Id }) -Compress))
  return
}
$expected = $request.expectedProcess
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
}
