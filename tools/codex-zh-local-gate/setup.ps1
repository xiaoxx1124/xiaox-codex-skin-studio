$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$certDir = Join-Path $root 'certs'
New-Item -ItemType Directory -Force -Path $certDir | Out-Null

$pfxPath = Join-Path $certDir 'ab.chatgpt.com.pfx'
$cerPath = Join-Path $certDir 'ca.cer'
$passPath = Join-Path $certDir 'pfx-password.txt'

if (-not (Test-Path -LiteralPath $pfxPath)) {
  Write-Host '1/4 生成根证书与 ab.chatgpt.com 证书…'
  $rootCert = New-SelfSignedCertificate `
    -Subject 'CN=Codex Local Gate CA' `
    -KeyUsage CertSign, CRLSign, DigitalSignature `
    -KeyExportPolicy Exportable `
    -KeyLength 2048 `
    -NotAfter (Get-Date).AddYears(10) `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -TextExtension @('2.5.29.19={text}CA=true')

  $leafCert = New-SelfSignedCertificate `
    -Subject 'CN=ab.chatgpt.com' `
    -DnsName 'ab.chatgpt.com' `
    -Signer $rootCert `
    -KeyExportPolicy Exportable `
    -KeyLength 2048 `
    -NotAfter (Get-Date).AddYears(5) `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyUsage DigitalSignature, KeyEncipherment `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.1')

  $password = -join ((48..57) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
  Set-Content -LiteralPath $passPath -Value $password -Encoding ascii -NoNewline
  Export-PfxCertificate -Cert $leafCert -FilePath $pfxPath -Password (ConvertTo-SecureString $password -AsPlainText -Force) | Out-Null
  Export-Certificate -Cert $rootCert -FilePath $cerPath | Out-Null
  Write-Host '    证书已生成。'
} else {
  Write-Host '1/4 证书已存在，跳过生成。'
}

Write-Host '2/4 信任根证书（当前用户，无需管理员）…'
$existing = Get-ChildItem 'Cert:\CurrentUser\Root' | Where-Object { $_.Subject -eq 'CN=Codex Local Gate CA' }
if (-not $existing) {
  $certificate = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $cerPath
  $userRoot = New-Object System.Security.Cryptography.X509Certificates.X509Store 'Root', 'CurrentUser'
  $userRoot.Open('ReadWrite')
  $userRoot.Add($certificate)
  $userRoot.Close()
  Write-Host '    根证书已导入“受信任的根证书颁发机构”。'
} else {
  Write-Host '    根证书已在信任列表中。'
}

Write-Host '3/4 写入 hosts（127.0.0.1 ab.chatgpt.com）…'
$hostsPath = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$marker = '# Codex 中文界面本地开关'
$hostsLines = @(Get-Content -LiteralPath $hostsPath -ErrorAction Stop)
$needed = -not ($hostsLines | Where-Object { $_ -match '^\s*127\.0\.0\.1\s+ab\.chatgpt\.com\s*$' })
if ($needed) {
  try {
    Add-Content -LiteralPath $hostsPath -Value "`r`n$marker`r`n127.0.0.1 ab.chatgpt.com" -ErrorAction Stop
    Write-Host '    hosts 已更新。'
  } catch {
    Write-Host '    写入 hosts 需要管理员权限。'
    Write-Host '    请右键以管理员身份运行本脚本，或手动在 hosts 末尾加一行：'
    Write-Host '        127.0.0.1 ab.chatgpt.com'
  }
} else {
  Write-Host '    hosts 已包含该记录。'
}

Write-Host '4/4 完成。用 start.cmd 启动本地开关服务，然后正常打开 Codex。'
