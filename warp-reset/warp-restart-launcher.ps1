param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy,
    [string] $ReadyPath,
    [switch] $ForceRotate,
    [switch] $UseLocalProxy,
    [switch] $DryRun
)

$ErrorActionPreference = 'Stop'

$autoLog = Join-Path ([System.IO.Path]::GetTempPath()) 'warpkit-auto.log'
function Note($line) {
    try { Add-Content -LiteralPath $autoLog -Value ((Get-Date).ToUniversalTime().ToString('o') + ' launcher: ' + $line) -ErrorAction SilentlyContinue } catch {}
}
Note ('start mode=' + $Mode + ' forceRotate=' + [bool]$ForceRotate)

$reset = Join-Path -Path $PSScriptRoot -ChildPath 'usage-reset.ps1'
if (-not (Test-Path -LiteralPath $reset -PathType Leaf)) {
    Write-Error ('Reset script not found: ' + $reset)
    exit 2
}

function Stop-ProcessTree {
    param([System.Diagnostics.Process]$Process)
    if ($null -eq $Process) { return }
    try {
        if (-not $Process.HasExited) {
            $taskkill = Join-Path $env:windir 'System32\taskkill.exe'
            if (Test-Path -LiteralPath $taskkill -PathType Leaf) {
                $prevEap = $ErrorActionPreference
                try {
                    $ErrorActionPreference = 'Continue'
                    & $taskkill '/PID' ([string]$Process.Id) '/T' '/F' 2>&1 | Out-Null
                } finally {
                    $ErrorActionPreference = $prevEap
                }
            }
        }
    } catch {}
    try { if (-not $Process.HasExited) { $Process.Kill() } } catch {}
    try { $null = $Process.WaitForExit(5000) } catch {}
}

# Launcher-only mutex. usage-reset.ps1 alone owns the reset mutex; this lock
# only prevents two launchers racing, and is never held while calling into it.
$mutex = $null
$haveLock = $false
try {
    $mutex = New-Object System.Threading.Mutex($false, 'Local\WarpKitRestartLauncher')
    try {
        $haveLock = $mutex.WaitOne(0)
    } catch {
        if ($_.Exception -is [System.Threading.AbandonedMutexException]) { $haveLock = $true }
    }
} catch { $haveLock = $false }
if (-not $haveLock) {
    try { $mutex.Dispose() } catch {}
    Note 'refused: another restart launcher is running'
    Write-Host 'A WARP reset launcher is already running; ignoring this request.'
    exit 3
}

# A background in-place rotation (usage-reset -NoClose) can hold the reset
# mutex for minutes; an explicit reset must win. Stop those first, but never
# this process or any of its ancestors (the plugin server that spawned us).
try {
    $chain = @([int]$PID)
    $walk = [int]$PID
    for ($i = 0; $i -lt 8; $i++) {
        $pp = (Get-CimInstance Win32_Process -Filter ("ProcessId=$walk") -ErrorAction SilentlyContinue).ParentProcessId
        if (-not $pp -or $chain -contains [int]$pp) { break }
        $chain += [int]$pp
        $walk = [int]$pp
    }
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $chain -notcontains [int]$_.ProcessId -and $_.CommandLine -match 'usage-reset\.ps1' -and $_.CommandLine -match '-NoClose' } |
        ForEach-Object {
            $stalePid = [int]$_.ProcessId
            Note ('stopping stale in-place rotation pid=' + $stalePid)
            $stale = Get-Process -Id $stalePid -ErrorAction SilentlyContinue
            if ($stale) {
                Stop-ProcessTree -Process $stale
                try {
                    if (-not $stale.HasExited) { Note ('stale worker still alive pid=' + $stalePid) }
                } catch {}
                try { $stale.Dispose() } catch {}
            }
        }
} catch {}

$donePath = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-done-' + [guid]::NewGuid().ToString('N') + '.txt')
$quotedReset = '"' + $reset.Replace('"', '\"') + '"'
$psArgs = '-NoProfile -ExecutionPolicy Bypass -File ' + $quotedReset + ' -Mode ' + $Mode +
          ' -DonePath "' + $donePath + '"'
