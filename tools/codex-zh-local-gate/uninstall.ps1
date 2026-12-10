$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

# 1. 停止服务
$pidFile = Join-Path $root 'server.pid'
if (Test-Path -LiteralPath $pidFile) {
  $serverPid = Get-Content -LiteralPath $pidFile
  Stop-Process -Id $serverPid -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  Write-Host "服务已停止（PID $serverPid）。"
}

# 2. 删除 hosts 记录
$hostsPath = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$lines = Get-Content -LiteralPath $hostsPath -ErrorAction SilentlyContinue
if ($lines) {
  $filtered = $lines | Where-Object {
    $_ -notmatch '^\s*127\.0\.0\.1\s+ab\.chatgpt\.com\s*$' -and $_ -ne '# Codex 中文界面本地开关'
  }
  try {
    Set-Content -LiteralPath $hostsPath -Value $filtered -Encoding ascii -ErrorAction Stop
    Write-Host 'hosts 记录已删除。'
  } catch {
    Write-Host "hosts 删除失败，请用管理员权限重跑：$($_.Exception.Message)"
  }
}

# 3. 卸载根证书
$store = New-Object System.Security.Cryptography.X509Certificates.X509Store 'Root', 'CurrentUser'
$store.Open('ReadWrite')
$found = $store.Certificates | Where-Object { $_.Subject -eq 'CN=Codex Local Gate CA' }
foreach ($cert in $found) { $store.Remove($cert) }
$store.Close()
if ($found) { Write-Host "根证书已卸载（$($found.Count) 张）。" } else { Write-Host '未找到本地根证书。' }

Write-Host '完成。Codex 需要重启才会回到英文界面。'
