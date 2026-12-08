/**
 * Walking a workspace folder for git working trees (REQ-GIT-001, REQ-GIT-006).
 *
 * Pure, over a filesystem port, so the walk — depth bounds, exclusions, nesting, symlink
 * handling — is provable at tier 1 without a real directory tree.
 */

import { ExcludeMatcher } from './glob';
import { classifyGitDir, joinPath, normalise, resolveGitdirPointer, resolveCommonDir, type RepositoryKind } from './gitdir';

export interface DirectoryEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
  isSymbolicLink: boolean;
}

export interface FileSystemPort {
  readDirectory(path: string): DirectoryEntry[];
  readFile(path: string): string | null;
  exists(path: string): boolean;
}

export interface DiscoveredRepository {
  /** The working tree root — the directory containing `.git`. */
  root: string;
  gitDir: string;
  commonDir: string;
  kind: RepositoryKind;
}

export interface DiscoveryOptions {
  maxDepth: number;
  exclude: readonly string[];
  /** Guard against a pathological tree; discovery is not a search engine. */
  maxDirectories?: number;
}

/**
 * Why the walk passed over a directory (REQ-GIT-001).
 *
 * Every one of these was silent. A user whose repositories are not discovered could see
 * only that they were missing — the walk skipped a symlink, could not read a directory, or
 * found a `.git` it could not resolve, and said none of it: *"on
 * a huge repo, where there are many nested repos, they are not discovered automatically"*,
 * with nothing in the log to say which of the five it was.
 */
type SkipReason =
  /** Matched an exclusion glob. */
  | 'excluded'
  /** A directory symlink, never followed: it can point back up and loop forever. */
  | 'symlink'
  /** `readDirectory` threw — permissions, a vanished path, a bad mount. */
  | 'unreadable'
  /** A `.git` entry that is neither a directory nor a resolvable `gitdir:` pointer. */
  | 'unresolved'
  /** A dot-directory. Not walked unless a repository inside one is added by hand. */
  | 'hidden'
  | 'depth'
  | 'ceiling';

interface DiscoverySkip {
  /** Relative to the walk root, which is what a user recognises. */
  path: string;
  reason: SkipReason;
  /** The error's own words, for `unreadable`. */
  detail?: string;
}

/**
 * How many skips are kept.
 *
 * The counts are exact and unbounded; the *list* is clipped, because a walk over a large
 * tree can skip thousands and a report nobody can read is not a report. The summary states
 * both, so a clipped list never reads as a complete one.
 */
export const MAX_SKIPS = 50;

export interface DiscoveryResult {
  repositories: DiscoveredRepository[];
  /** True when a bound stopped the walk, so the caller can say so rather than imply completeness. */
  truncated: boolean;
  /** Which bound, so the advice names the setting that would actually help. */
  bound?: 'depth' | 'ceiling';
  directoriesVisited: number;
  /** The first `MAX_SKIPS` skips, in the order the walk met them. */
  skipped: DiscoverySkip[];
  /** Exact totals per reason, whether or not the list above was clipped. */
  skippedCounts: Record<SkipReason, number>;
}

const DEFAULT_MAX_DIRECTORIES = 20_000;

/**
 * Depth-first walk from `root`.
 *
 * Two rules carry the weight. Discovery descends *into* a repository it has already
 * found, because a repository nested in another's working tree is an ordinary
 * independent repository and not necessarily a submodule (REQ-GIT-006). And it never
 * descends into a `.git` directory, which holds thousands of files and no working tree.
 */
