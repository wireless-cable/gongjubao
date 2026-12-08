/**
 * The graph is a column with a bottom, and it scrolls (REQ-LOG-114).
 *
 * @covers REQ-LOG-114, REQ-LOG-003
 */

import { describe, it, expect } from 'vitest';
import {
  graphColumn, clampGraphScroll, GRAPH_MIN_WIDTH, LANE_WIDTH, TEXT_MIN_WIDTH,
  rowLaneExtent, textOffset, fullRefsPlacement,
} from '../src/core/log/column.ts';
import { isMergeCommit } from '../src/core/log/columns.ts';
import { layout } from '../src/core/log/layout.ts';

/** The pane the defect was measured in: an 852 px panel divided between two views. */
const LOG_PANE = 427;

describe('UT-LOG-114 — the graph cannot take the whole row', () => {
  it('leaves the text its floor at the width the defect was measured in', () => {
    // `torvalds/linux` lays out in 51 lanes — 728 px of padding in a 427 px pane, which is what
    // pushed the subject, the chips, the author and the date off the right edge.
    const column = graphColumn(51, LOG_PANE);
    expect(column.lanesWidth).toBe(728);
    expect(column.width).toBe(LOG_PANE - TEXT_MIN_WIDTH);
    expect(LOG_PANE - column.width).toBeGreaterThanOrEqual(TEXT_MIN_WIDTH);
    expect(column.scrollable).toBe(true);
  });

  it('reaches every lane through the scroll it offers', () => {
    // The other half of the report: the branches must be *reachable*, not merely survivable.
    const column = graphColumn(51, LOG_PANE);
    expect(column.width + column.maxScroll).toBe(column.lanesWidth);
  });

  it('takes only what the lanes need when they fit', () => {
    // `braided`: three lanes. A column padded out to a fixed width here would waste 100 px of
    // every row in the common case, which is the opposite of the requirement.
    const column = graphColumn(3, LOG_PANE);
    expect(column.width).toBe(4 * LANE_WIDTH);
    expect(column.scrollable).toBe(false);
    expect(column.maxScroll).toBe(0);
  });

  it('stops scrolling once the pane is wide enough to hold the whole graph', () => {
    // 51 lanes in a wide window: no scrollbar, because there is nothing out of reach.
    const column = graphColumn(51, 1600);
    expect(column.width).toBe(728);
    expect(column.scrollable).toBe(false);
  });

  it('keeps a commit dot in a pane too narrow for both floors', () => {
    // Something has to give below 260 + 28 px. A row with no graph at all is not a graph.
    const column = graphColumn(51, 120);
    expect(column.width).toBe(GRAPH_MIN_WIDTH);
    expect(column.scrollable).toBe(true);
  });

  it('sizes a single-lane history without a zero-width column', () => {
    expect(graphColumn(0, LOG_PANE).width).toBe(LANE_WIDTH);
    expect(graphColumn(1, LOG_PANE).width).toBe(2 * LANE_WIDTH);
  });

  it('matches the painter, which draws one lane of margin past the last one', () => {
    // The canvas is `(width + 1) * LANE_WIDTH` so the rightmost dot is not flush against the
    // subject. If these two ever disagree the graph paints under the text or short of it.
    for (const lanes of [1, 3, 27, 51]) {
      expect(graphColumn(lanes, 4000).lanesWidth).toBe((lanes + 1) * LANE_WIDTH);
    }
  });

  it('pulls a scroll offset back when the pane grows under it', () => {
    const narrow = graphColumn(51, LOG_PANE);
    const offset = narrow.maxScroll;
    expect(clampGraphScroll(offset, narrow)).toBe(offset);
    // The same offset against a pane wide enough to need none: it must collapse to zero, not
    // paint the lanes off the left of their own clip.
    expect(clampGraphScroll(offset, graphColumn(51, 1600))).toBe(0);
    expect(clampGraphScroll(-40, narrow)).toBe(0);
  });
});

