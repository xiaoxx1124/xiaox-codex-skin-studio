$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
. (Join-Path $PSScriptRoot "TestHelpers.ps1")
$script:TestDiagnostics = New-Object System.Collections.Generic.List[string]
$script:TestDiagnosticLength = 0
function Write-TestProgress {
    param([AllowNull()][object]$Message)
    $script:TestDiagnostics.Add([string]$Message) | Out-Null
    $script:TestDiagnosticLength += ([string]$Message).Length
}
$script:WriteHostOriginal = Get-Command Write-Host
$script:TestDiagnosticLength = 0

$repositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
. (Join-Path $repositoryRoot "scripts\windows\lib\common.ps1")
$script:CommonPath = Join-Path $repositoryRoot "scripts\windows\lib\common.ps1"
$temporaryParent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$testRoot = [IO.Path]::GetFullPath((Join-Path $temporaryParent ("Xiaox skin CLI 中文 " + [guid]::NewGuid().ToString("N"))))
if ((Split-Path $testRoot -Parent) -cne $temporaryParent) { throw "Unsafe skin CLI test directory" }
New-Item -ItemType Directory -Path $testRoot -Force | Out-Null
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$fixturePath = Join-Path $testRoot "fixture-chinese.mjs"

$fixture = @'
import { writeFileSync } from "node:fs";
const [reportPath, mode] = process.argv.slice(2);
const args = process.argv.slice(4);
writeFileSync(reportPath, JSON.stringify({ args, mode, cwd: process.cwd(), noWindowMarker: process.env.HEIGE_SKIN_CLI_TEST_MARKER }));
if (mode === "flood") {
  const stdout = "O".repeat(32768) + "\n";
  const stderr = "E".repeat(32768) + "\n";
  for (let index = 0; index < 32; index++) {
    process.stdout.write(stdout);
    process.stderr.write(stderr);
  }
  process.stdout.write('{"ok":true}\n');
  process.exitCode = 0;
} else if (mode === "fail") {
  process.stderr.write("progress: 中文诊断\n");
  process.stdout.write('{"partial":true}\n');
  process.exitCode = 23;
} else {
  process.stderr.write("progress: 中文诊断\n");
  process.stdout.write(JSON.stringify({ ok: true, args, cwd: process.cwd() }) + "\n");
}
'@
[IO.File]::WriteAllText($fixturePath, $fixture, (New-Object Text.UTF8Encoding($false)))

function New-TestCliEnvironment {
    $environment = @{}
    foreach ($name in @(
        "NODE_OPTIONS", "NODE_PATH", "HEIGE_WINDOWS_APP_IDENTITY", "HEIGE_SKIN_APP",
        "HEIGE_SKIN_NO_RESTART", "HEIGE_NO_PAUSE", "HEIGE_SHOW_PAUSE_HINT"
    )) {
        $previous = [Environment]::GetEnvironmentVariable($name, "Process")
        if ($null -ne $previous) {
            $environment[$name] = $previous
            [Environment]::SetEnvironmentVariable($name, $null, "Process")
        }
    }
    return $environment
}

function Restore-TestCliEnvironment {
    param([Parameter(Mandatory = $true)]$Environment)
    foreach ($name in @(
        "NODE_OPTIONS", "NODE_PATH", "HEIGE_WINDOWS_APP_IDENTITY", "HEIGE_SKIN_APP",
        "HEIGE_SKIN_NO_RESTART", "HEIGE_NO_PAUSE", "HEIGE_SHOW_PAUSE_HINT"
    )) {
        $value = if ($Environment.Contains($name)) { $Environment[$name] } else { $null }
        [Environment]::SetEnvironmentVariable($name, $value, "Process")
    }
}

