import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StashContent, StashFile } from '../core/stash/files';
import {
  changedPaths, COMMIT_IDENTITY, commitTreeArgs, conflictsIn, entriesAt, FROM_DISK, IN_INDEX, indexedArgs, indexUpdate, INDEX_INFO, isSubmodule, lines,
  OWN_INDEX, parseIndexed, partialApplyArgs, partialTreeArgs, pathOf, pathsOf, type Indexed,
} from '../core/stash/partial';
import { chunkPaths } from '../core/git/pathspec';
import type { GitExecutor, PlannedRead, RunResult } from '../git/executor';

/** What stands at a path on disk. */
async function onDisk(file: string): Promise<'none' | 'file' | 'folder'> {
  const stat = await lstat(file).catch(() => null);
  return stat === null ? 'none' : stat.isDirectory() ? 'folder' : 'file';
}

/** How Apply Selected Files ended. For the refusals and `failed` nothing changed. */
export type PartialResult =
  | { readonly kind: 'applied' | 'conflict' }
  /** The files changed, but git did not take into the index what belongs there; `conflicts` have their markers. */
  | { readonly kind: 'unindexed'; readonly conflicts: readonly string[]; readonly result: RunResult }
  /** git stopped or failed after it changed these files. */
  | { readonly kind: 'unfinished'; readonly paths: readonly string[]; readonly result: RunResult }
  | { readonly kind: 'unmerged' | 'submodule' | 'in-the-way'; readonly path: string }
  | { readonly kind: 'failed'; readonly result: RunResult };

const DONE: RunResult = { exitCode: 0, commandLine: '', stderr: '', cancelled: false, durationMs: 0 };

/** `args` over the paths, in as many runs as the command line needs; null when one failed. */
export async function over(read: (args: readonly string[]) => Promise<string | null>, args: readonly string[], paths: readonly string[]): Promise<string | null> {
  let out = '';
  for (const batch of chunkPaths(args, paths)) {
    const part = await read([...args, ...batch]);
    if (part === null) return null;
    out += part;
  }
  return out;
}

/**
 * Applies `files` of the stash `sha` to the working tree (`core/stash/partial.ts` says how), in one queued job. The
 * stash itself is only read.
 */
