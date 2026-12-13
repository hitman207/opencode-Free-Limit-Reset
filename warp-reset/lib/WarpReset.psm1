# WarpReset.psm1 - WARP reset implementation.
# Windows PowerShell 5.1 compatible. No third-party modules.
# All mutation is gated by $Config.Apply; every mutating function logs WOULD in dry-run.

function ConvertTo-WarpRedacted {
    param([string] $Text)
    if ([string]::IsNullOrEmpty($Text)) { return $Text }
    $t = $Text -replace '(?i)(://)[^/@\s]+@', '$1<redacted>@'
    $t = $t -replace '(?i)(license["''\s:=]{0,6})([^"''\s,;}&]{1,})', '$1<redacted>'
    return $t
}

function Test-WarpWritablePath {
    param([string] $Path)
    try {
        if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
        if (-not (Test-Path -LiteralPath $Path)) {
            $parent = Split-Path -Path $Path -Parent
            if ([string]::IsNullOrEmpty($parent) -or $parent -eq $Path) { return $false }
            return (Test-WarpWritablePath -Path $parent)
        }
        if (-not (Test-Path -LiteralPath $Path -PathType Container)) { return $false }
        $probe = Join-Path -Path $Path -ChildPath ('.warpreset-probe-' + [guid]::NewGuid().ToString('N') + '.tmp')
        $fs = [System.IO.File]::Open($probe, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        $fs.Dispose()
        Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
        return $true
    } catch {
        return $false
    }
}

function Invoke-WarpCli {
    param(
        [Parameter(Mandatory = $true)] [hashtable] $Config,
        [Parameter(Mandatory = $true)] [string[]] $Arguments
    )
    $exe = Join-Path -Path ([string]$Config.InstallRoot) -ChildPath 'warp-cli.exe'
    if (-not (Test-Path -LiteralPath $exe)) {
        $found = Get-Command -Name 'warp-cli.exe' -ErrorAction SilentlyContinue
        if ($null -eq $found) { throw 'warp-cli.exe was not found under InstallRoot or PATH.' }
        $exe = $found.Source
    }
    $output = & $exe @Arguments 2>&1
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw ('warp-cli ' + ($Arguments -join ' ') + ' failed (exit ' + $code + '): ' + ($output | Out-String))
    }
    return $output
}

function Wait-WarpDaemon {
    param(
        [Parameter(Mandatory = $true)] [hashtable] $Config,
        [int] $TimeoutSeconds = 60
    )
    $exe = Join-Path -Path ([string]$Config.InstallRoot) -ChildPath 'warp-cli.exe'
    if (-not (Test-Path -LiteralPath $exe)) {
        $found = Get-Command -Name 'warp-cli.exe' -ErrorAction SilentlyContinue
        if ($null -eq $found) { return $false }
        $exe = $found.Source
    }
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $svc = Get-Service -Name $Config.ServiceName -ErrorAction SilentlyContinue
        if ($null -ne $svc -and $svc.Status -eq 'Running') {
            # Native stderr must not abort the poll under $ErrorActionPreference='Stop'.
            try {
                $null = & $exe status 2>&1
                $code = $LASTEXITCODE
            } catch {
                $code = 1
            }
            if ($code -eq 0) { return $true }
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Write-WarpLog {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)] [hashtable] $Config,
        [Parameter(Mandatory = $true)] [ValidateSet('INFO', 'WARN', 'ERROR')] [string] $Level,
        [Parameter(Mandatory = $true)] [string] $Step,
        [Parameter(Mandatory = $true)] [string] $Message
    )
    $clean = ConvertTo-WarpRedacted -Text $Message
    $line = '[{0}] [{1}] [{2}] {3}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Step, $clean
    if (-not $Config.Quiet) { Write-Host $line }
    try {
        $root = [string]$Config.StateRoot
        if ($script:WarpLogRoot -ne $root) {
            $script:WarpLogRoot = $root
            $script:WarpLogFile = $null
        }
        if (-not $script:WarpLogFile) {
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
            $script:WarpLogFile = Join-Path -Path (Join-Path -Path $root -ChildPath 'logs') -ChildPath ('warp-reset-' + $stamp + '.log')
        }
        $dir = Split-Path -Path $script:WarpLogFile -Parent
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        Add-Content -LiteralPath $script:WarpLogFile -Value $line -ErrorAction Stop
    } catch {
        # Logging must never break the run.
    }
}

