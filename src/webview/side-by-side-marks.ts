/**
 * The side-by-side diff's line colours (REQ-DIF-071), out of `side-by-side.ts` to keep it under 500 lines,
 * as `merge-marks.ts` is for the merge view: a field the alignment replaces, and each side's lines.
 */

import { RangeSet, RangeSetBuilder, StateEffect, StateField, type Text } from '@codemirror/state';
import { EditorView, Decoration, GutterMarker, gutterLineClass, type DecorationSet } from '@codemirror/view';
import type { Chunk } from '../core/diff/align';
import { gapClass, blockMarks, sideClass, edgeClass, classNames } from '../core/diff/kinds';

export const setMarks = StateEffect.define<DecorationSet>();
export const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, transaction) => {
    for (const effect of transaction.effects) if (effect.is(setMarks)) return effect.value;
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * One side's decorations by kind (REQ-DIF-105, REQ-DIF-123): removed, changed or added lines, a changed line in its
 * side's colour, each block's first and last line named for its corners, the insertion line in the kind of the lines
 * this side lacks, and in a changed block the characters that differ from the line it became on the other side, paired
 * by likeness (REQ-DIF-100, REQ-DIF-108), `other` being that side's text. A line in no pair takes the strong colour as
 * a line class, not a mark, so it covers the whole line height and a run of them has no gaps.
 */
export function decorationsFor(doc: Text, side: 'a' | 'b', chunks: readonly Chunk[], other: readonly string[] = []): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const lines = doc.lines;
  const strong = side === 'a' ? 'tw-text-removed' : 'tw-text-inserted';
  const mark = Decoration.mark({ class: strong });
  for (const chunk of chunks) {
    const [start, end] = chunk[side];
    if (start === end) {
      // An insertion point: the other side has lines this one lacks.
      const at = Math.min(start + 1, lines);
      const line = doc.line(Math.max(1, at));
      builder.add(line.from, line.from, Decoration.line({ class: `${start >= lines ? 'tw-gap-below' : 'tw-gap-above'} ${gapClass(chunk)}` }));
      continue;
    }
    const [from, to] = chunk[side === 'a' ? 'b' : 'a'];
    const own: string[] = [];
    for (let index = start; index < end && index < lines; index++) own.push(doc.line(index + 1).text);
    const marks = chunk.kind === 'replace' ? blockMarks(own, other.slice(from, to)).a : [];
    for (let index = start; index < end && index < lines; index++) {
      const line = doc.line(index + 1);
      const ranges = marks[index - start] ?? [];
      const last = Math.min(end, lines) - 1;
      builder.add(line.from, line.from, Decoration.line({ class: classNames(sideClass(chunk, side), edgeClass(index === start, index === last), ranges === 'whole' && strong) }));
      if (ranges !== 'whole') for (const [at, until] of ranges) builder.add(line.from + at, line.from + until, mark);
    }
  }
  return builder.finish();
}

/** REQ-DIF-128: the current change's lines in a column, `[from, to)` 0-based; null for none. */
export const setCurrentLines = StateEffect.define<readonly [number, number] | null>();
const CURRENT_LINE = new (class extends GutterMarker {
  override elementClass = 'side-by-side-current-line';
})();
/** The class on the gutter of the current change's lines, so their numbers are drawn bold in the active colour. */
export const currentLines = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update: (value, transaction) => {
    for (const effect of transaction.effects) {
      if (!effect.is(setCurrentLines)) continue;
      const doc = transaction.state.doc;
      const [from, to] = effect.value ?? [0, 0];
      const lines: number[] = [];
      for (let line = from; line < Math.min(to, doc.lines); line++) lines.push(line);
      return RangeSet.of(lines.map((line) => CURRENT_LINE.range(doc.line(line + 1).from)));
    }
    return value.map(transaction.changes);
  },
  provide: (field) => gutterLineClass.from(field),
});
