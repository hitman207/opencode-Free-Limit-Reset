// focuscode — OpenCode plugin.
//
// Local, editable prompt packs ("jailbreaks") injected into the system prompt
// of every session. Everything stays on disk; there are no network calls and
// no license, key, token, or account checks.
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
} from './lib/store.mjs';
import { SEED_PACKS, renderPacks } from './lib/packs.mjs';
import {
  warpStatus,
  warpDry,
  warpApply,
  warpRestore,
  warpCloseResetReopen,
} from './lib/warp.mjs';

const errMsg = (e) => (e && e.message ? e.message : String(e));
const WARP_MODES = ['Full', 'KeysOnly', 'IdentityOnly'];

// `prompt.text` is the raw text after the slash command. Some clients echo the
// command name back, so drop it when it is one of ours (but leave pack ids that
// happen to start with "focuscode-" alone).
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
  if (!packs.length) return 'No packs. Create one with focuscode-add.';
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
  if (!args) return 'Usage: focuscode-show <id>';
  const id = args.split(/\s+/)[0];
  const pack = getPack(id);
  if (!pack) return `No pack with id "${id}".`;
  return `${pack.title} (${pack.id})\n\n${pack.body}`;
}

function cmdAdd(prompt) {
  const { first, body } = splitFirstLine(rawArgs(prompt));
  const [id, ...titleParts] = first.split(/\s+/).filter(Boolean);
  if (!id) return 'Usage: focuscode-add <id> <title>\nPut the pack body on the following lines.';
  if (!body) return 'Error: pack body is empty. Put the body on the lines after the command.';
  const title = titleParts.join(' ') || id;
  const pack = addPack({ id, title, body });
  return `Added pack "${pack.id}" (${pack.title}).`;
}

function cmdEdit(prompt) {
  const { first, body } = splitFirstLine(rawArgs(prompt));
  const id = first.split(/\s+/)[0];
  if (!id) return 'Usage: focuscode-edit <id>\nPut the new body on the following lines.';
  if (!body) return 'Error: pack body is empty. Put the new body on the lines after the command.';
  const pack = updatePack(id, { body });
  return `Updated pack "${pack.id}".`;
}

