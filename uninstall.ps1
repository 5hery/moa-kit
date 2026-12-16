#Requires -Version 5.1
<#
.SYNOPSIS
    Remove the moa-kit PATH entry and shim. Keys and config are kept by default.

.DESCRIPTION
    ASCII-only and PowerShell 5.1 compatible. The ledger key pair is deliberately
    NOT deleted by default: deleting it breaks every already-signed ledger row.
    Use -PurgeKeys only when you accept that the chain becomes legacy-only.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall.ps1
    # Windows 11 Home defaults to ExecutionPolicy Restricted: run with
    # -ExecutionPolicy Bypass as above, or once run:
    #   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
#>
[CmdletBinding()]
param(
    [string]$Prefix = (Join-Path $env:USERPROFILE '.moa'),
    [switch]$PurgeConfig,
    [switch]$PurgeKeys
)

$ErrorActionPreference = 'Stop'
$binDir = Join-Path $Prefix 'bin'

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($null -eq $userPath) { $userPath = '' }
$parts = @($userPath.Split(';') | Where-Object { $_ -ne '' })
if ($parts -contains $binDir) {
    $newPath = (@($parts | Where-Object { $_ -ne $binDir })) -join ';'
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "PATH entry removed: $binDir" -ForegroundColor Green
} else {
    Write-Host "PATH entry not present: $binDir" -ForegroundColor Yellow
}

$shim = Join-Path $binDir 'moa.cmd'
if (Test-Path -LiteralPath $shim) {
    Remove-Item -LiteralPath $shim -Force
    Write-Host "shim removed: $shim" -ForegroundColor Green
}
$launcher = Join-Path $binDir 'moa-launch.mjs'
if (Test-Path -LiteralPath $launcher) {
    Remove-Item -LiteralPath $launcher -Force
    Write-Host "launcher removed: $launcher" -ForegroundColor Green
}

$machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
if ($machinePath -and ($machinePath.Split(';') -contains $binDir)) {
    Write-Host "WARN: shim dir also present in MACHINE PATH (remove as admin): $binDir" -ForegroundColor Yellow
}

if ($PurgeConfig) {
    $cfg = Join-Path $Prefix 'config.json'
    if (Test-Path -LiteralPath $cfg) { Remove-Item -LiteralPath $cfg -Force; Write-Host "config removed: $cfg" -ForegroundColor Green }
}

$keysCfg = $null
$anchorCfg = $null
$cfgPath = Join-Path $Prefix 'config.json'
if (Test-Path -LiteralPath $cfgPath) {
    try {
        $cfg = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($cfg.keysDir) { $keysCfg = [string]$cfg.keysDir }
        if ($cfg.anchorFile) { $anchorCfg = [string]$cfg.anchorFile }
    } catch { }
}
$keys = if ($keysCfg) { $keysCfg } else { Join-Path $env:USERPROFILE '.dsh\keys' }
$anchor = if ($anchorCfg) { $anchorCfg } else { Join-Path $env:USERPROFILE '.dsh-anchor' }

if ($PurgeKeys) {
    if (Test-Path -LiteralPath $keys) { Remove-Item -LiteralPath $keys -Recurse -Force; Write-Host "keys removed: $keys" -ForegroundColor Yellow }
    if (Test-Path -LiteralPath $anchor) { Remove-Item -LiteralPath $anchor -Recurse -Force; Write-Host "anchor removed: $anchor" -ForegroundColor Yellow }
    Write-Host 'NOTE: existing ledger rows now verify as legacy (E_NO_KEY WARN), not as signed.' -ForegroundColor Yellow
} else {
    Write-Host "key pair kept at $keys (deleting it breaks already-signed rows)" -ForegroundColor Yellow
}

Write-Host 'UNINSTALL DONE.' -ForegroundColor Green
exit 0