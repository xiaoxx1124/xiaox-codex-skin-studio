param(
    [ValidateSet('Inspect', 'Enable', 'Disable')][string]$Action = 'Inspect',
    [Parameter(Mandatory = $true)][ValidateSet('codex-desktop', 'workbuddy')][string]$Target,
    [Parameter(Mandatory = $true)][string]$PayloadBase64,
    [switch]$Elevated
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
. (Join-Path $PSScriptRoot 'lib\powershell-modules.ps1')
Repair-HeiGeWindowsPowerShellModulePath | Out-Null
if ($PayloadBase64.Length -gt 32768) { throw 'Update protection payload exceeds its limit.' }
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
$stateRoot = [IO.Path]::GetFullPath([string]$payload.stateRoot)
if ($stateRoot -cne [string]$payload.stateRoot -or $stateRoot.StartsWith('\\') -or $stateRoot.IndexOfAny([char[]]@([char]0, [char]13, [char]10)) -ge 0) { throw 'Invalid update protection state directory.' }
$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
if ($payload.PSObject.Properties['callerSid']) {
    if ([string]$payload.callerSid -cne $userSid.Value) { throw 'Administrator approval must use the same Windows account as the manager; no other account state was changed.' }
} else {
    if ($Elevated) { throw 'The original caller identity is missing from the elevated request.' }
    $payload | Add-Member -MemberType NoteProperty -Name 'callerSid' -Value $userSid.Value
}
$recordPath = Join-Path $stateRoot ('managed-update-protection-' + $Target + '.json')
$storeKey = 'HKLM:\SOFTWARE\Policies\Microsoft\WindowsStore'
$denyRights = [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles
$inheritance = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit

function Assert-NoReparsePath([string]$Path, [bool]$MustExist = $false) {
    if (-not [IO.Path]::IsPathRooted($Path) -or [IO.Path]::GetFullPath($Path) -cne $Path -or $Path.StartsWith('\\')) { throw 'A canonical local path is required.' }
    $cursor = $Path
    $first = $true
    while ($cursor) {
        if (Test-Path -LiteralPath $cursor) {
            $item = Get-Item -LiteralPath $cursor -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Update protection refuses reparse points.' }
            if ($first -and -not $item.PSIsContainer) { throw 'Update cache must be a directory.' }
        } elseif ($first -and $MustExist) { throw 'Update protection state directory does not exist.' }
        $first = $false
        $parent = Split-Path -Path $cursor -Parent
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
}

Assert-NoReparsePath $stateRoot $true

function Read-Record {
    if (-not (Test-Path -LiteralPath $recordPath)) { return $null }
    $recordItem = Get-Item -LiteralPath $recordPath -Force
    if ($recordItem.PSIsContainer -or ($recordItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $recordItem.Length -gt 131072) { throw 'Invalid update protection recovery record.' }
    $record = Get-Content -LiteralPath $recordPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($record.schemaVersion -ne 1 -or $record.target -cne $Target -or $record.userSid -cne $userSid.Value) { throw 'Update protection record identity does not match.' }
    return $record
}

function Write-Record($Record) {
    $temporary = Join-Path $stateRoot ('.update-protection-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporary, (ConvertTo-Json -InputObject $Record -Depth 12 -Compress), (New-Object Text.UTF8Encoding($false)))
        $acl = New-Object Security.AccessControl.FileSecurity
        $acl.SetAccessRuleProtection($true, $false)
        $acl.SetOwner($userSid)
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($userSid, [Security.AccessControl.FileSystemRights]::FullControl, [Security.AccessControl.AccessControlType]::Allow)))
        Set-Acl -LiteralPath $temporary -AclObject $acl
        Move-Item -LiteralPath $temporary -Destination $recordPath -Force
    } finally { if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force } }
}

function Remove-Record { if (Test-Path -LiteralPath $recordPath) { Remove-Item -LiteralPath $recordPath -Force } }

function Result([bool]$Supported, [bool]$Active, [bool]$Owned, [string]$Status, [string]$Reason, [string]$Details = '') {
    return [pscustomobject][ordered]@{ schemaVersion = 1; target = $Target; supported = $Supported; active = $Active; owned = $Owned; status = $Status; reason = $Reason; scope = $(if ($Target -eq 'codex-desktop') { 'all-store-apps' } else { 'workbuddy-cache' }); requiresElevation = ($Target -eq 'codex-desktop'); details = $Details }
}

function Get-WorkBuddyCachePaths {
    if ($null -eq $payload.workBuddy) { return @() }
    $roots = @($payload.workBuddy.temporaryRoots)
    if ($roots.Count -lt 1 -or $roots.Count -gt 8) { throw 'Invalid WorkBuddy cache roots.' }
    $names = @('workbuddy-update-x64', 'workbuddy-update-x64-workbuddy', 'workbuddy-update-arm64', 'workbuddy-update-arm64-workbuddy')
    $paths = New-Object 'Collections.Generic.List[string]'
    foreach ($root in $roots) {
        $base = [IO.Path]::GetFullPath([string]$root)
        Assert-NoReparsePath $base
        $drive = New-Object IO.DriveInfo([IO.Path]::GetPathRoot($base))
        if ($drive.DriveType -ne [IO.DriveType]::Fixed) { throw 'WorkBuddy cache roots must be on a local fixed drive.' }
        foreach ($name in $names) {
            $path = Join-Path $base $name
            Assert-NoReparsePath $path
            if (-not $paths.Contains($path)) { $paths.Add($path) }
        }
    }
    return @($paths.ToArray())
}

function Assert-RecordedCachePath([string]$Path) {
    if ((Split-Path -Path $Path -Leaf) -notmatch '^workbuddy-update-(?:x64|arm64)(?:-workbuddy)?$') { throw 'Recovery record contains an unexpected cache path.' }
    Assert-NoReparsePath $Path $true
}

function Get-CacheDacl([string]$Path) { return (Get-Acl -LiteralPath $Path).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) }

