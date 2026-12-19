import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Env must point at a temp dir before the store module is evaluated.
const bootstrap = mkdtempSync(join(tmpdir(), 'warpkit-boot-'))
process.env.FOCUSCODE_STATE_DIR = bootstrap
const store = await import('../lib/store.mjs')
rmSync(bootstrap, { recursive: true, force: true })

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'warpkit-test-'))
  process.env.FOCUSCODE_STATE_DIR = dir
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  delete process.env.FOCUSCODE_STATE_DIR
})

const SEED_IDS = ['bench-register', 'deep-builder', 'no-notes', 'scene-writer']

test('first run seeds four packs with defaults and writes state.json', () => {
  const state = store.readState()
  assert.equal(state.autoApply, true)
  assert.deepEqual(state.active, [])
  assert.deepEqual(state.packs.map((p) => p.id).sort(), SEED_IDS)
  for (const p of state.packs) {
    assert.equal(p.source, 'seed')
    assert.ok(p.title && p.body)
    assert.ok(Array.isArray(p.tags))
    assert.ok(!Number.isNaN(Date.parse(p.createdAt)))
  }
  assert.equal(dir, store.stateDir())
})

test('addPack / getPack / listPacks', () => {
  store.readState()
  const pack = store.addPack({ id: 'my-pack', title: 'My Pack', body: 'body', description: 'd', tags: ['x', 'y'] })
  assert.equal(pack.source, 'local')
  assert.deepEqual(pack.tags, ['x', 'y'])
  assert.equal(store.getPack('my-pack').title, 'My Pack')
  assert.equal(store.getPack('nope'), undefined)
  const ids = store.listPacks().map((p) => p.id)
  assert.equal(ids.length, 5)
  assert.ok(ids.includes('my-pack'))
})

test('rejects duplicate ids, invalid ids and bad bodies', () => {
  store.readState()
  assert.throws(() => store.addPack({ id: 'no-notes', title: 'x', body: 'y' }))
  for (const id of ['', 'Upper', 'has space', '-lead', 'a'.repeat(65), 'bad_id', 'x.y']) {
    assert.throws(() => store.addPack({ id, title: 'x', body: 'y' }))
  }
  assert.throws(() => store.addPack({ id: 'empty', title: 'x', body: '' }))
  assert.throws(() => store.addPack({ id: 'huge', title: 'x', body: 'a'.repeat(65537) }))
})

test('updatePack edits allowed fields and throws when missing', () => {
  store.readState()
  const p = store.updatePack('no-notes', { title: 'New', body: 'new body', description: 'd2', tags: ['a'] })
  assert.equal(p.title, 'New')
  assert.equal(store.getPack('no-notes').body, 'new body')
  assert.deepEqual(store.getPack('no-notes').tags, ['a'])
  assert.throws(() => store.updatePack('missing', { title: 'x' }))
})

test('setActive dedupes, caps at four and keeps only existing ids', () => {
  store.readState()
  store.addPack({ id: 'extra', title: 'Extra', body: 'b' })
  const active = store.setActive(['no-notes', 'no-notes', 'missing', 'deep-builder', 'bench-register', 'scene-writer', 'extra'])
  assert.deepEqual(active, ['no-notes', 'deep-builder', 'bench-register', 'scene-writer'])
  assert.equal(active.length, 4)
  assert.deepEqual(store.readState().active, active)
})

test('setAutoApply toggles and persists', () => {
  store.readState()
  assert.equal(store.setAutoApply(false), false)
  assert.equal(store.readState().autoApply, false)
  assert.equal(store.setAutoApply(true), true)
  assert.equal(store.readState().autoApply, true)
})

test('setAutoReset toggles, persists, and old state files migrate', () => {
  store.readState()
  assert.equal(store.readState().autoReset, false)
  assert.equal(store.setAutoReset(true), true)
  assert.equal(store.readState().autoReset, true)
  store.setAutoResetLast(12345)
  assert.equal(store.readState().autoResetLast, 12345)
  // A pre-autoReset state file must not be rejected.
  const legacy = { packs: [], active: [], autoApply: true }
  writeFileSync(join(store.stateDir(), 'state.json'), JSON.stringify(legacy))
  const migrated = store.readState()
  assert.equal(migrated.autoReset, false)
  assert.equal(migrated.autoResetLast, 0)
})

test('removePack deletes the pack and clears it from active', () => {
  store.readState()
  store.setActive(['no-notes', 'deep-builder'])
  assert.equal(store.removePack('no-notes'), true)
  assert.equal(store.getPack('no-notes'), undefined)
  assert.deepEqual(store.readState().active, ['deep-builder'])
  assert.equal(store.removePack('no-notes'), false)
})

test('corrupt state.json resets to defaults', () => {
  store.readState()
  writeFileSync(join(store.stateDir(), 'state.json'), '{not valid json')
  const state = store.readState()
  assert.equal(state.autoApply, true)
  assert.deepEqual(state.active, [])
  assert.equal(state.packs.length, 4)
})

test('restartInitiated defaults to 0 and round-trips through set/clear', () => {
  const state = store.readState()
  assert.equal(state.restartInitiatedAt, 0)
  assert.equal(store.restartInitiated(), 0)

  const at = Date.now()
  assert.equal(store.setRestartInitiated(at), at)
  assert.equal(store.readState().restartInitiatedAt, at)
  assert.equal(store.restartInitiated(), at)

  assert.equal(store.clearRestartInitiated(), 0)
  assert.equal(store.readState().restartInitiatedAt, 0)
  assert.equal(store.restartInitiated(), 0)
})
