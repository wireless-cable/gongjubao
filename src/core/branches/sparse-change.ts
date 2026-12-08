import { message, type Message } from '../l10n/message';
import { nestedAddArgs, sparseSetArgs, type BranchSource, type NestedSource, type PlannedCommand } from './worktree-create';

/**
 * Change Sparse Folders… on a worktree (REQ-BRN-069): the commands Apply runs,
 * and which files Apply would take off the disk. Run on git 2.56 before it was written down:
 * `sparse-checkout set --cone` on a full linked worktree writes the shared worktreeConfig extension and the worktree's own
 * `core.sparseCheckout`, the main checkout staying full; a submodule outside the cone stays; a nested repository in
 * the cone stays; narrowing leaves a modified file in place but deletes an ignored one without a word, and
 * `sparse-checkout add` deletes an ignored folder outside the cone too.
 */

export interface ChangeForm {
  /** The main checkout's root. */
  readonly root: string;
  /** The worktree being changed. */
  readonly path: string;
  /** Its branch; empty when detached, and then no nested repository is added (its branch would be a guess). */
  readonly branch: string;
  /** Sparse now: false for a full checkout, which Apply makes sparse (after a confirmation). */
  readonly sparse: boolean;
  /** The cone set now, nested repositories left out; empty for a full checkout. */
  readonly before: readonly string[];
  /** The cone set Apply makes: the checked folders and the ones set by hand deeper than the tree shows. */
  readonly folders: readonly string[];
  /** Every nested repository: `keep` when it is there already or is checked to be added. */
  readonly nested: readonly NestedSource[];
  /** The nested repositories already in the worktree. */
  readonly present: readonly string[];
}

/** The nested repositories Apply adds: checked, not there yet, and only on a branch. */
export function added(form: ChangeForm): NestedSource[] {
  return form.branch === '' ? [] : form.nested.filter((each) => each.keep && !form.present.includes(each.path));
}

/** Folders that leave the set, and folders that join it. */
export function folderChange(form: ChangeForm): { removed: string[]; joined: string[] } {
  return {
    removed: form.before.filter((folder) => !form.folders.includes(folder)),
    joined: form.folders.filter((folder) => !form.before.includes(folder)),
  };
}

/**
 * Apply would take folders off the disk: a full worktree made sparse, or a folder unchecked. Only then can work leave
 * (git 2.56, probed: `sparse-checkout add` leaves ignored and untracked files outside the cone where they are).
 */
export function narrows(form: ChangeForm): boolean {
  return !form.sparse || folderChange(form).removed.length > 0;
}

/** Apply would change nothing: the same folders, no nested repository to add, and already sparse. */
export function unchanged(form: ChangeForm): boolean {
  const { removed, joined } = folderChange(form);
  return form.sparse && removed.length === 0 && joined.length === 0 && added(form).length === 0;
}

/**
 * Every command Apply runs, in order. Only folders joining a sparse worktree: `sparse-checkout add`. A folder
 * leaving, or a full worktree made sparse: `sparse-checkout set`, through `sparseSetArgs`, so the nested
 * repositories stay listed and no later sparse step deletes them (REQ-BRN-064). Then each nested repository added,
 * as Create adds it.
 */
export function changePlan(form: ChangeForm, sources: ReadonlyMap<string, BranchSource> = new Map()): PlannedCommand[] {
  if (unchanged(form)) return [];
  const { removed, joined } = folderChange(form);
  const nested = form.nested.map((each) => ({ ...each, keep: each.keep && (form.present.includes(each.path) || form.branch !== '') }));
  const plan: PlannedCommand[] = [];
  const newPlain = added(form).filter((each) => each.kind === 'plain').map((each) => each.path);
  if (!form.sparse || removed.length > 0) {
    plan.push({
      cwd: form.path, args: sparseSetArgs(form.folders, nested),
      note: !form.sparse
        ? message('Make the worktree sparse: only the checked folders and the top-level files stay')
        : message('The checked folders only: {1} {0,choice,1#leaves|2#leave} the disk', removed.length, removed),
    });
  } else if (joined.length > 0 || newPlain.length > 0) {
    plan.push({
      cwd: form.path, args: ['sparse-checkout', 'add', '--end-of-options', ...joined, ...newPlain],
      note: newPlain.length > 0
        ? message('Add {0} to the sparse set; the nested repositories are listed too, or a later sparse-checkout would delete them', [...joined, ...newPlain])
        : message('Add {0} to the sparse set', joined),
    });
  }
  for (const each of added(form)) {
    if (each.kind === 'submodule') {
      plan.push({
        cwd: form.path, nested: each.path, args: ['submodule', 'update', '--init', '--', each.path],
        note: message('{0}, the submodule: the commit the worktree records, cloned from its URL', each.path),
      });
      continue;
    }
    const source = sources.get(each.path) ?? 'new';
    plan.push({
      cwd: each.root, nested: each.path, args: nestedAddArgs(`${form.path}/${each.path}`, form.branch, source),
      note: message('{0}, a worktree of the nested repository on {1}', each.path, form.branch),
    });
  }
  return plan;
}

