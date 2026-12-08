/**
 * The log's selection (REQ-LOG-116).
 *
 * @covers REQ-LOG-116
 *
 * These are the first tests in this project that can put **two** hashes in front of the
 * commit menu. `COMMIT_MENU` has carried `Compare Versions` with `selection: 'two'` since
 * WP-3.6, `selectionMode()` has returned a compare mode for two hashes, and
 * `offersCompareVersions()` has returned true for exactly that — and none of it was
 * reachable, because the webview held one hash and the protocol carried one hash. So the
 * rule was correct and unevaluated for three phases.
 */

import { describe, it, expect } from 'vitest';
import { nextSelection, selectionForMenu, NO_SELECTION, MAX_SELECTION } from '../src/core/log/selection.ts';
import { selectionMode } from '../src/core/log/details.ts';
import { resolveCommitMenu } from '../src/core/log/commit-menu.ts';

/** Five commits, newest first, as the log shows them. */
const ORDER = ['aaa', 'bbb', 'ccc', 'ddd', 'eee'];
const at = (...hashes) => ({ selection: hashes, anchor: hashes.at(-1) ?? null });

describe('UT-LOG-116 — clicking a row, with and without modifiers', () => {
  it('replaces the selection on a plain click', () => {
    expect(nextSelection(NO_SELECTION, 'bbb', {}, ORDER)).toEqual(at('bbb'));
    expect(nextSelection(at('bbb'), 'ddd', {}, ORDER)).toEqual(at('ddd'));
    expect(nextSelection(at('bbb', 'ccc'), 'eee', {}, ORDER)).toEqual(at('eee'));
  });

  it('clears when the only selected row is activated again', () => {
    // REQ-LOG-110, and it predates this: without it the details pane could not be closed for
    // the rest of the session. Kept, because multi-select must not take a behaviour away.
    expect(nextSelection(at('bbb'), 'bbb', {}, ORDER)).toEqual(NO_SELECTION);
    // But not when it is one of several — that would make a plain click on a two-row
    // selection do nothing visible while silently discarding the other row.
    expect(nextSelection(at('bbb', 'ccc'), 'bbb', {}, ORDER)).toEqual(at('bbb'));
  });

  it('adds and removes with the toggle modifier', () => {
    expect(nextSelection(at('bbb'), 'ddd', { toggle: true }, ORDER))
      .toEqual({ selection: ['bbb', 'ddd'], anchor: 'ddd' });
    expect(nextSelection(at('bbb', 'ddd'), 'bbb', { toggle: true }, ORDER))
      .toEqual({ selection: ['ddd'], anchor: 'bbb' });
    // Toggling the last one out leaves nothing selected, and that is not an error state.
    expect(nextSelection(at('bbb'), 'bbb', { toggle: true }, ORDER))
      .toEqual({ selection: [], anchor: 'bbb' });
  });

  it('takes the range between the anchor and the row, in either direction', () => {
    expect(nextSelection(at('bbb'), 'ddd', { extend: true }, ORDER).selection)
      .toEqual(['bbb', 'ccc', 'ddd']);
    expect(nextSelection(at('ddd'), 'bbb', { extend: true }, ORDER).selection)
      .toEqual(['bbb', 'ccc', 'ddd']);
  });

  it('keeps the anchor where it was, so a range can be dragged back', () => {
    // Moving the anchor to the far end is the bug every list implementation writes once:
    // the second Shift-click then extends from the wrong place and the range jumps.
    const first = nextSelection(at('bbb'), 'eee', { extend: true }, ORDER);
    expect(first.anchor).toBe('bbb');
    expect(nextSelection(first, 'ccc', { extend: true }, ORDER).selection).toEqual(['bbb', 'ccc']);
  });

  it('extends from the row itself when there is no anchor to extend from', () => {
    expect(nextSelection(NO_SELECTION, 'ccc', { extend: true }, ORDER)).toEqual(at('ccc'));
  });

  it('refuses a hash the log is not showing', () => {
    // The page is not trusted to name a row that is not there (REQ-ARC-030), and a selection
    // holding a hash no row carries would render as a selection the user cannot see or clear.
    expect(nextSelection(at('bbb'), 'not-a-row', {}, ORDER)).toEqual(at('bbb'));
    expect(nextSelection(NO_SELECTION, 'not-a-row', { toggle: true }, ORDER)).toEqual(NO_SELECTION);
  });

  it('is bounded, because it crosses the webview seam', () => {
    const many = Array.from({ length: MAX_SELECTION + 50 }, (_, index) => `h${index}`);
    const full = { selection: many.slice(0, MAX_SELECTION), anchor: many[0] };
    expect(nextSelection(full, many[MAX_SELECTION], { toggle: true }, many)).toEqual(full);
    // A range longer than the bound is truncated rather than refused: the user asked for
    // something reasonable and got the first 500 of it, which is a better answer than none.
    expect(nextSelection({ selection: [many[0]], anchor: many[0] }, many.at(-1), { extend: true }, many)
      .selection).toHaveLength(MAX_SELECTION);
  });
});

