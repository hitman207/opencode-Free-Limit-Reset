// warp-kit - OpenCode plugin.
//
// Local, editable prompt packs ("jailbreaks") injected into the system prompt
// of every session. Prompt packs stay on disk: no license, key, token, or
// account checks. The optional WARP reset uses local PowerShell plus the
// documented WARP/free-model probe calls.
//
// One default export serves both plugin APIs: V2 reads `id` + `setup`, V1
// calls `server()`.

import {
  stateDir,
  readState,
  writeState,
  getPack,
  addPack,
  updatePack,
  removePack,
  setActive,
  setAutoApply,
  setAutoReset,
  setRestartInitiated,
  clearRestartInitiated,
  restartInitiated,
} from './lib/store.mjs';
import { SEED_PACKS, renderPacks } from './lib/packs.mjs';
import {
  warpStatus,
  warpDry,
  warpApply,
  warpRestore,
  warpCloseResetReopen,
  spawnAutoReset,
  rotateInPlace,
} from './lib/warp.mjs';
import {
  FlipTracker,
  SingleFlight,
  RESUME_TEXT,
  classifyForResume,
  sessionOutcome,
  snapshotEntriesFromSessions,
  mergeSnapshot,
  loadSnapshot,
  saveSnapshot,
  removeSnapshotEntry,
  lastUserTask,
  nativeResumeReason,
  resumeTextWithContext,
} from './lib/rescue.mjs';
import rpcContract from './rpc.cjs';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { WarpControl } = rpcContract;

// Auto-reset diagnostics: one line per decision in %TEMP%\warpkit-auto.log,
// so "did the hook fire?" is answerable after the fact.
function autoLog(line) {
  try {
    appendFileSync(join(tmpdir(), 'warpkit-auto.log'), new Date().toISOString() + ' ' + line + '\n');
  } catch (_) {}
}

const errMsg = (e) => (e && e.message ? e.message : String(e));
const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);
const WARP_MODES = ['Full', 'KeysOnly', 'IdentityOnly'];

// Process-wide rescue state. setup() runs once per location but the server
// process is shared, so rotation coalescing / flip caps must live on
// globalThis or parent+children in different locations would rotate twice.
const G = (globalThis.__warpkitRescue ||= {
  flips: new FlipTracker(),
  flight: new SingleFlight(),
  lastRotateOkAt: 0,
  lastRotateAttemptAt: 0,
  resumedAt: new Map(),
  resumePassStarted: false,
  keysLogged: false,
});

const flipKey = (sessionID) => (sessionID ? String(sessionID) : 'global');

// `prompt.text` is the raw text after the slash command. Some clients echo the
// command name back, so drop it when it is one of ours (but leave pack ids that
// happen to start with "warpkit-" alone).
function rawArgs(prompt) {
  let text = String((prompt && prompt.text) || '').replace(/\r\n?/g, '\n');
  const m = text.match(/^\s*\/?([a-z0-9-]+)\b/i);
  if (m && Object.prototype.hasOwnProperty.call(handlers, m[1])) {
    text = text.slice(m[0].length);
  }
  return text;
}

// First line = command arguments, remaining lines = multi-line body.
function splitFirstLine(text) {
  const lines = String(text || '').split('\n');
  const first = (lines.shift() || '').trim();
  const body = lines.join('\n').replace(/^\n+/, '').replace(/\s+$/, '');
  return { first, body };
}

function activePacks(state) {
  const packs = Array.isArray(state.packs) ? state.packs : [];
  return (Array.isArray(state.active) ? state.active : [])
    .map((id) => packs.find((p) => p && p.id === id))
    .filter(Boolean);
}

function cmdList() {
  const state = readState();
  const packs = Array.isArray(state.packs) ? state.packs : [];
  if (!packs.length) return 'No packs. Create one with warpkit-add.';
  const active = new Set(state.active || []);
  const lines = packs.map((p) => {
    const tags = p.tags && p.tags.length ? ` [${p.tags.join(', ')}]` : '';
    const mark = active.has(p.id) ? '  (active)' : '';
    return `- ${p.id} - ${p.title}${tags}${mark}`;
  });
  return ['Packs:', ...lines].join('\n');
}

function cmdShow(prompt) {
  const args = rawArgs(prompt).trim();
  if (!args) return 'Usage: warpkit-show <id>';
  const id = args.split(/\s+/)[0];
  const pack = getPack(id);
  if (!pack) return `No pack with id "${id}".`;
  return `${pack.title} (${pack.id})\n\n${pack.body}`;
}

