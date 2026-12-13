# FocusCode plugin for OpenCode V2

Local, editable prompt packs that auto-apply to sessions. No keys, no accounts, no network calls.

## Install

Global config (`C:\Users\krush\.config\opencode\opencode.json`) — add the absolute plugin path, keeping existing settings:

```json
{
  "plugin": ["E:\\Ai\\projects\\focuscode-plugin"]
}
```

Zero-config drop-in: copy this folder into your OpenCode plugins directory and it loads automatically.

## Commands

| Command | Description |
| --- | --- |
| `focuscode-list` | List packs with id, title, tags and active marker. |
| `focuscode-show <id>` | Print one pack's body. |
| `focuscode-add <id> <title>` | Create a pack; put the body on following lines. |
| `focuscode-edit <id>` | Replace a pack's body; put the new body on following lines. |
| `focuscode-remove <id>` | Delete a pack. |
| `focuscode-use <id|none>` | Set active packs (comma-separated, max 4); `none` clears. |
| `focuscode-auto <on\|off>` | Toggle automatic injection. |
| `focuscode-status` | Show active packs, autoApply, state dir and offline line. |
| `focuscode-reset` | Restore the four seed packs (local packs untouched). |

See [WARP Reset](#warp-reset) below for the WARP commands and tool; they are separate
from the prompt-pack commands above and never change pack state.

## WARP Reset

Local-only integration of the `warp-reset` utility. It rotates WARP tunnel keys,
wipes stored identity, restarts WARP behind a proxy, and can restore a backup.
Everything runs through local PowerShell — no `fetch`, no keys, no accounts, no
remote services. License values are redacted and never logged.

### Commands

These six commands reply through a synthetic session message (no model turn):

| Command | Description |
| --- | --- |
| `focuscode-warp-status` | Read-only: `warp-cli.exe status` + `registration show` (License line redacted) and service state. |
| `focuscode-warp-dry [Full\|KeysOnly\|IdentityOnly]` | Dry-run `warp-reset.ps1`: no elevation, logs what would happen, changes nothing. |
| `focuscode-warp-apply [Full\|KeysOnly\|IdentityOnly]` | Apply via `warp-reset-apply.ps1`; elevates with UAC. |
| `focuscode-warp-keys` | Apply with `KeysOnly`. |
| `focuscode-warp-identity` | Apply with `Full`. |
| `focuscode-warp-restore <id\|last>` | Elevated restore of a backup id, or `last` for the most recent. |
| `focuscode-warp-restart [Full\|KeysOnly\|IdentityOnly]` | Close OpenCode → elevated WARP reset → reopen OpenCode. Opens a live progress window. |

### Tool

One V2 tool, `focuscode_warp_reset`, in the `focuscode` namespace. Input schema:

```ts
{
  action: 'status' | 'dry-run' | 'apply' | 'keys' | 'identity' | 'restore',
  mode?: 'Full' | 'KeysOnly' | 'IdentityOnly',
  proxy?: string,
  restoreId?: string
}
```

It returns `{ content: output }` and honors `context.signal` where possible.
**Permission behavior:** `status` and `dry-run` are read-only and need no
permission prompt. For `apply`, `keys`, `identity` and `restore` the tool first
calls `ctx.permission.assert(...)` with action `warp-reset` (resources and saved
state set to the requested action) **before** running anything — a denial stops
the operation. These same mutating actions also go through UAC elevation below.

### TUI

The home footer status slot contains a clickable-looking ` WARP RESET ` button;
clicking it dispatches a dry-run into the active session. A global keymap layer
binds `ctrl+w` to apply (behind a confirmation dialog) and also registers a dry
binding. Commands are sent to the active session with
`context.client.session.command({ sessionID, name, text: '' })`; if no session is
active a toast is shown instead. Text uses `context.theme.text.base`. No raw
secret values are ever shown in the UI.

### Apply, elevation and UAC

`status` and `dry` never elevate. `apply`, `keys`, `identity` and `restore` run
`warp-reset-apply.ps1`, which checks for administrator rights and, if not
elevated, relaunches itself with `Start-Process -Verb RunAs -Wait` — producing a
standard Windows UAC prompt. Child output is copied to a temp log at
`C:\Users\krush\AppData\Local\Temp\opencode\focuscode-warp-<ts>.log`, printed back
to the caller, and the child exit code is preserved. Secret values are never
echoed.

**Apply is never automatic.** Every mutating command and every mutating tool
action must be invoked explicitly, pass the permission assert, and clear UAC;
dry-run is the default and the plugin never applies a reset on its own.

### Modes

| Mode | Effect |
| --- | --- |
| `Full` (default) | Stop the stack, wipe identity (`conf.json` plus any `auth.json`), re-register, rotate keys, apply proxy, relaunch, verify. |
| `KeysOnly` | Keep identity intact; only rotate keys, apply proxy, restart, verify. |
| `IdentityOnly` | Wipe identity and re-register, rotate keys, apply proxy, restart, verify. |

### Backup and restore

Applying writes a backup folder under
`C:\ProgramData\WarpReset\backups\<yyyyMMdd-HHmmss>-<8hex>\` containing copies of
`conf.json`, `settings.json` and any `auth.json`, a `manifest.json` (SHA-256
hashes only, no raw secrets), and `sc query` / `sc qc` / `netsh winhttp show
proxy` output. Per-run logs go to `C:\ProgramData\WarpReset\logs\`. Backups are
never deleted automatically.

Restore from the plugin with `focuscode-warp-restore <id|last>` (elevated). To
restore manually in PowerShell:

```powershell
Import-Module .\warp-reset\lib\WarpReset.psm1 -Force -DisableNameChecking
$cfg = @{
  Apply = $true; Mode = 'Full'; Proxy = 'http://127.0.0.1:40000'
  InstallRoot = 'C:\Program Files\Cloudflare\Cloudflare WARP'
  ConfigRoot = 'C:\ProgramData\Cloudflare'; StateRoot = 'C:\ProgramData\WarpReset'
  ServiceName = 'CloudflareWARP'; SetSystemProxy = $false; Quiet = $false
}
$manifest = Get-Content 'C:\ProgramData\WarpReset\backups\<id>\manifest.json' -Raw | ConvertFrom-Json
Restore-WarpBackup -Config $cfg -Backup $manifest
```

## Storage

State lives in `<XDG_CONFIG_HOME or ~/.config>/opencode/focuscode/state.json`. Override the directory by setting `FOCUSCODE_STATE_DIR` to any path.

This plugin performs no license/key checks and makes no network requests.

## Tests

```sh
node --check test/store.test.mjs
node --test test/store.test.mjs
node --check test/warp.test.mjs
node --test test/warp.test.mjs
```
