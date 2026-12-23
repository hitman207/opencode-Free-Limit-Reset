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
            Note ('stopping stale in-place rotation pid=' + $_.ProcessId)
            try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {}
        }
} catch {}

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\WarpKitUsageReset', [ref]$createdNew)
if (-not $createdNew) {
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
    Note 'refused: another reset is running'
    Write-Host 'A WARP reset is already running; ignoring this request.'
    exit 3
}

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
try {
    $psExe = Join-Path $env:windir 'System32\WindowsPowerShell\v1.0\powershell.exe'
    # Visible child console for live progress. Parent waits on a done marker only,
    # so the child can keep its keypress window open after the work is finished.
    $child = Start-Process -FilePath $psExe -ArgumentList $psArgs `
        -WorkingDirectory $PSScriptRoot -ErrorAction Stop -PassThru

    $deadline = (Get-Date).AddSeconds(900)
    while ((Get-Date) -lt $deadline) {
        if (Test-Path -LiteralPath $donePath -PathType Leaf) {
            $raw = Get-Content -LiteralPath $donePath -Raw -ErrorAction SilentlyContinue
            if ($raw) {
                $value = $raw.Trim()
                if ($value -match '^\d+$') { $code = [int]$value; break }
            }
        }
        # Child died without reporting (mutex refusal, crash): stop waiting.
        if ($child -and $child.HasExited) {
            $code = $child.ExitCode
            Note ('child exited code=' + $code + ' without done marker')
            break
        }
        Start-Sleep -Milliseconds 500
    }
    if ($code -eq 1 -and -not (Test-Path -LiteralPath $donePath -PathType Leaf)) {
        Write-Host 'WARP reset did not report completion within 900s.'
    }
} catch {
    Write-Host ('WARP reset launcher failed: ' + $_.Exception.Message)
} finally {
    Remove-Item -LiteralPath $donePath -Force -ErrorAction SilentlyContinue
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
}

Write-Host ('WARP reset finished with exit code ' + $code)
Note ('done code=' + $code)
exit $code
