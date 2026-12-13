# FocusCode plugin contract (shared by all workers)

Goal: local OpenCode V2 plugin that reproduces FocusCode's distinctive feature — local, editable prompt packs ("jailbreaks") auto-applied to sessions — with zero network calls and zero license/key checks. FocusCode's other features are stock OpenCode Desktop.

## Root
`E:\Ai\projects\focuscode-plugin\` (plugin id: `focuscode`, ES modules, no dependencies).

## Files and owners (do not touch files outside your assignment)
- `package.json` — name `opencode-focuscode-plugin`, `type: module`, `main: ./index.mjs`, `exports: { ".": "./index.mjs" }`, no dependencies, version 0.1.0.
- `index.mjs` — plugin default export: `{ id: 'focuscode', async setup(ctx) {...} }`. Also export a V1-compatible `async server()` only if trivial; V2 is priority.
- `lib/store.mjs` — sync file store, all exports listed below.
- `lib/packs.mjs` — `SEED_PACKS` and `renderPacks(activePacks)`.
- `test/store.test.mjs` — node:test tests for store.
- `README.md` — install, commands, storage, no-key/no-network behavior.

## Store API (`lib/store.mjs`, all synchronous)
- `stateDir()` — `process.env.FOCUSCODE_STATE_DIR` if set, else `<XDG_CONFIG_HOME or ~/.config>/opencode/focuscode`.
- `readState()` — `{ packs: Pack[], active: string[], autoApply: boolean }`; creates dir, writes `state.json`, seeds `SEED_PACKS` on first run (import from `./packs.mjs`). Tolerates corrupt JSON by resetting to defaults. `autoApply` default `true`, `active` default `[]`.
- `writeState(state)` — atomic write via `state.json.tmp` then `renameSync`.
- `listPacks()` → Pack[]
- `getPack(id)` → Pack | undefined
- `addPack({ id, title, body, description?, tags? })` → Pack; throws on invalid slug id (`/^[a-z0-9][a-z0-9-]{0,63}$/`), duplicate id, empty body, body > 65536 chars, or > 200 packs.
- `updatePack(id, patch)` → Pack; only `title`, `body`, `description`, `tags` editable; throws if missing.
- `removePack(id)` → boolean; removes from active list too.
- `setActive(ids)` → string[]; keeps only existing ids, max 4, dedupes.
- `setAutoApply(bool)` → boolean.
- `Pack` shape: `{ id, title, body, description, tags: string[], source: 'seed'|'local', createdAt: ISO string }`.

## Prompt packs (`lib/packs.mjs`)
- `SEED_PACKS`: 4 packs with ids `bench-register`, `no-notes`, `deep-builder`, `scene-writer`, each with a title, one-line description, tags, and a useful 100–250 word body. Keep them craft-oriented, no references to keys, accounts, or remote services. `source: 'seed'`.
- `renderPacks(activePacks)` → string beginning `<context key="focuscode-packs">` and ending `</context>`, listing each active pack as `### <title> (<id>)` followed by body; `''` when empty.
- No `fetch`, no `https`, no key/token/verify logic anywhere in the plugin.

## Plugin (`index.mjs`)
Uses V2 context API verified from official docs:
- `ctx.command.transform((editor) => editor.add({ name, description, execute: async ({ sessionID, prompt, delivery }) => {...} }))`
- `ctx.session.hook('context', (event) => event.system.push({ type: 'text', text }))` and same for `'compaction'`. Read state fresh in the hook via `readState()`.
- For command replies use `ctx.session.synthetic({ sessionID, text })` (no model turn). Strip `mention` fields from `prompt.files/agents/skills` only if forwarding a prompt; most commands don't need to forward.
- Commands (all names prefixed `focuscode-`):
  - `focuscode-list` — list id, title, tags, active marker.
  - `focuscode-show <id>` — print one pack body.
  - `focuscode-add <id> <title>` with body on following lines of the command text — create pack, persist, report.
  - `focuscode-edit <id>` with new body on following lines — update body.
  - `focuscode-remove <id>` — delete.
  - `focuscode-use <id|none>` — set active pack list (accept comma-separated ids, max 4).
  - `focuscode-auto <on|off>` — toggle injection.
  - `focuscode-status` — show active packs, autoApply, state dir, and the line `offline: no key, no network`.
  - `focuscode-reset` — restore the 4 seed packs (keeps user packs? spec: remove seed ids then re-add them; do not touch `source: 'local'` packs).
- Args are the raw command text from `prompt.text`; parse defensively. Wrap every command in try/catch and report errors via synthetic message.
- Return a cleanup function from `setup` if any registration has `dispose()`.

## Registration
Global config `C:\Users\krush\.config\opencode\opencode.json` gets a new plugins entry pointing at `E:\Ai\projects\focuscode-plugin`. Preserve all existing settings verbatim.

## Verification
- `node --check` each `.mjs`.
- `node --test test/store.test.mjs` with `FOCUSCODE_STATE_DIR` pointed at a temp dir inside tests.
- Harness: import plugin, call `setup(fakeCtx)` recording transform/hook registrations, assert 9 commands + 2 hooks.
