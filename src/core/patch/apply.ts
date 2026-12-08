/**
 * Creating and applying patch files (REQ-SHV-020…022).
 *
 * The specification calls this *"the supported way to set a **subset** of work aside, in
 * place of the shelf"*, which is why the from-a-selection case is the one with the
 * acceptance attached to it rather than an afterthought.
 */

import { parsePatch } from './parse';

interface PatchSource {
  /**
   * `null` for local changes; for a commit's patch, the two sides of its change (`commitDiffRevisions`: its first
   * parent, or the empty tree for a root commit, never `<root>^`; rootsweep).
   */
  readonly commit: { readonly left: string; readonly right: string } | null;
  /** Empty for everything; otherwise the exact files to include. */
  readonly paths: readonly string[];
  /** REQ-SHV-020: reverse the patch, so applying it undoes the change. */
  readonly reverse: boolean;
  /** Include changes already staged as well as unstaged ones. */
  readonly staged: boolean;
}

/**
 * The command that produces the patch.
 *
 * Measured against REQ-SHV-020's acceptance directly: a patch built from two of five modified
 * files, applied after reverting those two, restored exactly those two and left the other
 * three untouched.
 *
 * `--binary` because a patch that silently omits a binary file is a patch that applies
 * cleanly and loses work.
 */
export function createPatchArgs(source: PatchSource): string[] {
  const args = source.commit === null
    ? ['diff', ...(source.staged ? ['HEAD'] : [])]
    : ['diff', source.commit.left, source.commit.right];
  args.push('--binary');
  if (source.reverse) args.push('-R');
  if (source.paths.length > 0) args.push('--end-of-options', '--', ...source.paths);
  else args.push('--end-of-options');
  return args;
}

/**
 * REQ-SHV-021: show which files a patch touches, before applying it.
 *
 * Read from the patch text rather than by asking git, so a preview costs nothing and works on
 * a patch from the clipboard that has never been written to disk.
 */
export function affectedFiles(patch: string): string[] {
  // The `b/` side: where the change lands. For a deletion the two differ, and the `a/` side
  // would name a file the patch is about to remove rather than the one it writes.
  return parsePatch(patch).map((file) => file.newPath);
}


/**
 * How many leading path components to strip (REQ-SHV-021).
 *
 * The specification calls this per-file base-path correction; git spells it `-p<n>`. Measured: a patch
 * whose paths all gained one extra directory fails `git apply --check` outright and succeeds
 * with `-p2`.
 *
 * The candidate strip levels are tried in order and the caller runs `--check` for each, which
 * is the only honest way to choose — the paths in a patch are strings, and whether they match
 * the working tree is a question only the working tree can answer.
 */
export function stripCandidates(patch: string): number[] {
  const depth = Math.max(
    1,
    ...parsePatch(patch).map((file) => file.newPath.split('/').length),
  );
  // `-p1` first, because that is what a git-generated patch wants and trying anything else
  // first would find a wrong match in a repository that happens to contain the shorter path.
  return Array.from({ length: depth + 1 }, (_unused, index) => index + 1);
}

export function applyArgs(strip: number, options: { check?: boolean; reverse?: boolean; threeWay?: boolean; cached?: boolean }): string[] {
  const args = ['apply'];
  if (options.check) args.push('--check');
  // The index rather than the working tree, for a diff whose right side is the index.
  if (options.cached) args.push('--cached');
  if (options.reverse) args.push('-R');
  // `--3way` needs the blobs the patch names to be in the object database, so it is offered
  // rather than assumed: a patch from someone else's repository usually has none of them.
  if (options.threeWay) args.push('--3way');
  if (strip !== 1) args.push(`-p${strip}`);
  return args;
}

/**
 * REQ-SHV-022: which files would fail, worked out before anything is written.
 *
 * `git apply` is **atomic by default** — measured: a patch whose first file conflicts exits 1
 * and applies *nothing*. So "partial apply" is a state this extension chooses to enter, never
 * one it stumbles into, and the choice is offered with the failures already named.
 */
interface ApplyPlan {
  readonly appliable: readonly string[];
  readonly failing: readonly string[];
}

export function planFrom(results: ReadonlyMap<string, boolean>): ApplyPlan {
  const appliable: string[] = [];
  const failing: string[] = [];
  for (const [path, ok] of results) (ok ? appliable : failing).push(path);
  return { appliable, failing };
}

/** REQ-SHV-022's verified strings. */
export const PARTIAL_FAILURE = 'Failed to apply patch to file(s)';
export const OFFER_ROLLBACK =
  'Other changes from the patch have been applied successfully, would you like to rollback them?';
export const ROLLBACK = 'Rollback';
export const ABORT_OR_SKIP = 'Abort and Rollback applying patch or Skip this file?';
export const SKIP = 'Skip';

export function failureReport(plan: ApplyPlan): string {
  return `${PARTIAL_FAILURE}: ${plan.failing.join(', ')}`;
}

/**
 * Undo an applied patch.
 *
 * The same patch reversed, which is exact — reconstructing the previous contents from the
 * working tree would guess at anything the user changed in between.
 */
export function rollbackArgs(strip: number): string[] {
  return applyArgs(strip, { reverse: true });
}


/**
 * REQ-SHV-020: *Save Patch…* on a commit.
 *
 * Forward, `git format-patch -1 --stdout`, so `git am <file>` recreates the commit with its author
 * and message (measured: on the parent, `git am` of it gives the same author and subject). From a
 * file's History, `-- <path>` scopes it to that file's change (measured: one `diff --git` header).
 * Reverse stays a plain diff (`git apply` undoes the change); a reversed commit has no author to
 * keep. `--end-of-options` before the revision, as everywhere a hash reaches git.
 */
export function commitPatchArgs(change: { readonly left: string; readonly right: string }, path: string | null, reverse: boolean): string[] {
  // `change` as `commitDiffRevisions` gives it: a root commit's left side is the empty tree (rootsweep).
  const scope = path === null ? [] : ['--', path];
  return reverse
    ? ['diff', '--binary', '-R', '--end-of-options', change.left, change.right, ...scope]
    : ['format-patch', '-1', '--stdout', '--binary', '--end-of-options', change.right, ...scope];
}

/** The default name: `<short hash>-<subject slug>.patch`, the slug at most 50 characters. */
export function patchFileName(hash: string, subject: string): string {
  const slug = subject.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '');
  return `${hash.slice(0, 8)}${slug ? `-${slug}` : ''}.patch`;
}

/**
 * Options for every diff a patch is built from: a user's `diff.external`
 * replaced the output with another program's, and `color.ui=always` put escape codes in it, so
 * every patch action read "nothing unstaged"; a textconv driver turns a file into something
 * else. Placed straight after `diff` / `show`.
 */
export const PATCH_SOURCE_OPTIONS: readonly string[] = ['--no-ext-diff', '--no-color', '--no-textconv'];
