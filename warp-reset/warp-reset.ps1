param(
    [switch]$Apply,
    [switch]$DryRun,
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string]$Mode = 'Full',
    [string]$Proxy,
    [string]$InstallRoot,
    [string]$ConfigRoot,
    [string]$StateRoot,
    [switch]$SetSystemProxy,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'

# No switch means a read-only run; an explicit -DryRun also wins over -Apply.
if (-not $Apply -and -not $DryRun) { $DryRun = $true }
$doApply = [bool]$Apply -and -not $DryRun

if ([string]::IsNullOrWhiteSpace($Proxy)) {
    $Proxy = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } else { 'http://127.0.0.1:40000' }
}

$Config = @{
    Apply          = [bool]$doApply
    Mode           = $Mode
    Proxy          = $Proxy
    InstallRoot    = if ($InstallRoot) { $InstallRoot } else { 'C:\Program Files\Cloudflare\Cloudflare WARP' }
    ConfigRoot     = if ($ConfigRoot) { $ConfigRoot } else { 'C:\ProgramData\Cloudflare' }
    StateRoot      = if ($StateRoot) { $StateRoot } else { 'C:\ProgramData\WarpReset' }
    ServiceName    = 'CloudflareWARP'
    Procs          = @('Cloudflare WARP', 'warp-svc', 'warp-dex', 'warp-diag', 'warp-updater')
    SetSystemProxy = [bool]$SetSystemProxy
    Quiet          = [bool]$Quiet
}

$backup = $null
$preflightDone = $false

try {
    Import-Module -Name (Join-Path -Path $PSScriptRoot -ChildPath 'lib\WarpReset.psm1') -Force -DisableNameChecking

    $preflight = Test-WarpPreflight -Config $Config
    if ($preflight -eq $false) { exit 2 }
    $preflightDone = $true

    $backup = New-WarpBackup -Config $Config
    Stop-WarpStack -Config $Config
    Wipe-WarpAuth -Config $Config
    # warp-cli needs the daemon, so start it before any CLI registration/key/proxy calls.
    Start-WarpStack -Config $Config -ServiceOnly
    Reset-WarpIdentity -Config $Config
    Set-WarpProxy -Config $Config
    Start-WarpStack -Config $Config
    $verified = Verify-WarpReset -Config $Config -Backup $backup

    # A failed verification is a failed reset, but only meaningful in a real run.
    if ($Config.Apply -and $verified -eq $false) {
        throw 'Verification failed.'
    }

    $backupPath = $null
    if ($null -ne $backup) {
        $backupPath = $backup.Path
        if (-not $backupPath) { $backupPath = $backup.BackupPath }
        if (-not $backupPath -and $backup -is [string]) { $backupPath = $backup }
    }
    if (-not $backupPath -and $Config.Apply) {
        $backupPath = Join-Path $Config.StateRoot 'backups'
    }
    if ($backupPath) { Write-Host "Backup: $backupPath" }
    exit 0
}
catch {
    if (-not $preflightDone) { exit 2 }
    try {
        if ($null -ne $backup) {
            Restore-WarpBackup -Config $Config -Backup $backup
        }
    }
    catch {
        exit 3
    }
    exit 1
}