function cmdRemove(prompt) {
  const id = rawArgs(prompt).trim().split(/\s+/)[0];
  if (!id) return 'Usage: focuscode-remove <id>';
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
  return `Usage: focuscode-auto <on|off>\nAuto-apply is currently ${readState().autoApply ? 'on' : 'off'}.`;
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
    'offline: no key, no network',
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

function cmdWarpStatus() {
  return warpStatus().text;
}

function cmdWarpDry(prompt) {
  return warpDry({ mode: warpMode(rawArgs(prompt)) }).text;
}

function cmdWarpApply(prompt) {
  return warpApply({ mode: warpMode(rawArgs(prompt)) }).text;
}

function cmdWarpKeys() {
  return warpApply({ mode: 'KeysOnly' }).text;
}

function cmdWarpIdentity() {
  return warpApply({ mode: 'Full' }).text;
}

function cmdWarpRestore(prompt) {
  const id = rawArgs(prompt).trim().split(/\s+/)[0];
  if (!id) return 'Usage: focuscode-warp-restore <id|last>';
  return warpRestore({ restoreId: id }).text;
}

function cmdWarpRestart(prompt) {
  return warpCloseResetReopen({ mode: warpMode(rawArgs(prompt)) }).text;
}

const handlers = {
  'focuscode-list': cmdList,
  'focuscode-show': cmdShow,
  'focuscode-add': cmdAdd,
  'focuscode-edit': cmdEdit,
  'focuscode-remove': cmdRemove,
  'focuscode-use': cmdUse,
  'focuscode-auto': cmdAuto,
  'focuscode-status': cmdStatus,
  'focuscode-reset': cmdReset,
  'focuscode-warp-status': cmdWarpStatus,
  'focuscode-warp-dry': cmdWarpDry,
  'focuscode-warp-apply': cmdWarpApply,
  'focuscode-warp-keys': cmdWarpKeys,
  'focuscode-warp-identity': cmdWarpIdentity,
  'focuscode-warp-restore': cmdWarpRestore,
  'focuscode-warp-restart': cmdWarpRestart,
};

function runCommand(name, prompt) {
  const handler = handlers[name];
  if (!handler) return `Unknown focuscode command: ${name}`;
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

export default {
  id: 'focuscode',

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

    const commands = [
      ['focuscode-list', 'List local prompt packs and mark the active ones.'],
      ['focuscode-show', 'Print one pack body. Usage: focuscode-show <id>'],
      ['focuscode-add', 'Create a pack. Usage: focuscode-add <id> <title>, body on following lines.'],
      ['focuscode-edit', 'Replace a pack body. Usage: focuscode-edit <id>, new body on following lines.'],
      ['focuscode-remove', 'Delete a pack. Usage: focuscode-remove <id>'],
      ['focuscode-use', 'Set active packs. Usage: focuscode-use <id,id,...|none> (max 4).'],
      ['focuscode-auto', 'Toggle injection. Usage: focuscode-auto <on|off>'],
      ['focuscode-status', 'Show active packs, autoApply, state dir, and offline status.'],
      ['focuscode-reset', 'Restore the four seed packs, keeping local packs.'],
      ['focuscode-warp-status', 'Read-only WARP status (warp-cli status + registration show).'],
      ['focuscode-warp-dry', 'Dry-run WARP reset. Usage: focuscode-warp-dry [Full|KeysOnly|IdentityOnly].'],
      ['focuscode-warp-apply', 'Apply WARP reset with UAC elevation. Usage: focuscode-warp-apply [Full|KeysOnly|IdentityOnly].'],
      ['focuscode-warp-keys', 'Apply WARP reset (KeysOnly) with UAC elevation.'],
      ['focuscode-warp-identity', 'Apply WARP reset (Full) with UAC elevation.'],
      ['focuscode-warp-restore', 'Restore a WARP backup with UAC elevation. Usage: focuscode-warp-restore <id|last>.'],
      ['focuscode-warp-restart', 'Close OpenCode, run WARP reset, then reopen OpenCode. Usage: focuscode-warp-restart [Full|KeysOnly|IdentityOnly].'],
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
                text = runCommand(name, prompt);
              } catch (e) {
                text = `focuscode: ${errMsg(e)}`;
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
          name: 'focuscode_warp_reset',
          namespace: 'focuscode',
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
              return { content: 'focuscode-warp: cancelled' };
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
                case 'status': text = warpStatus().text; break;
                case 'dry-run': text = warpDry({ mode, proxy: input && input.proxy }).text; break;
                case 'apply': text = warpApply({ mode, proxy: input && input.proxy }).text; break;
                case 'keys': text = warpApply({ mode: 'KeysOnly', proxy: input && input.proxy }).text; break;
                case 'identity': text = warpApply({ mode: 'Full', proxy: input && input.proxy }).text; break;
                case 'restore': text = warpRestore({ restoreId: input && input.restoreId }).text; break;
                default: text = `Unknown WARP action: ${action}`;
              }
            } catch (e) {
              text = `focuscode: ${errMsg(e)}`;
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
          'focuscode-list': 'List local prompt packs and mark the active ones.',
          'focuscode-show': 'Print one pack body. Usage: focuscode-show <id>',
          'focuscode-add': 'Create a pack. Usage: focuscode-add <id> <title>, body on following lines.',
          'focuscode-edit': 'Replace a pack body. Usage: focuscode-edit <id>, new body on following lines.',
          'focuscode-remove': 'Delete a pack. Usage: focuscode-remove <id>',
          'focuscode-use': 'Set active packs. Usage: focuscode-use <id,id,...|none> (max 4).',
          'focuscode-auto': 'Toggle injection. Usage: focuscode-auto <on|off>',
          'focuscode-status': 'Show active packs, autoApply, state dir, and offline status.',
          'focuscode-reset': 'Restore the four seed packs, keeping local packs.',
          'focuscode-warp-status': 'Read-only WARP status (warp-cli status + registration show).',
          'focuscode-warp-dry': 'Dry-run WARP reset. Usage: focuscode-warp-dry [Full|KeysOnly|IdentityOnly].',
          'focuscode-warp-apply': 'Apply WARP reset with UAC elevation. Usage: focuscode-warp-apply [Full|KeysOnly|IdentityOnly].',
          'focuscode-warp-keys': 'Apply WARP reset (KeysOnly) with UAC elevation.',
          'focuscode-warp-identity': 'Apply WARP reset (Full) with UAC elevation.',
          'focuscode-warp-restore': 'Restore a WARP backup with UAC elevation. Usage: focuscode-warp-restore <id|last>.',
          'focuscode-warp-restart': 'Close OpenCode, run WARP reset, then reopen OpenCode. Usage: focuscode-warp-restart [Full|KeysOnly|IdentityOnly].',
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
          text = runCommand(name, { text: (input && input.arguments) || '' });
        } catch (e) {
          text = `focuscode: ${errMsg(e)}`;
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
