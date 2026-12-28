/** Reading which submodules a repository has initialised, and the command that fills one in another worktree of it. */

import { redactUrls } from '../git/redact';
import { visibleOnOneLine } from '../review/view';
import { isWithin } from '../workspace/paths';

/** What `initialisedSubmodules` and `isPartialClone` read, from a repository's own config file. */
export const submoduleConfigArgs = (file: string): string[] =>
  ['config', '--file', file, '-z', '--get-regexp', '^(submodule\\..+\\.(url|update|active)|remote\\..+\\.promisor)$'];

/** Where `git config` reads `.gitmodules`: in the commit `rev`, or the file in the folder, which git itself reads. */
const gitmodulesOf = (rev: string | null): string[] => (rev === null ? ['--file', '.gitmodules'] : ['--blob', `${rev}:.gitmodules`]);

/** The paths in `.gitmodules`, or the paths and the addresses. */
export const submodulePathArgs = (rev: string | null, keys: 'path' | 'path|url' = 'path'): string[] =>
  ['config', ...gitmodulesOf(rev), '-z', '--get-regexp', `^submodule\\..+\\.(${keys})$`];

/** What the address of a submodule depends on in the configuration. */
export const submoduleSourceArgs = ['config', '-z', '--get-regexp', '^((submodule|remote)\\..+\\.url|branch\\..+\\.remote)$'];

/** `git config -z --get-regexp` as [key, value]; a key without a value is git's `true`. */
export function entries(stdout: string): [string, string][] {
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

/**
 * The address that `git submodule init` makes from the `url` of `.gitmodules`: one that starts with `./` or `../` is relative
 * to `base`, the address of the repository's own remote. Null when git refuses it, or would take it for an option.
 */
export function submoduleAddress(url: string, base: string): string | null {
  if (url === '' || url.startsWith('-')) return null;
  if (!/^\.\.?\//.test(url)) return url;
  let from = base.replace(/\/$/, '');
  // Only a path that is relative itself cannot lose its last part.
  const relative = !from.startsWith('/') && !from.includes(':');
  if (relative && !/^\.\.?\//.test(from)) from = `./${from}`;
  let rest = url;
  let joint = '/';
  for (let step = /^\.\.?\//.exec(rest); step; step = /^\.\.?\//.exec(rest)) {
    rest = rest.slice(step[0].length);
    if (step[0] === './') continue;
    const cut = from.lastIndexOf('/');
    const colon = from.lastIndexOf(':');
    if (cut >= 0) from = from.slice(0, cut);
    else if (colon >= 0) [from, joint] = [from.slice(0, colon), ':'];
    else if (relative || from === '.') return null;
    else from = '.';
  }
  return `${from}${joint}${rest}`.replace(/\/$/, '').replace(/^\.\//, '');
}

/** A name, or an IPv6 address in brackets. One with a single `:` is not an address: ssh gets `[a:22]` as the host `a` and a port. */
const HOST = String.raw`([A-Za-z0-9][A-Za-z0-9._-]*|\[[0-9A-Fa-f]*:[0-9A-Fa-f]*:[0-9A-Fa-f:.]*\])`;
/**
 * The forms of a URL in which every program finds the same host: at most one `@`, a port of digits, and then a `/` or the end.
 * git gives ssh the user with `%40` as `@`, and ssh takes the host after the last one. Another `%` can end the host for git.
 * After a user with a `:`, git leaves the port of a name in what ssh reads as the host.
 */
const URL_HOST = new RegExp(String.raw`^(?:https?://(?:[^@/?#\\\s]*@)?|(?:ssh|git\+ssh|ssh\+git)://(?![^@/]*:[^@/]*@[^:/[]*:)(?:(?:[^@/?#%\\\s]|%40)*@)?|git://)${HOST}(?::(\d*))?(?:/|$)`);
/** `user@host:path`, with no other `@`, because git ends the host at the first `:`. */
const SCP_HOST = new RegExp(String.raw`^(?:[^@:/?#%\\\s[\]]*@)?${HOST}:[^:@][^@]*$`);
/** `user@host:path` with an `@` in the path, such as `@scope/r` or `o/a@b`, that nobody can read as the end of a password. */
const SCP_USER_HOST = new RegExp(String.raw`^[^@:/?#%\\\s[\]]+@${HOST}:(?:@[^.:@/]+|[^:@/]*)/[^:]*$`);

/**
 * The host that git connects to for `address`: '' for a folder of this computer, and null for a form that a person, git and
 * the program behind it can read as different hosts.
 */
export function hostOf(address: string): string | null {
  if (/\p{Cc}/u.test(address)) return null;
  const colon = address.indexOf(':');
  const slash = address.indexOf('/');
  if (colon < 0 || (slash >= 0 && slash < colon) || address.startsWith('file:///')) return '';
  const url = /^[^/]*:\/\//.test(address);
  const [, host, port] = (url ? URL_HOST.exec(address) : SCP_HOST.exec(address) ?? SCP_USER_HOST.exec(address)) ?? [];
  // git takes a larger number as a part of the host.
  if (host === undefined || Number(port ?? 0) > 65535) return null;
  // git looks for `@[` in all of the decoded address, the path too, and takes the host from there.
  if (/[[\]]|%5[bd]/i.test(host.startsWith('[') ? address.replace(host, '') : address)) return null;
  // `https:/host/path` is a path on the host `https`.
  return !url && /^(https?|ssh|git|ftps?|file)$/i.test(host) ? null : host;
}

/** `address` for a question: on one line, with the password hidden and with the host that git connects to; null when that is not certain. */
export function shownAddress(address: string): string | null {
  const host = hostOf(address);
  const shown = visibleOnOneLine(redactUrls(address));
  // The redaction takes too much rather than too little, so it can also change a host.
  return host === null || hostOf(shown) !== host ? null : shown;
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
  const records = `${commonDir.replace(/(?<![\\/])[\\/]+$/, '')}/worktrees`;
  return isWithin(records, gitDir) && !isWithin(gitDir, records);
}
