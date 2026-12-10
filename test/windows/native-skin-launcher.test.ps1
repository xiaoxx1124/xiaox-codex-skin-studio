$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "TestHelpers.ps1")

$repositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$sourcePath = Join-Path $repositoryRoot "native\windows-manager\CodexSkinLauncher.cs"
$temporaryParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$testRoot = [IO.Path]::GetFullPath((Join-Path $temporaryParent ("Xiaox native launcher 中文 " + [guid]::NewGuid().ToString("N"))))
if ((Split-Path $testRoot -Parent) -cne $temporaryParent) { throw "Unsafe native launcher test directory" }
$payloadRoot = Join-Path $testRoot "payload 中文"
$runtimeRoot = Join-Path $payloadRoot "runtime"
$entryPath = Join-Path $payloadRoot "scripts\windows\open-codex.ps1"
$applyEntryPath = Join-Path $payloadRoot "scripts\windows\apply.ps1"
$launcherPath = Join-Path $runtimeRoot "XiaoxCodexLauncher.exe"
$productionLauncherPath = Join-Path $runtimeRoot "XiaoxCodexProductionLauncher.exe"
$fixtureSourcePath = Join-Path $testRoot "NativeSkinLauncherFixture.cs"
$foreignWorkingDirectory = Join-Path $testRoot "unrelated cwd 中文"
$testAppData = Join-Path $testRoot "NativeAppData"
$compiler = Join-Path $env:SystemRoot "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    $compiler = Join-Path $env:SystemRoot "Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
foreach ($directory in @($runtimeRoot, (Split-Path $entryPath -Parent), $foreignWorkingDirectory)) {
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
}

# The production helper executes this fixture instead of a client flow. It only
# records its own environment and exits. No user files, links or tasks are used.
$fixtureEntry = @'
$ErrorActionPreference = "Stop"
$observed = [pscustomobject][ordered]@{
    scriptPath = $PSCommandPath
    root = (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent)
    workingDirectory = (Get-Location).ProviderPath
    processWorkingDirectory = [Environment]::CurrentDirectory
    product = $env:HEIGE_SKIN_APP
    noRestart = $env:HEIGE_SKIN_NO_RESTART
    noPause = $env:HEIGE_NO_PAUSE
    pauseHint = $env:HEIGE_SHOW_PAUSE_HINT
    nodeOptions = $env:NODE_OPTIONS
    nodePath = $env:NODE_PATH
    psModulePath = [Environment]::GetEnvironmentVariable("PSModulePath", "Process")
    appIdentity = $env:HEIGE_WINDOWS_APP_IDENTITY
    arguments = @($args)
    powerShellPath = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
}
[IO.File]::WriteAllText($env:HEIGE_NATIVE_LAUNCHER_TEST_REPORT,
    ($observed | ConvertTo-Json -Depth 5 -Compress), (New-Object Text.UTF8Encoding($false)))
if ($env:HEIGE_NATIVE_LAUNCHER_TEST_EXIT) { exit ([int]$env:HEIGE_NATIVE_LAUNCHER_TEST_EXIT) }
exit 0
'@
[IO.File]::WriteAllText($entryPath, $fixtureEntry, (New-Object Text.UTF8Encoding($false)))
[IO.File]::WriteAllText($applyEntryPath, $fixtureEntry, (New-Object Text.UTF8Encoding($false)))

$fixtureSource = @'
using System;

namespace HeiGe.WindowsManager
{
    internal static class NativeSkinLauncherFixture
    {
        [STAThread]
        private static int Main(string[] args)
        {
            return CodexSkinLauncher.Main(args);
        }
    }
}
'@
[IO.File]::WriteAllText($fixtureSourcePath, $fixtureSource, (New-Object Text.UTF8Encoding($false)))

