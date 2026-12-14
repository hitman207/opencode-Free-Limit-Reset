# WARP Kit plugin for OpenCode V2

Local, editable prompt packs that auto-apply to sessions. No keys, no accounts, no network calls.

## Install

Global config (`C:\Users\user\.config\opencode\opencode.json`) â€” add the absolute plugin path, keeping existing settings:

```json
{
  "plugins": ["C:/Users/user/.config/opencode/focuscode"]
}
```

Zero-config drop-in: copy this folder into your OpenCode plugins directory and it loads automatically.

## Commands

| Command | Description |
| --- | --- |
| `warpkit-list` | List packs with id, title, tags and active marker. |
| `warpkit-show <id>` | Print one pack's body. |
| `warpkit-add <id> <title>` | Create a pack; put the body on following lines. |
| `warpkit-edit <id>` | Replace a pack's body; put the new body on following lines. |
| `warpkit-remove <id>` | Delete a pack. |
| `warpkit-use <id|none>` | Set active packs (comma-separated, max 4); `none` clears. |
| `warpkit-auto <on\|off>` | Toggle automatic injection. |
| `warpkit-status` | Show active packs, autoApply, state dir and offline line. |
| `warpkit-reset` | Restore the four seed packs (local packs untouched). |

See [WARP Reset](#warp-reset) below for the WARP commands and tool; they are separate
from the prompt-pack commands above and never change pack state.

## WARP Reset

Local-only integration of the `warp-reset` utility. It rotates WARP tunnel keys,
wipes stored identity, restarts WARP behind a proxy, and can restore a backup.
Everything runs through local PowerShell â€” no `fetch`, no keys, no accounts, no
remote services. License values are redacted and never logged.

The restart flow is hardened against flaky first attempts: a named mutex blocks
overlapping runs, the app stack is re-discovered live and swept after the route
change, the WARP daemon is waited for, probes use a fresh isolated directory per
attempt with a 90s timeout and up to 5 retries, route rotation runs up to 5
cycles verified by trace IP change, and relaunch is verified before success.

### Commands

These six commands reply through a synthetic session message (no model turn):

| Command | Description |
| --- | --- |
| `warpkit-warp-status` | Read-only: `warp-cli.exe status` + `registration show` (License line redacted) and service state. |
| `warpkit-warp-dry [Full\|KeysOnly\|IdentityOnly]` | Dry-run `warp-reset.ps1`: no elevation, logs what would happen, changes nothing. |
| `warpkit-warp-apply [Full\|KeysOnly\|IdentityOnly]` | Apply via `warp-reset-apply.ps1`; elevates with UAC. |
| `warpkit-warp-keys` | Apply with `KeysOnly`. |
| `warpkit-warp-identity` | Apply with `Full`. |
| `warpkit-warp-restore <id\|last>` | Elevated restore of a backup id, or `last` for the most recent. |
| `warpkit-warp-restart [Full\|KeysOnly\|IdentityOnly]` | Close OpenCode → stop engine → purge auth → rotate WARP proxy route → verify free usage → relaunch OpenCode detached. Opens a live progress window. |

### Tool

One V2 tool, `warpkit_reset`, in the `warpkit` namespace. Input schema:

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
state set to the requested action) **before** running anything â€” a denial stops
the operation. These same mutating actions also go through UAC elevation below.

### TUI

The terminal footer shows a small WARP button. The desktop app shows a small icon in the composer/chat bar. Both call /warpkit-warp-restart after a confirmation dialog - close OpenCode, stop the engine, purge auth, rotate the WARP proxy route, verify free usage, then relaunch OpenCode detached. ctrl+w is bound to the same flow. Commands are sent to the active session with context.client.session.command; if no session is active, a toast is shown instead. No raw secret values are ever shown in the UI.
## Apply, elevation and UAC

`status` and `dry` never elevate. `apply`, `keys`, `identity` and `restore` run
`warp-reset-apply.ps1`, which checks for administrator rights and, if not
elevated, relaunches itself with `Start-Process -Verb RunAs -Wait` â€” producing a
standard Windows UAC prompt. Child output is copied to a temp log at
`C:\Users\user\AppData\Local\Temp\opencode\warpkit-warp-<ts>.log`, printed back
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

Restore from the plugin with `warpkit-warp-restore <id|last>` (elevated). To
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