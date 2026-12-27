# WARP Reset

Windows CLI that rotates WARP tunnel keys, wipes stored identity, stops WARP, and relaunches it behind a proxy — with backup, dry-run by default, and rollback.

## Install / run

No installer. Copy the folder and run from PowerShell (use an elevated shell when executing with `-Apply`):

```powershell
cd <path-to-this-warp-reset-folder>
# Dry-run (default): read-only, logs "WOULD ...", changes nothing
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\warp-reset.ps1
# Execute (admin required)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\warp-reset.ps1 -Apply
```

## Plugin session reset (`usage-reset.ps1`)

The OpenCode plugin drives `usage-reset.ps1` for resets that keep the router fresh
without re-registering WARP:

| Parameter | Default | Description |
|---|---|---|
| `-Mode` | `Full` | `Full` closes the stack and clears stored auth; `KeysOnly` keeps identity; `IdentityOnly` clears and re-registers, then rotates keys. |
| `-NoClose` | off | In-place rotation for a live session: keep OpenCode open, skip auth purge until next start, rotate the WARP route. |
| `-ForceRotate` | off | Skip the baseline usage probe (the limit was just hit or a full restart was requested) and rotate immediately. |
| `-DryRun` | off | Print what would happen and exit without changing anything. |
| `-Proxy` | `http://127.0.0.1:40000` | Local WARP proxy URL (used only when WARP is already in proxy mode). |
| `-UseLocalProxy` | off | Opt-in switch to WARP proxy mode; never used by default. |

Automatic reset uses the full path (`-Mode Full -ForceRotate`); `-NoClose` is an
optional manual in-place mode and is not used by the plugin's automatic reset.

Rotation stops on the first `LIMITED` probe and confirms success with two `FREE`
answers. Up to 8 fresh exits are tried with `-NoClose` and up to 20 on a full reset;
recently limited exit ranges are skipped via `warpkit-bad-ips.json` in the plugin
state dir. The full/manual path closes the OpenCode stack (including the detached
`opencode-cli serve --service` engine), clears stored auth, rotates the route,
verifies free usage, and relaunches OpenCode detached.

## Parameters

| Parameter | Default | Description |
|---|---|---|
| `-Apply` | off | Actually perform changes. Without it the run is a dry-run. |
| `-DryRun` | on when `-Apply` is absent | Force dry-run; the opposite of `-Apply`. |
| `-Mode` | `Full` | `Full`, `KeysOnly`, or `IdentityOnly` (see below). |
| `-Proxy` | `$env:HTTPS_PROXY`, else `http://127.0.0.1:40000` | Proxy URL. Credentials in the URL are redacted in all logs. |
| `-InstallRoot` | `C:\Program Files\Cloudflare\Cloudflare WARP` | Location of `warp-cli.exe` and the WARP app. |
| `-ConfigRoot` | `C:\ProgramData\Cloudflare` | Location of `conf.json` / any `auth.json`. |
| `-StateRoot` | `C:\ProgramData\WarpReset` | Location of backups and logs. |
| `-SetSystemProxy` | off | Also set the machine WinHTTP proxy via `netsh winhttp set proxy`. Off by default; only the launched process gets proxy environment variables. |
| `-Quiet` | off | Reduce console output. |

## Modes

- `Full` — stop the stack, delete stored identity (`conf.json` plus any `auth.json`), restart the daemon, clear the old registration via `warp-cli registration delete`, re-register, rotate tunnel keys, apply proxy, relaunch, verify.
- `KeysOnly` — keep identity and `conf.json` intact; only rotate tunnel keys, then apply proxy, restart, verify.
- `IdentityOnly` — delete stored identity and re-register, rotate tunnel keys, apply proxy, restart, verify.

## Operation order

`preflight → backup → stop → wipe → daemon start → identity/keys → proxy → relaunch → verify`

`warp-cli` needs the daemon, so registration, key rotation and proxy commands run after the daemon is back up. `--accept-tos` is passed as a global flag before the subcommand.

Any failure after backup calls `Restore-WarpBackup` automatically.

## Backup and restore

Every run writes a log to `$StateRoot\logs\`. Executing runs create a folder under
`$StateRoot\backups\<yyyyMMdd-HHmmss>-<8hex>\` containing copies of `conf.json`,
`settings.json` and any `auth.json` found, a `manifest.json` (version, id, created,
status, SHA-256 hashes, service start type and running flag), plus `sc query`,
`sc qc` and `netsh winhttp show proxy` output. Raw secret values are never logged or
stored in the manifest; backups are never deleted automatically.

To restore a backup manually:

```powershell
Import-Module .\lib\WarpReset.psm1 -Force -DisableNameChecking
$cfg = @{
    Apply = $true; Mode = 'Full'; Proxy = 'http://127.0.0.1:40000'
    InstallRoot = 'C:\Program Files\Cloudflare\Cloudflare WARP'
    ConfigRoot = 'C:\ProgramData\Cloudflare'; StateRoot = 'C:\ProgramData\WarpReset'
    ServiceName = 'CloudflareWARP'; SetSystemProxy = $false; Quiet = $false
}
$manifest = Get-Content 'C:\ProgramData\WarpReset\backups\<id>\manifest.json' -Raw | ConvertFrom-Json
Restore-WarpBackup -Config $cfg -Backup $manifest
```

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success — verification passed. |
| `1` | Operation failed; automatic restore attempted. |
| `2` | Preflight failed before any change was made. |
| `3` | The failure rollback also failed. |

## Notes

- Current Windows builds have no `auth.json`; the real registration store is `conf.json`.
  When present, `conf.json` is wiped (except in `KeysOnly`), and any `auth.json` found
  under `ConfigRoot` or the legacy `%ProgramData%\Cloudflare\WARP` path is deleted too.
- WARP proxy mode is a **local listener**: `warp-cli mode proxy` puts WARP into proxy
  mode and `warp-cli proxy port <port>` sets the local listening port. The port from
  `-Proxy` drives that listener; credentials in the URL are never written to logs.
