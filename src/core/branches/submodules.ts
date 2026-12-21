/** Reading which submodules a repository has initialised, and the command that fills one in another worktree of it. */

import { isWithin } from '../workspace/paths';

/** What `initialisedSubmodules` and `isPartialClone` read, from a repository's own config file. */
export const submoduleConfigArgs = (file: string): string[] =>
  ['config', '--file', file, '-z', '--get-regexp', '^(submodule\\..+\\.(url|update|active)|remote\\..+\\.promisor)$'];

/** The paths in `.gitmodules`, of the commit or of the file in the folder: git itself reads the file. */
export const submodulePathArgs = (from: 'commit' | 'folder'): string[] =>
  ['config', ...(from === 'commit' ? ['--blob', 'HEAD:.gitmodules'] : ['--file', '.gitmodules']), '-z', '--get-regexp', '^submodule\\..+\\.path$'];

/** `git config -z --get-regexp` as [key, value]; a key without a value is git's `true`. */
function entries(stdout: string): [string, string][] {
  return stdout.split('\0').filter((record) => record !== '').map((record) => {
    const at = record.indexOf('\n');
    return at < 0 ? [record, 'true'] : [record.slice(0, at), record.slice(at + 1)];
  });
}

/** Each `submodule.<name>.<key>` as [name, value], in order; a name may hold dots. */
function named(stdout: string, key: string): [string, string][] {
  return entries(stdout).filter(([full]) => full.startsWith('submodule.') && full.endsWith(`.${key}`))
    .map(([full, value]) => [full.slice('submodule.'.length, -key.length - 1), value]);
}

/**
 * The submodules that the repository's user has initialised, as name and URL: git's own sign of it, a URL in the
 * configuration. One that the user switched off (`active = false`, `update = none`) is not in it, and neither is a name
 * that leads out of `modules/`, which git itself refuses.
 */
export function initialisedSubmodules(config: string): Map<string, string> {
  const active = new Map(named(config, 'active'));
  const update = new Map(named(config, 'update'));
  return new Map([...new Map(named(config, 'url'))].filter(([name]) => !/^(false|no|off|0|)$/i.test(active.get(name) ?? 'true')
    && update.get(name) !== 'none' && !/(^|[/\\])\.\.([/\\]|$)/.test(name)));
}

/**
 * The name of the submodule at each path. A name with two paths, or a path with two names, is left out: git decides by
 * the order of the lines, and a name other than the one read here can make git clone from the URL in the commit.
 */
export function submoduleNames(gitmodules: string): Map<string, string> {
  const all = named(gitmodules, 'path');
  const once = (at: 0 | 1, value: string) => all.filter((each) => each[at] === value).length === 1;
  return new Map(all.filter(([name, path]) => once(0, name) && once(1, path)).map(([name, path]) => [path, name]));
}

/** Whether objects of the repository can be missing, so that a clone must not count on them. */
export const isPartialClone = (config: string): boolean => entries(config).some(([key]) => key.startsWith('remote.'));

/** The submodules of a checkout with the commit that each stands at; not those that a sparse checkout leaves out. */
export function gitlinks(stdout: string): { path: string; commit: string }[] {
  return stdout.split('\0').map((record) => /^[^S] 160000 ([0-9a-f]+) 0\t([^]+)$/.exec(record)).filter((match) => match !== null)
    .map((match) => ({ path: match[2]!, commit: match[1]! }));
}

/**
 * Fills one submodule at the commit its parent records. `--checkout` goes before any `update` that a configuration
 * names, so no `!command` runs. No `--init`: it would take the URL from the commit. The objects of `reference` are copied
 * (`--dissociate`), never shared, so the deletion of either folder leaves the other one whole.
 */
export function fillSubmoduleArgs(path: string, reference?: string, again = false): string[] {
  return ['submodule', 'update', '--checkout', ...(again ? ['--force'] : []), ...(reference === undefined ? [] : ['--dissociate', '--reference', reference]), '--', path];
}

/**
 * Whether `gitDir` is the record of a linked worktree of the repository at `commonDir`: the only place that a fill may
 * delete a repository in. The repository itself, and any other one, is not.
 */
export function isWorktreeRecord(commonDir: string, gitDir: string): boolean {
  const records = `${commonDir.replace(/[\\/]+$/, '')}/worktrees`;
  return isWithin(records, gitDir) && !isWithin(gitDir, records);
}
