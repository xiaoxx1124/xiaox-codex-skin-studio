$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "TestHelpers.ps1")
$script:RepositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
. (Join-Path $script:RepositoryRoot "scripts\windows\lib\common.ps1")
. (Join-Path $script:RepositoryRoot "scripts\windows\lib\scheduled-task.ps1")

$script:TaskName = "HeiGe Codex Skin Studio Test 21a6a6e0-8a40-4c7c-a7df-e5f9c38c1680"
$script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ("HeiGe Task Recovery " + [guid]::NewGuid().ToString("N"))
$script:InstallRoot = Join-Path $script:Root "Stable Install"
$script:Node = Join-Path $script:Root "Node Runtime\node.exe"
$script:Controller = Join-Path $script:InstallRoot "scripts\windows\controller.ps1"
$script:Cli = Join-Path $script:InstallRoot "src\cli.mjs"
$script:Launcher = Join-Path $script:InstallRoot "runtime\XiaoxCodexController.exe"
$script:State = Join-Path $script:Root "State"
$script:CodexExe = Join-Path $script:Root "Codex App\Codex.exe"
foreach ($path in @($script:Node, $script:Controller, $script:Cli, $script:Launcher, $script:CodexExe)) {
    New-Item -ItemType Directory -Path (Split-Path $path -Parent) -Force | Out-Null
    New-Item -ItemType File -Path $path -Force | Out-Null
}
[System.IO.File]::WriteAllBytes($script:Node, [byte[]]@(0x4d, 0x5a, 0x00, 0x00))
New-Item -ItemType Directory -Path $script:State -Force | Out-Null
$script:AppIdentityToken = ConvertTo-HeiGeCodexAppIdentityToken -App ([pscustomobject]@{
    Kind = "Win32"
    ExecutablePath = $script:CodexExe
    InstallPath = (Split-Path $script:CodexExe -Parent)
    ProductName = "Codex"
    PackageFullName = $null
    Aumid = $null
})

function Copy-FakeTask {
    param($Task)
    if ($null -eq $Task) { return $null }
    return ($Task | ConvertTo-Json -Depth 12 -Compress | ConvertFrom-Json)
}

function New-FakeTaskDefinition {
    $arguments = @{
        TaskName = $script:TaskName
        NodePath = $script:Node
        ControllerPath = $script:Controller
        StateDirectory = $script:State
        CurrentUserId = "TESTDOMAIN\HeiGe User"
        Port = 9341
    }
    return New-HeiGeTaskDefinition @arguments
}

function New-ScheduledTaskAction {
    param([string]$Execute, [string]$Argument, [string]$WorkingDirectory)
    return [pscustomobject]@{ Execute = $Execute; Arguments = $Argument; WorkingDirectory = $WorkingDirectory }
}
function New-ScheduledTaskPrincipal {
    param([string]$UserId, [string]$LogonType, [string]$RunLevel)
    return [pscustomobject]@{ UserId = $UserId; LogonType = "InteractiveToken"; RunLevel = $RunLevel }
}
function New-ScheduledTaskTrigger {
    param([switch]$AtLogOn, [string]$User)
    return [pscustomobject]@{ Type = "AtLogOn"; UserId = $User }
}
function New-ScheduledTaskSettingsSet {
    param([string]$MultipleInstances, [switch]$StartWhenAvailable, [TimeSpan]$ExecutionTimeLimit)
    return [pscustomobject]@{
        MultipleInstances = $MultipleInstances
        StartWhenAvailable = [bool]$StartWhenAvailable
        ExecutionTimeLimit = "PT0S"
    }
}
function New-ScheduledTask {
    param($Action, $Principal, $Trigger, $Settings, [string]$Description)
    return [pscustomobject]@{
        Action = $Action; Principal = $Principal; Trigger = $Trigger; Settings = $Settings
    }
}
function Export-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskPath, [string]$TaskName)
    $script:Events += "export-old"
    if ($null -eq $script:CurrentTask) { throw "fake task is absent" }
    return $script:OldTaskXml
}
function Register-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskPath, [string]$TaskName, $InputObject, [string]$Xml, [switch]$Force)
    if ($PSBoundParameters.ContainsKey("Xml")) {
        $script:Events += "restore-old"
        Assert-Equal $script:OldTaskXml $Xml
        $script:CurrentTask = Copy-FakeTask $script:OldTask
        return
    }
    $script:Events += "register-new"
    $stored = [pscustomobject]@{
        TaskName = $TaskName
        TaskPath = "\"
        ActionCount = 1
        TriggerCount = 1
        Action = Copy-FakeTask $InputObject.Action
        Principal = Copy-FakeTask $InputObject.Principal
        Trigger = Copy-FakeTask $InputObject.Trigger
        Settings = Copy-FakeTask $InputObject.Settings
        RequiresElevation = ([string]$InputObject.Principal.RunLevel -ne "Limited")
        State = "Ready"
    }
    # The forced replacement is observably different from the requested definition.
    $stored.Action.Arguments = "injected-invalid-new-task"
    $script:CurrentTask = $stored
    if ($script:ThrowAfterRegister) {
        throw "injected register failure after forced overwrite"
    }
}
function Unregister-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskPath, [string]$TaskName, [switch]$Confirm)
    $script:Events += "unregister"
    $script:UnregisterCount++
    $script:CurrentTask = $null
}