function Has-WriteDeny([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return $false }
    $acl = Get-Acl -LiteralPath $Path
    foreach ($rule in $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])) {
        if ($rule.IdentityReference -eq $userSid -and $rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Deny -and ($rule.FileSystemRights -band $denyRights) -eq $denyRights -and $rule.InheritanceFlags -eq $inheritance -and $rule.PropagationFlags -eq [Security.AccessControl.PropagationFlags]::None) { return $true }
    }
    return $false
}

function Test-PendingPackages([string[]]$Paths) {
    foreach ($path in $Paths) {
        if (Test-Path -LiteralPath $path) {
            foreach ($item in Get-ChildItem -LiteralPath $path -Force) {
                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -or $item.Name -match '(?i)\.(exe|tmp|part)$') { return $true }
            }
        }
    }
    return $false
}

function Inspect-WorkBuddy {
    $record = Read-Record
    if ($null -eq $payload.workBuddy) {
        return Result $false $false ($null -ne $record) $(if ($record) { 'recovery-needed' } else { 'unsupported' }) ([string]$payload.probeError) '可恢复已有缓存权限备份；未知更新器不会被标为已接管。'
    }
    $paths = @(Get-WorkBuddyCachePaths)
    if ($paths.Count -lt 1) { return Result $false $false $false 'unsupported' '没有可验证的 WorkBuddy 更新缓存目录。' }
    $signature = Get-AuthenticodeSignature -LiteralPath ([string]$payload.workBuddy.executablePath)
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Tencent Technology \(Shenzhen\) Company Limited(?:,|$)') { return Result $false $false ($null -ne $record) 'unsupported' 'WorkBuddy 可执行文件的腾讯签名未通过验证。' }
    if ($record -and $record.phase -ne 'protected') { return Result $true $false $true 'recovery-needed' '上次更新保护事务未完成，请先解除保护恢复原权限。' }
    if (Test-PendingPackages $paths) { return Result $true $false ($null -ne $record) 'pending-package' '发现已有更新包或不明缓存内容，尚未接管；请先处理待安装更新。' '管理器不会删除更新包，也不会强杀正在运行的安装程序。' }
    $allDenied = $true
    foreach ($path in $paths) { if (-not (Has-WriteDeny $path)) { $allDenied = $false } }
    $owned = $null -ne $record
    if ($owned) {
        $recordedPaths = @($record.paths | ForEach-Object { [string]$_.path })
        if ((($paths | Sort-Object) -join "`n") -cne (($recordedPaths | Sort-Object) -join "`n")) { return Result $true $false $true 'conflict' 'WorkBuddy 缓存环境已变化，请先恢复原保护再重新接管。' }
    }
    return Result $true $allDenied $owned $(if ($allDenied) { 'protected' } else { 'available' }) $(if ($allDenied) { '已验证 WorkBuddy 更新缓存禁止当前用户写入。' } else { '可接管已验证的 WorkBuddy 安装器缓存。' }) '仅阻止已核实缓存路径中的后台更新包写入；保留主程序联网和目录读取。TEMP、自定义用户数据目录或更新器改变后需要重新检查。'
}

