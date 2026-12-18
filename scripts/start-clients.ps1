#Requires -Version 5.1
<#
.SYNOPSIS
    Start the desktop clients with their CDP debug ports (no admin required).

.DESCRIPTION
    Pure ASCII, PowerShell 5.1 / 7 compatible. For each client it clears
    ELECTRON_RUN_AS_NODE for the child process (if that variable is set the
    Electron app degrades to plain node and exits), starts the executable
    with --remote-debugging-port=<port>, then waits for /json/version.

    A client that is ALREADY running without a debug port will not open one;
    exit it completely first and run this script again.

.PARAMETER Client
    all | qwenwork | doubao | qianwen | cherry   (default: all)

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-clients.ps1 -Client all
#>
[CmdletBinding()]
param(
    [ValidateSet('all', 'qwenwork', 'doubao', 'qianwen', 'cherry')]
    [string]$Client = 'all',
    [int]$WaitSec = 25
)

$ErrorActionPreference = 'Continue'
$fail = 0

function Test-CdpUp([int]$port) {
    try {
        $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/json/version" -f $port) -TimeoutSec 2 -UseBasicParsing
        return ($r.StatusCode -eq 200)
    } catch { return $false }
}

function Find-LatestExe([string]$base, [string]$name) {
    if (-not (Test-Path -LiteralPath $base)) { return $null }
    $direct = Join-Path $base $name
    if (Test-Path -LiteralPath $direct) { return $direct }
    $best = $null; $bestMs = -1
    foreach ($d in (Get-ChildItem -LiteralPath $base -Directory -ErrorAction SilentlyContinue)) {
        $cand = Join-Path $d.FullName $name
        if (Test-Path -LiteralPath $cand) {
            $ms = (Get-Item -LiteralPath $cand).LastWriteTimeUtc.Ticks
            if ($ms -gt $bestMs) { $best = $cand; $bestMs = $ms }
        }
    }
    return $best
}

function Start-WithCdp([string]$label, [string]$exe, [string]$extraArgs, [int]$port) {
    if (Test-CdpUp $port) {
        Write-Host ("OK   {0}: port {1} already up" -f $label, $port) -ForegroundColor Green
        return
    }
    if ($null -eq $exe -or -not (Test-Path -LiteralPath $exe)) {
        Write-Host ("FAIL {0}: exe not found ({1})" -f $label, $exe) -ForegroundColor Red
        $script:fail = 1
        return
    }
    $cmdLine = 'set "ELECTRON_RUN_AS_NODE=" && start "" "' + $exe + '" --remote-debugging-port=' + $port + ' ' + $extraArgs
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', $cmdLine -WorkingDirectory $env:TEMP -WindowStyle Hidden | Out-Null
    $deadline = (Get-Date).AddSeconds($WaitSec)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 2
        if (Test-CdpUp $port) {
            Write-Host ("OK   {0}: port {1} is up ({2})" -f $label, $port, $exe) -ForegroundColor Green
            return
        }
    }
    Write-Host ("FAIL {0}: port {1} did not open in {2}s. If the app was already running without a debug port, exit it fully and retry." -f $label, $port, $WaitSec) -ForegroundColor Red
    $script:fail = 1
}

$local = $env:LOCALAPPDATA

if ($Client -eq 'all' -or $Client -eq 'qwenwork') {
    $exe = Join-Path $local 'Programs\QwenWorkCN\Launcher.exe'
    Start-WithCdp 'qwenwork (QwenWorkCN)' $exe '' 9334
}
if ($Client -eq 'all' -or $Client -eq 'doubao') {
    $exe = Join-Path $local 'Doubao\Application\app\Doubao.exe'
    Start-WithCdp 'doubao-cdp (Doubao)' $exe '--remote-allow-origins=*' 9444
}
if ($Client -eq 'all' -or $Client -eq 'qianwen') {
    $exe = Join-Path $local 'Programs\Qianwen\Qianwen.exe'
    Start-WithCdp 'qianwen (Qianwen)' $exe '' 9333
}
if ($Client -eq 'all' -or $Client -eq 'cherry') {
    $exe = Join-Path $local 'Programs\Cherry Studio\Cherry Studio.exe'
    Start-WithCdp 'cherry (Cherry Studio)' $exe '' 9442
}

Write-Host 'DSH needs no flag: its bridge port is read from %USERPROFILE%\.dsh\agents-anywhere\bridge\endpoint.json'
if ($fail -ne 0) { exit 1 }
exit 0