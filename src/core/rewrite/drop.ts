/**
 * Drop Commits (REQ-RWR-004).
 *
 * The confirmation the specification requires, and the range arithmetic that removes the commits.
 *
 * **A contiguous run is dropped with one `git rebase --onto`, and no sequence editor.**
 * Measured on git 2.55: `git rebase --onto <oldest>^ <newest>` replays everything after
 * `<newest>` onto the parent of `<oldest>`, removing the run, and leaves HEAD attached to
 * the branch it started on. That covers one commit and any unbroken selection.
 *
 * A **non-contiguous** selection needs the rebase todo rewritten, which needs
 * `GIT_SEQUENCE_EDITOR` pointing at a program — machinery that belongs with WP-4.4's
 * interactive rebase editor rather than duplicated here. `contiguousRange` returns `null`
 * for that case and `NON_CONTIGUOUS` says so plainly. Dropping the commits one at a time
 * instead would be wrong, not merely slower: each rebase rewrites every commit after it, so
 * the second hash in the selection no longer exists by the time its turn comes.
 */

import { message, type Message } from '../l10n/message';

/**
 * REQ-RWR-004's verified strings.
 *
 * The `{0}` / `{1}` shape and the `<b>` around the branch are the specification's; the markup is
 * dropped because VS Code's modal takes plain text, and inventing a different sentence would
 * lose the point of quoting a verified one.
 */
export function dropConfirmation(count: number, branch: string | null): Message {
  // The count agrees inside each sentence rather than being built once above them: these
  // are two separate translations, and a shared "3 commits" fragment is a noun phrase a
  // translator cannot decline for the position it lands in.
  if (branch === null) {
    return message('The repository is in the detached HEAD state. Do you want to drop {0}'
      + ' {0,choice,1#commit|2#commits}?', count);
  }
  return message('Do you want to drop {0} {0,choice,1#commit|2#commits} from the {1} branch?',
    count, branch);
}

export const DROP_TITLE = 'Drop Commits';

/** REQ-RWR-004: "MAY be suppressible by setting". §19.2 already named it, so that name wins. */
export const DROP_CONFIRMATION_SETTING = 'confirmDropCommits';

export const NON_CONTIGUOUS =
  'Drop Commits can remove a single commit or an unbroken run of the branch\'s own commits. Select commits that are next to each other in the log and did not come in through a merge, or use Interactively Rebase from Here… to drop scattered ones.';

/** A merge in the selection: dropping it would also remove every commit it brought in, which nobody selected. */
export function dropMerge(commit: string): Message {
  return message('Drop Commits cannot remove the merge {0}: that would also remove the commits it brought in. Use Interactively Rebase from Here… instead.', commit);
}

interface DropRange {
  /** The oldest selected commit — the replay starts at its parent. */
  readonly oldest: string;
  /** The newest selected commit — everything after it is replayed. */
  readonly newest: string;
}

/** A commit on the branch's own line, with how many parents it has. */
export interface LineCommit {
  readonly hash: string;
  readonly parents: number;
}

/**
 * `git rev-list --first-parent --parents HEAD`, newest first: the branch's own line, each commit followed by its
 * parents (all of them: `--parents` names a merge's second parent too, measured on git 2.56).
 */
export function firstParentLine(listing: string): LineCommit[] {
  return listing.split('\n').map((line) => line.trim().split(/\s+/)).filter((fields) => fields[0])
    .map((fields) => ({ hash: fields[0] as string, parents: fields.length - 1 }));
}

/** The first selected commit that is a merge on the line, if any. */
export function selectedMerge(line: readonly LineCommit[], selected: readonly string[]): string | undefined {
  const wanted = new Set(selected);
  return line.find((commit) => wanted.has(commit.hash) && commit.parents > 1)?.hash;
}

/**
 * The range to drop or fold, or `null` when the selection is not an unbroken run of the branch's own commits.
 *
 * `line` is the branch's first-parent line, newest first (`firstParentLine`). Contiguity is read there, not in
 * `rev-list HEAD`'s date order, which interleaves both sides of a merge: there C, M and S2 of
 * `A - B - M(B) - C - D` looked unbroken and `--onto S2^ C` took B, never selected, off the branch. A commit that came in through a merge is not on the line, so it is refused, and
 * so is a merge: `--onto M^ M` would remove the commits it brought in too. What is left is a chain of one-parent
 * commits, each the parent of the one above it, so `<oldest>^..<newest>` is exactly the selection.
 */
export function contiguousRange(
  line: readonly LineCommit[],
  selected: readonly string[],
): DropRange | null {
  if (selected.length === 0) return null;
  const wanted = new Set(selected);
  const positions = line
    .map((commit, index) => (wanted.has(commit.hash) ? index : -1))
    .filter((index) => index >= 0);

  // Every selected commit has to be on this branch's line at all. A selection containing a commit the line
  // does not list is not a gap, it is a different question, and silently dropping the ones we recognise
  // would remove commits the user did not choose.
  if (positions.length !== wanted.size) return null;
  if (selectedMerge(line, selected) !== undefined) return null;

  const first = positions[0] as number;
  const last = positions[positions.length - 1] as number;
  if (last - first + 1 !== positions.length) return null;

  return { newest: (line[first] as LineCommit).hash, oldest: (line[last] as LineCommit).hash };
}

/**
 * The rebase that removes the range.
 *
 * `--onto <oldest>^ <newest>`. The parent is spelled with `^` in the argument rather than
 * resolved first, so the two halves cannot disagree about which commit they mean.
 */
export function dropRangeArgs(range: DropRange, updateRefsKnown = false): string[] {
  // With `rebase.updateRefs` (git 2.38) the rebase also moves other branches pointing into the replayed
  // commits (measured on 2.56: a branch at a later commit moved), which a Drop of this branch's commits must not do.
  // `--no-autostash`: git's autostash gives the staging back unstaged; a dirty tree is the guard's,
  // which offers Stash and Continue.
  return ['rebase', '--no-autostash', ...(updateRefsKnown ? ['--no-update-refs'] : []), '--onto', `${range.oldest}^`, '--end-of-options', range.newest];
}

/** A root commit has no `^`, so the range cannot be expressed this way. */
export function dropReachesRoot(range: DropRange, rootCommits: readonly string[]): boolean {
  return rootCommits.includes(range.oldest);
}

export const DROP_INCLUDES_ROOT =
  'Drop Commits cannot remove the first commit in the repository, which has no parent to replay onto.';

export function dropNotification(count: number): Message {
  return message('Dropped {0} {0,choice,1#commit|2#commits}.', count);
}
