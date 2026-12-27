import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Inject a fake executor BEFORE importing lib/warp.mjs. The module imports
// spawn as an ESM named binding, which snapshots the patched CJS value at
// import time, so no real PowerShell / WARP command is ever started here.
const require = createRequire(import.meta.url)
const childProcess = require('node:child_process')
const originalSpawn = childProcess.spawn

let spawnCalls = []
let spawnedChildren = []
let fakeStdout = ''
let fakeSpawnCode = 0
let fakePending = false
let fakeThrowOnTaskkill = false

childProcess.spawn = (file, args, opts) => {
  if (file === 'taskkill' && fakeThrowOnTaskkill) {
    throw new Error('taskkill unavailable')
  }
  spawnCalls.push({ file, args, opts })
  const child = new EventEmitter()
  child.pid = 4000 + spawnedChildren.length + 1
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killed = false
  child.unref = () => {}
  child.kill = () => {
    child.killed = true
    return true
  }
  spawnedChildren.push(child)
  if (!fakePending) {
    queueMicrotask(() => {
      if (fakeStdout) child.stdout.emit('data', Buffer.from(fakeStdout))
      child.emit('close', fakeSpawnCode)
    })
  }
  return child
}
const warp = await import('../lib/warp.mjs')
childProcess.spawn = originalSpawn

let dir
const resetExec = () => {
  spawnCalls = []
  spawnedChildren = []
  fakeStdout = ''
  fakeSpawnCode = 0
  fakePending = false
  fakeThrowOnTaskkill = false
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'warpkit-warp-'))
  resetExec()
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  resetExec()
})

test('lib/warp.mjs exports the WARP helper functions', () => {
  const names = ['warpStatus', 'warpDry', 'warpApply', 'warpRestore', 'warpRestart', 'warpCloseResetReopen', 'spawnAutoReset', 'rotateInPlace']
  for (const name of names) {
    assert.equal(typeof warp[name], 'function', `${name} must be exported`)
  }
  const exported = Object.keys(warp).filter((key) => typeof warp[key] === 'function').sort()
  assert.deepEqual(exported, [...names].sort())
})

test('allowlisted mode validation rejects junk before any command runs', async () => {
  for (const junk of ['Junk', 'FULL', 'full', 'keys', 'Keys', 'nope', 42, true, {}, []]) {
    const result = await warp.warpDry({ mode: junk })
    assert.equal(result.ok, false, `junk mode ${JSON.stringify(junk)} must be rejected`)
    assert.match(result.text, /invalid WARP mode/)
    assert.equal(spawnCalls.length, 0, `junk mode ${JSON.stringify(junk)} must not reach PowerShell`)
  }

  const applyResult = await warp.warpApply({ mode: 'nope' })
  assert.equal(applyResult.ok, false)
  assert.match(applyResult.text, /invalid WARP mode/)
  assert.equal(spawnCalls.length, 0, 'invalid apply mode must not reach PowerShell')

  const restoreResult = await warp.warpRestore({ restoreId: '../../etc' })
  assert.equal(restoreResult.ok, false)
  assert.match(restoreResult.text, /invalid WARP restore id/)
  assert.equal(spawnCalls.length, 0, 'invalid restore id must not reach PowerShell')
})

test('redaction removes License values and proxy userinfo from output', async () => {
  fakeStdout = [
    'License: SK-1234-SECRET-VALUE',
    'Connected via http://alice:s3cr3t@127.0.0.1:40000',
    'all good',
  ].join('\n')

  const result = await warp.warpDry({ mode: 'Full', proxy: 'http://bob:pw@127.0.0.1:40000' })

  assert.equal(result.ok, true)
  assert.equal(spawnCalls.length, 1, 'the fake executor must be used, never a real command')
  assert.ok(!result.text.includes('SK-1234-SECRET-VALUE'), 'License value must be redacted')
  assert.ok(!result.text.includes('s3cr3t'), 'proxy password must be redacted')
  assert.ok(!result.text.includes('bob:pw'), 'proxy userinfo must be redacted')
  assert.ok(result.text.includes('[redacted: License]'), 'License line must be replaced with a marker')
  assert.ok(result.text.includes('[redacted]@'), 'proxy userinfo must be replaced with a marker')
  assert.ok(result.text.includes('all good'), 'harmless output must be preserved')
})

