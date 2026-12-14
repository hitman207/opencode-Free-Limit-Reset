param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy,
    [string] $ReadyPath,
    [switch] $DryRun
)

$ErrorActionPreference = 'Stop'

$reset = Join-Path -Path $PSScriptRoot -ChildPath 'usage-reset.ps1'
if (-not (Test-Path -LiteralPath $reset -PathType Leaf)) {
    Write-Error ('Reset script not found: ' + $reset)
    exit 2
}

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\WarpKitUsageReset', [ref]$createdNew)
if (-not $createdNew) {
    $mutex.Dispose()
    Write-Host 'A WARP reset is already running; ignoring this request.'
    exit 3
}

$quotedReset = '"' + $reset.Replace('"', '\"') + '"'
$psArgs = '-NoProfile -ExecutionPolicy Bypass -File ' + $quotedReset + ' -Mode ' + $Mode
if ($Proxy) { $psArgs += ' -Proxy "' + $Proxy.Replace('"', '\"') + '"' }
if ($ReadyPath) { $psArgs += ' -ReadyPath "' + $ReadyPath.Replace('"', '\"') + '"' }
if ($DryRun) { $psArgs += ' -DryRun' }

$code = 1
try {
    $psExe = Join-Path $env:windir 'System32\WindowsPowerShell\v1.0\powershell.exe'
    # Visible child console for live progress; parent waits and propagates the exit code.
    $child = Start-Process -FilePath $psExe -ArgumentList $psArgs `
        -PassThru -Wait -WorkingDirectory $PSScriptRoot -ErrorAction Stop
    $code = $child.ExitCode
} catch {
    Write-Error $_
} finally {
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
}

Write-Host ('WARP reset finished with exit code ' + $code)
exit $code
