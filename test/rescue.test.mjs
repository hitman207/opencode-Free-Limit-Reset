import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

test('removeSnapshotEntry only writes when the session is actually present', () => {
  const dir = mkdtempSync(join(tmpdir(), 'warpkit-rescue-'))
  try {
    rescue.saveSnapshot([{ sessionID: 'ses_a', attempts: 0, savedAt: 1 }], dir)
    const file = join(dir, 'subagent-snapshot.json')
    // Compact formatting makes any rewrite visible even when entries are equal.
    const raw = JSON.stringify(rescue.loadSnapshot(dir))
    writeFileSync(file, raw, 'utf8')

    assert.equal(rescue.removeSnapshotEntry('ses_other', dir), false)
    assert.equal(readFileSync(file, 'utf8'), raw, 'unrelated session must not rewrite snapshot')

    assert.equal(rescue.removeSnapshotEntry('ses_a', dir), true)
    assert.deepEqual(rescue.loadSnapshot(dir), [])
    assert.equal(rescue.removeSnapshotEntry('ses_a', dir), false, 'second removal is a no-op')
    assert.equal(rescue.removeSnapshotEntry('', dir), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resume prompt text tells the agent to continue without repeating work', () => {
  assert.match(rescue.RESUME_TEXT, /continue/i)
  assert.match(rescue.RESUME_TEXT, /without repeating/i)
})

test('lastUserTask extracts the most recent user message text', () => {
  const messages = [
    { type: 'system', text: 'boot' },
    { type: 'user', text: 'first task' },
    { type: 'assistant', text: 'done' },
    { type: 'user', text: 'second task' },
    { type: 'synthetic', text: 'continue' },
  ]
  assert.equal(rescue.lastUserTask(messages), 'second task')
})

test('lastUserTask returns null when there is no user message', () => {
  assert.equal(rescue.lastUserTask([]), null)
  assert.equal(rescue.lastUserTask(null), null)
  assert.equal(rescue.lastUserTask([{ type: 'system', text: 'x' }]), null)
})

test('wasResumedAfterSnapshot is true when busy time is after the snapshot', () => {
  const saved = 1000
  assert.equal(rescue.wasResumedAfterSnapshot({ time: { busy: 2000, idle: 1500 } }, saved), true)
  assert.equal(rescue.wasResumedAfterSnapshot({ time: { busy: 1000, idle: 1500 } }, saved), false)
  assert.equal(rescue.wasResumedAfterSnapshot({ time_busy: 2000, time_idle: 1500 }, saved), true)
  assert.equal(rescue.wasResumedAfterSnapshot({}, saved), false)
  assert.equal(rescue.wasResumedAfterSnapshot(null, saved), false)
})

test('hasRestartSynthetic detects a recent restart synthetic message', () => {
  const now = Date.now()
  const recent = { type: 'synthetic', text: 'Continuing after restart', time: { created: now - 1000 } }
  const old = { type: 'synthetic', text: 'Continuing after restart', time: { created: now - 20 * 60 * 1000 } }
  const notRestart = { type: 'synthetic', text: 'some other notice', time: { created: now - 1000 } }

  assert.equal(rescue.hasRestartSynthetic([recent]), true)
  assert.equal(rescue.hasRestartSynthetic([old]), false)
  assert.equal(rescue.hasRestartSynthetic([notRestart]), false)
  assert.equal(rescue.hasRestartSynthetic([]), false)
  assert.equal(rescue.hasRestartSynthetic(null), false)
})

test('hasRestartSynthetic ignores restart synthetics older than the restart cutoff', () => {
  const now = Date.now()
  const stale = { type: 'synthetic', text: 'Continuing after restart', time: { created: now - 4 * 60 * 1000 } }
  const fresh = { type: 'synthetic', text: 'Continuing after restart', time: { created: now - 5 * 1000 } }
  const restartAt = now - 60 * 1000

  assert.equal(rescue.hasRestartSynthetic([stale], restartAt), false)
  assert.equal(rescue.hasRestartSynthetic([fresh], restartAt), true)

  // A synthetic after restartAt still counts even if the restart took >10 min.
  const lateFresh = { type: 'synthetic', text: 'Continuing after restart', time: { created: 2_500_000 } }
  assert.equal(rescue.hasRestartSynthetic([lateFresh], 2_000_000, 10_000_000), true)
})

test('nativeResumeReason ignores pre-restart busy times and stale restart synthetics', () => {
  const restartAt = 2000
  const now = 10000
  const failed = { outcome: 'failed', time: { busy: 1500, idle: 1700 } }
  const stale = {
    type: 'synthetic',
    text: 'The server restarted while you were working. Continue from where you left off without repeating completed work.',
    time: { created: 1600 },
  }
  assert.equal(rescue.nativeResumeReason(failed, [stale], restartAt, now), null)

  const resumed = { outcome: 'failed', time: { busy: 2500, idle: 1700 } }
  assert.equal(rescue.nativeResumeReason(resumed, [], restartAt, now), 'resumed natively')

  const fresh = { type: 'synthetic', text: 'Continue from where you left off', time: { created: 2500 } }
  assert.equal(rescue.nativeResumeReason(failed, [fresh], restartAt, now), 'already has restart synthetic')
})

test('restart-resume keeps the marker until the deferred pass runs and re-prompts dead children', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'warpkit-restart-'))
  const prevStateDir = process.env.WARP_KIT_STATE_DIR
  const prevTemp = process.env.TEMP
  const prevTmp = process.env.TMP
  process.env.WARP_KIT_STATE_DIR = dir
  process.env.TEMP = dir
  process.env.TMP = dir
  const store = await import('../lib/store.mjs')
  // index.mjs pulls in rpc.cjs, which requires the OpenCode host module.
  const Module = (await import('node:module')).default
  const originalLoad = Module._load
  Module._load = function (request, ...rest) {
    if (request === '@opencode/plugin/rpc') return { Rpc: { define: (def) => def } }
    return originalLoad.call(this, request, ...rest)
  }
  let plugin
  try {
    plugin = (await import('../index.mjs')).default
  } finally {
    Module._load = originalLoad
  }
  const restartAt = Date.now() - 3600 * 1000
  const staleBusy = Date.now() - 60 * 1000
  const staleSynthetic = Date.now() - 50 * 1000
  store.setRestartInitiated(restartAt)
  rescue.saveSnapshot([
    {
      sessionID: 'ses_dead',
      parentID: 'ses_parent',
      agent: 'general',
      title: 'dead child',
      attempts: 0,
      savedAt: 1000,
      task: 'finish the wallpaper task',
    },
  ])

  const syntheticCalls = []
  const ctx = {
    location: { directory: 'E:\\test-project' },
    session: {
      hook: async () => ({ dispose() {} }),
      list: async () => [],
      get: async ({ sessionID }) => ({
        id: sessionID,
        outcome: 'failed',
        time: { busy: staleBusy, idle: staleBusy + 1000 },
      }),
      context: async () => [
        {
          type: 'synthetic',
          text: 'The server restarted while you were working. Continue from where you left off without repeating completed work.',
          time: { created: staleSynthetic },
        },
      ],
      synthetic: async (input) => {
        syntheticCalls.push(input)
      },
    },
    command: {
      transform: async (fn) => {
        fn({ add: () => ({}) })
        return { dispose() {} }
      },
    },
    tool: {
      transform: async (fn) => {
        fn({ add: () => ({}) })
        return { dispose() {} }
      },
    },
    rpc: { register: async () => ({ dispose() {} }) },
    event: {
      subscribe: async function* () {},
    },
  }

  const deferred = []
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 10000) {
      deferred.push(fn)
      return { unref() {} }
    }
    return realSetTimeout(fn, ms, ...args)
  }
  let dispose
  try {
    dispose = await plugin.setup(ctx)
    assert.equal(store.restartInitiated(), restartAt, 'marker must survive until the deferred pass runs')
    assert.equal(deferred.length, 1)
    deferred[0]()
    for (let i = 0; i < 50 && syntheticCalls.length === 0; i++) {
      await new Promise((r) => setImmediate(r))
    }
    assert.equal(store.restartInitiated(), 0, 'marker is cleared once the pass runs')
    assert.equal(syntheticCalls.length, 1)
    assert.equal(syntheticCalls[0].sessionID, 'ses_dead')
    assert.match(syntheticCalls[0].text, /finish the wallpaper task/)
  } finally {
    globalThis.setTimeout = realSetTimeout
    if (typeof dispose === 'function') dispose()
    if (prevStateDir === undefined) delete process.env.WARP_KIT_STATE_DIR
    else process.env.WARP_KIT_STATE_DIR = prevStateDir
    if (prevTemp === undefined) delete process.env.TEMP
    else process.env.TEMP = prevTemp
    if (prevTmp === undefined) delete process.env.TMP
    else process.env.TMP = prevTmp
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resumeTextWithContext includes the original task when provided', () => {
  const withTask = rescue.resumeTextWithContext('fix the warp script in lib/warp.mjs')
  assert.ok(withTask.includes('fix the warp script in lib/warp.mjs'))
  assert.ok(withTask.includes('without repeating'))

  const withoutTask = rescue.resumeTextWithContext(null)
  assert.ok(withoutTask.includes('without repeating'))
})