/**
 * Whether `path` (a file, or a folder when it ends in `/`) stays on the disk under the cone set `folders`: a file
 * at the top level, a file directly in a folder on the way to one of them, or anything under one of them.
 */
export function stays(path: string, folders: readonly string[]): boolean {
  const folder = path.endsWith('/');
  const bare = folder ? path.slice(0, -1) : path;
  if (folders.some((each) => bare === each || bare.startsWith(`${each}/`))) return true;
  if (folder) return false;
  const slash = bare.lastIndexOf('/');
  if (slash < 0) return true;
  const parent = bare.slice(0, slash);
  return folders.some((each) => each.startsWith(`${parent}/`));
}

/** The cone set Apply makes, as git keeps it: the folders and the plain nested repositories kept (`sparseSetArgs`). */
export function coneOf(form: ChangeForm): string[] {
  return [...form.folders, ...form.nested.filter((each) => each.keep && each.kind === 'plain').map((each) => each.path)];
}

/** The skip-worktree entries of `git ls-files -v -z` (`S`, or `s` when also assume-unchanged). */
export const skipWorktreePaths = (lsFilesVZ: string): string[] =>
  lsFilesVZ.split('\0').filter((record) => record.startsWith('S ') || record.startsWith('s ')).map((record) => record.slice(2));

/** The paths of `git status --porcelain -z` records. */
export const statusPaths = (statusZ: string): string[] => statusZ.split('\0').filter((record) => record.length > 3).map((record) => record.slice(3));

/**
 * Folders git reported whole (an ignored `vendor/`) that hold part of the cone (`vendor/sdk`): what in them leaves is
 * not known from the one line, so the caller lists them file by file (`git ls-files --others --ignored`).
 */
export function wholeAboveCone(paths: readonly string[], form: ChangeForm): string[] {
  const cone = coneOf(form);
  return paths.filter((path) => path.endsWith('/') && cone.some((folder) => folder.startsWith(path)));
}

/**
 * The files Apply would take off the disk with work in them: modified, staged, untracked or ignored (git deletes
 * an ignored file leaving the cone without a word). From the paths of `git status --porcelain -z --no-renames
 * --untracked-files=all --ignored=matching`; submodules are left out, since sparse-checkout leaves them where they are,
 * and the plain nested repositories kept are in the cone.
 */
export function leavingPaths(paths: readonly string[], form: ChangeForm): string[] {
  const cone = coneOf(form);
  const submodules = form.nested.filter((each) => each.kind === 'submodule').map((each) => each.path);
  return [...new Set(paths)]
    .filter((path) => !submodules.some((each) => path === each || path === `${each}/` || path.startsWith(`${each}/`)))
    .filter((path) => !stays(path, cone))
    .sort();
}


/** The toolbar's tally: what Apply changes. */
export function changeTally(form: ChangeForm): Message {
  const { removed, joined } = folderChange(form);
  if (unchanged(form)) return message('No change');
  const parts = [
    ...(!form.sparse ? [message('Made sparse with {0} {0,choice,0#folders|1#folder|2#folders}', form.folders.length)] : []),
    ...(form.sparse && joined.length > 0 ? [message('{0} {0,choice,1#folder|2#folders} added', joined.length)] : []),
    ...(form.sparse && removed.length > 0 ? [message('{0} {0,choice,1#folder|2#folders} removed', removed.length)] : []),
    ...(added(form).length > 0 ? [message('{0} nested {0,choice,1#repository|2#repositories} added', added(form).length)] : []),
  ];
  return parts.reduce((all, part) => message('{0} · {1}', all, part));
}
