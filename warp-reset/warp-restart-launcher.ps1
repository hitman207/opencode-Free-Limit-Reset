param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy,
    [switch] $DryRun
)

$ErrorActionPreference = 'Stop'
$orch = Join-Path -Path $PSScriptRoot -ChildPath 'warp-close-reset-reopen.ps1'
$args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $orch, '-Mode', $Mode)
if ($Proxy) { $args += @('-Proxy', $Proxy) }
if ($DryRun) { $args += '-DryRun' }

# Detached: this returns immediately so the caller can close while the
# orchestrator performs close -> reset -> reopen.
Start-Process -FilePath 'powershell.exe' -ArgumentList $args | Out-Null
Write-Host 'Progress window opened: close OpenCode -> WARP reset -> reopen OpenCode.'
exit 0
