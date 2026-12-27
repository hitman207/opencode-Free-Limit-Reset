<#
.SYNOPSIS
    Elevated application wrapper for the WARP reset utility.

.DESCRIPTION
    Forwards -Mode / -Proxy (or -RestoreId) to the reset. When called without
    administrator rights it relaunches itself with Start-Process -Verb RunAs,
    writes the elevated child's output to a temp log, prints that log and exits
    with the child's exit code. -RestoreId restores a backup via Restore-WarpBackup
    from lib\WarpReset.psm1 instead of running a reset.

    Windows PowerShell 5.1 compatible. Never prints license/secret values.
#>
param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string]$Mode = 'Full',
    [string]$Proxy,
    [string]$RestoreId,
    # Internal: set by the elevated relaunch. Carries the log path and marks the child run.
    [string]$InternalLogPath
)

$ErrorActionPreference = 'Continue'

function Protect-WarpApplyText {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return $Text }
    $t = $Text -replace '(?i)(://)[^/@\s]+@', '$1<redacted>@'
    $t = $t -replace '(?i)(license["''\s:=]{0,6})([^"''\s,;}&]{1,})', '$1<redacted>'
    return $t
}

$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) 'opencode'
$isElevatedChild = $PSBoundParameters.ContainsKey('InternalLogPath') -and -not [string]::IsNullOrWhiteSpace($InternalLogPath)
if ($isElevatedChild) {
    $logPath = $InternalLogPath
} else {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $logPath = Join-Path -Path $tempDir -ChildPath ('warpkit-warp-' + $stamp + '.log')
}
$logDir = Split-Path -Path $logPath -Parent
if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}
$exitSidecar = $logPath + '.exit'

$principal = New-Object -TypeName 'System.Security.Principal.WindowsPrincipal' -ArgumentList ([System.Security.Principal.WindowsIdentity]::GetCurrent())
$isAdmin = $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $isAdmin -and -not $isElevatedChild) {
    # Parent: relaunch elevated. -Verb RunAs cannot redirect streams, so the
    # elevated child writes its own output to $logPath (passed via -InternalLogPath)
    # and its exit code to a sidecar beside that log (RunAs ExitCode is unreliable).
    $scriptQuoted = '"' + $PSCommandPath + '"'
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptQuoted,
                 '-InternalLogPath', ('"' + $logPath + '"'), '-Mode', $Mode)
    if (-not [string]::IsNullOrWhiteSpace($Proxy))     { $argList += @('-Proxy', ('"' + $Proxy + '"')) }
    if (-not [string]::IsNullOrWhiteSpace($RestoreId)) { $argList += @('-RestoreId', ('"' + $RestoreId + '"')) }
    Remove-Item -LiteralPath $exitSidecar -Force -ErrorAction SilentlyContinue
    $proc = $null
    try {
        $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs -Wait -PassThru -ErrorAction Stop
    } catch {
        $msg = Protect-WarpApplyText -Text ('Elevation failed: ' + $_.Exception.Message)
        Write-Host $msg
        if (-not (Test-Path -LiteralPath $logPath)) { Set-Content -LiteralPath $logPath -Value $msg -Encoding UTF8 }
        Remove-Item -LiteralPath $exitSidecar -Force -ErrorAction SilentlyContinue
        exit 2
    }
    $childExit = $null
    if (Test-Path -LiteralPath $exitSidecar -PathType Leaf) {
        $raw = Get-Content -LiteralPath $exitSidecar -Raw -ErrorAction SilentlyContinue
        if ($null -ne $raw) {
            $raw = ([string]$raw).Trim()
            if ($raw -match '^-?\d+$') { $childExit = [int]$raw }
        }
    }
    if ($null -eq $childExit -and $null -ne $proc) {
        try { $childExit = $proc.ExitCode } catch { $childExit = $null }
    }
    if ($null -eq $childExit) { $childExit = 1 }
    $childExit = [int]$childExit
    Remove-Item -LiteralPath $exitSidecar -Force -ErrorAction SilentlyContinue
    Write-Host ('Log: ' + $logPath)
    if (Test-Path -LiteralPath $logPath) {
        foreach ($line in (Get-Content -LiteralPath $logPath)) {
            Write-Host (Protect-WarpApplyText -Text ([string]$line))
        }
    }
    exit $childExit
}

