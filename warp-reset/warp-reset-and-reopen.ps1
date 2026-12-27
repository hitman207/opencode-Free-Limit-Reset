param(
    [ValidateSet('Full', 'KeysOnly', 'IdentityOnly')]
    [string] $Mode = 'Full',
    [string] $Proxy,
    [string] $OpenCodeExe = ''
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path ([System.IO.Path]::GetTempPath()) ('warpkit-reopen-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.log')

if (-not $OpenCodeExe) {
    $localAppData = $env:LOCALAPPDATA
    if (-not $localAppData) { $localAppData = Join-Path $env:USERPROFILE 'AppData\Local' }
    $roamingAppData = $env:APPDATA
    if (-not $roamingAppData) { $roamingAppData = Join-Path $env:USERPROFILE 'AppData\Roaming' }
    foreach ($name in @('opencode-desktop.exe', 'opencode-cli.exe')) {
        try {
            $found = @(Get-CimInstance Win32_Process -Filter ("Name='" + $name + "'") -ErrorAction SilentlyContinue |
                Sort-Object CreationDate -Descending | Select-Object -First 1)
            if ($found -and $found.ExecutablePath -and (Test-Path -LiteralPath ([string]$found.ExecutablePath) -PathType Leaf)) {
                $OpenCodeExe = [string]$found.ExecutablePath
                break
            }
        } catch {}
    }
    if (-not $OpenCodeExe) {
        $candidates = @(
            (Join-Path $localAppData 'Programs\ai.opencode.desktop\opencode-desktop.exe'),
            (Join-Path $localAppData 'Programs\ai.opencode.desktop\opencode-cli.exe')
        )
        foreach ($cliRoot in @(
            (Join-Path $roamingAppData 'rune-opencode.stable\cli'),
            (Join-Path $roamingAppData 'ai.opencode.desktop\cli')
        )) {
            if (Test-Path -LiteralPath $cliRoot -PathType Container) {
                $candidates += @(Get-ChildItem -LiteralPath $cliRoot -Recurse -Filter 'opencode-cli.exe' -ErrorAction SilentlyContinue |
                    Sort-Object LastWriteTime -Descending | ForEach-Object { $_.FullName })
            }
        }
        foreach ($c in $candidates) {
            if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { $OpenCodeExe = $c; break }
        }
        if (-not $OpenCodeExe) {
            $OpenCodeExe = Join-Path $localAppData 'Programs\ai.opencode.desktop\opencode-desktop.exe'
        }
    }
}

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
