$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "TestHelpers.ps1")

$repositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$temporaryParent = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\')
$testRoot = Join-Path $temporaryParent ("HeiGe Controller Safety " + [guid]::NewGuid().ToString("N"))
$testRoot = [System.IO.Path]::GetFullPath($testRoot)
if ((Split-Path $testRoot -Parent) -cne $temporaryParent) { throw "Unsafe isolated test directory" }
$windowsRoot = Join-Path $testRoot "scripts\windows"
$libraryRoot = Join-Path $windowsRoot "lib"
$controllerPath = Join-Path $windowsRoot "controller.ps1"
New-Item -ItemType Directory -Path $libraryRoot -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $testRoot "src") -Force | Out-Null
$runtimeRoot = Join-Path $testRoot "runtime"
$packagedNode = Join-Path $runtimeRoot "node.exe"
$packagedLauncher = Join-Path $runtimeRoot "XiaoxCodexLauncher.exe"
New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
[System.IO.File]::WriteAllText($packagedNode, "inert fixture; never executed")
[System.IO.File]::WriteAllText($packagedLauncher, "inert fixture; never executed")
Copy-Item -LiteralPath (Join-Path $repositoryRoot "scripts\windows\controller.ps1") -Destination $controllerPath
Copy-Item -LiteralPath (Join-Path $repositoryRoot "scripts\windows\lib\common.ps1") -Destination (Join-Path $libraryRoot "common-real.ps1")
Copy-Item -LiteralPath (Join-Path $repositoryRoot "scripts\windows\lib\powershell-modules.ps1") -Destination (Join-Path $libraryRoot "powershell-modules.ps1")
[System.IO.File]::WriteAllText((Join-Path $testRoot "src\cli.mjs"), "// isolated test; never executed")

