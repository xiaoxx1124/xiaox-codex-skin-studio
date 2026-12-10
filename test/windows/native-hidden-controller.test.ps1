$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "TestHelpers.ps1")

$repositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$temporaryParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$testRoot = [IO.Path]::GetFullPath((Join-Path $temporaryParent ("Xiaox Hidden Controller " + [guid]::NewGuid().ToString("N"))))
if ((Split-Path $testRoot -Parent) -cne $temporaryParent) { throw "unsafe_isolated_test_directory" }
$runtimeRoot = Join-Path $testRoot "runtime"
$sourceRoot = Join-Path $testRoot "src"
$stateDirectory = Join-Path $testRoot "State Directory"
$controller = Join-Path $runtimeRoot "XiaoxCodexController.exe"
$testController = Join-Path $runtimeRoot "XiaoxCodexController.Test.exe"
$node = Join-Path $runtimeRoot "node.exe"
$sourceNode = Join-Path $testRoot "Source Node\node.exe"
$identityPath = Join-Path $stateDirectory "controller-identity.json"
$observation = Join-Path $testRoot "observation.json"
$failureLog = Join-Path $testRoot "controller-launcher-failure.log"
$fixtureSource = Join-Path $PSScriptRoot "native-hidden-controller-node-fixture.cs"
$compiler = Join-Path $env:SystemRoot "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$keys = @("XIAOX_CONTROLLER_FIXTURE", "XIAOX_CONTROLLER_FIXTURE_DIRECTORY", "XIAOX_CONTROLLER_OBSERVATION", "NODE_OPTIONS", "NODE_PATH")
$previous = @{}
foreach ($key in $keys) { $previous[$key] = [Environment]::GetEnvironmentVariable($key, "Process") }

function ConvertTo-TestArgumentLine {
    param([string[]]$Values)
    return (($Values | ForEach-Object { '"' + $_ + '"' }) -join " ")
}
function Read-PeSubsystem {
    param([string]$Path)
    $bytes = [IO.File]::ReadAllBytes($Path)
    $peOffset = [BitConverter]::ToInt32($bytes, 0x3c)
    Assert-Equal 0x00004550 ([BitConverter]::ToUInt32($bytes, $peOffset))
    $optionalHeader = $peOffset + 24
    Assert-Equal 0x20b ([BitConverter]::ToUInt16($bytes, $optionalHeader))
    return [BitConverter]::ToUInt16($bytes, $optionalHeader + 68)
}

function Set-ControllerIdentity {
    param([string]$Version = 2, [AllowNull()][string]$BoundNode)
    if ($Version -eq 2 -and -not $PSBoundParameters.ContainsKey("BoundNode")) {
        $BoundNode = $sourceNode
    }
    if ($Version -eq 1) { $BoundNode = $null }
    $identity = [ordered]@{
        schemaVersion = $Version
        taskName = "HeiGe Codex Skin Studio Controller"
        appIdentityToken = "native_controller-fixture"
    }
    if ($Version -eq 2) { $identity.nodePath = $BoundNode }
    [IO.File]::WriteAllText($identityPath, ($identity | ConvertTo-Json -Compress),
        (New-Object Text.UTF8Encoding($false)))
}

