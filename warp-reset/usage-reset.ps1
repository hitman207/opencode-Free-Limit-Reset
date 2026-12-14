# WARP Kit / OpenCode usage reset - hardened.
# Windows PowerShell 5.1. One console, one mutex, bounded waits, verified outcome.
param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy = 'http://127.0.0.1:40000',
    [string] $ReadyPath = '',
    [string] $DonePath = '',
    [switch] $DryRun
)

$ErrorActionPreference = 'Stop'
try { $PSNativeCommandUseErrorActionPreference = $false } catch {}

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\WarpKitUsageResetChild', [ref]$createdNew)
if (-not $createdNew) {
    $mutex.Dispose()
    Write-Host 'A WARP reset is already running; ignoring this request.'
    exit 3
}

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
    Step 'Would close OpenCode, clear auth, rotate the proxy route, verify free usage, and relaunch OpenCode.'
    Ok 'Dry run only. Nothing was changed.'
    if ($DonePath) { Set-Content -LiteralPath $DonePath -Value '0' -NoNewline -Force }
    Write-Output ('log: ' + $log)
    return
}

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
    $probeCli = 'C:\Users\krush\AppData\Roaming\ai.opencode.desktop\cli\2.5.1-x64\opencode-cli.exe'
    if (-not (Test-Path -LiteralPath $probeCli -PathType Leaf)) {
        $probeCli = 'E:\Downloads\build\resources\opencode-cli.exe'
    }
    $patchedCli = 'E:\Downloads\build\resources\opencode-cli.exe'

    function Get-AppProcesses {
        $names = @('OpenCode', 'opencode-cli', 'opencode-pty', 'bun', 'crashpad-handler', 'Update')
        $procs = @()
        foreach ($name in $names) { $procs += @(Get-Process -Name $name -ErrorAction SilentlyContinue) }
        try {
            $helpers = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -and $_.CommandLine -match 'opencode' })
            foreach ($h in $helpers) { $procs += @(Get-Process -Id $h.ProcessId -ErrorAction SilentlyContinue) }
        } catch {}
        @($procs | Where-Object { $_ } | Sort-Object Id -Unique)
    }

    function Stop-AppStack {
        $alive = @(Get-AppProcesses)
        foreach ($proc in $alive) { try { $null = $proc.CloseMainWindow() } catch {} }
        $deadline = (Get-Date).AddSeconds(6)
        while (@(Get-AppProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
        $alive = @(Get-AppProcesses)
        foreach ($proc in $alive) {
            try { Stop-Process -Id $proc.Id -Force -ErrorAction Stop } catch {}
        }
        $deadline = (Get-Date).AddSeconds(10)
        while (@(Get-AppProcesses).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 250 }
        if (@(Get-AppProcesses).Count -gt 0) { throw 'OpenCode stack did not stop.' }
        Start-Sleep -Milliseconds 1500
    }

    function Clear-Auth {
        foreach ($root in @((Join-Path $env:USERPROFILE '.local\share\opencode'), (Join-Path $dataRoot 'opencode'))) {
            $auth = Join-Path $root 'auth.json'
            if (Test-Path -LiteralPath $auth -PathType Leaf) {
                Remove-Item -LiteralPath $auth -Force -ErrorAction SilentlyContinue
                Ok ('removed ' + $auth)
            }
        }
        New-Item -ItemType Directory -Force -Path (Join-Path $stateRoot 'opencode') | Out-Null
        Set-Content -LiteralPath $authMarker -Value '' -NoNewline -Force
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
        $outF = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-warp-out-' + $PID + '.txt')
        $errF = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-warp-err-' + $PID + '.txt')
        $p = Start-Process -FilePath $warpCli -ArgumentList $CliArgs -NoNewWindow -PassThru `
                -RedirectStandardOutput $outF -RedirectStandardError $errF
        if (-not $p.WaitForExit($TimeoutSec * 1000)) {
            try { $p.Kill() } catch {}
            throw ('warp-cli ' + ($CliArgs -join ' ') + ' timed out')
        }
        $out = (Get-Content -LiteralPath $outF -Raw -ErrorAction SilentlyContinue)
        $err = (Get-Content -LiteralPath $errF -Raw -ErrorAction SilentlyContinue)
        Remove-Item -LiteralPath $outF, $errF -Force -ErrorAction SilentlyContinue
        if ($p.ExitCode -ne 0) { throw ('warp-cli ' + ($CliArgs -join ' ') + ' failed: ' + $err + $out) }
        return $out
    }

    function Wait-WarpDaemon([int]$TimeoutSec = 20) {
        $deadline = (Get-Date).AddSeconds($TimeoutSec)
        while ((Get-Date) -lt $deadline) {
            $svc = Get-Service -Name CloudflareWARP -ErrorAction SilentlyContinue
            if ((Test-Path -LiteralPath $warpPipe) -and $svc -and $svc.Status -eq 'Running') {
                try {
                    $s = Invoke-Warp @('-j', 'status') 10 | ConvertFrom-Json
                    if ($s.status) { return }
                } catch {}
            }
            Start-Sleep -Milliseconds 500
        }
        throw 'WARP daemon did not become ready.'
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

    function Get-TraceIp {
        for ($i = 1; $i -le 3; $i++) {
            $lines = @(& $curl -sS --max-time 10 -x $proxyUrl $traceUrl 2>$null)
            if ($LASTEXITCODE -eq 0) {
                $ip = $null
                $warpOn = $false
                foreach ($line in $lines) {
                    if ($line -like 'warp=on*') { $warpOn = $true }
                    if ($line -like 'ip=*') { $ip = $line.Substring(3).Trim() }
                }
                if ($warpOn -and $ip) { return $ip }
            }
            Start-Sleep -Milliseconds 700
        }
        return $null
    }

    function Invoke-Probe {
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
            $env:HTTP_PROXY = $proxyUrl
            $env:HTTPS_PROXY = $proxyUrl
            $env:FOCUSCODE_PROXY = $proxyUrl
            $env:NO_PROXY = (@($saved['NO_PROXY'], '127.0.0.1', 'localhost', '::1') |
                Where-Object { $_ } | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -Unique) -join ','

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
            if ($text -match 'FreeUsageLimitError|free usage limit') { return 'LIMITED' }
            if ($p.ExitCode -eq 0 -and $outTask.Result.Trim() -eq 'FC_OK') { return 'FREE' }
            return 'UNKNOWN'
        } catch {
            return 'UNKNOWN'
        } finally {
            foreach ($n in $saved.Keys) { [Environment]::SetEnvironmentVariable($n, $saved[$n]) }
            Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

    function Confirm-Usage {
        $free = 0
        $limited = 0
        for ($attempt = 1; $attempt -le 5; $attempt++) {
            $result = Invoke-Probe
            if ($result -eq 'FREE') {
                $free++
                if ($free -ge 2) { return $true }
                continue
            }
            if ($result -eq 'LIMITED') {
                $limited++
                if ($limited -ge 1) { Step 'still limited here...' }
                if ($limited -ge 2) { return $false }
                continue
            }
            Step ('probe inconclusive (' + $result + '); retrying...')
            Start-Sleep -Seconds ([Math]::Min(2 * $attempt, 10))
        }
        return $null
    }

    function Rotate-Once([string]$away) {
        Invoke-Warp @('disconnect') 15 | Out-Null
        Wait-WarpState 'Disconnected' 10 | Out-Null
        $conf = 'C:\ProgramData\Cloudflare\conf.json'
        $keyBefore = ''
        try { $keyBefore = (Get-Content -LiteralPath $conf -Raw | ConvertFrom-Json).own_public_key } catch {}
        Invoke-Warp @('tunnel', 'rotate-keys') 40 | Out-Null
        Start-Sleep -Seconds 1
        $keyAfter = ''
        try { $keyAfter = (Get-Content -LiteralPath $conf -Raw | ConvertFrom-Json).own_public_key } catch {}
        if ($keyBefore -and $keyAfter -eq $keyBefore) { Step 'rotate-keys did not change the local key' }
        Invoke-Warp @('connect') 15 | Out-Null
        Wait-WarpState 'Connected' 30 | Out-Null
        try {
            $stats = Invoke-Warp @('-j', 'tunnel', 'stats') 10 | ConvertFrom-Json
            if ($stats.secs_since_last_handshake -gt 15) { throw 'stale handshake' }
        } catch {}
        return (Get-TraceIp)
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

        Step 'waiting for the local proxy daemon...'
        $warpCli = Find-WarpCli
        if ($warpCli) { Wait-WarpDaemon 20 } else { Step 'WARP CLI not found; continuing without proxy rotation' }

        $before = Get-TraceIp
        if (-not $before) { Step 'could not read a baseline route IP' }

        Step 'checking whether the limit is still counted here...'
        $current = Confirm-Usage
        if ($current -eq $true) {
            $success = $true
            $verified = $true
            Ok 'free usage still works here, so nothing changes.'
        } elseif ($current -eq $false) {
            Step 'the limit is counted here; resetting it on a fresh route...'
        } else {
            Step 'could not check the limit; resetting on a fresh route anyway...'
        }

        if (-not $verified -and $warpCli) {
            $settings = Invoke-Warp @('settings') 15
            if ($settings -notmatch ('WarpProxy on port ' + $warpPort)) {
                $null = Invoke-Warp @('disconnect') 15
                $null = Invoke-Warp @('mode', 'proxy') 15
                $null = Invoke-Warp @('proxy', 'port', ([string]$warpPort)) 15
            }
            if (-not (Get-TraceIp)) { throw 'the local proxy listener is not answering.' }

            for ($attempt = 1; $attempt -le 5 -and -not $verified; $attempt++) {
                Step ('rotating the local proxy route... (attempt ' + $attempt + ')')
                $after = $null
                try { $after = Rotate-Once $before } catch { $failure = $_.Exception.Message }
                if (-not $after) {
                    Step 'the local proxy did not come up in time.'
                    Start-Sleep -Seconds ([Math]::Min(2 + $attempt, 6))
                    continue
                }
                if ($before -and $after -eq $before) {
                    Step 'route did not change; trying another cycle...'
                    $before = $after
                    Start-Sleep -Seconds ([Math]::Min(2 + $attempt, 6))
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
                    break
                }
                if ($result -eq $null) {
                    Step 'could not verify yet; rotating again...'
                    continue
                }
                $failure = 'the limit was still counted after this route.'
            }
        }

        if ($probeCli -and -not $success) {
            $ms = [int64]((Get-Date).ToUniversalTime() - [datetime]'1970-01-01T00:00:00Z').TotalMilliseconds
            Set-Content -LiteralPath $resetMarker -Value ([string]$ms) -NoNewline -Force
            if ($failure) { Bad $failure }
            Write-Host ' The limit could not be reset. OpenCode restarts anyway; the interrupted prompt stays' -ForegroundColor DarkGray
            Write-Host ' stopped so it cannot loop, and the next automatic reset waits before trying again.' -ForegroundColor DarkGray
        } else {
            Remove-Item -LiteralPath $resetMarker -Force -ErrorAction SilentlyContinue
        }

        if ($success -and $failure) { Bad $failure }
        if ($success) { Ok 'done. back to vibecoding.' }
        Write-Host ''

        if ($proxied) {
            Step 'pointing OpenCode at the fresh route...'
            $env:HTTPS_PROXY = $proxyUrl
            $env:HTTP_PROXY = $proxyUrl
            $env:FOCUSCODE_PROXY = $proxyUrl
            $env:NO_PROXY = (@($env:NO_PROXY, '127.0.0.1', 'localhost', '::1') |
                Where-Object { $_ } | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -Unique) -join ','
            Write-Host ' (the local proxy stays connected; the next reset picks a fresh route.)' -ForegroundColor DarkGray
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
        if ($DonePath) { Set-Content -LiteralPath $DonePath -Value ([string]$finalCode) -NoNewline -Force }
        Write-Output ('log: ' + $log)

        Write-Host 'press any key to close this window (it closes itself in 10 minutes).' -ForegroundColor DarkGray
        $closeAt = (Get-Date).AddMinutes(10)
        while ((Get-Date) -lt $closeAt) {
            try { if ([Console]::KeyAvailable) { break } } catch { break }
            Start-Sleep -Milliseconds 250
        }
    } catch {
        Bad $_.Exception.Message
        $finalCode = 1
        if ($DonePath) { Set-Content -LiteralPath $DonePath -Value '1' -NoNewline -Force }
        Write-Output ('log: ' + $log)
    }
} finally {
    try { Stop-Transcript | Out-Null } catch {}
    try { $mutex.ReleaseMutex() } catch {}
    try { $mutex.Dispose() } catch {}
}

if ($finalCode -eq 1) { exit 1 }
exit 0
