#Requires -Version 5.1
<#
.SYNOPSIS
    Install moa-kit on Windows 10 / Windows 11 (PowerShell 5.1 or PowerShell 7).

.DESCRIPTION
    This script is intentionally ASCII-only and PowerShell 5.1 compatible:
    no ternary operator, no null-coalescing, no '&&'. It does four things:
      1. verify prerequisites (Node.js >= 20, 22 for CDP; optional Python 3.9+)
      2. write %USERPROFILE%\.moa\config.json from moa.config.example.json (if absent)
      3. create a 'moa' shim in %USERPROFILE%\.moa\bin and append it to the user PATH
      4. generate the ledger key pair + machine-level anchor (node bin/moa.mjs init)

.PARAMETER Prefix
    Install prefix for config + shim. Default: %USERPROFILE%\.moa

.PARAMETER SkipInit
    Skip key generation. Use this when the machine already has a key that must not be rotated.

.PARAMETER NoPath
    Do not touch the user PATH; print the command to add instead.

EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
    # Windows 11 Home defaults to ExecutionPolicy Restricted: run with -ExecutionPolicy Bypass
    # as above, or once run: Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
#>
[CmdletBinding()]
param(
    [string]$Prefix = (Join-Path $env:USERPROFILE '.moa'),
    [switch]$SkipInit,
    [switch]$NoPath
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$fail = 0

function Write-Step([string]$msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host "    OK   $msg" -ForegroundColor Green }
function Write-Warn2([string]$msg) { Write-Host "    WARN $msg" -ForegroundColor Yellow }
function Write-Bad([string]$msg) { Write-Host "    FAIL $msg" -ForegroundColor Red; $script:fail = 1 }

Write-Step "1/5 prerequisites (repo: $RepoRoot)"

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $nodeCmd) {
    Write-Bad 'node.exe not found in PATH. Install Node.js 20+ (22 LTS for CDP) and reopen the terminal.'
} else {
    $nodeVer = (& node -v 2>$null)
    if ($null -eq $nodeVer) { $nodeVer = '' }
    $nodeVer = "$nodeVer".Trim()
    if ($nodeVer.StartsWith('v')) { $nodeVer = $nodeVer.Substring(1) }
    if ($nodeVer -notmatch '^(\d+)\.') {
        Write-Bad "node version could not be parsed: '$nodeVer'"
    } else {
        $nodeMajor = [int]$Matches[1]
        if ($nodeMajor -ge 22) { Write-Ok "node v$nodeVer" }
        elseif ($nodeMajor -ge 20) { Write-Warn2 "node v${nodeVer}: CDP channels need >= 22 (global WebSocket); local CLI and HTTP channels work." }
        else { Write-Bad "node v$nodeVer is too old; need >= 20 (22 for CDP channels)." }
    }
}

$py = $null
$pyVers = $null
$pyOld = $null
foreach ($cand in @('python', 'python3')) {
    $c = Get-Command $cand -ErrorAction SilentlyContinue
    if ($null -eq $c) { continue }
    $v = (& $cand -c 'import sys;print(sys.version.split()[0])') 2>$null
    if ($null -eq $v) { continue }
    $v = "$v".Trim()
    $vOk = $false
    if ($v -match '^(\d+)\.(\d+)') {
        if ([int]$Matches[1] -eq 3 -and [int]$Matches[2] -ge 9) { $vOk = $true }
    }
    if ($vOk) { $py = $cand; $pyVers = $v; break }
    if ($null -eq $pyOld) { $pyOld = "$cand $v" }
}
if ($null -ne $py) {
    Write-Ok "python $py ($pyVers)"
} elseif ($null -ne $pyOld) {
    Write-Warn2 "python $pyOld is too old; receipt/pack/sample/ctx need >= 3.9 (install newer or set python in config)."
} else {
    Write-Warn2 'Python 3.9+ not found: receipt/pack/sample/ctx subcommands will be unavailable (node part still works).'
}

$osName = (Get-CimInstance -ClassName Win32_OperatingSystem).Caption
Write-Ok "OS: $osName / PowerShell $($PSVersionTable.PSVersion)"

Write-Step "2/5 config"
New-Item -ItemType Directory -Force -Path $Prefix | Out-Null
$cfgPath = Join-Path $Prefix 'config.json'
if (Test-Path -LiteralPath $cfgPath) {
    Write-Ok "config exists, left untouched: $cfgPath"
} else {
    Copy-Item -LiteralPath (Join-Path $RepoRoot 'moa.config.example.json') -Destination $cfgPath
    Write-Ok "config written: $cfgPath"
}

