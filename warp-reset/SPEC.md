# WARP Reset — shared build contract

Goal: Windows CLI that performs the literal four-part ticket — rotate WARP tunnel keys, wipe `auth.json`, kill WARP processes, relaunch behind a proxy — with backup, dry-run default, and rollback. Language: PowerShell 5.1 compatible (also works in pwsh 7). No third-party modules.

Root: `E:\Ai\projects\warp-reset\`

## Files and owners (do not edit files outside your assignment)
- `lib/WarpReset.psm1` — all implementation functions, exports via `Export-ModuleMember`.
- `warp-reset.ps1` — thin CLI entry: param block, builds `$Config`, calls module functions in order, handles exit codes.
- `README.md` + `tests/smoke.tests.ps1` — docs and isolated smoke tests.

## Config hashtable (built by entry script, passed to every function)
```
Apply          [bool]        false by default; true only with -Apply
Mode           [string]      Full | KeysOnly | IdentityOnly
Proxy          [string]      proxy URL, default $env:HTTPS_PROXY then http://127.0.0.1:40000
InstallRoot    [string]      default C:\Program Files\Cloudflare\Cloudflare WARP
ConfigRoot     [string]      default C:\ProgramData\Cloudflare
StateRoot      [string]      default C:\ProgramData\WarpReset
ServiceName    [string]      default CloudflareWARP
Procs          [string[]]    Cloudflare WARP, warp-svc, warp-dex, warp-diag, warp-updater
SetSystemProxy [bool]        opt-in WinHTTP change; default false
Quiet          [bool]        optional
```
All paths must be overridable so tests can point at temp dirs. Never hardcode secrets.

## Module function contract (`lib/WarpReset.psm1`)
Every mutating function checks `$Config.Apply`; when false it logs `WOULD ...` and returns without side effects.

- `Write-WarpLog -Config -Level INFO|WARN|ERROR -Step -Message` — console + `$StateRoot\logs\warp-reset-<ts>.log`; redact proxy userinfo and `license` values.
- `Test-WarpPreflight -Config` — read-only: locate `warp-cli.exe` under InstallRoot/PATH, service via `Get-Service`, check ConfigRoot/StateRoot writable, parse `-Proxy` URL; admin check WARN only when `-Apply` false, THROW when true and not admin. Return `$true` or throw.
- `New-WarpBackup -Config` — create `$StateRoot\backups\<yyyyMMdd-HHmmss>-<8hex>\`; copy `conf.json`, `settings.json`, any `auth.json` found under ConfigRoot (redacted manifest only); record `sc query`, `sc qc`, `netsh winhttp show proxy`; write `manifest.json` with version/id/created/status `in_progress`, file SHA-256s, service start type and running flag. Return backup object. Never store raw secret values in console/log; files may contain them but backup dir ACL is Admins+SYSTEM.
- `Invoke-WarpStep -Config -Name -Real <scriptblock> -Dry <scriptblock>` — if Apply run Real else Dry; log before/after; on Real failure log ERROR and rethrow.
- `Stop-WarpStack -Config` — `warp-cli disconnect`, `Stop-Service $ServiceName`, `Stop-Process` for each `Procs`, bounded wait, verify none alive.
- `Wipe-WarpAuth -Config` — find `auth.json` anywhere under ConfigRoot and legacy `%ProgramData%\Cloudflare\WARP`, delete those files; in Full/IdentityOnly also delete `conf.json` (the real registration store). In KeysOnly do not delete conf.json. Return array of deleted/intended paths.
- `Reset-WarpIdentity -Config` — Full/IdentityOnly: `warp-cli registration delete` (best effort), `warp-cli registration new --accept-tos` (non-interactive consumer), verify via `warp-cli registration show`; Full/KeysOnly/IdentityOnly: `warp-cli tunnel rotate-keys` (when conf.json was wiped, this runs after re-registration). All via `Invoke-WarpStep`.
- `Set-WarpProxy -Config` — parse host/port/userinfo from Proxy URL; `warp-cli proxy port <port>`, `warp-cli mode proxy`; set `$env:HTTP_PROXY/$env:HTTPS_PROXY/$env:NO_PROXY` for launched process; if SetSystemProxy then `netsh winhttp set proxy host:port`; never log credentials.
- `Start-WarpStack -Config` — `Start-Service $ServiceName`; launch `$InstallRoot\Cloudflare WARP.exe` with proxy env inherited; `warp-cli connect --accept-tos`.
- `Verify-WarpReset -Config -Backup` — service running, WARP process alive, `warp-cli status`, `warp-cli registration show`, proxy effective, and registration/key material differs from backup hash; exit $true/$false without throwing on checks.
- `Restore-WarpBackup -Config -Backup` — stop service, restore copied files by hash, restore WinHTTP proxy and service start type, start service only if backup says it was running; log each step; never delete backup.

## CLI (`warp-reset.ps1`)
Params: `[switch]$Apply`, `[switch]$DryRun` (default when no Apply), `[ValidateSet('Full','KeysOnly','IdentityOnly')][string]$Mode='Full'`, `[string]$Proxy`, `[string]$InstallRoot`, `[string]$ConfigRoot`, `[string]$StateRoot`, `[switch]$SetSystemProxy`, `[switch]$Quiet`.

Order: preflight → backup → stop → wipe → identity/keys → proxy → start → verify. On any failure: `Restore-WarpBackup`, exit 1. Rollback failure exit 3. Preflight abort exit 2. Success exit 0. Print the backup path at the end.

## Tests (`tests/smoke.tests.ps1`)
Pure smoke, no real WARP mutation: dot-source module with temp ConfigRoot/StateRoot, fake InstallRoot, `Apply=$false`, assert: default dry-run creates no files, `Wipe-WarpAuth` reports targets without deleting, config parsing accepts `http://user:pass@127.0.0.1:40000` and redacts password in logs, `Verify-WarpReset` returns false on missing service, `Invoke-WarpStep` calls Dry block. Use `finally` cleanup.

## Hard rules
No `fetch`/network beyond local proxy validation. No secret values in console/log/manifest fields (SHA-256 only). No auto-delete of backups. No mutation on default invocation. Read-only until `-Apply`.