export function* discovery(
  fs: FileSystemPort,
  root: string,
  options: DiscoveryOptions,
): Generator<void, DiscoveryResult, void> {
  const exclude = new ExcludeMatcher(options.exclude);
  const limit = options.maxDirectories ?? DEFAULT_MAX_DIRECTORIES;
  const repositories: DiscoveredRepository[] = [];
  const seen = new Set<string>();

  let visited = 0;
  let truncated = false;
  let bound: 'depth' | 'ceiling' | undefined;
  const skipped: DiscoverySkip[] = [];
  const skippedCounts: Record<SkipReason, number> = {
    excluded: 0, symlink: 0, unreadable: 0, unresolved: 0, hidden: 0, depth: 0, ceiling: 0,
  };
  const skip = (path: string, reason: SkipReason, detail?: string): void => {
    skippedCounts[reason] += 1;
    if (skipped.length < MAX_SKIPS) skipped.push(detail === undefined ? { path, reason } : { path, reason, detail });
  };

  function* walk(directory: string, relative: string, depth: number): Generator<void, void, void> {
    if (depth > options.maxDepth) {
      truncated = true;
      bound ??= 'depth';
      skip(relative, 'depth');
      return;
    }
    if (visited >= limit) {
      truncated = true;
      // The ceiling wins the report: it stops the *whole* walk, where a depth cut stops one
      // branch, so naming depth here would send a user to the setting that cannot help.
      bound = 'ceiling';
      skip(relative, 'ceiling');
      return;
    }
    if (seen.has(directory)) return;
    seen.add(directory);
    visited += 1;
    // **One yield per directory**, which is what makes `discoverYielding` able to hand the
    // host back its thread. `discover` drains them and is unchanged by their presence.
    yield;

    let entries: DirectoryEntry[];
    try {
      entries = fs.readDirectory(directory);
    } catch (error) {
      // Unreadable directory: skip it rather than abandoning the whole walk — but say so.
      // Swallowing this is how a permission problem on one subtree became "the extension
      // does not find my repositories".
      skip(relative, 'unreadable', error instanceof Error ? error.message : String(error));
      return;
    }

    const gitEntry = entries.find((e) => e.name === '.git');
    if (gitEntry) {
      const found = resolveRepository(fs, directory, gitEntry);
      if (found) repositories.push(found);
      // A `.git` that resolves to nothing is the loudest of the silent cases: the directory
      // looks like a repository to anyone reading the tree, and is not one here.
      else skip(relative, 'unresolved');
    }

    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const childRelative = relative === '' ? entry.name : `${relative}/${entry.name}`;
      // Never follow a directory symlink: it can point back up and loop forever. **The
      // ceiling this accepts:** a repository reached only through a symlinked directory is
      // invisible, and following one safely needs a realpath the filesystem port does not
      // expose. Recorded rather than hidden, so it can be seen in the discovery summary.
      if (entry.isSymbolicLink) {
        if (entry.isDirectory || !entry.isFile) skip(childRelative, 'symlink');
        continue;
      }
      if (!entry.isDirectory) continue;

      if (exclude.matches(childRelative)) {
        skip(childRelative, 'excluded');
        continue;
      }

      /**
       * **Dot-directories are not walked** (REQ-GIT-001).
       *
       * *"You should not inspect hidden folders if not explicitly added"*, and it is the cheap
       * half of the other symptom: a walk spent its whole 20 000-directory budget and found one
       * repository. A caches-and-
       * tooling directory is not where repositories live, and every one of them walked is
       * budget not spent where they do.
       *
       * The exception the requirement needs is the one the reporter named: *explicitly
       * added*. A repository inside a dot-directory is reached by adding it by hand, which
       * `RepositoryManager.add` resolves directly rather than by walking to it.
       */
      if (entry.name.startsWith('.')) {
        skip(childRelative, 'hidden');
        continue;
      }

      yield* walk(joinPath(directory, entry.name), childRelative, depth + 1);
    }
  }

  yield* walk(root, '', 0);
  return {
    repositories,
    truncated,
    ...(bound === undefined ? {} : { bound }),
    directoriesVisited: visited,
    skipped,
    skippedCounts,
  };
}