function Test-WarpPreflight {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)] [hashtable] $Config)

    $apply = [bool]$Config.Apply

    $principal = New-Object -TypeName 'System.Security.Principal.WindowsPrincipal' -ArgumentList ([System.Security.Principal.WindowsIdentity]::GetCurrent())
    $isAdmin = $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $isAdmin) {
        if ($apply) { throw 'Administrator rights are required when -Apply is used.' }
        Write-WarpLog -Config $Config -Level WARN -Step 'Test-WarpPreflight' -Message 'WOULD require administrator rights when -Apply is used; continuing read-only.'
    }

    $exe = Join-Path -Path ([string]$Config.InstallRoot) -ChildPath 'warp-cli.exe'
    if (-not (Test-Path -LiteralPath $exe)) {
        $found = Get-Command -Name 'warp-cli.exe' -ErrorAction SilentlyContinue
        if ($null -ne $found) { $exe = $found.Source } else { $exe = $null }
    }
    if (-not $exe) {
        if ($apply) { throw 'warp-cli.exe was not found under InstallRoot or PATH.' }
        Write-WarpLog -Config $Config -Level WARN -Step 'Test-WarpPreflight' -Message 'WOULD require warp-cli.exe under InstallRoot or PATH; continuing read-only.'
    }

    $svc = Get-Service -Name $Config.ServiceName -ErrorAction SilentlyContinue
    if (-not $svc) {
        if ($apply) { throw ('Service ' + $Config.ServiceName + ' was not found.') }
        Write-WarpLog -Config $Config -Level WARN -Step 'Test-WarpPreflight' -Message ('WOULD require service ' + $Config.ServiceName + '; continuing read-only.')
    }

    foreach ($p in @($Config.ConfigRoot, $Config.StateRoot)) {
        if (-not (Test-WarpWritablePath -Path ([string]$p))) {
            if ($apply) { throw ('Path is not writable: ' + $p) }
            Write-WarpLog -Config $Config -Level WARN -Step 'Test-WarpPreflight' -Message ('WOULD write to ' + $p + '; continuing read-only.')
        }
    }

    try {
        $uri = [uri]$Config.Proxy
        if ($null -eq $uri -or [string]::IsNullOrWhiteSpace($uri.Host) -or $uri.Port -le 0) { throw 'invalid' }
    } catch {
        throw ('Invalid -Proxy URL: ' + (ConvertTo-WarpRedacted -Text ([string]$Config.Proxy)))
    }

    return $true
}