function Invoke-IsolatedNativeLauncher {
    param(
        [string]$Arguments = "",
        [switch]$Apply,
        [int]$ChildExitCode = 0,
        [Nullable[int]]$TimeoutMs = $null,
        [switch]$HangWithChild,
        [switch]$ProductionEntry
    )
    $reportPath = Join-Path $testRoot ("observation-" + [guid]::NewGuid().ToString("N") + ".json")
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = if ($ProductionEntry) { $productionLauncherPath } else { $launcherPath }
    $info.Arguments = if ($Apply) {
        if ($Arguments) { throw "Apply fixture mode uses a fixed argument only" }
        "--apply"
    } else {
        $Arguments
    }
    $info.WorkingDirectory = $foreignWorkingDirectory
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $info.RedirectStandardError = $true
    $info.RedirectStandardOutput = $true
    $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    $info.EnvironmentVariables["APPDATA"] = $testAppData
    $info.EnvironmentVariables["HEIGE_NATIVE_LAUNCHER_TEST_REPORT"] = $reportPath
    $info.EnvironmentVariables["HEIGE_NATIVE_LAUNCHER_TEST_EXIT"] = [string]$ChildExitCode
    $resultRootPidPath = if ($HangWithChild) {
        Join-Path $testRoot ("hung-fixture-root-" + [guid]::NewGuid().ToString("N") + ".pid")
    } else { "" }
    $resultChildPidPath = if ($HangWithChild) {
        Join-Path $testRoot ("hung-fixture-child-" + [guid]::NewGuid().ToString("N") + ".pid")
    } else { "" }
    if ($null -ne $TimeoutMs) {
        $info.EnvironmentVariables["HEIGE_XIAOX_LAUNCHER_TIMEOUT_MS"] = [string]$TimeoutMs
    }
    if ($HangWithChild) {
        $info.EnvironmentVariables["HEIGE_NATIVE_LAUNCHER_TEST_ROOT_PID"] = $resultRootPidPath
        $info.EnvironmentVariables["HEIGE_NATIVE_LAUNCHER_TEST_CHILD_PID"] = $resultChildPidPath
    }
    $info.EnvironmentVariables["HEIGE_SKIN_APP"] = "workbuddy"
    $info.EnvironmentVariables["HEIGE_SKIN_NO_RESTART"] = "0"
    $info.EnvironmentVariables["HEIGE_NO_PAUSE"] = "0"
    $info.EnvironmentVariables["HEIGE_SHOW_PAUSE_HINT"] = "1"
    $info.EnvironmentVariables["HEIGE_WINDOWS_APP_IDENTITY"] = "stale-foreign-app-identity"
    $info.EnvironmentVariables["NODE_OPTIONS"] = "--require=hostile-node-option-marker"
    $info.EnvironmentVariables["NODE_PATH"] = "hostile-node-search-path-marker"
    $info.EnvironmentVariables["PSModulePath"] = "C:\hostile-powershell7-modules"
    $info.EnvironmentVariables["PATH"] = $foreignWorkingDirectory
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $info
    try {
        Assert-True $process.Start()
        $standardError = $process.StandardError.ReadToEndAsync()
        $standardOutput = $process.StandardOutput.ReadToEndAsync()
        if (-not $process.WaitForExit(30000)) {
            # This handle belongs solely to our temporary fixture executable.
            & (Join-Path $env:SystemRoot "System32\taskkill.exe") /PID ([string]$process.Id) /T /F 2>$null | Out-Null
            throw "Isolated native launcher did not finish within thirty seconds"
        }
        $result = [pscustomobject]@{ ExitCode = $process.ExitCode; ReportPath = $reportPath; RootPidPath = $resultRootPidPath; ChildPidPath = $resultChildPidPath; Report = $null
            StandardError = $standardError.GetAwaiter().GetResult(); StandardOutput = $standardOutput.GetAwaiter().GetResult() }
        if (Test-Path -LiteralPath $reportPath -PathType Leaf) {
            $result.Report = [IO.File]::ReadAllText($reportPath) | ConvertFrom-Json
        }
        return $result
    } finally {
        $process.Dispose()
    }
}

