# A separate current-user entrypoint: a normal Codex launch cannot restore injected
# CSS unless it was started with the verified local debugging connection.
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "start-menu.ps1")
$script:XiaoxSkinLauncherMarker = "Xiaox Codex Skin Studio | preserved-skin launcher v1"
$script:XiaoxSkinLauncherName = "Codex（保留皮肤）.lnk"

function Get-XiaoxSkinLauncherProfile {
    param([ValidateSet("codex", "workbuddy")][string]$Product = "codex")
    if ($Product -eq "workbuddy") {
        return [pscustomobject]@{ Product = "workbuddy"; Marker = "Xiaox Codex Skin Studio | WorkBuddy preserved-skin launcher v1"
            Name = "WorkBuddy（保留皮肤）.lnk"; EntryScript = "open-workbuddy.ps1"; ExecutableName = "XiaoxWorkBuddyLauncher.exe"
            StateDirectoryName = "HeiGeCodexSkinStudio-workbuddy"; ReceiptProduct = "xiaox-workbuddy-skin-launcher" }
    }
    return [pscustomobject]@{ Product = "codex"; Marker = $script:XiaoxSkinLauncherMarker; Name = $script:XiaoxSkinLauncherName
        EntryScript = "open-codex.ps1"; ExecutableName = "XiaoxCodexLauncher.exe"; StateDirectoryName = "HeiGeCodexSkinStudio"
        ReceiptProduct = "xiaox-codex-skin-launcher" }
}

function New-XiaoxSkinLauncherShortcut {
    param([string]$Path, $Definition)
    Initialize-HeiGeUnicodeShellLink
    [HeiGe.CodexSkinStudio.Windows.UnicodeShellLinkV1]::Create($Path, $Definition.TargetPath,
        $Definition.WorkingDirectory, $Definition.Description, $Definition.Arguments, $Definition.WindowStyle, $Definition.IconPath)
}

