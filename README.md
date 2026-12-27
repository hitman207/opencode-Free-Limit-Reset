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
| `/warpkit-autoreset <on\|off>` | Toggle automatic in-place WARP reset on free-usage limit (separate from `warpkit-auto`; default off). |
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
/warpkit-autoreset on            # rotate in place when the limit hits; OpenCode stays open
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
exit can still be limited. This describes the **full/manual reset path**
(`/warpkit-warp-restart`, also the GUI/TUI reset buttons). The script therefore:

1. Closes OpenCode and stops the background engine.
2. Clears stored identity (`auth.json`, plus any `warpkit-auth-reset` marker).
3. Probes whether free usage still works (isolated XDG dirs; two FREE answers
   confirm, one LIMITED stops). If free, nothing else changes and OpenCode
   relaunches. With `-ForceRotate` (automatic in-place path) this baseline
   probe is skipped entirely — only the baseline trace IP is read — and
   rotation proceeds anyway.
4. If limited, rotates the WARP connection (`connect → tunnel rotate-keys →
   disconnect → connect`), waits up to 75 s for a genuinely new exit IP, then
   probes again: the first LIMITED answer ends that route at once, while
   success still requires two FREE answers.
5. Repeats up to 20 rotation attempts on this full/manual path (the automatic
   in-place path caps at 8), skipping exit ranges remembered as limited in
   `warpkit-bad-ips.json` under the plugin state dir
   (`$XDG_STATE_HOME/opencode` or `~/.local/state/opencode`).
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

### Why 0.3.0 is faster

- **No wasted baseline probe on a known limit.** `-ForceRotate` (used by automatic
  reset and full restart) skips the initial usage probe and rotates on the first
  fresh exit; only the baseline trace IP is read.
- **One LIMITED answer ends a bad route.** A route that answers LIMITED is dropped
  immediately instead of burning two more probes. Success still requires two FREE
  answers.
- **Up to 8 in-place attempts** (up from 3), with recently limited exit ranges
  remembered in `warpkit-bad-ips.json` for 6 hours so they are skipped instead of
  probed again.
- **Shorter relaunch waits.** The post-relaunch stability loop dropped from 30 s to
  a ~2 s settle check, and the post-restart subagent resume delay dropped from 20 s
  to 10 s. Recent full resets completed in roughly 28–41 s including relaunch.
- **Reliable background engine shutdown.** On OpenCode 2.6.x the detached
  `opencode-cli serve --service` engine is now found and force-stopped along with
  the desktop stack, with retries until the deadline, so a reset no longer stalls
  with `OpenCode stack did not stop`.
- **Auto-reset never closes the window.** It rotates in place and flips the retry
  decision, so no restart delay is paid and subagents keep running.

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
Automatic reset never uses this flow and never closes the window.
The desktop buttons post it to the active session (`POST /api/session/<id>/command`);
if no session is active, nothing runs. No raw secret values are ever shown in the UI.

### Auto-reset on limit

Opt-in (off by default): with auto-reset ON, the server's `retry` hook watches
model calls for the free-usage-limit error. Its only move is an **in-place
WARP rotation** (`usage-reset.ps1 -NoClose -ForceRotate -Mode KeysOnly`) that
keeps OpenCode open, then flips the retry decision so the step retries in the
same process. It tries up to 8 rotations, skips the baseline usage probe (only
the baseline trace IP is read), ends a route on the first LIMITED answer, and
requires two FREE answers to confirm success. Known-limited exits are skipped
via `warpkit-bad-ips.json` (6 h persistence), as on the manual path. It never
closes and reopens OpenCode automatically: on failure it leaves
OpenCode open and reports that routes are limited — wait for the daily reset
or run an explicit manual full reset. A `session.step.failed` event fallback
catches anything the retry hook misses, and concurrent parent + child failures
coalesce onto one shared rotation. Every decision (triggered, skipped, or
failed) is logged to `%TEMP%\warpkit-auto.log` so you can see why it did or
didn't run.

Proxy-mode caveat: in-place rotation only affects the live engine when
OpenCode itself inherited the WARP local proxy env (`https_proxy`/`http_proxy`
pointing at `127.0.0.1:<port>` or `localhost:<port>`); otherwise the script
refuses with a failure message instead of falsely claiming success. Tunnel
mode (`warp+dot`) has no such dependency.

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

**In-place rotation (default path, no restart).** On a free-usage-limit error
the plugin rotates WARP **without closing OpenCode**
(`usage-reset.ps1 -NoClose -ForceRotate -Mode KeysOnly`) and flips the retry
decision so the failed step retries in the same process. Parent and children
stay alive; only in-flight calls drop. A `SingleFlight` cap makes concurrent
parent + child failures share one rotation.

**Post-restart resume (explicit manual full resets only).** Automatic reset
never closes OpenCode, so it never triggers this. When you explicitly run a
full reset (`/warpkit-warp-restart` or the GUI/TUI reset buttons), it snapshots
only the failing session's children (id, parent, agent, title, last user task)
to `subagent-snapshot.json` in the plugin state dir before closing. After
reopen, a deferred pass (10 s) re-prompts **only** children that OpenCode's own
boot sweep did not already resume, carrying each one's original task text
("Pick up from where you left off"). Entries are consumed
once, attempt-capped at 2, and skipped when core already resumed the session
natively (busy after the restart) or a restart synthetic from this boot is
already in its transcript.

### How to use it

1. Turn auto-reset on: `/warpkit-autoreset on`, the titlebar bolt, or the TUI
   palette ("WARP auto-reset on limit: toggle").
2. Just work. When the limit hits, the plugin rotates in place and the retry
   hook lets the step continue — subagents keep running.
3. If the limit can't be cleared in place, OpenCode stays open and reports
   that routes are limited — wait for the daily reset, or run
   `/warpkit-warp-restart` yourself; that explicit manual full reset resumes
   the children afterwards (see above). Nothing else to do.
4. To inspect or clear pending resumes, look at `subagent-snapshot.json` in the
   plugin state dir (`~/.config/opencode/warp-kit/`) and the decisions in
   `%TEMP%\warpkit-auto.log`.

### How to verify

After a limit event, check `%TEMP%\warpkit-auto.log`:

- `retry:provider.free-limit: decision flipped to retry for …` — in-place
  rotation worked; subagents survived.
- `restart-resume: re-prompted … (attempt 1)` — an explicit manual full reset
  happened and children were revived (automatic reset never closes OpenCode).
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
toggle above: when the user turns it ON, the retry hook may start an in-place
WARP rotation by itself — never a full restart. It is off by
default and can be turned off at any time.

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
(70 tests).