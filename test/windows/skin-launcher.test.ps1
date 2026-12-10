$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "TestHelpers.ps1")
$repository = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
. (Join-Path $repository "scripts\windows\lib\skin-launcher.ps1")
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ("Xiaox launcher 中文 " + [guid]::NewGuid().ToString("N"))

function New-LauncherFixture {
    $base = Join-Path $testRoot ([guid]::NewGuid().ToString("N"))
    $root = Join-Path $base "payload 中文"
    foreach ($path in @("scripts\windows\open-codex.ps1", "runtime\node.exe", "runtime\XiaoxCodexLauncher.exe", "assets\xiaox\studio.ico")) {
        $full = Join-Path $root $path
        New-Item -ItemType Directory -Path (Split-Path $full -Parent) -Force | Out-Null
        [IO.File]::WriteAllText($full, "fixture")
    }
    return @{ Root = $root; DesktopRoot = Join-Path $base "Desktop"; StartMenuRoot = Join-Path $base "Programs"; StateDirectory = Join-Path $base "State" }
}

$create = {
    param($Path, $Definition)
    $value = [pscustomobject]@{ TargetPath = $Definition.TargetPath; WorkingDirectory = $Definition.WorkingDirectory
        Description = $Definition.Description; Arguments = $Definition.Arguments; WindowStyle = $Definition.WindowStyle; Hotkey = ""
        IconLocation = if ($Definition.IconPath) { $Definition.IconPath + ", 0" } else { "" } }
    [IO.File]::WriteAllText($Path, ($value | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
}
$read = { param($Path) Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json }

function New-LegacyLauncherReceipt {
    param($Fixture, [switch]$MissingLinks)
    $definition = Get-XiaoxSkinLauncherDefinition -Root $Fixture.Root `
        -PowerShellPath (Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe") `
        -IconPath (Join-Path $Fixture.Root "assets\xiaox\studio.ico")
    $entries = @()
    foreach ($parent in @($Fixture.DesktopRoot, $Fixture.StartMenuRoot)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
        $path = Join-Path $parent $script:XiaoxSkinLauncherName
        & $create $path $definition
        $entries += [pscustomobject]@{ path = $path; sha256 = Get-HeiGeShortcutHash -Path $path }
        if ($MissingLinks) { Remove-Item -LiteralPath $path -Force }
    }
    New-Item -ItemType Directory -Path $Fixture.StateDirectory -Force | Out-Null
    $record = [pscustomobject]@{ schemaVersion = 1; product = "xiaox-codex-skin-launcher"; definition = $definition; entries = $entries }
    [IO.File]::WriteAllText((Join-Path $Fixture.StateDirectory "skin-launcher.json"), ($record | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
}

try {
    Test-Case "isolated setup creates two managed links and an ownership receipt" {
        $fixture = New-LauncherFixture
        $result = Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read
        Assert-True $result.Installed
        Assert-Equal 0 $result.AdoptedCount
        Assert-True (Test-Path -LiteralPath $result.DesktopShortcut)
        Assert-True (Test-Path -LiteralPath $result.StartMenuShortcut)
        Assert-Equal "Codex（保留皮肤）.lnk" (Split-Path $result.DesktopShortcut -Leaf)
        $value = & $read $result.DesktopShortcut
        Assert-Equal "" $value.Arguments
        Assert-Equal (Join-Path $fixture.Root "runtime\XiaoxCodexLauncher.exe") $value.TargetPath
        Assert-Equal 1 $value.WindowStyle
        Assert-Equal 2 (Get-Content -LiteralPath (Join-Path $fixture.StateDirectory "skin-launcher.json") -Raw -Encoding UTF8 | ConvertFrom-Json).schemaVersion
        Assert-Equal $fixture.Root $value.WorkingDirectory
    }
    Test-Case "repeated setup is idempotent and removable" {
        $fixture = New-LauncherFixture
        Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read | Out-Null
        $result = Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read
        $removed = Remove-XiaoxCodexSkinLauncher @fixture -ReadShortcutProvider $read
        Assert-True $removed.Removed
        Assert-Equal 2 $removed.RemovedCount
        Assert-False (Test-Path -LiteralPath $result.DesktopShortcut)
        Assert-False (Test-Path -LiteralPath (Join-Path $fixture.StateDirectory "skin-launcher.json"))
        Assert-Equal 0 (Remove-XiaoxCodexSkinLauncher @fixture -ReadShortcutProvider $read).RemovedCount
    }
    Test-Case "foreign managed-name collision leaves both destinations untouched" {
        $fixture = New-LauncherFixture
        New-Item -ItemType Directory -Path $fixture.StartMenuRoot -Force | Out-Null
        $foreign = Join-Path $fixture.StartMenuRoot $script:XiaoxSkinLauncherName
        [IO.File]::WriteAllText($foreign, '{"TargetPath":"C:\\other.exe"}')
        $before = [IO.File]::ReadAllText($foreign)
        Assert-Throws { Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read } "不属于 Xiaox"
        Assert-Equal $before ([IO.File]::ReadAllText($foreign))
        Assert-False (Test-Path -LiteralPath (Join-Path $fixture.DesktopRoot $script:XiaoxSkinLauncherName))
    }
    Test-Case "external modification is preserved during removal" {
        $fixture = New-LauncherFixture
        $result = Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read
        [IO.File]::AppendAllText($result.DesktopShortcut, " ")
        Assert-Throws { Remove-XiaoxCodexSkinLauncher @fixture -ReadShortcutProvider $read } "外部修改"
        Assert-True (Test-Path -LiteralPath $result.DesktopShortcut)
        Assert-True (Test-Path -LiteralPath $result.StartMenuShortcut)
    }
    Test-Case "second staging failure never publishes the first link" {
        $fixture = New-LauncherFixture
        $script:StageCount = 0
        $failingCreate = { param($Path, $Definition)
            $script:StageCount++
            if ($script:StageCount -eq 2) { throw "isolated staging failure" }
            & $create $Path $Definition
        }
        Assert-Throws { Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $failingCreate -ReadShortcutProvider $read } "isolated staging failure"
        Assert-False (Test-Path -LiteralPath (Join-Path $fixture.DesktopRoot $script:XiaoxSkinLauncherName))
        Assert-Equal 0 @(Get-ChildItem -LiteralPath $fixture.DesktopRoot -File).Count
    }
    Test-Case "original Codex link and taskbar pins are never modified" {
        $fixture = New-LauncherFixture
        New-Item -ItemType Directory -Path $fixture.DesktopRoot -Force | Out-Null
        $original = Join-Path $fixture.DesktopRoot "Codex.lnk"
        [IO.File]::WriteAllText($original, "original Codex launch")
        Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read | Out-Null
        Remove-XiaoxCodexSkinLauncher @fixture -ReadShortcutProvider $read | Out-Null
        Assert-Equal "original Codex launch" ([IO.File]::ReadAllText($original))
    }
    Test-Case "foreign PowerShell target is rejected" {
        $fixture = New-LauncherFixture
        Assert-Throws { Get-XiaoxSkinLauncherDefinition -Root $fixture.Root -PowerShellPath (Join-Path $fixture.Root "runtime\node.exe") } "系统 PowerShell"
    }
    Test-Case "legacy PowerShell receipt migrates existing links to fixed native executable" {
        $fixture = New-LauncherFixture
        New-LegacyLauncherReceipt -Fixture $fixture
        $result = Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read
        $value = & $read $result.DesktopShortcut
        Assert-Equal (Join-Path $fixture.Root "runtime\XiaoxCodexLauncher.exe") $value.TargetPath
        Assert-Equal "" $value.Arguments
        Assert-Equal 1 $value.WindowStyle
        Assert-Equal 2 (Get-Content -LiteralPath (Join-Path $fixture.StateDirectory "skin-launcher.json") -Raw -Encoding UTF8 | ConvertFrom-Json).schemaVersion
    }
    Test-Case "legacy receipt with disappeared links is recreated as native schema two" {
        $fixture = New-LauncherFixture
        New-LegacyLauncherReceipt -Fixture $fixture -MissingLinks
        $result = Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read
        Assert-True $result.Installed
        Assert-Equal (Join-Path $fixture.Root "runtime\XiaoxCodexLauncher.exe") (& $read $result.StartMenuShortcut).TargetPath
    }
    Test-Case "legacy receipt is removable without requiring migration" {
        $fixture = New-LauncherFixture
        New-LegacyLauncherReceipt -Fixture $fixture
        $removed = Remove-XiaoxCodexSkinLauncher @fixture -ReadShortcutProvider $read
        Assert-True $removed.Removed
        Assert-Equal 2 $removed.RemovedCount
    }
    Test-Case "legacy receipt never accepts injected executable arguments" {
        $fixture = New-LauncherFixture
        New-LegacyLauncherReceipt -Fixture $fixture
        $receiptPath = Join-Path $fixture.StateDirectory "skin-launcher.json"
        $receipt = Get-Content -LiteralPath $receiptPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $receipt.definition.Arguments += ' -Command "foreign"'
        [IO.File]::WriteAllText($receiptPath, ($receipt | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
        Assert-Throws { Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read } "参数无效"
    }
    Test-Case "forged receipt destination is rejected" {
        $fixture = New-LauncherFixture
        Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read | Out-Null
        $receiptPath = Join-Path $fixture.StateDirectory "skin-launcher.json"
        $receipt = Get-Content -LiteralPath $receiptPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $receipt.entries[0].path = Join-Path $testRoot "foreign.lnk"
        [IO.File]::WriteAllText($receiptPath, ($receipt | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
        Assert-Throws { Remove-XiaoxCodexSkinLauncher @fixture -ReadShortcutProvider $read } "身份不匹配"
    }
    Test-Case "native Unicode links preserve Chinese entrypoint paths and arguments" {
        $fixture = New-LauncherFixture
        $result = Install-XiaoxCodexSkinLauncher @fixture
        $observed = Read-DefaultHeiGeShortcut -Path $result.DesktopShortcut
        Assert-Equal $fixture.Root $observed.WorkingDirectory
        Assert-Equal $script:XiaoxSkinLauncherMarker $observed.Description
        Assert-Equal "" $observed.Arguments
        Assert-Equal (Join-Path $fixture.Root "runtime\XiaoxCodexLauncher.exe") $observed.TargetPath
        Assert-Equal 1 $observed.WindowStyle
        Assert-Equal ((Join-Path $fixture.Root "assets\xiaox\studio.ico") + ", 0") $observed.IconLocation
        Remove-XiaoxCodexSkinLauncher @fixture | Out-Null
    }
    Test-Case "half-published payload upgrade recovers from older ownership receipt" {
        $fixture = New-LauncherFixture
        $result = Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read
        $newPayload = New-LauncherFixture
        $newDefinition = Get-XiaoxSkinLauncherDefinition -Root $newPayload.Root -IconPath (Join-Path $newPayload.Root "assets\xiaox\studio.ico")
        & $create $result.DesktopShortcut $newDefinition
        $fixture.Root = $newPayload.Root
        $updated = Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read
        Assert-True $updated.Installed
        Assert-Equal $newPayload.Root (& $read $updated.DesktopShortcut).WorkingDirectory
        Assert-Equal $newPayload.Root (& $read $updated.StartMenuShortcut).WorkingDirectory
    }
    Test-Case "removal works after old payload dependencies have disappeared" {
        $fixture = New-LauncherFixture
        Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read | Out-Null
        foreach ($relative in @("runtime\node.exe", "runtime\XiaoxCodexLauncher.exe", "scripts\windows\open-codex.ps1", "assets\xiaox\studio.ico")) {
            Remove-Item -LiteralPath (Join-Path $fixture.Root $relative) -Force
        }
        Assert-True (Remove-XiaoxCodexSkinLauncher @fixture -ReadShortcutProvider $read).Removed
    }
    Test-Case "WorkBuddy setup uses independent native links, receipt, route and removal" {
        $fixture = New-LauncherFixture
        foreach ($relative in @("scripts\windows\open-workbuddy.ps1", "runtime\XiaoxWorkBuddyLauncher.exe")) {
            $full = Join-Path $fixture.Root $relative
            New-Item -ItemType Directory -Path (Split-Path $full -Parent) -Force | Out-Null
            [IO.File]::WriteAllText($full, "fixture")
        }
        $result = Install-XiaoxWorkBuddySkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read
        Assert-True $result.Installed
        Assert-Equal "WorkBuddy（保留皮肤）.lnk" (Split-Path $result.DesktopShortcut -Leaf)
        $value = & $read $result.DesktopShortcut
        Assert-Equal (Join-Path $fixture.Root "runtime\XiaoxWorkBuddyLauncher.exe") $value.TargetPath
        Assert-Equal "" $value.Arguments
        $receipt = Get-Content -LiteralPath (Join-Path $fixture.StateDirectory "skin-launcher.json") -Raw -Encoding UTF8 | ConvertFrom-Json
        Assert-Equal "xiaox-workbuddy-skin-launcher" $receipt.product
        Assert-Equal "workbuddy" $receipt.definition.Product
        Assert-Equal $fixture.Root (Get-XiaoxSkinLauncherRoute -Product workbuddy -StateDirectory $fixture.StateDirectory)
        $removed = Remove-XiaoxWorkBuddySkinLauncher @fixture -ReadShortcutProvider $read
        Assert-True $removed.Removed
        Assert-Equal 2 $removed.RemovedCount
        Assert-False (Test-Path -LiteralPath $result.DesktopShortcut)
        Assert-False (Test-Path -LiteralPath (Join-Path $fixture.StateDirectory "skin-launcher.json"))
    }
    Test-Case "actual WorkBuddy launcher uses command-first CLI arguments" {
        $fixture = New-LauncherFixture
        $fixtureAppData = Join-Path (Split-Path $fixture.Root -Parent) "Roaming"
        $fixture.StateDirectory = Join-Path $fixtureAppData "HeiGeCodexSkinStudio-workbuddy"
        foreach ($relative in @("scripts\windows\open-workbuddy.ps1", "runtime\XiaoxWorkBuddyLauncher.exe")) {
            $full = Join-Path $fixture.Root $relative
            New-Item -ItemType Directory -Path (Split-Path $full -Parent) -Force | Out-Null
            [IO.File]::WriteAllText($full, "fixture")
        }
        Install-XiaoxWorkBuddySkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read | Out-Null
        $lib = Join-Path $fixture.Root "scripts\windows\lib"
        New-Item -ItemType Directory -Path $lib -Force | Out-Null
        foreach ($name in @("skin-launcher.ps1", "start-menu.ps1", "powershell-modules.ps1")) {
            Copy-Item -LiteralPath (Join-Path $repository ("scripts\windows\lib\" + $name)) -Destination (Join-Path $lib $name)
        }
        [IO.File]::WriteAllText((Join-Path $lib "entrypoints.ps1"), "function Initialize-XiaoxSkinLauncher { }", (New-Object Text.UTF8Encoding($true)))
        $entry = Join-Path $fixture.Root "scripts\windows\open-workbuddy.ps1"
        Copy-Item -LiteralPath (Join-Path $repository "scripts\windows\open-workbuddy.ps1") -Destination $entry -Force
        $installedNode = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
        Copy-Item -LiteralPath $installedNode -Destination (Join-Path $fixture.Root "runtime\node.exe") -Force
        $source = Join-Path $fixture.Root "src"
        New-Item -ItemType Directory -Path $source -Force | Out-Null
        $fakeCli = @'
import { writeFileSync } from "node:fs";
writeFileSync(process.env.XIAOX_LAUNCHER_FIXTURE_REPORT, JSON.stringify({
  argv: process.argv.slice(1),
  product: process.env.HEIGE_SKIN_APP,
}));
'@
        [IO.File]::WriteAllText((Join-Path $source "cli.mjs"), $fakeCli, (New-Object Text.UTF8Encoding($false)))
        $harness = @'
Add-Type -TypeDefinition 'namespace Windows.Forms { public static class MessageBox { public static int Show(string m, string t, string b, string i) { System.IO.File.WriteAllText(System.Environment.GetEnvironmentVariable("XIAOX_LAUNCHER_FIXTURE_ALERT"), m); return 1; } } }'
& $env:XIAOX_LAUNCHER_FIXTURE_ENTRY
exit $LASTEXITCODE
'@
        $wrapper = Join-Path (Split-Path $fixture.Root -Parent) "workbuddy-harness.ps1"
        [IO.File]::WriteAllText($wrapper, $harness, (New-Object Text.UTF8Encoding($true)))
        $report = Join-Path (Split-Path $fixture.Root -Parent) "workbuddy-launch-report.json"
        $alert = Join-Path (Split-Path $fixture.Root -Parent) "workbuddy-launch-alert.txt"
        $names = @("XIAOX_LAUNCHER_FIXTURE_ENTRY", "XIAOX_LAUNCHER_FIXTURE_REPORT", "XIAOX_LAUNCHER_FIXTURE_ALERT", "HEIGE_SKIN_APP", "APPDATA")
        $previous = @{}
        foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, "Process") }
        try {
            $env:XIAOX_LAUNCHER_FIXTURE_ENTRY = $entry
            $env:XIAOX_LAUNCHER_FIXTURE_REPORT = $report
            $env:XIAOX_LAUNCHER_FIXTURE_ALERT = $alert
            $env:APPDATA = $fixtureAppData
            $env:HEIGE_SKIN_APP = "codex"
            $powerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
            $arguments = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ('"' + $wrapper + '"'))
            $process = Start-Process -FilePath $powerShell -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden `
                -RedirectStandardError ($wrapper + ".err") -RedirectStandardOutput ($wrapper + ".out")
            Assert-Equal 0 $process.ExitCode ([IO.File]::ReadAllText($wrapper + ".err"))
            $value = Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
            $expectedArguments = @((Join-Path $source "cli.mjs"), "resume", "--app", "workbuddy") | ConvertTo-Json -Compress
            Assert-Equal $expectedArguments ($value.argv | ConvertTo-Json -Compress)
            Assert-Equal "workbuddy" $value.product
            Assert-False (Test-Path -LiteralPath $alert)
        } finally {
            foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previous[$name], "Process") }
        }
    }
    Test-Case "actual launcher entrypoint forces isolated Codex environment and stored selection" {
        $fixture = New-LauncherFixture
        $fixtureAppData = Join-Path (Split-Path $fixture.Root -Parent) "Roaming"
        $fixture.StateDirectory = Join-Path $fixtureAppData "HeiGeCodexSkinStudio"
        Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read | Out-Null
        $lib = Join-Path $fixture.Root "scripts\windows\lib"
        New-Item -ItemType Directory -Path $lib -Force | Out-Null
        foreach ($name in @("skin-launcher.ps1", "start-menu.ps1", "powershell-modules.ps1")) {
            Copy-Item -LiteralPath (Join-Path $repository ("scripts\windows\lib\" + $name)) -Destination (Join-Path $lib $name)
        }
        $entry = Join-Path $fixture.Root "scripts\windows\open-codex.ps1"
        Copy-Item -LiteralPath (Join-Path $repository "scripts\windows\open-codex.ps1") -Destination $entry -Force
        $stub = @'
function Invoke-HeiGeApplyFlow {
    param([string]$Root, [int]$Port, [string]$Theme)
    $value = [pscustomobject]@{
        root = $Root; port = $Port; explicitTheme = $PSBoundParameters.ContainsKey("Theme")
        pathFirst = ($env:Path -split ";")[0]; noRestart = $env:HEIGE_SKIN_NO_RESTART
        product = $env:HEIGE_SKIN_APP; identity = $env:HEIGE_WINDOWS_APP_IDENTITY
        nodeOptions = $env:NODE_OPTIONS; nodePath = $env:NODE_PATH
    }
    [IO.File]::WriteAllText($env:XIAOX_LAUNCHER_FIXTURE_REPORT, ($value | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
    if ($env:XIAOX_LAUNCHER_FIXTURE_FAIL -eq "1") { throw "CODEX_RESTART_REQUIRED: fixture native client remains running" }
}
'@
        [IO.File]::WriteAllText((Join-Path $lib "entrypoints.ps1"), $stub, (New-Object Text.UTF8Encoding($true)))
        $harness = @'
Add-Type -TypeDefinition 'namespace Windows.Forms { public static class MessageBox { public static int Show(string m, string t, string b, string i) { System.IO.File.WriteAllText(System.Environment.GetEnvironmentVariable("XIAOX_LAUNCHER_FIXTURE_ALERT"), m); return 1; } } }'
& $env:XIAOX_LAUNCHER_FIXTURE_ENTRY
exit $LASTEXITCODE
'@
        $wrapper = Join-Path (Split-Path $fixture.Root -Parent) "harness.ps1"
        [IO.File]::WriteAllText($wrapper, $harness, (New-Object Text.UTF8Encoding($true)))
        $report = Join-Path (Split-Path $fixture.Root -Parent) "launch-report.json"
        $alert = Join-Path (Split-Path $fixture.Root -Parent) "launch-alert.txt"
        $names = @("XIAOX_LAUNCHER_FIXTURE_ENTRY", "XIAOX_LAUNCHER_FIXTURE_REPORT", "XIAOX_LAUNCHER_FIXTURE_FAIL", "XIAOX_LAUNCHER_FIXTURE_ALERT", "HEIGE_SKIN_APP", "HEIGE_WINDOWS_APP_IDENTITY", "NODE_OPTIONS", "NODE_PATH", "APPDATA")
        $previous = @{}
        foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, "Process") }
        try {
            $env:XIAOX_LAUNCHER_FIXTURE_ENTRY = $entry
            $env:XIAOX_LAUNCHER_FIXTURE_REPORT = $report
            $env:XIAOX_LAUNCHER_FIXTURE_ALERT = $alert
            $env:APPDATA = $fixtureAppData
            $env:HEIGE_SKIN_APP = "workbuddy"
            $env:HEIGE_WINDOWS_APP_IDENTITY = "stale-parent-identity"
            $env:NODE_OPTIONS = "--bad-parent-option"
            $env:NODE_PATH = "C:\foreign-modules"
            $powerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
            $arguments = @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ('"' + $wrapper + '"'))
            $process = Start-Process -FilePath $powerShell -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden `
                -RedirectStandardError ($wrapper + ".err") -RedirectStandardOutput ($wrapper + ".out")
            Assert-Equal 0 $process.ExitCode ([IO.File]::ReadAllText($wrapper + ".err"))
            $value = Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
            Assert-Equal (Join-Path $fixture.Root "runtime") $value.pathFirst
            Assert-Equal "1" $value.noRestart
            Assert-Equal "codex" $value.product
            Assert-Equal 9341 $value.port
            Assert-False $value.explicitTheme
            Assert-False $value.identity
            Assert-False $value.nodeOptions
            Assert-False $value.nodePath
            $env:XIAOX_LAUNCHER_FIXTURE_FAIL = "1"
            $process = Start-Process -FilePath $powerShell -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden `
                -RedirectStandardError ($wrapper + ".err") -RedirectStandardOutput ($wrapper + ".out")
            Assert-Equal 1 $process.ExitCode
            Assert-Match 'CODEX_RESTART_REQUIRED' ([IO.File]::ReadAllText($wrapper + ".err"))
            # Keep invoking the old entrypoint, as a taskbar pin would, while the
            # new package has become authoritative in the durable receipt.
            $newPayload = New-LauncherFixture
            $newLib = Join-Path $newPayload.Root "scripts\windows\lib"
            New-Item -ItemType Directory -Path $newLib -Force | Out-Null
            foreach ($name in @("skin-launcher.ps1", "start-menu.ps1", "entrypoints.ps1", "powershell-modules.ps1")) {
                Copy-Item -LiteralPath (Join-Path $lib $name) -Destination (Join-Path $newLib $name)
            }
            Copy-Item -LiteralPath $entry -Destination (Join-Path $newPayload.Root "scripts\windows\open-codex.ps1") -Force
            $fixture.Root = $newPayload.Root
            Install-XiaoxCodexSkinLauncher @fixture -CreateShortcutProvider $create -ReadShortcutProvider $read | Out-Null
            $env:XIAOX_LAUNCHER_FIXTURE_FAIL = $null
            $process = Start-Process -FilePath $powerShell -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden `
                -RedirectStandardError ($wrapper + ".err") -RedirectStandardOutput ($wrapper + ".out")
            Assert-Equal 0 $process.ExitCode ([IO.File]::ReadAllText($wrapper + ".err"))
            $value = Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
            Assert-Equal $newPayload.Root $value.root
            Assert-Equal (Join-Path $newPayload.Root "runtime") $value.pathFirst
            # An old taskbar copy after restore must not re-enable the saved skin.
            Remove-Item -LiteralPath $report
            Remove-XiaoxCodexSkinLauncher @fixture -ReadShortcutProvider $read | Out-Null
            $env:XIAOX_LAUNCHER_FIXTURE_FAIL = $null
            $process = Start-Process -FilePath $powerShell -ArgumentList $arguments -Wait -PassThru -WindowStyle Hidden `
                -RedirectStandardError ($wrapper + ".err") -RedirectStandardOutput ($wrapper + ".out")
            Assert-Equal 1 $process.ExitCode
            Assert-False (Test-Path -LiteralPath $report)
            Assert-Match '保留皮肤启动已关闭' ([IO.File]::ReadAllText($wrapper + ".err"))
        } finally {
            foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previous[$name], "Process") }
        }
    }
    Test-Case "launcher restores stored theme without manager or automatic restart" {
        $source = Get-Content -LiteralPath (Join-Path $repository "scripts\windows\open-codex.ps1") -Raw
        Assert-Match 'HEIGE_SKIN_NO_RESTART\s*=\s*"1"' $source
        Assert-Match 'Invoke-HeiGeApplyFlow -Root \$root -Port 9341' $source
        Assert-False ($source -match 'Invoke-HeiGeApplyFlow[^\r\n]+-Theme')
        Assert-False ($source -match 'Stop-Process|Stop-Codex|ManagerForm|Start-Process')
        Assert-Match 'Join-Path \$root "runtime"' $source
    }
    Complete-TestRun
} finally {
    # The only recursive deletion is the explicitly created isolated test root.
    $resolved = [IO.Path]::GetFullPath($testRoot)
    if (-not $resolved.StartsWith([IO.Path]::GetFullPath([IO.Path]::GetTempPath()), [StringComparison]::OrdinalIgnoreCase)) { throw "test root escaped temp" }
    if (Test-Path -LiteralPath $resolved) { Remove-Item -LiteralPath $resolved -Recurse -Force }
}
