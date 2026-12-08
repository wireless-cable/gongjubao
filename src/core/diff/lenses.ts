/**
 * The lenses a working-tree diff carries (REQ-DIF-047, REQ-DIF-049).
 *
 * The reference implementation puts a checkbox per difference in the diff's gutter. Both
 * gutter menu ids VS Code has for that are proposed — `diffEditor/gutter/hunk` and
 * `diffEditor/gutter/selection`, measured in 1.136.1 — so the stable variant reaches the
 * same two commands through a CodeLens per hunk, which `diffEditor.codeLens` governs, and
 * through `editor/lineNumber/context`.
 *
 * **There is no second inclusion model.** REQ-CMT-023 says the index is what decides what
 * will be committed, so the header lens counts what git counts: `N changes · M staged`.
 * A checkbox meaning "included in this commit" would be a third state between the working
 * tree and the index, and the two answers would disagree the first time anything else
 * staged a file.
 *
 * Pure: the placements and the counts are arithmetic over a parsed diff, and that is the
 * half that is worth a table rather than a running editor.
 */

import { hunkRanges } from '../gutter/hunks';
import { selectionFromRanges } from '../patch/build';
import { message, type Message } from '../l10n/message';
import type { FilePatch, Hunk } from '../patch/parse';
import type { LineChange, LineRange } from '../gutter/line-change';

/** What a lens offers, and what it is given when clicked. */
interface DiffLens {
  /** 1-based line on the modified side the lens sits above. */
  line: number;
  title: Message;
  /**
   * The command id, or `null` for the header, which is a count and not an action.
   * A `CodeLens` with no command renders as plain text, which is exactly the counter.
   */
  command: string | null;
  /**
   * The `(uri, changes, index)` invocation the command already understands
   * (REQ-EDT-007), so the lens adds a *route* and not a second way to build a patch.
   */
  change: LineChange | null;
}

/** REQ-DIF-047's counter. `staged` is what `git diff --cached` reports, never our own tally. */
interface DiffCounts {
  changes: number;
  staged: number;
}

/** The hunk's extent as VS Code's quick diff would describe it. */
export function changeOf(file: FilePatch, index: number): LineChange | null {
  const range = hunkRanges(file)[index];
  const hunk = range?.hunk;
  if (!range || !hunk) return null;
  return {
    originalStartLineNumber: hunk.oldStart,
    // A hunk that only adds has no old-side extent; git says so with a count of 0, and
    // `originalEndLineNumber` below `originalStartLineNumber` is how VS Code says it too.
    originalEndLineNumber: hunk.oldStart + hunk.oldCount - 1,
    modifiedStartLineNumber: range.start,
    modifiedEndLineNumber: range.deletion ? 0 : range.end,
  };
}

/**
 * One lens per changed line, each staging exactly that line (REQ-DIF-049).
 *
 * Not on the gutter toolbar, which cannot do it: the toolbar renders
 * at most three buttons — `overflowBehavior: { maxItems: isSmall ? 1 : 3 }` in the 1.136.1
 * bundle — and `contributes.menus` is static, so an N-line hunk cannot grow N buttons. A lens
 * is the surface that *can* vary with the content.
 *
 * **Added lines only.** A removed line occupies no line on the modified side, so a lens for
 * one would sit on top of whichever line now follows it, and several removals in a row would
 * stack on the same line with nothing to tell them apart. The hunk's own Stage covers those.
 */
export const UNCHECKED = '$(circle-large-outline)';
export const CHECKED = '$(pass-filled)';

export function lineLenses(file: FilePatch, staged = false): DiffLens[] {
  const lenses: DiffLens[] = [];
  for (const hunk of file.hunks) {
    let newLine = hunk.newStart;
    for (const line of hunk.lines) {
      if (line.kind === 'no-newline') continue;
      if (line.kind === 'context') { newLine += 1; continue; }
      if (line.kind === 'removed') continue;
      lenses.push({
        line: newLine,
        // A toggle, so the glyph says which way it is *now* and clicking it says the other.
        title: message(staged ? CHECKED : UNCHECKED),
        command: staged ? 'gongjubao.unstageChange' : 'gongjubao.stageChange',
        change: {
          originalStartLineNumber: hunk.oldStart,
          // No old-side extent: this stages an addition, and git says so with a count of 0.
          originalEndLineNumber: hunk.oldStart - 1,
          modifiedStartLineNumber: newLine,
          modifiedEndLineNumber: newLine,
        },
      });
      newLine += 1;
    }
  }
  return lenses;
}

