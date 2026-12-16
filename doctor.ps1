#Requires -Version 5.1
<#
.SYNOPSIS
    Thin wrapper: run the environment doctor and propagate its exit code.
    Exit 0 = all checks PASS or WARN; exit 1 = at least one FAIL.
#>
[CmdletBinding()]
param()

$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host 'node.exe not found in PATH. Install Node.js 20+ (22 LTS for CDP) and reopen the terminal.' -ForegroundColor Red
    exit 2
}
& node (Join-Path $RepoRoot 'bin\moa.mjs') doctor
exit $LASTEXITCODE