/**
 * The same walk, handing the thread back every `every` directories (REQ-PERF-008).
 *
 * **The walk is synchronous, and on a large workspace that is a blocked host.** Measured by
 * the stress pass on 97 333 directories: **436 ms** in which nothing else on the extension host
 * runs — not this extension's other views, and not any other extension's code, which is what
 * the requirement's "a blocked host freezes every other extension too" means. The rule is
 * 50 ms and names the two acceptable shapes; this is the second, "chunking with yields".
 *
 * `yieldTo` and the clock are injected rather than `setImmediate` and `Date.now` being called
 * here, for two reasons. The domain layer stays free of the runtime (REQ-ARC-020's rule is
 * about `vscode`, and the same argument applies to Node's timers), and the pacing becomes
 * something a tier-1 test can drive deterministically rather than something it has to wait
 * for. A microtask — `Promise.resolve()` — would not do as the yield: it runs before any timer
 * or I/O callback, so the host would be no less blocked.
 *
 * **Paced on time, not on a count of directories, and that is a correction.** The first
 * version yielded every 500 directories, on the arithmetic that the walk covers 50 000 of them
 * in about two seconds. Measured on the stress workspace it does not: the chunks are wildly
 * uneven — 78 ms in one run and **231 ms** in the next for the same 500 — because a directory
 * holding a repository's loose objects costs orders of magnitude more than an empty one. A
 * budget in milliseconds adapts to the filesystem it is actually walking; a count assumes a
 * rate that does not exist.
 */
export async function discoverYielding(
  fs: FileSystemPort,
  root: string,
  options: DiscoveryOptions,
  yieldTo: () => Promise<void>,
  budgetMs = YIELD_BUDGET_MS,
  now: () => number = () => Date.now(),
): Promise<DiscoveryResult> {
  const run = discovery(fs, root, options);
  let since = now();
  for (let step = run.next(); ; step = run.next()) {
    if (step.done) return step.value;
    if (now() - since < budgetMs) continue;
    await yieldTo();
    since = now();
  }
}

/**
 * How long the walk may hold the thread before handing it back.
 *
 * REQ-PERF-008's rule is 50 ms, and this is a fifth of it: the budget is checked *between*
 * directories, so the real stall is this plus however long the slowest single directory takes,
 * and leaving room for that is the difference between a budget and a hope.
 */
export const YIELD_BUDGET_MS = 10;

/** Resolve the `.git` entry of a directory known to have one (REQ-GIT-003). */
export function resolveRepository(
  fs: FileSystemPort,
  workingTree: string,
  gitEntry: DirectoryEntry,
): DiscoveredRepository | null {
  const dotGit = joinPath(workingTree, '.git');

  if (gitEntry.isDirectory) {
    return { root: workingTree, gitDir: dotGit, commonDir: dotGit, kind: 'ordinary' };
  }

  /**
   * **A symlinked `.git` is followed, or it resolves to nothing, silently.**
   *
   * `readdir` with `withFileTypes` does not follow links, so a `.git` that is a symlink
   * reports `isDirectory` **and** `isFile` as false and `isSymbolicLink` as true — and the
   * `!isFile` test below would reject it before anything looked. The repository is an ordinary
   * one by every other measure, and the extension would not see it.
   *
   * Resolved by asking the port what is actually there rather than by adding a `realpath` to
   * it: a link to the `.git` *file* of a worktree or submodule reads as a pointer, and a link
   * to a `.git` *directory* refuses to be read and has a `HEAD` inside it. Those two cases
   * are the whole of what `.git` can be.
   */
  if (!gitEntry.isFile && !gitEntry.isSymbolicLink) return null;

  // A worktree or submodule: `.git` is a file holding `gitdir: <path>`.
  const pointer = fs.readFile(dotGit);
  if (pointer === null) {
    return gitEntry.isSymbolicLink && fs.exists(joinPath(dotGit, 'HEAD'))
      ? { root: workingTree, gitDir: dotGit, commonDir: dotGit, kind: 'ordinary' }
      : null;
  }
  const gitDir = resolveGitdirPointer(workingTree, pointer);
  if (gitDir === null) return null;

  const commonDir = resolveCommonDir(gitDir, fs.readFile(joinPath(gitDir, 'commondir')));
  return { root: workingTree, gitDir, commonDir, kind: classifyGitDir(gitDir) };
}

