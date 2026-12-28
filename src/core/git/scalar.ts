/**
 * Scalar (REQ-GIT-060…062, WP-5.61): the arguments GongJuBao runs and what it tells the user
 * before it runs them. Pure, so it is tested under plain Node.
 *
 * Measured on git 2.56 in a throwaway HOME with the OS scheduler replaced:
 * - `scalar register` adds `scalar.repo` and `maintenance.repo` to the **global** config, sets
 *   the repository keys below, and enables background maintenance with the OS scheduler
 *   (`systemctl --user enable --now git-maintenance@{hourly,daily,weekly}.timer` and unit files
 *   in ~/.config/systemd/user, or the crontab, launchd, Task Scheduler);
 * - `--no-maintenance` adds `scalar.repo` only and leaves out `maintenance.*` and the scheduler;
 * - `core.fsmonitor=true` makes the next `git status` start git's file-system monitor daemon;
 * - `scalar unregister` removes the global entries only: the repository keys, the daemon and the
 *   scheduled maintenance stay.
 * - `scalar clone` puts the working tree in `<enlistment>/src` (`--no-src`: the enlistment
 *   itself), clones with `--filter=blob:none` and a cone sparse checkout of the top-level files
 *   unless `--full-clone`.
 */

import { withoutEndSlashes } from '../workspace/paths';

/**
 * The repository keys `scalar register --no-maintenance` set on git 2.56, measured.
 *
 * ponytail: the list of one git version; another Scalar may set more or fewer. Upgrade path: read
 * the keys back after the run and report what actually changed.
 */
export const SCALAR_REPOSITORY_KEYS: readonly string[] = [
  'am.keepcr', 'commitgraph.changedpaths', 'commitgraph.generationversion', 'core.autocrlf',
  'core.fsmonitor', 'core.safecrlf', 'core.untrackedcache', 'credential.https://dev.azure.com.usehttppath',
  'feature.experimental', 'feature.manyfiles', 'fetch.showforcedupdates', 'fetch.unpacklimit',
  'fetch.writecommitgraph', 'gc.auto', 'gui.gcwarning', 'index.skiphash', 'index.threads', 'index.version',
  'log.excludedecoration', 'merge.renames', 'merge.stat', 'pack.usebitmaps', 'pack.usepathwalk',
  'receive.autogc', 'status.aheadbehind',
];

/**
 * What `scalar reconfigure` overwrites: on 2.56 only this key. Every other key it sets only where it
 * is missing, so a value the user changed stays (measured: index.threads=false and
 * core.fsmonitor=false kept, a removed index.version and gc.auto set again).
 */
export const SCALAR_RECONFIGURE_OVERWRITES: readonly string[] = ['index.skiphash'];

/** The two more that registering *with* maintenance sets. */
export const SCALAR_MAINTENANCE_KEYS: readonly string[] = ['maintenance.auto', 'maintenance.strategy'];

/** `scalar run`'s tasks (2.56's `scalar run -h`); `all` runs every one, last so it is never the default. */
export const SCALAR_TASKS = ['commit-graph', 'loose-objects', 'pack-files', 'fetch', 'config', 'all'] as const;
export type ScalarTask = (typeof SCALAR_TASKS)[number];

/**
 * The tasks that turn background maintenance on (measured, git 2.56): on a repository registered without it, `config` and `all` add the global
 * `maintenance.repo` and call the OS scheduler (crontab, systemctl enable). `config` also sets the
 * recommended repository keys again. The other four call nothing.
 */
export const SCALAR_SCHEDULING_TASKS: readonly ScalarTask[] = ['config', 'all'];

/** Always explicit, per gongjubao.scalar.backgroundMaintenance: Scalar's own default turns the OS scheduler on. */
export function registerArgs(root: string, maintenance: boolean): string[] {
  return ['register', maintenance ? '--maintenance' : '--no-maintenance', root];
}

export function unregisterArgs(root: string): string[] {
  return ['unregister', root];
}

export function reconfigureArgs(root: string): string[] {
  return ['reconfigure', root];
}

export function runArgs(task: ScalarTask, root: string): string[] {
  return ['run', task, root];
}

export interface CloneOptions {
  url: string;
  enlistment: string;
  maintenance: boolean;
  /** `--full-clone`: no sparse checkout. */
  full: boolean;
  /** `--no-src`: the working tree is the enlistment itself. */
  noSrc: boolean;
  branch?: string;
}

/**
 * A clone URL starting with `-` is refused before anything runs. `--` before it is not enough:
 * scalar's own `git ls-remote --symref <url> HEAD` passes the URL without one, so
 * `--upload-pack=<command>` ran the command (git 2.56).
 */
export function refusedCloneUrl(url: string): boolean {
  return url.startsWith('-');
}

/** `--` before the URL for `scalar clone`'s own parsing; `refusedCloneUrl` is what keeps `-` out. */
export function cloneArgs(options: CloneOptions): string[] {
  return [
    'clone', options.maintenance ? '--maintenance' : '--no-maintenance',
    ...(options.full ? ['--full-clone'] : []),
    ...(options.noSrc ? ['--no-src'] : []),
    ...(options.branch ? ['--branch', options.branch] : []),
    '--', options.url, options.enlistment,
  ];
}

/** Where the clone's working tree is, the folder to open. */
export function clonedWorkingTree(options: Pick<CloneOptions, 'enlistment' | 'noSrc'>, join: (...parts: string[]) => string): string {
  return options.noSrc ? options.enlistment : join(options.enlistment, 'src');
}

/** `scalar` beside the git GongJuBao uses (git 2.56 installs both in one `bin`), else `PATH`'s. */
export function scalarCandidates(gitPath: string, windows: boolean, dirname: (path: string) => string, join: (...parts: string[]) => string): string[] {
  const name = windows ? 'scalar.exe' : 'scalar';
  return gitPath.includes('/') || gitPath.includes('\\') ? [join(dirname(gitPath), name), name] : [name];
}

/** `git config --get-all <key>` output: one path per line; a repository is named by its root. */
export function configuredRoots(output: string): string[] {
  return output.split('\n').map((line) => line.trim()).filter(Boolean);
}

/** Whether `roots` names `root`; on Windows paths compare without case and with either slash. */
export function names(roots: readonly string[], root: string, windows: boolean): boolean {
  const norm = (path: string) => {
    const slashed = windows ? path.replace(/\\/g, '/').toLowerCase() : path;
    return withoutEndSlashes(slashed);
  };
  return roots.some((each) => norm(each) === norm(root));
}
