import { comparedTree, type ChangeEntry, type TreeNode } from '../changes/tree';
import type { ChangeStatus } from '../changes/decoration';
import type { ChangedFile } from '../log/files';
import { END_OF_OPTIONS } from '../diff/revision';
import { isFullOid } from '../git/object-id';

/**
 * The Compare view's comparisons (REQ-DIF-114, DESIGN §11.6): a ref against the working tree, over the
 * repository or one folder of it, stacked newest first. Pure: the view and the commands hold one of these and redraw.
 */
export interface Comparison {
  /** The repository's absolute root. */
  readonly root: string;
  /** The left side: a branch, a tag, a hash, anything `git rev-parse` takes. */
  readonly ref: string;
  /** The right side when it is a commit (Compare with Remote's HEAD, two commits of the Log); absent: the working tree. */
  readonly right?: string;
  /**
   * What lists the files when it is not the two sides: a commit of the Log compared with the working tree lists
   * what the commit touched (its parent and itself), as REQ-DIF-042 did, while each row still diffs the two sides.
   */
  readonly listing?: readonly [string, string];
  /** Repository-relative, without a trailing slash; absent for the whole repository. */
  readonly folder?: string;
  /**
   * REQ-DIF-125: the left side is another worktree's working tree, at this absolute path; `ref` is then its folder
   * name, for the label. Its files are listed from both disks, not by `git diff`.
   */
  readonly worktree?: string;
  /** What differs, repository-relative (`git diff --name-status -M <ref>`); untracked files are not in it. */
  readonly files: readonly ChangedFile[];
}

export type Stack = readonly Comparison[];

/** One comparison per repository, sides and folder: running the same again focuses it (DESIGN §11.6). */
export const comparisonId = (comparison: Pick<Comparison, 'root' | 'ref' | 'folder' | 'right' | 'listing' | 'worktree'>): string =>
  JSON.stringify([comparison.root, comparison.ref, comparison.folder ?? '', ...(comparison.right !== undefined || comparison.listing ? [comparison.right ?? '', comparison.listing ?? null] : []),
    ...(comparison.worktree !== undefined ? [{ worktree: comparison.worktree }] : [])]);

/**
 * The listing: tracked files only, so untracked ones are left out, renames found (`-M`), the ref
 * after `--end-of-options` so one beginning with `-` is not read as an option, and the folder as a pathspec.
 * Measured on git 2.56: against `main`, a modified, a deleted, a staged new file and two renames are listed and an
 * untracked file is not; narrowed to `src/ui`, a file renamed into it from outside reads as `A`.
 */
export function listArgs(ref: string, folder?: string, right?: string): string[] {
  return ['diff', '--name-status', '-z', '-M', END_OF_OPTIONS, ref, ...(right !== undefined ? [right] : []), '--', ...(folder ? [folder] : [])];
}

/** The listing of an open comparison: its own pair when it has one, else its two sides. */
export const listingOf = (comparison: Pick<Comparison, 'ref' | 'right' | 'listing' | 'folder'>): string[] =>
  comparison.listing ? listArgs(comparison.listing[0], comparison.folder, comparison.listing[1]) : listArgs(comparison.ref, comparison.folder, comparison.right);


/** Newest on top; the same comparison again is not added twice but focused, with its files refreshed. */
export function open(stack: Stack, comparison: Comparison): { stack: Stack; focus: string } {
  const id = comparisonId(comparison);
  const at = stack.findIndex((each) => comparisonId(each) === id);
  if (at >= 0) return { stack: stack.map((each, index) => (index === at ? comparison : each)), focus: id };
  return { stack: [comparison, ...stack], focus: id };
}

export const close = (stack: Stack, id: string): Stack => stack.filter((each) => comparisonId(each) !== id);

/**
 * Change Ref… on a root: the same place in the stack, the new ref, files to be listed again. If that comparison is
 * already open elsewhere in the stack, this root goes and the other one is focused.
 */
export function changeRef(stack: Stack, id: string, ref: string, files: readonly ChangedFile[]): { stack: Stack; focus: string } {
  const old = stack.find((each) => comparisonId(each) === id);
  if (!old) return { stack, focus: id };
  const { listing: _listing, ...rest } = old;
  const next: Comparison = { ...rest, ref, files };
  const nextId = comparisonId(next);
  if (nextId !== id && stack.some((each) => comparisonId(each) === nextId)) return { stack: close(stack, id), focus: nextId };
  return { stack: stack.map((each) => (comparisonId(each) === id ? next : each)), focus: nextId };
}

/** Widen to Repository: the folder dropped; folded into an open whole-repository comparison of the same ref. */
export function widen(stack: Stack, id: string, files: readonly ChangedFile[]): { stack: Stack; focus: string } {
  const old = stack.find((each) => comparisonId(each) === id);
  if (!old || old.folder === undefined) return { stack, focus: id };
  const { folder: _folder, ...rest } = old;
  const next: Comparison = { ...rest, files };
  const nextId = comparisonId(next);
  if (stack.some((each) => comparisonId(each) === nextId)) return { stack: close(stack, id), focus: nextId };
  return { stack: stack.map((each) => (comparisonId(each) === id ? next : each)), focus: nextId };
}

/**
 * A root row's label and description: `main ↔ Local`, then the folder and the count in words (`src · 4 files`,
 * `nothing differs`, the host's localised `count`); a hash shortened.
 */
export function rootLabel(comparison: Comparison, workingTree: string, count: (files: number) => string = (files) => `${files} files`): { label: string; description: string } {
  const counted = count(comparison.files.length);
  const side = (rev: string) => (isFullOid(rev) ? rev.slice(0, 8) : rev);
  return {
    label: `${side(comparison.ref)} ↔ ${comparison.right !== undefined ? side(comparison.right) : workingTree}`,
    description: comparison.folder ? `${comparison.folder} · ${counted}` : counted,
  };
}

const STATUS: Readonly<Record<string, ChangeStatus>> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'modified' };

/**
 * A comparison's rows under its root, as the Changes view draws its sections: a directory tree or a flat list (the
 * view's own toggle). Ids carry the comparison's, so two roots listing the same file keep their own rows.
 */
export function rowsOf(comparison: Comparison, flatten: boolean): TreeNode[] {
  const entries = comparison.files.map((file): ChangeEntry => ({
    path: file.path,
    status: STATUS[file.status.charAt(0)] ?? 'modified',
    repository: '',
    side: 'compared',
    ...(file.from !== undefined ? { originalPath: file.from } : {}),
  }));
  const prefix = comparisonId(comparison);
  const stamp = (nodes: TreeNode[]): TreeNode[] => nodes.map((node) => ({ ...node, id: `${prefix}:${node.id}`, children: stamp(node.children) }));
  return stamp(comparedTree(entries, flatten));
}
