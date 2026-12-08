/**
 * The change map (REQ-DIF-059): a strip beside the right-most
 * column's scrollbar with one mark per changed block of the whole file, and the part in view.
 *
 * Computed from the block list, never from the lines, so a file of 100 000 lines costs what its
 * blocks cost. Positions are in the strip's pixels; lines are zero-based, `end` exclusive.
 */

import { mapLine, type Chunk } from './align';

export type MapKind = 'insert' | 'delete' | 'replace' | 'conflict';

/** A changed block in the mapped column's lines. A conflict may be `resolved` (drawn dimmed). */
export interface MapBlock {
  readonly start: number;
  readonly end: number;
  readonly kind: MapKind;
  readonly resolved?: boolean;
}

/** A mark on the strip: where, how tall, and how it is drawn. */
export interface MapMark {
  readonly kind: MapKind;
  readonly resolved?: boolean;
  readonly top: number;
  readonly height: number;
}

/** A mark is never thinner than this, so a one-line change in a long file stays visible. */
export const MIN_MARK = 2;

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

/** A span of lines as a span of the strip: its first line over the line count, at least `MIN_MARK` tall. */
export function mapSpan(start: number, end: number, lines: number, height: number): { top: number; height: number } {
  const scale = height / Math.max(1, lines);
  const tall = Math.min(height, Math.max(MIN_MARK, (end - start) * scale));
  return { top: clamp(start * scale, 0, Math.max(0, height - tall)), height: tall };
}

/** Every block's mark. */
export function mapMarks(blocks: readonly MapBlock[], lines: number, height: number): MapMark[] {
  return blocks.map(({ start, end, kind, resolved }) => ({ kind, ...(resolved === undefined ? {} : { resolved }), ...mapSpan(start, end, lines, height) }));
}

/** The (fractional) line at strip height `y`, for a click or a drag. */
export function lineAtMap(y: number, lines: number, height: number): number {
  return height <= 0 ? 0 : clamp((y / height) * lines, 0, lines);
}

/** Diff chunks as map blocks, on one side; an insert and a delete are coloured alike (REQ-DIF-051). */
export function chunkBlocks(chunks: readonly { kind: string; a: readonly [number, number]; b: readonly [number, number] }[], side: 'a' | 'b'): MapBlock[] {
  return chunks.map((chunk) => ({ start: chunk[side][0], end: chunk[side][1], kind: chunk.kind === 'replace' ? 'replace' : chunk.kind === 'delete' ? 'delete' : 'insert' }));
}

/**
 * The three-pane view's blocks, in pane `pane`'s lines (every pane has a map), so
 * every change of the file is on each: the right (Local) pane's own differences from the middle and
 * the left pair's carried over through the right pair's alignment; the left pane's the other way
 * round; the middle pane both pairs, already in its lines.
 */
export function threeWayBlocks([left, right]: readonly [readonly Chunk[], readonly Chunk[]], pane: 0 | 1 | 2 = 2): MapBlock[] {
  const through = (pair: readonly Chunk[], from: 'a' | 'b') => (block: MapBlock) => ({ ...block, start: mapLine(pair, block.start, from), end: mapLine(pair, block.end, from) });
  if (pane === 1) return [...chunkBlocks(left, 'b'), ...chunkBlocks(right, 'a')];
  if (pane === 0) return [...chunkBlocks(left, 'a'), ...chunkBlocks(right, 'a').map(through(left, 'b'))];
  return [...chunkBlocks(right, 'b'), ...chunkBlocks(left, 'b').map(through(right, 'a'))];
}

/**
 * Whether a chunk's lines on `side` (the merged `b` by default) meet an open conflict's `[first, last]`,
 * which draws it as a conflict instead.
 */
export function inOpenBox(chunk: Chunk, open: readonly (readonly [number, number])[], side: 'a' | 'b' = 'b'): boolean {
  const [from, to] = chunk[side];
  return open.some(([a, b]) => from < b && to > a) || (from === to && open.some(([a, b]) => from >= a && from <= b));
}

/**
 * The merge view's blocks, in the right column's lines: what its link draws (its differences from
 * the merged text, outside the open conflicts) and every conflict on its side, dimmed once resolved.
 */
export function mergeBlocks(chunks: readonly Chunk[], open: readonly (readonly [number, number])[],
  conflicts: readonly { readonly range: readonly [number, number]; readonly resolved: boolean }[]): MapBlock[] {
  return [
    ...chunkBlocks(chunks.filter((chunk) => !inOpenBox(chunk, open)), 'a'),
    ...conflicts.map(({ range, resolved }) => ({ start: range[0], end: range[1], kind: 'conflict' as const, resolved })),
  ];
}

/**
 * The merge view's Merged column, in its own lines: where it differs from either
 * side (each pair is `side → merged`), outside the open conflicts, and every conflict box, dimmed once resolved.
 */
export function mergedBlocks(pairs: readonly (readonly Chunk[])[], open: readonly (readonly [number, number])[],
  boxes: readonly { readonly range: readonly [number, number]; readonly resolved: boolean }[]): MapBlock[] {
  return [
    ...pairs.flatMap((chunks) => chunkBlocks(chunks.filter((chunk) => !inOpenBox(chunk, open)), 'b')),
    ...boxes.map(({ range, resolved }) => ({ start: range[0], end: range[1], kind: 'conflict' as const, resolved })),
  ];
}

/**
 * The merge view's Base column, in its lines: what each side changed from it (each pair is
 * `base → side`), outside the open conflicts, and every conflict over its base lines (`ConflictInfo.baseRange`),
 * dimmed once resolved, as the other columns draw it.
 */
export function baseBlocks(pairs: readonly (readonly Chunk[])[], open: readonly (readonly [number, number])[] = [],
  conflicts: readonly { readonly range: readonly [number, number]; readonly resolved: boolean }[] = []): MapBlock[] {
  return [
    ...pairs.flatMap((chunks) => chunkBlocks(chunks.filter((chunk) => !inOpenBox(chunk, open, 'a')), 'a')),
    ...conflicts.map(({ range, resolved }) => ({ start: range[0], end: range[1], kind: 'conflict' as const, resolved })),
  ];
}
