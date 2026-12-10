$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$configurationBase64 = [Console]::In.ReadLine()
if ([string]::IsNullOrWhiteSpace($configurationBase64)) { throw 'PowerShell worker configuration is missing' }
try {
  $configuration = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($configurationBase64)) | ConvertFrom-Json -ErrorAction Stop
  $scriptPath = [string]$configuration.scriptPath
  if ([string]::IsNullOrWhiteSpace($scriptPath) -or -not [IO.Path]::IsPathRooted($scriptPath)) { throw 'PowerShell worker script path is invalid' }
} catch {
  throw 'PowerShell worker configuration is invalid'
}
[Console]::Out.WriteLine('{"schemaVersion":1,"ok":true,"ready":true}')
[Console]::Out.Flush()
while (($requestPayload = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($requestPayload)) { continue }
  try {
    $null = & $scriptPath -PayloadBase64 $requestPayload
    [Console]::Out.WriteLine()
    [Console]::Out.Flush()
  } catch {
    $message = [string]$_.Exception.Message
    $failure = [ordered]@{
      schemaVersion = 1
      ok = $false
      error = if ($message.Length -gt 2048) { $message.Substring(0, 2048) } else { $message }
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $failure -Compress))
    [Console]::Out.Flush()
  }
}
