// Local WARP reset helper. Runs the PowerShell scripts shipped in warp-reset/
// via powershell.exe; never throws on a bad exit or missing script, returns
// { ok, text } with license values and proxy userinfo redacted.

import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PLUGIN_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RESET_SCRIPT = path.join(PLUGIN_ROOT, 'warp-reset', 'warp-reset.ps1');
const APPLY_SCRIPT = path.join(PLUGIN_ROOT, 'warp-reset', 'warp-reset-apply.ps1');
const REOPEN_SCRIPT = path.join(PLUGIN_ROOT, 'warp-reset', 'warp-reset-and-reopen.ps1');
const RESTART_LAUNCHER = path.join(PLUGIN_ROOT, 'warp-reset', 'warp-restart-launcher.ps1');
const USAGE_SCRIPT = path.join(PLUGIN_ROOT, 'warp-reset', 'usage-reset.ps1');

const MODES = new Set(['Full', 'KeysOnly', 'IdentityOnly']);
const MAX_OUTPUT = 20000;
const TIMEOUT = 960000;

const errMsg = (e) => (e && e.message ? e.message : String(e));

function redact(text) {
  const cleaned = String(text == null ? '' : text)
    .split(/\r?\n/)
    .map((line) => {
      if (/License:/i.test(line)) return '[redacted: License]';
      // Bound the scheme run so a long plain line cannot backtrack quadratically.
      return line.replace(/([a-z][a-z0-9+.-]{0,31}:\/\/)[^/@\s]+@/gi, '$1[redacted]@');
    })
    .join('\n');
  return cleaned.length > MAX_OUTPUT
    ? cleaned.slice(0, MAX_OUTPUT) + '\n[truncated]'
    : cleaned;
}

function logAuto(line) {
  try {
    appendFileSync(path.join(tmpdir(), 'warpkit-auto.log'), new Date().toISOString() + ' ' + line + '\n');
  } catch (_) {}
}

// On timeout kill the whole Windows process tree; fall back to child.kill()
// when taskkill cannot be spawned or reports failure.
function killTree(child) {
  if (!child) return;
  const fallback = () => {
    try { child.kill(); } catch (_) {}
  };
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', fallback);
      killer.on('close', (code) => {
        if (code !== 0) fallback();
      });
      if (typeof killer.unref === 'function') killer.unref();
      return;
    } catch (_) {}
  }
  fallback();
}

function runPowerShell(extraArgs, { timeoutMs = TIMEOUT, timeoutLabel = 'command' } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...extraArgs],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      );
    } catch (e) {
      resolve({ ok: false, text: redact(`warpkit: ${errMsg(e)}`) });
      return;
    }
    let out = '';
    let settled = false;
    let drainTimer = null;
    const finish = (ok, text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (drainTimer) clearTimeout(drainTimer);
      resolve({ ok, text: redact(text) });
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish(false, out + `\nwarpkit: ${timeoutLabel} timed out`);
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    const collect = (chunk) => {
      if (settled) return;
      out += String(chunk);
      if (out.length > MAX_OUTPUT * 4) {
        const tail = out.slice(-MAX_OUTPUT * 4);
        const nl = tail.indexOf('\n');
        // Drop the possibly-cut first line so redaction still sees full lines.
        out = nl >= 0 ? tail.slice(nl + 1) : '';
      }
    };
    if (child.stdout && typeof child.stdout.on === 'function') child.stdout.on('data', collect);
    if (child.stderr && typeof child.stderr.on === 'function') child.stderr.on('data', collect);
    child.on('error', (e) => finish(false, out + '\n' + errMsg(e)));
    // A grandchild can hold stdio open after the shell itself exits; don't
    // wait for 'close' forever once 'exit' reports the command's status.
    if (typeof child.on === 'function') {
      child.on('exit', (code) => {
        if (settled || drainTimer) return;
        drainTimer = setTimeout(() => {
          try { child.stdout?.destroy?.(); } catch (_) {}
          try { child.stderr?.destroy?.(); } catch (_) {}
          finish(code === 0, out);
        }, 500);
        if (drainTimer && typeof drainTimer.unref === 'function') drainTimer.unref();
      });
    }
    child.on('close', (code) => finish(code === 0, out));
  });
}