function Get-XiaoxSkinLauncherDefinition {
    param([Parameter(Mandatory = $true)][string]$Root, [string]$PowerShellPath, [string]$IconPath = "",
        [switch]$SkipDependencyCheck, [ValidateSet("codex", "workbuddy")][string]$Product = "codex")
    $profile = Get-XiaoxSkinLauncherProfile -Product $Product
    $Root = Assert-HeiGeNoReparsePathComponents -Path $Root -Description "皮肤启动器资源目录"
    if (-not $SkipDependencyCheck -and -not (Test-Path -LiteralPath $Root -PathType Container)) { throw "皮肤启动器资源目录不存在。" }
    $entry = Join-Path $Root ("scripts\windows\" + $profile.EntryScript)
    $runtime = Join-Path $Root "runtime\node.exe"
    $target = Join-Path $Root ("runtime\" + $profile.ExecutableName)
    $arguments = ""
    $windowStyle = 1
    # Only schema-1 receipt migration calls this legacy reconstruction path.
    # New shortcuts always target the integrated, fixed native launcher.
    if ($PowerShellPath) {
        $trustedPowerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
        if (-not (Test-HeiGeSamePath $PowerShellPath $trustedPowerShell)) { throw "旧版皮肤启动器只能使用系统 PowerShell。" }
        $target = $trustedPowerShell
        $arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $entry + '"'
        $windowStyle = 7
    }
    foreach ($path in @($target, $entry, $runtime)) {
        Assert-HeiGeNoReparsePathComponents -Path $path -Description "皮肤启动器依赖" | Out-Null
        if (-not $SkipDependencyCheck -and -not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "皮肤启动器依赖不存在：$path" }
        if ($path -match '["\r\n]') { throw "皮肤启动器路径包含不允许的字符。" }
    }
    return [pscustomobject][ordered]@{
        TargetPath = $target
        WorkingDirectory = $Root
        Description = $profile.Marker
        Product = $profile.Product
        Arguments = $arguments
        IconPath = $IconPath
        WindowStyle = $windowStyle
    }
}

function Publish-XiaoxSkinLauncherFile {
    param([string]$Source, [string]$Destination)
    if (Test-Path -LiteralPath $Destination) {
        # PowerShell 5.1 coerces a null File.Replace backup argument to an invalid
        # empty path. A private random sibling backup also permits atomic replace.
        $backup = $Source + ".backup"
        try { [IO.File]::Replace($Source, $Destination, $backup) }
        finally { if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force } }
    } else { [IO.File]::Move($Source, $Destination) }
}

function Get-XiaoxSkinLauncherObservation {
    param([string]$Path, $Definition, [scriptblock]$ReadShortcutProvider)
    Assert-HeiGeNoReparsePathComponents -Path $Path -Description "皮肤快捷方式" | Out-Null
    $before = Get-HeiGeShortcutHash -Path $Path
    if ($ReadShortcutProvider) { $observed = @(& $ReadShortcutProvider $Path) }
    else { $observed = @(Read-DefaultHeiGeShortcut -Path $Path) }
    if ($observed.Count -ne 1 -or $null -eq $observed[0]) { throw "皮肤快捷方式读取结果无效。" }
    $value = $observed[0]
    if (-not (Test-HeiGeSamePath ([string]$value.TargetPath) $Definition.TargetPath) -or
        -not (Test-HeiGeSamePath ([string]$value.WorkingDirectory) $Definition.WorkingDirectory) -or
        [string]$value.Description -cne $Definition.Description -or
        [string]$value.Arguments -cne $Definition.Arguments -or
        [int]$value.WindowStyle -ne [int]$Definition.WindowStyle -or [string]$value.Hotkey -cne "") {
        throw "已有快捷方式不属于 Xiaox，拒绝覆盖或删除：$Path"
    }
    $expectedIcon = if ($Definition.IconPath) { $Definition.IconPath + ", 0" } else { "" }
    if ([string]$value.IconLocation -cne $expectedIcon) { throw "皮肤快捷方式图标被外部修改。" }
    $after = Get-HeiGeShortcutHash -Path $Path
    if ($before -cne $after) { throw "皮肤快捷方式在检查期间发生变化。" }
    return $before
}

function Get-XiaoxSkinLauncherLocations {
    param([string]$DesktopRoot, [string]$StartMenuRoot, [string]$StateDirectory, [ValidateSet("codex", "workbuddy")][string]$Product = "codex")
    $profile = Get-XiaoxSkinLauncherProfile -Product $Product
    if (-not $DesktopRoot) { $DesktopRoot = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory) }
    if (-not $StartMenuRoot) { $StartMenuRoot = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs) }
    if (-not $StateDirectory) { $StateDirectory = Join-Path $env:APPDATA $profile.StateDirectoryName }
    foreach ($path in @($DesktopRoot, $StartMenuRoot, $StateDirectory)) {
        if (-not $path) { throw "无法解析当前用户皮肤启动器目录。" }
        Assert-HeiGeNoReparsePathComponents -Path $path -Description "皮肤启动器目录" | Out-Null
    }
    $common = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonPrograms)
    $commonDesktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonDesktopDirectory)
    foreach ($path in @($DesktopRoot, $StartMenuRoot)) {
        if (($common -and (Test-HeiGePathAtOrWithin $common $path)) -or
            ($commonDesktop -and (Test-HeiGePathAtOrWithin $commonDesktop $path))) { throw "禁止修改公共快捷方式目录。" }
    }
    return [pscustomobject]@{ Desktop = Join-Path $DesktopRoot $profile.Name
        StartMenu = Join-Path $StartMenuRoot $profile.Name
        Receipt = Join-Path $StateDirectory "skin-launcher.json" }
}

function Read-XiaoxSkinLauncherReceipt {
    param([string]$Path, $Locations, [ValidateSet("codex", "workbuddy")][string]$Product = "codex")
    $profile = Get-XiaoxSkinLauncherProfile -Product $Product
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    Assert-HeiGeNoReparsePathComponents -Path $Path -Description "皮肤启动器记录" | Out-Null
    $file = Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or $file.Length -gt 32768) { throw "皮肤启动器记录无效。" }
    $receipt = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    if (@(1, 2) -notcontains $receipt.schemaVersion -or $receipt.product -cne $profile.ReceiptProduct -or
        @($receipt.entries).Count -ne 2 -or
        ($Locations -and ([string]$receipt.entries[0].path -cne $Locations.Desktop -or
            [string]$receipt.entries[1].path -cne $Locations.StartMenu)) -or
        [string]$receipt.definition.Description -cne $profile.Marker) { throw "皮肤启动器记录身份不匹配。" }
    foreach ($entry in $receipt.entries) {
        if ([string]$entry.sha256 -cnotmatch '^[a-f0-9]{64}$') { throw "皮肤启动器记录哈希无效。" }
        if ((Split-Path ([string]$entry.path) -Leaf) -cne $profile.Name) { throw "皮肤启动器记录路径无效。" }
    }
    # Rebuild expected arguments rather than trust executable arguments from JSON.
    $definitionArgs = @{ Root = $receipt.definition.WorkingDirectory; IconPath = $receipt.definition.IconPath; SkipDependencyCheck = $true; Product = $Product }
    if ($receipt.schemaVersion -eq 1) {
        if ($Product -ne "codex") { throw "WorkBuddy 皮肤启动器记录版本无效。" }
        $definitionArgs.PowerShellPath = $receipt.definition.TargetPath
    }
    $definition = Get-XiaoxSkinLauncherDefinition @definitionArgs
    if (-not (Test-HeiGeSamePath ([string]$receipt.definition.TargetPath) $definition.TargetPath) -or
        $receipt.definition.Arguments -cne $definition.Arguments -or
        [int]$receipt.definition.WindowStyle -ne $definition.WindowStyle) { throw "皮肤启动器记录参数无效。" }
    return $receipt
}

