import { lstatSync, readdirSync } from 'node:fs';
import { opendir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { ChangeEntry } from '../core/changes/tree';
import { repositoryPathOf } from '../core/changes/tree';
import { STATUS_ARGS } from '../core/git/invocation';
import { REFTABLE_MARKER_REFS } from '../core/repository/operation';
import { parseStatus, type FileEntry } from '../core/repository/status';
import { FINGERPRINT_READS, OPERATION_PATHS_READ, type Seen } from '../core/review/fingerprint';
import { sha256 } from '../core/review/plan';
import type { GitExecutor, RunResult } from '../git/executor';
import { operationFile } from '../repository/filesystem';
import type { RepositoryManager } from '../repository/manager';

/** What this file needs of the repositories. */
type Repositories = Pick<RepositoryManager, 'absoluteRoot'> & { readonly git: Pick<RepositoryManager['git'], 'records'> };

export const rootsOf = (entries: readonly ChangeEntry[], manager: Repositories): string[] =>
  [...new Set(entries.flatMap((entry) => manager.absoluteRoot(entry.repository) ?? []))];

type OnDisk = [time: number, size: number] | 'folder' | null;

/** A file on disk: its time and size; `folder`; null when there is none. */
export function onDisk(path: string): OnDisk {
  try {
    // An error for each missing file makes the read of a large selection slow.
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) return null;
    return file.isDirectory() ? 'folder' : [file.mtimeMs, file.size];
  } catch {
    return null;
  }
}

/** A file or a link. */
export const isFile = (found: OnDisk): boolean => found !== null && found !== 'folder';

/**
 * What git removes to write the file `path` of the repository at `root`: something at the path, or a file or link in the
 * place of one of its folders, `up` levels above it. A file at the path is not in the way when it is the row's `own`, nor a
 * folder when the path is a submodule.
 */
export function inTheWay(root: string, path: string, own: boolean, submodule: boolean): { up: number; folder: boolean; is: string; repository?: string } | undefined {
  const parts = path.split('/');
  const at = (up: number) => onDisk(join(root, ...parts.slice(0, parts.length - up)));
  if (own && isFile(at(0))) return undefined;
  for (let up = parts.length - 1; up >= 0; up--) {
    const found = at(up);
    if (found === null) return undefined;
    if (found !== 'folder') return { up, folder: false, is: JSON.stringify(found) };
  }
  return submodule ? undefined : { up: 0, folder: true, ...contentsOf(join(root, path)) };
}

/**
 * All in a folder, with ignored files, and the first git repository found in it: `''` for the folder itself, else `/` and
 * the path in it. A repository has a `.git`, or is a bare one. Of a `submodule`, the folder's own `.git` is not looked at,
 * nor one that is a file: such a repository is in another place. `files`: how many files and links there are, and folders
 * that could not be read.
 */
// ponytail: reads the folder in one go; a very large one in the place of a tracked file holds the host meanwhile.
export function contentsOf(folder: string, submodule = false): { is: string; files: number; repository?: string } {
  let files = 0;
  const seen: string[] = [];
  const inside = [''];
  for (let next = inside.pop(); next !== undefined; next = inside.pop()) {
    let names: string[];
    try {
      names = readdirSync(join(folder, next)).sort();
    } catch {
      seen.push(`${next}/?`);
      files += 1;
      continue;
    }
    if (submodule && (next === '' || isFile(onDisk(join(folder, next, '.git'))))) names = names.filter((name) => name !== '.git');
    if (names.includes('.git') || ['HEAD', 'objects', 'refs'].every((name) => names.includes(name))) return { is: '', files, repository: next };
    for (const name of names) {
      const found = onDisk(join(folder, next, name));
      seen.push(JSON.stringify([next, name, found]));
      if (found === 'folder') inside.push(`${next}/${name}`);
      else files += 1;
    }
  }
  return { is: seen.join('\n'), files };
}

/**
 * These files as they are now: git's status of each, and `is`, which is another value when the file changed: git's whole
 * record, with the modes and blob IDs of HEAD and the index, and the time and size on disk. One `git status` for each
 * repository, never the state last read. Undefined when git could not read one.
 *
 * The status is that of a refresh, of the whole repository: with paths git pairs renames and copies among those only, so a row
 * could look changed, and a large selection does not fit on a command line.
 */
