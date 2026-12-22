import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { SEED_PACKS } from './packs.mjs';

const MAX_PACKS = 200;
const MAX_BODY = 65536;
const MAX_ACTIVE = 4;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EDITABLE = ['title', 'body', 'description', 'tags'];

export function stateDir() {
  if (process.env.WARP_KIT_STATE_DIR) return process.env.WARP_KIT_STATE_DIR;
  // Legacy variable name kept as a fallback.
  if (process.env.FOCUSCODE_STATE_DIR) return process.env.FOCUSCODE_STATE_DIR;
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, 'opencode', 'warp-kit');
}

function defaults() {
  return {
    packs: SEED_PACKS.map((p) => ({ ...p, tags: [...p.tags] })),
    active: [],
    autoApply: true,
    autoReset: false,
    autoResetLast: 0,
    restartInitiatedAt: 0,
  };
}

export function writeState(state) {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, 'state.json.tmp');
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  renameSync(tmp, join(dir, 'state.json'));
}

export function readState() {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  let state;
  try {
    state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    if (!state || !Array.isArray(state.packs) || !Array.isArray(state.active) || typeof state.autoApply !== 'boolean') {
      throw new Error('invalid state shape');
    }
    for (const pack of state.packs) {
      if (!pack || typeof pack.body !== 'string') throw new Error('invalid pack');
      if (!Array.isArray(pack.tags)) pack.tags = [];
    }
    // Older state files predate the auto-reset fields; fill them in memory.
    if (typeof state.autoReset !== 'boolean') state.autoReset = false;
    if (typeof state.autoResetLast !== 'number') state.autoResetLast = 0;
  } catch {
    state = defaults();
    writeState(state);
  }
  return state;
}

export function listPacks() {
  return readState().packs;
}

export function getPack(id) {
  return readState().packs.find((p) => p.id === id);
}

export function addPack({ id, title, body, description = '', tags = [] } = {}) {
  if (!ID_RE.test(id || '')) throw new Error('invalid pack id');
  const state = readState();
  if (state.packs.some((p) => p.id === id)) throw new Error('duplicate pack id');
  if (typeof body !== 'string' || body.length === 0) throw new Error('empty body');
  if (body.length > MAX_BODY) throw new Error('body too long');
  if (state.packs.length >= MAX_PACKS) throw new Error('too many packs');
  const pack = {
    id,
    title: typeof title === 'string' && title ? title : id,
    body,
    description: typeof description === 'string' ? description : '',
    tags: Array.isArray(tags) ? tags.map(String) : [],
    source: 'local',
    createdAt: new Date().toISOString(),
  };
  state.packs.push(pack);
  writeState(state);
  return pack;
}

export function updatePack(id, patch = {}) {
  const state = readState();
  const pack = state.packs.find((p) => p.id === id);
  if (!pack) throw new Error('pack not found');
  for (const key of EDITABLE) {
    if (!(key in patch)) continue;
    pack[key] = key === 'tags'
      ? (Array.isArray(patch.tags) ? patch.tags.map(String) : [])
      : patch[key];
  }
  if (typeof pack.body !== 'string' || pack.body.length === 0) throw new Error('empty body');
  if (pack.body.length > MAX_BODY) throw new Error('body too long');
  writeState(state);
  return pack;
}

export function removePack(id) {
  const state = readState();
  const before = state.packs.length;
  state.packs = state.packs.filter((p) => p.id !== id);
  state.active = state.active.filter((a) => a !== id);
  const removed = state.packs.length !== before;
  if (removed) writeState(state);
  return removed;
}

export function setActive(ids) {
  const state = readState();
  const existing = new Set(state.packs.map((p) => p.id));
  const seen = new Set();
  const active = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    if (active.length >= MAX_ACTIVE) break;
    if (!existing.has(id) || seen.has(id)) continue;
    seen.add(id);
    active.push(id);
  }
  state.active = active;
  writeState(state);
  return active;
}

export function setAutoApply(value) {
  const state = readState();
  state.autoApply = Boolean(value);
  writeState(state);
  return state.autoApply;
}

export function setAutoReset(value) {
  const state = readState();
  state.autoReset = Boolean(value);
  writeState(state);
  return state.autoReset;
}

export function setAutoResetLast(ms) {
  const state = readState();
  state.autoResetLast = Number(ms) || 0;
  writeState(state);
}

export function setRestartInitiated(at) {
  const state = readState();
  state.restartInitiatedAt = Number(at) || Date.now();
  writeState(state);
  return state.restartInitiatedAt;
}

export function clearRestartInitiated() {
  const state = readState();
  state.restartInitiatedAt = 0;
  writeState(state);
  return state.restartInitiatedAt;
}

export function restartInitiated() {
  return Number(readState().restartInitiatedAt || 0);
}
