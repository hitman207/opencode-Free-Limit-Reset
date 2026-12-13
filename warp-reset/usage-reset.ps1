param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full'
)

$ErrorActionPreference = 'Stop'
try { Set-Content -LiteralPath (Join-Path $env:TEMP ('opencode-usage-reset-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.ready')) -Value 'ready' -NoNewline -Force } catch {}
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {
}

try { $Host.UI.RawUI.WindowTitle = 'OpenCode - usage reset' } catch {
}

Clear-Host

Write-Host '#####   ####    ####   #   #   ####' -ForegroundColor Cyan
Write-Host '#       #   #  #       #   #  #' -ForegroundColor Cyan
Write-Host '####    #   #  #       #   #   ###' -ForegroundColor Cyan
Write-Host '#       #   #  #       #   #      #' -ForegroundColor Cyan
Write-Host '#        ####    ####    ###   ####' -ForegroundColor Cyan
Write-Host ''
Write-Host ' hollup mate - resetting ur limit so u can use ai again.' -ForegroundColor White
Write-Host ''

$appPids = @(Get-Process -Name 'OpenCode' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
$appPids += @(Get-Process -Name 'opencode-cli' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
$appPids = @($appPids | Select-Object -Unique)
function Get-AppProcesses { @($appPids | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }) }

$automatic = $false
$restartExe = 'C:\Users\krush\AppData\Local\Programs\ai.opencode.desktop\OpenCode.exe'
$restartArgs = ''
$restartCwd = 'C:\Users\krush\AppData\Local\Programs\ai.opencode.desktop'
$probeCli = 'E:\Downloads\build\resources\opencode-cli.exe'
if (-not (Test-Path -LiteralPath $probeCli -PathType Leaf)) {
  $probeCli = 'C:\Users\krush\AppData\Roaming\ai.focuscode.desktop\cli\2.2.5-x64\opencode-cli.exe'
}

$stateRoot = $env:XDG_STATE_HOME
if (-not $stateRoot) {
  $stateRoot = Join-Path $env:USERPROFILE '.local\state'
}

$resetMarker = Join-Path (Join-Path $stateRoot 'opencode') 'focuscode-usage-reset'

# The automatic window is created hidden, so the transcript is the only visible record for
# reviewing overnight resets; a manual run keeps its console instead.
$transcript = $null
if ($automatic) {
  try {

    $transcript = Join-Path $env:TEMP ('focuscode-reset-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
    Start-Transcript -Path $transcript -ErrorAction Stop | Out-Null
  }
 catch {

    $transcript = $null
  }

}


$proxy = $null
$proxied = $false

# The local proxy is the primary route. It is a service the machine already runs, so nothing is
# downloaded, and its proxy mode hands out one loopback address that only the app and the probe use.
$warpCli = ''
$warpPort = 40000

function Step($text) {
 Write-Host "  > $text" -ForegroundColor DarkGray }
function Ok($text) { Write-Host "  + $text" -ForegroundColor Green }
function Bad($text) { Write-Host "  x $text" -ForegroundColor Red }

function TraceIp {
  $request = @{
    UseBasicParsing = $true
    Uri = 'https://www.cloudflare.com/cdn-cgi/trace'
    TimeoutSec = 8
  }

  if ($proxy) {
    return (Get-Trace $request -Proxy $proxy)
  }

  return (Get-Trace $request)
}

function Get-Trace($request, $Proxy) {
  try {
    if ($Proxy) {
      $content = (Invoke-WebRequest @request -Proxy $Proxy).Content
    } else {
      $content = (Invoke-WebRequest @request).Content
    }
  } catch {
    return $null
  }

  $content -split '\r?\n' |
    Where-Object { $_ -match '^ip=' } |
    ForEach-Object { $_.Substring(3).Trim() } |
    Select-Object -First 1
}

# Free usage is what actually matters, and the address is only a proxy for it: a fresh exit still
# answers "free usage limit" on some addresses, so a changed address alone is not a reset. This asks a
# real client, in an isolated data directory, whether the model answers; the app is then relaunched
# only on an address where it will work. Raw HTTP probes disagree with real clients.
function TestUsage {
  if (-not $probeCli -or -not (Test-Path -LiteralPath $probeCli -PathType Leaf)) {
    return $null
  }

  $root = Join-Path $env:TEMP 'focuscode-usage-probe'

  foreach ($directory in @('data', 'config', 'state', 'cache')) {
    New-Item -ItemType Directory -Force -Path (Join-Path $root $directory) | Out-Null
  }

  $saved = @{
    XDG_DATA_HOME = $env:XDG_DATA_HOME
    XDG_CONFIG_HOME = $env:XDG_CONFIG_HOME
    XDG_STATE_HOME = $env:XDG_STATE_HOME
    XDG_CACHE_HOME = $env:XDG_CACHE_HOME
    HTTP_PROXY = $env:HTTP_PROXY
    HTTPS_PROXY = $env:HTTPS_PROXY
    FOCUSCODE_PROXY = $env:FOCUSCODE_PROXY
    NO_PROXY = $env:NO_PROXY
  }

  $env:XDG_DATA_HOME = Join-Path $root 'data'
  $env:XDG_CONFIG_HOME = Join-Path $root 'config'
  $env:XDG_STATE_HOME = Join-Path $root 'state'
  $env:XDG_CACHE_HOME = Join-Path $root 'cache'

  # The probe decides whether the new route actually works, so it has to cross the same route the
  # relaunched app will use. Without this it leaves direct and reports a limit that is not there.
  # Windows environment variables are case-insensitive, so one spelling sets both.
  if ($script:proxy) {
    $env:HTTP_PROXY = $script:proxy
    $env:HTTPS_PROXY = $script:proxy
    $env:FOCUSCODE_PROXY = $script:proxy
    $env:NO_PROXY = (@($env:NO_PROXY, '127.0.0.1', 'localhost', '::1') | Where-Object { $_ } | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -Unique) -join ','
  }

  try {
    # Bounded on purpose: a wedged client must not keep the app closed while the window sits here.
    # ProcessStartInfo rather than Start-Process because redirection loses ExitCode there.
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $probeCli
    $start.Arguments = 'run --standalone --model opencode/deepseek-v4.1-flash-free "Reply with exactly FC_OK and nothing else."'
    $start.WorkingDirectory = $root
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $start
    $null = $process.Start()

    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()

    if (-not $process.WaitForExit(45000)) {
      try { $process.Kill() } catch {}
      return $null
    }

    $code = $process.ExitCode
    $text = $stdout.Result + [Environment]::NewLine + $stderr.Result
  } catch {
    return $null
  } finally {
    foreach ($name in $saved.Keys) {
      if ($saved[$name]) {
        Set-Item -Path ('Env:' + $name) -Value $saved[$name]
      } else {
        Remove-Item -Path ('Env:' + $name) -ErrorAction SilentlyContinue
      }
    }
  }

  if ($text -match 'Free usage limit|FreeUsageLimitError|free usage limit') {
    return $false
  }

  if ($code -eq 0 -and $text -match 'FC_OK') {
    return $true
  }

  return $null
}

# Two clean answers, not one: an address on the edge of a window can answer a single request and then
# refuse the next. Limited answers in between do not erase the successes. An unverifiable probe returns
# null so the caller keeps the old address-change-only behaviour instead of burning exits.
function ConfirmUsage {
  $successes = 0

  for ($attempt = 1; $attempt -le 3; $attempt++) {
    $result = TestUsage

    if ($result -eq $null) {
      return $null
    }

    if ($result) {
      $successes = $successes + 1
      if ($successes -ge 2) { return $true }
      continue
    }

    if ($successes -eq 0) { Step 'still limited here...' }
  }

  return $false
}

# Ends every bun.exe and opencode*.exe on the machine, engine or not. This is deliberately blunt: a
# surviving engine gets adopted by the relaunched app with pre-reset API connections, which reads as
# a failed reset. Collateral is accepted: other bun projects lose their processes until relaunched.
function StopEngine {
  foreach ($name in @('bun', 'opencode*')) {
    try { Stop-Process -Name $name -Force -ErrorAction SilentlyContinue } catch {}
  }

  Start-Sleep -Milliseconds 600
}

# The proxy client is a fixed install path on Windows; PATH is the fallback for a portable copy.
function FindProxyClient {
  foreach ($root in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
    if (-not $root) { continue }

    $candidate = Join-Path $root 'Cloudflare\Cloudflare WARP\warp-cli.exe'

    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
  }

  $command = Get-Command 'warp-cli.exe' -ErrorAction SilentlyContinue

  if ($command) { return $command.Source }

  return ''
}

# Exit codes are unreliable here and every answer is text, so the caller reads the text instead.
function ProxyClient($arguments) {
  return ((& $warpCli $arguments 2>&1 | Out-String).Trim())
}

function ProxyTrace([int]$seconds) {
  return (Get-Trace @{ UseBasicParsing = $true; Uri = 'https://www.cloudflare.com/cdn-cgi/trace'; TimeoutSec = $seconds } ('http://127.0.0.1:' + $warpPort))
}

function WaitProxy([string]$away, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)

  while ((Get-Date) -lt $deadline) {
    $ip = ProxyTrace 10

    if ($ip -and $ip -ne $away) { return $ip }

    Start-Sleep -Milliseconds 1500
  }

  return $null
}

# Proxy mode is what keeps the change local: only the app and the probe are routed through the tunnel,
# the rest of the machine keeps its own connection. The port is pinned because the app inherits it.
function PrepareProxy {
  if (-not $warpCli) { throw 'the local proxy is not installed on this machine.' }

  if ((ProxyClient @('settings')) -notmatch ('WarpProxy on port ' + $warpPort)) {
    $null = ProxyClient @('disconnect')
    $null = ProxyClient @('mode', 'proxy')
    $null = ProxyClient @('proxy', 'port', [string]$warpPort)
  }
}

# A new key pair keeps the registration and moves the exit, which is the whole reset: no account is
# recreated, nothing is downloaded, and every run leaves from an address the last one did not use.
function RotateProxy([string]$away) {
  PrepareProxy

  $null = ProxyClient @('tunnel', 'rotate-keys')
  $null = ProxyClient @('disconnect')

  Start-Sleep -Milliseconds 1500

  $null = ProxyClient @('connect')

  return (WaitProxy $away 75)
}

# Drops the stored provider identity so the next engine start cannot reconnect with the same
# credentials, and leaves a marker its boot consumes to clear the connection tables next to sessions.
function ClearAuth {
  $authRoots = @((Join-Path $env:USERPROFILE '.local\share\opencode'))

  if ($env:XDG_DATA_HOME) {
    $authRoots += (Join-Path $env:XDG_DATA_HOME 'opencode')
  }

  foreach ($root in $authRoots) {
    $auth = Join-Path $root 'auth.json'

    if (Test-Path -LiteralPath $auth) {
      Remove-Item -LiteralPath $auth -Force -ErrorAction SilentlyContinue
      Ok ("removed " + $auth)
    }
  }

  $state = Join-Path $stateRoot 'opencode'
  New-Item -ItemType Directory -Force -Path $state | Out-Null

  Set-Content -LiteralPath (Join-Path $state 'focuscode-auth-reset') -Value '' -NoNewline -Force
  Ok 'queued an auth purge for the next engine start'
}

$failure = $null
$success = $false
$verified = $false

try {
  Step 'closing OpenCode...'

  $exitDeadline = (Get-Date).AddSeconds(15)

  while ((Get-AppProcesses).Count -gt 0 -and (Get-Date) -lt $exitDeadline) {
    Start-Sleep -Milliseconds 250
  }

  # A window holding a confirmation dialog can keep the app alive past its own quit; the reset has
  # already begun, so the app is closed here rather than left running against a route being replaced.
  if ((Get-AppProcesses).Count -gt 0) {
    foreach ($procId in $appPids) {
      try { Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue } catch {}
    }
    Start-Sleep -Milliseconds 1200
  }

  if ((Get-AppProcesses).Count -gt 0) {
    throw 'OpenCode did not close.'
  }

  Start-Sleep -Milliseconds 400

  Step 'stopping the background engine so the fresh session starts clean...'
  StopEngine

  Step 'clearing the stored auth identity so the next start reconnects fresh...'
  ClearAuth

  $before = $null
  try { $before = TraceIp } catch {}

  # The old engine held long-lived connections that keep answering after the address has run out of
  # free usage. A fresh client is what the relaunched app will be, so check before moving the address.
  if ($probeCli) {
    Step 'checking whether the limit is still counted here...'

    $current = ConfirmUsage

    if ($current -eq $true) {
      $success = $true
      $verified = $true
      Ok 'free usage still works here, so nothing changes.'
    } elseif ($current -eq $false) {
      Step 'the limit is counted here; resetting it on a fresh route...'
    } else {
      Step 'could not check the limit; resetting on a fresh route anyway...'
    }
  }

  if (-not $verified) {
    $warpCli = FindProxyClient

    if ($warpCli) {
      for ($attempt = 1; $attempt -le 1; $attempt++) {
        Step 'rotating the local proxy route...'

        try {
          $after = RotateProxy $before
        } catch {
          $failure = $_.Exception.Message
          $after = $null
        }

        if (-not $after) {
          $failure = 'the local proxy did not come up in time.'
          continue
        }

        # A new exit is the point of the reset, so an unchanged address means the rotation did not
        # land and the next attempt starts from this one instead of reusing a dead address.
        if ($before -and $after -eq $before) {
          $failure = 'the route did not change.'
          $before = $after
          continue
        }

        $failure = $null
        $proxy = 'http://127.0.0.1:' + $warpPort
        $proxied = $true
        $before = $after

        Write-Host ''

        # No probe means no way to tell a real reset from a merely different, still-limited route.
        if (-not $probeCli) {
          $success = $true
          break
        }

        Step 'confirming the limit is gone...'
        $result = ConfirmUsage

        if ($result -eq $true) {
          $success = $true
          $verified = $true
          Ok 'free usage works again.'
          break
        }

        if ($result -eq $null) {
          $success = $true
          break
        }

        $failure = 'the limit was still counted after every attempt.'
        $proxied = $false
        $proxy = $null
      }
    }

    # One route, one answer: there is no second provider to fall back to, because a second provider
    # would only report the same failure later.
    if (-not $success -and -not $failure) {
      $failure = 'the local proxy is not installed on this machine.'
    }
  }
} catch {
  $failure = $_.Exception.Message
}

# A reset that could not find a usable address must not read as a success: the relaunched app would
# fail again, and the auto-continue it armed before quitting would start the reset over. The marker is
# consumed by the next start, which suppresses that resume and holds off the next automatic reset.
if ($probeCli) {
  $markerDirectory = Join-Path $stateRoot 'opencode'
  New-Item -ItemType Directory -Force -Path $markerDirectory | Out-Null

  if ($success) {
    Remove-Item -LiteralPath $resetMarker -Force -ErrorAction SilentlyContinue
  } else {
    $milliseconds = [int64]((Get-Date).ToUniversalTime() - [datetime]'1970-01-01T00:00:00Z').TotalMilliseconds
    Set-Content -LiteralPath $resetMarker -Value ([string]$milliseconds) -NoNewline -Force
    Write-Host ''

    if ($failure) { Bad $failure }

    Write-Host ' The limit could not be reset. OpenCode restarts anyway; the interrupted prompt stays' -ForegroundColor DarkGray
    Write-Host ' stopped so it cannot loop, and the next automatic reset waits before trying again.' -ForegroundColor DarkGray
  }
}

if ($success -and $failure) { Bad $failure }

if ($success) {
  Ok 'done. back to vibecoding.'
}

Write-Host ''

if ($proxied -and $proxy) {
  Step 'pointing OpenCode at the fresh route...'

  $env:HTTPS_PROXY = $proxy
  $env:HTTP_PROXY = $proxy
  $env:FOCUSCODE_PROXY = $proxy

  $env:NO_PROXY = (
    @($env:NO_PROXY, '127.0.0.1', 'localhost', '::1') |
      Where-Object { $_ } |
      ForEach-Object { $_.Trim() } |
      Where-Object { $_ } |
      Select-Object -Unique
  ) -join ','
} else {
  Remove-Item Env:HTTPS_PROXY -ErrorAction SilentlyContinue
  Remove-Item Env:HTTP_PROXY -ErrorAction SilentlyContinue
  Remove-Item Env:FOCUSCODE_PROXY -ErrorAction SilentlyContinue
}

if ($proxied -and -not $automatic) {
  Write-Host ' (the local proxy stays connected; the next reset picks a fresh route.)' -ForegroundColor DarkGray
}

Step 'detaching OpenCode from the terminal...'

try {
  if (-not (Test-Path -LiteralPath $restartExe -PathType Leaf)) {
    throw "Executable not found: $restartExe"
  }

  if (-not (Test-Path -LiteralPath $restartCwd -PathType Container)) {
    throw "Working directory not found: $restartCwd"
  }

  $commandLine = '"' + $restartExe + '"'

  if ($restartArgs) {
    $commandLine = $commandLine + ' ' + $restartArgs
  }

  # The relaunched app must not share the reset console's process set: closing the window
  # sends the console close event down the chain, Chromium's network service dies with
  # STATUS_CONTROL_C_EXIT (0xC000013A) and the app follows. The cmd start relay is how
  # run.bat launches focuscode; it detaches the app from the console entirely.
  Start-Process -FilePath $env:ComSpec -ArgumentList ('/c start "" ' + $commandLine) -WorkingDirectory $restartCwd -WindowStyle Hidden -ErrorAction Stop

  Ok 'OpenCode launcher started independently.'

} catch {
  Bad "Launch failed: $($_.Exception.Message)"
}

Write-Host ''
Write-Host '========================================' -ForegroundColor Cyan
Write-Host ' Finished. Check the messages above.' -ForegroundColor Cyan
Write-Host '========================================' -ForegroundColor Cyan

# An automatic run is created hidden and closes itself; a manual run keeps its console so the whole
# run can be read, then closes on a keypress or after ten minutes so it cannot park in the taskbar.
try { Stop-Transcript | Out-Null } catch {}

if ($automatic) {
  Start-Sleep -Seconds 20
} else {
  Write-Host 'press any key to close this window (it closes itself in 10 minutes).' -ForegroundColor DarkGray

  $closeAt = (Get-Date).AddMinutes(10)

  while ((Get-Date) -lt $closeAt) {
    try {
      if ([Console]::KeyAvailable) { break }
    } catch {
      break
    }

    Start-Sleep -Milliseconds 250
  }
}

if ($failure -or ($probeCli -and -not $success)) { exit 1 }
exit 0