$previousEnvironment = New-TestCliEnvironment
Push-Location -LiteralPath $testRoot
try {
    Test-Case "Windows command-line quoting preserves quotes, spaces, Unicode, and trailing backslashes" {
        Assert-Equal '"simple"' (ConvertTo-HeiGeWindowsCommandLineArgument -Value "simple")
        Assert-Equal '"two words"' (ConvertTo-HeiGeWindowsCommandLineArgument -Value "two words")
        Assert-Equal '""' (ConvertTo-HeiGeWindowsCommandLineArgument -Value "")
        Assert-Equal '"a\"b"' (ConvertTo-HeiGeWindowsCommandLineArgument -Value 'a"b')
        Assert-Equal '"a\\"' (ConvertTo-HeiGeWindowsCommandLineArgument -Value 'a\')
        Assert-Equal '"C:\目录 末尾\\"' (ConvertTo-HeiGeWindowsCommandLineArgument -Value 'C:\目录 末尾\')
        Assert-Throws { ConvertTo-HeiGeWindowsCommandLineArgument -Value "bad`nline" } "line breaks"
    }

    Test-Case "Skin CLI invokes Node with exact arguments and separates stderr from JSON" {
        $reportPath = Join-Path $testRoot "roundtrip.json"
        $script:TestDiagnosticLength = 0
        $expectedArguments = @(
            $fixturePath, "roundtrip", "two words", "", 'a"b', 'C:\目录 末尾\', "miku-488137"
        )
        $cliArguments = @($expectedArguments[0], $reportPath, $expectedArguments[1]) `
            + @($expectedArguments | Select-Object -Skip 2)
        $output = Invoke-SkinCli -Node $nodePath -CliArgs $cliArguments
        $parsed = $output | ConvertFrom-Json
        Assert-Equal $true $parsed.ok
        Assert-Equal @($expectedArguments | Select-Object -Skip 2) @($parsed.args)
        $cwdProperty = $parsed.PSObject.Properties["cwd"]
        Assert-True ($null -ne $cwdProperty)
        Assert-Equal $testRoot ([string]$cwdProperty.Value)
        $observed = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($reportPath, [Text.Encoding]::UTF8))
        Assert-Equal @($expectedArguments | Select-Object -Skip 2) @($observed.args)
        Assert-Equal "roundtrip" $observed.mode
        $directResult = Invoke-HeiGeHiddenNativeCommand -FilePath $nodePath -Arguments $cliArguments
        $directParsed = [string]$directResult.StandardOutput | ConvertFrom-Json
        Assert-Equal $true $directParsed.ok
        Assert-Equal @($expectedArguments | Select-Object -Skip 2) @($directParsed.args)
        Assert-Match "progress: 中文诊断" ([string]$directResult.StandardError)
    }

    Test-Case "Skin CLI drains large stdout and stderr streams without deadlocking" {
        $reportPath = Join-Path $testRoot "flood.json"
        $stopwatch = [Diagnostics.Stopwatch]::StartNew()
        $result = Invoke-HeiGeHiddenNativeCommand -FilePath $nodePath `
            -Arguments @($fixturePath, $reportPath, "flood")
        $stopwatch.Stop()
        Assert-True (([string]$result.StandardOutput).TrimEnd().EndsWith('{"ok":true}')) "Flood output must retain its final JSON result"
        Assert-True ([string]$result.StandardError).Length -ge 1048576
        Assert-True (Test-Path -LiteralPath $reportPath -PathType Leaf)
        Assert-True ($stopwatch.Elapsed.TotalSeconds -lt 30) "Concurrent pipe draining exceeded thirty seconds"
    }

    Test-Case "Skin CLI keeps diagnostics and JSON in a nonzero failure" {
        $caught = $null
        try {
            Invoke-SkinCli -Node $nodePath -CliArgs @($fixturePath, (Join-Path $testRoot "fail.json"), "fail")
        } catch {
            $caught = $_
        }
        Assert-True ($null -ne $caught) "Nonzero CLI exit must throw"
        Assert-Match "23" $caught.Exception.Message
        Assert-Match "partial" $caught.Exception.Message
    }

    Test-Case "Skin CLI rejects a missing runtime before starting a process" {
        $caught = $null
        try {
            Invoke-SkinCli -Node (Join-Path $testRoot "missing-node.exe") -CliArgs @()
        } catch { $caught = $_ }
        Assert-True ($null -ne $caught)
        Assert-Match "does not exist" $caught.Exception.Message
    }

    Test-Case "Node runtime version probe uses the hidden native command helper" {
        $nodeResult = Invoke-HeiGeHiddenNativeCommand -FilePath $nodePath -Arguments @("--version")
        $nodeText = [string]$nodeResult.StandardOutput
        $isolatedPayload = Join-Path $testRoot "node-version-payload"
        $isolatedRuntime = Join-Path $isolatedPayload "runtime"
        New-Item -ItemType Directory -Path $isolatedRuntime -Force | Out-Null
        $isolatedLibrary = Join-Path $isolatedPayload "scripts\windows\lib"
        New-Item -ItemType Directory -Path $isolatedLibrary -Force | Out-Null
        Copy-Item -LiteralPath $script:CommonPath -Destination (Join-Path $isolatedLibrary "common.ps1")
        Copy-Item -LiteralPath (Join-Path $repositoryRoot "scripts\windows\lib\powershell-modules.ps1") `
            -Destination (Join-Path $isolatedLibrary "powershell-modules.ps1")
        Copy-Item -LiteralPath $nodePath -Destination (Join-Path $isolatedRuntime "node.exe")
        . (Join-Path $isolatedLibrary "common.ps1")
        $runtime = Get-NodeRuntime -App ([pscustomobject]@{
            Kind = "Win32"
            ExecutablePath = Join-Path $testRoot "Codex.exe"
            InstallPath = $testRoot
            ProductName = "Codex"
        }) -SystemNodeProvider { $nodePath }
        Assert-Equal (Join-Path $isolatedRuntime "node.exe") $runtime.Path
        Assert-Equal $nodeText.Trim() $runtime.Version
        $source = [IO.File]::ReadAllText($script:CommonPath)
        $versionReader = $source.Substring($source.IndexOf("function Get-NodeRuntime"))
        $versionReader = $versionReader.Substring(0, $versionReader.IndexOf("function New-HeiGePrivateDirectoryAcl"))
        Assert-Match 'Invoke-HeiGeHiddenNativeCommand\s+-FilePath\s+\$Path\s+-Arguments\s+@\("--version"\)' $versionReader
        Assert-False ($versionReader -match '&\s*\$Path\s+--version')
    }

    Test-Case "Skin CLI launcher keeps hidden process settings and an explicit BOM" {
        $source = [IO.File]::ReadAllText($script:CommonPath)
        $functionSource = $source.Substring($source.IndexOf("function Invoke-HeiGeHiddenNativeCommand"))
        $functionSource = $functionSource.Substring(0, $functionSource.IndexOf("function Start-CodexViaActivation"))
        Assert-Match 'UseShellExecute\s*=\s*\$false' $functionSource
        Assert-Match 'CreateNoWindow\s*=\s*\$true' $functionSource
        Assert-Match 'WindowStyle\s*=\s*\[System\.Diagnostics\.ProcessWindowStyle\]::Hidden' $functionSource
        Assert-Match 'ReadToEndAsync\(\)' $functionSource
        Assert-False ($functionSource -match '&\s*\$Node')
        $bytes = [IO.File]::ReadAllBytes($script:CommonPath)
        Assert-True ($bytes.Length -ge 3)
        Assert-Equal 0xef $bytes[0]
        Assert-Equal 0xbb $bytes[1]
        Assert-Equal 0xbf $bytes[2]
    }

    Test-Case "Session controller fallback matches the packaged CLI and Node argument order" {
        $source = [IO.File]::ReadAllText($script:CommonPath)
        $fallback = $source.Substring($source.IndexOf("function Start-HeiGeBreakawayNodeProcess"))
        Assert-Match '\$ArgumentList\[1\].*"controller"' $fallback
        Assert-Match '\$ArgumentList\[2\].*"--ephemeral"' $fallback
        Assert-Match 'runtime\\XiaoxCodexController\.exe' $fallback
        Assert-True ($fallback.Contains('$ArgumentList[0]')) "Node fallback must include the packaged CLI argument"
        Assert-True ($fallback.Contains("node.exe") -and $fallback.Contains("Name -ieq")) "Node fallback must identify the Node child"
        $controllerSource = [IO.File]::ReadAllText((Join-Path $repositoryRoot "native\windows-manager\XiaoxCodexController.cs"))
        Assert-Match "StringBuilder command = new StringBuilder\(Quote\(cli\)\)" $controllerSource
        Assert-Match "foreach \(string argument in args\) command\.Append" $controllerSource
    }
} finally {
    function global:Write-Host {
        param([object]$Object, [object]$ForegroundColor, [object]$BackgroundColor, [switch]$NoNewline, [object]$Separator)
        & $script:WriteHostOriginal $Object $ForegroundColor $BackgroundColor -NoNewline:$NoNewline -Separator $Separator
    }
    Pop-Location
    Restore-TestCliEnvironment -Environment $previousEnvironment
    if ((Split-Path ([IO.Path]::GetFullPath($testRoot)) -Parent) -cne $temporaryParent) { throw "Unsafe skin CLI test cleanup target" }
    Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Complete-TestRun
