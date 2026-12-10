$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "TestHelpers.ps1")
$script:RepositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$script:OriginalLocalAppData = $env:LOCALAPPDATA
$script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ("HeiGe Resolver " + [guid]::NewGuid().ToString("N"))
$script:LocalAppData = Join-Path $script:Root "Local App Data 中文"
$env:LOCALAPPDATA = $script:LocalAppData
New-Item -ItemType Directory -Path $script:LocalAppData -Force | Out-Null
# Exercise source-install resolution without the repository's partial native-runtime
# directory being mistaken for a complete packaged Node runtime.
$script:FixtureLibrary = Join-Path $script:Root "payload\scripts\windows\lib"
New-Item -ItemType Directory -Path $script:FixtureLibrary -Force | Out-Null
Copy-Item -Path (Join-Path $script:RepositoryRoot "scripts\windows\lib\*.ps1") -Destination $script:FixtureLibrary
. (Join-Path $script:FixtureLibrary "common.ps1")
$script:Package1Root = Join-Path $script:Root "WindowsApps\OpenAI.Codex_1.9.0.0_x64__8wekyb3d8bbwe"
$script:Package2Root = Join-Path $script:Root "WindowsApps\OpenAI.Codex_2.0.0.0_x64__8wekyb3d8bbwe"
$script:CodexExe = Join-Path $script:Package2Root "app\Codex.exe"
New-Item -ItemType Directory -Path (Split-Path $script:CodexExe -Parent) -Force | Out-Null
New-Item -ItemType File -Path $script:CodexExe -Force | Out-Null
$script:Packages = @(
    [pscustomobject]@{
        Name = "OpenAI.Codex"; Publisher = "CN=OpenAI"; IsFramework = $false; SignatureKind = "Store"
        Version = [version]"1.9.0.0"; PackageFullName = "OpenAI.Codex_1.9.0.0_x64__8wekyb3d8bbwe"
        PackageFamilyName = "OpenAI.Codex_8wekyb3d8bbwe"; InstallLocation = $script:Package1Root
        Applications = @([pscustomobject]@{ Id = "App"; Executable = "app\Codex.exe"; ExecutionAliases = @("Codex.exe") })
    },
    [pscustomobject]@{
        Name = "OpenAI.Codex"; Publisher = "CN=OpenAI"; IsFramework = $false; SignatureKind = "Store"
        Version = [version]"2.0.0.0"; PackageFullName = "OpenAI.Codex_2.0.0.0_x64__8wekyb3d8bbwe"
        PackageFamilyName = "OpenAI.Codex_8wekyb3d8bbwe"; InstallLocation = $script:Package2Root
        Applications = @([pscustomobject]@{ Id = "App"; Executable = "app\Codex.exe"; ExecutionAliases = @("Codex.exe") })
    }
)
$script:StoreApp = [pscustomobject]@{
    Kind = "StoreAumid"; ExecutablePath = $null; InstallPath = $script:Package2Root; ProductName = "Codex"
    PackageFullName = $script:Packages[1].PackageFullName; Aumid = "$($script:Packages[1].PackageFamilyName)!App"
}
$script:Win32Root = Join-Path $script:LocalAppData "Programs\Codex\app-1.10.0"
$script:Win32Exe = Join-Path $script:Win32Root "Codex.exe"
New-Item -ItemType Directory -Path $script:Win32Root -Force | Out-Null
New-Item -ItemType File -Path $script:Win32Exe -Force | Out-Null
$script:Win32App = [pscustomobject]@{
    Kind = "Win32"; ExecutablePath = $script:Win32Exe; InstallPath = $script:Win32Root; ProductName = "Codex"
    PackageFullName = $null; Aumid = $null
}
$script:SystemNode = Join-Path $script:Root "System Node 中文\node.exe"
New-Item -ItemType Directory -Path (Split-Path $script:SystemNode -Parent) -Force | Out-Null
New-Item -ItemType File -Path $script:SystemNode -Force | Out-Null
try {
    Test-Case "Store selection is deterministic and selects the newest matching package" {
        $forward = Select-CodexStorePackage -Packages $script:Packages -InstallPath $script:CodexExe
        $reverse = Select-CodexStorePackage -Packages @($script:Packages[1], $script:Packages[0]) -InstallPath $script:CodexExe
        Assert-Equal $forward.PackageFullName $reverse.PackageFullName
        Assert-Equal $script:Packages[1].PackageFullName $forward.PackageFullName
    }
    Test-Case "Ambiguous Store packages and path-boundary escapes fail closed" {
        Assert-Throws { Select-CodexStorePackage -Packages $script:Packages -InstallPath $null } "Windows Store 包选择不唯一"
        Assert-Throws { Select-CodexStorePackage -Packages $script:Packages -InstallPath "$($script:Package2Root)-foreign\app\Codex.exe" } "Windows Store 包"
    }
    Test-Case "Sideloaded lookalike packages are not trusted" {
        $lookalike = [pscustomobject]@{ Name = "OpenAI.Codex"; IsFramework = $false; SignatureKind = "Developer"; InstallLocation = $script:Root }
        Assert-Throws { Select-CodexStorePackage -Packages @($lookalike) -InstallPath $null } "未找到可信"
    }
    Test-Case "Explicit Win32 override returns the complete structured identity" {
        $app = Resolve-CodexApp -OverridePath $script:Win32Exe -Packages @() -ProcessProvider { @() }
        Assert-Equal "Win32" $app.Kind
        Assert-Equal $script:Win32Exe $app.ExecutablePath
        Assert-Equal $script:Win32Root $app.InstallPath
        Assert-Equal @("Kind", "ExecutablePath", "InstallPath", "ProductName", "PackageFullName", "Aumid") @($app.PSObject.Properties.Name)
    }
    Test-Case "Invalid explicit override never falls back to another process" {
        $script:ProcessProviderCalled = $false
        Assert-Throws {
            Resolve-CodexApp -OverridePath (Join-Path $script:Root "missing.exe") -Packages $script:Packages -ProcessProvider {
                $script:ProcessProviderCalled = $true; @()
            }
        } "HEIGE_CODEX_APP"
        Assert-False $script:ProcessProviderCalled
    }
    Test-Case "Immutable identity round-trips and rebinds the same Win32 install" {
        $app = Resolve-CodexApp -OverridePath $script:Win32Exe -Packages @() -ProcessProvider { @() }
        $token = ConvertTo-HeiGeCodexAppIdentityToken -App $app
        $decoded = ConvertFrom-HeiGeCodexAppIdentityToken -IdentityToken $token
        Assert-Equal ($app | ConvertTo-Json -Depth 8 -Compress) ($decoded | ConvertTo-Json -Depth 8 -Compress)
        $bound = Resolve-HeiGeBoundCodexApp -IdentityToken $token -Packages @($script:Packages[1])
        Assert-Equal "Win32" $bound.Kind
        Assert-Equal $app.ExecutablePath $bound.ExecutablePath
        Assert-Throws { ConvertFrom-HeiGeCodexAppIdentityToken -IdentityToken "not-canonical+base64" } "身份 token"
    }
    Test-Case "Store identity rebinds only the exact original package" {
        $token = ConvertTo-HeiGeCodexAppIdentityToken -App $script:StoreApp
        $bound = Resolve-HeiGeBoundCodexApp -IdentityToken $token -Packages $script:Packages
        Assert-Equal "StoreAumid" $bound.Kind
        Assert-Equal $script:Packages[1].PackageFullName $bound.PackageFullName
        Assert-Throws { Resolve-HeiGeBoundCodexApp -IdentityToken $token -Packages @($script:Packages[0]) } "不可变身份"
    }
    Test-Case "Mixed Store and Win32 process ownership fails regardless of order" {
        $forward = @(
            [pscustomobject]@{ Path = $script:CodexExe; Id = 44; ProcessName = "Codex" },
            [pscustomobject]@{ Path = $script:Win32Exe; Id = 45; ProcessName = "Codex" }
        )
        $reverse = @($forward[1], $forward[0])
        Assert-Throws { Resolve-CodexApp -OverridePath $null -Packages $script:Packages -ProcessProvider { $forward } } "进程归属不唯一"
        Assert-Throws { Resolve-CodexApp -OverridePath $null -Packages $script:Packages -ProcessProvider { $reverse } } "进程归属不唯一"
    }
    Test-Case "Node runtime enforces the minimum and prefers the bundled runtime" {
        Assert-Throws { Get-NodeRuntime -App $script:StoreApp -SystemNodeProvider { $script:SystemNode } -VersionReader { "v20.19.0" } } "Node.js 22"
        Assert-Throws { Get-NodeRuntime -App $script:StoreApp -MinimumSystemMajor 20 -SystemNodeProvider { $script:SystemNode } -VersionReader { "v22.0.0" } } "MinimumSystemMajor"
        $bundled = Join-Path $script:Win32Root "resources\cua_node\bin\node.exe"
        New-Item -ItemType Directory -Path (Split-Path $bundled -Parent) -Force | Out-Null
        New-Item -ItemType File -Path $bundled -Force | Out-Null
        $runtime = Get-NodeRuntime -App $script:Win32App -SystemNodeProvider { $script:SystemNode } -VersionReader { param($Path) if ($Path -eq $bundled) { "v24.1.0" } else { "v22.17.0" } }
        Assert-Equal "Bundled" $runtime.Source
        Assert-Equal $bundled $runtime.Path
    }
    Test-Case "CDP ownership is bound to the resolved application" {
        $owner = Get-CdpOwner -Port 9341 -App $script:Win32App -ProcessProvider {
            @([pscustomobject]@{ Id = 77; Path = $script:Win32Exe; ProcessName = "Codex"; LocalPort = 9341 })
        }
        Assert-Equal 77 $owner.Id
        $foreign = Join-Path $script:Root "Foreign\server.exe"
        Assert-Throws { Get-CdpOwner -Port 9341 -App $script:Win32App -ProcessProvider {
            @([pscustomobject]@{ Id = 88; Path = $foreign; ProcessName = "foreign"; LocalPort = 9341 })
        } } "CDP 端口不属于已解析的 Codex"
    }
    Test-Case "Store loopback isolation is distinguished from missing launch arguments" {
        $loopback = Format-HeiGeCdpLaunchFailure -AppInfo $script:StoreApp -Port 9341 -Diagnosis ([pscustomobject]@{
            HttpReady = $false; HasDebugFlag = $true; LoopbackExempt = $false
            Listeners = @([pscustomobject]@{ LocalAddress = "127.0.0.1"; LocalPort = 9341 })
        })
        Assert-Match "AppContainer 回环隔离" $loopback
        $dropped = Format-HeiGeCdpLaunchFailure -AppInfo $script:StoreApp -Port 9341 -Diagnosis ([pscustomobject]@{
            HttpReady = $false; HasDebugFlag = $false; LoopbackExempt = $false; Listeners = @()
        })
        Assert-Match "未把调试参数写入主进程命令行" $dropped
    }
} finally {
    $env:LOCALAPPDATA = $script:OriginalLocalAppData
    Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue
}
Complete-TestRun