export async function applyStashedFiles(
  git: GitExecutor, root: string, sha: string, content: Pick<StashContent, 'base' | 'untracked'>, files: readonly StashFile[],
): Promise<PartialResult> {
  const paths = pathsOf(files);
  const wanted = new Set(paths);
  const scratch = await mkdtemp(join(tmpdir(), 'gongjubao-stash-'));
  const indexFile = join(scratch, 'ours');
  let refused: PartialResult | null = null;
  let ended: PartialResult | null = null;
  let index: readonly Indexed[] = [];
  let ours = '';
  let added = new Set<string>();
  const stop = (result: PartialResult): RunResult => {
    refused = result;
    return DONE;
  };
  /** The selected files into the private index as they are on disk. A file that a sparse checkout left out is not deleted: its entry stands for it. */
  const fromDisk = async (read: PlannedRead): Promise<string | null> => {
    const there = await Promise.all(paths.map((path) => onDisk(join(root, path))));
    const taken = paths.filter((path, at) => there[at] === 'file' || !index.some((each) => each.path === path && each.skipped));
    return await read([...OWN_INDEX, ...FROM_DISK], { indexFile, stdin: lines(taken) }) === null ? null : read([...OWN_INDEX, ...IN_INDEX], { indexFile });
  };
  try {
    const result = await git.runPlanned(root, 'stash', async (read) => {
      refused = null;
      const failed = (what: string): RunResult => ({ ...DONE, exitCode: 1, stderr: `could not read ${what}` });
      const tree = (name: string) => over(read, partialTreeArgs(name), paths);
      const [base, stashed, untracked, indexed] = [await tree(content.base), await tree(sha), content.untracked === null ? '' : await tree(content.untracked),
        await over(read, indexedArgs, paths)];
      if (base === null || stashed === null || untracked === null || indexed === null) return failed('the stash');
      const before = entriesAt(base, wanted);
      const after = [...entriesAt(stashed, wanted), ...entriesAt(untracked, wanted)];
      index = parseIndexed(indexed).filter((each) => wanted.has(each.path));

      const submodule = [...before, ...after, ...index.map((each) => each.entry)].find(isSubmodule);
      if (submodule !== undefined) return stop({ kind: 'submodule', path: pathOf(submodule) });
      const unmerged = index.find((each) => each.stage !== '0');
      if (unmerged) return stop({ kind: 'unmerged', path: unmerged.path });
      // A folder at a file's place, or a file or a link at a folder's: git would have to take it away, and does not know it.
      const here = new Map<string, 'none' | 'file' | 'folder'>();
      for (const path of paths) {
        const parts = path.split('/');
        for (let depth = 1; depth < parts.length; depth++) {
          const folder = parts.slice(0, depth).join('/');
          if (!here.has(folder)) here.set(folder, await onDisk(join(root, folder)));
          if (here.get(folder) === 'file') return stop({ kind: 'in-the-way', path: folder });
        }
        here.set(path, await onDisk(join(root, path)));
        if (here.get(path) === 'folder') return stop({ kind: 'in-the-way', path });
      }

      /** A tree of these entries alone. */
      const treeOf = async (entries: readonly string[], name: string): Promise<string | null> => {
        const own = { indexFile: join(scratch, name) };
        if (await read([...OWN_INDEX, ...INDEX_INFO], { ...own, stdin: lines(entries) }) === null) return null;
        return (await read([...OWN_INDEX, 'write-tree'], own))?.trim() ?? null;
      };
      const commit = async (from: string, parents: readonly string[]): Promise<string | null> =>
        (await read(commitTreeArgs(from, parents, 'Apply Selected Files'), { env: { ...COMMIT_IDENTITY }, stdin: '' }))?.trim() ?? null;
      const baseTree = await treeOf(before, 'base');
      const stashTree = await treeOf(after, 'stash');
      if (baseTree === null || stashTree === null) return failed('the files of the stash');
      const baseCommit = await commit(baseTree, []);
      const indexCommit = baseCommit && await commit(baseTree, [baseCommit]);
      const smaller = baseCommit && indexCommit && await commit(stashTree, [baseCommit, indexCommit]);
      if (!smaller) return failed('the files of the stash');

      // The index's entry first: it has the mode and the line ends that a file system cannot say.
      const taken = await read([...OWN_INDEX, ...INDEX_INFO], { indexFile, stdin: lines(index.map((each) => each.entry)) }) === null ? null : await fromDisk(read);
      if (taken === null) return failed('the local files');
      ours = taken;
      const inBase = new Set(before.map(pathOf));
      const inIndex = new Set(index.map((each) => each.path));
      added = new Set(entriesAt(stashed, wanted).map(pathOf).filter((path) => !inBase.has(path) && !inIndex.has(path) && here.get(path) === 'none'));
      return { args: partialApplyArgs(smaller), indexFile };
    }, async (applied, read, mutate) => {
      if (refused) return applied;
      let merged = await read([...OWN_INDEX, ...IN_INDEX], { indexFile });
      // With a conflict, git's index says what it merged. Without one it does not: git puts the index back after a clean
      // merge, and writes none when it was stopped or failed. So what changed is read from the disk.
      const clean = conflictsIn(merged ?? '').length === 0;
      const unfinished = applied.exitCode !== 0 && clean;
      if (clean) merged = await fromDisk(read);
      const changed = merged === null ? [] : changedPaths(ours, merged);
      if (unfinished && changed.length === 0) return applied;
      const { conflicts, stdin } = indexUpdate({
        merged: merged ?? '', objectId: content.base.length, added: unfinished ? new Set() : added,
        shown: index.filter((each) => each.hidden && changed.includes(each.path)).map((each) => each.entry),
      });
      const taken = merged === null ? { ...DONE, exitCode: 1, stderr: 'could not read the result' } : stdin === '' ? DONE : await mutate(INDEX_INFO, { stdin });
      ended = unfinished ? { kind: 'unfinished', paths: changed, result: applied }
        : taken.exitCode !== 0 ? { kind: 'unindexed', conflicts, result: taken } : { kind: conflicts.length === 0 ? 'applied' : 'conflict' };
      return applied;
    });
    return refused ?? ended ?? { kind: 'failed', result };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
