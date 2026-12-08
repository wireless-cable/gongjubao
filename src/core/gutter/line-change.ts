/**
 * The change the inline widget was opened on (REQ-EDT-007).
 *
 * VS Code's quick-diff widget invokes a `scm/change/title` command with
 * `(uri, changes, index)` — verified against the shipped built-in Git extension, whose
 * handler is `async stageChange(uri, changes, index)` and which matches the widget's
 * resource by `uri.toString()`. `changes` is VS Code's own `LineChange[]`, computed from
 * the same `QuickDiffProvider` we register, and `index` says which one the widget is on.
 *
 * Pure, because the whole risk here is off-by-one and the deletion case, and both are
 * cheaper to get right against a table than against a running editor.
 */

/** VS Code's `LineChange`, structurally — it is not in the public type surface. */
export interface LineChange {
  originalStartLineNumber: number;
  originalEndLineNumber: number;
  modifiedStartLineNumber: number;
  modifiedEndLineNumber: number;
}

/** A 1-based, inclusive range of lines on the modified side. */
export interface LineRange {
  start: number;
  end: number;
}

/**
 * Where a change sits in the file as it is now.
 *
 * A pure deletion has nothing on the modified side, and VS Code says so by setting
 * `modifiedEndLineNumber` to 0; `modifiedStartLineNumber` is then the line the deleted
 * text used to follow. Anchoring there is the same choice WP-1.8 made for a deletion
 * hunk: it occupies no line of its own, so it is addressed by the line beside it.
 */
export function rangeOfChange(change: LineChange): LineRange {
  const start = Math.max(1, change.modifiedStartLineNumber);
  // `start` is at least 1, so a deletion's `modifiedEndLineNumber` of 0 clamps to `start`
  // on its own — the anchoring described above, with no branch of its own to test.
  const end = Math.max(start, change.modifiedEndLineNumber);
  return { start, end };
}

/** Whether a value is a `LineChange`, without trusting the caller. */
export function isLineChange(value: unknown): value is LineChange {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.originalStartLineNumber === 'number' &&
    typeof candidate.originalEndLineNumber === 'number' &&
    typeof candidate.modifiedStartLineNumber === 'number' &&
    typeof candidate.modifiedEndLineNumber === 'number'
  );
}

/**
 * The line range a `scm/change/title` invocation is about, or null if this is not one.
 *
 * The same command answers the widget and the editor, so it has to be able to tell which
 * it is being called as. An index outside the array is not a widget call either: acting
 * on the wrong change is worse than doing nothing and saying so.
 */
export function rangeFromInvocation(changes: unknown, index: unknown): LineRange | null {
  if (!Array.isArray(changes) || typeof index !== 'number' || !Number.isInteger(index)) return null;
  // Redundant with the shape guard below, and kept anyway: an index outside the array
  // yields `undefined`, which `isLineChange` rejects, so both bounds and the guard return
  // null for every input. No test can cover this bound; one that appears to is measuring the
  // other guard.
  if (index < 0 || index >= changes.length) return null;
  const change: unknown = changes[index];
  return isLineChange(change) ? rangeOfChange(change) : null;
}
