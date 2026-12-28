# opencode-Free-Limit-Reset (WARP Kit)

[![npm version](https://img.shields.io/npm/v/opencode-warp-kit)](https://www.npmjs.com/package/opencode-warp-kit)
[![GitHub release](https://img.shields.io/github/v/release/hitman207/opencode-Free-Limit-Reset)](https://github.com/hitman207/opencode-Free-Limit-Reset/releases)

OpenCode plugin that resets free-model usage limits via Cloudflare WARP,
auto-resets when the limit hits, keeps subagents alive across resets, and ships
local prompt packs. No license/key checks, no accounts, and no telemetry or
remote control; the WARP reset path uses local PowerShell plus the documented
WARP and free-model probe network calls.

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

## Quick start: use WARP's local proxy

WARP Kit works with the WARP mode you already use and never switches it for
you. In **WARP proxy mode**, Cloudflare WARP exposes a local HTTP proxy on
`127.0.0.1` (port `40000` by default). WARP Kit detects that setting via
`warp-cli settings`, sends its route traces and usage probes through the local
listener, and relaunches OpenCode with the same proxy environment so the app
actually uses the rotated route.

### 1. Enable WARP local proxy mode

Run in PowerShell with the Windows Cloudflare WARP client:

```powershell
$warp = 'C:\Program Files\Cloudflare\Cloudflare WARP\warp-cli.exe'
& $warp disconnect
& $warp mode proxy
& $warp proxy port 40000
& $warp connect
& $warp settings    # should include: WarpProxy on port 40000
```

Check that the local proxy answers:

```powershell
curl.exe -sS -x http://127.0.0.1:40000 https://cloudflare.com/cdn-cgi/trace
```

The output should include an `ip=` line for the WARP exit. You can choose
another port with `warp-cli proxy port <port>`; WARP Kit reads the active port
from `warp-cli settings` and uses it automatically.

### 2. Start OpenCode with the proxy environment

Proxy mode only affects apps that use the local listener, so OpenCode must be
started with these variables set (PowerShell example for the current window):

```powershell
$env:HTTP_PROXY = 'http://127.0.0.1:40000'
$env:HTTPS_PROXY = 'http://127.0.0.1:40000'
$env:WARP_KIT_PROXY = 'http://127.0.0.1:40000'
$env:NO_PROXY = '127.0.0.1,localhost,::1'
```

Launch OpenCode from that same window, or add the same variables under Windows
**Settings → System → Environment Variables → User variables** and restart
OpenCode. If it starts without them, its requests bypass WARP; a full reset
relaunch applies them automatically once it runs.

### 3. Enable auto-reset and use the plugin

```text
/warpkit-autoreset on      # turn on automatic full reset on the free limit
/warpkit-warp-status       # read-only WARP status and service state
/warpkit-warp-dry          # preview a reset with no changes and no UAC
/warpkit-warp-restart      # manual full reset now
```

When the free-usage limit hits with auto-reset on, WARP Kit closes OpenCode and
the background engine, snapshots the failing session and its children, rotates
the WARP route, verifies free usage through the local proxy, and relaunches
OpenCode detached with the proxy environment above. After reopen, the
snapshotted session/subagents resume.

### What the reset does in proxy mode

1. Reads `warp-cli settings` and detects `WarpProxy on port <port>`. If WARP is
   in tunnel mode instead, no proxy environment is used and traffic goes
   directly through the WARP tunnel.
2. Rotates the route with `connect → tunnel rotate-keys → disconnect → connect`
   and waits for a fresh tunnel.
3. Reads the route's `ip=` through `-x http://127.0.0.1:<port>` and skips exit
   ranges remembered as limited in `warpkit-bad-ips.json` for 6 hours.
4. Probes a free model through the local proxy (`HTTP_PROXY`, `HTTPS_PROXY`,
   `WARP_KIT_PROXY` set to the local listener, isolated XDG dirs) and requires
   two FREE answers before relaunching.
5. Repeats up to 20 fresh exits, then relaunches OpenCode with the local proxy
   environment and resumes snapshotted work after 10 s.

**Tunnel mode is fine too.** WARP Kit never changes your WARP mode; proxy mode
is optional and only needed if that is how you run WARP. The manual `-UseLocalProxy`
switch on `usage-reset.ps1` can opt the script into proxy mode, but plugin
commands and automatic reset never use it.

### Troubleshooting proxy mode

- `warp-cli settings` does not show `WarpProxy on port ...` → WARP is in tunnel
  mode; repeat step 1 if you want local proxy mode.
- OpenCode requests bypass WARP in proxy mode → the app did not inherit the
  proxy variables; restart it from an environment set up as in step 2, or run
  `/warpkit-warp-restart` (its relaunch sets the variables).
- Auto-reset did not run again right away → the persistent 3-minute cooldown
  in `state.json` is active; wait for it or run `/warpkit-warp-restart`.
- Every exit is limited → the quota is shared per egress bucket; wait for the
  daily reset or try another network.

## Commands

Use these as slash commands in OpenCode, for example `/warpkit-autoreset on`.
Every command replies with a synthetic session message (no model turn). Arguments in
`<...>` are required, `[...]` is optional, and `a|b` means choose one.

### Prompt packs

| Command | Description |
| --- | --- |
| `/warpkit-list` | List packs with id, title, tags and active marker. |
| `/warpkit-show <id>` | Print one pack body. |
| `/warpkit-add <id> <title>` | Create a pack; put the body on the following lines. |
| `/warpkit-edit <id>` | Replace a pack body; put the new body on the following lines. |
| `/warpkit-remove <id>` | Delete a pack. |
| `/warpkit-use <id,id,...\|none>` | Set active packs (comma-separated, max 4); `none` clears active packs. |
| `/warpkit-auto <on\|off>` | Toggle automatic prompt-pack injection (`autoApply`). |
| `/warpkit-status` | Show active packs, autoApply and state dir. |
| `/warpkit-reset` | Restore the four seed packs (local packs untouched). |

### WARP reset and auto-reset

| Command | Description |
| --- | --- |
| `/warpkit-autoreset <on\|off>` | Toggle automatic full WARP reset on free-usage limit: closes OpenCode, resets WARP, reopens (separate from `warpkit-auto`; default off). |
| `/warpkit-warp-status` | Read-only: WARP status, registration (License line redacted) and service state. |
| `/warpkit-warp-dry [Full\|KeysOnly\|IdentityOnly]` | Dry-run the WARP reset: no elevation, no changes. |
| `/warpkit-warp-apply [Full\|KeysOnly\|IdentityOnly]` | Run the WARP reset utility with UAC elevation. |
| `/warpkit-warp-keys` | Shorthand for `/warpkit-warp-apply KeysOnly`. |
| `/warpkit-warp-identity` | Shorthand for `/warpkit-warp-apply Full`. |
| `/warpkit-warp-restore <id\|last>` | Elevated restore of a backup id, or `last` for the most recent. |
| `/warpkit-warp-restart [Full\|KeysOnly\|IdentityOnly]` | Explicit full reset: close OpenCode → stop engine → purge auth → rotate WARP → verify free usage → relaunch detached. Opens a live progress window and resumes subagents afterwards. |

Reset modes:

- `Full` (default) — close the stack, clear stored auth identity, reset the WARP connection, verify and relaunch.
- `KeysOnly` — keep stored identity and only rotate WARP keys.
- `IdentityOnly` — clear and re-register identity, then rotate keys.

### Quick examples

```text
/warpkit-autoreset on            # full close-reset-reopen on the limit; subagents resume
/warpkit-warp-dry                # preview with no changes and no UAC
/warpkit-warp-restart            # explicit full reset, verify and reopen
/warpkit-warp-restart KeysOnly   # full restart while keeping the stored identity
```

### Keyboard and buttons

| Where | Control | Action |
| --- | --- | --- |
| TUI | `ctrl+w` / command palette "WARP Reset: close, reset, reopen" | `/warpkit-warp-restart` after confirmation |
| TUI | command palette "WARP Reset: dry run" | `/warpkit-warp-dry` |
| TUI | command palette "WARP auto-reset on limit: toggle" | `/warpkit-autoreset` |
| Desktop | titlebar reset button | `/warpkit-warp-restart` after confirmation |
| Desktop | titlebar bolt | Toggle auto-reset (RPC `getAutoReset`/`setAutoReset`) |

Prompt-pack commands and WARP commands are independent: WARP commands never change
pack state. See [WARP Reset](#warp-reset) below for how the reset works and the
`warpkit_reset` tool.

## WARP Reset

Local-only integration of the `warp-reset` utility. It rotates WARP tunnel keys,
clears stored identity on a full reset, rotates the WARP route, verifies free
usage, and can restore a backup. Everything runs through local PowerShell — no
license/key checks, no accounts,
no telemetry or remote control; probes use the documented WARP + free-model
calls below. License values are redacted and never logged.

### How the reset works

The free-usage limit is keyed per egress IP bucket (about `/64` on IPv6 and `/32`
on IPv4), shared across all free models, and resets roughly once a day at
**00:00 UTC (~05:30 IST)**. WARP exits come from one shared pool, so a rotated
exit can still be limited. This describes the **full reset path**, used by
`/warpkit-warp-restart`, the GUI/TUI reset buttons, and automatic reset. The
script therefore:

1. Closes OpenCode and stops the background engine.
2. Clears stored identity (`auth.json`, plus any `warpkit-auth-reset` marker).
3. Probes whether free usage still works (isolated XDG dirs; two FREE answers
   confirm, one LIMITED stops). If free, nothing else changes and OpenCode
   relaunches. With `-ForceRotate` (used by automatic reset and explicit
   restarts) this baseline probe is skipped entirely — only the baseline trace
   IP is read — and rotation proceeds anyway.
4. If limited, rotates the WARP connection (`connect → tunnel rotate-keys →
   disconnect → connect`), waits up to 75 s for a genuinely new exit IP, then
   probes again: the first LIMITED answer ends that route at once, while
   success still requires two FREE answers.
5. Repeats up to 20 rotation attempts, skipping exit ranges remembered as
   limited in `warpkit-bad-ips.json` under the plugin state dir
   (`$XDG_STATE_HOME/opencode` or `~/.local/state/opencode`).
6. Relaunches OpenCode detached on the fresh route; if every exit was limited,
   it still reopens with the proxy env applied so the next reset can rotate.

**How the limit is keyed:** the free-usage quota is shared server-side per
egress IP bucket (about `/64` on IPv6, `/32` on IPv4) across all free models,
so a rotated exit can still be limited. The script keeps drawing new exits
until one answers free. It does not re-register WARP (that would drop your
device identity); if every exit is spent, run it again after the daily quota
boundary.

### The restart flow is hardened against flaky first attempts and crashes:

- A named mutex blocks overlapping runs; an abandoned mutex is retried once.
- The app stack is discovered as a scoped process tree (root = the installed
  `opencode-desktop.exe` plus the detached `opencode-cli serve --service` engine,
  descendants expanded, `powershell.exe`/`pwsh.exe` subtrees excluded), retried
  until the deadline, and swept again after the route change.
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
- Relaunch is verified (fresh `opencode-desktop` PID still alive after a ~2 s
  process settle check) before success.

### Performance and reliability notes

- **No wasted baseline probe on a known limit.** `-ForceRotate` (used by automatic
  reset and full restart) skips the initial usage probe and rotates on the first
  fresh exit; only the baseline trace IP is read.
- **One LIMITED answer ends a bad route.** A route that answers LIMITED is dropped
  immediately instead of burning two more probes. Success still requires two FREE
  answers.
- **Recently limited exits are remembered.** Up to 20 fresh routes are tried on
  the full reset path (8 on the optional manual `-NoClose` path), and exit ranges
  in `warpkit-bad-ips.json` are skipped for 6 hours instead of probed again.
- **Shorter relaunch waits.** The post-relaunch stability loop dropped from 30 s to
  a ~2 s settle check, and the post-restart subagent resume delay dropped from 20 s
  to 10 s. Recent full resets completed in roughly 28–41 s including relaunch.
- **Reliable background engine shutdown.** On OpenCode 2.6.x the detached
  `opencode-cli serve --service` engine is now found and force-stopped along with
  the desktop stack, with retries until the deadline, so a reset no longer stalls
  with `OpenCode stack did not stop`.
- **Auto-reset uses the hardened full path.** It closes OpenCode, rotates and
  verifies the route, relaunches, and resumes subagents afterwards. A persistent
  3-minute cooldown prevents restart loops if the limit persists.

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
Automatic reset uses the same full close-reset-reopen flow; it does not keep the
app open. The desktop buttons post it to the active session
(`POST /api/session/<id>/command`); if no session is active, the RPC fallback
(`runReset`) starts the same full reset. No raw secret values are ever shown in
the UI.

### Auto-reset on limit

Opt-in (off by default): with auto-reset ON, the server's `retry` hook and the
`session.step.failed` fallback watch for free-usage-limit errors and trigger a
**full close-reset-reopen** (`usage-reset.ps1 -Mode Full -ForceRotate` via
`warp-restart-launcher.ps1`). It snapshots the failing session and its children,
marks the plugin-led restart, closes OpenCode and the background engine, rotates
the route up to 20 times (skipping exits remembered in `warpkit-bad-ips.json`
for 6 h), verifies two FREE answers, and relaunches OpenCode detached. After
relaunch, the deferred 10 s pass resumes snapshot entries that OpenCode's own
boot sweep did not already resume.

Auto-reset is throttled by a persistent 3-minute cooldown (`autoResetLast` in
`state.json`), so if the limit is still active after a reset, OpenCode does not
loop restarting. Every decision (triggered, skipped, or failed) is logged to
`%TEMP%\warpkit-auto.log` so you can see why it did or didn't run. If every exit
is limited, wait for the daily reset or run an explicit reset after the boundary.
In-place rotation (`-NoClose`) remains available in `usage-reset.ps1` for manual
use, but auto-reset does not use it: a live engine can keep using its pooled
proxy connections even when a fresh probe sees a free exit.

Turn it on or off with the titlebar bolt, the TUI command palette, or
`/warpkit-autoreset on|off`.

## Subagent survival across WARP resets

### The problem

When the free-usage limit hits while subagents are running, a full close of
OpenCode (explicit manual full reset) kills every child session with the app.
On restart they come back
**stale**: old file paths, work already done re-reported, or dead because their
step settled terminally (`provider.free-limit` is not retried by core's boot
sweep). DB evidence on this machine: 422 child sessions exist; 46 carry
restart/resume phrases in their transcripts with missing file paths; 9 orphaned
inbox steer rows (`state=cancelled`, `wake_on_restart=0`) replay cancelled
commands; 3 subagent jobs stuck `running` while child sessions sit idle. Design
and test history for this feature live in the session
`@session:ses_d7a259f00ffdxFWpF4wSy0sVC2` ("Subagents dying on warp reset").

### What the plugin does

**Full close-reset-reopen (automatic and manual).** On a free-usage-limit error
the plugin snapshots only the failing session and its children (id, parent,
agent, title, last user task) to `subagent-snapshot.json` in the plugin state
dir before closing, then triggers the full reset (`/warpkit-warp-restart` and
the GUI/TUI buttons do the same explicitly). After reopen, a deferred pass
(10 s) re-prompts **only** entries that OpenCode's own boot sweep did not
already resume, carrying each one's original task text ("Pick up from where
you left off"). Entries are consumed once, attempt-capped at 2, and skipped
when core already resumed the session natively (busy after the restart) or a
restart synthetic from this boot is already in its transcript.

### How to use it

1. Turn auto-reset on: `/warpkit-autoreset on`, the titlebar bolt, or the TUI
   palette ("WARP auto-reset on limit: toggle").
2. Just work. When the limit hits, OpenCode closes, WARP resets and verifies a
   fresh route, OpenCode reopens, and the interrupted session/subagents resume.
3. If every exit is limited, the persistent 3-minute cooldown prevents a
   restart loop; wait for the daily reset or run `/warpkit-warp-restart`
   yourself after the boundary.
4. To inspect or clear pending resumes, look at `subagent-snapshot.json` in the
   plugin state dir (`~/.config/opencode/warp-kit/`) and the decisions in
   `%TEMP%\warpkit-auto.log`.

### How to verify

After a limit event, check `%TEMP%\warpkit-auto.log`:

- `retry:provider.free-limit: full close-reset-reopen triggered for …` —
  automatic reset started.
- `restart-resume: re-prompted … (attempt 1)` — a snapshot entry was revived
  after a reset.
- `restart-resume: … resumed natively; dropping` — core already resumed it;
  the plugin correctly skipped it.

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
toggle above: when the user turns it ON, the retry hook may start a full
close-reset-reopen by itself. It is off by default and can be turned off at any
time.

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

This plugin performs no license/key checks, uses no accounts, and has no
telemetry or remote control. The WARP reset path uses local PowerShell and the
documented WARP + free-model probe network calls described above.

## Tests

```sh
npm test
```

Covers store, WARP helpers, rescue/resume, plugin behavior and PowerShell hardening
(71 tests).