test('tail truncation does not expose a License value cut mid-line', async () => {
  const secret = 'SECRET-TOKEN-123456'
  fakeStdout = 'p'.repeat(100) + '\n' + 'License: ' + secret + '\n' + 'z'.repeat(79990)

  const result = await warp.warpDry({ mode: 'Full' })

  assert.equal(result.ok, true)
  assert.ok(!result.text.includes(secret.slice(9)), 'license suffix must not survive a raw tail cut')
  assert.ok(!result.text.includes(secret), 'license value must not survive a raw tail cut')
})

test('dry-run, apply and restore build safe args and mutate nothing', async () => {
  fakeStdout = 'ok'

  const dry = await warp.warpDry({ mode: 'KeysOnly', proxy: 'http://127.0.0.1:40000' })
  assert.equal(dry.ok, true)
  assert.equal(spawnCalls.length, 1)
  const dryArgs = spawnCalls[0].args
  assert.ok(dryArgs.includes('-DryRun'), 'dry-run must pass -DryRun')
  assert.ok(!dryArgs.includes('-Apply'), 'dry-run must never pass -Apply')
  assert.ok(dryArgs.includes('-Mode') && dryArgs.includes('KeysOnly'))
  assert.ok(dryArgs.some((a) => typeof a === 'string' && a.endsWith('warp-reset.ps1')), 'dry-run uses the non-elevating script')

  const apply = await warp.warpApply({ mode: 'IdentityOnly' })
  assert.equal(apply.ok, true)
  assert.equal(spawnCalls.length, 2)
  const applyArgs = spawnCalls[1].args
  assert.ok(!applyArgs.includes('-DryRun'), 'apply must not pass -DryRun')
  assert.ok(applyArgs.includes('-Mode') && applyArgs.includes('IdentityOnly'))
  assert.ok(applyArgs.some((a) => typeof a === 'string' && a.endsWith('warp-reset-apply.ps1')), 'apply uses the elevating wrapper')

  const restore = await warp.warpRestore({ restoreId: 'last' })
  assert.equal(restore.ok, true)
  assert.equal(spawnCalls.length, 3)
  const restoreArgs = spawnCalls[2].args
  assert.ok(restoreArgs.includes('-RestoreId') && restoreArgs.includes('last'))
  assert.ok(restoreArgs.some((a) => typeof a === 'string' && a.endsWith('warp-reset-apply.ps1')), 'restore uses the elevating wrapper')

  assert.deepEqual(readdirSync(dir), [], 'WARP helpers must not create or mutate files')
})

test('WARP helper operations do not block the event loop while a child is pending', async () => {
  fakePending = true
  const pending = warp.warpDry({ mode: 'Full' })
  assert.equal(spawnCalls.length, 1)
  const child = spawnedChildren[0]

  let timerFired = false
  await new Promise((resolve) => setTimeout(() => {
    timerFired = true
    resolve()
  }, 15))
  assert.equal(timerFired, true, 'event-loop callbacks must run while WARP child is pending')

  let settled = false
  pending.then(() => { settled = true })
  await new Promise((r) => setImmediate(r))
  assert.equal(settled, false, 'WARP promise must stay pending until the child closes')

  child.stdout.emit('data', Buffer.from('finished later'))
  child.emit('close', 0)
  const result = await pending
  assert.equal(result.ok, true)
  assert.match(result.text, /finished later/)
})

test('subprocess timeout kills the Windows process tree', async () => {
  fakePending = true
  const guard = setTimeout(() => {}, 1000)
  try {
    const pending = warp.rotateInPlace('KeysOnly', { timeoutMs: 25 })
    const child = spawnedChildren[0]
    child.stdout.emit('data', Buffer.from('partial output'))
    const result = await pending

    assert.equal(result.ok, false)
    assert.match(result.text, /partial output/)
    assert.match(result.text, /in-place rotation timed out/)
    const taskkill = spawnCalls.find((c) => c.file === 'taskkill')
    assert.ok(taskkill, 'timeout must run taskkill')
    assert.deepEqual(taskkill.args, ['/PID', String(child.pid), '/T', '/F'])

    // Late output / close after timeout must be ignored.
    child.stdout.emit('data', Buffer.from('LATE-OUTPUT'))
    child.emit('close', 0)
    await new Promise((r) => setImmediate(r))
    assert.ok(!result.text.includes('LATE-OUTPUT'))
    assert.equal(result.ok, false)
  } finally {
    clearTimeout(guard)
  }
})