try {
    Test-Case "real native skin launcher compiles as a Windows GUI executable" {
        Assert-True (Test-Path -LiteralPath $sourcePath -PathType Leaf)
        Assert-True (Test-Path -LiteralPath $compiler -PathType Leaf)
        $compilerOutput = @(& $compiler /nologo /target:winexe /platform:x64 /reference:System.Windows.Forms.dll `
            "/main:HeiGe.WindowsManager.NativeSkinLauncherFixture" ("/out:" + $launcherPath) `
            $sourcePath $fixtureSourcePath 2>&1)
        Assert-Equal 0 $LASTEXITCODE ("Native helper compilation failed: " + ($compilerOutput -join "`n"))
        $productionCompilerOutput = @(& $compiler /nologo /target:winexe /platform:x64 `
            /reference:System.Windows.Forms.dll ("/out:" + $productionLauncherPath) $sourcePath 2>&1)
        Assert-Equal 0 $LASTEXITCODE ("Production helper compilation failed: " + ($productionCompilerOutput -join "`n"))
        $bytes = [IO.File]::ReadAllBytes($launcherPath)
        Assert-True ($bytes.Length -gt 1024)
        $peOffset = [BitConverter]::ToInt32($bytes, 0x3c)
        Assert-Equal 2 ([BitConverter]::ToUInt16($bytes, $peOffset + 24 + 68)) "Helper must use the Windows GUI subsystem"
        $source = [IO.File]::ReadAllText($sourcePath)
        Assert-False ($source -match 'MessageBox|Windows\.Forms')
        Assert-Match 'launcher-failure\.log' $source
        Assert-Match 'NativeSkinLauncherFixture' $source
        Assert-False ($source -match 'taskkill|/PID\b') "Production launcher must not invoke a process-tree killer"
        Assert-Match 'process\.Kill\(\)' $source
    }

    Test-Case "real native launcher resolves payload root from its executable and overrides a foreign working directory" {
        $script:ValidNativeLaunch = Invoke-IsolatedNativeLauncher
        Assert-Equal 0 $script:ValidNativeLaunch.ExitCode
        Assert-True ($null -ne $script:ValidNativeLaunch.Report)
        $observed = $script:ValidNativeLaunch.Report
        Assert-Equal $payloadRoot $observed.root
        Assert-Equal $payloadRoot $observed.workingDirectory
        Assert-Equal $payloadRoot $observed.processWorkingDirectory
        Assert-Equal $entryPath $observed.scriptPath
        Assert-Equal 0 @($observed.arguments).Count
    }

    Test-Case "real native launcher binds Codex no-restart and clears inherited Node and app overrides" {
        $observed = $script:ValidNativeLaunch.Report
        Assert-True ($null -ne $observed)
        Assert-Equal "codex" $observed.product
        Assert-Equal "1" $observed.noRestart
        Assert-True ([string]::IsNullOrEmpty($observed.nodeOptions))
        Assert-True ([string]::IsNullOrEmpty($observed.nodePath))
        Assert-True ([string]::IsNullOrEmpty($observed.appIdentity))
    }

    Test-Case "real native launcher invokes system PowerShell despite a foreign PATH" {
        $observed = $script:ValidNativeLaunch.Report
        Assert-True ($null -ne $observed)
        $trustedPowerShell = Join-Path ([Environment]::GetFolderPath("Windows")) "System32\WindowsPowerShell\v1.0\powershell.exe"
        Assert-Equal $trustedPowerShell $observed.powerShellPath
    }

    Test-Case "real native launcher repairs a PowerShell 7 module path for Windows PowerShell" {
        $observed = $script:ValidNativeLaunch.Report
        Assert-True ($null -ne $observed)
        $expectedModules = Join-Path ([Environment]::GetFolderPath("Windows")) "System32\WindowsPowerShell\v1.0\Modules"
        $modulePaths = @([string]$observed.psModulePath -split ';')
        Assert-True ($modulePaths -contains $expectedModules)
        Assert-True ($modulePaths -contains "C:\hostile-powershell7-modules")
    }

    Test-Case "real native launcher accepts only the fixed hidden apply mode" {
        $result = Invoke-IsolatedNativeLauncher -Apply -ChildExitCode 23
        Assert-Equal 23 $result.ExitCode
        Assert-True ($null -ne $result.Report)
        $observed = $result.Report
        Assert-Equal $applyEntryPath $observed.scriptPath
        Assert-Equal $payloadRoot $observed.workingDirectory
        Assert-Equal $payloadRoot $observed.processWorkingDirectory
        Assert-Equal "codex" $observed.product
        Assert-Equal "1" $observed.noRestart
        Assert-Equal "1" $observed.noPause
        Assert-True ([string]::IsNullOrEmpty($observed.pauseHint))
        Assert-True ([string]::IsNullOrEmpty($observed.nodeOptions))
        Assert-True ([string]::IsNullOrEmpty($observed.nodePath))
        Assert-True ([string]::IsNullOrEmpty($observed.appIdentity))
    }

    Test-Case "production native launcher accepts apply mode without the test timeout override" {
        $result = Invoke-IsolatedNativeLauncher -Apply -ProductionEntry
        Assert-Equal 0 $result.ExitCode
        Assert-True ($null -ne $result.Report)
        Assert-Equal $applyEntryPath $result.Report.scriptPath
        Assert-Equal "1" $result.Report.noPause
        Assert-True ([string]::IsNullOrEmpty($result.Report.pauseHint))
    }

    foreach ($arguments in @("--app workbuddy", '--root "C:\not-a-payload"', '--command "client-launch-is-forbidden"')) {
        Test-Case ("real native launcher rejects arbitrary arguments before executing its client entry: " + $arguments) {
            $result = Invoke-IsolatedNativeLauncher -Arguments $arguments
            Assert-Equal 64 $result.ExitCode
            Assert-False (Test-Path -LiteralPath $result.ReportPath)
        }
    }

    Test-Case "real native launcher rejects any extra arguments in apply mode" {
        foreach ($arguments in @("--apply --app workbuddy", "--apply client-launch", "--Apply")) {
            $result = Invoke-IsolatedNativeLauncher -Arguments $arguments
            Assert-Equal 64 $result.ExitCode
            Assert-False (Test-Path -LiteralPath $result.ReportPath)
        }
    }

    Test-Case "real native launcher preserves the skin entrypoint failure code" {
        $result = Invoke-IsolatedNativeLauncher -ChildExitCode 23
        Assert-Equal 23 $result.ExitCode
        Assert-True ($null -ne $result.Report)
    }

    Test-Case "production native launcher completes normally without the test timeout override" {
        $result = Invoke-IsolatedNativeLauncher -ProductionEntry
        Assert-Equal 0 $result.ExitCode
        Assert-True ($null -ne $result.Report)
    }

    Test-Case "production native launcher rejects the test-only timeout override" {
        $result = Invoke-IsolatedNativeLauncher -ProductionEntry -TimeoutMs 200
        Assert-Equal 1 $result.ExitCode
        Assert-False (Test-Path -LiteralPath $result.ReportPath)
        $failureLog = Join-Path $testAppData "HeiGeCodexSkinStudio\launcher-failure.log"
        Assert-True (Test-Path -LiteralPath $failureLog -PathType Leaf)
        $logText = [IO.File]::ReadAllText($failureLog, [Text.Encoding]::UTF8)
        Assert-True ($logText.Contains("HEIGE_XIAOX_LAUNCHER_TIMEOUT_MS")) $logText
        Assert-True ($logText.Contains("NativeSkinLauncherFixture")) $logText
    }

    Test-Case "fixture native launcher rejects an out-of-range timeout override" {
        $result = Invoke-IsolatedNativeLauncher -TimeoutMs 199
        Assert-Equal 1 $result.ExitCode
        Assert-False (Test-Path -LiteralPath $result.ReportPath)
        $failureLog = Join-Path $testAppData "HeiGeCodexSkinStudio\launcher-failure.log"
        Assert-True (Test-Path -LiteralPath $failureLog -PathType Leaf)
        $logText = [IO.File]::ReadAllText($failureLog, [Text.Encoding]::UTF8)
        Assert-True ($logText.Contains("200")) $logText
        Assert-True ($logText.Contains("300000")) $logText
    }

    Test-Case "fixture native launcher times out only its owned PowerShell root and leaves descendants to Windows" {
        $savedEntry = Join-Path $testRoot "saved-open-codex-timeout.ps1"
        Move-Item -LiteralPath $entryPath -Destination $savedEntry
        $result = $null
        try {
            $hungEntry = @'
$ErrorActionPreference = "Stop"
$powerShell = Join-Path $PSHOME "powershell.exe"
[IO.File]::WriteAllText($env:HEIGE_NATIVE_LAUNCHER_TEST_ROOT_PID, [string]$PID)
$child = Start-Process -FilePath $powerShell -ArgumentList @(
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 300"
) -WindowStyle Hidden -PassThru
[IO.File]::WriteAllText($env:HEIGE_NATIVE_LAUNCHER_TEST_CHILD_PID, [string]$child.Id)
Start-Sleep -Seconds 300
'@
            [IO.File]::WriteAllText($entryPath, $hungEntry, (New-Object Text.UTF8Encoding($false)))
            $result = Invoke-IsolatedNativeLauncher -TimeoutMs 3000 -HangWithChild
            if ($null -eq $result) { throw "Timed-out launcher did not return a result" }
            Assert-Equal 124 $result.ExitCode
            Assert-False (Test-Path -LiteralPath $result.ReportPath)
            Assert-True (Test-Path -LiteralPath $result.RootPidPath -PathType Leaf)
            $rootPid = [int]([IO.File]::ReadAllText($result.RootPidPath))
            Assert-True ($rootPid -gt 0)
            Assert-False ($null -ne (Get-Process -Id $rootPid -ErrorAction SilentlyContinue))
            Assert-True (Test-Path -LiteralPath $result.ChildPidPath -PathType Leaf)
            $childPid = [int]([IO.File]::ReadAllText($result.ChildPidPath))
            Assert-True ($childPid -gt 0)
            Assert-True ($null -ne (Get-Process -Id $childPid -ErrorAction SilentlyContinue)) `
                "Descendants must survive root-only cleanup so no Codex or WorkBuddy can be killed by /T"
            $failureLog = Join-Path $testAppData "HeiGeCodexSkinStudio\launcher-failure.log"
            Assert-True (Test-Path -LiteralPath $failureLog -PathType Leaf)
            $logText = [IO.File]::ReadAllText($failureLog, [Text.Encoding]::UTF8)
            Assert-True ($logText.Contains("timeout")) "Timeout failure log should identify the timeout: $logText"
            Assert-True ($logText.Contains("3000")) "Timeout failure log should preserve the configured boundary: $logText"
            Assert-True ($logText.Contains([string]([char]0x6839) + ([char]0x8FDB) + ([char]0x7A0B))) `
                "Timeout failure log should describe root-only cleanup: $logText"
            Assert-True ($logText.Contains("Codex / WorkBuddy")) `
                "Timeout failure log should document the protected clients: $logText"
            $survivingChild = Get-Process -Id $childPid -ErrorAction Stop
            $survivingChild.Kill()
            Assert-True ($survivingChild.WaitForExit(5000))
            [IO.File]::Delete($entryPath)
            Move-Item -LiteralPath $savedEntry -Destination $entryPath
            $savedEntry = $null
        } finally {
            if ($savedEntry -and (Test-Path -LiteralPath $savedEntry)) { Move-Item -LiteralPath $savedEntry -Destination $entryPath }
            if (Test-Path -LiteralPath $result.ChildPidPath -PathType Leaf) {
                $remainingChildPid = 0
                if ([int]::TryParse([IO.File]::ReadAllText($result.ChildPidPath), [ref]$remainingChildPid) -and $remainingChildPid -gt 0) {
                    $remainingChild = Get-Process -Id $remainingChildPid -ErrorAction SilentlyContinue
                    if ($null -ne $remainingChild) {
                        $remainingChild.Kill()
                        $null = $remainingChild.WaitForExit(5000)
                    }
                }
            }
        }
    }

    Test-Case "real native launcher records setup failures without a modal alert" {
        $savedEntry = Join-Path $testRoot "saved-open-codex.ps1"
        Move-Item -LiteralPath $entryPath -Destination $savedEntry
        try {
            $result = Invoke-IsolatedNativeLauncher
            Assert-Equal 1 $result.ExitCode
            Assert-True ($result.StandardError.Contains("Codex")) "Native stderr should identify the Codex skin launcher"
            Assert-False (Test-Path -LiteralPath $result.ReportPath)
            $failureLog = Join-Path $testAppData "HeiGeCodexSkinStudio\launcher-failure.log"
            Assert-True (Test-Path -LiteralPath $failureLog)
            $logText = [IO.File]::ReadAllText($failureLog, [Text.Encoding]::UTF8)
            Assert-True ($logText.Contains("XiaoxCodexLauncher.exe")) "Failure log should preserve the launcher source: $logText"
        } finally { Move-Item -LiteralPath $savedEntry -Destination $entryPath }
    }
} finally {
    if ((Split-Path ([IO.Path]::GetFullPath($testRoot)) -Parent) -cne $temporaryParent) { throw "Unsafe native launcher test cleanup target" }
    Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Complete-TestRun
