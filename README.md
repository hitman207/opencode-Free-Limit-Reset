# opencode-Free-Limit-Reset (WARP Kit)

[![npm version](https://img.shields.io/npm/v/opencode-warp-kit)](https://www.npmjs.com/package/opencode-warp-kit)
[![GitHub release](https://img.shields.io/github/v/release/hitman207/opencode-Free-Limit-Reset)](https://github.com/hitman207/opencode-Free-Limit-Reset/releases)

OpenCode plugin that resets free-model usage limits via Cloudflare WARP,
auto-resets when the limit hits, keeps subagents alive across resets, and ships
local prompt packs. Everything runs on your machine - no keys, no accounts, no
network calls beyond your own WARP tunnel.

## Install

From npm:

```jsonc
{
  "plugins": ["opencode-warp-kit"]
}
```

From a local checkout:

```json
{
  "plugins": ["C:/Users/user/.config/opencode/warp-kit"]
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
| `warpkit-auto <on|off>` | Toggle automatic injection. |
| `warpkit-autoreset <on|off>` | Toggle automatic WARP reset when the free-usage limit hits (default off). |
| `warpkit-status` | Show active packs, autoApply, state dir and offline line. |
| `warpkit-reset` | Restore the four seed packs (local packs untouched). |

See [WARP Reset](#warp-reset) below for the WARP commands and tool; they are separate
from the prompt-pack commands above and never change pack state.

## WARP Reset

Local-only integration of the `warp-reset` utility. It rotates WARP tunnel keys,
wipes stored identity, restarts WARP behind a proxy, and can restore a backup.
Everything runs through local PowerShell — no `fetch`, no keys, no accounts, no
remote services. License values are redacted and never logged.

### How the reset works

The free-usage limit is keyed per egress IP bucket (about `/64` on IPv6 and `/32`
on IPv4), shared across all free models, and resets roughly once a day at
**00:00 UTC (~05:30 IST)**. WARP exits come from one shared pool, so a rotated
exit can still be limited. The script therefore:

1. Closes OpenCode and stops the background engine.
2. Clears stored identity (`auth.json`, plus any `warpkit-auth-reset` marker).
3. Probes whether free usage still works (one model call in isolated XDG dirs).
   If yes, nothing else changes and OpenCode relaunches.
4. If limited, rotates the WARP connection (`connect → tunnel rotate-keys →
   disconnect → connect`), waits up to 75 s for a genuinely new exit IP, then
   probes again with three model calls (two clean answers = free).
5. Repeats up to 20 rotation attempts, skipping exit ranges remembered as
   limited in `%TEMP%\warpkit-bad-ips.json`.
6. Relaunches OpenCode detached, on the fresh route if verified free.

**How the limit is keyed:** the free-usage quota is shared server-side per
egress IP bucket (about `/64` on IPv6, `/32` on IPv4) across all free models,
so a rotated exit can still be limited. The script keeps drawing new exits
until one answers free. It does not re-register WARP (that would drop your
device identity); if every exit is spent, run it again after the daily quota
boundary.

### The restart flow is hardened against flaky first attempts and crashes:

- A named mutex blocks overlapping runs; an abandoned mutex is retried once.
- The app stack is discovered as a scoped process tree (root = the installed
  `opencode-desktop.exe`, descendants expanded, `powershell.exe`/`pwsh.exe`
  subtrees excluded) and swept again after the route change.
- WARP is reset **in the mode you already run** (e.g. `warp+dot`, "Traffic and
  DNS (TLS)"). The script never changes your WARP mode: it uses the local proxy
  only if WARP is actually configured in proxy mode, otherwise it goes directly
  through the tunnel. Forcing proxy mode was a real crash cause and is gone.
- Native-command stderr cannot terminate the run (PS 5.1 turns it into a
  terminating error under `ErrorActionPreference = 'Stop'`; the script relaxes
  that around `curl`).
- The window always stays readable: the press-any-key pause lives in `finally`,
  so even a failed run shows its messages and closes itself after 10 minutes.
  Automatic runs pause only 25 s.
- Relaunch is verified (fresh `opencode-desktop` PID, stability window) before success.

### Commands

These seven commands reply through a synthetic session message (no model turn):

| Command | Description |
| --- | --- |
| `warpkit-warp-status` | Read-only: `warp-cli.exe status` + `registration show` (License line redacted) and service state. |
| `warpkit-warp-dry [Full|KeysOnly|IdentityOnly]` | Dry-run `warp-reset.ps1`: no elevation, logs what would happen, changes nothing. |
| `warpkit-warp-apply [Full|KeysOnly|IdentityOnly]` | Apply via `warp-reset-apply.ps1`; elevates with UAC. |
| `warpkit-warp-keys` | Apply with `KeysOnly`. |
| `warpkit-warp-identity` | Apply with `Full`. |
| `warpkit-warp-restore <id|last>` | Elevated restore of a backup id, or `last` for the most recent. |
| `warpkit-warp-restart [Full|KeysOnly|IdentityOnly]` | Close OpenCode → stop engine → purge auth → reset the WARP connection → verify free usage → relaunch OpenCode detached. Opens a live progress window. |

### Tool

One V2 tool, `warpkit_reset`, in the `warpkit` namespace. Input schema:

```ts
{
  action: 'status' | 'dry-run' | 'apply' | 'keys' | 'identity' | 'restore',
  mode?: 'Full' | 'KeysOnly' | 'IdentityOnly',
  proxy?: string,
  restoreId?: string
}

It returns `{ content: output }` and honors `context.signal` where possible.
**Permission behavior:** `status` and `dry-run` are read-only and need no
permission prompt. For `apply`, `keys`, `identity` and `restore` the tool first
calls `ctx.permission.assert(...)` with action `warp-reset` (resources and saved
state set to the requested action) **before** running anything — a denial stops
the operation. These same mutating actions also go through UAC elevation below.

### TUI and desktop buttons

The terminal footer shows a small WARP button. The desktop app shows two icons in
the **titlebar** (top-right, far from the composer): the reset button and the
**auto-reset toggle** (a bolt). The toggle renders pressed with a filled bolt
and the label `WARP auto-reset: ON` when enabled, and a slashed bolt with
`WARP auto-reset: OFF` when disabled. Its state is the real server-side flag,
read and written through a small RPC contract (`rpc.cjs`).

Both reset buttons call /warpkit-warp-restart after a confirmation dialog -
close OpenCode, stop the engine, purge auth, reset the WARP connection, verify
free usage, then relaunch OpenCode detached. `ctrl+w` is bound to the same flow.
The desktop buttons post it to the active session (`POST /api/session/<id>/command`);
if no session is active, nothing runs. No raw secret values are ever shown in the UI.

### Auto-reset on limit

Opt-in (off by default): with auto-reset ON, the server's `retry` hook watches
model calls for the free-usage-limit error. Its preferred move is an **in-place
WARP rotation** (`usage-reset.ps1 -NoClose -ForceRotate -Mode KeysOnly`) that
keeps OpenCode open, then flips the retry decision so the step retries in the
same process. A `session.step.failed` event fallback catches anything the retry
hook misses. Concurrent parent + child failures coalesce onto one shared
rotation. A 3-minute cooldown bounds the escalation to a full restart. Every
decision (triggered, skipped, cooldown remaining) is logged to
`%TEMP%\warpkit-auto.log` so you can see why it did or didn't run.

Turn it on or off with the titlebar bolt, the TUI command palette, or
`/warpkit-autoreset on|off`.

## Subagent survival across WARP resets

### The problem

When the free-usage limit hits while subagents are running, a full close of
OpenCode kills every child session with the app. On restart they come back
**stale**: old file paths, work already done re-reported, or dead because their
step settled terminally (`provider.free-limit` is not retried by core's boot
sweep). Design and test history for this feature live in the session
`@session:ses_d7a259f00ffdxFWpF4wSy0sVC2` ("Subagents dying on warp reset").

### What the plugin does

**In-place rotation (default path, no restart).** On a free-usage-limit error
the plugin rotates WARP **without closing OpenCode**
(`usage-reset.ps1 -NoClose -ForceRotate -Mode KeysOnly`) and flips the retry
decision so the failed step retries in the same process. Parent and children
stay alive; only in-flight calls drop. A `SingleFlight` cap makes concurrent
parent + child failures share one rotation.

**Post-restart resume (escalation path only).** If in-place rotation cannot
clear the limit (e.g. the WARP exit pool is spent), the plugin escalates to the
full close-reset-reopen launcher. Before closing it snapshots only the failing
session's children (id, parent, agent, title, last user task) to
`subagent-snapshot.json` in the plugin state dir. After reopen, a deferred pass
(20 s) re-prompts **only** children that OpenCode's own boot sweep did not
already resume, carrying each one's original task text. Entries are consumed
once, attempt-capped at 2, and skipped when core already resumed the session
natively (busy after the restart) or a restart synthetic from this boot is
already in its transcript.

### How to use it

1. Turn auto-reset on: `/warpkit-autoreset on`, the titlebar bolt, or the TUI
   palette ("WARP auto-reset on limit: toggle").
2. Just work. When the limit hits, the plugin rotates in place and the retry
   hook lets the step continue — subagents keep running.
3. If the limit can't be cleared, it escalates to a full restart and resumes
   the children afterwards. Nothing else to do.
4. To inspect or clear pending resumes, look at `subagent-snapshot.json` in the
   plugin state dir (`~/.config/opencode/warp-kit/`) and the decisions in
   `%TEMP%\warpkit-auto.log`.

### How to verify

After a limit event, check `%TEMP%\warpkit-auto.log`:

- `retry:provider.free-limit: decision flipped to retry for …` — in-place
  rotation worked; subagents survived.
- `escalating to full close-reset-reopen` → `restart-resume: re-prompted … (attempt 1)`
  — a full restart happened and children were revived.
- `restart-resume: … resumed natively; dropping` — core already resumed it;
  the plugin correctly skipped it.

## Subagent survival across WARP resets

### The problem

When the free-usage limit hits, the old behavior closed OpenCode entirely (`opencode-desktop.exe` → stopped engine → relaunch). That killed every running subagent with the app, and on restart they came back **stale**: referencing old file paths, re-reporting work already done, or simply dead because their step had settled terminally (`provider.free-limit` is not retried by core's boot sweep).

DB evidence on this machine: 422 child sessions exist; 46 carry restart/resume phrases in their transcripts with missing file paths; 9 orphaned inbox steer rows (`state=cancelled`, `wake_on_restart=0`) replay cancelled commands; 3 subagent jobs stuck `running` while child sessions sit idle.

### What the plugin does now

**In-place rotation (default path, no restart).** When the retry hook sees a free-usage-limit error it rotates WARP **without closing OpenCode** (`usage-reset.ps1 -NoClose -ForceRotate -Mode KeysOnly`), then flips the retry decision so the failed step retries in the same process. Parent and every child subagent stay alive — only in-flight calls drop, and those ride the built-in transport retries. All concurrent parent+children coalesce onto one shared rotation (a `SingleFlight` cap), so they rotate once together, not once each.

**Post-restart resume (escalation path only).** If in-place rotation can't clear the limit (e.g. the whole WARP exit pool is spent that day), the plugin escalates to the full close-reset-reopen launcher. Before closing it snapshots only the failing session's children; after reopen, a deferred pass re-prompts **only** children that OpenCode's own boot sweep did *not* already resume, carrying each one's original task text ("Pick up from where you left off") so they continue the right work instead of re-describing old, already-done work. Each entry is consumed once, attempt-capped at 2, and skipped if core already resumed it natively (busy after the restart) or a restart synthetic from this boot is already in its transcript.

### How to verify

After a reset, check `%TEMP%\warpkit-auto.log`:

- `retry:provider.free-limit: decision flipped to retry for …` — in-place rotation worked; subagents survived.
- `escalating to full close-reset-reopen` → `restart-resume: re-prompted … (attempt 1)` — full restart happened, children revived.
- `restart-resume: … resumed natively; dropping` — core already resumed it; plugin correctly skipped.

Turn auto-reset on with `/warpkit-autoreset on` (or the titlebar bolt). It is off by default.

## Apply, elevation and UAC

`status` and `dry` never elevate. `apply`, `keys`, `identity` and `restore` run
`warp-reset-apply.ps1`, which checks for administrator rights and, if not
elevated, relaunches itself with `Start-Process -Verb RunAs -Wait` — producing a
standard Windows UAC prompt. Child output is copied to a temp log at
`C:\Users\user\AppData\Local\Temp\opencode\warpkit-warp-<ts>.log`, printed back
to the caller, and the child exit code is preserved. Secret values are never
echoed.

**Apply is never automatic.** Every mutating command and every mutating tool
action must be invoked explicitly, pass the permission assert, and clear UAC;
dry-run is the default. The one deliberate exception is the opt-in auto-reset
toggle above: when the user turns it ON, the retry hook may start the restart
launcher by itself. It is off by default and can be turned off at any time.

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

State lives in `<XDG_CONFIG_HOME or ~/.config>/opencode/warp-kit/state.json`. Override the directory by setting `WARP_KIT_STATE_DIR` to any path.

This plugin performs no license/key checks and makes no network requests.

## Tests

```sh
node --check test/store.test.mjs
node --test test/store.test.mjs
node --check test/warp.test.mjs
node --test test/warp.test.mjs
```