function cmdAdd(prompt) {
  const { first, body } = splitFirstLine(rawArgs(prompt));
  const [id, ...titleParts] = first.split(/\s+/).filter(Boolean);
  if (!id) return 'Usage: warpkit-add <id> <title>\nPut the pack body on the following lines.';
  if (!body) return 'Error: pack body is empty. Put the body on the lines after the command.';
  const title = titleParts.join(' ') || id;
  const pack = addPack({ id, title, body });
  return `Added pack "${pack.id}" (${pack.title}).`;
}

function cmdEdit(prompt) {
  const { first, body } = splitFirstLine(rawArgs(prompt));
  const id = first.split(/\s+/)[0];
  if (!id) return 'Usage: warpkit-edit <id>\nPut the new body on the following lines.';
  if (!body) return 'Error: pack body is empty. Put the new body on the lines after the command.';
  const pack = updatePack(id, { body });
  return `Updated pack "${pack.id}".`;
}

function cmdRemove(prompt) {
  const id = rawArgs(prompt).trim().split(/\s+/)[0];
  if (!id) return 'Usage: warpkit-remove <id>';
  return removePack(id) ? `Removed pack "${id}".` : `No pack with id "${id}".`;
}

function cmdUse(prompt) {
  const args = rawArgs(prompt).trim();
  const ids = !args || /^none$/i.test(args)
    ? []
    : args.split(',').map((s) => s.trim()).filter(Boolean);
  const active = setActive(ids);
  return active.length
    ? `Active packs: ${active.join(', ')}`
    : ids.length
      ? 'Active packs: none (no valid ids given).'
      : 'Active packs: none.';
}

function cmdAuto(prompt) {
  const arg = rawArgs(prompt).trim().toLowerCase();
  if (arg === 'on' || arg === 'off') {
    const value = setAutoApply(arg === 'on');
    return `Auto-apply is now ${value ? 'on' : 'off'}.`;
  }
  return `Usage: warpkit-auto <on|off>\nAuto-apply is currently ${readState().autoApply ? 'on' : 'off'}.`;
}

function cmdAutoReset(prompt) {
  const arg = rawArgs(prompt).trim().toLowerCase();
  const state = readState();
  let value = state.autoReset;
  if (arg === 'on') value = true;
  else if (arg === 'off') value = false;
  else if (arg === '' || arg === 'toggle') value = !value;
  else return 'Usage: warpkit-autoreset <on|off>';
  setAutoReset(value);
  return value
    ? 'Auto-reset on limit is now on: when the free-usage limit hits, WARP reset runs automatically.'
    : 'Auto-reset on limit is now off.';
}

function cmdStatus() {
  const state = readState();
  const packs = Array.isArray(state.packs) ? state.packs : [];
  const active = (state.active || []).map((id) => {
    const p = packs.find((x) => x.id === id);
    return p ? `${id} (${p.title})` : id;
  });
  return [
    `Active packs: ${active.length ? active.join(', ') : 'none'}`,
    `Auto-apply: ${state.autoApply ? 'on' : 'off'}`,
    `State dir: ${stateDir()}`,
  ].join('\n');
}

function cmdReset() {
  const state = readState();
  const packs = Array.isArray(state.packs) ? state.packs : [];
  const seedIds = new Set(SEED_PACKS.map((p) => p.id));
  const byId = new Map(packs.map((p) => [p.id, p]));
  const seeds = SEED_PACKS.map((p) => ({
    ...p,
    tags: [...(p.tags || [])],
    source: 'seed',
    createdAt: (byId.get(p.id) && byId.get(p.id).createdAt) || new Date().toISOString(),
  }));
  // Keep local (user) packs untouched; replace only the seed ids.
  const local = packs.filter((p) => p.source !== 'seed' && !seedIds.has(p.id));
  writeState({ ...state, packs: [...seeds, ...local] });
  return `Restored ${seeds.length} seed packs. Local packs kept: ${local.length}.`;
}

function warpMode(text) {
  const first = String(text || '').trim().split(/\s+/)[0].toLowerCase();
  return WARP_MODES.find((m) => m.toLowerCase() === first) || 'Full';
}

async function cmdWarpStatus() {
  return (await warpStatus()).text;
}

async function cmdWarpDry(prompt) {
  return (await warpDry({ mode: warpMode(rawArgs(prompt)) })).text;
}

async function cmdWarpApply(prompt) {
  return (await warpApply({ mode: warpMode(rawArgs(prompt)) })).text;
}

async function cmdWarpKeys() {
  return (await warpApply({ mode: 'KeysOnly' })).text;
}

