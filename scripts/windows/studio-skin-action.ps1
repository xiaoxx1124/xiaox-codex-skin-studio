param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("skin-apply", "skin-restore", "skin-pause", "skin-resume", "launcher-install", "launcher-remove")]
    [string]$Action,
    [AllowNull()][string]$Theme,
    [ValidateSet("codex", "workbuddy")][string]$Product = "codex"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
$previousPath = [Environment]::GetEnvironmentVariable("Path", [EnvironmentVariableTarget]::Process)

try {
    $root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
    $runtimeDirectory = Join-Path $root "runtime"
    $nodePath = Join-Path $runtimeDirectory "node.exe"
    foreach ($path in @($root, $runtimeDirectory, $nodePath)) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "工作室资源和运行时不得是 reparse point。"
        }
    }
    if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf)) {
        throw "工作室随包 Node.js 运行时不存在。"
    }
    # Only this helper's environment changes. The original entrypoint still verifies
    # Codex identity, the runtime version, CDP ownership and the bootstrap lifecycle.
    [Environment]::SetEnvironmentVariable("Path", ($runtimeDirectory + ";" + $previousPath), [EnvironmentVariableTarget]::Process)
    . (Join-Path $PSScriptRoot "lib\entrypoints.ps1")
    . (Join-Path $PSScriptRoot "lib\skin-launcher.ps1")
    $env:HEIGE_SKIN_NO_RESTART = "1"

    if ($Action -in @("launcher-install", "launcher-remove")) {
        if ($Action -eq "launcher-install") {
            Install-XiaoxSkinLauncher -Root $root -Product $Product | Out-Null
        } else {
            Remove-XiaoxSkinLauncher -Root $root -Product $Product | Out-Null
        }
        [Console]::Out.Write((ConvertTo-Json -InputObject ([pscustomobject]@{
            product = $Product
            installed = ($Action -eq "launcher-install")
        }) -Compress))
        return
    }

    if ($Action -eq "skin-apply") {
        if ([string]::IsNullOrWhiteSpace($Theme) -or $Theme.Length -gt 128 -or $Theme -cnotmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$') {
            throw "主题 ID 格式无效。"
        }
    } elseif ($PSBoundParameters.ContainsKey("Theme")) {
        throw "此皮肤操作不接受主题参数。"
    }

    # Original flows emit progress with Write-Host. Keep stdout as one JSON document
    # for the inherited private stdio bridge; all ownership checks remain enabled.
    $values = @(& {
        switch ($Action) {
            "skin-apply" { Invoke-HeiGeApplyFlow -Root $root -Theme $Theme -Port 9341 -ForceApply }
            "skin-restore" { Invoke-HeiGeRestoreFlow -Root $root -Port 9341 }
            "skin-pause" { Invoke-HeiGePauseFlow -Root $root -Port 9341 }
            "skin-resume" { Invoke-HeiGeResumeFlow -Root $root -Port 9341 }
        }
    } 3>$null 4>$null 5>$null 6>$null)
    if ($values.Count -ne 1 -or $null -eq $values[0]) {
        throw "皮肤操作没有返回唯一结果。"
    }
    $result = $values[0]
    if ($result.Completion -cne "complete") { throw "皮肤操作尚未完成。" }
    # A renderer injection lasts only for that Codex process. Install a separate
    # direct launch route after successful Apply so the next launch restores the
    # saved selection without opening Studio or restarting an existing client.
    # Report partial setup errors independently: the live theme is already on.
    $reopenLauncher = $null
    if ($Action -eq "skin-apply" -or $Action -eq "skin-restore") {
        try {
            if ($Action -eq "skin-apply") {
                $launcher = Install-XiaoxCodexSkinLauncher -Root $root
                if ($launcher.Installed -ne $true) { throw "启动入口未确认安装完成。" }
                $reopenLauncher = [ordered]@{ installed = $true; error = $null }
            } else {
                $launcher = Remove-XiaoxCodexSkinLauncher -Root $root
                if ($launcher.Removed -ne $true) { throw "启动入口未确认移除完成。" }
                $reopenLauncher = [ordered]@{ installed = $false; error = $null }
            }
        } catch {
            $reopenLauncher = [ordered]@{
                installed = ($Action -eq "skin-restore")
                error = "皮肤已处理，但下次启动入口未能同步。请检查桌面或开始菜单权限后重试。"
            }
        }
    }
    $document = [pscustomobject][ordered]@{
        schemaVersion = 1
        action = $Action
        mode = [string]$result.Mode
        persistenceEnabled = $result.PersistenceEnabled
        themeId = if ($Action -eq "skin-apply") { $Theme } else { $null }
        completion = [string]$result.Completion
        bootstrapIdempotent = if ($result.PSObject.Properties.Name -contains "BootstrapIdempotent") {
            [bool]$result.BootstrapIdempotent
        } else { $false }
    }
    if ($null -ne $reopenLauncher) {
        $document | Add-Member -NotePropertyName reopenLauncher -NotePropertyValue $reopenLauncher
    }
    [Console]::Out.Write((ConvertTo-Json -InputObject $document -Depth 6 -Compress))
} catch {
    [Console]::Error.Write([string]$_.Exception.Message)
    exit 1
} finally {
    [Environment]::SetEnvironmentVariable("Path", $previousPath, [EnvironmentVariableTarget]::Process)
}
