# Keep Windows PowerShell able to discover its inbox modules even when the
# launcher inherits a PSModulePath intended for PowerShell 7.
function Get-HeiGeWindowsPowerShellModulePath {
    param([AllowNull()][string]$Existing)

    $systemModules = Join-Path $PSHOME "Modules"
    $paths = New-Object 'System.Collections.Generic.List[string]'
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
    foreach ($rawValue in @($systemModules) + @(([string]$Existing) -split ';')) {
        if ($null -eq $rawValue) { continue }
        $candidate = ([string]$rawValue).Trim()
        if (-not $candidate) { continue }
        $candidate = $candidate.TrimEnd([char[]]@('\', '/'))
        if ($candidate -and $seen.Add($candidate)) {
            $paths.Add($candidate) | Out-Null
        }
    }
    return [string]::Join(';', $paths.ToArray())
}

function Repair-HeiGeWindowsPowerShellModulePath {
    param([AllowNull()][string]$Existing)

    if (-not $PSBoundParameters.ContainsKey("Existing")) {
        $Existing = $env:PSModulePath
    }
    $normalized = Get-HeiGeWindowsPowerShellModulePath -Existing $Existing
    if ($env:PSModulePath -cne $normalized) {
        $env:PSModulePath = $normalized
    }
    return $env:PSModulePath
}
