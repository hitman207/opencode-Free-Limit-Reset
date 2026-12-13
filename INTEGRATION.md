# FocusCode + WARP Reset integration contract

Combine the proven WARP reset utility into this plugin. OpenCode V2 server part + TUI part.

## Files and owners (no cross-file edits)
- `warp-reset/**` — copy of `E:\Ai\projects\warp-reset\` (module, CLI, README, tests, SPEC), plus a new `warp-reset-apply.ps1` elevation wrapper. Owner A.
- `lib/warp.mjs` — Node helper that runs the PowerShell scripts with `node:child_process.execFileSync`, returns stdout/stderr, caps output, sets timeout. Owner B.
- `index.mjs` — add 6 slash commands and one V2 tool. Owner B.
- `tui.tsx` + `package.json` — TUI button + exports/peerDeps. Owner C.
- `README.md` + `test/warp.test.mjs` — docs and tests. Owner D.

## Scripts (inside plugin)
- `warp-reset/warp-reset.ps1` — existing CLI. Dry-run by default, `-Apply` to mutate. Params: `-Mode Full|KeysOnly|IdentityOnly`, `-Proxy`, `-Quiet`, plus existing path overrides.
- `warp-reset/warp-reset-apply.ps1` — NEW. Params forwarded: `-Mode`, `-Proxy`, optional `-RestoreId`. If not admin, relaunch itself elevated with `Start-Process -Verb RunAs -Wait`; copy child output to a temp log `C:\Users\krush\AppData\Local\Temp\opencode\focuscode-warp-<ts>.log`; print log contents; exit with child exit code. Never echo secret values.
- `warp-reset/lib/WarpReset.psm1`, `tests/smoke.tests.ps1` — copied unchanged.

## Server commands (all reply via `ctx.session.synthetic`)
- `focuscode-warp-status` — read-only: run `warp-cli.exe status` and `registration show` (redact License line); show service state.
- `focuscode-warp-dry [Full|KeysOnly|IdentityOnly]` — run `warp-reset.ps1` (no elevation), return log.
- `focuscode-warp-apply [Full|KeysOnly|IdentityOnly]` — run `warp-reset-apply.ps1` (elevates via UAC), return log.
- `focuscode-warp-keys` — apply with `KeysOnly`.
- `focuscode-warp-identity` — apply with `Full`.
- `focuscode-warp-restore <id|last>` — elevated restore via wrapper.

## Tool (`ctx.tool.transform`)
Name `focuscode_warp_reset`, namespace `focuscode`. Input:
```
{ action: 'status'|'dry-run'|'apply'|'keys'|'identity'|'restore', mode?: 'Full'|'KeysOnly'|'IdentityOnly', proxy?: string, restoreId?: string }
```
`execute: async (input, context)` — for `apply`, `keys`, `identity`, `restore` call `ctx.permission.assert({ sessionID: context.sessionID, agent: context.agent, source: { type:'tool', messageID: context.messageID, id: context.id }, action: 'warp-reset', resources: [input.action], save: [input.action] })` BEFORE running. Then call the same helper as the commands. Return `{ content: output }`. Honor `context.signal` where possible.

## TUI
`tui.tsx`: `Plugin.define({ id: 'focuscode.warp', setup(context) {...} })`. Register a global keymap layer with `focuscode.warp.apply` (bind `ctrl+w`, confirm dialog) and `focuscode.warp.dry`. Add a clickable-looking button in `home.footer.status` slot: `<text ... onMouseDown={() => context.keymap.dispatch('focuscode.warp.dry')}> WARP RESET </text>`. Commands send to the active session via `context.client.session.command({ sessionID, name, text: '' })` where `sessionID` comes from `context.ui.router.current()` when `type === 'session'`; toast on missing session. Use `context.theme.text.base`. No raw secrets in UI.

## package.json
Add exports `"./tui": "./tui.tsx"` and peerDependencies `@opentui/core >=0.8.0`, `@opentui/solid >=0.8.0`, `solid-js >=1.9.0`. Keep existing main/exports/test script.

## Hard rules
No `fetch`, no key/token/account checks, no remote services. All WARP work is local PowerShell. Never log license values. Apply always requires UAC + permission assert. Default is dry-run.