function Restore-WorkBuddy($Record) {
    foreach ($entry in @($Record.paths)) {
        $path = [string]$entry.path
        Assert-RecordedCachePath $path
        $actual = Get-CacheDacl $path
        if ($actual -cne [string]$entry.originalSddl -and $actual -cne [string]$entry.expectedSddl) { throw 'WorkBuddy cache permissions changed externally; original permissions were not overwritten.' }
    }
    foreach ($entry in @($Record.paths)) {
        $actual = Get-CacheDacl ([string]$entry.path)
        if ($actual -ceq [string]$entry.originalSddl) { continue }
        if ($actual -cne [string]$entry.expectedSddl) { throw 'WorkBuddy cache permissions changed externally while restoring; they were not overwritten.' }
        $acl = Get-Acl -LiteralPath ([string]$entry.path)
        $acl.SetSecurityDescriptorSddlForm([string]$entry.originalSddl, [Security.AccessControl.AccessControlSections]::Access)
        Set-Acl -LiteralPath ([string]$entry.path) -AclObject $acl
        if ((Get-CacheDacl ([string]$entry.path)) -cne [string]$entry.originalSddl) { throw 'Restoring WorkBuddy cache permissions did not verify.' }
    }
}

function Enable-WorkBuddy {
    $before = Inspect-WorkBuddy
    if (-not $before.supported -or $before.status -in @('pending-package', 'conflict', 'recovery-needed')) { throw $before.reason }
    if ($before.active) { return }
    if (Read-Record) { throw 'Existing WorkBuddy protection must be restored before replacing it.' }
    $entries = @()
    foreach ($path in @(Get-WorkBuddyCachePaths)) {
        Assert-NoReparsePath $path
        if (-not (Test-Path -LiteralPath $path)) { New-Item -ItemType Directory -Path $path -Force | Out-Null }
        Assert-NoReparsePath $path $true
        $originalSddl = Get-CacheDacl $path
        $expectedAcl = Get-Acl -LiteralPath $path
        $expectedRule = New-Object Security.AccessControl.FileSystemAccessRule($userSid, $denyRights, $inheritance, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Deny)
        $expectedAcl.AddAccessRule($expectedRule)
        $expectedSddl = $expectedAcl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
        $entries += [pscustomobject]@{ path = $path; originalSddl = $originalSddl; expectedSddl = $expectedSddl; phase = 'pending' }
    }
    $record = [pscustomobject]@{ schemaVersion = 1; target = $Target; userSid = $userSid.Value; phase = 'applying'; paths = $entries }
    Write-Record $record
    try {
        foreach ($entry in $entries) {
            if (Test-PendingPackages @([string]$entry.path)) { throw 'A new installer appeared before cache protection; no package was deleted.' }
            if ((Get-CacheDacl ([string]$entry.path)) -cne [string]$entry.originalSddl) { throw 'WorkBuddy cache permissions changed externally before applying; they were not overwritten.' }
            $acl = Get-Acl -LiteralPath ([string]$entry.path)
            $rule = New-Object Security.AccessControl.FileSystemAccessRule($userSid, $denyRights, $inheritance, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Deny)
            $acl.AddAccessRule($rule)
            $entry.phase = 'writing'
            Write-Record $record
            Set-Acl -LiteralPath ([string]$entry.path) -AclObject $acl
            if ((Get-CacheDacl ([string]$entry.path)) -cne [string]$entry.expectedSddl) { throw 'WorkBuddy cache permissions did not match the prepared deny rule.' }
            $entry.phase = 'applied'
            Write-Record $record
            if (-not (Has-WriteDeny ([string]$entry.path))) { throw 'WorkBuddy cache deny rule did not verify.' }
        }
        if (Test-PendingPackages @($entries | ForEach-Object { [string]$_.path })) { throw 'An installer appeared while applying cache protection; ownership was not claimed.' }
        $record.phase = 'protected'
        Write-Record $record
    } catch {
        $originalError = $_
        try { Restore-WorkBuddy $record; Remove-Record }
        catch { $record.phase = 'recovery-needed'; Write-Record $record; throw 'WorkBuddy protection failed and permissions could not be fully restored; the recovery record was retained.' }
        throw $originalError
    }
}