export async function filesNow(entries: readonly ChangeEntry[], manager: Repositories): Promise<Map<ChangeEntry, { entry: FileEntry | undefined; is: string }> | undefined> {
  const files = new Map<ChangeEntry, { entry: FileEntry | undefined; is: string }>();
  for (const root of rootsOf(entries, manager)) {
    const { exitCode, records: lines } = await manager.git.records(STATUS_ARGS, { cwd: root });
    if (exitCode !== 0) return undefined;
    const mine = entries.filter((entry) => manager.absoluteRoot(entry.repository) === root)
      .map((entry) => ({ entry, paths: [repositoryPathOf(entry), ...(entry.originalPath === undefined ? [] : [repositoryPathOf({ ...entry, path: entry.originalPath })])] }));
    // A file out of the index but on disk has two records.
    const records = new Map(mine.flatMap(({ paths }) => paths).map((path) => [path, [] as { entry: FileEntry; record: string }[]]));
    for (let at = 0; at < lines.length; at++) {
      // A rename's old path is the record after it.
      const record = lines[at]!.startsWith('2 ') ? [lines[at]!, lines[++at] ?? ''] : [lines[at]!];
      const [entry] = parseStatus(record).entries;
      if (entry) records.get(entry.path)?.push({ entry, record: record.join('\0') });
    }
    for (const { entry, paths } of mine) {
      const found = paths.map((path) => records.get(path)!);
      files.set(entry, { entry: found[0]!.at(-1)?.entry, is: JSON.stringify([found.map((each) => each.map(({ record }) => record)), paths.map((path) => onDisk(join(root, path)))]) });
    }
  }
  return files;
}

type Reads = Pick<GitExecutor, 'textOrNull'>;

/**
 * The state that a question is about, by name: `head` (the commit), `index` and `operation` (hashes), a reference by its full name
 * (its commit). These are the names and values of `Seen`. Each other name is of the caller. Undefined when git could not read it,
 * which `unchanged` never takes as the same.
 */
export type Now = Readonly<Record<string, string>>;

/** Whether a state is still the same. With `seen`, a change that the review page named and the user continued with counts as the same.
 * `signal`: aborted when the command ended at Cancel while this still ran; the answer is then for nobody, and it says nothing. */
export type Same = (seen?: Seen, signal?: AbortSignal) => Promise<boolean>;

/**
 * What a question over a page is about in one repository, to compare after its answer: another value when HEAD, its branch,
 * the index or the operation in progress changed. `diskNow` has its files.
 */
export async function repositoryNow(git: Reads, root: string): Promise<Now | undefined> {
  const [index, head] = await Promise.all([git.textOrNull([...FINGERPRINT_READS.index], { cwd: root }), headNow(git, root)]);
  return index == null || head === undefined ? undefined : { ...head, index: sha256(index) };
}

/** As `repositoryNow`, without the index: for a question that is about no change of a file. */
export async function headNow(git: Reads, root: string): Promise<Now | undefined> {
  const read = (args: readonly string[]) => git.textOrNull([...args], { cwd: root });
  const [files, head, ...marks] = await Promise.all([
    read(OPERATION_PATHS_READ), read(FINGERPRINT_READS.head), read(['symbolic-ref', '--quiet', 'HEAD']),
    // Refs, not files, in a reftable repository.
    ...REFTABLE_MARKER_REFS.map((name) => read(['rev-parse', '--verify', '--quiet', '--end-of-options', name])),
  ]);
  if (files == null) return undefined;
  const operation = files.split('\n').filter(Boolean).map((path) => operationFile(isAbsolute(path) ? path : join(root, path)));
  return { head: head?.trim() ?? '', operation: sha256(JSON.stringify(operation)), marks: JSON.stringify(marks) };
}

/**
 * The refs that a question is about, to compare after its answer: the commit of each, its upstream, and the ref that a
 * symbolic one points to. `refs` are full names, or the start of them up to a slash, and never empty: git then lists all.
 */
