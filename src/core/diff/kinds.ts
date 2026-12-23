/**
 * REQ-DIF-105: removed red, changed blue, added green, each from the theme. A block's
 * kind names the class its lines and its insertion line take, in every view; the stylesheet maps the
 * class to the theme's colour. REQ-DIF-100: the characters of a changed line that differ.
 */

import { lineChunks, type Chunk } from './align';

/** The class of a block's lines, on the side that holds them: `tw-delete`, `tw-insert` or `tw-replace`. */
export const lineClass = (chunk: Pick<Chunk, 'kind'>): string => `tw-${chunk.kind}`;

/** The class of the insertion line on the side that lacks the lines: their kind's colour. */
export const gapClass = (chunk: Pick<Chunk, 'kind'>): string => `tw-gap-${chunk.kind}`;

/**
 * The characters that differ between two versions of a line: what lies between their common start
 * and their common end, `[from, to)` on each side; `null` when the lines are the same.
 * ponytail: one stretch per line, as the merge view's word marks; a line with two separate edits
 * shows everything between them. Upgrade path: a character diff (`lineChunks` over characters).
 */
/**
 * A merge view side against the merged text (REQ-DIF-105): lines only on the side are added, lines only
 * in the merged text removed from the side's view, the opposite of a diff's old side.
 */
export const mergeKind = (chunk: Pick<Chunk, 'kind'>): Pick<Chunk, 'kind'> =>
  ({ kind: chunk.kind === 'delete' ? 'insert' : chunk.kind === 'insert' ? 'delete' : chunk.kind });

export function changedSpan(a: string, b: string): { a: [number, number]; b: [number, number] } | null {
  if (a === b) return null;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { a: [start, a.length - end], b: [start, b.length - end] };
}

/** A line's tokens (REQ-DIF-108): a run of letters, digits and `_`, a run of whitespace, or one other character. */
const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
const tokensOf = (text: string): string[] => text.match(TOKEN) ?? [];
/** Where each token starts, and the line's length last; linear (a copy per token was quadratic on a long line). */
export function offsetsOf(tokens: readonly string[]): number[] {
  const out = [0];
  for (const token of tokens) out.push(out[out.length - 1]! + token.length);
  return out;
}

/**
 * Past this many characters a line is not compared within itself (REQ-DIF-100, REQ-DIF-108): its changed characters
 * are not marked, it is marked whole, and it is paired by offset. A minified file is one line of a million characters,
 * and the token diff of two such lines froze the page and filled its memory.
 */
export const MAX_MARKED_LINE = 10_000;
const tooLong = (line: string): boolean => line.length > MAX_MARKED_LINE;

/**
 * REQ-DIF-108: what changed between two versions of a line, `[from, to)` ranges on each side, by token:
 * a changed whitespace run is marked whole (indentation counts), and a word replaced by one word is narrowed to the
 * characters that differ (REQ-DIF-100's `808` in `8080` → `9090`). Empty ranges are left out.
 */
export function changedRanges(a: string, b: string): { a: [number, number][]; b: [number, number][] } {
  const out: { a: [number, number][]; b: [number, number][] } = { a: [], b: [] };
  if (a === b) return out;
  if (tooLong(a) || tooLong(b)) return { a: a === '' ? [] : [[0, a.length]], b: b === '' ? [] : [[0, b.length]] };
  const [ta, tb] = [tokensOf(a), tokensOf(b)];
  const [oa, ob] = [offsetsOf(ta), offsetsOf(tb)];
  for (const chunk of lineChunks(ta, tb)) {
    let ra: [number, number] = [oa[chunk.a[0]]!, oa[chunk.a[1]]!];
    let rb: [number, number] = [ob[chunk.b[0]]!, ob[chunk.b[1]]!];
    const one = chunk.a[1] - chunk.a[0] === 1 && chunk.b[1] - chunk.b[0] === 1;
    if (one && !/^\s/.test(ta[chunk.a[0]]!) && !/^\s/.test(tb[chunk.b[0]]!)) {
      const span = changedSpan(ta[chunk.a[0]]!, tb[chunk.b[0]]!)!;
      ra = [ra[0] + span.a[0], ra[0] + span.a[1]];
      rb = [rb[0] + span.b[0], rb[0] + span.b[1]];
    }
    if (ra[1] > ra[0]) out.a.push(ra);
    if (rb[1] > rb[0]) out.b.push(rb);
  }
  return out;
}