function New-WarpBackup {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)] [hashtable] $Config)

    $id = [guid]::NewGuid().ToString('N').Substring(0, 8)
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $dir = Join-Path -Path (Join-Path -Path ([string]$Config.StateRoot) -ChildPath 'backups') -ChildPath ($stamp + '-' + $id)
    $created = Get-Date -Format 'o'

    if (-not $Config.Apply) {
        Write-WarpLog -Config $Config -Level INFO -Step 'New-WarpBackup' -Message ('WOULD create backup at ' + $dir)
        return @{ Id = $id; Path = $dir; Created = $created; Status = 'dry_run'; DryRun = $true; Files = @(); ServiceStartType = ''; ServiceStartConfig = ''; ServiceRunning = $false; WinHttpProxy = '' }
    }

    New-Item -ItemType Directory -Path $dir -Force -ErrorAction Stop | Out-Null

    $targets = @()
    foreach ($p in @((Join-Path -Path ([string]$Config.ConfigRoot) -ChildPath 'conf.json'), (Join-Path -Path ([string]$Config.ConfigRoot) -ChildPath 'settings.json'))) {
        if (Test-Path -LiteralPath $p -PathType Leaf) { $targets += $p }
    }
    Get-ChildItem -LiteralPath ([string]$Config.ConfigRoot) -Recurse -Filter 'auth.json' -File -ErrorAction SilentlyContinue | ForEach-Object { $targets += $_.FullName }

    $files = @()
    foreach ($src in ($targets | Select-Object -Unique)) {
        $name = Split-Path -Path $src -Leaf
        $dest = Join-Path -Path $dir -ChildPath $name
        $i = 1
        while (Test-Path -LiteralPath $dest) {
            $dest = Join-Path -Path $dir -ChildPath ($i.ToString() + '-' + $name)
            $i++
        }
        Copy-Item -LiteralPath $src -Destination $dest -Force -ErrorAction Stop
        $hash = (Get-FileHash -LiteralPath $dest -Algorithm SHA256 -ErrorAction Stop).Hash
        $files += @{ Source = $src; Backup = $dest; Hash = $hash }
    }

    $svc = Get-Service -Name $Config.ServiceName -ErrorAction SilentlyContinue
    $running = [bool]($null -ne $svc -and $svc.Status -eq 'Running')

    $qcText = (& sc.exe qc $Config.ServiceName 2>&1 | Out-String)
    $startWord = ''
    $scStart = ''
    if ($qcText -match '(?im)^\s*START_TYPE\s*:\s*\d+\s+(\S+)') {
        $startWord = $Matches[1]
        switch ($startWord) {
            'AUTO_START'   { $scStart = 'auto' }
            'DEMAND_START' { $scStart = 'demand' }
            'DISABLED'     { $scStart = 'disabled' }
            default        { $scStart = 'auto' }
        }
    }
    $queryText = (& sc.exe query $Config.ServiceName 2>&1 | Out-String)
    $proxyText = (& netsh.exe winhttp show proxy 2>&1 | Out-String)

    $manifest = [ordered]@{
        version            = '1.0'
        id                 = $id
        created            = $created
        status             = 'in_progress'
        serviceName        = [string]$Config.ServiceName
        serviceStartType   = $startWord
        serviceStartConfig = $scStart
        serviceRunning     = $running
        winHttpProxy       = ConvertTo-WarpRedacted -Text $proxyText
        scQuery            = ConvertTo-WarpRedacted -Text $queryText
        scQc               = ConvertTo-WarpRedacted -Text $qcText
        files              = @($files | ForEach-Object { [ordered]@{ source = $_.Source; backup = $_.Backup; sha256 = $_.Hash } })
    }
    $manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path -Path $dir -ChildPath 'manifest.json') -Encoding UTF8 -ErrorAction Stop

    try {
        & icacls.exe $dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)(F)' 'NT AUTHORITY\SYSTEM:(OI)(CI)(F)' | Out-Null
    } catch {
        Write-WarpLog -Config $Config -Level WARN -Step 'New-WarpBackup' -Message 'Could not restrict backup ACL to Administrators and SYSTEM.'
    }

    Write-WarpLog -Config $Config -Level INFO -Step 'New-WarpBackup' -Message ('Backup created at ' + $dir)
    return @{ Id = $id; Path = $dir; Created = $created; Status = 'in_progress'; DryRun = $false; Files = $files; ServiceStartType = $startWord; ServiceStartConfig = $scStart; ServiceRunning = $running; WinHttpProxy = $proxyText }
}

function Invoke-WarpStep {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)] [hashtable] $Config,
        [Parameter(Mandatory = $true)] [string] $Name,
        [Parameter(Mandatory = $true)] [scriptblock] $Real,
        [Parameter(Mandatory = $true)] [scriptblock] $Dry
    )
    if (-not $Config.Apply) {
        Write-WarpLog -Config $Config -Level INFO -Step $Name -Message ('WOULD ' + $Name)
        & $Dry
        return
    }
    Write-WarpLog -Config $Config -Level INFO -Step $Name -Message ('START ' + $Name)
    try {
        & $Real
    } catch {
        Write-WarpLog -Config $Config -Level ERROR -Step $Name -Message ('FAILED ' + $Name + ': ' + $_.Exception.Message)
        throw
    }
    Write-WarpLog -Config $Config -Level INFO -Step $Name -Message ('DONE ' + $Name)
}

function Stop-WarpStack {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)] [hashtable] $Config)

    if (-not $Config.Apply) {
        Write-WarpLog -Config $Config -Level INFO -Step 'Stop-WarpStack' -Message 'WOULD disconnect WARP, stop the service and terminate WARP processes.'
        return
    }

    Invoke-WarpStep -Config $Config -Name 'warp-cli disconnect' -Real {
        $null = Invoke-WarpCli -Config $Config -Arguments @('disconnect')
    } -Dry {}

    Invoke-WarpStep -Config $Config -Name 'Stop-Service' -Real {
        Stop-Service -Name $Config.ServiceName -Force -ErrorAction Stop
    } -Dry {}

    Invoke-WarpStep -Config $Config -Name 'Stop-Process' -Real {
        foreach ($p in $Config.Procs) {
            Get-Process -Name $p -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        }
    } -Dry {}

    for ($i = 0; $i -lt 10; $i++) {
        $alive = $false
        foreach ($p in $Config.Procs) {
            if (Get-Process -Name $p -ErrorAction SilentlyContinue) { $alive = $true; break }
        }
        if (-not $alive) { break }
        Start-Sleep -Milliseconds 300
    }

    $still = @()
    foreach ($p in $Config.Procs) {
        if (Get-Process -Name $p -ErrorAction SilentlyContinue) { $still += $p }
    }
    if ($still.Count -gt 0) {
        throw ('WARP processes still running: ' + ($still -join ', '))
    }
    Write-WarpLog -Config $Config -Level INFO -Step 'Stop-WarpStack' -Message 'WARP stack stopped.'
}

