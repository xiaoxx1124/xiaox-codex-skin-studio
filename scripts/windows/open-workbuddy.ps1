# This entrypoint runs independently of the manager and restores the saved WorkBuddy theme.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$previousPath = $env:Path
$previousNoRestart = $env:HEIGE_SKIN_NO_RESTART
$previousProduct = $env:HEIGE_SKIN_APP
$previousIdentity = $env:HEIGE_WINDOWS_APP_IDENTITY
$previousNodeOptions = $env:NODE_OPTIONS
$previousNodePath = $env:NODE_PATH
$previousPSModulePath = $env:PSModulePath

function Test-XiaoxSafeLauncherLogDirectory {
    param([string]$Path)
    try {
        $full = [IO.Path]::GetFullPath($Path)
        if (-not [IO.Path]::IsPathRooted($full) -or $full.StartsWith("\", [StringComparison]::Ordinal)) { return $false }
        $driveRoot = [IO.Path]::GetPathRoot($full)
        $drive = New-Object IO.DriveInfo($driveRoot)
        if ($drive.DriveType -ne [IO.DriveType]::Fixed) { return $false }
        $current = $driveRoot
        if ((Test-Path -LiteralPath $current) -and (([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { return $false }
        foreach ($part in $full.Substring($driveRoot.Length).Split([char]'\')) {
            if ([string]::IsNullOrEmpty($part)) { continue }
            $current = Join-Path $current $part
            if ((Test-Path -LiteralPath $current) -and (([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { return $false }
        }
        return $true
    } catch { return $false }
}

function Write-XiaoxLauncherFailureLog {
    param([string]$Message, [string]$Source)
    $logPath = $null
    try {
        if ([string]::IsNullOrWhiteSpace($env:APPDATA)) { return $null }
        $stateDirectory = Join-Path $env:APPDATA "HeiGeCodexSkinStudio-workbuddy"
        if (-not (Test-XiaoxSafeLauncherLogDirectory $stateDirectory)) { return $null }
        [IO.Directory]::CreateDirectory($stateDirectory) | Out-Null
        if (-not (Test-XiaoxSafeLauncherLogDirectory $stateDirectory)) { return $null }
        $logPath = Join-Path $stateDirectory "launcher-failure.log"
        if ((Test-Path -LiteralPath $logPath) -and (([IO.File]::GetAttributes($logPath) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { return $null }
        if ($Message.Length -gt 4000) { $Message = $Message.Substring(0, 4000) }
        $entry = (Get-Date).ToString("o") + " [" + $Source + "] " + $Message + [Environment]::NewLine
        $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($entry)
        $stream = [IO.File]::Open($logPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::Write, [IO.FileShare]::Read)
        try {
            if ($stream.Length -gt 32768) { $stream.SetLength(0) }
            $stream.Position = $stream.Length
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush()
        } finally { $stream.Dispose() }
        return $logPath
    } catch { return $null }
}

try {
    $root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
    . (Join-Path $PSScriptRoot "lib\powershell-modules.ps1")
    Repair-HeiGeWindowsPowerShellModulePath | Out-Null
    . (Join-Path $PSScriptRoot "lib\skin-launcher.ps1")
    $currentRoot = Get-XiaoxWorkBuddySkinLauncherRoute
    if (-not $currentRoot) { throw "保留皮肤启动已关闭。请从普通 WorkBuddy 图标启动，或在 Xiaox 工作室重新应用主题后使用新的保留皮肤图标。" }
    if (-not (Test-HeiGeSamePath $currentRoot $root)) {
        # Route stale pinned copies through the latest verified WorkBuddy receipt.
        Get-XiaoxSkinLauncherDefinition -Product workbuddy -Root $currentRoot | Out-Null
        & (Join-Path $currentRoot "scripts\windows\open-workbuddy.ps1")
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
        return
    }
    Get-XiaoxSkinLauncherDefinition -Product workbuddy -Root $root | Out-Null
    $env:Path = (Join-Path $root "runtime") + ";" + $previousPath
    $env:HEIGE_SKIN_NO_RESTART = "1"
    $env:HEIGE_SKIN_APP = "workbuddy"
    $env:HEIGE_WINDOWS_APP_IDENTITY = $null
    $env:NODE_OPTIONS = $null
    $env:NODE_PATH = $null
    . (Join-Path $PSScriptRoot "lib\entrypoints.ps1")
    $node = Join-Path $root "runtime\node.exe"
    $cli = Join-Path $root "src\cli.mjs"
    if (-not (Test-Path -LiteralPath $node -PathType Leaf) -or -not (Test-Path -LiteralPath $cli -PathType Leaf)) { throw "WorkBuddy 随包运行时缺失，请重新应用皮肤。" }
    # The short-lived CLI restores the saved selection and leaves the detached keeper alive.
    & $node $cli --app workbuddy resume
    if ($LASTEXITCODE) { throw "WorkBuddy 皮肤恢复进程退出码：$LASTEXITCODE" }
} catch {
    $message = "无法自动恢复 WorkBuddy 皮肤。" + "`r`n`r`n" + $_.Exception.Message
    [Console]::Error.WriteLine($message)
    $logPath = Write-XiaoxLauncherFailureLog -Message $message -Source "open-workbuddy.ps1"
    if ($logPath) { [Console]::Error.WriteLine("故障记录：" + $logPath) }
    exit 1
} finally {
    $env:Path = $previousPath
    $env:HEIGE_SKIN_NO_RESTART = $previousNoRestart
    $env:HEIGE_SKIN_APP = $previousProduct
    $env:HEIGE_WINDOWS_APP_IDENTITY = $previousIdentity
    $env:NODE_OPTIONS = $previousNodeOptions
    $env:NODE_PATH = $previousNodePath
    $env:PSModulePath = $previousPSModulePath
}
