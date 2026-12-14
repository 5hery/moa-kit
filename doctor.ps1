#Requires -Version 5.1
<#
.SYNOPSIS
    Thin wrapper: run the environment doctor and propagate its exit code.
    Exit 0 = all checks PASS or WARN; exit 1 = at least one FAIL.
#>
[CmdletBinding()]
param()

$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
& node (Join-Path $RepoRoot 'bin\moa.mjs') doctor
exit $LASTEXITCODE