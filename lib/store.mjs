import { mkdirSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { SEED_PACKS } from './packs.mjs';

const MAX_PACKS = 200;
const MAX_BODY = 65536;
const MAX_ACTIVE = 4;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EDITABLE = ['title', 'body', 'description', 'tags'];
const parsedCache = new Map();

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

function stateFile() {
  return join(stateDir(), 'state.json');
}

function statSig(file) {
  try {
    const st = statSync(file, { bigint: true });
    return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return null;
  }
}

function sameArray(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function writeState(state) {
  const dir = stateDir();
  const file = join(dir, 'state.json');
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, 'state.json.tmp');
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  renameSync(tmp, file);
  parsedCache.delete(file);
}

export function readState() {
  const file = stateFile();
  const sig = statSig(file);
  if (sig) {
    const hit = parsedCache.get(file);
    if (hit && hit.sig === sig) return structuredClone(hit.state);
  }
  let state;
  let cacheSig = null;
  try {
    if (!sig) throw new Error('missing state');
    state = JSON.parse(readFileSync(file, 'utf8'));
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
    if (typeof state.restartInitiatedAt !== 'number') state.restartInitiatedAt = 0;
    // Cache under the signature observed before reading, so an external edit
    // between read and cache cannot be hidden by the newer signature.
    cacheSig = sig;
  } catch {
    state = defaults();
    writeState(state);
  }
  // Cache a private copy and return another so callers can mutate freely.
  if (cacheSig) parsedCache.set(file, { sig: cacheSig, state: structuredClone(state) });
  return structuredClone(state);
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
  let changed = false;
  for (const key of EDITABLE) {
    if (!(key in patch)) continue;
    const next = key === 'tags'
      ? (Array.isArray(patch.tags) ? patch.tags.map(String) : [])
      : patch[key];
    if (key === 'tags' ? !sameArray(pack.tags, next) : pack[key] !== next) changed = true;
    pack[key] = next;
  }
  if (typeof pack.body !== 'string' || pack.body.length === 0) throw new Error('empty body');
  if (pack.body.length > MAX_BODY) throw new Error('body too long');
  if (changed) writeState(state);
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
  if (!sameArray(state.active, active)) {
    state.active = active;
    writeState(state);
  }
  return active;
}

export function setAutoApply(value) {
  const state = readState();
  const next = Boolean(value);
  if (state.autoApply !== next) {
    state.autoApply = next;
    writeState(state);
  }
  return next;
}

export function setAutoReset(value) {
  const state = readState();
  const next = Boolean(value);
  if (state.autoReset !== next) {
    state.autoReset = next;
    writeState(state);
  }
  return next;
}

export function setAutoResetLast(ms) {
  const state = readState();
  const next = Number(ms) || 0;
  if (state.autoResetLast !== next) {
    state.autoResetLast = next;
    writeState(state);
  }
}

export function setRestartInitiated(at) {
  const state = readState();
  const next = Number(at) || Date.now();
  if (state.restartInitiatedAt !== next) {
    state.restartInitiatedAt = next;
    writeState(state);
  }
  return next;
}

export function clearRestartInitiated() {
  const state = readState();
  if (state.restartInitiatedAt !== 0) {
    state.restartInitiatedAt = 0;
    writeState(state);
  }
  return 0;
}

export function restartInitiated() {
  return Number(readState().restartInitiatedAt || 0);
}
