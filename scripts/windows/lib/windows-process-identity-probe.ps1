param([string]$PayloadBase64)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json -ErrorAction Stop
if ([string]$request.action -cnotin @('read','read-path','cdp-owner','terminate')) { throw 'Unsupported process identity action' }
if ([string]$request.pid -cnotmatch '^[1-9][0-9]{0,9}$' -or [int64]$request.pid -gt 2147483647) { throw 'Process identity pid is invalid' }
$pidValue = [int]$request.pid
if ([string]$request.action -ceq 'cdp-owner') {
  if ([string]$request.port -cnotmatch '^[1-9][0-9]{0,4}$' -or [int]$request.port -gt 65535) { throw 'Process identity CDP port is invalid' }
  $portValue = [int]$request.port
  $connections = @(Get-NetTCPConnection -LocalPort $portValue -State Listen -ErrorAction Stop)
  $records = @($connections | ForEach-Object {
    $owner = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue
    if ($null -eq $owner -or $owner.HasExited) { return }
    if ([string]::IsNullOrWhiteSpace([string]$owner.Path)) { throw 'Process identity executable path is unavailable' }
    [pscustomobject][ordered]@{
      pid = [int]$owner.Id
      executablePath = [string]$owner.Path
      startedAt = $owner.StartTime.ToUniversalTime().ToString('o')
      processName = [string]$owner.ProcessName
      localAddress = [string]$_.LocalAddress
      localPort = [int]$_.LocalPort
    }
  })
  [Console]::Out.Write((ConvertTo-Json -InputObject @($records) -Compress))
  return
}
$p = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
if ($null -eq $p) { [Console]::Out.Write('{"matched":false,"killed":false}'); return }
$observed = $p.StartTime.ToUniversalTime().ToString('o')
if ([string]$request.action -ceq 'read') {
  [Console]::Out.Write((ConvertTo-Json -InputObject ([ordered]@{ pid = [int]$p.Id; startedAt = $observed }) -Compress))
  return
}
if ([string]$request.action -ceq 'read-path') {
  if ([string]::IsNullOrWhiteSpace([string]$p.Path)) { throw 'Process identity executable path is unavailable' }
  [Console]::Out.Write((ConvertTo-Json -InputObject ([ordered]@{ pid = [int]$p.Id; startedAt = $observed; executablePath = [string]$p.Path }) -Compress))
  return
}
if ($observed -cne [string]$request.startedAt) { [Console]::Out.Write('{"matched":false,"killed":false}'); return }
try { if (-not $p.HasExited) { $p.Kill() }; $exited = $p.WaitForExit(5000) }
catch { if (-not $p.HasExited) { throw }; $exited = $true }
if (-not $exited) { throw 'process did not exit after identity-bound termination' }
[Console]::Out.Write('{"matched":true,"killed":true}')