# Run the real controller and runtime resolver with inert process/task providers.
# The packaged executable is never run; only its version reader is a fixture.
# This creates no scheduled task and never touches a real Codex process.
$inertCommon = @'
. (Join-Path $PSScriptRoot "common-real.ps1")
$script:RealGetNodeRuntime = ${function:Get-NodeRuntime}
function Test-HeiGeTestTaskName { param($TaskName) return $false }
function Assert-HeiGeTaskScope { param($TaskName, [switch]$TestMode) }
function Resolve-HeiGeScopedStateDirectory { param($StateDirectory, [switch]$TestMode) return $StateDirectory }
function Protect-HeiGeStateDirectory { param($Path) }
function Resolve-HeiGeBoundCodexApp { param($IdentityToken) return [pscustomobject]@{ Kind = "InertTest" } }
function Get-NodeRuntime {
    param($App)
    & $script:RealGetNodeRuntime -App $App -VersionReader { param($Path) "v22.20.0" } `
        -SystemNodeProvider { throw "packaged controller must not discover a system Node" }
}
function Invoke-HeiGeNodeControllerProcess {
    param($NodePath, $CliPath, $TaskName, $Port, $StateDirectory, $AppIdentityToken)
    [System.IO.File]::WriteAllText($env:HEIGE_CONTROLLER_TEST_REPORT,
        (ConvertTo-Json -Compress -InputObject ([pscustomobject]@{
            noRestart = [Environment]::GetEnvironmentVariable("HEIGE_SKIN_NO_RESTART", "Process")
            inherited = $env:HEIGE_CONTROLLER_TEST_INHERITED
            cliPath = $CliPath
            nodePath = $NodePath
        })))
    return [pscustomobject]@{ action = "unregister" }
}
function Unregister-HeiGeScheduledTask {
    param($TaskName, $StateDirectory, [switch]$TestMode, [switch]$PreserveHandshake)
    return [pscustomobject]@{ Removed = $true }
}
'@
[System.IO.File]::WriteAllText((Join-Path $libraryRoot "common.ps1"), $inertCommon)
[System.IO.File]::WriteAllText((Join-Path $libraryRoot "scheduled-task.ps1"), "# isolated scheduled-task library")
$powerShellPath = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$environmentKeys = @("HEIGE_SKIN_NO_RESTART", "HEIGE_WINDOWS_APP_IDENTITY", "HEIGE_CONTROLLER_TEST_REPORT", "HEIGE_CONTROLLER_TEST_INHERITED")
$priorEnvironment = @{}
foreach ($key in $environmentKeys) { $priorEnvironment[$key] = [Environment]::GetEnvironmentVariable($key, "Process") }

try {
    foreach ($scenario in @(
        @{ Value = ""; Action = "run" },
        @{ Value = "0"; Action = "run" },
        @{ Value = "1"; Action = "run" },
        @{ Value = "0"; Action = "RUN" }
    )) {
        $inheritedValue = $scenario.Value
        Test-Case ("Scheduled controller " + $scenario.Action + " enforces no-restart with inherited value '<" + $inheritedValue + ">'") {
            $reportPath = Join-Path $testRoot ("observation-" + [guid]::NewGuid().ToString("N") + ".json")
            [Environment]::SetEnvironmentVariable("HEIGE_SKIN_NO_RESTART", $inheritedValue, "Process")
            $env:HEIGE_CONTROLLER_TEST_INHERITED = $inheritedValue
            $env:HEIGE_WINDOWS_APP_IDENTITY = "inert-safety-test"
            $env:HEIGE_CONTROLLER_TEST_REPORT = $reportPath
            $info = New-Object System.Diagnostics.ProcessStartInfo
            $info.FileName = $powerShellPath
            $info.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $controllerPath + '" -Action ' + $scenario.Action + ' -StateDirectory "' + $testRoot + '" -AppIdentityToken inert-safety-test'
            $info.UseShellExecute = $false
            $info.CreateNoWindow = $true
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            $child = New-Object System.Diagnostics.Process
            $child.StartInfo = $info
            try {
                Assert-True $child.Start()
                $stdout = $child.StandardOutput.ReadToEnd()
                $stderr = $child.StandardError.ReadToEnd()
                $child.WaitForExit()
                Assert-Equal 0 $child.ExitCode ("Inert controller failed: " + $stdout + $stderr)
            } finally {
                $child.Dispose()
            }
            $observed = [System.IO.File]::ReadAllText($reportPath) | ConvertFrom-Json
            Assert-Equal "1" $observed.noRestart
            Assert-Equal (Join-Path $testRoot "src\cli.mjs") $observed.cliPath
            Assert-Equal $packagedNode $observed.nodePath
        }
    }

    # Exercise failure and source-installation paths in the actual resolver,
    # with the same on-disk layout used by the child controller above.
    . (Join-Path $libraryRoot "common-real.ps1")
    $fixtureApp = [pscustomobject]@{ Kind = "StoreAumid" }
    Test-Case "a packaged runtime below the minimum never falls back to PATH" {
        Assert-Throws {
            Get-NodeRuntime -App $fixtureApp -VersionReader { param($Path) "v20.1.0" } `
                -SystemNodeProvider { throw "unexpected system Node lookup" }
        } "Node.js"
    }
    Test-Case "an unreadable packaged runtime never falls back to PATH" {
        Assert-Throws {
            Get-NodeRuntime -App $fixtureApp -VersionReader { throw "inert version read failure" } `
                -SystemNodeProvider { throw "unexpected system Node lookup" }
        } "Node.js"
    }
    Test-Case "an incomplete packaged runtime never falls back to PATH" {
        Remove-Item -LiteralPath $packagedNode -Force
        Assert-Throws {
            Get-NodeRuntime -App $fixtureApp -VersionReader { param($Path) "v22.20.0" } `
                -SystemNodeProvider { throw "unexpected system Node lookup" }
        } "node.exe"
    }
    Test-Case "a source installation without a packaged runtime retains system compatibility" {
        Remove-Item -LiteralPath $packagedLauncher -Force
        $systemNode = Join-Path $testRoot "source-system-node.exe"
        [System.IO.File]::WriteAllText($systemNode, "inert fixture; never executed")
        $runtime = Get-NodeRuntime -App $fixtureApp -VersionReader { param($Path) "v22.20.0" } `
            -SystemNodeProvider { $systemNode }
        Assert-Equal $systemNode $runtime.Path
        Assert-Equal "System" $runtime.Source
    }
    Test-Case "a packaged runtime refuses a reparse point in the runtime directory" {
        $runtimeTarget = Join-Path $testRoot "runtime-target"
        New-Item -ItemType Directory -Path $runtimeTarget | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $runtimeTarget "node.exe"), "inert fixture; never executed")
        Remove-Item -LiteralPath $runtimeRoot -Force
        New-Item -ItemType Junction -Path $runtimeRoot -Target $runtimeTarget | Out-Null
        try {
            Assert-Throws {
                Get-NodeRuntime -App $fixtureApp -VersionReader { param($Path) "v22.20.0" } `
                    -SystemNodeProvider { throw "unexpected system Node lookup" }
            } "reparse point"
        } finally {
            # PowerShell 5.1 prompts before removing a populated junction even
            # with -Force. Non-recursive Directory.Delete removes only the link.
            [System.IO.Directory]::Delete($runtimeRoot)
        }
        New-Item -ItemType Directory -Path $runtimeRoot | Out-Null
        [System.IO.File]::WriteAllText($packagedNode, "inert fixture; never executed")
    }
    Test-Case "a packaged runtime refuses a reparse point above its defining library" {
        $linkedRoot = $testRoot + "-linked"
        if ((Split-Path ([System.IO.Path]::GetFullPath($linkedRoot)) -Parent) -cne $temporaryParent) { throw "Unsafe junction fixture" }
        New-Item -ItemType Junction -Path $linkedRoot -Target $testRoot | Out-Null
        try {
            . (Join-Path $linkedRoot "scripts\windows\lib\common-real.ps1")
            Assert-Throws {
                Get-NodeRuntime -App $fixtureApp -VersionReader { param($Path) "v22.20.0" } `
                    -SystemNodeProvider { throw "unexpected system Node lookup" }
            } "reparse point"
        } finally {
            [System.IO.Directory]::Delete($linkedRoot)
            . (Join-Path $libraryRoot "common-real.ps1")
        }
    }
} finally {
    foreach ($key in $environmentKeys) { [Environment]::SetEnvironmentVariable($key, $priorEnvironment[$key], "Process") }
    if ((Split-Path ([System.IO.Path]::GetFullPath($testRoot)) -Parent) -cne $temporaryParent) { throw "Unsafe test cleanup target" }
    Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Complete-TestRun