function Wipe-WarpAuth {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)] [hashtable] $Config)

    $targets = @()
    Get-ChildItem -LiteralPath ([string]$Config.ConfigRoot) -Recurse -Filter 'auth.json' -File -ErrorAction SilentlyContinue | ForEach-Object { $targets += $_.FullName }
    $legacyAuth = Join-Path -Path (Join-Path -Path ([string]$env:ProgramData) -ChildPath 'Cloudflare\WARP') -ChildPath 'auth.json'
    if (Test-Path -LiteralPath $legacyAuth -PathType Leaf) { $targets += $legacyAuth }
    if ([string]$Config.Mode -ne 'KeysOnly') {
        $conf = Join-Path -Path ([string]$Config.ConfigRoot) -ChildPath 'conf.json'
        if (Test-Path -LiteralPath $conf -PathType Leaf) { $targets += $conf }
    }
    $targets = @($targets | Select-Object -Unique)

    if (-not $Config.Apply) {
        if ($targets.Count -eq 0) {
            Write-WarpLog -Config $Config -Level INFO -Step 'Wipe-WarpAuth' -Message 'WOULD delete auth.json/conf.json (none found).'
        }
        foreach ($t in $targets) {
            Write-WarpLog -Config $Config -Level INFO -Step 'Wipe-WarpAuth' -Message ('WOULD delete ' + $t)
        }
        return $targets
    }

    foreach ($t in $targets) {
        Remove-Item -LiteralPath $t -Force -ErrorAction Stop
        Write-WarpLog -Config $Config -Level INFO -Step 'Wipe-WarpAuth' -Message ('Deleted ' + $t)
    }
    return $targets
}

function Reset-WarpIdentity {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)] [hashtable] $Config)

    if (-not $Config.Apply) {
        Write-WarpLog -Config $Config -Level INFO -Step 'Reset-WarpIdentity' -Message 'WOULD rotate tunnel keys and, depending on mode, re-register WARP.'
        return
    }

    $mode = [string]$Config.Mode
    if ($mode -eq 'Full' -or $mode -eq 'IdentityOnly') {
        # The daemon keeps the old registration even after conf.json is removed,
        # so clear it through the CLI before asking for a fresh one.
        try {
            Invoke-WarpStep -Config $Config -Name 'registration delete' -Real {
                $null = Invoke-WarpCli -Config $Config -Arguments @('registration', 'delete')
            } -Dry {}
        } catch {
            Write-WarpLog -Config $Config -Level WARN -Step 'Reset-WarpIdentity' -Message 'registration delete failed; continuing with registration new.'
        }
        # --accept-tos is a global flag, so it must precede the subcommand.
        Invoke-WarpStep -Config $Config -Name 'registration new' -Real {
            $null = Invoke-WarpCli -Config $Config -Arguments @('--accept-tos', 'registration', 'new')
        } -Dry {}
        Invoke-WarpStep -Config $Config -Name 'registration show' -Real {
            $null = Invoke-WarpCli -Config $Config -Arguments @('registration', 'show')
        } -Dry {}
    }

    Invoke-WarpStep -Config $Config -Name 'tunnel rotate-keys' -Real {
        $null = Invoke-WarpCli -Config $Config -Arguments @('tunnel', 'rotate-keys')
    } -Dry {}
}