describe('UT-LOG-116 — the menu acts on the selection the user can see', () => {
  it('keeps a selection the right-clicked row is part of', () => {
    // What makes "select two, right-click either, Compare Versions" work at all.
    const two = { selection: ['bbb', 'ddd'], anchor: 'ddd' };
    expect(selectionForMenu(two, 'bbb', ORDER)).toEqual(two);
    expect(selectionForMenu(two, 'ddd', ORDER)).toEqual(two);
  });

  it('replaces a selection the right-clicked row is outside', () => {
    expect(selectionForMenu({ selection: ['bbb', 'ddd'], anchor: 'ddd' }, 'aaa', ORDER))
      .toEqual(at('aaa'));
  });
});

describe('UT-LOG-116 — Compare Versions becomes reachable', () => {
  const menuFor = (selection) => resolveCommitMenu({
    selectionCount: selection.length,
    parents: ['parent'],
    onCurrentBranch: true,
    operation: 'none',
    available: new Set(['gongjubao.compareVersions']),
    branch: 'main',
    pushed: false,
    protectedPatterns: [],
    abbreviated: 'bbb',
  }).find((item) => item.id === 'gongjubao.compareVersions');

  it('is enabled for exactly two, and says why for anything else', () => {
    // **This assertion could not have been written before this module existed.** The rule has
    // been in `COMMIT_MENU` since WP-3.6 and nothing could produce a selection of two to
    // evaluate it against.
    const two = nextSelection(at('bbb'), 'ddd', { toggle: true }, ORDER).selection;
    expect(two).toHaveLength(2);
    expect(menuFor(two)?.enabled).toBe(true);
    expect(menuFor(two)?.reason).toBe(null);

    expect(menuFor(['bbb'])?.enabled).toBe(false);
    expect(menuFor(['bbb'])?.reason).not.toBe(null);
    expect(menuFor(['bbb', 'ccc', 'ddd'])?.enabled).toBe(false);
  });

  it('reaches the compare mode the details pane has been waiting for', () => {
    const two = nextSelection(at('ddd'), 'bbb', { toggle: true }, ORDER).selection;
    expect(two).toEqual(['ddd', 'bbb']);
    const mode = selectionMode(two);
    expect(mode.kind === 'compare').toBe(true);

    // **`selectionMode` reads the list back-to-front**: `left` is `hashes[1]` and `right` is
    // `hashes[0]`, so the *first* commit selected is the right-hand side. Asserted here as
    // the fact it is, because this is the first test that could ever observe it — and it is
    // the wrong way round for a user, who clicks the older commit first and means "what
    // changed from this one to that one". Ordering the pair by position in the log rather
    // than by click order belongs to REQ-LOG-117, which is what reads this mode; the rule is
    // recorded here so that change is made deliberately rather than by accident.
    expect(mode).toEqual({ kind: 'compare', left: 'bbb', right: 'ddd' });
  });
});