async function cmdWarpIdentity() {
  return (await warpApply({ mode: 'Full' })).text;
}

async function cmdWarpRestore(prompt) {
  const id = rawArgs(prompt).trim().split(/\s+/)[0];
  if (!id) return 'Usage: warpkit-warp-restore <id|last>';
  return (await warpRestore({ restoreId: id })).text;
}

function cmdWarpRestart(prompt) {
  // Fire-and-forget: the launcher opens a visible progress window and the
  // reset closes OpenCode. Blocking here would drop the request mid-flight.
  // Mark the plugin-led restart so the post-restart pass is allowed to run.
  try { setRestartInitiated(Date.now()); } catch (_) {}
  const r = spawnAutoReset(warpMode(rawArgs(prompt)));
  if (!r.ok) {
    try { clearRestartInitiated(); } catch (_) {}
    return r.text;
  }
  return 'WARP reset started in a separate window.';
}

const handlers = {
  'warpkit-list': cmdList,
  'warpkit-show': cmdShow,
  'warpkit-add': cmdAdd,
  'warpkit-edit': cmdEdit,
  'warpkit-remove': cmdRemove,
  'warpkit-use': cmdUse,
  'warpkit-auto': cmdAuto,
  'warpkit-autoreset': cmdAutoReset,
  'warpkit-status': cmdStatus,
  'warpkit-reset': cmdReset,
  'warpkit-warp-status': cmdWarpStatus,
  'warpkit-warp-dry': cmdWarpDry,
  'warpkit-warp-apply': cmdWarpApply,
  'warpkit-warp-keys': cmdWarpKeys,
  'warpkit-warp-identity': cmdWarpIdentity,
  'warpkit-warp-restore': cmdWarpRestore,
  'warpkit-warp-restart': cmdWarpRestart,
};

function runCommand(name, prompt) {
  const handler = handlers[name];
  if (!handler) return `Unknown warpkit command: ${name}`;
  return handler(prompt);
}

// Both session hooks read state fresh on each event so on/off switches take
// effect without a reload.
function addPacks(event) {
  const state = readState();
  if (!state.autoApply) return;
  const text = renderPacks(activePacks(state));
  if (text && event && Array.isArray(event.system)) {
    event.system.push({ type: 'text', text });
  }
}

// Shared by the retry hook and the event fallback. The CLI tags the zen free
// limit as provider.free-limit; other quota shapes use provider.quota/go-*.
const QUOTA_TYPE = /^provider\.(free-limit|quota|go-limit|chatgpt-limit|chatgpt-workspace-limit)$/;
const QUOTA_TEXT = /FreeUsageLimitError|BudgetLimitError|GoUsageLimitError|free usage limit|usage limit reached|spend limit for this model|quota exceeded/i;
function isQuotaError(error) {
  if (!error) return false;
  const type = String(error.type || '');
  const message = String(error.message || '');
  const body = String((error.response && error.response.body) || '');
  return QUOTA_TYPE.test(type) || QUOTA_TEXT.test(message + ' ' + body) || error.status === 402;
}

