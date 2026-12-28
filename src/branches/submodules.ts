import { lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  entries, fillSubmoduleArgs, gitlinks, hostOf, initialisedSubmodules, isPartialClone, isWorktreeRecord, shownAddress, submoduleAddress, submoduleConfigArgs, submoduleNames, submodulePathArgs, submoduleSourceArgs,
} from '../core/branches/submodules';
import { failed, gitReason } from '../core/git/delimited';
import { message, type Message } from '../core/l10n/message';
import { redact } from '../core/git/redact';
import { isWithin } from '../core/workspace/paths';
import type { GitExecutor } from '../git/executor';

/** A submodule that stayed empty, and why. */
export interface EmptySubmodule { readonly path: string; readonly reason: Message | string }

/** A submodule: its name, and its address when only the commit has one (`configured` is false). */
export interface SubmoduleSource {
  readonly name: string;
  readonly configured: boolean;
  /** What goes into the configuration. */
  readonly address: string;
  /** What git connects to for it, for the question; null when it has a form in which the host is not certain. */
  readonly shown: string | null;
}

/**
 * The submodules at `paths` of the checkout at `at`, or of the one that `next` describes, before it is made: the commit, the
 * branch and the folder. Null for one that `.gitmodules` has no address for, or more than one name for its path.
 */
export async function submoduleSources(
  git: GitExecutor, at: string, paths: readonly string[], next?: { readonly rev: string; readonly branch: string; readonly path: string },
): Promise<Map<string, SubmoduleSource | null>> {
  const sources = new Map<string, SubmoduleSource | null>();
  if (paths.length === 0) return sources;
  const output = async (...args: string[]) => await git.textOrNull(args, { cwd: at }) ?? '';
  const listed = await output(...submodulePathArgs(next?.rev ?? null, 'path|url'));
  const [names, urls] = [submoduleNames(listed), new Map(entries(listed))];
  const config = new Map(entries(await output(...submoduleSourceArgs)));
  const remoteOf = async () => {
    const branch = next?.branch ?? (await output('symbolic-ref', '--quiet', '--short', 'HEAD')).trim();
    const remotes = (await output('remote')).split('\n').filter(Boolean);
    const remote = config.get(`branch.${branch}.remote`) ?? (remotes.length === 1 ? remotes[0]! : 'origin');
    return {
      base: config.get(`remote.${remote}.url`) ?? next?.path ?? await realpath(at),
      // As the clone does, which does not read the configuration of this repository.
      own: (await output('--git-dir=/dev/null', 'config', '-z', '--get', 'clone.defaultRemoteName')).split('\0')[0] || 'origin',
    };
  };
  let remote: Awaited<ReturnType<typeof remoteOf>> | undefined;
  for (const path of paths) {
    const name = names.get(path);
    if (name !== undefined && config.has(`submodule.${name}.url`)) {
      sources.set(path, { name, configured: true, address: '', shown: null });
      continue;
    }
    const url = urls.get(`submodule.${name}.url`);
    const { base, own } = remote ??= await remoteOf();
    const address = name === undefined || url === undefined ? null : submoduleAddress(url, base);
    if (name === undefined || address === null) {
      sources.set(path, null);
      continue;
    }
    // The clone writes the address as the URL of its remote, and connects to the first URL of that remote: one in the user's own
    // configuration comes before it, and `url.<base>.insteadOf` changes it.
    const used = await git.textOrNull(['--git-dir=/dev/null', '-c', `remote.${own}.url=${address}`, 'ls-remote', '--get-url', '--', own], { cwd: at });
    sources.set(path, { name, configured: false, address, shown: used === null || hostOf(address) === null ? null : shownAddress(used.replace(/\r?\n$/, '')) });
  }
  return sources;
}