function Invoke-ControllerObservationFailure {
    param([string]$Name)
    Remove-Item -LiteralPath $failureLog, $observation -Force -ErrorAction SilentlyContinue
    $env:XIAOX_CONTROLLER_FIXTURE = "forward"
    $process = Start-Process -FilePath $testController -ArgumentList (ConvertTo-TestArgumentLine -Values $arguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
    Assert-True ($process.WaitForExit(15000))
    Assert-Equal 1 $process.ExitCode
    Assert-False (Test-Path -LiteralPath $observation)
    Assert-True (Test-Path -LiteralPath $failureLog)
}

try {
    New-Item -ItemType Directory -Path $runtimeRoot, $sourceRoot, $stateDirectory -Force | Out-Null
    & $compiler /nologo /langversion:5 /codepage:65001 /target:winexe /platform:x64 /optimize+ /utf8output `
        ("/out:" + $controller) (Join-Path $repositoryRoot "native\windows-manager\XiaoxCodexController.cs")
    if ($LASTEXITCODE -ne 0) { throw "Hidden controller compilation failed" }
    & $compiler /nologo /langversion:5 /codepage:65001 /target:winexe /platform:x64 /optimize+ /utf8output `
        /define:XIAOX_CONTROLLER_TEST ("/out:" + $testController) `
        (Join-Path $repositoryRoot "native\windows-manager\XiaoxCodexController.cs")
    if ($LASTEXITCODE -ne 0) { throw "Hidden controller test compilation failed" }
    Test-Case "scheduled controller entry uses the GUI subsystem" {
        Assert-Equal 2 (Read-PeSubsystem -Path $controller)
        Assert-Equal 2 (Read-PeSubsystem -Path $testController)
    }

    & $compiler /nologo /langversion:5 /codepage:65001 /target:exe /platform:x64 /optimize+ /utf8output ("/out:" + $node) $fixtureSource
    if ($LASTEXITCODE -ne 0) { throw "Node fixture compilation failed" }
    New-Item -ItemType Directory -Path (Split-Path $sourceNode -Parent) -Force | Out-Null
    Copy-Item -LiteralPath $node -Destination $sourceNode -Force
    [IO.File]::WriteAllText((Join-Path $sourceRoot "cli.mjs"), "// inert fixture; never executed")

    $arguments = @(
        "controller", "--background", "--platform", "windows", "--task-name", "HeiGe Codex Skin Studio Controller",
        "--state-directory", $stateDirectory, "--port", "9341"
    )
    $env:XIAOX_CONTROLLER_OBSERVATION = $observation
    $env:XIAOX_CONTROLLER_FIXTURE_DIRECTORY = $testRoot
    $env:NODE_OPTIONS = "--require foreign-module"
    $env:NODE_PATH = "C:\foreign-node-modules"

    Test-Case "production launcher ignores compile-time test hooks" {
        $env:XIAOX_CONTROLLER_FIXTURE = "exit"
        $process = Start-Process -FilePath $controller -ArgumentList (ConvertTo-TestArgumentLine -Values $arguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
        Assert-True ($process.WaitForExit(15000))
        Assert-Equal 0 $process.ExitCode
        $observed = [IO.File]::ReadAllText($observation) | ConvertFrom-Json
        Assert-Equal (@((Join-Path $sourceRoot "cli.mjs")) + $arguments) $observed.arguments
        Assert-False (Test-Path -LiteralPath $failureLog)
    }

    Test-Case "launcher forwards arguments and strips Node injection variables" {
        Remove-Item -LiteralPath $observation -Force -ErrorAction SilentlyContinue
        $env:XIAOX_CONTROLLER_FIXTURE = "forward"
        $process = Start-Process -FilePath $testController -ArgumentList (ConvertTo-TestArgumentLine -Values $arguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
        Assert-True ($process.WaitForExit(15000))
        Assert-Equal 0 $process.ExitCode
        $observed = [IO.File]::ReadAllText($observation) | ConvertFrom-Json
        Assert-Equal (@((Join-Path $sourceRoot "cli.mjs")) + $arguments) $observed.arguments
        Assert-Equal $null $observed.nodeOptions
        Assert-Equal $null $observed.nodePath
        Assert-False (Test-Path -LiteralPath $failureLog)
    }

    Test-Case "launcher preserves a nonzero runtime exit code" {
        Remove-Item -LiteralPath $observation -Force -ErrorAction SilentlyContinue
        $arguments[9] = "65535"
        $env:XIAOX_CONTROLLER_FIXTURE = "nonzero"
        $process = Start-Process -FilePath $testController -ArgumentList (ConvertTo-TestArgumentLine -Values $arguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
        Assert-True ($process.WaitForExit(15000))
        Assert-Equal 37 $process.ExitCode
        $observed = [IO.File]::ReadAllText($observation) | ConvertFrom-Json
        Assert-Equal (@((Join-Path $sourceRoot "cli.mjs")) + $arguments) $observed.arguments
        Assert-False (Test-Path -LiteralPath $failureLog)
        $arguments[9] = "9341"
    }

    Test-Case "source launcher uses the protected v2 Node binding when bundled Node is absent" {
        Move-Item -LiteralPath $node -Destination ($node + ".packaged")
        try {
            Set-ControllerIdentity
            Remove-Item -LiteralPath $observation, $failureLog -Force -ErrorAction SilentlyContinue
            $env:XIAOX_CONTROLLER_FIXTURE = "forward"
            $process = Start-Process -FilePath $testController -ArgumentList (ConvertTo-TestArgumentLine -Values $arguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
            Assert-True ($process.WaitForExit(15000))
            Assert-Equal 0 $process.ExitCode
            $observed = [IO.File]::ReadAllText($observation) | ConvertFrom-Json
            Assert-Equal (@((Join-Path $sourceRoot "cli.mjs")) + $arguments) $observed.arguments
            Assert-False (Test-Path -LiteralPath $failureLog)
        } finally {
            Move-Item -LiteralPath ($node + ".packaged") -Destination $node -Force
            Remove-Item -LiteralPath $identityPath -Force -ErrorAction SilentlyContinue
        }
    }

    Test-Case "source launcher rejects v1 identity without bundled Node" {
        Move-Item -LiteralPath $node -Destination ($node + ".packaged")
        try {
            Set-ControllerIdentity -Version 1
            Invoke-ControllerObservationFailure
        } finally {
            Move-Item -LiteralPath ($node + ".packaged") -Destination $node -Force
            Remove-Item -LiteralPath $identityPath -Force -ErrorAction SilentlyContinue
        }
    }

    Test-Case "source launcher rejects a Node binding containing extra arguments" {
        Move-Item -LiteralPath $node -Destination ($node + ".packaged")
        try {
            Set-ControllerIdentity -BoundNode ($sourceNode + " --inspect")
            Invoke-ControllerObservationFailure
        } finally {
            Move-Item -LiteralPath ($node + ".packaged") -Destination $node -Force
            Remove-Item -LiteralPath $identityPath -Force -ErrorAction SilentlyContinue
        }
    }

    Test-Case "source launcher rejects an unknown identity field" {
        Move-Item -LiteralPath $node -Destination ($node + ".packaged")
        try {
            Set-ControllerIdentity
            $identity = [IO.File]::ReadAllText($identityPath) | ConvertFrom-Json
            $identity | Add-Member -NotePropertyName nodeArgument -NotePropertyValue "--inspect"
            [IO.File]::WriteAllText($identityPath, ($identity | ConvertTo-Json -Compress))
            Invoke-ControllerObservationFailure
        } finally {
            Move-Item -LiteralPath ($node + ".packaged") -Destination $node -Force
            Remove-Item -LiteralPath $identityPath -Force -ErrorAction SilentlyContinue
        }
    }

    Test-Case "bundled Node takes precedence over a foreign identity binding" {
        Set-ControllerIdentity -BoundNode (Join-Path $testRoot "foreign-node.exe")
        Remove-Item -LiteralPath $observation, $failureLog -Force -ErrorAction SilentlyContinue
        $env:XIAOX_CONTROLLER_FIXTURE = "forward"
        $process = Start-Process -FilePath $controller -ArgumentList (ConvertTo-TestArgumentLine -Values $arguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
        Assert-True ($process.WaitForExit(15000))
        Assert-Equal 0 $process.ExitCode
        Assert-True (Test-Path -LiteralPath $observation)
        Assert-False (Test-Path -LiteralPath $failureLog)
        Remove-Item -LiteralPath $identityPath -Force -ErrorAction SilentlyContinue
    }

    Test-Case "ephemeral launcher starts hidden Node and returns without waiting" {
        Remove-Item -LiteralPath $observation, ($observation + ".pid") -Force
        $env:XIAOX_CONTROLLER_FIXTURE = "wait"
        $ephemeralArguments = @("controller", "--ephemeral", "--port", "9341", "--app", "workbuddy", "--once")
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $process = Start-Process -FilePath $testController -ArgumentList (ConvertTo-TestArgumentLine -Values $ephemeralArguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
        Assert-True ($process.WaitForExit(15000))
        $timer.Stop()
        Assert-Equal 0 $process.ExitCode
        Assert-True ($timer.ElapsedMilliseconds -lt 4000)
        Assert-False (Test-Path -LiteralPath $failureLog)
        $deadline = [datetime]::UtcNow.AddSeconds(10)
        do {
            $childPid = if (Test-Path -LiteralPath ($observation + ".pid")) { [int][IO.File]::ReadAllText($observation + ".pid") } else { 0 }
            if ($childPid -gt 0) { break }
            Start-Sleep -Milliseconds 100
        } while ([datetime]::UtcNow -lt $deadline)
        Assert-True ($childPid -gt 0)
        $observed = [IO.File]::ReadAllText($observation) | ConvertFrom-Json
        Assert-Equal (@((Join-Path $sourceRoot "cli.mjs")) + $ephemeralArguments) $observed.arguments


        $deadline = [datetime]::UtcNow.AddSeconds(10)
        do {
            $child = @(Get-CimInstance Win32_Process -Filter ("ProcessId = " + $childPid) -ErrorAction SilentlyContinue)
            if ($child.Count -eq 0) { break }
            Start-Sleep -Milliseconds 100
        } while ([datetime]::UtcNow -lt $deadline)
        Assert-Equal 0 @($child).Count
    }
    Test-Case "ephemeral launcher rejects parameters outside its fixed whitelist" {

        Remove-Item -LiteralPath $failureLog, $observation -Force -ErrorAction SilentlyContinue
        $env:XIAOX_CONTROLLER_FIXTURE_DIRECTORY = $testRoot
        $env:XIAOX_CONTROLLER_FIXTURE = "invalid"
        $foreignArguments = @("controller", "--ephemeral", "--port", "9341", "--app", "foreign")
        $process = Start-Process -FilePath $testController -ArgumentList (ConvertTo-TestArgumentLine -Values $foreignArguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
        Assert-True ($process.WaitForExit(15000))
        Assert-Equal 1 $process.ExitCode
        Assert-True (Test-Path -LiteralPath $failureLog)
    }
    Test-Case "invalid arguments are rejected" {
        Remove-Item -LiteralPath $failureLog -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $observation -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $observation -Force -ErrorAction SilentlyContinue
        $env:XIAOX_CONTROLLER_FIXTURE = "invalid"
        $invalidArguments = @("controller", "--background", "foreign")
        $process = Start-Process -FilePath $testController -ArgumentList (ConvertTo-TestArgumentLine -Values $invalidArguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
        Assert-True ($process.WaitForExit(15000))
        Assert-Equal 1 $process.ExitCode
        Assert-False (Test-Path -LiteralPath $observation)
        Assert-True (Test-Path -LiteralPath $failureLog)
        Assert-Match ([regex]::Escape([string][char]0x540e + [char]0x53f0 + [char]0x63a7 + [char]0x5236 + [char]0x5668 + [char]0x53c2 + [char]0x6570 + [char]0x65e0 + [char]0x6548)) ([IO.File]::ReadAllText($failureLog))
    }
    Test-Case "launcher waits for its child before returning" {
        Remove-Item -LiteralPath $failureLog, $observation, ($observation + ".pid") -Force -ErrorAction SilentlyContinue
        $env:XIAOX_CONTROLLER_FIXTURE_DIRECTORY = $testRoot
        $env:XIAOX_CONTROLLER_FIXTURE = "wait"
        $arguments[9] = "65535"
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $process = Start-Process -FilePath $testController -ArgumentList (ConvertTo-TestArgumentLine -Values $arguments) -WorkingDirectory $temporaryParent -WindowStyle Hidden -PassThru
        $observationDeadline = [datetime]::UtcNow.AddSeconds(3)
        while (-not (Test-Path -LiteralPath ($observation + ".pid")) -and [datetime]::UtcNow -lt $observationDeadline) {
            Start-Sleep -Milliseconds 50
        }
        Assert-False $process.HasExited
        Assert-True ($process.WaitForExit(15000))
        $timer.Stop()
        Assert-True ($timer.ElapsedMilliseconds -ge 2000)
        Assert-Equal 37 $process.ExitCode
        $observed = [IO.File]::ReadAllText($observation) | ConvertFrom-Json
        Assert-Equal (@((Join-Path $sourceRoot "cli.mjs")) + $arguments) $observed.arguments
        Assert-False (Test-Path -LiteralPath $failureLog)
    }
    } finally {
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], "Process") }
    if ((Split-Path $testRoot -Parent) -ceq $temporaryParent) {
        Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
Complete-TestRun