function Set-WarpProxy {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)] [hashtable] $Config)

    $uri = [uri]$Config.Proxy
    if ($null -eq $uri -or [string]::IsNullOrWhiteSpace($uri.Host) -or $uri.Port -le 0) {
        throw ('Invalid -Proxy URL: ' + (ConvertTo-WarpRedacted -Text ([string]$Config.Proxy)))
    }
    $hostName = $uri.Host
    $port = $uri.Port
    $safeProxy = ConvertTo-WarpRedacted -Text ([string]$Config.Proxy)

    if (-not $Config.Apply) {
        Write-WarpLog -Config $Config -Level INFO -Step 'Set-WarpProxy' -Message ('WOULD set warp-cli proxy port ' + $port + ' and mode proxy for ' + $safeProxy)
        return
    }

    Invoke-WarpStep -Config $Config -Name 'warp-cli proxy port' -Real {
        $null = Invoke-WarpCli -Config $Config -Arguments @('proxy', 'port', ([string]$port))
    } -Dry {}
    Invoke-WarpStep -Config $Config -Name 'warp-cli mode proxy' -Real {
        $null = Invoke-WarpCli -Config $Config -Arguments @('mode', 'proxy')
    } -Dry {}

    $env:HTTP_PROXY = [string]$Config.Proxy
    $env:HTTPS_PROXY = [string]$Config.Proxy
    $env:NO_PROXY = 'localhost,127.0.0.1'
    Write-WarpLog -Config $Config -Level INFO -Step 'Set-WarpProxy' -Message ('Proxy configured for launched process: ' + $safeProxy)

    if ($Config.SetSystemProxy) {
        Invoke-WarpStep -Config $Config -Name 'netsh winhttp set proxy' -Real {
            & netsh.exe winhttp set proxy ($hostName + ':' + $port) | Out-Null
        } -Dry {}
    }
}

function Start-WarpStack {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)] [hashtable] $Config,
        [switch] $ServiceOnly
    )

    if (-not $Config.Apply) {
        if ($ServiceOnly) {
            Write-WarpLog -Config $Config -Level INFO -Step 'Start-WarpStack' -Message 'WOULD start the WARP daemon only.'
        } else {
            Write-WarpLog -Config $Config -Level INFO -Step 'Start-WarpStack' -Message 'WOULD launch the WARP UI and connect.'
        }
        return
    }

    Invoke-WarpStep -Config $Config -Name 'Start-Service' -Real {
        $svc = Get-Service -Name $Config.ServiceName -ErrorAction Stop
        if ($svc.Status -ne 'Running') { Start-Service -Name $Config.ServiceName -ErrorAction Stop }
    } -Dry {}

    # Start-Service returns before the daemon's IPC socket is usable. Never hand
    # control back to a warp-cli caller until `warp-cli status` actually answers.
    Invoke-WarpStep -Config $Config -Name 'wait for warp-cli daemon' -Real {
        if (-not (Wait-WarpDaemon -Config $Config -TimeoutSeconds 30)) {
            throw 'WARP daemon did not become ready within 30 seconds.'
        }
    } -Dry {}

    if ($ServiceOnly) { return }

    Invoke-WarpStep -Config $Config -Name 'launch Cloudflare WARP' -Real {
        $ui = Join-Path -Path ([string]$Config.InstallRoot) -ChildPath 'Cloudflare WARP.exe'
        if (-not (Test-Path -LiteralPath $ui)) { throw 'Cloudflare WARP.exe was not found under InstallRoot.' }
        $null = Start-Process -FilePath $ui -ErrorAction Stop
    } -Dry {}
    Invoke-WarpStep -Config $Config -Name 'warp-cli connect' -Real {
        $null = Invoke-WarpCli -Config $Config -Arguments @('--accept-tos', 'connect')
    } -Dry {}
}

function Verify-WarpReset {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)] [hashtable] $Config,
        [Parameter(Mandatory = $true)] $Backup
    )

    $checks = @{}

    try {
        $svc = Get-Service -Name $Config.ServiceName -ErrorAction Stop
        $checks.ServiceRunning = ($svc.Status -eq 'Running')
    } catch {
        $checks.ServiceRunning = $false
    }

    $alive = $false
    foreach ($p in $Config.Procs) {
        if (Get-Process -Name $p -ErrorAction SilentlyContinue) { $alive = $true; break }
    }
    $checks.ProcessAlive = $alive

    try {
        $null = Invoke-WarpCli -Config $Config -Arguments @('status')
        $checks.Status = $true
    } catch { $checks.Status = $false }
    try {
        $null = Invoke-WarpCli -Config $Config -Arguments @('registration', 'show')
        $checks.Registration = $true
    } catch { $checks.Registration = $false }

    $checks.ProxyEffective = (($env:HTTPS_PROXY -eq [string]$Config.Proxy) -or ($env:HTTP_PROXY -eq [string]$Config.Proxy))

    $changed = $true
    if ($null -ne $Backup -and $Backup.Files) {
        $compared = 0
        foreach ($f in $Backup.Files) {
            $leaf = Split-Path -Path ([string]$f.Source) -Leaf
            if ($leaf -ne 'conf.json' -and $leaf -ne 'auth.json') { continue }
            $compared++
            try {
                if (-not (Test-Path -LiteralPath $f.Source -PathType Leaf)) { continue }
                $h = (Get-FileHash -LiteralPath $f.Source -Algorithm SHA256 -ErrorAction Stop).Hash
                if ($h -eq $f.Hash) { $changed = $false }
            } catch {
                # A missing/unreadable store counts as changed.
            }
        }
        if ($compared -eq 0) { $changed = $true }
    }
    $checks.MaterialChanged = $changed

    foreach ($k in $checks.Keys) {
        Write-WarpLog -Config $Config -Level INFO -Step 'Verify-WarpReset' -Message ($k + ' = ' + $checks[$k])
    }
    foreach ($v in $checks.Values) {
        if (-not $v) { return $false }
    }
    return $true
}

