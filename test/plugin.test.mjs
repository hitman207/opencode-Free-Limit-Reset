import { test, beforeEach, afterEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as rescue from '../lib/rescue.mjs'
import * as store from '../lib/store.mjs'

// Keep autoLog output and test state out of the real user profile.
const baseDir = mkdtempSync(join(tmpdir(), 'warpkit-plugin-'))
const prevStateDir = process.env.WARP_KIT_STATE_DIR
const prevTemp = process.env.TEMP
const prevTmp = process.env.TMP
process.env.WARP_KIT_STATE_DIR = baseDir
process.env.TEMP = baseDir
process.env.TMP = baseDir

// Fake every child process spawn before importing index.mjs (which imports
// lib/warp.mjs, snapshotting the patched spawn binding).
const require = createRequire(import.meta.url)
const childProcess = require('node:child_process')
const originalSpawn = childProcess.spawn
let spawnCalls = []
let fakeSpawnOut = 'free usage works again.'
let fakeSpawnCode = 0
let nextPid = 5000

childProcess.spawn = (file, args, opts) => {
  spawnCalls.push({ file, args, opts })
  const child = new EventEmitter()
  child.pid = ++nextPid
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.unref = () => {}
  child.kill = () => true
  queueMicrotask(() => {
    if (file === 'powershell.exe' && fakeSpawnOut) {
      child.stdout.emit('data', Buffer.from(fakeSpawnOut))
    }
    child.emit('close', file === 'powershell.exe' ? fakeSpawnCode : 0)
  })
  return child
}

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
  childProcess.spawn = originalSpawn
}

const G = globalThis.__warpkitRescue

let dir
beforeEach(() => {
  dir = mkdtempSync(join(baseDir, 'case-'))
  process.env.WARP_KIT_STATE_DIR = dir
  spawnCalls = []
  fakeSpawnOut = 'free usage works again.'
  fakeSpawnCode = 0
  if (G) {
    G.flips = new rescue.FlipTracker()
    G.flight = new rescue.SingleFlight()
    G.lastRotateOkAt = 0
    G.lastRotateAttemptAt = 0
    G.resumedAt = new Map()
    G.resumePassStarted = false
    G.keysLogged = true
  }
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})
after(() => {
  if (prevStateDir === undefined) delete process.env.WARP_KIT_STATE_DIR
  else process.env.WARP_KIT_STATE_DIR = prevStateDir
  if (prevTemp === undefined) delete process.env.TEMP
  else process.env.TEMP = prevTemp
  if (prevTmp === undefined) delete process.env.TMP
  else process.env.TMP = prevTmp
  rmSync(baseDir, { recursive: true, force: true })
})

function makeHarness(sessionOverrides = {}) {
  const state = {
    commands: {},
    tools: {},
    hooks: {},
    rpcHandlers: null,
    subscriptions: [],
  }
  const ctx = {
    session: {
      hook: async (name, fn) => {
        ;(state.hooks[name] ||= []).push(fn)
        return { dispose() {} }
      },
      list: async () => [],
      get: async () => null,
      context: async () => [],
      synthetic: async () => {},
      prompt: async () => {},
      ...sessionOverrides,
    },
    command: {
      transform: async (fn) => {
        await fn({
          add: (cmd) => {
            state.commands[cmd.name] = cmd
            return { dispose() {} }
          },
        })
        return { dispose() {} }
      },
    },
    tool: {
      transform: async (fn) => {
        await fn({
          add: (tool) => {
            state.tools[tool.name] = tool
            return { dispose() {} }
          },
        })
        return { dispose() {} }
      },
    },
    rpc: {
      register: async (_contract, handlers) => {
        state.rpcHandlers = handlers
        return { dispose() {} }
      },
    },
    event: {
      subscribe: async function* ({ types, signal }) {
        const queue = []
        let wake = null
        const notify = () => {
          if (wake) {
            const w = wake
            wake = null
            w()
          }
        }
        state.subscriptions.push({
          types: Array.isArray(types) ? types : [],
          push: (ev) => {
            queue.push(ev)
            notify()
          },
        })
        if (signal) signal.addEventListener('abort', notify, { once: true })
        while (!(signal && signal.aborted)) {
          if (!queue.length) {
            await new Promise((r) => {
              wake = r
            })
            continue
          }
          yield queue.shift()
        }
      },
    },
    permission: { assert: async () => {} },
  }
  return { ctx, state }
}

