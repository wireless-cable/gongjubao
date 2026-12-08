/**
 * testiso: the environment every VS Code test host runs in, so git inside it never reads, writes or
 * schedules anything of the developer's (REQ-TST-021).
 *
 * Measured on a developer machine without it: tier 3's git read `~/.gitconfig`
 * (`pull.rebase=true`, `rebase.autostash=true`, `commit.gpgsign=true`), and tier 2's git had the
 * tracked fixture as its global config, so a `git config --global` in a test or a product path
 * (Scalar register, `git maintenance start`) wrote into the repository's own file.
 *
 * HOME stays the developer's: VS Code, Chromium and the reference-repository cache
 * (`XDG_CACHE_HOME`, `tools/test-workspaces.mjs`) live under it. With `GIT_CONFIG_GLOBAL` set, git
 * reads neither `~/.gitconfig` nor `$XDG_CONFIG_HOME/git/config`; `XDG_CONFIG_HOME` moves the rest of
 * git's per-user files (`git/ignore`, `git/attributes`, `git/credentials`) and the systemd units
 * `git maintenance start` writes. `GIT_TEST_MAINT_SCHEDULER` makes every scheduler git knows `true`,
 * so no run can touch crontab, systemd timers, launchd or the task scheduler. An empty
 * `SSH_AUTH_SOCK` keeps the developer's ssh agent out of reach. Empty `SSH_ASKPASS` and `GIT_ASKPASS` (git
 * ignores an empty one) and `SSH_ASKPASS_REQUIRE=never` keep the developer's askpass from being
 * opened: git asks it for HTTP credentials even with `GIT_TERMINAL_PROMPT=0` (measured: a probe
 * without them opened about 100 fullscreen prompts on the desktop).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

/** The fixed, minimal global config every run starts from. */
export const GIT_CONFIG_FIXTURE = fileURLToPath(new URL('../tests/fixtures/gitconfig', import.meta.url));

/** Every scheduler `git maintenance` knows, each answered by `true`. */
export const FAKE_SCHEDULERS = 'crontab:true,systemctl:true,launchctl:true,schtasks:true';

/**
 * The environment for one test host whose storage is `dir`: a copy of the fixture as the global
 * config (rewritten when a run changed it, so each run starts from the fixture), no system config,
 * XDG_CONFIG_HOME and XDG_DATA_HOME (so the trash) under `dir`, fake schedulers, no ssh agent and no editor.
 */
export function isolatedEnv(dir) {
  const root = resolve(dir);
  const config = join(root, 'gitconfig');
  const xdg = join(root, 'xdg');
  mkdirSync(xdg, { recursive: true });
  // The freedesktop trash ($XDG_DATA_HOME/Trash) that VS Code's move-to-trash uses on Linux: a test's Delete…
  // (E2E-CMT-081) lands here, not in the trash of whoever runs the tests. Beside the repositories under test, on
  // their filesystem, so the move is a rename into this trash rather than a fall-back to the mount's own.
  const data = join(root, 'xdg-data');
  mkdirSync(data, { recursive: true });
  const fixture = readFileSync(GIT_CONFIG_FIXTURE, 'utf8');
  let current = null;
  try { current = readFileSync(config, 'utf8'); } catch { /* first run */ }
  // Written only when it differs: the two halves of `default` load this at the same moment.
  if (current !== fixture) writeFileSync(config, fixture);
  return {
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: '1',
    XDG_CONFIG_HOME: xdg,
    XDG_DATA_HOME: data,
    GIT_TEST_MAINT_SCHEDULER: FAKE_SCHEDULERS,
    SSH_AUTH_SOCK: '',
    SSH_ASKPASS: '',
    GIT_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    // No editor from the caller's shell; every editor git opens fails at once.
    GIT_EDITOR: 'false',
    EDITOR: 'false',
    VISUAL: 'false',
  };
}