function Get-XiaoxSkinLauncherRoute {
    param([string]$StateDirectory, [ValidateSet("codex", "workbuddy")][string]$Product = "codex")
    $profile = Get-XiaoxSkinLauncherProfile -Product $Product
    if (-not $StateDirectory) { $StateDirectory = Join-Path $env:APPDATA $profile.StateDirectoryName }
    Assert-HeiGeNoReparsePathComponents -Path $StateDirectory -Description "皮肤启动器状态目录" | Out-Null
    $receipt = Read-XiaoxSkinLauncherReceipt -Path (Join-Path $StateDirectory "skin-launcher.json") -Locations $null -Product $Product
    if (-not $receipt) { return $null }
    return [string]$receipt.definition.WorkingDirectory
}

function Get-XiaoxCodexSkinLauncherRoute { param([string]$StateDirectory) Get-XiaoxSkinLauncherRoute -Product codex @PSBoundParameters }
function Get-XiaoxWorkBuddySkinLauncherRoute { param([string]$StateDirectory) Get-XiaoxSkinLauncherRoute -Product workbuddy @PSBoundParameters }

function Install-XiaoxSkinLauncher {
    param([Parameter(Mandatory = $true)][string]$Root, [string]$StateDirectory,
        $App, [string]$DesktopRoot, [string]$StartMenuRoot, [string]$PowerShellPath,
        [scriptblock]$CreateShortcutProvider, [scriptblock]$ReadShortcutProvider,
        [ValidateSet("codex", "workbuddy")][string]$Product = "codex")
    $profile = Get-XiaoxSkinLauncherProfile -Product $Product
    $locations = Get-XiaoxSkinLauncherLocations -DesktopRoot $DesktopRoot -StartMenuRoot $StartMenuRoot -StateDirectory $StateDirectory -Product $Product
    $icon = Join-Path $Root "assets\xiaox\studio.ico"
    if (-not (Test-Path -LiteralPath $icon -PathType Leaf)) { $icon = "" }
    if ($PowerShellPath) { throw "新皮肤启动器不接受可执行文件覆盖参数。" }
    $definition = Get-XiaoxSkinLauncherDefinition -Root $Root -IconPath $icon -Product $Product
    $receipt = Read-XiaoxSkinLauncherReceipt -Path $locations.Receipt -Locations $locations -Product $Product
    # Preflight every existing link before changing either one.
    foreach ($path in @($locations.Desktop, $locations.StartMenu)) {
        if (Test-Path -LiteralPath $path) {
            $verifiedNew = $false
            # After an interrupted upgrade, one link can already point at the
            # current payload while the durable receipt still names the old one.
            if ($receipt -and ($receipt.schemaVersion -ne 2 -or $receipt.definition.WorkingDirectory -cne $definition.WorkingDirectory)) {
                try {
                    $hash = Get-XiaoxSkinLauncherObservation -Path $path -Definition $definition -ReadShortcutProvider $ReadShortcutProvider
                    $verifiedNew = $true
                } catch { }
            }
            if (-not $verifiedNew) {
                $oldDefinition = if ($receipt) { $receipt.definition } else { $definition }
                $hash = Get-XiaoxSkinLauncherObservation -Path $path -Definition $oldDefinition -ReadShortcutProvider $ReadShortcutProvider
            }
            if ($receipt -and -not $verifiedNew) {
                $entry = @($receipt.entries | Where-Object { $_.path -ceq $path })[0]
                if ($hash -cne $entry.sha256) { throw "皮肤快捷方式已被外部修改，拒绝覆盖。" }
            }
        }
    }
    $entries = @()
    $staged = @()
    try {
        # Stage and verify both links before publishing either one.
        foreach ($path in @($locations.Desktop, $locations.StartMenu)) {
            $parent = Split-Path $path -Parent
            New-Item -ItemType Directory -Path $parent -Force | Out-Null
            $temporary = Join-Path $parent (".xiaox-launcher-" + [guid]::NewGuid().ToString("N") + ".lnk")
            $staged += [pscustomobject]@{ Path = $path; Temporary = $temporary }
            if ($CreateShortcutProvider) { & $CreateShortcutProvider $temporary $definition | Out-Null }
            else { New-XiaoxSkinLauncherShortcut -Path $temporary -Definition $definition }
            $hash = Get-XiaoxSkinLauncherObservation -Path $temporary -Definition $definition -ReadShortcutProvider $ReadShortcutProvider
            $entries += [pscustomobject]@{ path = $path; sha256 = $hash }
        }
        foreach ($item in $staged) {
            $path = $item.Path
            $temporary = $item.Temporary
            Publish-XiaoxSkinLauncherFile -Source $temporary -Destination $path
        }
    } finally {
        foreach ($item in $staged) { if (Test-Path -LiteralPath $item.Temporary) { Remove-Item -LiteralPath $item.Temporary -Force } }
    }
    $receiptParent = Split-Path $locations.Receipt -Parent
    New-Item -ItemType Directory -Path $receiptParent -Force | Out-Null
    $record = [pscustomobject]@{ schemaVersion = 2; product = $profile.ReceiptProduct; definition = $definition; entries = $entries }
    $receiptTemporary = $locations.Receipt + "." + [guid]::NewGuid().ToString("N") + ".tmp"
    try {
        [IO.File]::WriteAllText($receiptTemporary, ($record | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
        Publish-XiaoxSkinLauncherFile -Source $receiptTemporary -Destination $locations.Receipt
    } finally { if (Test-Path -LiteralPath $receiptTemporary) { Remove-Item -LiteralPath $receiptTemporary -Force } }
    return [pscustomobject]@{ Installed = $true; DesktopShortcut = $locations.Desktop; StartMenuShortcut = $locations.StartMenu; AdoptedCount = 0 }
}

function Remove-XiaoxSkinLauncher {
    param([string]$Root, [string]$StateDirectory,
        [string]$DesktopRoot, [string]$StartMenuRoot, [scriptblock]$ReadShortcutProvider,
        [ValidateSet("codex", "workbuddy")][string]$Product = "codex")
    $locations = Get-XiaoxSkinLauncherLocations -DesktopRoot $DesktopRoot -StartMenuRoot $StartMenuRoot -StateDirectory $StateDirectory -Product $Product
    $receipt = Read-XiaoxSkinLauncherReceipt -Path $locations.Receipt -Locations $locations -Product $Product
    if (-not $receipt) { return [pscustomobject]@{ Removed = $true; RemovedCount = 0 } }
    foreach ($entry in $receipt.entries) {
        if (Test-Path -LiteralPath $entry.path) {
            $hash = Get-XiaoxSkinLauncherObservation -Path $entry.path -Definition $receipt.definition -ReadShortcutProvider $ReadShortcutProvider
            if ($hash -cne $entry.sha256) { throw "皮肤快捷方式已被外部修改，拒绝删除。" }
        }
    }
    $count = 0
    foreach ($entry in $receipt.entries) {
        if (Test-Path -LiteralPath $entry.path) { Remove-Item -LiteralPath $entry.path -Force; $count++ }
    }
    Remove-Item -LiteralPath $locations.Receipt -Force
    return [pscustomobject]@{ Removed = $true; RemovedCount = $count }
}

function Install-XiaoxCodexSkinLauncher {
    param([Parameter(Mandatory = $true)][string]$Root, [string]$StateDirectory,
        $App, [string]$DesktopRoot, [string]$StartMenuRoot, [string]$PowerShellPath,
        [scriptblock]$CreateShortcutProvider, [scriptblock]$ReadShortcutProvider)
    Install-XiaoxSkinLauncher -Product codex @PSBoundParameters
}
function Install-XiaoxWorkBuddySkinLauncher {
    param([Parameter(Mandatory = $true)][string]$Root, [string]$StateDirectory,
        $App, [string]$DesktopRoot, [string]$StartMenuRoot, [string]$PowerShellPath,
        [scriptblock]$CreateShortcutProvider, [scriptblock]$ReadShortcutProvider)
    Install-XiaoxSkinLauncher -Product workbuddy @PSBoundParameters
}
function Remove-XiaoxCodexSkinLauncher {
    param([Parameter(Mandatory = $true)][string]$Root, [string]$StateDirectory,
        [string]$DesktopRoot, [string]$StartMenuRoot, [scriptblock]$ReadShortcutProvider)
    Remove-XiaoxSkinLauncher -Product codex @PSBoundParameters
}
function Remove-XiaoxWorkBuddySkinLauncher {
    param([string]$Root, [string]$StateDirectory,
        [string]$DesktopRoot, [string]$StartMenuRoot, [scriptblock]$ReadShortcutProvider)
    Remove-XiaoxSkinLauncher -Product workbuddy @PSBoundParameters
}