async function waitFor(predicate, label = 'condition') {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 0))
  }
  throw new Error(`timed out waiting for ${label}`)
}

const powerShellSpawns = () => spawnCalls.filter((c) => c.file === 'powershell.exe')

test('quota retry cap applies even when event has no sessionID', async () => {
  store.setAutoReset(true)
  const { ctx, state } = makeHarness()
  const dispose = await plugin.setup(ctx)
  try {
    const retry = state.hooks.retry[0]
    for (let i = 0; i < rescue.MAX_FLIPS; i++) {
      const ev = { error: { type: 'provider.free-limit' } }
      await retry(ev)
      assert.deepEqual(ev.decision, { retry: true, delay: 2000 }, `flip ${i + 1} should retry`)
    }
    assert.equal(powerShellSpawns().length, 1, 'rotation success is cached within 10 minutes')

    const capped = { error: { type: 'provider.free-limit' } }
    await retry(capped)
    assert.equal(capped.decision, undefined, 'fourth flip without sessionID must be capped')
    assert.equal(spawnCalls.filter((c) => c.file === 'cmd.exe').length, 0, 'cap does not escalate to full restart')
    assert.equal(store.restartInitiated(), 0, 'cap does not mark a plugin-led restart')
  } finally {
    dispose()
  }
})

test('RPC runReset forces a fresh rotation past the 10-minute success cache', async () => {
  const { ctx, state } = makeHarness()
  const dispose = await plugin.setup(ctx)
  try {
    const first = await state.rpcHandlers.runReset()
    assert.deepEqual(first, { started: true })
    await waitFor(() => G.lastRotateOkAt > 0 && !G.flight.inflight.has('rotate'), 'first manual rotation')
    assert.equal(powerShellSpawns().length, 1)

    const second = await state.rpcHandlers.runReset()
    assert.deepEqual(second, { started: true })
    await waitFor(
      () => powerShellSpawns().length === 2 && !G.flight.inflight.has('rotate'),
      'second manual rotation',
    )
    assert.equal(powerShellSpawns().length, 2, 'manual reset must rotate even inside the cache window')
    assert.equal(spawnCalls.filter((c) => c.file === 'cmd.exe').length, 0, 'successful rotation must not escalate')

    fakeSpawnCode = 1
    await state.rpcHandlers.runReset()
    await waitFor(
      () => powerShellSpawns().length === 3 && !G.flight.inflight.has('rotate'),
      'failed manual rotation',
    )
    await waitFor(() => G.lastRotateOkAt === 0, 'failed rotation clears cache')
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(spawnCalls.filter((c) => c.file === 'cmd.exe').length, 0, 'failed manual rotation does not escalate')
    assert.equal(store.restartInitiated(), 0, 'failed manual rotation does not mark a restart')
  } finally {
    dispose()
  }
})

test('failed in-place rotation from the retry hook leaves OpenCode open', async () => {
  store.setAutoReset(true)
  fakeSpawnCode = 1
  const { ctx, state } = makeHarness()
  const dispose = await plugin.setup(ctx)
  try {
    const ev = { error: { type: 'provider.free-limit' }, sessionID: 'ses_x' }
    await state.hooks.retry[0](ev)
    assert.equal(ev.decision, undefined)
    assert.equal(spawnCalls.filter((c) => c.file === 'cmd.exe').length, 0, 'failed rotation must not escalate')
    assert.equal(store.restartInitiated(), 0, 'failed rotation must not mark a restart')
  } finally {
    dispose()
  }
})

