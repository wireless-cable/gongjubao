import { constants, existsSync, readdirSync } from 'node:fs';
import { cp, lstat, mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { GitExecutor, ReviewOption, RunResult } from '../git/executor';
import { EXEMPT } from '../core/review/scope';
import { DRIVER_QUERY, parseDriverKeys } from '../core/git/invocation';
import { classifyGitDir, normalise } from '../core/repository/gitdir';
import type { Message } from '../core/l10n/message';
import { renderMessage } from '../core/l10n/render';
import { isWithin } from '../core/workspace/paths';
import type { PlanStep } from '../core/review/plan';
import {
  alternatesFor, copiedFromGitDir, isolationBlock, nestedRepositoryRefusal, parseUnmerged, persistedIsolation, PROTOCOL_CONFIG_QUERY,
  REMOTE_CONFIG_QUERY, reroot, rerootsFor, runsInSandbox, sandboxConfigRewrites, sandboxEnvironment, sandboxGitDir, sandboxHooks,
  notOwnRepositoryRefusal, pathCandidates, sandboxRefusal, sandboxTree, stepRefusal, storageRefusal, symlinkRefusal, worktreeRefusal, UNMERGED_QUERY, WORKING_FILES_QUERY, workingFiles,
  type ConflictPreimage, type Reroot, type SandboxLayout, type SizeTally,
} from '../core/review/sandbox';

/**
 * The dry-run sandbox on disk (design §4), built by the plan of
 * `src/core/review/sandbox.ts`: a copy of the repository under the extension's global storage,
 * objects borrowed through alternates, files reflinked where the filesystem can, remotes and
 * hooks blocked on disk and in the environment of every run.
 *
 * Nothing here writes to the real repository: the real git directory and working tree are only
 * read (`cp` from them, `ls-files` in them). Every write goes into the sandbox's own directory,
 * which is made fresh, and through no symbolic link: one in the copied git directory refuses the
 * dry run, and the storage path is checked before anything is made or removed in it.
 */
export interface Sandbox {
  readonly layout: SandboxLayout;
  readonly tree: string;
  readonly env: Record<string, string>;
  readonly reroots: readonly Reroot[];
}

export interface SandboxSource {
  readonly root: string;
  readonly gitDir: string;
  readonly trusted: boolean;
}

/** Where every sandbox lives: `<global storage>/sandbox/<plan id>`. */
export function sandboxDir(storage: string, planId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(planId)) throw new Error(`not a plan id: ${planId}`);
  return join(storage, 'sandbox', planId);
}

/** Why there is no dry run here, or `null` (the plan's refusals, from what is on disk). */
export function refusalFor(source: SandboxSource): Message | null {
  const submodules = existsSync(join(source.root, '.gitmodules')) || existsSync(join(source.gitDir, 'modules'));
  // classifyGitDir names a directory by where it sits and never says 'bare': a bare
  // repository is its own root, and has no `.git` in it.
  const bare = normalise(source.root) === normalise(source.gitDir) || !existsSync(join(source.root, '.git'));
  let linkedWorktrees = false;
  try { linkedWorktrees = readdirSync(join(source.gitDir, 'worktrees')).length > 0; } catch { /* none */ }
  return sandboxRefusal({ kind: bare ? 'bare' : classifyGitDir(source.gitDir), submodules, linkedWorktrees, trusted: source.trusted });
}

/** A refusal as an error: its text in English for the log, the message itself in `reason` for the page. */
function refused(reason: Message): Error & { reason: Message } {
  return Object.assign(new Error(renderMessage(reason, (pattern) => pattern, 'en')), { reason });
}

/** Fails when `path` is a symbolic link; `true` when it exists (as anything else). */
async function notALink(path: string): Promise<boolean> {
  const stats = await lstat(path).catch(() => null);
  if (stats?.isSymbolicLink()) throw refused(storageRefusal(path));
  return stats !== null;
}

/** The first symbolic link under `dir`, relative, or `null`. */
async function firstLink(dir: string, relative = ''): Promise<string | null> {
  for (const entry of await readdir(join(dir, relative), { withFileTypes: true })) {
    const path = relative === '' ? entry.name : `${relative}/${entry.name}`;
    if (entry.isSymbolicLink()) return path;
    if (entry.isDirectory()) {
      const found = await firstLink(dir, path);
      if (found !== null) return found;
    }
  }
  return null;
}