Write-Step "3/5 shim"
$binDir = Join-Path $Prefix 'bin'
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
$shim = Join-Path $binDir 'moa.cmd'
$launcher = Join-Path $binDir 'moa-launch.mjs'
# Two layers, to dodge the .cmd codepage trap:
#   1) moa.cmd stays pure ASCII and uses %~dp0 to find the launcher next to itself.
#   2) moa-launch.mjs is UTF-8 (Node reads UTF-8 natively) and holds both paths.
# Writing the repo path straight into .cmd breaks twice: ASCIIEncoding turns non-ASCII
# into ???, and an ANSI write mismatches a console running on chcp 65001.
# KEEP THIS FILE PURE ASCII: PS 5.1 parses a BOM-less .ps1 in the ANSI codepage, so a
# non-ASCII character here can swallow a newline and turn the next statement into a comment.
$shimBody = "@echo off`r`nnode `"%~dp0moa-launch.mjs`" %*`r`n"
[IO.File]::WriteAllText($shim, $shimBody, (New-Object Text.ASCIIEncoding))
$repoJson = ConvertTo-Json -InputObject ($RepoRoot.TrimEnd('\')) -Compress
$cfgJson = ConvertTo-Json -InputObject $cfgPath -Compress
$launchBody = @'
// Generated by install.ps1 - do not edit, re-run install to refresh.
import { pathToFileURL } from 'node:url';
const REPO = __REPO__;
const CFG = __CFG__;
process.env.MOA_CONFIG = process.env.MOA_CONFIG || CFG;
await import(pathToFileURL(REPO + '\\bin\\moa.mjs').href);
'@
$launchBody = $launchBody.Replace('__REPO__', $repoJson).Replace('__CFG__', $cfgJson)
[IO.File]::WriteAllText($launcher, $launchBody, (New-Object Text.UTF8Encoding $false))
Write-Ok "shim written: $shim"
Write-Ok "launcher written: $launcher"
# Fail loud: a silently empty shim means the encoding/interpolation path broke,
# and the user only finds out later when "moa" does nothing and returns 0.
if ((Get-Item -LiteralPath $shim).Length -lt 20) { throw "shim looks empty: $shim" }
if ((Get-Item -LiteralPath $launcher).Length -lt 80) { throw "launcher looks truncated: $launcher" }
if (-not ((Get-Content -LiteralPath $launcher -Raw) -match 'pathToFileURL')) { throw "launcher missing its import: $launcher" }

if ($NoPath) {
    Write-Warn2 "PATH untouched. Add manually: $binDir"
} else {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($null -eq $userPath) { $userPath = '' }
    $parts = @($userPath.Split(';') | Where-Object { $_ -ne '' })
    if ($parts -contains $binDir) {
        Write-Ok 'PATH already contains the shim dir'
    } else {
        $newPath = (@($parts) + $binDir) -join ';'
        [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
        Write-Ok "user PATH updated (open a new terminal to pick it up): $binDir"
        # Not setx: setx truncates at 1024 chars and never broadcasts. The registry write
        # above has no 1024 limit, but it still does not reach the CURRENT process, so say so
        # instead of letting the user type "moa" here and get "not recognized".
        Write-Warn2 'this window will not see it yet; use one of these right now:'
        Write-Warn2 "  `"$shim`" doctor"
        Write-Warn2 "  node `"$RepoRoot\bin\moa.mjs`" doctor"
        if ($newPath.Length -gt 4096) { Write-Warn2 "user PATH is now $($newPath.Length) chars - trim stale entries; legacy tools may break above 4096" }
    }
}

if ($fail -ne 0) {
    Write-Host 'PREREQUISITES FAILED: fix the FAIL lines above (for example install Node.js 22 LTS), then rerun.' -ForegroundColor Red
    exit 1
}

Write-Step "4/5 keys and anchor"
if (-not $SkipInit) {
    $existingKeys = Join-Path $env:USERPROFILE '.dsh\keys'
    if (Test-Path -LiteralPath $existingKeys) {
        Write-Warn2 "existing key pair found at $existingKeys; rerun with -SkipInit to keep it (a fresh --force run would rotate keys and break signed rows)"
    }
}
if ($SkipInit) {
    Write-Warn2 'Skipped init (-SkipInit). Run later: moa init --force'
} else {
    & node (Join-Path $RepoRoot 'bin\moa.mjs') init --force
    if ($LASTEXITCODE -ne 0) { Write-Bad "init failed with exit code $LASTEXITCODE" } else { Write-Ok 'key pair + anchor ready' }
}

Write-Step "5/5 doctor"
& node (Join-Path $RepoRoot 'bin\moa.mjs') doctor
$docRc = $LASTEXITCODE
if ($docRc -ne 0) { Write-Warn2 "doctor reported FAIL items (exit $docRc); fix them before first dispatch." }

Write-Host ''
if ($fail -ne 0) {
    Write-Host 'INSTALL INCOMPLETE: fix the FAIL lines above and rerun.' -ForegroundColor Red
    exit 1
}
Write-Host 'INSTALL DONE.' -ForegroundColor Green
Write-Host 'Next:  moa test      (expect ALL PASS)'
Write-Host '       moa probe --all (read-only channel capability probe)'
exit 0