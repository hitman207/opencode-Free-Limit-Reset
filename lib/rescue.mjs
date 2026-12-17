// Subagent rescue helpers: pure decisions + the on-disk snapshot used to
// revive child sessions that terminally failed (e.g. quota) across a reset.
//
// Why this exists: OpenCode auto-resumes *suspended* executions on boot, but a
// session whose step failed with provider.free-limit settles terminally and
// its claim is released, so no later restart retries it. The plugin records
// running children before a reset and re-prompts only terminally-failed ones.

import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from './store.mjs';

export const MAX_FLIPS = 3;
export const MAX_RESUME_ATTEMPTS = 2;
export const RESUME_TEXT =
  'The previous run was interrupted (usage limit / server restart). Continue your previous task from where you left off without repeating completed work.';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function busyOf(info) {
  if (!info || typeof info !== 'object') return null;
  if (info.time && typeof info.time === 'object') {
    const b = num(info.time.busy);
    if (b !== null) return b;
  }
  return num(info.time_busy) ?? num(info.busy);
}

function idleOf(info) {
  if (!info || typeof info !== 'object') return null;
  if (info.time && typeof info.time === 'object') {
    const i = num(info.time.idle);
    if (i !== null) return i;
  }
  return num(info.time_idle) ?? num(info.idle);
}

export function isBusy(info) {
  const busy = busyOf(info);
  if (busy === null) return false;
  const idle = idleOf(info);
  return idle === null || busy > idle;
}

export function sessionOutcome(info) {
  if (!info || typeof info !== 'object') return undefined;
  const raw =
    info.outcome ??
    info.idle_outcome ??
    (info.time && typeof info.time === 'object' ? info.time.outcome : undefined);
  return typeof raw === 'string' && raw ? raw : undefined;
}

export function classifyForResume(info, attempts = 0) {
  if (!info || typeof info !== 'object') return 'skip-unknown';
  if (isBusy(info)) return 'skip-busy';
  const outcome = sessionOutcome(info);
  if (outcome === 'succeeded') return 'skip-done';
  if (outcome === 'failed' || outcome === 'interrupted') {
    return Number(attempts) >= MAX_RESUME_ATTEMPTS ? 'skip-cap' : 'resume';
  }
  return 'skip-unknown';
}

// Bounded in-place retries per session: flipping the retry decision works,
// but a bucket that stays spent must eventually escalate to a full restart
// instead of looping forever.
export class FlipTracker {
  constructor(max = MAX_FLIPS) {
    this.max = max;
    this.counts = new Map();
  }
  count(sessionID) {
    return this.counts.get(sessionID) || 0;
  }
  tryFlip(sessionID) {
    if (!sessionID) return false;
    const n = this.count(sessionID);
    if (n >= this.max) return false;
    this.counts.set(sessionID, n + 1);
    return true;
  }
  refund(sessionID) {
    const n = this.count(sessionID);
    if (n > 0) this.counts.set(sessionID, n - 1);
  }
  reset(sessionID) {
    this.counts.delete(sessionID);
  }
}

// Coalesce concurrent quota failures (parent + children often hit together)
// onto one rotation instead of rotating once per session.
export class SingleFlight {
  constructor() {
    this.inflight = new Map();
  }
  run(key, fn) {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const p = (async () => fn())();
    this.inflight.set(key, p);
    const clear = () => {
      if (this.inflight.get(key) === p) this.inflight.delete(key);
    };
    p.then(clear, clear);
    return p;
  }
}

function sessionIDOf(s) {
  if (!s || typeof s !== 'object') return '';
  return String(s.id || s.sessionID || '');
}

function parentIDOf(s) {
  if (!s || typeof s !== 'object') return null;
  const p = s.parentID ?? s.parent_id ?? null;
  return p ? String(p) : null;
}

export function snapshotEntriesFromSessions(sessions, triggerSessionID, nowMs) {
  const byID = new Map();
  const add = (sessionID, parentID, agent, title) => {
    if (!sessionID || byID.has(sessionID)) return;
    byID.set(sessionID, {
      sessionID,
      parentID: parentID || null,
      agent: agent || null,
      title: title || null,
      attempts: 0,
      savedAt: nowMs,
    });
  };
  for (const s of Array.isArray(sessions) ? sessions : []) {
    add(sessionIDOf(s), parentIDOf(s), s.agent, s.title);
  }
  if (triggerSessionID) {
    const sid = String(triggerSessionID);
    if (!byID.has(sid)) add(sid, null, null, null);
  }
  return [...byID.values()];
}

export function mergeSnapshot(existing, incoming) {
  const byID = new Map();
  for (const e of Array.isArray(existing) ? existing : []) {
    if (e && e.sessionID) byID.set(e.sessionID, e);
  }
  for (const e of Array.isArray(incoming) ? incoming : []) {
    if (!e || !e.sessionID || byID.has(e.sessionID)) continue;
    byID.set(e.sessionID, e);
  }
  return [...byID.values()];
}

const SNAPSHOT_FILE = 'subagent-snapshot.json';

export function loadSnapshot(dir) {
  try {
    const raw = JSON.parse(readFileSync(join(dir || stateDir(), SNAPSHOT_FILE), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.filter((e) => e && typeof e.sessionID === 'string' && e.sessionID);
  } catch (_) {
    return [];
  }
}

export function saveSnapshot(entries, dir) {
  const targetDir = dir || stateDir();
  mkdirSync(targetDir, { recursive: true });
  const tmp = join(targetDir, SNAPSHOT_FILE + '.tmp');
  writeFileSync(tmp, JSON.stringify(Array.isArray(entries) ? entries : [], null, 2), 'utf8');
  renameSync(tmp, join(targetDir, SNAPSHOT_FILE));
}