test('manual warpkit-warp-restart marks the restart and spawns the launcher once', async () => {
  const syntheticCalls = []
  const { ctx, state } = makeHarness({
    synthetic: async (input) => {
      syntheticCalls.push(input)
    },
  })
  const dispose = await plugin.setup(ctx)
  try {
    await state.commands['warpkit-warp-restart'].execute({ sessionID: 'ses_1', prompt: '' })
    assert.equal(spawnCalls.filter((c) => c.file === 'cmd.exe').length, 1)
    assert.ok(store.restartInitiated() > 0)
    assert.equal(syntheticCalls[0].text, 'WARP reset started in a separate window.')
  } finally {
    dispose()
  }
})

test('rescue attempt cap persists across incidents', async () => {
  store.setAutoReset(true)
  const resumed = []
  const failedInfo = { id: 'ses_fail', outcome: 'failed', time: { busy: 100, idle: 200 } }
  const { ctx, state } = makeHarness({
    get: async ({ sessionID }) => (sessionID === 'ses_fail' ? failedInfo : null),
    context: async () => [{ type: 'user', text: 'finish the task' }],
    synthetic: async (input) => {
      resumed.push(input.sessionID)
    },
  })
  const dispose = await plugin.setup(ctx)
  try {
    await waitFor(
      () => state.subscriptions.some((s) => s.types.includes('session.step.failed')),
      'step failed subscription',
    )
    const sub = state.subscriptions.find((s) => s.types.includes('session.step.failed'))
    const fire = () => sub.push({
      type: 'session.step.failed',
      data: { sessionID: 'ses_fail', error: { type: 'provider.free-limit' } },
    })
    const attempts = () => {
      const entry = rescue.loadSnapshot(dir).find((e) => e.sessionID === 'ses_fail')
      return entry ? entry.attempts : -1
    }

    G.resumedAt.delete('ses_fail')
    fire()
    await waitFor(() => resumed.length === 1 && attempts() === 1, 'first rescue attempt')

    G.resumedAt.delete('ses_fail')
    fire()
    await waitFor(() => resumed.length === 2 && attempts() === 2, 'second rescue attempt')

    G.resumedAt.delete('ses_fail')
    fire()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(resumed.length, 2, 'third incident must be capped')
    assert.equal(attempts(), 2, 'capped entry stays recorded so a new snapshot cannot reset attempts')
  } finally {
    dispose()
  }
})

test('snapshot enrichment fetches context and child listings concurrently', async () => {
  store.setAutoReset(true)
  const expectedContexts = 3
  let contextStarted = 0
  let resolveAllContexts
  const allContextsStarted = new Promise((resolve) => {
    resolveAllContexts = resolve
  })
  const contextTimeouts = []
  let activeLists = 0
  let maxActiveLists = 0
  const childrenByParent = {
    ses_root: [
      { id: 'ses_c1', parentID: 'ses_root' },
      { id: 'ses_c2', parentID: 'ses_root' },
    ],
  }
  const { ctx, state } = makeHarness({
    list: async ({ parentID }) => {
      activeLists++
      maxActiveLists = Math.max(maxActiveLists, activeLists)
      await new Promise((r) => setTimeout(r, 5))
      activeLists--
      return childrenByParent[parentID] || []
    },
    get: async ({ sessionID }) => ({
      id: sessionID,
      outcome: 'failed',
      time: { busy: 100, idle: 200 },
    }),
    context: ({ sessionID }) => {
      contextStarted++
      if (contextStarted === expectedContexts) resolveAllContexts()
      const timeout = new Promise((_, reject) => {
        const id = setTimeout(() => reject(new Error('context fetch waited for peer')), 250)
        contextTimeouts.push(id)
      })
      const reply = allContextsStarted.then(() => [{ type: 'user', text: `task for ${sessionID}` }])
      return Promise.race([reply, timeout])
    },
  })
  const dispose = await plugin.setup(ctx)
  try {
    const ev = { sessionID: 'ses_root', error: { type: 'provider.free-limit' } }
    await state.hooks.retry[0](ev)
    assert.equal(contextStarted, expectedContexts)
    assert.ok(maxActiveLists >= 2, 'depth child listings should run in parallel')
    assert.deepEqual(ev.decision, { retry: true, delay: 2000 })

    const snapshot = rescue.loadSnapshot(dir)
    assert.deepEqual(
      snapshot.map((e) => e.sessionID).sort(),
      ['ses_c1', 'ses_c2', 'ses_root'],
    )
    for (const entry of snapshot) {
      assert.equal(entry.task, `task for ${entry.sessionID}`)
    }
  } finally {
    for (const id of contextTimeouts) clearTimeout(id)
    dispose()
  }
})

