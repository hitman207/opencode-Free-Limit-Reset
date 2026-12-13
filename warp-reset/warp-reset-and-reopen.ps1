param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy,
    [string] $OpenCodeExe = 'E:\Downloads\build\resources\opencode-cli.exe'
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path ([System.IO.Path]::GetTempPath()) ('focuscode-warp-reopen-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.log')

$args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $here 'warp-reset-apply.ps1'), '-Mode', $Mode)
if ($Proxy) { $args += @('-Proxy', $Proxy) }
& powershell.exe @args *> $log
$code = $LASTEXITCODE

if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log }

if ($code -ne 0) {
    Write-Host "WARP reset failed (exit $code). OpenCode was not relaunched."
    exit $code
}

if (-not (Test-Path -LiteralPath $OpenCodeExe)) {
    Write-Host "WARP reset done. OpenCode exe not found: $OpenCodeExe"
    exit 1
}

Start-Process -FilePath $OpenCodeExe -WorkingDirectory (Split-Path -Parent $OpenCodeExe)
Write-Host "WARP reset done. OpenCode relaunched."
exit 0
