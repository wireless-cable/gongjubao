/**
 * Synced scrolling from lines as drawn (REQ-DIF-053).
 *
 * Not `lineHeight × line`: a line drawn taller than the default (a wrapped line, a CONFLICT box
 * standing in for thirty base lines) puts every line after it lower than that formula says, and
 * the middle of the scrolled column would face the wrong line in the others.
 * Here each column says where its line boundaries are drawn, the middle of the scrolled column is
 * turned into a (fractional) line through those, mapped through the alignment, and turned back
 * into a position through the other column's own boundaries.
 *
 * Monotonic by construction: the boundaries only go down, `mapLine` never goes back, so a lower
 * point in one column is never a higher one in another and two bands cannot cross. At either end
 * a column stops at its own end (the scroll position is clamped) rather than overshooting.
 */

/** Where one column draws its lines, in its scroll content's pixels. */
export interface ColumnGeometry {
  /** Lines in the column; boundaries run from 0 (top of the first) to `lines` (bottom of the last). */
  readonly lines: number;
  /** The top of line `line` (zero-based); `top(lines)` is the bottom of the last line. Non-decreasing. */
  top(line: number): number;
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
}

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

/** The fractional line at content height `y`: inside a line, the share of its height above `y`. */
export function lineAtY(column: ColumnGeometry, y: number): number {
  const { lines } = column;
  if (lines <= 0) return 0;
  if (y <= column.top(0)) return 0;
  if (y >= column.top(lines)) return lines;
  let low = 0;
  let high = lines;
  // The last boundary at or above `y`.
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (column.top(middle) <= y) low = middle;
    else high = middle;
  }
  const from = column.top(low);
  const height = column.top(low + 1) - from;
  return low + (height > 0 ? (y - from) / height : 0);
}

/** The content height of fractional line `line`. */
export function yAtLine(column: ColumnGeometry, line: number): number {
  if (column.lines <= 0) return column.top(0);
  const at = clamp(line, 0, Math.max(0, column.lines));
  const whole = Math.min(Math.floor(at), Math.max(0, column.lines - 1));
  const from = column.top(whole);
  return from + (at - whole) * (column.top(whole + 1) - from);
}

/** The line at the middle of a column's view (REQ-DIF-053's sync point). */
export function middleLine(column: ColumnGeometry): number {
  return lineAtY(column, column.scrollTop + column.clientHeight / 2);
}

/**
 * The scroll position that puts `line` of `target` at the middle of its view, clamped to what the
 * column can scroll to.
 */
export function scrollTopFor(target: ColumnGeometry, line: number): number {
  const wanted = yAtLine(target, line) - target.clientHeight / 2;
  return clamp(wanted, 0, Math.max(0, target.scrollHeight - target.clientHeight));
}

/**
 * Line boundaries of a column whose lines may share one drawn block (a widget that replaces a
 * range, a fold): `blockOf(line)` is the block holding that line, with its first and last line and
 * its top and bottom. The lines it holds share its height evenly, so they keep distinct, ordered
 * positions instead of all sitting at the block's top.
 */
export function evenTop(
  lines: number,
  blockOf: (line: number) => { firstLine: number; lastLine: number; top: number; bottom: number },
): (line: number) => number {
  return (line) => {
    if (lines <= 0) return 0;
    if (line >= lines) return blockOf(lines - 1).bottom;
    const block = blockOf(line);
    const count = block.lastLine - block.firstLine + 1;
    return block.top + ((line - block.firstLine) / count) * (block.bottom - block.top);
  };
}