// Allowlisted args: only known switches and validated values reach PowerShell.
function modeArg(value) {
  const mode = value == null || value === '' ? 'Full' : String(value);
  if (!MODES.has(mode)) throw new TypeError(`invalid WARP mode: ${mode}`);
  return mode;
}

function proxyArgs(value) {
  if (value == null || value === '') return [];
  const proxy = String(value);
  if (!/^(?:[a-z][a-z0-9+.-]*:\/\/)?[^\s"'&|<>;]+$/i.test(proxy)) {
    throw new TypeError('invalid WARP proxy');
  }
  return ['-Proxy', proxy];
}

function restoreArg(value) {
  const id = value == null || value === '' ? 'last' : String(value);
  if (!/^(?:last|[A-Za-z0-9][A-Za-z0-9_-]*)$/i.test(id)) {
    throw new TypeError('invalid WARP restore id');
  }
  return ['-RestoreId', id];
}

function guarded(fn) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      return { ok: false, text: `warpkit: ${errMsg(e)}` };
    }
  };
}

export function warpStatus() {
  const command = [
    "$ErrorActionPreference = 'Continue'",
    "Write-Host '--- warp-cli status ---'",
    '& warp-cli.exe status 2>&1',
    "Write-Host '--- warp-cli registration show ---'",
    '& warp-cli.exe registration show 2>&1',
    "Write-Host '--- service state ---'",
    'Get-Service -Name CloudflareWARP -ErrorAction SilentlyContinue | Select-Object Name, Status | Format-List | Out-String',
    'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
  ].join('; ');
  return runPowerShell(['-Command', command]);
}

export const warpDry = guarded((opts = {}) =>
  runPowerShell([
    '-File', RESET_SCRIPT,
    '-DryRun', '-Mode', modeArg(opts.mode),
    ...proxyArgs(opts.proxy),
  ]),
);

export const warpApply = guarded((opts = {}) =>
  runPowerShell([
    '-File', APPLY_SCRIPT,
    '-Mode', modeArg(opts.mode),
    ...proxyArgs(opts.proxy),
  ]),
);

export const warpRestore = guarded((opts = {}) =>
  runPowerShell(['-File', APPLY_SCRIPT, ...restoreArg(opts.restoreId)]),
);

export const warpRestart = guarded((opts = {}) =>
  runPowerShell([
    '-File', RESTART_LAUNCHER,
    '-Mode', modeArg(opts.mode),
    ...proxyArgs(opts.proxy),
  ]),
);

// Exact sequence: close OpenCode -> elevated WARP reset -> reopen OpenCode.
export const warpCloseResetReopen = warpRestart;

// In-place rotation: rotate WARP keys/route WITHOUT closing OpenCode, so
// running (child) sessions keep their process. Resolves { ok, text }; ok is
// true only when the script verified free usage again.
export function rotateInPlace(mode = 'KeysOnly', { timeoutMs = 420000 } = {}) {
  try {
    return runPowerShell(
      [
        '-File', USAGE_SCRIPT,
        '-Mode', modeArg(mode),
        '-NoClose',
        '-ForceRotate',
      ],
      { timeoutMs, timeoutLabel: 'in-place rotation' },
    );
  } catch (e) {
    return Promise.resolve({ ok: false, text: `warpkit: ${errMsg(e)}` });
  }
}

// Fire-and-forget restart launcher for the auto-reset hook. Detached + ignored
// stdio + unref so it survives the OpenCode process it is about to close.
export function spawnAutoReset(mode = 'Full') {
  const modeValue = modeArg(mode);
  const psArgs = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', RESTART_LAUNCHER,
    '-Mode', modeValue,
    // The limit error is proof enough: rotate even if a quick probe says free.
    '-ForceRotate',
  ];
  // cmd start detaches the launcher from the server console; spawning
  // powershell.exe directly could die with the parent and left no trace.
  try {
    const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', 'powershell.exe', ...psArgs], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', (e) => logAuto(`spawnAutoReset failed: ${errMsg(e)}`));
    child.unref();
    return { ok: true, text: 'auto-reset triggered' };
  } catch (e) {
    logAuto(`spawnAutoReset failed: ${errMsg(e)}`);
    return { ok: false, text: `warpkit: ${errMsg(e)}` };
  }
}
