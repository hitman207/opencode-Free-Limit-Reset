param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy,
    [switch] $DryRun
)

$ErrorActionPreference = 'Stop'
$reset = Join-Path -Path $PSScriptRoot -ChildPath 'usage-reset.ps1'
$args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $reset + '"'), '-Mode', $Mode)

# A visible console so every progress line is readable while it runs.
Start-Process -FilePath 'powershell.exe' -ArgumentList $args | Out-Null
Write-Host 'Progress window opened: close FocusCode -> clear auth -> rotate proxy route -> reopen FocusCode.'
exit 0