export default {
  id: 'warp-kit',

  async setup(ctx) {
    const disposers = [];
    const track = (registration) => {
      if (registration && typeof registration.dispose === 'function') disposers.push(registration);
      return registration;
    };

    const synthetic = async (sessionID, text) => {
      if (!sessionID) return;
      try {
        await ctx.session.synthetic({ sessionID, text });
      } catch (_) {
        // Replies are best-effort; never break a session over one.
      }
    };

    // --- Subagent rescue -------------------------------------------------
    // When the free-usage limit hits we rotate WARP in place (retry hook
    // flips event.decision) so parent + child subagents stay in the same
    // process and never die. Auto-reset never closes OpenCode: if in-place
    // rotation fails we just log it and leave the session open. Manual
    // `warpkit-warp-restart` marks a plugin-led restart; after such a restart
    // a deferred pass re-prompts only the children that OpenCode's own boot
    // sweep did NOT already resume, carrying their original task context so
    // they continue the right work instead of re-reporting stale results from
    // earlier runs.
    if (!G.keysLogged) {
      G.keysLogged = true;
      try {
        autoLog(`ctx.session keys: ${Object.keys(ctx.session || {}).join(',')}`);
      } catch (_) {}
    }

    const listSessions = async (args) => {
      if (!ctx.session || typeof ctx.session.list !== 'function') return [];
      try {
        const res = await ctx.session.list(args);
        const items = Array.isArray(res) ? res : res && (res.data || res.sessions);
        return Array.isArray(items) ? items : [];
      } catch (_) {
        return [];
      }
    };

    const getSessionInfo = async (sessionID) => {
      try {
        if (!ctx.session || typeof ctx.session.get !== 'function') return null;
        const res = await ctx.session.get({ sessionID });
        if (!res || typeof res !== 'object') return null;
        // Builds differ on wrapping: accept either SessionInfo or { data }.
        return res.data && typeof res.data === 'object' ? res.data : res;
      } catch (_) {
        return null;
      }
    };

    const fetchContextMessages = async (sessionID) => {
      try {
        if (!ctx.session || typeof ctx.session.context !== 'function') return [];
        const res = await ctx.session.context({ sessionID });
        const msgs = Array.isArray(res) ? res : res && (res.messages || []);
        return Array.isArray(msgs) ? msgs : [];
      } catch (_) {
        return [];
      }
    };

    const snapshotFor = async (triggerSessionID) => {
      try {
        let sessions = [];
        if (triggerSessionID) {
          // Only children (depth 2) of the failing/trigger session — never
          // the whole location. The trigger itself is added below.
          const seen = new Set([String(triggerSessionID)]);
          let parents = [String(triggerSessionID)];
          const triggerPromise = getSessionInfo(triggerSessionID);
          for (let depth = 0; depth < 2 && parents.length; depth++) {
            const batches = await Promise.all(
              parents.map((parentID) => listSessions({ parentID, limit: 50 })),
            );
            const next = [];
            for (const kids of batches) {
              sessions.push(...kids);
              for (const k of kids) {
                const kidID = String(k.id || k.sessionID || '');
                if (kidID && !seen.has(kidID)) {
                  seen.add(kidID);
                  next.push(kidID);
                }
              }
            }
            parents = next;
          }
          // Always include the trigger session itself so it can be rescued.
          const trigger = await triggerPromise;
          if (trigger) {
            sessions.unshift(trigger);
          }
        } else {
          // Manual restart with no failing session: don't snapshot every
          // session in the location. OpenCode's own boot sweep resumes
          // suspended children; the plugin only records that a restart
          // happened so the post-restart pass is allowed to run.
          return [];
        }

        const now = Date.now();
        const entries = snapshotEntriesFromSessions(sessions, triggerSessionID, now);
        const existing = loadSnapshot();
        const priorByID = new Map(existing.map((e) => [e.sessionID, e]));
        // Enrich each entry with the last user task for context-preserving resume.
        await Promise.all(entries.map(async (entry) => {
          try {
            const task = lastUserTask(await fetchContextMessages(entry.sessionID));
            if (task) entry.task = task;
          } catch (_) {}
          entry.savedAt = now;
        }));
        for (const entry of entries) {
          const prior = priorByID.get(entry.sessionID);
          if (!prior) continue;
          entry.attempts = Number(prior.attempts) || 0;
          if (!entry.task && prior.task) entry.task = prior.task;
        }
        if (entries.length) saveSnapshot(mergeSnapshot(existing, entries));
        autoLog(`snapshot: ${entries.length} session(s) recorded (trigger=${triggerSessionID || 'none'})`);
        return entries;
      } catch (e) {
        autoLog(`snapshot failed: ${errMsg(e)}`);
        return [];
      }
    };

    const ensureRotated = (source, { force = false } = {}) =>
      G.flight.run('rotate', async () => {
        if (!force && Date.now() - G.lastRotateOkAt < 600000) {
          return { ok: true, text: 'recent in-place rotation already verified free' };
        }
        G.lastRotateAttemptAt = Date.now();
        autoLog(`${source}: rotating WARP in place (OpenCode stays open, subagents survive)...`);
        const r = await rotateInPlace('KeysOnly');
        G.lastRotateOkAt = r.ok ? Date.now() : 0;
        autoLog(`${source}: in-place rotation ${r.ok ? 'verified free' : 'did not clear the limit'}`);
        return r;
      });

    const resumeRecently = (sessionID) => {
      const at = G.resumedAt.get(sessionID) || 0;
      return Date.now() - at < 600000;
    };

    const resumeSynthetic = async (sessionID, source, task) => {
      try {
        const text = task ? resumeTextWithContext(task) : RESUME_TEXT;
        if (ctx.session && typeof ctx.session.synthetic === 'function') {
          await ctx.session.synthetic({ sessionID, text });
        } else if (ctx.session && typeof ctx.session.prompt === 'function') {
          await ctx.session.prompt({ sessionID, text });
        } else {
          autoLog(`${source}: no synthetic/prompt API to resume ${sessionID}`);
          return false;
        }
        G.resumedAt.set(sessionID, Date.now());
        return true;
      } catch (e) {
        autoLog(`${source}: resume prompt failed for ${sessionID}: ${errMsg(e)}`);
        return false;
      }
    };

    const applySnapshotChanges = ({ drops = [], bumps = [] } = {}) => {
      const dropSet = new Set(drops);
      const bumpSet = new Set(bumps);
      if (!dropSet.size && !bumpSet.size) return;
      try {
        let changed = false;
        const next = [];
        for (const e of loadSnapshot()) {
          if (dropSet.has(e.sessionID)) {
            changed = true;
            continue;
          }
          if (bumpSet.has(e.sessionID)) {
            changed = true;
            next.push({ ...e, attempts: (e.attempts || 0) + 1 });
            continue;
          }
          next.push(e);
        }
        if (changed) saveSnapshot(next);
      } catch (_) {}
    };

    // Retry hook path: rotate in place, then flip this step to retry. No
    // restart — subagents survive in-process.
    const handleQuotaRetry = async (event) => {
      const source = `retry:${(event && event.error && event.error.type) || ''}`;
      try {
        if (!readState().autoReset) return;
        const sessionID = event && event.sessionID;
        const key = flipKey(sessionID);
        if (!G.flips.tryFlip(key)) {
          autoLog(`${source}: flip cap reached for ${key}; OpenCode stays open, not escalating`);
          await snapshotFor(sessionID);
          return;
        }
        const [r] = await Promise.all([
          ensureRotated(source),
          snapshotFor(sessionID),
        ]);
        if (r.ok) {
          event.decision = { retry: true, delay: 2000 };
          autoLog(`${source}: decision flipped to retry for ${sessionID || key}`);
        } else {
          G.flips.refund(key);
          autoLog(`${source}: in-place rotation failed; OpenCode stays open, not escalating`);
        }
      } catch (e) {
        autoLog(`${source}: handler failed: ${errMsg(e)}`);
      }
    };

    // step.failed path: the session settled terminally (retry hook exhausted
    // or bypassed). Rotate in place, then re-prompt the session and any
    // terminally-failed children — still no restart, so nothing goes stale.
    const rescueFailed = async (sessionID, source) => {
      try {
        if (!readState().autoReset || !sessionID) return;
        const entries = await snapshotFor(sessionID);
        const r = await ensureRotated(source);
        if (!r.ok) {
          autoLog(`${source}: in-place rotation failed; OpenCode stays open, not escalating`);
          return;
        }
        const drops = new Set();
        const bumps = new Set();
        try {
          const targets = new Map();
          targets.set(sessionID, null);
          for (const e of entries) targets.set(e.sessionID, e);
          for (const [sid, entry] of targets) {
            if (!sid || resumeRecently(sid)) continue;
            const info = await getSessionInfo(sid);
            // Don't re-prompt a session that is already done or busy again.
            if (sessionOutcome(info) === 'succeeded') {
              drops.add(sid);
              continue;
            }
            const verdict = classifyForResume(info, (entry && entry.attempts) || 0);
            if (verdict !== 'resume') {
              autoLog(`${source}: ${sid} verdict ${verdict}; skipped`);
              // Keep capped entries so a fresh snapshot cannot reset attempts
              // to zero and re-prompt the session forever.
              if (verdict !== 'skip-cap') drops.add(sid);
              continue;
            }
            const task = (entry && entry.task) || null;
            if (await resumeSynthetic(sid, source, task)) {
              G.flips.reset(flipKey(sid));
              bumps.add(sid);
              autoLog(`${source}: resumed ${sid} in place`);
            } else {
              bumps.add(sid);
            }
          }
        } finally {
          applySnapshotChanges({ drops, bumps });
        }
      } catch (e) {
        autoLog(`${source}: rescue failed: ${errMsg(e)}`);
      }
    };

    // After a manual plugin-led full restart (setup runs again in the new
    // process), re-prompt only children that OpenCode's own boot sweep did NOT
    // already resume. Busy = core resumed it; restart synthetic in transcript =
    // core re-injected it; succeeded = done. Each entry is consumed once
    // (attempt-capped). The fixed 10s delay gives the boot sweep time to
    // resume natively before this pass fills the gaps.
    const scheduleRestartResume = () => {
      const restartAt = restartInitiated();
      if (!restartAt || G.resumePassStarted) {
        return;
      }
      G.resumePassStarted = true;
      void (async () => {
        try {
          await new Promise((r) => setTimeout(r, 10000));
          // Consume the marker only when the deferred pass actually runs: if
          // this process dies during the delay, the next boot still sees it.
          clearRestartInitiated();
          const entries = loadSnapshot();
          if (!entries.length) return;
          autoLog(`restart-resume: checking ${entries.length} snapshot entr${entries.length === 1 ? 'y' : 'ies'}`);
          const keep = [];
          for (const entry of entries) {
            if (!entry.sessionID || resumeRecently(entry.sessionID)) continue;
            const info = await getSessionInfo(entry.sessionID);
            const contextMsgs = await fetchContextMessages(entry.sessionID);
            // Only activity / restart synthetics after this process booted
            // (and after the restart was initiated) count: stale busy times
            // from before the restart, our own earlier re-prompts, and notices
            // from a previous boot must not make a dead child look resumed.
            const sinceRestart = Math.max(restartAt, PROCESS_STARTED_AT);
            const reason = nativeResumeReason(info, contextMsgs, sinceRestart);
            if (reason) {
              autoLog(`restart-resume: ${entry.sessionID} ${reason}; dropping`);
              continue;
            }
            const verdict = classifyForResume(info, entry.attempts || 0);
            if (verdict !== 'resume') {
              autoLog(`restart-resume: ${entry.sessionID} verdict ${verdict}; dropping`);
              if (verdict === 'skip-cap') keep.push(entry);
              continue;
            }
            const task = entry.task || null;
            if (await resumeSynthetic(entry.sessionID, 'restart-resume', task)) {
              G.flips.reset(flipKey(entry.sessionID));
              const attempts = (entry.attempts || 0) + 1;
              keep.push({ ...entry, attempts });
              autoLog(`restart-resume: re-prompted ${entry.sessionID} (attempt ${attempts})`);
            } else {
              // Failed delivery still counts toward the cap so a dead session
              // isn't re-tried at the same count on every restart.
              const attempts = (entry.attempts || 0) + 1;
              keep.push({ ...entry, attempts });
            }
          }
          saveSnapshot(keep);
        } catch (e) {
          autoLog(`restart-resume failed: ${errMsg(e)}`);
          try { clearRestartInitiated(); } catch (_) {}
        }
      })();
    };
    scheduleRestartResume();

    const commands = [
      ['warpkit-list', 'List local prompt packs and mark the active ones.'],
      ['warpkit-show', 'Print one pack body. Usage: warpkit-show <id>'],
      ['warpkit-add', 'Create a pack. Usage: warpkit-add <id> <title>, body on following lines.'],
      ['warpkit-edit', 'Replace a pack body. Usage: warpkit-edit <id>, new body on following lines.'],
      ['warpkit-remove', 'Delete a pack. Usage: warpkit-remove <id>'],
      ['warpkit-use', 'Set active packs. Usage: warpkit-use <id,id,...|none> (max 4).'],
      ['warpkit-auto', 'Toggle injection. Usage: warpkit-auto <on|off>'],
      ['warpkit-autoreset', 'Toggle automatic WARP reset when the free-usage limit hits. Usage: warpkit-autoreset <on|off>'],
      ['warpkit-status', 'Show active packs, autoApply, and state dir.'],
      ['warpkit-reset', 'Restore the four seed packs, keeping local packs.'],
      ['warpkit-warp-status', 'Read-only WARP status (warp-cli status + registration show).'],
      ['warpkit-warp-dry', 'Dry-run WARP reset. Usage: warpkit-warp-dry [Full|KeysOnly|IdentityOnly].'],
      ['warpkit-warp-apply', 'Apply WARP reset with UAC elevation. Usage: warpkit-warp-apply [Full|KeysOnly|IdentityOnly].'],
      ['warpkit-warp-keys', 'Apply WARP reset (KeysOnly) with UAC elevation.'],
      ['warpkit-warp-identity', 'Apply WARP reset (Full) with UAC elevation.'],
      ['warpkit-warp-restore', 'Restore a WARP backup with UAC elevation. Usage: warpkit-warp-restore <id|last>.'],
      ['warpkit-warp-restart', 'Close OpenCode, run WARP reset, then reopen OpenCode. Usage: warpkit-warp-restart [Full|KeysOnly|IdentityOnly].'],
    ];

    try {
      track(await ctx.command.transform((editor) => {
        for (const [name, description] of commands) {
          track(editor.add({
            name,
            description,
            execute: async ({ sessionID, prompt }) => {
              let text;
              try {
                text = await runCommand(name, prompt);
              } catch (e) {
                text = `warpkit: ${errMsg(e)}`;
              }
              await synthetic(sessionID, text);
            },
          }));
        }
      }));
    } catch (_) {
      // Command registration is best-effort; hooks still work if it fails.
    }

    try {
      track(await ctx.tool.transform((editor) => {
        track(editor.add({
          name: 'warpkit_reset',
          namespace: 'warpkit',
          description: 'Local Cloudflare WARP reset utility (status, dry-run, apply, keys, identity, restore).',
          input: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: ['status', 'dry-run', 'apply', 'keys', 'identity', 'restore'],
              },
              mode: { type: 'string', enum: WARP_MODES },
              proxy: { type: 'string' },
              restoreId: { type: 'string' },
            },
            required: ['action'],
          },
          execute: async (input, context = {}) => {
            const action = String((input && input.action) || 'status');
            if (context.signal && context.signal.aborted) {
              return { content: 'warpkit: cancelled' };
            }
            const mode = WARP_MODES.find(
              (m) => m.toLowerCase() === String((input && input.mode) || '').toLowerCase(),
            ) || 'Full';
            const mutating = ['apply', 'keys', 'identity', 'restore'].includes(action);
            let text;
            try {
              if (mutating && ctx.permission && ctx.permission.assert) {
                await ctx.permission.assert({
                  sessionID: context.sessionID,
                  agent: context.agent,
                  source: { type: 'tool', messageID: context.messageID, id: context.id },
                  action: 'warp-reset',
                  resources: [input.action],
                  save: [input.action],
                });
              }
              switch (action) {
                case 'status': text = (await warpStatus()).text; break;
                case 'dry-run': text = (await warpDry({ mode, proxy: input && input.proxy })).text; break;
                case 'apply': text = (await warpApply({ mode, proxy: input && input.proxy })).text; break;
                case 'keys': text = (await warpApply({ mode: 'KeysOnly', proxy: input && input.proxy })).text; break;
                case 'identity': text = (await warpApply({ mode: 'Full', proxy: input && input.proxy })).text; break;
                case 'restore': text = (await warpRestore({ restoreId: input && input.restoreId })).text; break;
                default: text = `Unknown WARP action: ${action}`;
              }
            } catch (e) {
              text = `warpkit: ${errMsg(e)}`;
            }
            return { content: text };
          },
        }));
      }));
    } catch (_) {
      // Tool registration is best-effort; hooks and commands still work.
    }

    try {
      track(await ctx.session.hook('context', addPacks));
    } catch (_) {}
    try {
      track(await ctx.session.hook('compaction', addPacks));
    } catch (_) {}

    // RPC for the GUI toggle: the window cannot read state.json, so it asks the
    // server for the real on/off value and writes changes back through here.
    try {
      track(await ctx.rpc.register(WarpControl, {
        getAutoReset: async () => ({ enabled: Boolean(readState().autoReset) }),
        setAutoReset: async (input) => {
          // Be strict about the value: a missing/empty input must not silently
          // flip the flag to false (that is what made the button flick back).
          const raw = input && typeof input === 'object'
            ? (typeof input.enabled === 'boolean' ? input.enabled
              : input.input && typeof input.input.enabled === 'boolean' ? input.input.enabled
                : undefined)
            : undefined;
          if (typeof raw === 'boolean') return { enabled: setAutoReset(raw) };
          return { enabled: Boolean(readState().autoReset) };
        },
        runReset: async () => {
          // Manual button: rotate in place only (subagents survive). Never
          // auto-close OpenCode. Fire-and-forget so the GUI call returns
          // immediately.
          void (async () => {
            try {
              const r = await ensureRotated('rpc-runReset', { force: true });
              if (!r.ok) autoLog('rpc-runReset: in-place rotation failed; OpenCode stays open, not escalating');
            } catch (e) {
              autoLog(`rpc-runReset: failed: ${errMsg(e)}`);
            }
          })();
          return { started: true };
        },
      }));
    } catch (_) {}

    // Auto-reset primary path: the retry hook is awaited by the host and its
    // decision is mutable — rotate WARP in place, then flip to retry. The
    // session (and every subagent) never leaves the process.
    try {
      track(await ctx.session.hook('retry', async (event) => {
        const error = event && event.error;
        if (isQuotaError(error)) await handleQuotaRetry(event);
      }));
    } catch (_) {}

    // Event fallback: session.step.failed is exactly what the desktop UI uses
    // for this error type, and it also covers paths that bypass the retry
    // controller (hop exhausted, hook unavailable). Those sessions settled
    // terminally, so rescue = rotate (usually already done) + synthetic resume.
    try {
      const controller = new AbortController();
      void (async () => {
        try {
          // session.error is not a known event type on newer servers, so only
          // subscribe to the one that carries the quota failure.
          const types = ['session.step.failed'];
          for await (const ev of ctx.event.subscribe({ types, signal: controller.signal })) {
            if (ev.type === 'session.step.failed') {
              const error = (ev.data && ev.data.error) || {};
              const sid = (ev.data && ev.data.sessionID) || ev.sessionID;
              if (isQuotaError(error)) void rescueFailed(sid, `event:step.failed:${error.type || ''}`);
            }
          }
        } catch (_) {}
      })();
      track({ dispose: () => controller.abort() });
    } catch (_) {}

    // Success clears flip counts / resume marks / snapshot entries for that
    // session, so the next incident starts fresh.
    try {
      const controller = new AbortController();
      void (async () => {
        try {
          const types = ['session.execution.succeeded'];
          for await (const ev of ctx.event.subscribe({ types, signal: controller.signal })) {
            const sid = (ev.data && ev.data.sessionID) || ev.sessionID;
            if (!sid) continue;
            const id = String(sid);
            G.flips.reset(flipKey(id));
            G.resumedAt.delete(id);
            try {
              removeSnapshotEntry(id);
            } catch (_) {}
          }
        } catch (_) {}
      })();
      track({ dispose: () => controller.abort() });
    } catch (_) {}

    return () => {
      for (const registration of disposers) {
        try {
          registration.dispose();
        } catch (_) {}
      }
    };
  },

  // OpenCode V1: same behaviors on the V1 hook names. Best-effort — V2 above
  // is the priority path.
  async server({ client } = {}) {
    return {
      config: async (config) => {
        if (!config.command) config.command = {};
        for (const [name, description] of Object.entries({
          'warpkit-list': 'List local prompt packs and mark the active ones.',
          'warpkit-show': 'Print one pack body. Usage: warpkit-show <id>',
          'warpkit-add': 'Create a pack. Usage: warpkit-add <id> <title>, body on following lines.',
          'warpkit-edit': 'Replace a pack body. Usage: warpkit-edit <id>, new body on following lines.',
          'warpkit-remove': 'Delete a pack. Usage: warpkit-remove <id>',
          'warpkit-use': 'Set active packs. Usage: warpkit-use <id,id,...|none> (max 4).',
          'warpkit-auto': 'Toggle injection. Usage: warpkit-auto <on|off>',
          'warpkit-autoreset': 'Toggle automatic WARP reset when the free-usage limit hits. Usage: warpkit-autoreset <on|off>',
          'warpkit-status': 'Show active packs, autoApply, and state dir.',
          'warpkit-reset': 'Restore the four seed packs, keeping local packs.',
          'warpkit-warp-status': 'Read-only WARP status (warp-cli status + registration show).',
          'warpkit-warp-dry': 'Dry-run WARP reset. Usage: warpkit-warp-dry [Full|KeysOnly|IdentityOnly].',
          'warpkit-warp-apply': 'Apply WARP reset with UAC elevation. Usage: warpkit-warp-apply [Full|KeysOnly|IdentityOnly].',
          'warpkit-warp-keys': 'Apply WARP reset (KeysOnly) with UAC elevation.',
          'warpkit-warp-identity': 'Apply WARP reset (Full) with UAC elevation.',
          'warpkit-warp-restore': 'Restore a WARP backup with UAC elevation. Usage: warpkit-warp-restore <id|last>.',
          'warpkit-warp-restart': 'Close OpenCode, run WARP reset, then reopen OpenCode. Usage: warpkit-warp-restart [Full|KeysOnly|IdentityOnly].',
        })) {
          config.command[name] = { description, template: '' };
        }
      },

      'experimental.chat.system.transform': async (_input, output) => {
        const state = readState();
        if (!state.autoApply) return;
        const text = renderPacks(activePacks(state));
        if (text && output && Array.isArray(output.system)) output.system.push(text);
      },

      'command.execute.before': async (input) => {
        const name = String((input && input.command) || '');
        if (!Object.prototype.hasOwnProperty.call(handlers, name)) return;
        let text;
        try {
          text = await runCommand(name, { text: (input && input.arguments) || '' });
        } catch (e) {
          text = `warpkit: ${errMsg(e)}`;
        }
        try {
          if (client && client.session && client.session.prompt) {
            await client.session.prompt({
              sessionID: input.sessionID,
              parts: [{ type: 'text', text }],
              synthetic: true,
            });
          }
        } catch (_) {}
      },
    };
  },
};
