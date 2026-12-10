$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "TestHelpers.ps1")
$script:RepositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
. (Join-Path $script:RepositoryRoot "scripts\windows\lib\entrypoints.ps1")

function New-RecoveryContext {
    return [pscustomobject]@{
        App = [pscustomobject]@{
            Kind = "Win32"
            ExecutablePath = "C:\Program Files\Codex\Codex.exe"
            InstallPath = "C:\Program Files\Codex"
            ProductName = "Codex"
            PackageFullName = $null
            Aumid = $null
        }
        NodePath = "C:\HeiGe\node.exe"
        CliPath = "C:\HeiGe\src\cli.mjs"
        ControllerPath = "C:\HeiGe\scripts\windows\controller.ps1"
        StateDirectory = "C:\HeiGe\State"
        TaskName = "HeiGe Codex Skin Studio Controller"
    }
}

function New-RecoveryNativeProcess {
    return [pscustomobject]@{
        ProcessId = 41
        ParentProcessId = 0
        ExecutablePath = "C:\Program Files\Codex\Codex.exe"
        Name = "Codex.exe"
    }
}

function Assert-CdpFailureRestoresPrestate {
    param([Parameter(Mandatory = $true)][ValidateSet("native", "closed")][string]$Mode)
    $script:Events = @()
    $script:ObservedMode = $Mode
    $arguments = @{
        Context = New-RecoveryContext
        Theme = "miku-488137"
        Port = 9341
        CdpStatusProvider = {
            param($Context, $Port)
            $script:Events += "probe-cdp"
            $false
        }
        ProcessProvider = {
            param($Context)
            $script:Events += "prestate:$Mode"
            if ($Mode -ceq "native") { @(New-RecoveryNativeProcess) } else { @() }
        }
        StartCdpProvider = {
            param($Context, $Port)
            if ($Mode -ceq "native") { $script:Events += "stop-native" }
            $script:ObservedMode = "cdp"
            $script:Events += "cdp-started"
            throw "injected CDP failure after lifecycle transition"
        }
        CliProvider = {
            param($Context, $Arguments)
            $script:Events += "unexpected-apply"
            throw "apply must not run after failed CDP conversion"
        }
        CompensateProvider = {
            param($Context, $Port, $RestoreMode)
            $script:Events += "restore:$RestoreMode"
            Assert-Equal "cdp" $script:ObservedMode
            $script:ObservedMode = $RestoreMode
            [pscustomobject]@{ Restored = $true; Mode = $RestoreMode }
        }
    }
    Assert-Throws {
        Invoke-HeiGeApplyWithContext @arguments
    } "injected CDP failure after lifecycle transition"
    Assert-Equal $Mode $script:ObservedMode
    $expected = if ($Mode -ceq "native") {
        @("probe-cdp", "prestate:native", "stop-native", "cdp-started", "restore:native")
    } else {
        @("probe-cdp", "prestate:closed", "cdp-started", "restore:closed")
    }
    Assert-Equal $expected $script:Events
}

function New-RecoveryOwnedProcess {
    param([int]$Id = 41)
    $process = [pscustomobject]@{
        Id = $Id
        ProcessId = $Id
        ParentProcessId = 0
        Path = "C:\Program Files\Codex\Codex.exe"
        ExecutablePath = "C:\Program Files\Codex\Codex.exe"
        ProcessName = "Codex"
        Name = "Codex.exe"
        MainWindowHandle = [IntPtr]1
        HasExited = $false
    }
    $process | Add-Member -MemberType ScriptMethod -Name CloseMainWindow -Value {
        $script:Events += "close:$($this.Id)"
        $script:RecoveryProcesses = @()
        return $true
    }
    return $process
}

function Assert-MissingListenerRestoresPrestate {
    param([Parameter(Mandatory = $true)][ValidateSet("native", "closed")][string]$Mode)
    & {
        $script:Events = @()
        $script:RecoveryProcesses = @(New-RecoveryOwnedProcess -Id 41)
        function Get-DefaultCdpOwners {
            param($Port, $ConnectionProvider, $ProcessProvider)
            $script:Events += "no-listener"
            return @()
        }
        function Get-RunningCodex {
            param($AppInfo, $ProcessProvider)
            return @($script:RecoveryProcesses)
        }
        function Test-CdpEndpoint { param($Port) return $false }
        function Start-CodexNative {
            param($AppInfo)
            $script:Events += "start-native"
            $script:RecoveryProcesses = @(New-RecoveryOwnedProcess -Id 42)
            return [pscustomobject]@{ Started = $true }
        }

        $result = Restore-HeiGeApplyPrestate -Context (New-RecoveryContext) -Port 9341 -Mode $Mode
        Assert-True $result.Restored
        Assert-Equal $Mode $result.Mode
        if ($Mode -ceq "native") {
            Assert-Equal @("no-listener", "close:41", "start-native") $script:Events
            Assert-Equal 1 @($script:RecoveryProcesses).Count
            Assert-Equal 42 $script:RecoveryProcesses[0].Id
        } else {
            Assert-Equal @("no-listener", "close:41") $script:Events
            Assert-Equal 0 @($script:RecoveryProcesses).Count
        }
    }
}

$previousNoRestart = [Environment]::GetEnvironmentVariable("HEIGE_SKIN_NO_RESTART", "Process")
try {
    [Environment]::SetEnvironmentVariable("HEIGE_SKIN_NO_RESTART", $null, "Process")
    Test-Case "CDP conversion failure after native stop restores native before surfacing the error" {
        Assert-CdpFailureRestoresPrestate -Mode "native"
    }
    Test-Case "CDP conversion failure after cold launch restores the initial closed state" {
        Assert-CdpFailureRestoresPrestate -Mode "closed"
    }
    Test-Case "Real native compensation stops and restarts an owned client without a CDP listener" {
        Assert-MissingListenerRestoresPrestate -Mode "native"
    }
    Test-Case "Real cold compensation stops an owned client without a CDP listener" {
        Assert-MissingListenerRestoresPrestate -Mode "closed"
    }
    Test-Case "Default native restart still rejects a missing CDP listener" {
        & {
            $script:Events = @()
            $script:RecoveryProcesses = @(New-RecoveryOwnedProcess -Id 41)
            function Get-DefaultCdpOwners {
                param($Port, $ConnectionProvider, $ProcessProvider)
                $script:Events += "no-listener"
                return @()
            }
            function Get-RunningCodex {
                param($AppInfo, $ProcessProvider)
                $script:Events += "unexpected-process-query"
                return @($script:RecoveryProcesses)
            }
            Assert-Throws {
                Restart-CodexWithoutCdp -AppInfo (New-RecoveryContext).App -Port 9341
            } "未找到 CDP 端口"
            Assert-Equal @("no-listener") $script:Events
            Assert-Equal 1 @($script:RecoveryProcesses).Count
        }
    }
    Complete-TestRun
} finally {
    [Environment]::SetEnvironmentVariable("HEIGE_SKIN_NO_RESTART", $previousNoRestart, "Process")
}