/**
 * Whether a folder's repository is the folder.
 *
 * Discovery reads the folder; git reads the folder's configuration, and the two can be made
 * to disagree. `core.worktree = <parent>` makes `status` run from the folder report the
 * *parent's* files, and `stash push --include-untracked` runs with no pathspec — so Stash on
 * such a folder would stash, that is remove, every untracked file under the parent, the home
 * directory if that is what was named (measured). A `.git` *file* holding
 * `gitdir: <somebody's real .git>` makes the folder a second working tree of that repository:
 * its files show as deleted, and Stage All + Commit would commit the deletion there
 * (measured). Both are lures; both need the user to act; neither should be possible.
 *
 * The first is caught by asking git where the working tree is (`rev-parse --show-toplevel`)
 * and comparing with the folder, under either of its spellings — the workspace may name it
 * through a symlink, and git answers with the real path. The second by asking the git dir
 * which working tree it was made for: `--separate-git-dir` and a submodule both record it in
 * `core.worktree`, and a linked worktree says it through its `worktrees/` path, so only a
 * pointer file that is none of those has to match.
 *
 * `null` for the toplevel is not a mismatch: a bare repository, or git that would not answer,
 * is unknown rather than wrong, and unknown keeps today's behaviour.
 */
export type Placement = 'inPlace' | 'worktreeElsewhere' | 'gitDirElsewhere';

export function placementOf(
  repository: Pick<DiscoveredRepository, 'root' | 'gitDir' | 'kind'>,
  toplevel: string | null,
  coreWorktree: string | null,
  realRoot: string = repository.root,
): Placement {
  const same = (a: string, b: string): boolean => canonical(a) === canonical(b);
  const isRoot = (path: string): boolean => same(path, repository.root) || same(path, realRoot);
  if (toplevel !== null && !isRoot(toplevel)) return 'worktreeElsewhere';
  const pointer = !same(repository.gitDir, joinPath(repository.root, '.git'));
  if (pointer && repository.kind === 'ordinary') {
    // `resolveCommonDir` is "absolute, or relative to the git dir" — the same rule git uses
    // for `core.worktree`. A missing value resolves to the git dir itself, which is never the
    // folder, so it fails this check as it should.
    if (!isRoot(resolveCommonDir(repository.gitDir, coreWorktree))) return 'gitDirElsewhere';
  }
  return 'inPlace';
}

/** One spelling for a path: separators, `.`/`..`, a trailing slash, and a drive letter's case. */
function canonical(path: string): string {
  const n = normalise(path.replace(/\\/g, '/').replace(/\/+$/, ''));
  return /^[A-Za-z]:/.test(n) ? n[0]!.toLowerCase() + n.slice(1) : n;
}

/**
 * Could the walk have hidden a repository the user wanted? (REQ-GIT-001)
 *
 * The decision, not the sentence: prose in `src/core/**` is a localisation defect
 * (REQ-A11Y-020), and the summary these feed is written by the adapter. What is worth
 * testing without a window is *which* outcomes deserve to be said out loud.
 *
 * **Exclusions are not among them.** `rescan` runs on every `.git` change, and a user's own
 * globs doing their job are the expected case — warning about them on every walk is a
 * warning nobody reads. Only the three reasons that can swallow a repository silently, and a
 * bound that cut the walk short, raise it.
 */
export function hidesRepositories(result: DiscoveryResult): boolean {
  const { symlink, unreadable, unresolved } = result.skippedCounts;
  return symlink + unreadable + unresolved > 0 || result.truncated;
}

/**
 * Resolve one directory as a repository, without walking to it (REQ-GIT-002).
 *
 * What *"add one discovery missed"* needs: a path the walk cannot reach — beyond the
 * directory ceiling, inside a dot-directory, behind a symlink it will not follow — is still
 * an ordinary repository, and adding it by hand must not depend on the walk that missed it.
 */
export function resolveAt(fs: FileSystemPort, directory: string): DiscoveredRepository | null {
  let entries: DirectoryEntry[];
  try {
    entries = fs.readDirectory(directory);
  } catch {
    return null;
  }
  const gitEntry = entries.find((entry) => entry.name === '.git');
  return gitEntry ? resolveRepository(fs, directory, gitEntry) : null;
}