/** @covers REQ-LOG-001 */
describe('UT-LOG-001 — merge rows are distinguishable', () => {
  // The rows the layout actually produces, so the predicate is tested against the real
  // shape rather than a hand-written one that could drift from it.
  const rowFor = (hash) => layout([
    { hash: 'm', parents: ['a', 'b'] },
    { hash: 'a', parents: ['c'] },
    { hash: 'b', parents: [] },
    { hash: 'c', parents: [] },
  ]).rows.find((row) => row.hash === hash);

  it('calls a two-parent commit a merge', () => {
    expect(isMergeCommit(rowFor('m'))).toBe(true);
  });

  it('does not call a one-parent commit a merge, even with lines passing it', () => {
    // `a` has a lane for `b` travelling past it — a `parentIndex` of -1, which must not
    // count. This is the case a naive `edges.length > 1` gets wrong.
    const a = rowFor('a');
    expect(a.edges.some((edge) => edge.parentIndex === -1)).toBe(true);
    expect(isMergeCommit(a)).toBe(false);
  });

  it('does not call a parentless commit a merge', () => {
    expect(isMergeCommit(rowFor('c'))).toBe(false);
  });
});

describe('UT-LOG-114 — text starts at the row\'s own lanes, not the history\'s widest', () => {
  // A three-parent merge that fans out to lane 2 and collapses back to lane 0. Both ends of
  // that shape are the cases this arithmetic exists for.
  const history = layout([
    { hash: 't', parents: ['x'] },
    { hash: 'x', parents: ['p', 'q', 'r'] },
    { hash: 'p', parents: ['z'] },
    { hash: 'q', parents: ['z'] },
    { hash: 'r', parents: ['z'] },
    { hash: 'z', parents: [] },
  ]);
  const at = (hash) => history.rows.findIndex((row) => row.hash === hash);
  const extent = (hash) => {
    const i = at(hash);
    return rowLaneExtent(history.rows[i], history.rows[i - 1]);
  };
  // A pane wide enough that the clamp is not what is being measured.
  const wide = graphColumn(history.width, 2000);

  it('indents a linear row to its own single lane', () => {
    // `t` is the tip, on lane 0 with nothing beside it — 294 px of indent before, one lane now.
    expect(extent('t')).toBe(0);
    expect(textOffset(extent('t'), wide)).toBe(LANE_WIDTH);
  });

  it('indents the merge row past every lane it fans out to', () => {
    expect(extent('x')).toBe(2);
    expect(textOffset(extent('x'), wide)).toBe(3 * LANE_WIDTH);
  });

  it('counts the segments arriving from the row above, not just the ones leaving', () => {
    // `z` is where three lanes converge. Its own lane is 0 and it has no edges of its own, so
    // its own extent is 0 — and the two curves bending into it from lanes 1 and 2 are drawn
    // across the boundary, in the top half of this very row. Indent to 0 and the subject is
    // printed straight over them.
    const i = at('z');
    expect(rowLaneExtent(history.rows[i])).toBe(0);
    expect(rowLaneExtent(history.rows[i], history.rows[i - 1])).toBe(2);
    expect(textOffset(extent('z'), wide)).toBe(3 * LANE_WIDTH);
  });

  it('never gives the text less room than REQ-LOG-114 reserved', () => {
    // 51 lanes in a 427 px pane: the column is capped, and the indent is capped with it.
    const narrow = graphColumn(51, 427);
    expect(textOffset(50, narrow)).toBe(narrow.width);
    expect(427 - textOffset(50, narrow)).toBeGreaterThanOrEqual(TEXT_MIN_WIDTH);
  });
});

describe('UT-LOG-003 — the whole ref names start at the chip and stop at the row\'s end', () => {
  // A row whose text runs from 40 px (after the lanes) to 412 px (before its right padding).
  const START = 40;
  const END = 412;

  it('starts at the chips\' own cell and may run to the row\'s end', () => {
    expect(fullRefsPlacement(120, START, END)).toEqual({ left: 0, maxWidth: END - 120 });
  });

  it('never moves left: names wider than what is left of the row are cut at its end', () => {
    // No shift over the subject; 212 px from x = 200, two lines and an ellipsis past that.
    expect(fullRefsPlacement(200, START, END)).toEqual({ left: 0, maxWidth: END - 200 });
  });

  it('never starts before the row\'s text', () => {
    expect(fullRefsPlacement(30, START, END)).toEqual({ left: START - 30, maxWidth: END - START });
  });

  it('gives nothing on a row with no text side', () => {
    expect(fullRefsPlacement(50, 60, 60)).toEqual({ left: 10, maxWidth: 0 });
  });
});
