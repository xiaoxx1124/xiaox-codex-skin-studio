param(
    [switch]$Add,
    [switch]$Status,
    [switch]$Elevate
)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "lib\entrypoints.ps1")
. (Join-Path $PSScriptRoot "lib\bat-exit.ps1")
[Console]::OutputEncoding = [Text.Encoding]::UTF8

if (-not $Add.IsPresent -and -not $Status.IsPresent) {
    $Add = $true
}

Invoke-HeiGeBatEntrypoint {
    if ($Elevate.IsPresent -and $Add.IsPresent) {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = [Security.Principal.WindowsPrincipal]::new($identity)
        if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            # Pass the path as data to -File, never interpolate it into -Command.
            # Windows filenames cannot contain a double quote; single quotes are safe here.
            $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
            $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('"{0}"' -f $PSCommandPath), '-Add')
            $child = Start-Process -FilePath $powershell -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait -PassThru
            if ($child.ExitCode -ne 0) { throw "Loopback helper failed with exit code $($child.ExitCode)" }
            return
        }
    }
    $result = Invoke-HeiGeEnableLoopbackFlow -Add:$Add
    Write-Host ("Package Family Name：$($result.PackageFamilyName)")
    if ($result.Exempt) {
        if ($result.Changed) {
            Write-Host "已添加 AppContainer 回环豁免。请重新运行 scripts\windows\apply.ps1，不必再次申请管理员权限。"
        } elseif ($Add.IsPresent) {
            Write-Host "回环豁免已经存在。请直接重新运行 scripts\windows\apply.ps1。"
        } else {
            Write-Host "回环豁免已经存在。"
        }
    } else {
        Write-Host "当前尚未豁免。请双击 scripts\windows\enable-loopback.bat（会申请一次管理员权限）。"
    }
}