test('success event does not rewrite snapshot for an unrelated session', async () => {
  rescue.saveSnapshot([{ sessionID: 'ses_known', attempts: 0, savedAt: 1 }], dir)
  const snapshotFile = join(dir, 'subagent-snapshot.json')
  // Compact raw JSON so any rewrite by saveSnapshot is detectable.
  const raw = JSON.stringify(rescue.loadSnapshot(dir))
  writeFileSync(snapshotFile, raw, 'utf8')

  const { ctx, state } = makeHarness()
  const dispose = await plugin.setup(ctx)
  try {
    await waitFor(
      () => state.subscriptions.some((s) => s.types.includes('session.execution.succeeded')),
      'success subscription',
    )
    const sub = state.subscriptions.find((s) => s.types.includes('session.execution.succeeded'))
    sub.push({ type: 'session.execution.succeeded', data: { sessionID: 'ses_other' } })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(readFileSync(snapshotFile, 'utf8'), raw, 'unrelated success must leave snapshot untouched')

    sub.push({ type: 'session.execution.succeeded', data: { sessionID: 'ses_known' } })
    await waitFor(() => rescue.loadSnapshot(dir).length === 0, 'known session snapshot removal')
  } finally {
    dispose()
  }
})

test('tool and slash commands await async WARP actions and keep permission first', async () => {
  const order = []
  const syntheticCalls = []
  const { ctx, state } = makeHarness({
    synthetic: async (input) => {
      syntheticCalls.push(input)
    },
  })
  ctx.permission.assert = async (input) => {
    order.push(`permission:${input.action}:spawns=${powerShellSpawns().length}`)
  }
  const dispose = await plugin.setup(ctx)
  try {
    const tool = state.tools.warpkit_reset
    const applied = await tool.execute(
      { action: 'apply', mode: 'KeysOnly' },
      { sessionID: 'ses_1', agent: 'build', messageID: 'msg_1', id: 'call_1' },
    )
    assert.deepEqual(order, ['permission:warp-reset:spawns=0'], 'permission assert runs before mutating WARP action')
    assert.equal(applied.content, 'free usage works again.')
    assert.equal(powerShellSpawns().length, 1)

    const status = await tool.execute({ action: 'status' }, { sessionID: 'ses_1' })
    assert.equal(status.content, 'free usage works again.')
    assert.deepEqual(order, ['permission:warp-reset:spawns=0'], 'read-only status does not ask permission')

    await state.commands['warpkit-warp-status'].execute({ sessionID: 'ses_1', prompt: '' })
    assert.equal(syntheticCalls[0].text, 'free usage works again.')

    const v1Prompts = []
    const v1 = await plugin.server({
      client: {
        session: {
          prompt: async (input) => {
            v1Prompts.push(input)
          },
        },
      },
    })
    await v1['command.execute.before']({
      command: 'warpkit-warp-status',
      arguments: '',
      sessionID: 'ses_1',
    })
    assert.equal(v1Prompts[0].parts[0].text, 'free usage works again.')
  } finally {
    dispose()
  }
})