test('subprocess timeout falls back to child.kill when taskkill cannot spawn', async () => {
  fakePending = true
  fakeThrowOnTaskkill = true
  const guard = setTimeout(() => {}, 1000)
  try {
    const pending = warp.rotateInPlace('KeysOnly', { timeoutMs: 25 })
    const child = spawnedChildren[0]
    const result = await pending
    assert.equal(result.ok, false)
    assert.match(result.text, /in-place rotation timed out/)
    assert.equal(child.killed, true, 'child.kill must be used as fallback')
  } finally {
    clearTimeout(guard)
  }
})

test('subprocess timeout falls back to child.kill when taskkill exits non-zero', async () => {
  fakePending = true
  const guard = setTimeout(() => {}, 1000)
  try {
    const pending = warp.rotateInPlace('KeysOnly', { timeoutMs: 25 })
    const child = spawnedChildren[0]
    const result = await pending
    assert.equal(result.ok, false)
    assert.match(result.text, /in-place rotation timed out/)
    const killer = spawnedChildren[1]
    assert.ok(killer, 'taskkill child must have been spawned')
    killer.emit('close', 1)
    assert.equal(child.killed, true, 'child.kill must run when taskkill reports failure')
  } finally {
    clearTimeout(guard)
  }
})

test('rotateInPlace spawns the usage-reset script in NoClose mode and resolves on exit 0', async () => {
  fakeSpawnCode = 0
  fakeStdout = 'free usage works again.'

  const result = await warp.rotateInPlace('KeysOnly', { timeoutMs: 5000 })

  assert.equal(result.ok, true)
  assert.match(result.text, /free usage works again/)
  assert.equal(spawnCalls.length, 1)
  assert.equal(spawnCalls[0].file, 'powershell.exe')
  const args = spawnCalls[0].args
  assert.ok(args.some((a) => typeof a === 'string' && a.endsWith('usage-reset.ps1')), 'uses usage-reset.ps1')
  assert.ok(args.includes('-NoClose'), 'must not close OpenCode')
  assert.ok(args.includes('-ForceRotate'), 'quota error is proof enough to rotate')
  assert.ok(args.includes('-Mode') && args.includes('KeysOnly'))
})

test('spawnAutoReset attaches an error listener and logs spawn failures', async () => {
  fakePending = true
  const prevTemp = process.env.TEMP
  const prevTmp = process.env.TMP
  process.env.TEMP = dir
  process.env.TMP = dir
  try {
    const result = warp.spawnAutoReset('Full')
    assert.equal(result.ok, true)
    assert.equal(spawnCalls.length, 1)
    assert.equal(spawnCalls[0].file, 'cmd.exe')
    const child = spawnedChildren[0]
    const token = `spawnAutoReset-test-${Date.now()}-${Math.random().toString(16).slice(2)}`
    child.emit('error', new Error(token))
    await new Promise((r) => setImmediate(r))
    const log = readFileSync(join(dir, 'warpkit-auto.log'), 'utf8')
    assert.ok(log.includes(token), 'spawn failure must be logged to warpkit-auto.log')
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP
    else process.env.TEMP = prevTemp
    if (prevTmp === undefined) delete process.env.TMP
    else process.env.TMP = prevTmp
  }

  assert.throws(() => warp.spawnAutoReset('nope'), /invalid WARP mode/)
  assert.equal(spawnCalls.length, 1, 'invalid mode must not spawn')
})

test('usage-reset relaunches via the WARP proxy in proxy mode even when verification fails', () => {
  const script = readFileSync(new URL('../warp-reset/usage-reset.ps1', import.meta.url), 'utf8')
  assert.match(
    script,
    /if \(\$useProxy\) \{\r?\n\s*Step 'pointing OpenCode at the fresh route\.\.\.'/,
    'proxy env for the relaunched OpenCode must not depend on probe success',
  )
})

test('rotateInPlace resolves ok:false on a failed exit and rejects junk modes without spawning', async () => {
  fakeSpawnCode = 1
  fakeStdout = 'the limit was still counted after this route.'

  const failed = await warp.rotateInPlace('KeysOnly', { timeoutMs: 5000 })
  assert.equal(failed.ok, false)
  assert.match(failed.text, /still counted/)
  assert.equal(spawnCalls.length, 1)

  const junk = await warp.rotateInPlace('nope', { timeoutMs: 5000 })
  assert.equal(junk.ok, false)
  assert.match(junk.text, /invalid WARP mode/)
  assert.equal(spawnCalls.length, 1, 'junk mode must not spawn a process')
})