const there = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/** The submodules of the checkout at `at` that the repository with the git directory `store` has initialised. */
export async function submodulesToFill(git: GitExecutor, at: string, store: string): Promise<{ path: string; commit: string; name: string; url: string; shared: boolean }[]> {
  const links = gitlinks(await git.textOrNull(['ls-files', '-t', '--stage', '-z'], { cwd: at }) ?? '');
  if (links.length === 0) return [];
  const urls = initialisedSubmodules(await git.textOrNull(submoduleConfigArgs(join(store, 'config')), { cwd: at }) ?? '');
  const listed = await git.textOrNull(submodulePathArgs('HEAD'), { cwd: at }) ?? '';
  // git reads the file in the folder. One that says something else (a filter, a hook) can name another submodule.
  if (listed !== await git.textOrNull(submodulePathArgs(null), { cwd: at })) return [];
  const names = submoduleNames(listed);
  return links.flatMap((link) => {
    const name = names.get(link.path);
    const url = name === undefined ? undefined : urls.get(name);
    return name === undefined || url === undefined ? [] : [{ ...link, name, url, shared: [...names.values()].some((each) => each.startsWith(`${name}/`)) }];
  });
}

/** Fills the submodules of the new linked worktree at `at` of the repository whose git directories are `stores`; see `fillIn`. */
export async function fillSubmodules(
  git: GitExecutor, at: string, stores: readonly string[], signal: AbortSignal, say: (path: string) => void,
): Promise<EmptySubmodule[]> {
  const own = await gitDirOf(git, at);
  const common = await realpath(stores.at(-1)!).catch(() => '');
  if (common !== '' && isWorktreeRecord(common, own)) return fillIn(git, at, own, stores, signal, say, '');
  return (await submodulesToFill(git, at, stores.at(-1)!)).map(({ path }) => ({ path, reason: message('git did not check it out') }));
}

/**
 * Fills the submodules of the new checkout at `at`, nested ones too, each at the commit its parent records, and answers
 * with those that stayed empty. Only submodules that the user initialised, with the URL that the user's own repository
 * has for them: `stores` are the git directories to find that repository in, the one with the configuration last.
 *
 * `own` is the git directory of `at`, read once. Asked again after somebody deleted the folder, git would walk up and
 * answer with a repository around it, whose own submodules then would be written or deleted.
 */
async function fillIn(
  git: GitExecutor, at: string, own: string, stores: readonly string[], signal: AbortSignal, say: (path: string) => void, under: string,
): Promise<EmptySubmodule[]> {
  const empty: EmptySubmodule[] = [];
  const env = { GIT_CEILING_DIRECTORIES: dirname(await realpath(at).catch(() => at)) };
  for (const { path, commit, name, url, shared } of await submodulesToFill(git, at, stores.at(-1)!)) {
    const shown = `${under}${path}`;
    const folder = join(at, path);
    const fail = (reason: Message | string) => void empty.push({ path: shown, reason });
    if (signal.aborted) { fail(message('cancelled')); continue; }
    const blocked = await inTheWay(at, path);
    if (blocked !== null) { fail(blocked); continue; }
    say(shown);
    if (under !== '') {
      // A worktree shares its repository's configuration. A submodule's new repository has its own, with no URL in it yet.
      const set = await git.run(['config', '--file', join(own, 'config'), '--', `submodule.${name}.url`, url], { cwd: at, intent: 'mutate', signal });
      if (set.exitCode !== 0) { fail(set.cancelled || signal.aborted ? message('cancelled') : redact(gitReason(set))); continue; }
    }
    let store: string | undefined;
    for (const each of stores) if (store === undefined && await there(join(each, 'modules', name, 'config'))) store = join(each, 'modules', name);
    // git refuses a shallow repository as a reference, and a partial one can lack what the clone then leaves out.
    const whole = store !== undefined && !(await there(join(store, 'shallow')))
      && !isPartialClone(await git.textOrNull(submoduleConfigArgs(join(store, 'config')), { cwd: at }) ?? '');
    const update = (again: boolean) => git.run(fillSubmoduleArgs(path, whole ? store : undefined, again), { cwd: at, intent: 'mutate', signal, env });
    let result = await update(false);
    // A checkout that stopped half way leaves missing files, which only a forced one writes again.
    if (failed(result) && !signal.aborted && await there(join(folder, '.git'))) result = await update(true);
    const inner = result.exitCode === 0 ? await filled(git, at, own, folder, commit, url) : null;
    const reason = result.exitCode !== 0 ? (result.cancelled || signal.aborted ? message('cancelled') : redact(gitReason(result)))
      : inner !== null ? null : message('git did not check it out');
    if (reason !== null || inner === null) {
      fail(reason ?? '');
      await emptyAgain(at, folder, shared ? null : join(own, 'modules', name));
      continue;
    }
    if (store !== undefined) empty.push(...await fillIn(git, folder, inner, [store], signal, say, `${shown}/`));
  }
  return empty;
}

