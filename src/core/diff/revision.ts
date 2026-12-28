/**
 * Revisions, their URIs and their titles (REQ-DIF-002, REQ-DIF-004, REQ-DIF-012).
 *
 * Pure string work, so the encoding and the titling are provable without opening an
 * editor — and so the same rules apply wherever a comparison is built.
 */

import { HASH_LIKE } from '../git/object-id';
import { redactUrls } from '../git/redact';

/** A git revision; `label` names it in titles instead of its hash (a stash, by its message). */
export interface CommitRevision { kind: 'commit'; rev: string; label?: string }

/** A side of a comparison: a git revision, the index, or the file on disk. */
export type Revision =
  | CommitRevision
  | { kind: 'index' }
  | { kind: 'working' };

export const HEAD: Revision = { kind: 'commit', rev: 'HEAD' };
export const INDEX: Revision = { kind: 'index' };
export const WORKING: Revision = { kind: 'working' };

/**
 * The `git diff` arguments that compare two sides of a diff tab, left to right,
 * or null for a pair `git diff` cannot express in that direction. A side the extension did not
 * open (a plain `file:` document) is the working tree.
 *
 * The index is a side of its own: `HEAD` against the index is `--cached HEAD`, and the index
 * against the working tree is no revision at all. With only commits passed, the Staged pane
 * (`HEAD` | index) would be `git diff HEAD` — `HEAD` against the working tree — and Revert This
 * Hunk there would take the unstaged lines in the same hunk with it.
 */
export function diffSpecs(left: Revision, right: Revision): { flags: string[]; revs: string[] } | null {
  // `flags` go before `--end-of-options`, `revs` after it.
  if (left.kind === 'commit' && right.kind === 'commit') return { flags: [], revs: [left.rev, right.rev] };
  if (left.kind === 'commit' && right.kind === 'index') return { flags: ['--cached'], revs: [left.rev] };
  if (left.kind === 'commit' && right.kind === 'working') return { flags: [], revs: [left.rev] };
  if (left.kind === 'index' && right.kind === 'working') return { flags: [], revs: [] };
  // The same pairs the other way round: `-R` keeps left → right.
  if (left.kind === 'index' && right.kind === 'commit') return { flags: ['--cached', '-R'], revs: [right.rev] };
  if (left.kind === 'working' && right.kind === 'commit') return { flags: ['-R'], revs: [right.rev] };
  if (left.kind === 'working' && right.kind === 'index') return { flags: ['-R'], revs: [] };
  return null;
}

/**
 * The `git show` spec for a revision and path.
 *
 * `:0:<path>` is the index entry — how a staged version is read without writing it out.
 * The working tree has no spec: it is read from disk.
 */
/**
 * Where git stops reading arguments as options (REQ-GIT-020).
 *
 * A ref name may begin with `-`. `git branch` refuses to create one, but the plumbing
 * does not, so a repository can ship `refs/heads/--output=/home/you/.bashrc` and
 * `for-each-ref --format=%(refname:short)` — which is how the branch picker is filled —
 * echoes it verbatim. Passed where a revision belongs, git read it as an option and
 * overwrote the file. Measured on git 2.55: without this the target was replaced with
 * diff output and the command exited 0; with it, the file was untouched.
 *
 * `--` is not the same thing. It separates *paths* from revisions; only this stops an
 * argument after it being read as an option. Available since git 2.24, below this
 * project's 2.25 floor.
 */
export const END_OF_OPTIONS = '--end-of-options';

/** A revision git would read as an option, whoever supplied it. */
export function isOptionLike(revision: string): boolean {
  return revision.startsWith('-');
}

export function showSpec(revision: Revision, path: string): string | null {
  switch (revision.kind) {
    case 'commit':
      return `${revision.rev}:${path}`;
    case 'index':
      return `:0:${path}`;
    case 'working':
      return null;
  }
}

/** Short form for a title: seven characters, as git itself abbreviates. */
export function shortRev(revision: Revision): string {
  switch (revision.kind) {
    case 'commit':
      return revision.label ?? (HASH_LIKE.test(revision.rev) ? revision.rev.slice(0, 7) : revision.rev);
    case 'index':
      return 'Staged';
    case 'working':
      return 'Local';
  }
}

function describeRevision(revision: Revision): string {
  return revision.kind === 'commit' ? `revision ${revision.rev}` : shortRev(revision).toLowerCase();
}

