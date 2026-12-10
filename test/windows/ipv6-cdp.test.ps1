param([ValidateRange(1024, 65535)][int]$Port)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "TestHelpers.ps1")
$repositoryRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
. (Join-Path $repositoryRoot "scripts\windows\lib\entrypoints.ps1")

$app = [pscustomobject]@{ Kind = "Win32"; ExecutablePath = "C:\Program Files\Codex\Codex.exe"; InstallPath = "C:\Program Files\Codex" }
$live = [pscustomobject]@{ Id = 4242; Path = $app.ExecutablePath; ProcessName = "Codex"; HasExited = $false }

Test-Case "PowerShell reaches a real IPv6-only CDP HTTP fixture" {
    Assert-True (Test-CdpEndpoint -Port $Port)
}
Test-Case "PowerShell discovers the main among multiple renderers on a real IPv6-only HTTP fixture" {
    Assert-True (Test-HeiGeCodexMainRenderer -Port $Port)
    $ready = Wait-HeiGeCodexMainRenderer -Port $Port -AppInfo $app `
        -SleepProvider { throw "the existing main renderer must be detected immediately" } `
        -ShowWindowProvider { param($Info) $false }
    Assert-True $ready.Ready
    Assert-Equal 1 $ready.Attempts
}
Test-Case "renderer discovery also accepts one-element JSON target arrays" {
    function Invoke-HeiGeLoopbackCdpRequest {
        '[{"type":"page","url":"app://-/index.html"}]'
    }
    Assert-True (Test-HeiGeCodexMainRenderer -Port $Port)
}
Test-Case "renderer discovery rejects malformed JSON and non-array or coerced target shapes" {
    function Invoke-HeiGeLoopbackCdpRequest { $script:RendererFixtureJson }
    foreach ($json in @(
        '{"type":"page","url":"app://-/index.html"}',
        '[]', 'null', '[',
        '[null,[],"app://-/index.html"]',
        '[{"type":["page"],"url":"app://-/index.html"}]',
        '[{"type":"page","url":["app://-/index.html"]}]'
    )) {
        $script:RendererFixtureJson = $json
        Assert-False (Test-HeiGeCodexMainRenderer -Port $Port) "unexpected renderer accepted: $json"
    }
}
Test-Case "renderer discovery retains exact URL and page-type checks" {
    function Invoke-HeiGeLoopbackCdpRequest { $script:RendererFixtureJson }
    foreach ($target in @(
        @{ type = "page"; url = "app://-/index.html?initialRoute=%2Favatar-overlay" },
        @{ type = "page"; url = "app://-/index.html?initialRoute=%2Fsettings" },
        @{ type = "page"; url = "app://-/index.html#fragment" },
        @{ type = "page"; url = "app://-/INDEX.html" },
        @{ type = "page"; url = "app://foreign/index.html" },
        @{ type = "page"; url = "https://example.invalid/index.html" },
        @{ type = "worker"; url = "app://-/index.html" },
        @{ type = "PAGE"; url = "app://-/index.html" }
    )) {
        $script:RendererFixtureJson = ConvertTo-Json -InputObject @($target) -Compress
        Assert-False (Test-HeiGeCodexMainRenderer -Port $Port) "unexpected renderer accepted: $script:RendererFixtureJson"
    }
}
Test-Case "owner discovery discards dead IPv4 rows and retains the live IPv6 owner" {
    $owners = @(Get-DefaultCdpOwners -Port $Port -ConnectionProvider {
        param($Value)
        [pscustomobject]@{ OwningProcess = 99999; LocalAddress = "127.0.0.1"; LocalPort = $Value }
        [pscustomobject]@{ OwningProcess = 4242; LocalAddress = "::1"; LocalPort = $Value }
    } -ProcessProvider { param($Value) if ($Value -eq 4242) { $live } })
    Assert-Equal 1 $owners.Count
    Assert-Equal 4242 $owners[0].Id
    Assert-Equal "::1" $owners[0].LocalAddress
}
Test-Case "both loopback families must belong to the same application process" {
    $owner = Get-CdpOwner -Port $Port -App $app -ProcessProvider {
        param($Value)
        [pscustomobject]@{ Id = 4242; Path = $app.ExecutablePath; ProcessName = "Codex"; LocalAddress = "127.0.0.1"; LocalPort = $Value }
        [pscustomobject]@{ Id = 4242; Path = $app.ExecutablePath; ProcessName = "Codex"; LocalAddress = "::1"; LocalPort = $Value }
    }
    Assert-Equal 4242 $owner.Id
}
Test-Case "a different process on the other family is never accepted" {
    Assert-Throws {
        Get-CdpOwner -Port $Port -App $app -ProcessProvider {
            param($Value)
            [pscustomobject]@{ Id = 4242; Path = $app.ExecutablePath; ProcessName = "Codex"; LocalAddress = "::1"; LocalPort = $Value }
            [pscustomobject]@{ Id = 5252; Path = "C:\foreign\Codex.exe"; ProcessName = "Codex"; LocalAddress = "127.0.0.1"; LocalPort = $Value }
        }
    } "CDP"
}
Test-Case "wildcard and mapped IPv6 listeners are refused" {
    foreach ($address in @("::", "::ffff:127.0.0.1", "0.0.0.0")) {
        Assert-Throws {
            Get-CdpOwner -Port $Port -App $app -ProcessProvider {
                param($Value)
                [pscustomobject]@{ Id = 4242; Path = $app.ExecutablePath; ProcessName = "Codex"; LocalAddress = $address; LocalPort = $Value }
            }
        } "CDP"
    }
}
Test-Case "a reachable endpoint with an invalid owner is not diagnosed as loopback isolation" {
    $store = [pscustomobject]@{ Kind = "StoreAumid"; Aumid = "OpenAI.Codex_test!App"; InstallPath = "C:\Store\Codex" }
    $diagnosis = Get-HeiGeCdpLaunchDiagnosis -Port $Port -AppInfo $store `
        -EndpointProvider { param($Value) $true } -OwnerProvider { throw "foreign owner" } `
        -ConnectionProvider { @() } -ProcessProvider { @() } -LoopbackStatusProvider { "" }
    Assert-True $diagnosis.EndpointReachable
    Assert-True $diagnosis.OwnerValidationFailed
    Assert-False $diagnosis.HttpReady
    $message = Format-HeiGeCdpLaunchFailure -Diagnosis $diagnosis -AppInfo $store -Port $Port
    $abort = Resolve-HeiGeBootstrapAbortClass -Doctor $null -ErrorObject $message
    Assert-Equal "abort-ambiguous" $abort.Class
}
Complete-TestRun