/**
 * The header, then Stage and Rollback per hunk (Rollback, not Discard: DESIGN.md D2).
 *
 * The header sits on line 1 whether or not a change does, because a count that disappears
 * when the first hunk is further down reads as "nothing to count".
 */
export function diffLenses(file: FilePatch | null, counts: DiffCounts): DiffLens[] {
  const lenses: DiffLens[] = [{
    line: 1,
    // Substitution runs before the choice form is expanded, so `{0}` inside an alternative
    // is the count itself — see `core/l10n/render.ts`. The `0#` alternative is not
    // decoration: ICU picks the *first* alternative below every threshold, so a two-form
    // `1#change|2#changes` reads "0 change" — caught by its own test, not by review.
    title: message('{0} {0,choice,0#changes|1#change|2#changes} · {1} staged', counts.changes, counts.staged),
    command: null,
    change: null,
  }];

  if (file === null || file.binary) return lenses;

  hunkRanges(file).forEach((range, index) => {
    const change = changeOf(file, index);
    if (!change) return;
    // Above the first *changed* line, not above the hunk. A hunk begins three lines of
    // context earlier, so a lens on `range.start` sits in unchanged text and reads as
    // belonging to the line above the one it acts on.
    const line = changedExtent(range.hunk)?.start ?? range.start;
    lenses.push(
      { line, title: message('Stage'), command: 'gongjubao.stageChange', change },
      { line, title: message('Rollback'), command: 'gongjubao.rollbackChange', change },
    );
  });
  return lenses;
}

/**
 * REQ-DIF-049: what an empty selection acts on, and the sentence that says so.
 *
 * With no selection the gesture takes the whole hunk under the caret — a caret names a
 * position and not an extent — and must name what it took, so that an accidental empty
 * selection never quietly stages more than the user pointed at.
 */
export function fallbackRange(file: FilePatch, line: number): LineRange | null {
  // Which hunk the caret is in is asked of `selectionFromRanges` rather than of the hunk's
  // extent, because that is the function that decides what will be staged — including its
  // rule that a deleted line answers to the position it occupied. A second opinion here
  // would name one hunk in the message and stage another.
  const [index] = selectionFromRanges(file, [{ start: line, end: line }]).hunks;
  if (index === undefined) return null;
  const hunk = file.hunks.find((candidate) => candidate.index === index);
  return hunk ? changedExtent(hunk) : null;
}

/**
 * A hunk's changed lines on the modified side, context excluded.
 *
 * The hunk's *extent* is three lines wider at each end, and naming that in the message
 * would report "lines 1–7" for a change to lines 2–6 — which is the over-statement the
 * message exists to prevent. Caught by its own tier-2 case, not by review.
 */
function changedExtent(hunk: Hunk): LineRange | null {
  let newLine = hunk.newStart;
  let first: number | null = null;
  let last = 0;
  const touch = (line: number): void => {
    first = first === null ? line : Math.min(first, line);
    last = Math.max(last, line);
  };

  for (const line of hunk.lines) {
    if (line.kind === 'no-newline') continue;
    if (line.kind === 'context') { newLine += 1; continue; }
    // A removed line occupies no line of its own and is anchored at the position it held,
    // which is where the caret sits when a user points at "the deleted line".
    touch(newLine);
    if (line.kind === 'added') newLine += 1;
  }
  return first === null ? null : { start: first, end: last };
}

export function fallbackNotice(range: LineRange): Message {
  return range.start === range.end
    ? message('No selection, so the change at line {0} was staged.', range.start)
    : message('No selection, so the change at lines {0}–{1} was staged.', range.start, range.end);
}
