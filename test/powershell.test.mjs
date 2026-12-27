import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (name) => readFileSync(new URL(`../warp-reset/${name}`, import.meta.url), 'utf8')

const usage = read('usage-reset.ps1')
const apply = read('warp-reset-apply.ps1')
const closeReopen = read('warp-close-reset-reopen.ps1')
const launcher = read('warp-restart-launcher.ps1')
const reopen = read('warp-reset-and-reopen.ps1')
const moduleSource = read('lib/WarpReset.psm1')

test('usage-reset is the single owner of the reset mutex', () => {
  const ctor = /New-Object System\.Threading\.Mutex\(\$false,\s*'Local\\WarpKitUsageReset'/g
  assert.equal((usage.match(ctor) || []).length, 1, 'one reset-mutex owner')
  assert.match(usage, /WaitOne\(0\)/)
  assert.match(usage, /AbandonedMutexException/)
  assert.doesNotMatch(usage, /WarpKitUsageResetChild/)
  assert.match(usage, /if \(-not \$haveLock\)[\s\S]{0,600}exit 3/)
})

test('restart launcher uses a separate launcher-only mutex', () => {
  assert.match(launcher, /New-Object System\.Threading\.Mutex\(\$false,\s*'Local\\WarpKitRestartLauncher'/)
  assert.match(launcher, /WaitOne\(0\)/)
  assert.match(launcher, /AbandonedMutexException/)
  assert.doesNotMatch(launcher, /'Local\\WarpKitUsageReset'/)
  assert.match(launcher, /exit 3/)
})

test('apply wrapper reports child exit via sidecar and treats missing or null as failure', () => {
  assert.match(apply, /\$exitSidecar\s*=\s*\$logPath\s*\+\s*'\.exit'/)
  assert.match(apply, /finally\s*\{[\s\S]*?Set-Content -LiteralPath \$exitSidecar/)
  assert.match(apply, /Test-Path -LiteralPath \$exitSidecar -PathType Leaf/)
  assert.match(apply, /\$proc\.ExitCode/)
  assert.match(apply, /if \(\$null -eq \$childExit\) \{ \$childExit = 1 \}/)
  assert.match(apply, /Remove-Item -LiteralPath \$exitSidecar -Force/)
})

test('close-reset-reopen uses the sidecar and never treats null exit as success', () => {
  assert.match(closeReopen, /\$childSidecar\s*=\s*\$childLog\s*\+\s*'\.exit'/)
  assert.match(closeReopen, /Test-Path -LiteralPath \$childSidecar -PathType Leaf/)
  assert.match(closeReopen, /\$child\.ExitCode/)
  assert.match(closeReopen, /if \(\$null -eq \$code\) \{ \$code = 1 \}/)
  assert.match(closeReopen, /Remove-Item -LiteralPath \$childSidecar -Force/)
})

test('restart launcher waits with a real deadline and kills the tree before releasing', () => {
  assert.doesNotMatch(launcher, /AddSeconds\(900\)/)
  assert.match(launcher, /AddSeconds\(1800\)/)
  assert.match(launcher, /taskkill\.exe/i)
  assert.match(launcher, /'\/PID'/)
  assert.match(launcher, /'\/T'/)
  assert.match(launcher, /'\/F'/)
  assert.match(launcher, /\.Kill\(\)/)
  assert.match(launcher, /WaitForExit\(/)
  assert.match(launcher, /if \(-not \$sawDone -and -not \$exited\)[\s\S]*?Stop-ProcessTree -Process \$child/)
  assert.match(launcher, /Stop-ProcessTree -Process \$stale/)
  assert.match(launcher, /if \(\$sawDone\) \{\s*\$keepChildAlive = \$true/)
  assert.doesNotMatch(launcher, /graceMs/, 'done-marker path must not hold the launcher lock through the pause')
  assert.match(launcher, /if \(\$null -eq \$childExit\) \{ \$code = 1 \}/)
  assert.match(launcher, /Remove-Item -LiteralPath \$donePath/)
  assert.match(launcher, /finally \{[\s\S]*?Remove-Item -LiteralPath \$donePath[\s\S]*?ReleaseMutex\(\)/)
})

test('usage-reset bounds stream waits and kills process trees on timeout', () => {
  assert.match(usage, /taskkill\.exe/i)
  assert.match(usage, /'\/PID'/)
  assert.match(usage, /'\/T'/)
  assert.match(usage, /'\/F'/)
  assert.match(usage, /\.Kill\(\)/)
  assert.match(usage, /\.Wait\(\$WaitMs\)/)
  assert.match(usage, /\.Dispose\(\)/)
  const boundedReads = usage.match(/Get-ProcessText/g) || []
  assert.ok(boundedReads.length >= 6, 'stdout and stderr are read through the bounded helper')
  assert.doesNotMatch(usage, /\$(outTask|errTask)\.Result/)
})

test('usage-reset finds the detached engine and re-kills leftovers until deadline', () => {
  const stack = usage.match(/function Get-AppProcesses \{[\s\S]*?\n    \}/)
  assert.ok(stack, 'Get-AppProcesses must exist')
  const stackBody = stack[0]
  assert.match(stackBody, /foreach \(\$p in \$all\) \{\s*\r?\n\s*if \(\$p\.Name -ne 'opencode-cli\.exe'\) \{ continue \}/)
  assert.match(stackBody, /serve\\s\+--service/)
  assert.match(stackBody, /-not \$byId\.ContainsKey\(\[int\]\$p\.ParentProcessId\)/)
  assert.doesNotMatch(stackBody, /if \((?:-not )?\$ids\.Count(?: -eq 0)?\) \{\s*\r?\n\s*# Orphaned engine/)
  assert.ok(stackBody.indexOf('serve\\s+--service') < stackBody.indexOf('$queue ='), 'engine roots are added before child traversal')

  const stop = usage.match(/function Stop-AppStack \{[\s\S]*?\n    \}/)
  assert.ok(stop, 'Stop-AppStack must exist')
  const stopBody = stop[0]
  assert.match(stopBody, /while \(\(Get-Date\) -lt \$deadline\) \{[\s\S]*?Get-AppProcesses[\s\S]*?Stop-Process[\s\S]*?Start-Sleep/)
  assert.match(stopBody, /AddSeconds\(10\)/)
})

test('usage-reset drops avoidable waits and scans', () => {
  const stopBlock = usage.match(/function Stop-AppStack \{[\s\S]*?\r?\n    \}/)
  assert.ok(stopBlock, 'Stop-AppStack must exist')
  assert.doesNotMatch(stopBlock[0], /Start-Sleep -Milliseconds 1500/)
  assert.match(usage, /HashSet\[int\]/)
  const rotate = usage.match(/function Rotate-Once[\s\S]*?\r?\n    \}/)
  assert.ok(rotate, 'Rotate-Once must exist')
  assert.match(rotate[0], /Wait-WarpState 'Connected'/)
  assert.match(rotate[0], /Wait-FreshTunnel 30/)
  assert.match(rotate[0], /if \(-not \$fresh\) \{ return \$null \}/)
  assert.doesNotMatch(rotate[0], /Wait-FreshTunnel[^\r\n]*\| Out-Null/)
})

test('Wait-FreshTunnel retries on tunnel stats errors instead of treating them as fresh', () => {
  const match = usage.match(/function Wait-FreshTunnel\(\[int\]\$TimeoutSec = 45\) \{[\s\S]*?\r?\n    \}/)
  assert.ok(match, 'Wait-FreshTunnel must exist')
  const body = match[0]
  assert.doesNotMatch(body, /catch\s*\{[^}]*return\s+\$true/)
  assert.match(body, /'tunnel',\s*'stats'/)
  assert.match(body, /secs_since_last_handshake/)
  assert.match(body, /\$null -ne \$prop\.Value/)
  assert.match(body, /-lt 10/)
})

test('usage-reset skips the baseline probe on ForceRotate while keeping the trace baseline', () => {
  const blockMatch = usage.match(/\$before = Get-TraceIp[\s\S]*?(?=\n        if \(-not \$verified)/)
  assert.ok(blockMatch, 'baseline trace and usage probe block must exist')
  const block = blockMatch[0]
  const forceIndex = block.indexOf('if ($ForceRotate)')
  assert.ok(forceIndex >= 0, 'ForceRotate branch must exist')
  assert.match(block.slice(0, forceIndex), /\$before = Get-TraceIp/)
  assert.doesNotMatch(block.slice(0, forceIndex), /Confirm-Usage/, 'baseline probe must not run before the ForceRotate check')
  const forceBranch = block.slice(forceIndex).match(/^if \(\$ForceRotate\) \{([\s\S]*?)\} elseif \(\$canRotate\) \{/)
  assert.ok(forceBranch, 'ForceRotate must skip the baseline usage probe')
  assert.match(forceBranch[1], /rotating without a baseline probe/)
  assert.doesNotMatch(forceBranch[1], /Confirm-Usage/)
  assert.match(block.slice(forceIndex + forceBranch[0].length), /Confirm-Usage/, 'non-ForceRotate path keeps the baseline check')
})

test('Confirm-Usage stops on the first LIMITED probe and keeps retry and double-FREE rules', () => {
  const match = usage.match(/function Confirm-Usage \{[\s\S]*?\n    \}/)
  assert.ok(match, 'Confirm-Usage must exist')
  const body = match[0]
  assert.match(body, /Step 'still limited here\.\.\.'\s*\n\s*return \$false/)
  assert.match(body, /if \(\$result -eq 'UNKNOWN'\) \{[\s\S]*?if \(\$attempt -lt 3\) \{ Start-Sleep -Seconds 2; continue \}[\s\S]*?return \$null/)
  assert.match(body, /if \(\$successes -ge 2\) \{ return \$true \}/)
  assert.doesNotMatch(body, /Three probes per confirmation/)
})

test('usage-reset raises the NoClose rotation cap to 8 and keeps the full cap at 20', () => {
  assert.match(usage, /\$maxRotations = if \(\$NoClose\) \{ 8 \} else \{ 20 \}/)
  assert.doesNotMatch(usage, /\$maxRotations = if \(\$NoClose\) \{ 3 \}/)
})

test('post-relaunch check settles briefly instead of looping for 30s', () => {
  const match = usage.match(/if \(\$launched\) \{[\s\S]*?\n            \} else \{/)
  assert.ok(match, 'post-launch settle block must exist')
  const block = match[0]
  assert.match(block, /Start-Sleep -Seconds 2/)
  assert.match(block, /Get-Process -Name 'opencode-desktop'/)
  assert.match(block, /Ok 'OpenCode launcher started independently\.'/)
  assert.match(block, /\$launchFailed = \$true; Bad 'OpenCode did not stay up\.'/)
  assert.doesNotMatch(block, /AddSeconds\(30\)/)
  assert.doesNotMatch(block, /while \(/)
  assert.match(usage, /AddSeconds\(20\)/, 'fresh-process wait stays 20s')
})

test('proxy-mode NoClose guard checks inherited proxy env and can disable rotation', () => {
  const guard = usage.match(/if \(\$NoClose -and \$useProxy\) \{[\s\S]*?\n        \}/)
  assert.ok(guard, 'proxy-mode NoClose guard must exist')
  const body = guard[0]
  assert.match(body, /\$env:HTTPS_PROXY/)
  assert.match(body, /\$env:HTTP_PROXY/)
  assert.ok(body.includes('127\\.0\\.0\\.1|localhost'), 'guard accepts loopback and localhost')
  assert.ok(body.includes('/?$'), 'guard allows an optional trailing slash')
  assert.match(body, /\$canRotate = \$false/)
  assert.match(body, /\$failure = /)
  assert.match(body, /not started through the local WARP proxy/i)
  assert.match(body, /Step /)
  assert.match(usage, /\$canRotate = \$true/)
  assert.match(usage, /if \(-not \$verified -and \$canRotate -and \$warpCli -and \$daemonReady\)/)
})

test('NoClose failure footer stays open and suggests the explicit restart command', () => {
  const footer = usage.match(/if \(\$NoClose\) \{\s*Write-Host ' The limit could not be reset in place\.[\s\S]*?\n            \} else \{/)
  assert.ok(footer, 'NoClose failure footer must exist')
  assert.match(footer[0], /OpenCode stays open \(subagents alive\)/)
  assert.match(footer[0], /\/warpkit-warp-restart/)
  assert.doesNotMatch(footer[0], /escalates/i)
})

test('warp-reset scripts contain no hardcoded user-specific paths', () => {
  const files = [
    'usage-reset.ps1',
    'warp-reset-apply.ps1',
    'warp-close-reset-reopen.ps1',
    'warp-restart-launcher.ps1',
    'warp-reset-and-reopen.ps1',
    'warp-reset.ps1',
    'lib/WarpReset.psm1',
  ]
  for (const file of files) {
    const text = read(file)
    assert.doesNotMatch(text, /[A-Z]:\\Users\\[^\\]+/i, `${file} must not hardcode a user profile path`)
  }
  assert.doesNotMatch(reopen, /E:\\Downloads/i, 'warp-reset-and-reopen.ps1 must not hardcode a dev build path')
  assert.doesNotMatch(usage, /D:\\Aplications/i, 'usage-reset.ps1 must not hardcode a machine-local node path')
})

test('WarpReset module handles EAP, MaterialChanged and hostname proxies safely', () => {
  const invokeWarpCli = moduleSource.match(/function Invoke-WarpCli \{[\s\S]*?\r?\n\}/)
  assert.ok(invokeWarpCli, 'Invoke-WarpCli must exist')
  assert.match(invokeWarpCli[0], /\$ErrorActionPreference = 'Continue'/)
  assert.match(invokeWarpCli[0], /if \(\$null -eq \$code\) \{ \$code = 1 \}/)
  const waitDaemon = moduleSource.match(/function Wait-WarpDaemon \{[\s\S]*?\r?\n\}/)
  assert.ok(waitDaemon, 'Wait-WarpDaemon must exist')
  assert.match(waitDaemon[0], /\$ErrorActionPreference = 'Continue'/)
  assert.match(moduleSource, /\$compared -gt 0 -and \$unchanged -eq \$compared/)
  assert.match(moduleSource, /Proxy Server/)
  assert.match(moduleSource, /\[0-9A-Fa-f:\]\+/)
  for (const codeVar of ['scQcCode', 'scQueryCode', 'netshShowCode', 'netshCode', 'scConfigCode', 'aclCode']) {
    assert.match(moduleSource, new RegExp('\\$' + codeVar + '\\s*-ne\\s*0'), `${codeVar} must be checked`)
  }
})