export async function refsNow(git: Reads, root: string, refs: readonly string[]): Promise<Now | undefined> {
  const listed = await git.textOrNull(['for-each-ref', '--format=%(refname) %(objectname) %(upstream) %(symref)', '--end-of-options', ...refs], { cwd: root });
  return listed == null ? undefined : Object.fromEntries(listed.split('\n').filter(Boolean).flatMap((line) => {
    const [name = '', commit = '', ...points] = line.split(' ');
    return [[name, commit], [`${name} points to`, points.join(' ')]];
  }));
}

/** What `revision` is now, '' for nothing: a reference under its full name, a detached HEAD as `head`, else a name that `Seen` never has. */
export async function revisionNow(git: Reads, root: string, revision: string): Promise<Now> {
  const parsed = async (...args: string[]) => (await git.textOrNull(['rev-parse', '--verify', '--quiet', ...args, '--end-of-options', revision], { cwd: root }))?.trim() ?? '';
  const [name, object] = await Promise.all([parsed('--symbolic-full-name'), parsed()]);
  return { [name.startsWith('refs/') ? name : name === 'HEAD' ? 'head' : `revision ${revision}`]: object, [`name of ${revision}`]: name };
}

/** As `refsNow`, with the URLs of the remotes: for a question about what is on a remote. */
export async function remotesNow(git: Reads, root: string, refs: readonly string[]): Promise<Now | undefined> {
  const [here, urls] = await Promise.all([refsNow(git, root, refs), git.textOrNull(['remote', '-v'], { cwd: root })]);
  return here === undefined || urls === null ? undefined : { ...here, urls };
}

/**
 * Options of a git run that stop it when `same` does not hold: `signal` is aborted then, and git did not start. The check is in
 * the run's own job, after a review page, so that no command of ours in the queue of the same folder runs between them. The other
 * worktrees of the repository have queues of their own.
 */
export function guard(same: Same): { signal: AbortSignal; onStart: (seen?: Seen, signal?: AbortSignal) => Promise<void> } {
  const stop = new AbortController();
  return { signal: stop.signal, onStart: async (seen, signal) => { if (!(await same(seen, signal))) stop.abort(); } };
}

/** Runs `args` when `same` holds, as `guard` does, else nothing: null then. */
export async function runUnchanged(git: Pick<GitExecutor, 'run'>, args: readonly string[], options: Omit<Parameters<GitExecutor['run']>[1], 'signal' | 'onStart'>, same: Same): Promise<RunResult | null> {
  const guarded = guard(same);
  const result = await git.run(args, { ...options, intent: 'mutate', ...guarded });
  return guarded.signal.aborted ? null : result;
}

/** The time and size on disk of the repository's `paths`, to compare after an answer. No git: read it before all else. */
export const diskNow = (root: string, paths: readonly string[]): string => JSON.stringify(paths.map((path) => onDisk(join(root, path))));

/** As `headNow`, with the files at `paths` on disk: for an action that writes them. */
export async function pathsNow(git: Reads, root: string, paths: readonly string[]): Promise<Now | undefined> {
  // The files first: an edit after this read is then another value.
  const disk = diskNow(root, paths);
  const head = await headNow(git, root);
  return head === undefined ? undefined : { ...head, disk };
}

/** The most files and folders that `contentsNow` reads in the folders. */
const CONTENTS_MAX = 20_000;

/** At most `most` names in a folder, in the order of the names; null when it cannot be read. */
async function namesIn(folder: string, most: number): Promise<string[] | null> {
  const names: string[] = [];
  try {
    for await (const { name } of await opendir(folder)) {
      if (names.length >= most) break;
      if (name !== '.git') names.push(name);
    }
  } catch {
    return null;
  }
  return names.sort();
}

/**
 * As `diskNow`, with all that is in the folders among `paths`: `.git` and the folders `skip` are left out, and a folder that cannot
 * be read is a `?`. The files among `paths` come first and are all read: `most` is only for what is in the folders.
 */
