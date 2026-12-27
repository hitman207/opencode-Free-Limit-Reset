param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy,
    [string] $RelaunchExe = '',
    [string[]] $ClientProcesses = @('opencode-desktop', 'opencode-cli'),
    [switch] $DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $RelaunchExe) {
    $RelaunchExe = ''
    try {
        $desktop = @(Get-CimInstance Win32_Process -Filter "Name='opencode-desktop.exe'" -ErrorAction SilentlyContinue |
            Sort-Object CreationDate -Descending | Select-Object -First 1)
        if ($desktop -and $desktop.ExecutablePath -and (Test-Path -LiteralPath ([string]$desktop.ExecutablePath) -PathType Leaf)) {
            $RelaunchExe = [string]$desktop.ExecutablePath
        }
    } catch {}
    if (-not $RelaunchExe) {
        $localAppData = $env:LOCALAPPDATA
        if (-not $localAppData) { $localAppData = Join-Path $env:USERPROFILE 'AppData\Local' }
        $RelaunchExe = Join-Path $localAppData 'Programs\ai.opencode.desktop\opencode-desktop.exe'
    }
}
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$log = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-restart-' + $stamp + '.log')
$childLog = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-progress-' + $stamp + '.log')
$backupLine = ''

try { $Host.UI.RawUI.WindowTitle = 'WARP Kit - usage reset' } catch {}

function Show-Line {
    param([string] $Message)
    Write-Host $Message
    Add-Content -LiteralPath $log -Value $Message -ErrorAction SilentlyContinue
}

function Show-Phase {
    param([int] $Number, [string] $Title)
    Show-Line ''
    Show-Line ('[' + $Number + '/3] ' + $Title)
}

Show-Line '============================================================'
Show-Line '  WARP KIT  |  USAGE RESET  |  close -> reset -> reopen'
Show-Line '============================================================'

if ($DryRun) {
    Show-Phase 1 'Would close OpenCode'
    Show-Line ('    processes: ' + ($ClientProcesses -join ', '))
    Show-Phase 2 'Would run elevated WARP reset'
    Show-Line ('    mode: ' + $Mode)
    Show-Phase 3 'Would reopen OpenCode'
    Show-Line ('    exe: ' + $RelaunchExe)
    Show-Line 'Dry run only. Nothing was changed.'
    exit 0
}

# 1. Close OpenCode first.
Show-Phase 1 'Closing OpenCode'
foreach ($name in $ClientProcesses) {
    $found = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
    if ($found.Count -gt 0) {
        $found | Stop-Process -Force -ErrorAction SilentlyContinue
        Show-Line ('    closed ' + $name + ' (' + $found.Count + ' process' + $(if ($found.Count -ne 1) { 'es' } else { '' }) + ')')
    }
}
for ($i = 0; $i -lt 20; $i++) {
    $alive = $false
    foreach ($name in $ClientProcesses) {
        if (Get-Process -Name $name -ErrorAction SilentlyContinue) { $alive = $true; break }
    }
    if (-not $alive) { break }
    Start-Sleep -Milliseconds 250
}
Show-Line '    OpenCode closed.'

# 2. Run the WARP reset elevated, streaming its progress live.
Show-Phase 2 'Running WARP reset (elevated)'
Show-Line '    Accept the UAC prompt if it appears.'
$reset = Join-Path $root 'warp-reset-apply.ps1'
$childSidecar = $childLog + '.exit'
Remove-Item -LiteralPath $childSidecar -Force -ErrorAction SilentlyContinue
$childArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $reset + '"'),
               '-InternalLogPath', ('"' + $childLog + '"'), '-Mode', $Mode)
if ($Proxy) { $childArgs += @('-Proxy', ('"' + $Proxy + '"')) }
$child = $null
try {
    $child = Start-Process -FilePath 'powershell.exe' -ArgumentList $childArgs -Verb RunAs -PassThru -ErrorAction Stop
} catch {
    Show-Line ('    elevation failed: ' + $_.Exception.Message)
    Show-Line ''
    Show-Line '============================================================'
    Show-Line '  WARP RESET FAILED - OpenCode was NOT reopened'
    Show-Line '============================================================'
    exit 2
}

$seen = 0
while (-not $child.HasExited) {
    if (Test-Path -LiteralPath $childLog) {
        $lines = @(Get-Content -LiteralPath $childLog -ErrorAction SilentlyContinue)
        while ($seen -lt $lines.Count) {
            $line = [string]$lines[$seen]
            $seen++
            if ($line -match 'Backup:\s*(.+)$') { $script:backupLine = $Matches[1].Trim() }
            Show-Line ('    RESET | ' + $line)
        }
    }
    Start-Sleep -Milliseconds 300
}
if (Test-Path -LiteralPath $childLog) {
    $lines = @(Get-Content -LiteralPath $childLog -ErrorAction SilentlyContinue)
    while ($seen -lt $lines.Count) {
        $line = [string]$lines[$seen]
        $seen++
        if ($line -match 'Backup:\s*(.+)$') { $script:backupLine = $Matches[1].Trim() }
        Show-Line ('    RESET | ' + $line)
    }
}
$code = $null
if (Test-Path -LiteralPath $childSidecar -PathType Leaf) {
    $raw = Get-Content -LiteralPath $childSidecar -Raw -ErrorAction SilentlyContinue
    if ($null -ne $raw) {
        $raw = ([string]$raw).Trim()
        if ($raw -match '^-?\d+$') { $code = [int]$raw }
    }
}
if ($null -eq $code) {
    try { $code = $child.ExitCode } catch { $code = $null }
}
if ($null -eq $code) { $code = 1 }
$code = [int]$code
Remove-Item -LiteralPath $childSidecar -Force -ErrorAction SilentlyContinue
try { $child.Dispose() } catch {}
Show-Line ('    reset finished with exit code ' + $code)

if ($code -ne 0) {
    Show-Line ''
    Show-Line '============================================================'
    Show-Line '  WARP RESET FAILED - OpenCode was NOT reopened'
    Show-Line ('  log: ' + $log)
    Show-Line '============================================================'
    exit $code
}

# 3. Reopen OpenCode only after the reset completed successfully.
Show-Phase 3 'Reopening OpenCode'
if (-not (Test-Path -LiteralPath $RelaunchExe)) {
    Show-Line ('    exe not found: ' + $RelaunchExe)
    exit 1
}
Start-Process -FilePath $RelaunchExe -WorkingDirectory (Split-Path -Parent $RelaunchExe)
Show-Line ('    launched ' + $RelaunchExe)

Show-Line ''
Show-Line '============================================================'
Show-Line '  WARP RESET COMPLETE'
Show-Line '  1. OpenCode closed'
Show-Line '  2. WARP identity rotated and re-registered'
Show-Line '  3. OpenCode reopened'
if ($backupLine) { Show-Line ('  backup: ' + $backupLine) }
Show-Line ('  log: ' + $log)
Show-Line '============================================================'
exit 0