if ($Proxy) { $psArgs += ' -Proxy "' + $Proxy.Replace('"', '\"') + '"' }
if ($ReadyPath) { $psArgs += ' -ReadyPath "' + $ReadyPath.Replace('"', '\"') + '"' }
if ($ForceRotate) { $psArgs += ' -ForceRotate' }
if ($UseLocalProxy) { $psArgs += ' -UseLocalProxy' }
if ($DryRun) { $psArgs += ' -DryRun' }

$code = 1
$child = $null
$keepChildAlive = $false
try {
    $psExe = Join-Path $env:windir 'System32\WindowsPowerShell\v1.0\powershell.exe'
    # Visible child console for live progress. Once the done marker lands the
    # reset work is over; the child only keeps its console open for keypress
    # output, so the launcher can exit and release its lock.
    $child = Start-Process -FilePath $psExe -ArgumentList $psArgs `
        -WorkingDirectory $PSScriptRoot -ErrorAction Stop -PassThru

    # A full manual reset can legitimately run many rotations; 30 minutes is
    # the work budget before we stop a still-running child instead of leaving
    # it mutating in the background.
    $deadline = (Get-Date).AddSeconds(1800)
    $sawDone = $false
    $exited = $false
    while ($true) {
        if (Test-Path -LiteralPath $donePath -PathType Leaf) {
            $raw = Get-Content -LiteralPath $donePath -Raw -ErrorAction SilentlyContinue
            if ($raw) {
                $value = ([string]$raw).Trim()
                if ($value -match '^\d+$') { $code = [int]$value; $sawDone = $true; break }
            }
        }
        $hasExited = $false
        try { $hasExited = [bool]$child.HasExited } catch {}
        if ($hasExited) {
            $exited = $true
            $childExit = $null
            try { $child.Refresh(); $childExit = $child.ExitCode } catch { $childExit = $null }
            if ($null -eq $childExit) { $code = 1 } else { $code = [int]$childExit }
            Note ('child exited code=' + $code + ' without done marker')
            break
        }
        if ((Get-Date) -ge $deadline) { break }
        Start-Sleep -Milliseconds 500
    }

    if (-not $sawDone -and -not $exited) {
        # Pick up a done marker or exit that landed right at the deadline.
        if (Test-Path -LiteralPath $donePath -PathType Leaf) {
            $raw = Get-Content -LiteralPath $donePath -Raw -ErrorAction SilentlyContinue
            if ($raw) {
                $value = ([string]$raw).Trim()
                if ($value -match '^\d+$') { $code = [int]$value; $sawDone = $true }
            }
        }
        if (-not $sawDone) {
            $hasExited = $false
            try { $hasExited = [bool]$child.HasExited } catch {}
            if ($hasExited) {
                $exited = $true
                $childExit = $null
                try { $child.Refresh(); $childExit = $child.ExitCode } catch { $childExit = $null }
                if ($null -eq $childExit) { $code = 1 } else { $code = [int]$childExit }
                Note ('child exited code=' + $code + ' without done marker')
            }
        }
    }

    if ($sawDone) {
        $keepChildAlive = $true
    } elseif (-not $exited) {
        $code = 1
        Note ('deadline reached with live child pid=' + $child.Id + '; killing process tree')
        Write-Host 'WARP reset did not report completion in time; stopping it.'
        Stop-ProcessTree -Process $child
        try { $null = $child.WaitForExit(5000) } catch {}
    }
} catch {
    Write-Host ('WARP reset launcher failed: ' + $_.Exception.Message)
    $code = 1
    if ($child) { Stop-ProcessTree -Process $child }
} finally {
    if ($child) {
        if (-not $keepChildAlive) {
            try {
                if (-not $child.HasExited) {
                    Stop-ProcessTree -Process $child
                    try { $null = $child.WaitForExit(5000) } catch {}
                }
            } catch {}
        }
        try { $child.Dispose() } catch {}
    }
    Remove-Item -LiteralPath $donePath -Force -ErrorAction SilentlyContinue
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
}

Write-Host ('WARP reset finished with exit code ' + $code)
Note ('done code=' + $code)
exit $code
