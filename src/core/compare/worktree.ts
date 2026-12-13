import type { ChangedFile } from '../log/files';

/**
 * A folder of this working tree against the same folder of another worktree (REQ-DIF-125). Two working trees have
 * no ref for `git diff` to list by, so each side lists its files from disk and the contents decide.
 */

/**
 * One side's files: tracked and untracked, ignored ones left out, NUL-separated. The folder is a plain pathspec: the
 * executor runs git with `GIT_LITERAL_PATHSPECS=1`, so a folder named `:x` or `*` is that folder. Run in the side's
 * own worktree, paths are relative to its root.
 */
export function worktreeFilesArgs(folder?: string): string[] {
  return ['ls-files', '-c', '-o', '--exclude-standard', '-z', '--', ...(folder ? [folder] : [])];
}

/** `ls-files -z` output to its paths, each once (a path both staged and in conflict is listed per stage). */
export function parseWorktreeFiles(output: string): string[] {
  return [...new Set(output.split('\0').filter(Boolean))];
}

/** The most paths one side of a comparison lists: past it the user narrows to a folder. */
export const WORKTREE_FILE_LIMIT = 20_000;

/**
 * A side could not be listed: `git ls-files` failed (`stderr`, `exitCode`), or it lists more than the limit
 * (`count`). `side` is the other worktree's root, or this repository's.
 */
export class WorktreeListingError extends Error {
  constructor(
    readonly side: string,
    readonly failure: { readonly count: number; readonly limit: number } | { readonly stderr: string; readonly exitCode: number },
  ) {
    // Not for the reader: the adapter says it (REQ-DIF-125); this is what a log or a test shows.
    super(JSON.stringify({ side, ...failure }));
  }
}

/**
 * What differs, from each side's regular files and a content signature per file (a hash): only in the other
 * worktree is `D` (it is gone here), only here is `A`, both with different contents is `M`. Sorted by path, the
 * order `git diff` lists in.
 */
export function worktreeChanges(theirs: ReadonlyMap<string, string>, ours: ReadonlyMap<string, string>): ChangedFile[] {
  const out: ChangedFile[] = [];
  for (const [path, signature] of theirs) {
    const here = ours.get(path);
    if (here === undefined) out.push({ status: 'D', path });
    else if (here !== signature) out.push({ status: 'M', path });
  }
  for (const path of ours.keys()) if (!theirs.has(path)) out.push({ status: 'A', path });
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