// ponytail: a change in the folders after the first `most` files and folders is not seen. A hash of the times of all folders could
// tell of new files there.
export async function contentsNow(root: string, paths: readonly string[], skip: readonly string[] = [], most = CONTENTS_MAX): Promise<[path: string, is: OnDisk | '?'][]> {
  const plain = (path: string) => path.replace(/\/$/, '');
  const left = new Set(skip.map(plain));
  const seen: [string, OnDisk | '?'][] = [];
  const folders: string[] = [];
  for (const path of paths.map(plain)) {
    const found = onDisk(join(root, path));
    if (found === 'folder') folders.push(path);
    else seen.push([path, found]);
  }
  const next = folders.reverse();
  for (let room = most, path = next.pop(); path !== undefined && room > 0; path = next.pop()) {
    if (left.has(path)) continue;
    room--;
    const found = onDisk(join(root, path));
    seen.push([path, found]);
    if (found !== 'folder') continue;
    // Those that wait take their room first, so a folder with very many names is not read to its end.
    const names = await namesIn(join(root, path), room - next.length);
    if (names === null) seen.push([path, '?']);
    else for (const name of names.reverse()) next.push(`${path}/${name}`);
  }
  return seen;
}

/** The changed files of a `git status --porcelain -z`, without the ignored ones; a rename's or copy's old path is the record after it. */
export function changedPaths(status: string): string[] {
  const records = status.split('\0');
  const paths: string[] = [];
  for (let at = 0; at < records.length; at++) {
    const record = records[at]!;
    if (record !== '' && !record.startsWith('!! ')) paths.push(record.slice(3));
    if (/^(?:[RC].|.[RC]) /.test(record)) at++;
  }
  return paths;
}

/**
 * As `repositoryNow`, with each changed file on disk: for an action that discards the changes of the working tree. `commit` is the
 * one that the action writes: with it, also what is on disk at each of its paths that the index does not have, ignored or not. git
 * writes over that. Another untracked file, such as a log that grows, does not count.
 */
export async function treeNow(git: Reads, root: string, commit?: string): Promise<Now | undefined> {
  const [status, added] = await Promise.all([
    git.textOrNull(['status', '--porcelain', '-z', '--untracked-files=no', '--ignore-submodules=none'], { cwd: root }),
    commit === undefined ? '' : git.textOrNull(['diff', '--cached', '--name-only', '-z', '--no-renames', '--diff-filter=D', '--end-of-options', commit, '--'], { cwd: root }),
  ]);
  if (status === null || added === null) return undefined;
  const over = added.split('\0').filter(Boolean).map((path) => inTheWay(root, path, false, false) ?? null);
  const disk = await contentsNow(root, changedPaths(status));
  const rest = await repositoryNow(git, root);
  return rest === undefined ? undefined : { ...rest, files: sha256(JSON.stringify([status, disk, over])) };
}

/**
 * What an action on the commits of the branch is about: as `headNow`, with the upstream and how many commits of the branch
 * it does not have. A fetch that brings commits of others does not change it.
 */
export async function branchNow(git: Reads, root: string): Promise<Now | undefined> {
  const [head, refs] = await Promise.all([headNow(git, root), git.textOrNull(['for-each-ref', '--format=%(HEAD)%(upstream)', 'refs/heads'], { cwd: root })]);
  if (head === undefined || refs === null) return undefined;
  const upstream = refs.split('\n').find((line) => line.startsWith('*'))?.slice(1) ?? '';
  if (upstream === '') return head;
  const there = await git.textOrNull(['for-each-ref', '--format=%(objectname)', '--end-of-options', upstream], { cwd: root });
  // Not `merge-base`: it fails for branches without a common commit, and a failed read must be another answer than none.
  const missing = there?.trim() ? await git.textOrNull(['rev-list', '--count', 'HEAD', '--not', upstream], { cwd: root }) : '';
  return there === null || missing === null ? undefined : { ...head, upstream, missing };
}

/** `seen`: see `Same`. The change counts as seen only from the value of `before` to that of `now`, so not one from before or after the page. */
export function unchanged(before: Now | undefined, now: Now | undefined, seen?: Seen): boolean {
  return before !== undefined && now !== undefined && [...new Set([...Object.keys(before), ...Object.keys(now)])].every((name) => {
    const [from, to] = [before[name] ?? '', now[name] ?? ''];
    const named = seen?.get(name);
    return from === to || (named?.from === from && named.to === to);
  });
}
