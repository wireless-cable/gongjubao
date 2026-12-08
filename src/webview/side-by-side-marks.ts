/**
 * The side-by-side diff's line colours (REQ-DIF-071), out of `side-by-side.ts` to keep it under 500 lines,
 * as `merge-marks.ts` is for the merge view: a field the alignment replaces, and each side's lines.
 */

import { RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { EditorView, Decoration, type DecorationSet } from '@codemirror/view';
import type { Chunk } from '../core/diff/align';
import { lineClass, gapClass, blockRanges } from '../core/diff/kinds';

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
 * One side's decorations by kind (REQ-DIF-105): removed, changed or added lines, the insertion line in
 * the kind of the lines this side lacks, and in a changed block the characters that differ from the
 * line it became on the other side, paired by likeness (REQ-DIF-100, REQ-DIF-108), `other` being that side's text.
 */
export function decorationsFor(view: EditorView, side: 'a' | 'b', chunks: readonly Chunk[], other: readonly string[] = []): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const lines = view.state.doc.lines;
  for (const chunk of chunks) {
    const [start, end] = chunk[side];
    if (start === end) {
      // An insertion point: the other side has lines this one lacks.
      const at = Math.min(start + 1, lines);
      const line = view.state.doc.line(Math.max(1, at));
      builder.add(line.from, line.from, Decoration.line({ class: `${start >= lines ? 'tw-gap-below' : 'tw-gap-above'} ${gapClass(chunk)}` }));
      continue;
    }
    // REQ-DIF-100, REQ-DIF-108: in a changed block each line is compared with the line it became, paired
    // by likeness, and only what changed is marked; a line in no pair is marked whole.
    const [from, to] = chunk[side === 'a' ? 'b' : 'a'];
    const own: string[] = [];
    for (let index = start; index < end && index < lines; index++) own.push(view.state.doc.line(index + 1).text);
    const ranges = chunk.kind === 'replace' ? blockRanges(own, other.slice(from, to)).a : [];
    const mark = Decoration.mark({ class: side === 'a' ? 'tw-text-removed' : 'tw-text-inserted' });
    for (let index = start; index < end && index < lines; index++) {
      const line = view.state.doc.line(index + 1);
      builder.add(line.from, line.from, Decoration.line({ class: lineClass(chunk) }));
      for (const [at, until] of ranges[index - start] ?? []) builder.add(line.from + at, line.from + until, mark);
    }
  }
  return builder.finish();
}