/** How alike two lines are, 0 to 1, by the characters of their non-whitespace tokens that are kept (REQ-DIF-108). */
function likeness(a: string, b: string): number {
  const [ta, tb] = [tokensOf(a).filter((t) => !/^\s/.test(t)), tokensOf(b).filter((t) => !/^\s/.test(t))];
  const total = ta.join('').length + tb.join('').length;
  if (total === 0) return 1;
  let changed = 0;
  for (const chunk of lineChunks(ta, tb)) changed += ta.slice(chunk.a[0], chunk.a[1]).join('').length + tb.slice(chunk.b[0], chunk.b[1]).join('').length;
  return (total - changed) / total;
}

/** Two lines at least this alike are the same line changed (REQ-DIF-108). */
const ALIKE = 0.5;
/** Past this many line pairs a block is paired by offset, as before (REQ-DIF-108's bound). */
const PAIR_CELLS = 2500;
/** REQ-DIF-129: past this many characters in a block (both sides) its lines are paired by offset, not by likeness. */
export const PAIR_CHARS = 200_000;
const charsOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + line.length, 0);

/**
 * REQ-DIF-108: the lines of a replaced block paired by likeness, in order (the pairing with the most
 * likeness, each pair at least `ALIKE`), so a line deleted at the top does not shift every line after it onto its
 * neighbour. `[i, j]`: line `i` of `a` became line `j` of `b`; a line in no pair was deleted or added.
 * ponytail: O(n·m) likeness; a block over `PAIR_CELLS` pairs or `PAIR_CHARS` characters, or with a line over
 * `MAX_MARKED_LINE`, keeps the offset pairing.
 */
export function pairLines(a: readonly string[], b: readonly string[]): [number, number][] {
  if (a.length * b.length > PAIR_CELLS || a.some(tooLong) || b.some(tooLong) || charsOf(a) + charsOf(b) > PAIR_CHARS) return Array.from({ length: Math.min(a.length, b.length) }, (_, i) => [i, i] as [number, number]);
  const like = a.map((x) => b.map((y) => likeness(x, y)));
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const pair = like[i]![j]! >= ALIKE ? like[i]![j]! + best[i + 1]![j + 1]! : -1;
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, pair);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (like[i]![j]! >= ALIKE && best[i]![j] === like[i]![j]! + best[i + 1]![j + 1]!) pairs.push([i++, j++]);
    else if (best[i]![j] === best[i + 1]![j]) i++;
    else j++;
  }
  return pairs;
}

/** A line's marks in a replaced block: its changed `[from, to)` ranges, or `'whole'` for a line in no pair. */
export type LineMarks = [number, number][] | 'whole';

/**
 * REQ-DIF-108, REQ-DIF-123: what to mark in each line of a replaced block, `a` and `b` its lines on each side: a paired
 * line its `changedRanges` against its pair, a line in no pair `'whole'`, drawn as a whole line so a run of them is
 * one continuous area.
 */
export function blockMarks(a: readonly string[], b: readonly string[]): { a: LineMarks[]; b: LineMarks[] } {
  const out = { a: a.map((): LineMarks => 'whole'), b: b.map((): LineMarks => 'whole') };
  for (const [i, j] of pairLines(a, b)) {
    // A line too long to compare within stays marked whole.
    if (tooLong(a[i]!) || tooLong(b[j]!)) continue;
    const ranges = changedRanges(a[i]!, b[j]!);
    out.a[i] = ranges.a;
    out.b[j] = ranges.b;
  }
  return out;
}

/**
 * REQ-DIF-123: a line's class on one side of the two-column diff or a merge view side, which takes VS Code's diff
 * colours: a changed line is `tw-old` (the removed colour) on the older side `a`, `tw-new` (the inserted colour) on `b`.
 */
export const sideClass = (chunk: Pick<Chunk, 'kind'>, side: 'a' | 'b'): string =>
  chunk.kind === 'replace' ? `tw-replace ${side === 'a' ? 'tw-old' : 'tw-new'}` : lineClass(chunk);

/** Class names joined with spaces, the empty ones left out. */
export const classNames = (...names: readonly (string | false | undefined)[]): string => names.filter(Boolean).join(' ');

/** REQ-DIF-123: the corner classes of a block's line: `tw-first` on its first line, `tw-last` on its last. */
export const edgeClass = (first: boolean, last: boolean): string => classNames(first && 'tw-first', last && 'tw-last');

/**
 * The first line (1-based, on the side that has it, the new side first) of a changed block that is too long to compare
 * within itself, or null: the comparison says once that it is marked as one changed line.
 */
export function longChangedLine(chunks: readonly Chunk[], a: readonly string[], b: readonly string[]): number | null {
  for (const chunk of chunks) {
    if (chunk.kind !== 'replace') continue;
    for (const [side, lines] of [['b', b], ['a', a]] as const) {
      for (let at = chunk[side][0]; at < chunk[side][1]; at++) if (tooLong(lines[at] ?? '')) return at + 1;
    }
  }
  return null;
}