function Invoke-FakeRegistrationFailure {
    param(
        [bool]$WithOldTask,
        [bool]$ThrowAfterRegister = $false,
        [string]$ExpectedError = "stored task definition verification failed"
    )
    $script:Events = @()
    $script:UnregisterCount = 0
    $script:ThrowAfterRegister = $ThrowAfterRegister
    $script:OldTaskXml = "<Task version='1.4'><Principals>legacy</Principals><Actions>legacy</Actions></Task>"
    $script:OldTask = New-FakeTaskDefinition
    $script:OldTask.Action.Execute = "C:\Legacy Production\LegacyController.exe"
    $script:OldTask.Action.Arguments = "--legacy-production-action"
    $script:OldTask.Principal.UserId = "TESTDOMAIN\Legacy User"
    $script:OldTask.Principal.RunLevel = "Limited"
    $script:OldTask.RequiresElevation = $false
    $script:OldTask.Trigger.Type = "AtStartup"
    $script:OldTask.Trigger.UserId = "TESTDOMAIN\Legacy User"
    $script:CurrentTask = if ($WithOldTask) { Copy-FakeTask $script:OldTask } else { $null }

    $arguments = @{
        TaskName = $script:TaskName
        NodePath = $script:Node
        ControllerPath = $script:Controller
        StateDirectory = $script:State
        TestMode = $true
        AppIdentityToken = $script:AppIdentityToken
        CurrentUserId = "TESTDOMAIN\HeiGe User"
        InspectProvider = { param($Name) Copy-FakeTask $script:CurrentTask }
    }
    Assert-Throws {
        Register-HeiGeScheduledTask @arguments
    } $ExpectedError
}

try {
    Test-Case "Forced replacement verification failure restores the old production task definition" {
        Invoke-FakeRegistrationFailure -WithOldTask $true
        Assert-Equal 0 $script:UnregisterCount
        Assert-Equal @("export-old", "register-new", "restore-old") $script:Events
        Assert-Equal ($script:OldTask | ConvertTo-Json -Depth 12 -Compress) ($script:CurrentTask | ConvertTo-Json -Depth 12 -Compress)
        Assert-Equal "C:\Legacy Production\LegacyController.exe" $script:CurrentTask.Action.Execute
        Assert-Equal "--legacy-production-action" $script:CurrentTask.Action.Arguments
        Assert-Equal "TESTDOMAIN\Legacy User" $script:CurrentTask.Principal.UserId
        Assert-Equal "AtStartup" $script:CurrentTask.Trigger.Type
        Assert-Equal "TESTDOMAIN\Legacy User" $script:CurrentTask.Trigger.UserId
    }
    Test-Case "Verification failure unregisters only a newly created task" {
        Invoke-FakeRegistrationFailure -WithOldTask $false
        Assert-Equal 1 $script:UnregisterCount
        Assert-Equal $null $script:CurrentTask
        Assert-Equal @("register-new", "unregister") $script:Events
    }
    Test-Case "Register failure after overwriting an old task restores the old XML" {
        Invoke-FakeRegistrationFailure -WithOldTask $true -ThrowAfterRegister $true -ExpectedError "injected register failure after forced overwrite"
        Assert-Equal 0 $script:UnregisterCount
        Assert-Equal @("export-old", "register-new", "restore-old") $script:Events
        Assert-Equal ($script:OldTask | ConvertTo-Json -Depth 12 -Compress) ($script:CurrentTask | ConvertTo-Json -Depth 12 -Compress)
        Assert-Equal "C:\Legacy Production\LegacyController.exe" $script:CurrentTask.Action.Execute
        Assert-Equal "--legacy-production-action" $script:CurrentTask.Action.Arguments
        Assert-Equal "TESTDOMAIN\Legacy User" $script:CurrentTask.Principal.UserId
        Assert-Equal "AtStartup" $script:CurrentTask.Trigger.Type
    }
    Test-Case "Register failure after creating a new task unregisters it" {
        Invoke-FakeRegistrationFailure -WithOldTask $false -ThrowAfterRegister $true -ExpectedError "injected register failure after forced overwrite"
        Assert-Equal 1 $script:UnregisterCount
        Assert-Equal $null $script:CurrentTask
        Assert-Equal @("register-new", "unregister") $script:Events
    }
    Complete-TestRun
} finally {
    if (Test-Path -LiteralPath $script:Root) {
        Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue
    }
}