/** Append to a file in the sandbox, never through a link (`O_NOFOLLOW`). */
async function appendNoFollow(path: string, text: string): Promise<void> {
  const file = await open(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
  try { await file.writeFile(text); } finally { await file.close(); }
}

/** Run `items` through `work`, at most `limit` at a time; the first failure stops the rest. */
async function pool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) await work(items[next++] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/**
 * The working tree's size, before copying (design §4.1): the files `WORKING_FILES_QUERY` lists,
 * stat'ed until `budgetMs` runs out.
 */
export async function sizeOf(git: GitExecutor, source: SandboxSource, budgetMs = 2_000): Promise<SizeTally> {
  const files = workingFiles(await git.text(WORKING_FILES_QUERY, { cwd: source.root }));
  const deadline = Date.now() + budgetMs;
  let bytes = 0;
  let counted = 0;
  for (const path of files) {
    if (Date.now() > deadline) return { files: counted, bytes, complete: false };
    try { bytes += (await stat(join(source.root, path))).size; } catch { /* gone since the listing */ }
    counted += 1;
  }
  return { files: counted, bytes, complete: true };
}

/**
 * Build the sandbox. `signal` cancels between files; a cancelled or failed build removes what it
 * made. Refused (an `Error` with the plan's reason) where the plan refuses. `progress` hears each
 * working-tree file as it is done.
 */
export async function createSandbox(git: GitExecutor, source: SandboxSource, storage: string, planId: string, signal?: AbortSignal,
  progress?: (copied: number, of: number) => void): Promise<Sandbox> {
  const refusal = refusalFor(source);
  if (refusal) throw refused(refusal);
  const layout: SandboxLayout = { realRoot: source.root, realGitDir: source.gitDir, dir: sandboxDir(storage, planId) };
  const tree = sandboxTree(layout);
  const gitDir = sandboxGitDir(layout);
  // The storage and `<storage>/sandbox` are no links, and the sandbox is made here, fresh (a
  // planted link or an existing directory at its path refuses, before anything is written).
  const parent = join(storage, 'sandbox');
  await notALink(storage);
  if (await notALink(parent) === false) await mkdir(parent, { recursive: true });
  await notALink(parent);
  if (await notALink(layout.dir)) throw refused(storageRefusal(layout.dir));
  await mkdir(layout.dir);
  // A linked `.git`, or a linked `.git/hooks`, refuses like any other link in it.
  for (const [path, name] of [[source.gitDir, ''], [join(source.gitDir, 'hooks'), 'hooks']] as const) {
    if ((await lstat(path).catch(() => null))?.isSymbolicLink()) {
      await rm(layout.dir, { recursive: true, force: true });
      throw refused(symlinkRefusal(name));
    }
  }
  try {
    await mkdir(sandboxHooks(layout));
    await mkdir(tree);
    // The git directory without its object store; reflinked where the filesystem can.
    await cp(source.gitDir, gitDir, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      filter: (from) => {
        if (signal?.aborted) return false;
        const relative = from === source.gitDir ? '' : from.slice(source.gitDir.length + 1).split('\\').join('/');
        return copiedFromGitDir(relative);
      },
    });
    // A link in the copy (a real `config`, `index`, `packed-refs`, a ref, a log) would be
    // written through by git in the copy. Checked on the copy, before anything is written in it,
    // so a link made while copying is caught too.
    const link = await firstLink(gitDir);
    if (link !== null) throw refused(symlinkRefusal(link));
    await mkdir(join(gitDir, 'hooks'), { recursive: true }); // empty: no copied hook can run, by any hooksPath
    const alternates = await readFile(join(source.gitDir, 'objects', 'info', 'alternates'), 'utf8').catch(() => null);
    await mkdir(join(gitDir, 'objects', 'info'), { recursive: true });
    await writeFile(join(gitDir, 'objects', 'info', 'alternates'), alternatesFor(source.gitDir, alternates), { flag: 'wx' });
    await copyWorkingTree(git, source.root, tree, signal, progress);
    // Remotes and hooks blocked on disk, so git run by hand in the copy is contained too.
    const configFile = join(gitDir, 'config');
    const configArgs = async () => {
      if ((await lstat(configFile)).isSymbolicLink()) throw refused(symlinkRefusal('config'));
      return ['config', '--file', configFile];
    };
    const remoteConfig = await git.textOrNull([...await configArgs(), ...REMOTE_CONFIG_QUERY.slice(1)], { cwd: tree });
    for (const edit of sandboxConfigRewrites(remoteConfig ?? '', layout)) {
      const result = await git.run([...await configArgs(), ...edit], { cwd: tree, intent: 'mutate', review: EXEMPT.dryRunSandbox });
      if (result.exitCode !== 0) throw new Error(`could not write the sandbox's config: ${result.stderr.trim()}`);
    }
    await persistIsolation(git, layout, tree, gitDir);
    // `core.worktree` from any scope or include points the copy's git at another tree.
    if (await git.textOrNull(['config', '--get-all', 'core.worktree'], { cwd: tree }) !== null) throw refused(worktreeRefusal());
    const drivers = parseDriverKeys(await git.textOrNull(DRIVER_QUERY, { cwd: tree }) ?? '');
    const env = sandboxEnvironment(layout, drivers, process.env);
    await ownRepository(git, tree, gitDir, env);
    // The copies' stat data no longer matches the index: git hashes each file once, here.
    await git.run(['update-index', '--refresh', '-q'], { cwd: tree, intent: 'mutate', env, review: EXEMPT.dryRunSandbox });
    return { layout, tree, env, reroots: rerootsFor(layout) };
  } catch (error) {
    await rm(layout.dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Tracked and untracked files into `tree`, ignored ones left behind (a bounded pool, not one
 * file at a time). Each directory is made by this function, one level at a time, so a link the
 * copy holds (a tracked symbolic link, or a directory turned into one) is never written through.
 */
async function copyWorkingTree(git: GitExecutor, root: string, tree: string, signal?: AbortSignal, progress?: (copied: number, of: number) => void): Promise<void> {
  const made = new Map<string, Promise<boolean>>([['', Promise.resolve(true)]]);
  const directory = (relative: string): Promise<boolean> => {
    let known = made.get(relative);
    if (!known) {
      const at = relative.lastIndexOf('/');
      known = directory(at < 0 ? '' : relative.slice(0, at)).then(async (parentMade) => {
        if (!parentMade) return false;
        try {
          await mkdir(join(tree, relative));
          return true;
        } catch {
          // There already: a directory this copy made is fine, a link or a file is not.
          return (await lstat(join(tree, relative))).isDirectory();
        }
      });
      made.set(relative, known);
    }
    return known;
  };
  const files = workingFiles(await git.text(WORKING_FILES_QUERY, { cwd: root }));
  const nested = files.find((path) => path.endsWith('/'));
  if (nested !== undefined) throw refused(nestedRepositoryRefusal(nested));
  const one = async (path: string): Promise<void> => {
    if (signal?.aborted) throw new Error('cancelled');
    const from = join(root, path);
    const stats = await lstat(from).catch(() => null);
    if (stats === null) return; // deleted in the working tree: the copy shows it deleted too
    if (stats.isDirectory()) throw refused(nestedRepositoryRefusal(path)); // a gitlink's directory
    // A FIFO, socket or device where git has a tracked file: git reads none of them, and copying
    // one would block or fail. Left out, so the copy shows the path deleted.
    if (!stats.isFile() && !stats.isSymbolicLink()) return;
    const at = path.lastIndexOf('/');
    // Beyond a link in the copy (git's "beyond a symbolic link"): left out, as git leaves it.
    if (!await directory(at < 0 ? '' : path.slice(0, at))) return;
    await cp(from, join(tree, path), { mode: constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL, verbatimSymlinks: true, errorOnExist: true, force: false });
  };
  // The longest wait of a dry run (13–18 s for 100 000 files), so it says how far it is.
  let copied = 0;
  await pool(files, 32, async (path) => {
    await one(path);
    progress?.(++copied, files.length);
  });
}

/**
 * The isolation, appended last to the sandbox's `config` and its `config.worktree`, then read back as git resolves it, includes and the user's
 * own configuration counted: a value that is not ours refuses the dry run.
 */
async function persistIsolation(git: GitExecutor, layout: SandboxLayout, tree: string, gitDir: string): Promise<void> {
  const isolation = persistedIsolation(layout, await git.textOrNull(PROTOCOL_CONFIG_QUERY, { cwd: tree }) ?? '');
  const block = isolationBlock(isolation);
  // Into `config.worktree` whether or not the repository reads it (git ignores it unless its
  // worktree config extension is on): no need to name, or read, that key (REQ-GIT-052).
  for (const name of ['config', 'config.worktree']) await appendNoFollow(join(gitDir, name), block);
  for (const [key, value] of isolation) {
    const actual = (await git.textOrNull(['config', '--get', key], { cwd: tree }))?.replace(/\n$/, '');
    if (actual !== value) throw new Error(`the sandbox's ${key} resolves to ${JSON.stringify(actual)}, not ${JSON.stringify(value)}`);
  }
}

/**
 * Git in the copy works on the copy: its top level and git directory are the sandbox's own,
 * as git resolves them with everything it reads. Asked before the first step and every one after.
 */
async function ownRepository(git: GitExecutor, tree: string, gitDir: string, env: Record<string, string>): Promise<void> {
  const out = await git.textOrNull(['rev-parse', '--show-toplevel', '--absolute-git-dir'], { cwd: tree, env });
  const [top, dir] = (out ?? '').split('\n');
  const [wantTop, wantDir] = await Promise.all([realpath(tree), realpath(gitDir)]);
  const [isTop, isDir] = await Promise.all([top ? realpath(top).catch(() => top) : '', dir ? realpath(dir).catch(() => dir) : '']);
  if (isTop !== wantTop) throw refused(notOwnRepositoryRefusal(top ?? ''));
  if (isDir !== wantDir) throw refused(notOwnRepositoryRefusal(dir ?? ''));
}

/** The real path of `path`, or of its nearest existing ancestor with the rest appended. */
async function realOrAncestor(path: string): Promise<string> {
  let at = path;
  for (;;) {
    const real = await realpath(at).catch(() => null);
    if (real !== null) return join(real, relative(at, path));
    const up = dirname(at);
    if (up === at) return path;
    at = up;
  }
}

/**
 * Every argument before `--` that names an existing path, or a path under one, is resolved
 * through symbolic links from the step's directory and must stay in the sandbox: `-C link-real`,
 * `-o link-dir` and `bundle create link-dir/x` escaped through a tracked link. Pathspecs after
 * `--` are git's to refuse ("beyond a symbolic link"). Returns the escaping argument, or null.
 */
async function escapingArgument(argv: readonly string[], cwd: string, dir: string): Promise<string | null> {
  const inside = await realpath(dir);
  const end = argv.indexOf('--');
  for (const arg of end < 0 ? argv : argv.slice(0, end)) {
    for (const value of pathCandidates(arg)) {
      const real = await realOrAncestor(isAbsolute(value) ? value : resolve(cwd, value));
      if (!isWithin(inside, real)) return arg;
    }
  }
  return null;
}

/** A step's outcome in the sandbox: run, skipped because it is a network step, or refused. */
export type SandboxRun =
  | { readonly kind: 'ran'; readonly result: RunResult }
  | { readonly kind: 'skipped' }
  | { readonly kind: 'refused'; readonly reason: string };

export type SandboxStepRun = Pick<PlanStep, 'argv' | 'cwd' | 'env' | 'network'> & { readonly stdin?: string };

/**
 * Run one plan step in the sandbox: its directory re-rooted, the sandbox environment over its own.
 * `review` is the step's place on the dry run's re-rooted ticket (`GitExecutor.dryRunTicket`).
 */
export async function runInSandbox(git: GitExecutor, sandbox: Sandbox, step: SandboxStepRun, review?: ReviewOption, signal?: AbortSignal): Promise<SandboxRun> {
  if (!runsInSandbox(step)) return { kind: 'skipped' };
  const cwd = reroot(step.cwd, sandbox.reroots);
  if (cwd === null) return { kind: 'refused', reason: `${step.cwd} is outside the sandbox` };
  const refusal = stepRefusal(step.argv, cwd, sandbox.layout, step.env);
  if (refusal) return { kind: 'refused', reason: renderMessage(refusal, (pattern) => pattern, 'en') };
  const escaping = await escapingArgument(step.argv, cwd, sandbox.layout.dir);
  if (escaping !== null) return { kind: 'refused', reason: `${escaping} leads outside the sandbox` };
  try {
    await ownRepository(git, sandbox.tree, sandboxGitDir(sandbox.layout), sandbox.env);
  } catch (error) {
    return { kind: 'refused', reason: (error as Error).message };
  }
  const result = await git.run(step.argv, {
    cwd, intent: 'mutate', env: { ...(step.env ?? {}), ...sandbox.env }, ...(step.stdin !== undefined ? { stdin: step.stdin } : {}),
    ...(review ? { review } : {}),
    ...(signal ? { signal } : {}),
  });
  return { kind: 'ran', result };
}

/** The conflicts a step left in the sandbox: read once the step stopped. */
export async function conflictsIn(git: GitExecutor, cwd: string): Promise<ConflictPreimage[]> {
  return parseUnmerged(await git.textOrNull(UNMERGED_QUERY, { cwd }) ?? '');
}

/** Remove a sandbox; never through a link: a sandbox path that is one is left alone. */
export async function removeSandbox(sandbox: Sandbox): Promise<void> {
  if ((await lstat(sandbox.layout.dir).catch(() => null))?.isDirectory() !== true) return;
  await rm(sandbox.layout.dir, { recursive: true, force: true });
}

/**
 * Remove every sandbox older than `maxAgeMs` (design §4.2: a sandbox opened in a window is kept,
 * then swept at a later activation). Returns how many went.
 */
export async function sweepSandboxes(storage: string, maxAgeMs = 24 * 60 * 60 * 1000, now = Date.now()): Promise<number> {
  const parent = join(storage, 'sandbox');
  // `<storage>/sandbox` as a link sent the sweep into the folder it named.
  for (const each of [storage, parent]) if ((await lstat(each).catch(() => null))?.isDirectory() !== true) return 0;
  let removed = 0;
  for (const entry of await readdir(parent, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const dir = join(parent, entry.name);
    const age = now - (await stat(dir)).mtimeMs;
    if (age < maxAgeMs) continue;
    await rm(dir, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}
