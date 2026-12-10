param([string]$PayloadBase64)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json -ErrorAction Stop
$PortText = [string]$request.port
$AppIdentityToken = [string]$request.identityToken
$OutputEncoding = [Console]::OutputEncoding
try {
$CommonScriptPath = [string]$request.commonScriptPath
$port = 0
if (-not [int]::TryParse($PortText, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
  throw 'invalid runtime snapshot port'
}
. $CommonScriptPath
$app = if ($AppIdentityToken) {
  Resolve-HeiGeBoundCodexApp -IdentityToken $AppIdentityToken
} else {
  Resolve-CodexApp
}
$runtime = Get-NodeRuntime -App $app
$rawProcesses = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='ChatGPT.exe' OR Name='Codex.exe'" -ErrorAction Stop)
$processes = @()
foreach ($record in $rawProcesses) {
  $pidValue = [int]$record.ProcessId
  $parentPid = [int]$record.ParentProcessId
  $path = [string]$record.ExecutablePath
  # Store/MSIX 子进程偶发 ExecutablePath 为空；跳过而不是整次快照失败。
  if ($pidValue -le 0 -or $parentPid -lt 0 -or [string]::IsNullOrWhiteSpace($path)) {
    continue
  }
  # Desktop runs a separate codex.exe task backend outside the signed UI
  # installation. Use the same narrow exclusion as the app resolver and
  # lifecycle preflight; it is never a desktop root or a valid CDP owner.
  if (Test-HeiGeCodexInternalBackendPath -Path $path) { continue }
  $owner = [pscustomobject]@{ Id = $pidValue; Path = $path; ProcessName = [string]$record.Name }
  if (-not (Test-CdpOwnerMatchesApp -Owner $owner -App $app)) {
    if ($AppIdentityToken) { throw 'foreign Windows Codex process conflicts with the immutable app identity' }
    continue
  }
  $live = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
  if ($null -eq $live -or [int]$live.Id -ne $pidValue -or [string]::IsNullOrWhiteSpace([string]$live.Path)) {
    continue
  }
  $processes += [pscustomobject][ordered]@{
    pid = $pidValue
    parentProcessId = $parentPid
    executablePath = [System.IO.Path]::GetFullPath([string]$live.Path)
    startedAt = $live.StartTime.ToUniversalTime().ToString('o')
  }
}
$listeners = @()
$connections = @()
try {
  Import-Module NetTCPIP -ErrorAction SilentlyContinue | Out-Null
  $connections = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { [int]$_.LocalPort -eq $port })
} catch {
  foreach ($line in @(netstat -ano 2>$null)) {
    if ($line -notmatch '^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$') { continue }
    if ([int]$Matches[2] -ne $port) { continue }
    $connections += [pscustomobject]@{
      OwningProcess = [int]$Matches[3]
      LocalAddress = ([string]$Matches[1]).Trim([char[]]@('[', ']'))
      LocalPort = [int]$port
    }
  }
}
foreach ($connection in $connections) {
  $owner = Get-Process -Id ([int]$connection.OwningProcess) -ErrorAction SilentlyContinue
  # A closed process can leave a stale TCP row. Never attribute that row to a
  # new live process; unreadable live owners still fail closed.
  if ($null -eq $owner -or $owner.HasExited) { continue }
  if ([string]::IsNullOrWhiteSpace([string]$owner.Path)) { throw 'CDP listener owner path is unreadable' }
  $listeners += [pscustomobject][ordered]@{
    pid = [int]$owner.Id
    executablePath = [System.IO.Path]::GetFullPath([string]$owner.Path)
    startedAt = $owner.StartTime.ToUniversalTime().ToString('o')
    processName = [string]$owner.ProcessName
    localAddress = [string]$connection.LocalAddress
    localPort = [int]$connection.LocalPort
  }
}
$launchTarget = if ([string]$app.Kind -ceq 'StoreAumid') {
  'aumid:' + [string]$app.Aumid
} else {
  [string]$app.ExecutablePath
}
$snapshot = [pscustomobject][ordered]@{
  schemaVersion = 1
  app = [pscustomobject][ordered]@{
    kind = [string]$app.Kind
    executablePath = if ($null -eq $app.ExecutablePath) { $null } else { [string]$app.ExecutablePath }
    installPath = [string]$app.InstallPath
    productName = [string]$app.ProductName
    packageFullName = if ($null -eq $app.PackageFullName) { $null } else { [string]$app.PackageFullName }
    aumid = if ($null -eq $app.Aumid) { $null } else { [string]$app.Aumid }
    launchTarget = $launchTarget
  }
  nodePath = [string]$runtime.Path
  processes = [object[]]$processes
  listeners = [object[]]$listeners
}
[Console]::Out.Write((ConvertTo-Json -InputObject $snapshot -Depth 8 -Compress))
} catch {
  # An unhandled -Command error repeats the entire script in its ErrorRecord.
  # Keep stderr to the actual failure; the caller supplies user-facing context.
  [Console]::Error.Write([string]$_.Exception.Message)
  throw
}