function Restore-WarpBackup {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)] [hashtable] $Config,
        [Parameter(Mandatory = $true)] $Backup
    )

    if (-not $Config.Apply) {
        Write-WarpLog -Config $Config -Level INFO -Step 'Restore-WarpBackup' -Message 'WOULD restore files, WinHTTP proxy and service state from backup.'
        return
    }
    if ($null -eq $Backup -or -not $Backup.Path -or -not (Test-Path -LiteralPath $Backup.Path -PathType Container)) {
        throw 'No usable backup was supplied for restore.'
    }

    Invoke-WarpStep -Config $Config -Name 'stop service for restore' -Real {
        Stop-Service -Name $Config.ServiceName -Force -ErrorAction SilentlyContinue
    } -Dry {}

    foreach ($f in $Backup.Files) {
        Invoke-WarpStep -Config $Config -Name ('restore ' + (Split-Path -Path ([string]$f.Source) -Leaf)) -Real {
            if (-not (Test-Path -LiteralPath $f.Backup -PathType Leaf)) { throw ('Backup file missing: ' + $f.Backup) }
            $h = (Get-FileHash -LiteralPath $f.Backup -Algorithm SHA256 -ErrorAction Stop).Hash
            if ($h -ne $f.Hash) { throw ('Backup hash mismatch for ' + $f.Source) }
            $destDir = Split-Path -Path $f.Source -Parent
            if (-not (Test-Path -LiteralPath $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
            Copy-Item -LiteralPath $f.Backup -Destination $f.Source -Force -ErrorAction Stop
        } -Dry {}
    }

    Invoke-WarpStep -Config $Config -Name 'restore WinHTTP proxy' -Real {
        $p = [string]$Backup.WinHttpProxy
        if ([string]::IsNullOrWhiteSpace($p) -or $p -match '(?i)direct access|no proxy|not set') {
            & netsh.exe winhttp reset proxy | Out-Null
        } elseif ($p -match '(?i)(?:proxy server(?:s)?\s*:\s*)?(\d{1,3}(?:\.\d{1,3}){3}:\d+)') {
            & netsh.exe winhttp set proxy $Matches[1] | Out-Null
        } else {
            & netsh.exe winhttp reset proxy | Out-Null
        }
    } -Dry {}

    Invoke-WarpStep -Config $Config -Name 'restore service start type' -Real {
        $s = [string]$Backup.ServiceStartConfig
        if (-not $s) { $s = 'auto' }
        & sc.exe config $Config.ServiceName start= $s | Out-Null
    } -Dry {}

    if ($Backup.ServiceRunning) {
        Invoke-WarpStep -Config $Config -Name 'start service after restore' -Real {
            Start-Service -Name $Config.ServiceName -ErrorAction Stop
        } -Dry {}
    } else {
        Write-WarpLog -Config $Config -Level INFO -Step 'Restore-WarpBackup' -Message 'Backup recorded the service as stopped; leaving it stopped.'
    }

    Write-WarpLog -Config $Config -Level INFO -Step 'Restore-WarpBackup' -Message ('Restore completed from ' + $Backup.Path)
}

Export-ModuleMember -Function 'Write-WarpLog', 'Test-WarpPreflight', 'New-WarpBackup', 'Invoke-WarpStep', 'Stop-WarpStack', 'Wipe-WarpAuth', 'Reset-WarpIdentity', 'Set-WarpProxy', 'Start-WarpStack', 'Verify-WarpReset', 'Restore-WarpBackup'
