# Isolated smoke tests — no real WARP mutation. Windows PowerShell 5.1 compatible, no Pester.
$ErrorActionPreference = 'Stop'

$modulePath = Join-Path $PSScriptRoot '..\lib\WarpReset.psm1'
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('warp-reset-smoke-' + [guid]::NewGuid().ToString('N'))
$configRoot = Join-Path $tmp 'Config'
$stateRoot = Join-Path $tmp 'State'
$installRoot = Join-Path $tmp 'Install'
$fakeAuth = Join-Path $configRoot 'auth.json'

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "FAIL: $Message" }
    Write-Host "PASS: $Message"
}

try {
    $null = New-Item -ItemType Directory -Path $configRoot, $stateRoot, $installRoot -Force

    # Dot-sourcing a .psm1 keeps functions in module scope on PS 5.1; fall back to Import-Module.
    try { . $modulePath }
    catch { if ($_.Exception.Message -notmatch 'Export-ModuleMember') { throw } }
    if (-not (Get-Command -Name Invoke-WarpStep -ErrorAction SilentlyContinue)) { Import-Module $modulePath -Force -DisableNameChecking }

    $Config = @{
        Apply = $false
        Mode = 'Full'
        Proxy = 'http://user:pass@127.0.0.1:40000'
        InstallRoot = $installRoot
        ConfigRoot = $configRoot
        StateRoot = $stateRoot
        ServiceName = 'CloudflareWARP'
        Procs = @('Cloudflare WARP', 'warp-svc', 'warp-dex', 'warp-diag', 'warp-updater')
        SetSystemProxy = $false
        Quiet = $false
    }

    # Dry-run Invoke-WarpStep runs the Dry block, never the Real block.
    $calls = @{ Real = 0; Dry = 0 }
    $null = Invoke-WarpStep -Config $Config -Name 'smoke-step' -Real { $calls.Real++ } -Dry { $calls.Dry++ }
    Assert-True ($calls.Dry -eq 1) 'Invoke-WarpStep calls the Dry block on dry-run'
    Assert-True ($calls.Real -eq 0) 'Invoke-WarpStep skips the Real block on dry-run'

    # Wipe-WarpAuth reports targets without deleting, including a fake auth.json in temp ConfigRoot.
    '{}' | Set-Content -Path $fakeAuth -Encoding UTF8
    $targets = Wipe-WarpAuth -Config $Config
    Assert-True (Test-Path $fakeAuth) 'fake auth.json still exists after dry-run Wipe-WarpAuth'
    Assert-True ((@($targets) -join ' ') -match 'auth\.json') 'Wipe-WarpAuth reports auth.json as a target without deleting'

    # Proxy URL parsing keeps port 40000; redaction hides the password from logs.
    $logCapture = Join-Path $tmp 'captured.log'
    Set-WarpProxy -Config $Config *> $logCapture
    Write-WarpLog -Config $Config -Level INFO -Step 'smoke' -Message ("proxy=" + $Config.Proxy) *>> $logCapture
    $captured = if (Test-Path $logCapture) { Get-Content -Path $logCapture -Raw } else { '' }
    $diskLog = ''
    $logDir = Join-Path $stateRoot 'logs'
    if (Test-Path $logDir) {
        $latest = Get-ChildItem -Path $logDir -Filter 'warp-reset-*.log' -File -ErrorAction SilentlyContinue |
                  Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if ($latest) { $diskLog = Get-Content -Path $latest.FullName -Raw }
    }
    $allLog = $captured + "`n" + $diskLog
    Assert-True ($allLog -match '40000') 'proxy URL port 40000 is parsed into log output'
    Assert-True ($captured -notmatch ':pass@' -and $diskLog -notmatch ':pass@') 'redaction hides proxy password "pass" from captured and on-disk logs'

    # Verify-WarpReset returns false (no throw) when the WARP service is absent.
    $stubBackup = @{
        Id = 'smoke'; Created = (Get-Date).ToString('o'); Status = 'completed'
        Files = @(); Hashes = @{}; ServiceWasRunning = $false; ServiceStartType = 'Automatic'
    }
    $verifyConfig = @{}
    foreach ($key in $Config.Keys) { $verifyConfig[$key] = $Config[$key] }
    $verifyConfig.ServiceName = 'WarpResetNoSuchService'
    $savedPath = $env:PATH
    $verified = $null
    $verifyError = $null
    try {
        $env:PATH = $installRoot   # keep warp-cli off PATH so no real WARP is queried
        $verified = Verify-WarpReset -Config $verifyConfig -Backup $stubBackup
    }
    catch { $verifyError = $_ }
    finally { $env:PATH = $savedPath }
    Assert-True ($null -eq $verifyError -and $verified -eq $false) 'Verify-WarpReset returns false when the service is absent'
}
finally {
    if (Test-Path $tmp) { Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue }
}
