/**
 * What clicking a row does to the log's selection (REQ-LOG-116).
 *
 * Pure, and separate from the webview, because the interesting part is not the DOM — it is
 * the three-way rule about which modifier does what, and the fact that **Compare Versions
 * exists only for a selection of exactly two**. That rule was written in `COMMIT_MENU`
 * (`selection: 'two'`), in `selectionMode()` and in `offersCompareVersions()` long before
 * anything could produce two hashes, so it had never once been evaluated against a real
 * selection. This is the piece that was missing.
 *
 * The order is meaningful and is the order of *selection*, not of the log. `selectionMode`
 * reads a two-element list as `{ left: hashes[1], right: hashes[0] }` — the most recently
 * added is the right-hand side — so a user who selects an older commit and then a newer one
 * gets "what changed from the old to the new", which is the direction they asked for.
 */

/**
 * How many commits may be selected at once.
 *
 * A bound rather than none, because the selection crosses the webview seam and
 * [REQ-ARC-030](#4-architecture) treats a webview message as untrusted input: without one, a
 * page could ask the extension to resolve a menu against a hundred thousand hashes. 500 is
 * far past any selection a person makes by hand and far short of anything that costs time.
 */
export const MAX_SELECTION = 500;

/** Which modifier the pointer or keyboard carried. */
export interface SelectModifiers {
  /** `Ctrl` on Windows and Linux, `Cmd` on macOS: add this row, or take it out again. */
  readonly toggle?: boolean;
  /** `Shift`: everything between the anchor and this row. */
  readonly extend?: boolean;
}

export interface SelectionState {
  /** In the order they were selected. Empty means nothing is selected. */
  readonly selection: readonly string[];
  /** The row a `Shift` range extends from, or `null`. */
  readonly anchor: string | null;
}

export const NO_SELECTION: SelectionState = { selection: [], anchor: null };

/**
 * The selection after a row is activated.
 *
 * `order` is the hashes as the log currently shows them, which a range needs and the other
 * two cases ignore. A hash the log does not contain cannot be selected — the page is not
 * trusted to name a row that is not there.
 */
export function nextSelection(
  state: SelectionState,
  hash: string,
  modifiers: SelectModifiers,
  order: readonly string[],
): SelectionState {
  if (!order.includes(hash)) return state;

  if (modifiers.extend && state.anchor !== null) {
    const from = order.indexOf(state.anchor);
    const to = order.indexOf(hash);
    if (from < 0) return { selection: [hash], anchor: hash };
    const [low, high] = from <= to ? [from, to] : [to, from];
    // The anchor stays where it was: dragging a range back and forth from one anchor is the
    // behaviour every list has, and moving the anchor to the far end would make the second
    // Shift-click extend from the wrong place.
    return { selection: order.slice(low, high + 1).slice(0, MAX_SELECTION), anchor: state.anchor };
  }

  if (modifiers.toggle) {
    const without = state.selection.filter((candidate) => candidate !== hash);
    // Taking a row out is not the same as clearing: the anchor follows the row the user
    // last touched either way, so the next Shift-click extends from where they are looking.
    if (without.length !== state.selection.length) {
      return { selection: without, anchor: hash };
    }
    if (state.selection.length >= MAX_SELECTION) return state;
    return { selection: [...state.selection, hash], anchor: hash };
  }

  // A plain activation replaces the selection — except on the one row that is already the
  // whole selection, where it clears it. That is REQ-LOG-110: activating the selected row
  // again closes the details pane, which was otherwise unclosable for the session.
  if (state.selection.length === 1 && state.selection[0] === hash) return NO_SELECTION;
  return { selection: [hash], anchor: hash };
}

/**
 * The selection a context menu should act on.
 *
 * Right-clicking *inside* a selection keeps it — which is what makes "select two, then
 * right-click either one, then Compare Versions" work at all. Right-clicking outside it
 * replaces it, because a menu resolved against rows the user cannot see is a menu that acts
 * somewhere they are not looking.
 */
export function selectionForMenu(
  state: SelectionState,
  hash: string,
  order: readonly string[],
): SelectionState {
  if (state.selection.includes(hash)) return state;
  return nextSelection(state, hash, {}, order);
}
