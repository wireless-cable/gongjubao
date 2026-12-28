/**
 * The three-pane comparison's model (REQ-DIF-050…055): everything the page draws, computed
 * here so that it is tested without a browser. The webview (`src/webview/three-way.ts`) only
 * turns these answers into elements.
 */

import { lineChunks, mapLine, type Chunk } from './align';

export type PaneIndex = 0 | 1 | 2;
export type LineKind = 'insert' | 'delete' | 'replace' | 'conflict';

export interface ThreeWayPane {
  readonly title: string;
  readonly text: string;
  readonly readOnly: boolean;
}

export interface ThreeWayData {
  readonly panes: readonly [ThreeWayPane, ThreeWayPane, ThreeWayPane];
  /** Changed blocks between panes 0↔1 and 1↔2 (REQ-DIF-051). */
  readonly links: readonly [readonly Chunk[], readonly Chunk[]];
  /** The conflict view colours a middle line changed on both sides as a conflict. */
  readonly conflicts: boolean;
}

/** Lines as the panes show them: a final newline does not make an empty last line. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Whether two texts show the same lines, whatever their line ends are. */
export const sameLines = (a: string, b: string): boolean => splitLines(a).join('\n') === splitLines(b).join('\n');

export function threeWayData(
  panes: readonly [ThreeWayPane, ThreeWayPane, ThreeWayPane],
  conflicts = false,
): ThreeWayData {
  const [a, b, c] = panes.map((pane) => splitLines(pane.text)) as [string[], string[], string[]];
  return { panes, links: [lineChunks(a, b), lineChunks(b, c)], conflicts };
}

/**
 * The colour class of every line of one pane (REQ-DIF-051): the side-by-side view's `insert` and `delete` share
 * a colour, so both are reported as what they are and the stylesheet gives them one.
 */
export function lineKinds(data: ThreeWayData, pane: PaneIndex, lineCount: number): (LineKind | undefined)[] {
  const kinds: (LineKind | undefined)[] = new Array(lineCount).fill(undefined);
  // A line on only one side of a pair was removed going left to right if it is on the left,
  // and added if it is on the right.
  const mark = (chunks: readonly Chunk[], side: 'a' | 'b') => {
    for (const chunk of chunks) {
      const [start, end] = chunk[side];
      for (let line = start; line < end && line < lineCount; line += 1) {
        const kind: LineKind = chunk.kind === 'replace' ? 'replace' : side === 'b' ? 'insert' : 'delete';
        kinds[line] = data.conflicts && pane === 1 && kinds[line] !== undefined ? 'conflict' : kind;
      }
    }
  };
  if (pane === 0) mark(data.links[0], 'a');
  if (pane === 1) {
    mark(data.links[0], 'b');
    mark(data.links[1], 'a');
  }
  if (pane === 2) mark(data.links[1], 'b');
  return kinds;
}

/**
 * Insertion points (REQ-DIF-051): where a block is empty on this pane's side, the side-by-side view draws a
 * line across the pane at the place the other side's lines would go. Answered as the line
 * whose top edge carries it; `lineCount` means below the last line. Each with the kind of the lines
 * the other side has (REQ-DIF-105), for the insertion line's colour.
 */
export function gapLines(data: ThreeWayData, pane: PaneIndex): { line: number; kind: Chunk['kind'] }[] {
  const gaps = new Map<number, Chunk['kind']>();
  const mark = (chunks: readonly Chunk[], side: 'a' | 'b') => {
    for (const chunk of chunks) if (chunk[side][0] === chunk[side][1]) gaps.set(chunk[side][0], chunk.kind);
  };
  if (pane === 0) mark(data.links[0], 'a');
  if (pane === 1) {
    mark(data.links[0], 'b');
    mark(data.links[1], 'a');
  }
  if (pane === 2) mark(data.links[1], 'b');
  return [...gaps].sort(([x], [y]) => x - y).map(([line, kind]) => ({ line, kind }));
}

/**
 * Where Next and Previous Change stop (REQ-DIF-055): the first line of every changed block,
 * in the middle pane's numbering, once each and in order.
 */
export function changeStops(data: ThreeWayData): number[] {
  const stops = new Set<number>();
  for (const chunk of data.links[0]) stops.add(chunk.b[0]);
  for (const chunk of data.links[1]) stops.add(chunk.a[0]);
  return [...stops].sort((x, y) => x - y);
}

/** The next stop after `line` going `direction`, or `null` at the end (no silent wrap). */
export function nextStop(stops: readonly number[], line: number, direction: 1 | -1): number | null {
  if (direction === 1) return stops.find((stop) => stop > line) ?? null;
  return [...stops].reverse().find((stop) => stop < line) ?? null;
}

/**
 * The index of the change a step goes to, or `null` past the last or first: from change `at` when the last step went
 * there and the caret has not moved since, else from the caret's line. Two presses never stop at one change, also when
 * its line is past the column's last, where the caret cannot stand.
 */
export function nextChange(stops: readonly number[], line: number, at: number | undefined, direction: 1 | -1): number | null {
  if (at !== undefined) return stops[at + direction] === undefined ? null : at + direction;
  const stop = nextStop(stops, line, direction);
  return stop === null ? null : stops.indexOf(stop);
}

/**
 * Scroll the others to match one pane (REQ-DIF-053): `line` is the pane's sync point (the line
 * at the middle of its view, fractional), and the answer is that point in all three panes.
 * Mapped through the middle pane, as the side-by-side view chains left → middle → right.
 */
export function syncedLines(data: ThreeWayData, from: PaneIndex, line: number): [number, number, number] {
  const [left, right] = data.links;
  const middle = from === 0 ? mapLine(left, line, 'a') : from === 2 ? mapLine(right, line, 'b') : line;
  return [
    from === 0 ? line : mapLine(left, middle, 'b'),
    middle,
    from === 2 ? line : mapLine(right, middle, 'a'),
  ];
}

/**
 * One link band (REQ-DIF-052): the SVG path joining a block's lines in the left pane to its
 * lines in the right, curved as the side-by-side view's link map draws them. `yLeft`/`yRight` give where each
 * pane draws a line boundary on screen (its rows as drawn; less its scroll offset);
 * an empty side collapses to a line at its insertion point.
 */
export function bandPath(
  chunk: Chunk,
  yLeft: (line: number) => number,
  yRight: (line: number) => number,
  width: number,
): string {
  return bandBetween([yLeft(chunk.a[0]), yLeft(chunk.a[1])], [yRight(chunk.b[0]), yRight(chunk.b[1])], width);
}

/**
 * The same band from the y coordinates of its two ranges' edges, for a view that measures its
 * lines rather than assuming one height (the side-by-side view, whose editor knows each line's top).
 */
export function bandBetween([l0, l1]: [number, number], [r0, r1]: [number, number], width: number): string {
  const mid = width / 2;
  const f = (n: number) => Math.round(n * 10) / 10;
  return `M0,${f(l0)} C${f(mid)},${f(l0)} ${f(mid)},${f(r0)} ${f(width)},${f(r0)}`
    + ` L${f(width)},${f(r1)} C${f(mid)},${f(r1)} ${f(mid)},${f(l1)} 0,${f(l1)} Z`;
}
