/**
 * What kind of conflict this is, and what can be done about it (REQ-CNF-002).
 *
 * REQ-CNF-002 is a prohibition as much as a requirement: *"Add/add and delete/modify
 * conflicts MUST NOT be presented as ordinary content conflicts, because the three-way text
 * merge does not apply to them."* A delete/modify has no third pane to show — one side has no
 * file at all — so offering "Merge" there opens a merge tool on nothing.
 *
 * The codes are git's own, measured on 2.55 from `git status --porcelain=v2` after a merge
 * that produced one of each:
 *
 * | code | situation |
 * |---|---|
 * | `UU` | both sides changed the contents |
 * | `AA` | both sides added a file that did not exist before |
 * | `DU` | we deleted it, they changed it |
 * | `UD` | they deleted it, we changed it |
 * | `DD` | both sides deleted it, in ways git could not reconcile |
 *
 * Deleting the same file on both sides is **not** a conflict — measured, git resolves it
 * silently — which is why `DD` is rare rather than the obvious counterpart of `AA`.
 */

export type ConflictKind = 'both-modified' | 'both-added' | 'both-deleted' | 'deleted-by-you' | 'deleted-by-them';

/** The specification's `conflicts.type.*` vocabulary, verified. */
export const CONFLICT_LABELS: Record<ConflictKind, string> = {
  'both-modified': 'both modified',
  'both-added': 'both added',
  'both-deleted': 'both deleted',
  'deleted-by-you': 'deleted by you',
  'deleted-by-them': 'deleted by them',
};

export function conflictKind(code: string): ConflictKind {
  switch (code.toUpperCase()) {
    case 'AA': return 'both-added';
    case 'DD': return 'both-deleted';
    case 'DU': return 'deleted-by-you';
    case 'UD': return 'deleted-by-them';
    // `AU` and `UA` are the add/modify pair, which git reports when one side added a file the
    // other also produced by a rename. They are content conflicts in every way that matters.
    default: return 'both-modified';
  }
}

export function conflictLabel(code: string): string {
  return CONFLICT_LABELS[conflictKind(code)];
}

/**
 * The actions a conflict of this kind can actually offer.
 *
 * `merge` is absent wherever there is no text to merge. REQ-CNF-002's acceptance names the
 * replacement explicitly: *"A delete/modify conflict offers Keep Deleted / Keep Modified
 * rather than a text merge."*
 */
interface ConflictActions {
  readonly yours: string;
  readonly theirs: string;
  /** `null` where a three-way text merge does not apply. */
  readonly merge: string | null;
}

export function actionsFor(kind: ConflictKind): ConflictActions {
  switch (kind) {
    case 'deleted-by-you':
      // We deleted it; they changed it. The choice is the deletion or their file.
      return { yours: 'Keep Deleted', theirs: 'Keep Modified', merge: null };
    case 'deleted-by-them':
      return { yours: 'Keep Modified', theirs: 'Keep Deleted', merge: null };
    case 'both-deleted':
      return { yours: 'Keep Deleted', theirs: 'Keep Deleted', merge: null };
    case 'both-added':
      // Two unrelated files at one path. A three-way merge has no common ancestor to work
      // from, so the honest offer is one file or the other.
      return { yours: 'Accept Yours', theirs: 'Accept Theirs', merge: null };
    default:
      return { yours: 'Accept Yours', theirs: 'Accept Theirs', merge: 'Merge' };
  }
}

/**
 * REQ-CNF-003: resolve by taking one side wholesale.
 *
 * `git checkout --ours|--theirs` followed by `git add`, exactly as the requirement spells it.
 * Both take a path list, so a multi-selection is one pair of commands rather than a loop.
 */
export function acceptArgs(side: 'ours' | 'theirs', paths: readonly string[]): string[][] {
  return [
    ['checkout', `--${side}`, '--', ...paths],
    // No `--end-of-options` on `add`: measured on git 2.55, `add` and `rm` — the two whose
    // primary operand is a pathspec — treat everything after it as a path, so the `--`
    // itself becomes one: `fatal: pathspec '--' did not match any files`. `checkout` has none
    // either: git 2.25 to 2.29 read it as a revision (`invalid reference`, `notOptions`).
    ['add', '--', ...paths],
  ];
}

/**
 * A deletion is accepted with `git rm`, not `git checkout`.
 *
 * There is no content to check out. Measured on git 2.55, per conflict code:
 *
 * | code | `checkout --ours` | `checkout --theirs` |
 * |---|---|---|
 * | `DU` (we deleted) | exit 1, `error: path '<p>' does not have our version` | exit 0 |
 * | `UD` (they deleted) | exit 0 | exit 1, `... does not have their version` |
 * | `AA` | exit 0 | exit 0 |
 *
 * So the side that deleted the file cannot be checked out at all, and taking it means
 * removing the file and staging that removal.
 */
export function acceptDeletionArgs(paths: readonly string[]): string[][] {
  // No `--end-of-options`, for the same reason `add` omits it. Measured on git 2.55:
  // `git rm -f --end-of-options -- <path>` is `fatal: pathspec '--' did not match any
  // files`, and `git rm --end-of-options -f -- <path>` is `fatal: pathspec '-f' ...` — for
  // the commands whose primary operand *is* a pathspec, the terminator ends option parsing
  // completely, so `--` and even `-f` become paths. `--` still separates them, which is the
  // protection that matters here.
  return [['rm', '-f', '--', ...paths]];
}

/**
 * The commands that resolve one conflict, given its kind and the side chosen.
 *
 * The single place that knows a deletion is resolved differently from content — a caller
 * that reached for `acceptArgs` unconditionally would hit the measured error above on
 * exactly the two conflict kinds REQ-CNF-002 singles out.
 */
export function resolveArgs(
  kind: ConflictKind,
  side: 'yours' | 'theirs',
  paths: readonly string[],
): string[][] {
  const deleting =
    (kind === 'deleted-by-you' && side === 'yours') ||
    (kind === 'deleted-by-them' && side === 'theirs') ||
    kind === 'both-deleted';
  if (deleting) return acceptDeletionArgs(paths);
  return acceptArgs(side === 'yours' ? 'ours' : 'theirs', paths);
}

/** A conflict with a deleted side: no text to merge, so Keep Modified and Keep Deleted (REQ-CNF-002). */
export function isDeletion(kind: ConflictKind): boolean {
  return kind === 'deleted-by-you' || kind === 'deleted-by-them' || kind === 'both-deleted';
}

/**
 * REQ-CNF-034: Keep Modified and Keep Deleted as git's side, per file, from its kind: the side that still has the
 * file is the modified one. Null where the keep does not apply (no deleted side, or both deleted and Keep Modified).
 */
export function keepSide(keep: 'modified' | 'deleted', kind: ConflictKind): 'yours' | 'theirs' | null {
  if (kind === 'deleted-by-you') return keep === 'modified' ? 'theirs' : 'yours';
  if (kind === 'deleted-by-them') return keep === 'modified' ? 'yours' : 'theirs';
  if (kind === 'both-deleted') return keep === 'deleted' ? 'yours' : null;
  return null;
}