/**
 * The tab title (REQ-DIF-004).
 *
 * Both sides named, so a diff of `a1b2c3d` against the working tree is distinguishable
 * from one of `a1b2c3d` against `e4f5g6h` — which is the acceptance criterion, and the
 * reason the basename alone will not do.
 */
export function diffTitle(path: string, left: Revision, right: Revision, leftPath = path): string {
  const name = path.split('/').at(-1) ?? path;
  const renamed = leftPath !== path ? ` ← ${leftPath.split('/').at(-1)}` : '';
  return `${name}${renamed} (${shortRev(left)} ↔ ${shortRev(right)})`;
}

/** The full paths and revisions, for the tooltip REQ-DIF-004 asks for. */
export function diffTooltip(path: string, left: Revision, right: Revision, leftPath = path): string {
  return [
    `${leftPath} — ${describeRevision(left)}`,
    `${path} — ${describeRevision(right)}`,
  ].join('\n');
}

// --- URI encoding (REQ-DIF-002) ----------------------------------------------------

export const SCHEME = 'gongjubao-git';

export interface DocumentRef {
  /** Absolute repository root — a document must know which repository it came from. */
  repositoryRoot: string;
  /** Repository-relative path. */
  path: string;
  revision: Revision;
}

/** Query part of the URI, so the path stays readable in the tab. */
export function encodeQuery(ref: DocumentRef): string {
  const query = new URLSearchParams({ root: ref.repositoryRoot, kind: ref.revision.kind });
  if (ref.revision.kind === 'commit') query.set('rev', ref.revision.rev);
  return query.toString();
}

export function decodeQuery(path: string, query: string): DocumentRef {
  const params = new URLSearchParams(query);
  const kind = params.get('kind') ?? 'commit';
  const revision: Revision =
    kind === 'index' ? INDEX : kind === 'working' ? WORKING : { kind: 'commit', rev: params.get('rev') ?? 'HEAD' };
  return {
    repositoryRoot: params.get('root') ?? '',
    // An annotate tab's path carries its title (see `titledRevision`); the file is in the query.
    path: params.get('path') ?? path.replace(/^\//, ''),
    revision,
  };
}

/**
 * The address of a revision document whose tab reads `<file> @ <short hash>` (REQ-BLM-010).
 * VS Code titles a tab with its URI's last path segment and offers no API to set it,
 * so the title goes in the path and the file's own path in the query, where `decodeQuery` reads
 * it first. The suffix also hides the extension, so the caller sets the document's language.
 */
export function titledRevision(ref: DocumentRef & { revision: { kind: 'commit'; rev: string } }): { path: string; query: string } {
  const query = new URLSearchParams(encodeQuery(ref));
  query.set('path', ref.path);
  return { path: `/${ref.path} @ ${ref.revision.rev.slice(0, 8)}`, query: query.toString() };
}

// --- Rename following (REQ-DIF-012) -------------------------------------------------

/**
 * `git diff -M --name-status -z <from> <to>` — the arguments whose output tells us which
 * path a file had before a rename.
 */
export function renameProbeArgs(from: string, to: string): string[] {
  return ['diff', '-M', '--name-status', '-z', END_OF_OPTIONS, from, to];
}

/**
 * Find the former path of `path` in a NUL-delimited `--name-status` listing.
 *
 * A rename record is three fields: `R<score>`, the old path, the new path. Without this
 * a file renamed between the two revisions diffs as an add against a delete, which is
 * exactly what REQ-DIF-012 forbids.
 */
export function formerPath(records: readonly string[], path: string): string | null {
  for (let i = 0; i < records.length; i++) {
    const field = records[i];
    if (field === undefined || field === '') continue;
    if (!/^R\d*$/.test(field)) continue;

    const from = records[i + 1];
    const to = records[i + 2];
    i += 2;
    if (to === path && from !== undefined) return from;
  }
  return null;
}

/**
 * A failure's message, in a form safe to put in front of a user (REQ-DIF-044).
 *
 * `unknown` because that is what `catch` gives, and a thrown non-`Error` is not exotic: the
 * platform rejects with strings, and `executeCommand` can reject with a bare object. Bounded
 * because the message reaches a notification, and an unbounded one from a rejected promise
 * makes a dialog nobody can dismiss.
 */
export function reasonFor(error: unknown): string {
  const text = error instanceof Error
    ? error.message
    : typeof error === 'string' ? error : String(error);
  const trimmed = redactUrls(text.trim());
  if (trimmed === '') return 'the editor gave no reason';
  return trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed;
}
