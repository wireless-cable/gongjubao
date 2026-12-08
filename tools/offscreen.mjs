/**
 * No script of this repository opens VS Code on the desktop.
 *
 * A run from a shell with `DISPLAY=:0` and `WAYLAND_DISPLAY` set opens every label's window on the
 * user's desktop, and once the session locks, Wayland draws no frames and VS Code hangs at its start. `tools/offscreen.sh` runs a command on a private
 * Xvfb display and marks its environment with `GONGJUBAO_OFFSCREEN=1`; a script that opens VS Code
 * either runs inside that, or runs itself again through it.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OFFSCREEN_MARK = 'GONGJUBAO_OFFSCREEN';

/**
 * What a script that opens VS Code does in this environment: `run` here, or `wrap` itself in
 * `tools/offscreen.sh`. Only Linux has Xvfb; GitHub's runners (`CI`) have no desktop and run under
 * `xvfb-run` already.
 */
export function offscreenPlan(env, platform) {
  if (platform !== 'linux') return 'run';
  if (env[OFFSCREEN_MARK] === '1') return 'run';
  if (env.CI === 'true') return 'run';
  return 'wrap';
}

/**
 * Returns when this process is off screen; otherwise runs this same script again under
 * `tools/offscreen.sh` and exits with its status, never reaching the caller's next line.
 */
export function ensureOffscreen() {
  if (offscreenPlan(process.env, process.platform) === 'run') return;
  console.log('offscreen: running again under tools/offscreen.sh, on a private Xvfb display (never the desktop).');
  const result = spawnSync(join(ROOT, 'tools', 'offscreen.sh'), [process.execPath, ...process.argv.slice(1)], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}
