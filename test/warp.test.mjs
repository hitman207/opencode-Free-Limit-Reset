import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Inject a fake executor BEFORE importing lib/warp.mjs. The module imports
// execFileSync as an ESM named binding, which snapshots the patched CJS value
// at import time, so no real PowerShell / WARP command is ever started here.
const require = createRequire(import.meta.url)
const childProcess = require('node:child_process')
const originalExecFileSync = childProcess.execFileSync

let execCalls = []
let fakeStdout = ''
childProcess.execFileSync = (file, args, opts) => {
  execCalls.push({ file, args, opts })
  return fakeStdout
}
const warp = await import('../lib/warp.mjs')
childProcess.execFileSync = originalExecFileSync

const resetExec = () => {
  execCalls = []
  fakeStdout = ''
}

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'warpkit-warp-'))
  resetExec()
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  resetExec()
})

test('lib/warp.mjs exports the WARP helper functions', () => {
  const names = ['warpStatus', 'warpDry', 'warpApply', 'warpRestore', 'warpRestart', 'warpCloseResetReopen', 'spawnAutoReset']
  for (const name of names) {
    assert.equal(typeof warp[name], 'function', `${name} must be exported`)
  }
  const exported = Object.keys(warp).filter((key) => typeof warp[key] === 'function').sort()
  assert.deepEqual(exported, [...names].sort())
})

test('allowlisted mode validation rejects junk before any command runs', () => {
  for (const junk of ['Junk', 'FULL', 'full', 'keys', 'Keys', 'nope', 42, true, {}, []]) {
    const result = warp.warpDry({ mode: junk })
    assert.equal(result.ok, false, `junk mode ${JSON.stringify(junk)} must be rejected`)
    assert.match(result.text, /invalid WARP mode/)
    assert.equal(execCalls.length, 0, `junk mode ${JSON.stringify(junk)} must not reach PowerShell`)
  }

  const applyResult = warp.warpApply({ mode: 'nope' })
  assert.equal(applyResult.ok, false)
  assert.match(applyResult.text, /invalid WARP mode/)
  assert.equal(execCalls.length, 0, 'invalid apply mode must not reach PowerShell')

  const restoreResult = warp.warpRestore({ restoreId: '../../etc' })
  assert.equal(restoreResult.ok, false)
  assert.match(restoreResult.text, /invalid WARP restore id/)
  assert.equal(execCalls.length, 0, 'invalid restore id must not reach PowerShell')
})

test('redaction removes License values and proxy userinfo from output', () => {
  fakeStdout = [
    'License: SK-1234-SECRET-VALUE',
    'Connected via http://alice:s3cr3t@127.0.0.1:40000',
    'all good',
  ].join('\n')

  const result = warp.warpDry({ mode: 'Full', proxy: 'http://bob:pw@127.0.0.1:40000' })

  assert.equal(result.ok, true)
  assert.equal(execCalls.length, 1, 'the fake executor must be used, never a real command')
  assert.ok(!result.text.includes('SK-1234-SECRET-VALUE'), 'License value must be redacted')
  assert.ok(!result.text.includes('s3cr3t'), 'proxy password must be redacted')
  assert.ok(!result.text.includes('bob:pw'), 'proxy userinfo must be redacted')
  assert.ok(result.text.includes('[redacted: License]'), 'License line must be replaced with a marker')
  assert.ok(result.text.includes('[redacted]@'), 'proxy userinfo must be replaced with a marker')
  assert.ok(result.text.includes('all good'), 'harmless output must be preserved')
})

test('dry-run, apply and restore build safe args and mutate nothing', () => {
  fakeStdout = 'ok'

  const dry = warp.warpDry({ mode: 'KeysOnly', proxy: 'http://127.0.0.1:40000' })
  assert.equal(dry.ok, true)
  assert.equal(execCalls.length, 1)
  const dryArgs = execCalls[0].args
  assert.ok(dryArgs.includes('-DryRun'), 'dry-run must pass -DryRun')
  assert.ok(!dryArgs.includes('-Apply'), 'dry-run must never pass -Apply')
  assert.ok(dryArgs.includes('-Mode') && dryArgs.includes('KeysOnly'))
  assert.ok(dryArgs.some((a) => typeof a === 'string' && a.endsWith('warp-reset.ps1')), 'dry-run uses the non-elevating script')

  const apply = warp.warpApply({ mode: 'IdentityOnly' })
  assert.equal(apply.ok, true)
  assert.equal(execCalls.length, 2)
  const applyArgs = execCalls[1].args
  assert.ok(!applyArgs.includes('-DryRun'), 'apply must not pass -DryRun')
  assert.ok(applyArgs.includes('-Mode') && applyArgs.includes('IdentityOnly'))
  assert.ok(applyArgs.some((a) => typeof a === 'string' && a.endsWith('warp-reset-apply.ps1')), 'apply uses the elevating wrapper')

  const restore = warp.warpRestore({ restoreId: 'last' })
  assert.equal(restore.ok, true)
  assert.equal(execCalls.length, 3)
  const restoreArgs = execCalls[2].args
  assert.ok(restoreArgs.includes('-RestoreId') && restoreArgs.includes('last'))
  assert.ok(restoreArgs.some((a) => typeof a === 'string' && a.endsWith('warp-reset-apply.ps1')), 'restore uses the elevating wrapper')

  assert.deepEqual(readdirSync(dir), [], 'WARP helpers must not create or mutate files')
})