# Elevated child (or an already-elevated direct invocation).
$exitCode = 0
try {
    if (-not [string]::IsNullOrWhiteSpace($RestoreId)) {
        $modulePath = Join-Path -Path $PSScriptRoot -ChildPath 'lib\WarpReset.psm1'
        $proxyValue = if (-not [string]::IsNullOrWhiteSpace($Proxy)) { $Proxy }
                      elseif ($env:HTTPS_PROXY) { $env:HTTPS_PROXY }
                      else { 'http://127.0.0.1:40000' }
        $cfg = @{
            Apply          = $true
            Mode           = 'Full'
            Proxy          = $proxyValue
            InstallRoot    = 'C:\Program Files\Cloudflare\Cloudflare WARP'
            ConfigRoot     = 'C:\ProgramData\Cloudflare'
            StateRoot      = 'C:\ProgramData\WarpReset'
            ServiceName    = 'CloudflareWARP'
            Procs          = @('Cloudflare WARP', 'warp-svc', 'warp-dex', 'warp-diag', 'warp-updater')
            SetSystemProxy = $false
            Quiet          = $false
        }

        # Inline snippet: import the module and restore the requested backup.
        $restoreBlock = {
            param([string]$Id, [string]$ModulePath, [hashtable]$Config)
            Import-Module -Name $ModulePath -Force -DisableNameChecking

            $backupRoot = Join-Path -Path ([string]$Config.StateRoot) -ChildPath 'backups'
            if (-not (Test-Path -LiteralPath $backupRoot -PathType Container)) {
                throw ('No backups found under ' + $backupRoot)
            }
            $candidates = @(Get-ChildItem -LiteralPath $backupRoot -Directory -ErrorAction Stop | Sort-Object -Property Name -Descending)
            $selected = $null
            if ($Id -ieq 'last') {
                $selected = $candidates | Select-Object -First 1
            } else {
                $selected = $candidates | Where-Object { $_.Name -match ('-' + [regex]::Escape($Id) + '$') } | Select-Object -First 1
                if ($null -eq $selected) {
                    foreach ($c in $candidates) {
                        $mf = Join-Path -Path $c.FullName -ChildPath 'manifest.json'
                        if (Test-Path -LiteralPath $mf -PathType Leaf) {
                            $m = Get-Content -LiteralPath $mf -Raw | ConvertFrom-Json
                            if ([string]$m.id -eq $Id) { $selected = $c; break }
                        }
                    }
                }
            }
            if ($null -eq $selected) { throw ('Backup ''' + $Id + ''' was not found under ' + $backupRoot) }

            $manifestPath = Join-Path -Path $selected.FullName -ChildPath 'manifest.json'
            if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
                throw ('manifest.json is missing in ' + $selected.FullName)
            }
            $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json

            # Restore-WarpBackup needs Path plus files carrying Source/Backup/Hash.
            # The manifest stores lowercase sha256, so map it into a usable backup object.
            $backupObj = @{
                Id                 = [string]$manifest.id
                Path               = $selected.FullName
                Created            = [string]$manifest.created
                Status             = [string]$manifest.status
                ServiceStartType   = [string]$manifest.serviceStartType
                ServiceStartConfig = [string]$manifest.serviceStartConfig
                ServiceRunning     = [bool]$manifest.serviceRunning
                WinHttpProxy       = [string]$manifest.winHttpProxy
                Files              = @($manifest.files | ForEach-Object {
                    @{ Source = [string]$_.source; Backup = [string]$_.backup; Hash = [string]$_.sha256 }
                })
            }
            Restore-WarpBackup -Config $Config -Backup $backupObj
        }

        & $restoreBlock -Id $RestoreId -ModulePath $modulePath -Config $cfg *>&1 |
            ForEach-Object { Protect-WarpApplyText -Text ([string]$_) } |
            Tee-Object -FilePath $logPath
        $exitCode = 0
    }
    else {
        $resetScript = Join-Path -Path $PSScriptRoot -ChildPath 'warp-reset.ps1'
        $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $resetScript + '"'),
                     '-Apply', '-Mode', $Mode)
        if (-not [string]::IsNullOrWhiteSpace($Proxy)) { $argList += @('-Proxy', ('"' + $Proxy + '"')) }
        & powershell.exe @argList 2>&1 |
            ForEach-Object { Protect-WarpApplyText -Text ([string]$_) } |
            Tee-Object -FilePath $logPath
        $exitCode = $LASTEXITCODE
    }
} catch {
    $msg = Protect-WarpApplyText -Text ($_.Exception.Message)
    $msg | Tee-Object -FilePath $logPath -Append
    $exitCode = 1
} finally {
    if ($null -eq $exitCode) { $exitCode = 1 }
    if ($isElevatedChild) {
        try { Set-Content -LiteralPath $exitSidecar -Value ([string]$exitCode) -NoNewline -Force -ErrorAction Stop } catch {}
    }
}

exit $exitCode
