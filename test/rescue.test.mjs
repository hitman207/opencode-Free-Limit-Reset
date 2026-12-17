import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const rescue = await import('../lib/rescue.mjs')

test('isBusy reads busy/idle timestamps in both plugin and DB shapes', () => {
  assert.equal(rescue.isBusy({ time: { busy: 200, idle: 100 } }), true)
  assert.equal(rescue.isBusy({ time: { busy: 100, idle: 200 } }), false)
  assert.equal(rescue.isBusy({ time_busy: 200, time_idle: 100 }), true)
  assert.equal(rescue.isBusy({ time: { busy: 200, idle: null } }), true)
  assert.equal(rescue.isBusy({}), false)
  assert.equal(rescue.isBusy(null), false)
})

test('classifyForResume resumes only terminally-failed idle sessions under the attempt cap', () => {
  const failed = { outcome: 'failed', time: { busy: 100, idle: 200 } }
  const interrupted = { idle_outcome: 'interrupted', time_busy: 100, time_idle: 200 }
  const succeeded = { outcome: 'succeeded', time: { busy: 100, idle: 200 } }
  const busyFailed = { outcome: 'failed', time: { busy: 300, idle: 200 } }
  const unknown = { time: { busy: 100, idle: 200 } }

  assert.equal(rescue.classifyForResume(failed, 0), 'resume')
  assert.equal(rescue.classifyForResume(interrupted, 1), 'resume')
  assert.equal(rescue.classifyForResume(succeeded, 0), 'skip-done')
  assert.equal(rescue.classifyForResume(busyFailed, 0), 'skip-busy')
  assert.equal(rescue.classifyForResume(failed, rescue.MAX_RESUME_ATTEMPTS), 'skip-cap')
  assert.equal(rescue.classifyForResume(unknown, 0), 'skip-unknown')
  assert.equal(rescue.classifyForResume(null, 0), 'skip-unknown')
})

test('FlipTracker caps flips per session and refund/reset behave', () => {
  const flips = new rescue.FlipTracker()
  for (let i = 0; i < rescue.MAX_FLIPS; i++) assert.equal(flips.tryFlip('ses_a'), true)
  assert.equal(flips.tryFlip('ses_a'), false, 'cap reached')
  assert.equal(flips.tryFlip('ses_b'), true, 'cap is per session')

  flips.refund('ses_a')
  assert.equal(flips.tryFlip('ses_a'), true, 'refund frees one flip')

  flips.reset('ses_a')
  assert.equal(flips.count('ses_a'), 0)
  assert.equal(flips.tryFlip('ses_a'), true)
})

test('SingleFlight coalesces concurrent runs and re-runs after settle', async () => {
  const flight = new rescue.SingleFlight()
  let calls = 0
  const work = async () => {
    calls++
    await new Promise((r) => setTimeout(r, 10))
    return calls
  }
  const [a, b] = await Promise.all([flight.run('k', work), flight.run('k', work)])
  assert.equal(calls, 1, 'concurrent runs share one execution')
  assert.equal(a, 1)
  assert.equal(b, 1)

  const c = await flight.run('k', work)
  assert.equal(calls, 2, 'after settle the next run executes again')
  assert.equal(c, 2)
})

test('snapshotEntriesFromSessions dedups trigger + children from both field shapes', () => {
  const sessions = [
    { id: 'ses_root', parentID: null, agent: 'build', title: 'Root' },
    { id: 'ses_child1', parentID: 'ses_root', agent: 'explore' },
    { sessionID: 'ses_child2', parent_id: 'ses_root' },
    { id: 'ses_child1', parentID: 'ses_other' },
    { nope: true },
  ]
  const entries = rescue.snapshotEntriesFromSessions(sessions, 'ses_root', 1234)
  assert.deepEqual(
    entries.map((e) => e.sessionID).sort(),
    ['ses_child1', 'ses_child2', 'ses_root'],
  )
  const child = entries.find((e) => e.sessionID === 'ses_child2')
  assert.equal(child.parentID, 'ses_root')
  assert.equal(child.attempts, 0)
  assert.equal(child.savedAt, 1234)
})

test('mergeSnapshot preserves attempt counts of existing entries', () => {
  const existing = [{ sessionID: 'ses_a', parentID: 'ses_r', attempts: 2, savedAt: 1 }]
  const incoming = [
    { sessionID: 'ses_a', parentID: 'ses_r', attempts: 0, savedAt: 5 },
    { sessionID: 'ses_b', parentID: 'ses_r', attempts: 0, savedAt: 5 },
  ]
  const merged = rescue.mergeSnapshot(existing, incoming)
  assert.equal(merged.length, 2)
  assert.equal(merged.find((e) => e.sessionID === 'ses_a').attempts, 2)
  assert.equal(merged.find((e) => e.sessionID === 'ses_a').savedAt, 1)
})

test('snapshot save/load round-trips through a temp state dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'warpkit-rescue-'))
  try {
    assert.deepEqual(rescue.loadSnapshot(dir), [])
    const entries = [{ sessionID: 'ses_a', parentID: 'ses_r', attempts: 1, savedAt: 9 }]
    rescue.saveSnapshot(entries, dir)
    assert.deepEqual(rescue.loadSnapshot(dir), entries)
    rescue.saveSnapshot([], dir)
    assert.deepEqual(rescue.loadSnapshot(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resume prompt text tells the agent to continue without repeating work', () => {
  assert.match(rescue.RESUME_TEXT, /continue/i)
  assert.match(rescue.RESUME_TEXT, /without repeating/i)
})
