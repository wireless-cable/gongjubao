/**
 * Creating and applying patch files (REQ-SHV-020…022).
 *
 * The specification calls this *"the supported way to set a **subset** of work aside, in
 * place of the shelf"*, which is why the from-a-selection case is the one with the
 * acceptance attached to it rather than an afterthought.
 */

import { message, type Message } from '../l10n/message';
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
  const revisions = source.commit === null ? (source.staged ? ['HEAD'] : []) : [source.commit.left, source.commit.right];
  return ['diff', ...PATCH_SOURCE_OPTIONS, '--binary', ...(source.reverse ? ['-R'] : []), '--end-of-options', ...revisions, '--', ...source.paths];
}

/** The files of a patch that git itself just made here, for a count or a scope. What a patch from elsewhere writes is git's to say (`patchFiles`). */
export function affectedFiles(patch: string): string[] {
  // The `b/` side: where the change lands. For a deletion the two differ, and the `a/` side
  // would name a file the patch is about to remove rather than the one it writes.
  return parsePatch(patch).map((file) => file.newPath);
}

/** One file that a patch writes, as `git apply` names it at a strip level. */
export interface PatchedFile {
  readonly path: string;
  /** The path before the change; another one for a rename or a copy. */
  readonly from: string;
  /** What `git apply --summary` says of it: made, deleted, another name or mode. Null for a change of the content alone. */
  readonly what: Message | null;
}

/**
 * REQ-SHV-021: the reads that say which files a patch writes, at the strip level of the apply. git reads a patch in ways
 * a parser of `diff --git` lines does not know: a section with `---` and `+++` alone, a quoted name, the names after
 * `rename to`. So git names the files, from the same text and with the same options as the apply. `--numstat -z` gives one
 * path for each file, the new one; reversed (`-R`), the old one, in an order that depends on the version of git.
 * `--summary` says what happens, in the order of the first read.
 */
export const patchReads = (strip: number): { readonly now: string[]; readonly before: string[]; readonly summary: string[] } => ({
  now: [...applyArgs(strip, {}), '--numstat', '-z'],
  before: [...applyArgs(strip, { reverse: true }), '--numstat', '-z'],
  summary: [...applyArgs(strip, {}), '--summary'],
});

const numstatPaths = (out: string): string[] => out.split('\0').filter(Boolean).map((record) => record.replace(/^[^\t]*\t[^\t]*\t/, ''));

/** `from => to` as `git apply --summary` writes it: the folders that both start with stand before the braces. */
function renameText(from: string, to: string): string {
  const [old, now] = [from.split('/'), to.split('/')];
  let same = 0;
  while (same < old.length - 1 && same < now.length - 1 && old[same] === now[same]) same += 1;
  const changed = `${old.slice(same).join('/')} => ${now.slice(same).join('/')}`;
  return same === 0 ? changed : `${old.slice(0, same).join('/')}/{${changed}}`;
}

/** What a file that is made is: git's mode, which a patch without `diff --git` does not have. */
const madeAs = (mode: string | undefined): Message => (mode === '120000' ? message('new symbolic link')
  : mode === '160000' ? message('new submodule')
    : mode === '100755' ? message('new file, executable') : message('new file'));

/**
 * The files from the three `patchReads`; empty when they do not fit together, so that nothing is applied on them. A name
 * can hold a newline and the words of another line, so the summary is read from its start, file by file, and each line
 * is compared whole with the names from `-z`.
 */
export function patchFiles(now: string, before: string, summary: string): PatchedFile[] {
  const old = [...new Set(numstatPaths(before))];
  let rest = summary;
  const take = (line: string): boolean => {
    if (!rest.startsWith(line)) return false;
    rest = rest.slice(line.length);
    return true;
  };
  /** The groups of `pattern` at the start of the rest, when `tail` ends that line. */
  const read = (pattern: RegExp, tail: string): string[] | undefined => {
    const found = pattern.exec(rest);
    return found && take(`${found[0]}${tail}\n`) ? found.slice(1) : undefined;
  };
  const files = numstatPaths(now).map((path): PatchedFile | null => {
    const made = read(/^ create (?:mode (\d+) )?/, path);
    if (made) return { path, from: path, what: madeAs(made[0]) };
    if (read(/^ delete (?:mode (\d+) )?/, path)) return { path, from: path, what: message('deleted') };
    const verb = /^ (rename|copy) /.exec(rest);
    if (verb) {
      const fits = old.filter((from) => rest.startsWith(`${verb[0]}${renameText(from, path)} (`));
      if (fits.length > 1) return null;
      const [from] = fits;
      if (from !== undefined) {
        take(`${verb[0]}${renameText(from, path)}`);
        if (!read(/^ \(\d+%\)/, '')) return null;
        const mode = read(/^ mode change (\d+ => \d+)/, '')?.[0];
        if (verb[1] === 'copy') return { path, from, what: mode === undefined ? message('copied from {0}', from) : message('copied from {0}, mode {1}', from, mode) };
        return { path, from, what: mode === undefined ? message('renamed from {0}', from) : message('renamed from {0}, mode {1}', from, mode) };
      }
    }
    const rewritten = take(` rewrite ${path}`);
    if (rewritten && !read(/^ \(\d+%\)/, '')) return null;
    const mode = read(/^ mode change (\d+ => \d+)/, rewritten ? '' : ` ${path}`)?.[0];
    return { path, from: path, what: mode === undefined ? null : message('mode {0}', mode) };
  });
  return rest === '' && files.every((file) => file !== null && old.includes(file.from)) ? files as PatchedFile[] : [];
}

/** `path` for `--include`, which takes a pattern: each character that a pattern gives a meaning, as itself. */
export const includeArgs = (paths: readonly string[]): string[] => paths.flatMap((path) => ['--include', path.replace(/[\\*?[]/g, '\\$&')]);

/**
 * How many leading path components to strip (REQ-SHV-021), from the paths at `-p1`.
 *
 * The specification calls this per-file base-path correction; git spells it `-p<n>`. Measured: a patch
 * whose paths all gained one extra directory fails `git apply --check` outright and succeeds
 * with `-p2`.
 *
 * The candidate strip levels are tried in order and the caller runs `--check` for each, which
 * is the only honest way to choose — the paths in a patch are strings, and whether they match
 * the working tree is a question only the working tree can answer.
 */
export function stripCandidates(paths: readonly string[]): number[] {
  // `-p1` first, because that is what a git-generated patch wants and trying anything else
  // first would find a wrong match in a repository that happens to contain the shorter path.
  return Array.from({ length: Math.max(1, ...paths.map((path) => path.split('/').length)) }, (_unused, index) => index + 1);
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
    ? ['diff', ...PATCH_SOURCE_OPTIONS, '--binary', '-R', '--end-of-options', change.left, change.right, ...scope]
    : ['format-patch', '-1', '--stdout', '--binary', '--end-of-options', change.right, ...scope];
}

/** The default name: `<short hash>-<subject slug>.patch`, the slug at most 50 characters. */
export function patchFileName(hash: string, subject: string): string {
  const slug = subject.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50).replace(/-$/, '');
  return `${hash.slice(0, 8)}${slug ? `-${slug}` : ''}.patch`;
}

/**
 * Options for every diff a patch is built from: a user's `diff.external`
 * replaced the output with another program's, and `color.ui=always` put escape codes in it, so
 * every patch action read "nothing unstaged"; a textconv driver turns a file into something
 * else. Placed straight after `diff` / `show`.
 */
export const PATCH_SOURCE_OPTIONS: readonly string[] = ['--no-ext-diff', '--no-color', '--no-textconv'];
