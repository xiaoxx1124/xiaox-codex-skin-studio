param(
    [Parameter(Mandatory = $true)]
    [string]$ArchivePath
)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$archiveFile = (Resolve-Path -LiteralPath $ArchivePath).Path
$excludedDirectories = @('node_modules', '.git', '.inspection', '.worktrees', '.staging', '.superpowers')
$excludedFiles = @('SOURCE-BASELINE.json', 'dreamskin-api-sample.json')

function Get-SourceFiles([string]$Directory) {
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Refusing to traverse reparse point: $($item.FullName)"
        }
        if ($item.PSIsContainer) {
            if ($item.Name -notin $excludedDirectories) { Get-SourceFiles $item.FullName }
        } elseif ($item.Name -notin $excludedFiles -and $item.Extension -ne '.log') {
            $item
        }
    }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($archiveFile)
$original = @{}
try {
    $topLevels = @($archive.Entries | ForEach-Object { $_.FullName.Split('/')[0] } | Sort-Object -Unique)
    if ($topLevels.Count -ne 1) { throw 'Expected one archive root' }
    $prefix = $topLevels[0] + '/'
    $archiveEntryCount = $archive.Entries.Count
    foreach ($entry in $archive.Entries) {
        if ($entry.FullName.EndsWith('/')) { continue }
        $relative = $entry.FullName.Substring($prefix.Length)
        if ($relative -match '(^|/)\.\.(/|$)|\\|:' -or $original.ContainsKey($relative)) {
            throw 'Unsafe or duplicate archive path'
        }
        $stream = $entry.Open()
        $hasher = [Security.Cryptography.SHA256]::Create()
        try { $digest = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
        finally { $hasher.Dispose(); $stream.Dispose() }
        $original[$relative] = $digest
    }
} finally { $archive.Dispose() }

$files = @(Get-SourceFiles $projectRoot)
$current = @{}
$changes = [Collections.Generic.List[object]]::new()
foreach ($file in $files) {
    $relative = [IO.Path]::GetRelativePath($projectRoot, $file.FullName).Replace('\', '/')
    $digest = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $current[$relative] = $digest
    if (-not $original.ContainsKey($relative)) {
        $changes.Add([ordered]@{ path = $relative; change = 'added'; sha256 = $digest })
    } elseif ($original[$relative] -ne $digest) {
        $changes.Add([ordered]@{ path = $relative; change = 'modified'; originalSha256 = $original[$relative]; sha256 = $digest })
    }
}
foreach ($relative in $original.Keys) {
    if (-not $current.ContainsKey($relative)) {
        $changes.Add([ordered]@{ path = $relative; change = 'missing'; originalSha256 = $original[$relative] })
    }
}

$javascript = @($files | Where-Object { $_.Extension -eq '.mjs' })
$powerShell = @($files | Where-Object { $_.Extension -eq '.ps1' })
$syntaxFailures = [Collections.Generic.List[object]]::new()
foreach ($file in $javascript) {
    $diagnostic = @(& node --check $file.FullName 2>&1)
    if ($LASTEXITCODE -ne 0) { $syntaxFailures.Add(@{ path = $file.FullName; errors = $diagnostic -join "`n" }) }
}
foreach ($file in $powerShell) {
    $tokens = $null
    $parseErrors = $null
    [void][Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count -gt 0) {
        $syntaxFailures.Add(@{ path = $file.FullName; errors = @($parseErrors | ForEach-Object { $_.Message }) })
    }
}

$report = [ordered]@{
    schemaVersion = 1
    reviewDate = '2026-11-19'
    archive = [ordered]@{
        name = [IO.Path]::GetFileName($archiveFile)
        sha256 = (Get-FileHash -LiteralPath $archiveFile -Algorithm SHA256).Hash.ToLowerInvariant()
        entryCount = $archiveEntryCount
        fileCount = $original.Count
        upstreamVersion = '5.5.18'
        commit = $null
        commitNote = 'Source ZIP contains no Git history; commit not established.'
    }
    excludedDirectories = $excludedDirectories
    excludedFiles = @($excludedFiles + '*.log')
    currentFileCount = $current.Count
    changes = @($changes | Sort-Object { $_.path })
    validation = [ordered]@{
        nodeVersion = (& node --version)
        javascriptSyntaxFiles = $javascript.Count
        powerShellSyntaxFiles = $powerShell.Count
        syntaxFailures = @($syntaxFailures.ToArray())
        forkTestEvidence = 'fork-test.log'
        broadRegressionEvidence = 'broad-regression.log'
        dependencyAuditEvidence = 'dependency-audit.json'
        liveCommunityEvidence = '.inspection/community-smoke-result.json'
        realClientAcceptance = 'not performed'
    }
}
$output = Join-Path $projectRoot 'SOURCE-BASELINE.json'
$report | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $output -Encoding utf8
[pscustomobject]@{
    report = $output
    originalFiles = $original.Count
    changedFiles = @($changes | Where-Object { $_.change -eq 'modified' }).Count
    addedFiles = @($changes | Where-Object { $_.change -eq 'added' }).Count
    missingFiles = @($changes | Where-Object { $_.change -eq 'missing' }).Count
    javascriptSyntaxFiles = $javascript.Count
    powerShellSyntaxFiles = $powerShell.Count
    syntaxFailures = $syntaxFailures.Count
} | ConvertTo-Json
if ($syntaxFailures.Count -gt 0) { exit 1 }
