# WARP Kit / OpenCode usage reset - hardened.
# Windows PowerShell 5.1. One console, one mutex, bounded waits, verified outcome.
param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy = 'http://127.0.0.1:40000',
    [string] $ReadyPath = '',
    [string] $DonePath = '',
    [switch] $ForceRotate,
    [switch] $UseLocalProxy,
    [switch] $DryRun
)

$ErrorActionPreference = 'Stop'
try { $PSNativeCommandUseErrorActionPreference = $false } catch {}

$createdNew = $false
try {
    $mutex = New-Object System.Threading.Mutex($true, 'Local\WarpKitUsageResetChild', [ref]$createdNew)
} catch {
    # AbandonedMutexException from a previously killed holder: retry once.
    $createdNew = $false
    $mutex = New-Object System.Threading.Mutex($true, 'Local\WarpKitUsageResetChild', [ref]$createdNew)
}
if (-not $createdNew) {
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
    try { Add-Content -LiteralPath (Join-Path ([System.IO.Path]::GetTempPath()) 'warpkit-auto.log') -Value ((Get-Date).ToUniversalTime().ToString('o') + ' child: refused, another reset is running') -ErrorAction SilentlyContinue } catch {}
    Write-Host 'A WARP reset is already running; ignoring this request.'
    exit 3
}
try { Add-Content -LiteralPath (Join-Path ([System.IO.Path]::GetTempPath()) 'warpkit-auto.log') -Value ((Get-Date).ToUniversalTime().ToString('o') + ' child: started pid=' + $PID + ' forceRotate=' + [bool]$ForceRotate) -ErrorAction SilentlyContinue } catch {}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$log = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-reset-' + $stamp + '.log')
if (-not $ReadyPath) { $ReadyPath = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-reset-' + $stamp + '.ready') }
try { Set-Content -LiteralPath $ReadyPath -Value 'ready' -NoNewline -Force } catch {}

function Step($text) { Write-Host ('  > ' + $text) }
function Ok($text) { Write-Host ('  + ' + $text) -ForegroundColor Green }
function Bad($text) { Write-Host ('  x ' + $text) -ForegroundColor Red }

try { $Host.UI.RawUI.WindowTitle = 'OpenCode - usage reset' } catch {}
try { Start-Transcript -Path $log -Force | Out-Null } catch {}

if ($DryRun) {
    Step 'Would close OpenCode, clear auth, reset the WARP connection (rotate keys), verify free usage, and relaunch OpenCode.'
    Ok 'Dry run only. Nothing was changed.'
    if ($DonePath) { Set-Content -LiteralPath $DonePath -Value '0' -NoNewline -Force -ErrorAction SilentlyContinue }
    Write-Output ('log: ' + $log)
    return
}

$finalCode = 1
try {
    Clear-Host
    Write-Host '#####   ####    ####   #   #   ####' -ForegroundColor Cyan
    Write-Host '#       #   #  #       #   #  #' -ForegroundColor Cyan
    Write-Host '####    #   #  #       #   #   ###' -ForegroundColor Cyan
    Write-Host '#       #   #  #       #   #      #' -ForegroundColor Cyan
    Write-Host '#        ####    ####    ###   ####' -ForegroundColor Cyan
    Write-Host ''
    Write-Host ' hollup mate - resetting ur limit so u can use ai again.' -ForegroundColor White
    Write-Host ''

    $stateRoot = $env:XDG_STATE_HOME
    if (-not $stateRoot) { $stateRoot = Join-Path $env:USERPROFILE '.local\state' }
    $dataRoot = $env:XDG_DATA_HOME
    if (-not $dataRoot) { $dataRoot = Join-Path $env:USERPROFILE '.local\share' }
    $resetMarker = Join-Path (Join-Path $stateRoot 'opencode') 'focuscode-usage-reset'
    $authMarker = Join-Path (Join-Path $stateRoot 'opencode') 'focuscode-auth-reset'

    $warpPort = 40000
    if ($Proxy -match '127\.0\.0\.1:(\d+)') { $warpPort = [int]$Matches[1] }
    $proxyUrl = 'http://127.0.0.1:' + $warpPort
    $warpCli = ''
    $warpPipe = '\\.\pipe\warp_service'
    $curl = 'C:\Windows\System32\curl.exe'
    $traceUrl = 'https://cloudflare.com/cdn-cgi/trace'
    $restartExe = 'C:\Users\krush\AppData\Local\Programs\ai.opencode.desktop\OpenCode.exe'
    $restartCwd = 'C:\Users\krush\AppData\Local\Programs\ai.opencode.desktop'
    # Stock OpenCode desktop CLI (used for the usage-limit probe)
    $probeCli = 'C:\Users\krush\AppData\Roaming\ai.opencode.desktop\cli\2.5.1-x64\opencode-cli.exe'
    if (-not (Test-Path -LiteralPath $probeCli -PathType Leaf)) {
        $probeCli = ''
    }
    # FocusCode patched CLI — ONLY used as reference for auth purge logic; NOT the probe target.
    $patchedCli = 'E:\Downloads\focuscode\FocusCode\build\resources\opencode-cli.exe'

    # Probe the opencode BUILT-IN free models (11 models, shared gateway quota).
    # Fixed model name — FocusCode's proven oracle — not the user's default
    # freellmapi router, whose "auto" would answer via any healthy upstream.
    $probeModel = 'opencode/deepseek-v4.1-flash-free'

    function Get-AppProcesses {
        # Scoped to THIS app instance: root = main OpenCode.exe at the install path
        # (no --type=), plus all descendants except any powershell subtree (the
        # launcher and this script live there). No system-wide name kills.
        $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
        if (-not $all.Count) { return @() }
        $ids = @()
        foreach ($p in $all) {
            if ($p.Name -eq 'OpenCode.exe' -and $p.ExecutablePath -eq $restartExe -and $p.CommandLine -notmatch '--type=') {
                $ids += [int]$p.ProcessId
            }
        }
        if (-not $ids.Count) {
            # Orphaned engine: cli from the installed path whose parent is gone.
            foreach ($p in $all) {
                if ($p.Name -eq 'opencode-cli.exe' -and $p.ExecutablePath -eq $probeCli) {
                    $parentAlive = @($all | Where-Object { $_.ProcessId -eq $p.ParentProcessId }).Count -gt 0
                    if (-not $parentAlive) { $ids += [int]$p.ProcessId }
                }
            }
        }
        if (-not $ids.Count) { return @() }
        $changed = $true
        while ($changed) {
            $changed = $false
            foreach ($p in $all) {
                $procId = [int]$p.ProcessId
                if ($ids -contains [int]$p.ParentProcessId -and $ids -notcontains $procId -and
                    $p.Name -notin @('powershell.exe', 'pwsh.exe') -and $procId -ne $PID) {
                    $ids += $procId
                    $changed = $true
                }
            }
        }
        @($ids | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue } | Where-Object { $_ })
    }

    function Stop-AppStack {
        $alive = @(Get-AppProcesses)
        foreach ($proc in $alive) { try { $null = $proc.CloseMainWindow() } catch {} }
        $deadline = (Get-Date).AddSeconds(6)
        while (@(Get-AppProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
        $alive = @(Get-AppProcesses)
        $ordered = $alive
        try { $ordered = @($alive | Sort-Object StartTime -Descending) } catch {}
        foreach ($proc in $ordered) {
            try { Stop-Process -Id $proc.Id -Force -ErrorAction Stop } catch {}
        }
        $deadline = (Get-Date).AddSeconds(10)
        while (@(Get-AppProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 250 }
        if (@(Get-AppProcesses).Count -gt 0) { throw 'OpenCode stack did not stop.' }
        Start-Sleep -Milliseconds 1500
    }

    function Clear-AuthTables([string]$DbPath) {
        # Replicates the FocusCode patched CLI's marker-driven purge, directly.
        # Emits its own Ok line only for the sqlite3 no-counts path; otherwise
        # sets $script:AuthRowsDeleted (>= 0) so the caller logs the count.
        if (@(Get-Process -Name 'opencode-cli', 'OpenCode' -ErrorAction SilentlyContinue).Count -gt 0) {
            throw 'auth database is locked by a running OpenCode process'
        }
        if (-not $DbPath -or -not (Test-Path -LiteralPath $DbPath -PathType Leaf)) {
            throw ('auth database not found: ' + $DbPath)
        }
        $script:AuthRowsDeleted = -1

        $exe = Get-Command 'sqlite3.exe' -ErrorAction SilentlyContinue
        if (-not $exe) {
            foreach ($candidate in @(
                (Join-Path $env:ProgramFiles 'SQLite\sqlite3.exe'),
                (Join-Path $env:ProgramFiles 'sqlite3\sqlite3.exe'),
                (Join-Path ${env:ProgramFiles(x86)} 'SQLite\sqlite3.exe'),
                'C:\ProgramData\chocolatey\bin\sqlite3.exe'
            )) {
                if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { $exe = $candidate; break }
            }
        }
        if ($exe) {
            $exePath = if ($exe -is [string]) { $exe } else { $exe.Source }
            $output = @()
            try {
                $output = @(& $exePath $DbPath "PRAGMA busy_timeout=5000;" "DELETE FROM credential;" "DELETE FROM account;" "DELETE FROM account_state;" "DELETE FROM control_account;" "PRAGMA wal_checkpoint(TRUNCATE);" 2>&1)
            } catch {
                throw ('sqlite3 failed: ' + $_.Exception.Message)
            }
            if ($LASTEXITCODE -ne 0) {
                throw ('sqlite3 failed (exit ' + $LASTEXITCODE + '): ' + (($output | ForEach-Object { $_.ToString() }) -join ' '))
            }
            Ok 'tables cleared (row counts unavailable via sqlite3)'
            return
        }

        # NOTE: inner quotes are \" because PS 5.1 mangles bare " when passing
        # native args (verified: bare quotes get stripped, node sees broken JS).
        $js = 'try { var D = require(\"node:sqlite\").DatabaseSync; } catch (e) { process.exit(2); } var db = new D(process.argv[1]); db.exec(\"PRAGMA busy_timeout=5000\"); var n = 0; [\"credential\",\"account\",\"account_state\",\"control_account\"].forEach(function(t) { n += db.prepare(\"DELETE FROM \" + t).run().changes; }); console.log(\"DELETED=\" + n); db.exec(\"PRAGMA wal_checkpoint(TRUNCATE)\"); db.close();'
        $node = $null
        $cmd = Get-Command 'node.exe' -ErrorAction SilentlyContinue
        if ($cmd) { $node = $cmd.Source } elseif (Test-Path -LiteralPath 'D:\Aplications\node.exe' -PathType Leaf) { $node = 'D:\Aplications\node.exe' }
        if ($node) {
            $output = @()
            try { $output = @(& $node -e $js $DbPath 2>&1) } catch { $output = @($_.Exception.Message) }
            $text = ($output | ForEach-Object { $_.ToString() }) -join ' '
            if ($LASTEXITCODE -eq 0) {
                if ($text -match 'DELETED=(\d+)') {
                    $script:AuthRowsDeleted = [int]$Matches[1]
                    return
                }
                throw ('node sqlite returned no count: ' + $text)
            }
            if ($LASTEXITCODE -ne 2) {
                throw ('node sqlite failed (exit ' + $LASTEXITCODE + '): ' + $text)
            }
            # exit 2: node:sqlite unavailable; fall through to python.
        }

        # Single quotes in the Python source: PS 5.1 strips bare " from native
        # args, so double-quoted Python strings would break the same way.
        $pySrc = @'
import sqlite3, sys
try:
    conn = sqlite3.connect(sys.argv[1])
    conn.execute('PRAGMA busy_timeout=5000')
    n = 0
    for t in ('credential', 'account', 'account_state', 'control_account'):
        n += conn.execute('DELETE FROM ' + t).rowcount
    conn.commit()
    print('DELETED=%d' % n)
    conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    conn.close()
except Exception:
    sys.exit(1)
'@
        $py = $null
        $cmd = Get-Command 'python.exe' -ErrorAction SilentlyContinue
        if ($cmd) { $py = $cmd.Source }
        if ($py) {
            $output = @()
            try { $output = @(& $py -c $pySrc $DbPath 2>&1) } catch { $output = @($_.Exception.Message) }
            $text = ($output | ForEach-Object { $_.ToString() }) -join ' '
            if ($LASTEXITCODE -eq 0 -and $text -match 'DELETED=(\d+)') {
                $script:AuthRowsDeleted = [int]$Matches[1]
                return
            }
            throw ('python sqlite failed (exit ' + $LASTEXITCODE + '): ' + $text)
        }
        throw 'no sqlite engine available (sqlite3.exe, node, python) to purge the auth database'
    }

    function Clear-Auth {
        # FocusCode's proven flow: drop the stored provider identity so the next
        # engine start cannot reconnect with stale credentials, then leave the
        # marker its boot consumes. No direct DB surgery — it purged 0 rows and
        # added lock/throw failure modes.
        foreach ($root in @((Join-Path $env:USERPROFILE '.local\share\opencode'), (Join-Path $dataRoot 'opencode'))) {
            $auth = Join-Path $root 'auth.json'
            if (Test-Path -LiteralPath $auth -PathType Leaf) {
                Remove-Item -LiteralPath $auth -Force -ErrorAction SilentlyContinue
                Ok ('removed ' + $auth)
            }
        }
        New-Item -ItemType Directory -Force -Path (Join-Path $stateRoot 'opencode') -ErrorAction SilentlyContinue | Out-Null
        Set-Content -LiteralPath $authMarker -Value '' -NoNewline -Force -ErrorAction SilentlyContinue
        Ok 'queued an auth purge for the next engine start'
    }

    function Find-WarpCli {
        foreach ($root in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
            if (-not $root) { continue }
            $candidate = Join-Path $root 'Cloudflare\Cloudflare WARP\warp-cli.exe'
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
        }
        $cmd = Get-Command 'warp-cli.exe' -ErrorAction SilentlyContinue
        if ($cmd) { return $cmd.Source }
        return ''
    }

    function Invoke-Warp([string[]]$CliArgs, [int]$TimeoutSec = 40) {
        # System.Diagnostics.Process, NOT Start-Process: on PS 5.1 Start-Process
        # -PassThru leaves ExitCode $null even after WaitForExit, so "$null -ne 0"
        # threw on every successful call. Same pattern as Invoke-Probe below.
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $warpCli
        $psi.Arguments = ($CliArgs -join ' ')
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $p = New-Object System.Diagnostics.Process
        $p.StartInfo = $psi
        $null = $p.Start()
        $outTask = $p.StandardOutput.ReadToEndAsync()
        $errTask = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit($TimeoutSec * 1000)) {
            try { $p.Kill() } catch {}
            throw ('warp-cli ' + ($CliArgs -join ' ') + ' timed out')
        }
        $out = $outTask.Result
        $err = $errTask.Result
        # FocusCode's ProxyClient: exit codes are unreliable, every answer is text.
        # A benign non-zero (disconnect while already disconnected, mode change)
        # must NOT abort the reset — only a real timeout above does that.
        return ($out + $err)
    }

    function Wait-WarpDaemon([int]$TimeoutSec = 30) {
        # Returns $true/$false; never throws. Service first, pipe check last.
        $deadline = (Get-Date).AddSeconds($TimeoutSec)
        while ((Get-Date) -lt $deadline) {
            $svc = Get-Service -Name CloudflareWARP -ErrorAction SilentlyContinue
            if ($svc -and $svc.Status -eq 'Running' -and (Test-Path -LiteralPath $warpPipe -ErrorAction SilentlyContinue)) {
                try {
                    $s = Invoke-Warp @('-j', 'status') 10 | ConvertFrom-Json
                    if ($s.status) { return $true }
                } catch {}
            }
            Start-Sleep -Milliseconds 500
        }
        return $false
    }

    function Wait-WarpState([string]$Wanted, [int]$TimeoutSec = 30) {
        $deadline = (Get-Date).AddSeconds($TimeoutSec)
        while ((Get-Date) -lt $deadline) {
            try {
                $s = Invoke-Warp @('-j', 'status') 10 | ConvertFrom-Json
                if ($s.status -eq $Wanted) { return $s }
            } catch {}
            Start-Sleep -Milliseconds 500
        }
        throw ('WARP state ' + $Wanted + ' not reached.')
    }

    function Invoke-Curl([string[]]$CurlArgs, [int]$TimeoutSec = 15) {
        # ProcessStartInfo, not & curl: on PS 5.1 a native command's stderr
        # becomes an ErrorRecord that floods the transcript (and terminates the
        # run under EAP=Stop). Redirected streams keep stdout/stderr/exit code
        # clean, exactly like Invoke-Warp.
        if (-not (Test-Path -LiteralPath $curl -PathType Leaf)) { return $null }
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $curl
        $psi.Arguments = ($CurlArgs -join ' ')
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $p = New-Object System.Diagnostics.Process
        $p.StartInfo = $psi
        $null = $p.Start()
        $outTask = $p.StandardOutput.ReadToEndAsync()
        $errTask = $p.StandardError.ReadToEndAsync()
        if (-not $p.WaitForExit($TimeoutSec * 1000)) {
            try { $p.Kill() } catch {}
            return $null
        }
        return [pscustomobject]@{ ExitCode = $p.ExitCode; StdOut = $outTask.Result; StdErr = $errTask.Result }
    }

    function Get-TraceIp {
        # Reads the current egress IP. Uses the local proxy only if WARP is
        # actually in proxy mode; otherwise the WARP tunnel already carries the
        # machine's traffic and a plain request is the honest measurement.
        for ($i = 1; $i -le 3; $i++) {
            $curlArgs = @('-sS', '--max-time', '8')
            if ($useProxy) { $curlArgs += @('-x', $proxyUrl) }
            $curlArgs += $traceUrl
            $r = Invoke-Curl $curlArgs 12
            if ($r -and $r.ExitCode -eq 0) {
                # FocusCode's trace: parse the ip line, do not gate on warp=on.
                $ip = $null
                foreach ($line in ($r.StdOut -split "\r?\n")) {
                    if ($line -like 'ip=*') { $ip = $line.Substring(3).Trim() }
                }
                if ($ip) { return $ip }
            }
            Start-Sleep -Milliseconds 700
        }
        return $null
    }

    function Invoke-Probe {
        # FocusCode's proven oracle: the CLI client itself asks a real metered model.
        # Do NOT probe the local FreeLLMAPI router directly — "auto" would answer
        # FC_OK whenever ANY upstream is healthy while the user's quota is still spent.
        $root = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-probe-' + $PID + '-' + [guid]::NewGuid().ToString('N'))
        foreach ($d in @('data', 'config', 'state', 'cache')) {
            New-Item -ItemType Directory -Force -Path (Join-Path $root $d) | Out-Null
        }
        $names = @('XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME',
                   'HTTP_PROXY', 'HTTPS_PROXY', 'FOCUSCODE_PROXY', 'NO_PROXY')
        $saved = @{}
        foreach ($n in $names) { $saved[$n] = [Environment]::GetEnvironmentVariable($n) }
        try {
            $env:XDG_DATA_HOME = Join-Path $root 'data'
            $env:XDG_CONFIG_HOME = Join-Path $root 'config'
            $env:XDG_STATE_HOME = Join-Path $root 'state'
            $env:XDG_CACHE_HOME = Join-Path $root 'cache'
            if ($useProxy) {
                $env:HTTP_PROXY = $proxyUrl
                $env:HTTPS_PROXY = $proxyUrl
                $env:FOCUSCODE_PROXY = $proxyUrl
                $env:NO_PROXY = (@($saved['NO_PROXY'], '127.0.0.1', 'localhost', '::1') |
                    Where-Object { $_ } | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -Unique) -join ','
            } else {
                # Tunnel mode: no local proxy listener; the WARP tunnel carries
                # the CLI's traffic, so proxy env must stay unset.
                Remove-Item Env:HTTP_PROXY -ErrorAction SilentlyContinue
                Remove-Item Env:HTTPS_PROXY -ErrorAction SilentlyContinue
                Remove-Item Env:FOCUSCODE_PROXY -ErrorAction SilentlyContinue
            }

            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $probeCli
            $psi.Arguments = 'run --standalone --model opencode/deepseek-v4.1-flash-free "Reply with exactly FC_OK and nothing else."'
            $psi.WorkingDirectory = $root
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            $p = New-Object System.Diagnostics.Process
            $p.StartInfo = $psi
            $null = $p.Start()
            $outTask = $p.StandardOutput.ReadToEndAsync()
            $errTask = $p.StandardError.ReadToEndAsync()
            if (-not $p.WaitForExit(90000)) { try { $p.Kill() } catch {}; return 'UNKNOWN' }
            $text = $outTask.Result + [Environment]::NewLine + $errTask.Result
            if ($text -match 'Free usage limit|FreeUsageLimitError|Workspace usage limit|usage limit reached|spend limit for this model|BudgetLimitError|GoUsageLimitError') { return 'LIMITED' }
            if ($p.ExitCode -eq 0 -and $text -match '(?m)^\s*FC_OK\s*$') { return 'FREE' }
            return 'UNKNOWN'
        } catch {
            return 'UNKNOWN'
        } finally {
            foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) }
            Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    function Confirm-Usage {
        # FocusCode semantics: two clean answers confirm FREE. But one honest
        # LIMITED answer is enough to abandon the exit: each probe is a model
        # call and the exit is exhausted anyway - probing it three times only
        # made every attempt three times slower.
        $successes = 0
        for ($attempt = 1; $attempt -le 3; $attempt++) {
            $result = Invoke-Probe
            if ($result -eq 'UNKNOWN') {
                # Transient CLI/network hiccup: retry before calling the whole
                # check inconclusive, otherwise one bad probe wastes a rotation.
                if ($attempt -lt 3) { Start-Sleep -Seconds 2; continue }
                return $null
            }
            if ($result -eq 'LIMITED') {
                Step 'still limited here...'
                return $false
            }
            $successes++
            if ($successes -ge 2) { return $true }
            Start-Sleep -Seconds 2
        }
        return $null
    }

    function Wait-FreshTunnel([int]$TimeoutSec = 45) {
        # Connected is not enough: the trace can answer from a stale session.
        # Require a fresh handshake (secs_since_last_handshake < 10).
        $deadline = (Get-Date).AddSeconds($TimeoutSec)
        while ((Get-Date) -lt $deadline) {
            try {
                $st = Invoke-Warp @('-j', 'status') 10 | ConvertFrom-Json
                if ($st.status -eq 'Connected') {
                    try {
                        $ts = Invoke-Warp @('-j', 'tunnel', 'stats') 10 | ConvertFrom-Json
                        if ($null -eq $ts.secs_since_last_handshake -or $ts.secs_since_last_handshake -lt 10) { return $true }
                    } catch { return $true }
                }
            } catch {}
            Start-Sleep -Milliseconds 500
        }
        return $false
    }

    function Reset-WarpRegistration {
        # New device registration = new identity and a fresh exit assignment.
        # Used as an escalation when plain key rotation keeps landing on
        # exhausted (shared) WARP IPs. Failures are logged, never fatal.
        Step 're-registering WARP as a fresh device...'
        $license = ''
        try {
            $regShow = Invoke-Warp @('registration', 'show') 20
            if ($regShow -match '(?m)^\s*License:\s*(\S+)') { $license = $Matches[1] }
        } catch {}
        # Keep a copy of the old registration so a failed re-register can be undone.
        $conf = 'C:\ProgramData\Cloudflare\conf.json'
        $confBackup = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-conf-' + $PID + '.json')
        try { Copy-Item -LiteralPath $conf -Destination $confBackup -Force -ErrorAction Stop } catch { $confBackup = '' }
        try { $null = Invoke-Warp @('disconnect') 15 } catch {}
        try { $null = Invoke-Warp @('registration', 'delete') 20 } catch {}
        Start-Sleep -Milliseconds 800
        $registered = $false
        try {
            $null = Invoke-Warp @('--accept-tos', 'registration', 'new') 30
            $registered = $true
        } catch {
            try { $null = Invoke-Warp @('registration', 'new') 30; $registered = $true } catch {}
        }
        if ($registered) {
            Ok 'WARP re-registered.'
            # Reattach the same account when the license is readable and unmasked;
            # otherwise the client stays on the new anonymous free account.
            if ($license -and $license -notmatch '[\.\*]') {
                try { $null = Invoke-Warp @('registration', 'license', $license) 30; Ok 'license reattached.' } catch {}
            }
        } else {
            Step 're-registration failed; restoring the previous registration file.'
            if ($confBackup) { try { Copy-Item -LiteralPath $confBackup -Destination $conf -Force -ErrorAction Stop } catch {} }
        }
        if ($confBackup) { Remove-Item -LiteralPath $confBackup -Force -ErrorAction SilentlyContinue }
    }

    function Get-ExitBucket([string]$ip) {
        # The free-tier quota is bucketed per /64 on IPv6 and per /32 (the exact
        # address) on IPv4, so remember buckets rather than individual addresses.
        if (-not $ip) { return '' }
        if ($ip.Contains(':')) {
            $parts = $ip.Split(':')
            return (($parts | Select-Object -First 4) -join ':') + '::/64'
        }
        return $ip
    }

    function Read-BadIps {
        # IP -> unix ms when it last answered LIMITED. The WARP BOM pool is tiny
        # (about four IPs), so remembering them avoids wasting probes on repeats.
        $map = @{}
        try {
            $path = Join-Path (Join-Path $stateRoot 'opencode') 'warpkit-bad-ips.json'
            if (Test-Path -LiteralPath $path -PathType Leaf) {
                $raw = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
                $cutoff = ([datetime]::UtcNow - [datetime]'1970-01-01').TotalMilliseconds - 6 * 3600 * 1000
                foreach ($prop in $raw.PSObject.Properties) {
                    if ([double]$prop.Value -gt $cutoff) { $map[$prop.Name] = [double]$prop.Value }
                }
            }
        } catch {}
        return $map
    }

    function Save-BadIps($map) {
        try {
            $dir = Join-Path $stateRoot 'opencode'
            New-Item -ItemType Directory -Force -Path $dir -ErrorAction SilentlyContinue | Out-Null
            ($map | ConvertTo-Json -Compress) | Set-Content -LiteralPath (Join-Path $dir 'warpkit-bad-ips.json') -Force -ErrorAction SilentlyContinue
        } catch {}
    }

    function Rotate-Once([string]$away) {
        # Same sequence the GUI's "Reset connection" performs, verified live on
        # this machine: connect -> rotate-keys -> disconnect -> connect. The new
        # key pair keeps the registration and the reconnect moves the exit.
        $null = Invoke-Warp @('connect') 15
        try { Wait-FreshTunnel 30 | Out-Null } catch {}
        Invoke-Warp @('tunnel', 'rotate-keys') 40 | Out-Null
        $null = Invoke-Warp @('disconnect') 15
        Start-Sleep -Milliseconds 1500
        $null = Invoke-Warp @('connect') 15
        # Wait for a fresh tunnel before tracing: while it reconnects, DNS and
        # TCP both fail and trace polling only burns time.
        try { Wait-FreshTunnel 30 | Out-Null } catch {}
        # Poll the trace until the exit differs from the one we are leaving.
        $deadline = (Get-Date).AddSeconds(30)
        while ((Get-Date) -lt $deadline) {
            $ip = Get-TraceIp
            if ($ip -and $ip -ne $away) { return $ip }
            Start-Sleep -Milliseconds 1500
        }
        return $null
    }

    $failure = $null
    $success = $false
    $verified = $false
    $proxied = $false

    try {
        Step 'closing OpenCode...'
        Stop-AppStack
        Ok 'OpenCode closed.'

        Step 'stopping the background engine so the fresh session starts clean...'
        Stop-AppStack
        Ok 'background engine stopped.'

        if ($Mode -ne 'KeysOnly') {
            Step 'clearing the stored auth identity so the next start reconnects fresh...'
            Clear-Auth
        } else {
            Step 'keeping the stored identity (KeysOnly)...'
        }

        Step 'waiting for the WARP daemon...'
        $warpCli = Find-WarpCli
        $daemonReady = $false
        if ($warpCli) {
            $daemonReady = Wait-WarpDaemon 30
            if (-not $daemonReady) {
                Step 'WARP daemon not ready; continuing without route rotation'
                if (-not $failure) { $failure = 'WARP daemon did not become ready.' }
            }
        } else {
            Step 'WARP CLI not found; continuing without route rotation'
        }

        # Optional: switch WARP to local proxy mode (like FocusCode's script).
        # Opt-in only - switching modes changes the user's working setup, so it
        # is never the default. Waits until the listener actually answers.
        if ($UseLocalProxy -and $warpCli -and $daemonReady) {
            Step ('switching WARP to local proxy mode on port ' + $warpPort + '...')
            try {
                $null = Invoke-Warp @('disconnect') 15
                $null = Invoke-Warp @('mode', 'proxy') 15
                $null = Invoke-Warp @('proxy', 'port', ([string]$warpPort)) 15
                $null = Invoke-Warp @('connect') 15
                $deadline = (Get-Date).AddSeconds(30)
                $listening = $false
                while ((Get-Date) -lt $deadline) {
                    $r = Invoke-Curl @('-sS', '--max-time', '5', '-x', $proxyUrl, $traceUrl) 8
                    if ($r -and $r.ExitCode -eq 0 -and $r.StdOut -match 'ip=') { $listening = $true; break }
                    Start-Sleep -Milliseconds 800
                }
                if ($listening) { Ok 'local proxy is listening.' } else { Bad 'local proxy did not answer; staying on the tunnel.' }
            } catch { Bad ('proxy mode failed: ' + $_.Exception.Message) }
        }

        # Decide how to reach the network: use the local proxy only if WARP is
        # actually configured in proxy mode. In the user's real mode (warp+dot,
        # "Traffic and DNS (TLS)") the tunnel carries everything and there is no
        # listener on the proxy port - forcing mode proxy was the crash.
        $useProxy = $false
        if ($warpCli -and $daemonReady) {
            try {
                $wSettings = Invoke-Warp @('settings') 15
                if ($wSettings -match 'WarpProxy on port (\d+)') {
                    $useProxy = $true
                    $warpPort = [int]$Matches[1]
                    $proxyUrl = 'http://127.0.0.1:' + $warpPort
                    Step ('WARP is in proxy mode (port ' + $warpPort + '); routing via the local proxy.')
                } else {
                    Step 'WARP is in tunnel mode; routing directly through the WARP tunnel.'
                }
            } catch {}
        }

        $before = Get-TraceIp
        if (-not $before) { Step 'could not read a baseline route IP' }

        Step 'checking whether the limit is still counted here...'
        $current = Confirm-Usage
        if ($current -eq $true) {
            if ($ForceRotate) {
                # The limit error just happened, so a quick FREE probe is not
                # trusted (a shared IP can have a couple of requests left and
                # then exhaust). Rotate anyway on the automatic path.
                Step 'the limit was just hit, so a free probe is not trusted; rotating anyway...'
            } else {
                $success = $true
                $verified = $true
                Ok 'free usage still works here, so nothing changes.'
            }
        } elseif ($current -eq $false) {
            Step 'the limit is counted here; resetting it on a fresh route...'
        } else {
            Step 'could not check the limit; resetting on a fresh route anyway...'
        }

        if (-not $verified -and $warpCli -and $daemonReady) {
          try {
            # Never change the user's WARP mode: their working setup is warp+dot
            # ("Traffic and DNS (TLS)"). Just make sure the tunnel is up; the
            # rotation below is exactly what the GUI's Reset connection does.
            $null = Invoke-Warp @('connect') 15
            $unknownStreak = 0
            $limitedStreak = 0
            $reregistered = $false
            $badIps = Read-BadIps
            if ($badIps.Count) { Step ('remembering ' + $badIps.Count + ' recently limited exit(s).') }
            for ($attempt = 1; $attempt -le 8 -and -not $verified; $attempt++) {
                if ($attempt -eq 1) { Step 'resetting the WARP connection...' } else { Step ('resetting the WARP connection... (attempt ' + $attempt + ')') }
                $after = $null
                try { $after = Rotate-Once $before } catch { $failure = $_.Exception.Message }
                if (-not $after) {
                    Step 'the WARP route did not come up in time.'
                    Start-Sleep -Seconds ([Math]::Min(2 + $attempt, 6))
                    continue
                }
                if ($before -and $after -eq $before) {
                    Step 'route did not change; trying another cycle...'
                    $before = $after
                    Start-Sleep -Seconds ([Math]::Min(2 + $attempt, 6))
                    continue
                }
                if ($before) { Step ('exit changed: ' + $before + ' -> ' + $after) }
                $bucket = Get-ExitBucket $after
                if ($bucket -and $badIps.ContainsKey($bucket)) {
                    # This exit range answered LIMITED recently: skip the probe
                    # and rotate again instead of wasting a model call on it.
                    Step ('this exit range was limited recently (' + $bucket + '); rotating again...')
                    $before = $after
                    continue
                }

                $failure = $null
                $proxied = $true
                $before = $after
                Write-Host ''
                Step 'confirming the limit is gone...'
                $result = Confirm-Usage
                if ($result -eq $true) {
                    $success = $true
                    $verified = $true
                    Ok 'free usage works again.'
                    if ($bucket -and $badIps.ContainsKey($bucket)) { $badIps.Remove($bucket); Save-BadIps $badIps }
                    break
                }
                if ($result -eq $null) {
                    # Inconclusive probe: rotate again rather than trusting the
                    # route blindly. After three in a row, keep it (we cannot tell
                    # better and burning every exit helps nobody).
                    $unknownStreak++
                    if ($unknownStreak -ge 3) {
                        $success = $true
                        Ok 'could not verify; keeping the fresh route.'
                        break
                    }
                    Step 'could not verify; rotating again...'
                    continue
                }
                $unknownStreak = 0
                $limitedStreak++
                $failure = 'the limit was still counted after this route.'
                # Remember this exit range so the next run skips it instead of
                # wasting a probe on a known-exhausted shared bucket.
                if ($bucket) {
                    $badIps[$bucket] = ([datetime]::UtcNow - [datetime]'1970-01-01').TotalMilliseconds
                    Save-BadIps $badIps
                }
                # Fast stop: five fresh exits in a row all limited means the
                # bucket is not per-exit anymore (or everything is shared) -
                # rotating more only burns minutes.
                if ($limitedStreak -ge 5) {
                    Step 'five fresh exits in a row are still limited; stopping early.'
                    if (-not $failure) { $failure = 'every fresh WARP exit is still limited - the free-usage bucket does not follow the exit IP.' }
                    break
                }
                # Escalation: shared WARP IPs are often pre-exhausted. A fresh
                # registration changes the device identity and the exit pool.
                if ($attempt -ge 2 -and -not $reregistered) {
                    $reregistered = $true
                    try { Reset-WarpRegistration } catch { Step ('re-registration failed: ' + $_.Exception.Message) }
                }
            }
            if (-not $success) {
                # FocusCode semantics: a reset that did not verify must not point the
                # app at the route that just failed.
                $proxied = $false
            }
          } catch {
            $failure = $_.Exception.Message
            Bad $failure
          }
        }

        if ($probeCli -and -not $success) {
            $ms = [int64]((Get-Date).ToUniversalTime() - [datetime]'1970-01-01T00:00:00Z').TotalMilliseconds
            New-Item -ItemType Directory -Force -Path (Join-Path $stateRoot 'opencode') -ErrorAction SilentlyContinue | Out-Null
            Set-Content -LiteralPath $resetMarker -Value ([string]$ms) -NoNewline -Force -ErrorAction SilentlyContinue
            if ($failure) { Bad $failure }
            Write-Host ' The limit could not be reset. OpenCode restarts anyway; the interrupted prompt stays' -ForegroundColor DarkGray
            Write-Host ' stopped so it cannot loop, and the next automatic reset waits before trying again.' -ForegroundColor DarkGray
            Write-Host ' If every exit was limited, the quota is shared server-side: wait for the daily reset' -ForegroundColor DarkGray
            Write-Host ' (often UTC midnight) or switch to another network.' -ForegroundColor DarkGray
        } else {
            Remove-Item -LiteralPath $resetMarker -Force -ErrorAction SilentlyContinue
        }

        if ($success -and $failure) { Bad $failure }
        if ($success) { Ok 'done. back to vibecoding.' }
        Write-Host ''

        if ($proxied -and $useProxy) {
            Step 'pointing OpenCode at the fresh route...'
            $env:HTTPS_PROXY = $proxyUrl
            $env:HTTP_PROXY = $proxyUrl
            $env:FOCUSCODE_PROXY = $proxyUrl
            $env:NO_PROXY = (@($env:NO_PROXY, '127.0.0.1', 'localhost', '::1') |
                Where-Object { $_ } | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -Unique) -join ','
            Write-Host ' (the local proxy stays connected; the next reset picks a fresh route.)' -ForegroundColor DarkGray
        } elseif ($proxied) {
            Write-Host ' (WARP tunnel stays on with fresh keys: all traffic exits via the new Cloudflare route.)' -ForegroundColor DarkGray
        } else {
            Remove-Item Env:HTTPS_PROXY -ErrorAction SilentlyContinue
            Remove-Item Env:HTTP_PROXY -ErrorAction SilentlyContinue
            Remove-Item Env:FOCUSCODE_PROXY -ErrorAction SilentlyContinue
        }

        Step 'final sweep for processes spawned during the route change...'
        Stop-AppStack

        Step 'detaching OpenCode from the terminal...'
        $launchFailed = $false
        $launched = $false
        if (-not (Test-Path -LiteralPath $restartExe -PathType Leaf)) {
            $launchFailed = $true
            Bad ('Executable not found: ' + $restartExe)
        } elseif (-not (Test-Path -LiteralPath $restartCwd -PathType Container)) {
            $launchFailed = $true
            Bad ('Working directory not found: ' + $restartCwd)
        } else {
            $beforeLaunch = @(Get-AppProcesses | ForEach-Object { $_.Id })
            for ($attempt = 1; $attempt -le 3 -and -not $launched; $attempt++) {
                $commandLine = '"' + $restartExe + '"'
                $comSpec = if ($env:ComSpec -and (Test-Path -LiteralPath $env:ComSpec)) {
                    $env:ComSpec
                } else {
                    Join-Path $env:windir 'System32\cmd.exe'
                }
                Start-Process -FilePath $comSpec `
                    -ArgumentList ('/d /c start "" ' + $commandLine) `
                    -WorkingDirectory $restartCwd -WindowStyle Hidden -ErrorAction Stop | Out-Null
                $deadline = (Get-Date).AddSeconds(20)
                while ((Get-Date) -lt $deadline) {
                    $fresh = @(Get-AppProcesses | Where-Object { $beforeLaunch -notcontains $_.Id -and $_.ProcessName -eq 'OpenCode' })
                    if ($fresh.Count -gt 0) { $launched = $true; break }
                    Start-Sleep -Milliseconds 500
                }
                if (-not $launched) {
                    Start-Sleep -Seconds ([Math]::Min(2 * $attempt, 5))
                    try { Stop-AppStack } catch {}
                }
            }
            if ($launched) {
                $deadline = (Get-Date).AddSeconds(30)
                $stable = $false
                while ((Get-Date) -lt $deadline) {
                    if (-not @(Get-Process -Name OpenCode -ErrorAction SilentlyContinue).Count) { break }
                    $stable = $true
                    Start-Sleep -Seconds 1
                }
                if ($stable) { Ok 'OpenCode launcher started independently.' } else { $launchFailed = $true; Bad 'OpenCode did not stay up.' }
            } else {
                $launchFailed = $true
                Bad 'Launch failed: no fresh OpenCode process appeared.'
            }
        }

        Write-Host ''
        Write-Host '========================================' -ForegroundColor Cyan
        Write-Host ' Finished. Check the messages above.' -ForegroundColor Cyan
        Write-Host '========================================' -ForegroundColor Cyan

        if ($launchFailed -or $failure -or ($probeCli -and -not $success)) { $finalCode = 1 } else { $finalCode = 0 }
        if ($DonePath) { Set-Content -LiteralPath $DonePath -Value ([string]$finalCode) -NoNewline -Force -ErrorAction SilentlyContinue }
        Write-Output ('log: ' + $log)
    } catch {
        Bad $_.Exception.Message
        $finalCode = 1
        if ($DonePath) { Set-Content -LiteralPath $DonePath -Value '1' -NoNewline -Force -ErrorAction SilentlyContinue }
        Write-Output ('log: ' + $log)
    }
} finally {
    # Done-if-missing + pause live here so EVERY failure path (throws included)
    # stays readable instead of the window vanishing like a crash.
    if ($DonePath -and -not (Test-Path -LiteralPath $DonePath -PathType Leaf)) {
        Set-Content -LiteralPath $DonePath -Value ([string]$finalCode) -NoNewline -Force -ErrorAction SilentlyContinue
    }
    try { Stop-Transcript | Out-Null } catch {}
    # Release the mutex BEFORE the keypress window. Holding it through a long
    # pause silently refused every later auto-reset (the hook fires again on the
    # next limit error and was blocked with no trace).
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
    try {
        if (-not [Console]::IsInputRedirected) {
            # Automatic runs only need a short window; a manual run keeps ten
            # minutes so the whole output can be read.
            $pauseSeconds = if ($ForceRotate) { 25 } else { 600 }
            try { while ([Console]::KeyAvailable) { $null = [Console]::ReadKey($true) } } catch {}
            Write-Host ('press any key to close this window (it closes itself in ' + [Math]::Round($pauseSeconds / 60) + ' minute(s)).') -ForegroundColor DarkGray
            $closeAt = (Get-Date).AddSeconds($pauseSeconds)
            while ((Get-Date) -lt $closeAt) {
                try {
                    if ([Console]::KeyAvailable) { break }
                } catch {
                    Start-Sleep -Milliseconds 500
                    continue
                }
                Start-Sleep -Milliseconds 250
            }
        }
    } catch {}
}

if ($finalCode -eq 1) { exit 1 }
exit 0