function Read-StorePolicy {
    if (-not (Test-Path -LiteralPath $storeKey)) { return [pscustomobject]@{ exists = $false; kind = ''; value = $null } }
    $key = Get-Item -LiteralPath $storeKey
    if ($key.GetValueNames() -notcontains 'AutoDownload') { return [pscustomobject]@{ exists = $false; kind = ''; value = $null } }
    return [pscustomobject]@{ exists = $true; kind = $key.GetValueKind('AutoDownload').ToString(); value = $key.GetValue('AutoDownload', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
}

function Test-SameStorePolicy($Left, $Right) {
    if ($null -eq $Left -or $null -eq $Right -or $Left.exists -isnot [bool] -or $Right.exists -isnot [bool] -or $Left.exists -ne $Right.exists) { return $false }
    if (-not $Left.exists) { return $true }
    if ([string]$Left.kind -cne [string]$Right.kind) { return $false }
    return (ConvertTo-Json -InputObject $Left.value -Compress) -ceq (ConvertTo-Json -InputObject $Right.value -Compress)
}

function Get-StoreRecoveryAction($Actual, $Previous) {
    if (Test-SameStorePolicy $Actual $Previous) { return 'already-restored' }
    if (Test-SameStorePolicy $Actual ([pscustomobject]@{ exists = $true; kind = 'DWord'; value = 2 })) { return 'restore' }
    throw 'Store policy changed externally; its current value was not overwritten.'
}

function Inspect-Store {
    $record = Read-Record
    $windows = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $admx = Join-Path $env:SystemRoot 'PolicyDefinitions\WindowsStore.admx'
    $supportedEdition = [string]$windows.EditionID -match '^(Professional(?:N|Education|Workstation)?|Enterprise(?:N|S|SN)?|EducationN?|IoTEnterpriseS?)$'
    $supportedPolicy = $false
    if ($supportedEdition -and [int]$windows.CurrentBuild -ge 10240 -and (Test-Path -LiteralPath $admx)) {
        [xml]$definitions = Get-Content -LiteralPath $admx -Raw
        $policy = @($definitions.policyDefinitions.policies.policy | Where-Object { $_.name -ceq 'DisableAutoInstall' -and $_.key -ceq 'Software\Policies\Microsoft\WindowsStore' -and $_.valueName -ceq 'AutoDownload' })
        $supportedPolicy = $policy.Count -eq 1 -and [string]$policy[0].enabledValue.decimal.value -ceq '2'
    }
    if (-not $supportedPolicy) { return Result $false $false ($null -ne $record) $(if ($record) { 'recovery-needed' } else { 'unsupported' }) '此 Windows 版本或策略定义尚未验证，不会宣称商店自动更新已被阻断。' }
    $storeCodex = $false
    try {
        $storeCodex = @(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop | Where-Object { $_.Publisher -ceq 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' }).Count -gt 0
    } catch { }
    if (-not $storeCodex) {
        foreach ($process in @(Get-Process -Name 'ChatGPT', 'Codex' -ErrorAction SilentlyContinue)) {
            try {
                $executablePath = $process.Path
                if (-not $executablePath -or $executablePath -notmatch '\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\(?:ChatGPT|Codex)\.exe$') { continue }
                $manifestPath = Join-Path (Split-Path -Path (Split-Path -Path $executablePath -Parent) -Parent) 'AppxManifest.xml'
                [xml]$manifest = Get-Content -LiteralPath $manifestPath -Raw
                if ($manifest.Package.Identity.Name -ceq 'OpenAI.Codex' -and $manifest.Package.Identity.Publisher -ceq 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B') { $storeCodex = $true; break }
            } catch { }
        }
    }
    if (-not $storeCodex) { return Result $false $false ($null -ne $record) $(if ($record) { 'recovery-needed' } else { 'unsupported' }) '未检测到已核实身份的 Codex Microsoft Store 安装；商店策略不能控制其他渠道的更新器。' }
    $value = Read-StorePolicy
    $active = $value.exists -and $value.kind -ceq 'DWord' -and [long]$value.value -eq 2
    if ($record -and -not $active) { return Result $true $false $true 'conflict' '商店策略已被其他工具或组织策略修改，尚未覆盖它。' '恢复时也不会覆盖外部改动。' }
    return Result $true $active ($null -ne $record) $(if ($active) { 'protected' } else { 'available' }) $(if ($active) { '已读取并验证系统策略关闭 Microsoft Store 自动下载和安装应用更新。' } else { '可通过系统策略关闭 Microsoft Store 自动下载和安装应用更新。' }) '影响本机所有 Microsoft Store 应用，不能只针对 Codex；需要管理员权限。它不阻止用户手动安装，也不回滚已经进入安装阶段的事务。组织管理策略可能再次覆盖该设置。'
}

function Is-Administrator {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-ElevatedAction {
    $powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if ($PSCommandPath.Contains('"') -or -not (Test-Path -LiteralPath $powerShell -PathType Leaf)) { throw 'Trusted PowerShell launcher is unavailable.' }
    $elevatedPayload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $payload -Depth 8 -Compress)))
    $arguments = @('-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'), '-Action', $Action, '-Target', $Target, '-PayloadBase64', $elevatedPayload, '-Elevated')
    try { $process = Start-Process -FilePath $powerShell -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait -PassThru }
    catch { throw 'Administrator approval was cancelled or unavailable; update protection was not changed.' }
    if ($process.ExitCode -ne 0) { throw 'Elevated update protection failed; inspect its current state before retrying.' }
}

if ($Target -eq 'codex-desktop' -and $Action -ne 'Inspect') {
    if ([string]$payload.acknowledgedScope -cne 'all-store-apps') { throw 'Explicit confirmation of the all-store-apps scope is required.' }
    if (-not (Is-Administrator)) {
        if ($Elevated) { throw 'Administrator privileges were not obtained.' }
        Invoke-ElevatedAction
        $result = Inspect-Store
        [Console]::Out.Write((ConvertTo-Json -InputObject $result -Depth 8 -Compress))
        exit 0
    }
}

if ($Target -eq 'workbuddy') {
    if ($Action -eq 'Enable') { Enable-WorkBuddy }
    if ($Action -eq 'Disable') {
        $record = Read-Record
        if (-not $record) { throw 'This manager does not own WorkBuddy cache protection and cannot remove it.' }
        Restore-WorkBuddy $record
        Remove-Record
    }
    $result = Inspect-WorkBuddy
} else {
    if ($Action -eq 'Enable') {
        $before = Inspect-Store
        if (-not $before.supported -or $before.status -eq 'conflict') { throw $before.reason }
        if (-not $before.active) {
            $previous = Read-StorePolicy
            $record = [pscustomobject]@{ schemaVersion = 1; target = $Target; userSid = $userSid.Value; phase = 'applying'; previous = $previous }
            Write-Record $record
            if (-not (Test-Path -LiteralPath $storeKey)) { New-Item -Path $storeKey -Force | Out-Null }
            New-ItemProperty -LiteralPath $storeKey -Name 'AutoDownload' -PropertyType DWord -Value 2 -Force | Out-Null
            $actual = Read-StorePolicy
            if (-not ($actual.exists -and $actual.kind -ceq 'DWord' -and [long]$actual.value -eq 2)) { throw 'Store update policy write did not verify.' }
            $record.phase = 'protected'
            Write-Record $record
        }
    }
    if ($Action -eq 'Disable') {
        $record = Read-Record
        if (-not $record) { throw 'This manager does not own the Store policy and cannot remove another policy.' }
        $actual = Read-StorePolicy
        if ((Get-StoreRecoveryAction $actual $record.previous) -ceq 'restore') {
            if ($record.previous.exists) {
                if ([string]$record.previous.kind -notin @('String', 'ExpandString', 'Binary', 'DWord', 'MultiString', 'QWord')) { throw 'Original Store registry value type is invalid.' }
                $originalValue = $record.previous.value
                switch ([string]$record.previous.kind) {
                    'String' { $originalValue = [string]$originalValue }
                    'ExpandString' { $originalValue = [string]$originalValue }
                    'Binary' { $originalValue = [byte[]]@($originalValue) }
                    'DWord' { $originalValue = [int]$originalValue }
                    'MultiString' { $originalValue = [string[]]@($originalValue) }
                    'QWord' { $originalValue = [long]$originalValue }
                }
                New-ItemProperty -LiteralPath $storeKey -Name 'AutoDownload' -PropertyType ([string]$record.previous.kind) -Value $originalValue -Force | Out-Null
            } else { Remove-ItemProperty -LiteralPath $storeKey -Name 'AutoDownload' }
            $restored = Read-StorePolicy
            if (-not (Test-SameStorePolicy $restored $record.previous)) { throw 'Restoring the original Store policy did not verify.' }
        }
        Remove-Record
    }
    $result = Inspect-Store
}

[Console]::Out.Write((ConvertTo-Json -InputObject $result -Depth 8 -Compress))