/** Why the submodule at `path` must not be filled: a symbolic link on the way, or something in its folder; null when it can be. */
export async function inTheWay(at: string, path: string): Promise<Message | null> {
  for (let each = path; each !== '.' && each !== ''; each = dirname(each)) {
    if (await lstat(join(at, each)).then((found) => found.isSymbolicLink(), () => false)) return message('{0} is a symbolic link', each);
  }
  return (await readdir(join(at, path)).catch(() => [])).length === 0 ? null : message('its folder is not empty');
}

/**
 * Takes away what a failed fill left of a submodule: its missing files would count as changes, and nothing could delete
 * the worktree. Only for a folder that `inTheWay` found empty in this run. `made` is the repository made for it; null when
 * another submodule's name starts with this one's and a slash, because its repository is inside the same folder.
 */
async function emptyAgain(at: string, folder: string, made: string | null): Promise<void> {
  if (made !== null) await rm(made, { recursive: true, force: true });
  // Nothing comes back when somebody deleted the whole checkout meanwhile.
  if (!(await there(join(at, '.git')))) return;
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
}

const gitDirOf = async (git: GitExecutor, cwd: string): Promise<string> =>
  realpath((await git.textOrNull(['rev-parse', '--absolute-git-dir'], { cwd }))?.trim() ?? '').catch(() => '');

/**
 * The git directory of `folder` when it is a submodule of the checkout at `at`: its repository is inside that checkout's `own`, it came from
 * `url`, and it stands at `commit`; else null.
 */
async function filled(git: GitExecutor, at: string, own: string, folder: string, commit: string, url: string): Promise<string | null> {
  if (!(await there(join(folder, '.git')))) return null;
  const inner = await gitDirOf(git, folder);
  if (!isWithin(join(own, 'modules'), inner)) return null;
  const origins = await git.textOrNull(['config', '--local', '-z', '--get-regexp', '^remote\\..+\\.url$'], { cwd: folder }) ?? '';
  const origin = /^[^\n]+\n([^\0]+)\0$/.exec(origins)?.[1];
  return origin !== undefined && isClonedFrom(origin, url, await realpath(at).catch(() => at))
    && (await git.textOrNull(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: folder }))?.trim() === commit ? inner : null;
}

/** Whether a clone's `origin` is the configured `url`: git joins one that starts with `./` or `../` to the checkout at `at`. */
export const isClonedFrom = (origin: string, url: string, at: string): boolean =>
  origin === url || (/^\.\.?[\\/]/.test(url) && resolve(origin) === resolve(at, url));

/**
 * Whether everything that changed in the checkout at `at` is what an interrupted checkout leaves: an empty index, with
 * each file deleted in it or written already, or only submodules of which that is true. Any other change can be the user's.
 */
export async function isInterrupted(git: GitExecutor, at: string): Promise<boolean> {
  const index = await git.textOrNull(['ls-files', '-t', '--stage', '-z'], { cwd: at });
  const status = await git.textOrNull(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none'], { cwd: at });
  if (index === null || status === null) return false;
  const records = status.split('\0').filter((record) => record !== '');
  if (index === '') {
    const missing = new Set(records.filter((record) => record.startsWith('D  ')).map((record) => record.slice(3)));
    return missing.size > 0 && records.every((record) => missing.has(record.slice(3)));
  }
  const links = new Set(gitlinks(index).map((link) => link.path));
  for (const record of records) {
    const path = record.slice(3);
    if (!record.startsWith(' M ') || !links.has(path) || !(await there(join(at, path, '.git'))) || !(await isInterrupted(git, join(at, path)))) return false;
  }
  return true;
}
