/**
 * How much of the row the graph may take (REQ-LOG-114).
 *
 * The lanes are painted on one canvas (REQ-ARC-034), so the graph is not a flex sibling of the
 * subject — it is `padding-left` on the row, and padding does not yield. Measured on the
 * generated projects: `torvalds/linux` lays out in **51 lanes**, which is 728 px of padding in
 * a Log pane that measures **427 px**. Every text column was pushed off the right edge, and
 * `#scroller` is `overflow-x: hidden`, so none of it could be scrolled back.
 *
 * This is the arithmetic that stops it. It lives here rather than in the webview because it is
 * the whole of the rule and the webview is where it cannot be tested.
 */

/** Pixels per lane, matching the canvas painter's own constant. */
export const LANE_WIDTH = 14;

/**
 * The width the text side of a row keeps whatever the graph wants.
 *
 * Not a proportion. A fraction of a narrow pane is still too little to read a subject in, and a
 * fraction of a wide one gives away space the graph could have used; a floor says the thing the
 * requirement actually says — ref chips and a subject stay legible — at every pane width.
 */
export const TEXT_MIN_WIDTH = 260;

/** The graph keeps at least one lane and its margin, so a row never loses its commit dot. */
export const GRAPH_MIN_WIDTH = 2 * LANE_WIDTH;

export interface GraphColumn {
  /** What the lanes need, in pixels — the canvas's own width. */
  readonly lanesWidth: number;
  /** What the column is given: the row's `padding-left`, and the clip the canvas sits in. */
  readonly width: number;
  /** Whether the column has to scroll to reach the rest of the lanes. */
  readonly scrollable: boolean;
  /** How far the column may be scrolled — 0 when everything fits. */
  readonly maxScroll: number;
}

/**
 * Size the graph column for a pane.
 *
 * `lanes` is the layout's width, the count of lanes in use; the canvas draws one extra
 * lane-width of margin so the rightmost dot is not flush against the text, which is why
 * `lanesWidth` is `(lanes + 1)`.
 */
export function graphColumn(lanes: number, paneWidth: number): GraphColumn {
  const lanesWidth = Math.max(1, lanes + 1) * LANE_WIDTH;
  // A pane too narrow to hold both floors gives the graph its minimum and lets the text have
  // the remainder: something has to give, and a row with no commit dot is not a graph at all.
  const available = Math.max(GRAPH_MIN_WIDTH, paneWidth - TEXT_MIN_WIDTH);
  const width = Math.min(lanesWidth, available);
  return {
    lanesWidth,
    width,
    scrollable: lanesWidth > width,
    maxScroll: Math.max(0, lanesWidth - width),
  };
}

/**
 * Keep a scroll offset inside a column that has just been resized.
 *
 * A pane widened while the graph was scrolled to its right end would otherwise keep an offset
 * larger than the column can now travel, and paint the lanes off the left of their own clip.
 */
export function clampGraphScroll(offset: number, column: GraphColumn): number {
  return Math.min(Math.max(0, offset), column.maxScroll);
}

/** As much of a row as the lane arithmetic needs: its own lane, and the segments drawn in it. */
interface RowLanes {
  readonly lane: number;
  readonly edges: readonly { readonly fromLane: number; readonly toLane: number }[];
}

/**
 * The rightmost lane this row actually draws in.
 *
 * `graphColumn` sizes the column for the *widest* point of the whole loaded history, which is
 * what the canvas needs and what the text does not: a linear stretch under one 20-lane merge
 * section had its subjects pushed 294 px right to clear lanes that stretch never used.
 *
 * `above` is the row before this one and is not optional detail. A segment is drawn from the
 * centre of its row to the centre of the next, so it crosses the boundary — the row it lands
 * on is covered by it exactly as much as the row it left, and indenting text to this row's
 * edges alone would put a subject over a curve arriving from the one above.
 */
export function rowLaneExtent(row: RowLanes, above?: RowLanes): number {
  let extent = row.lane;
  for (const source of above ? [row, above] : [row]) {
    for (const edge of source.edges) extent = Math.max(extent, edge.fromLane, edge.toLane);
  }
  return extent;
}

/**
 * Where a row's text starts: hard against its own lanes, never past the column.
 *
 * The clamp is REQ-LOG-114's floor and is not negotiable — a row whose graph is wider than the
 * column gets the column, and the text keeps `TEXT_MIN_WIDTH` as it always did. Everything
 * narrower than that simply stops paying for lanes it does not use.
 *
 * Deliberately independent of the graph's horizontal scroll. REQ-LOG-114 scrolls the canvas
 * and leaves the subjects where they are, and a text column that slid about under a scrollbar
 * meant for the lanes would be the `overflow-x` behaviour that requirement exists to avoid.
 */
export function textOffset(extent: number, column: GraphColumn): number {
  return Math.min(column.width, (extent + 1) * LANE_WIDTH);
}

/**
 * Where a row's whole ref names go when they are shown over its other cells.
 *
 * The chips stay in their own column, two lines at most; on hover the strip with the names in
 * full is drawn over the cells beside it. It starts where the chips start (it
 * never moves left over the subject), never before the row's text, and stops at the row's end:
 * names wider than what is left wrap to two lines there and end in an ellipsis. `left` is
 * relative to the chips' cell, which is the strip's positioning box.
 */
export function fullRefsPlacement(
  cellLeft: number, textStart: number, textEnd: number,
): { left: number; maxWidth: number } {
  const start = Math.max(textStart, cellLeft);
  return { left: start - cellLeft, maxWidth: Math.max(0, textEnd - start) };
}
