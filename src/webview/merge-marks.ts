/**
 * The merge view's decorations, out of `merge.ts` to keep it under 500 lines: the
 * CONFLICT boxes in the merged column, and the side columns' line tints, conflict lines and word
 * highlights. The side marks are built for the lines in a column's viewport only: every line of a 100 000-line file was otherwise decorated on each keystroke. The page
 * repaints them when a viewport moves.
 */

import { RangeSetBuilder, StateEffect, StateField, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import type { Chunk } from '../core/diff/align';
import { blockRanges, gapClass, lineClass, mergeKind } from '../core/diff/kinds';
import type { Side } from '../core/conflicts/merge3';
import type { MergePageData } from '../core/conflicts/merge-page';
import { boxes, type Box, type mergeModel } from './merge-state';

type Infos = ReturnType<typeof mergeModel>['infos'];

/** The red CONFLICT box over an open conflict's base text, saying each side's decision. */
class ConflictWidget extends WidgetType {
  constructor(private readonly box: Box, private readonly labels: MergePageData['labels'], private readonly leftSide: Side, private readonly infos: Infos) { super(); }
  override eq(other: ConflictWidget): boolean {
    return other.box.ours === this.box.ours && other.box.theirs === this.box.theirs && other.box.order.join() === this.box.order.join();
  }
  override toDOM(): HTMLElement {
    const element = document.createElement('div');
    element.className = 'mg-box';
    element.setAttribute('role', 'group');
    const title = document.createElement('div');
    title.className = 'mg-box-title';
    title.textContent = 'CONFLICT';
    const state = document.createElement('div');
    state.className = 'mg-box-state';
    const said = (side: Side) => `${this.labels[side].name}: ${this.box[side] === 'take' ? 'taken' : this.box[side] === 'deny' ? 'denied' : 'undecided'}`;
    state.textContent = `${said(this.leftSide)} · ${said(this.leftSide === 'ours' ? 'theirs' : 'ours')}`;
    element.append(title, state);
    if (this.infos[this.box.n]?.coarse) {
      // Past the diff's bound (LINEAR_STEPS) this part was not aligned line by line.
      const note = document.createElement('div');
      note.className = 'mg-box-note';
      note.textContent = 'Too different to align line by line here: this conflict may include lines both sides left unchanged.';
      element.append(note);
    }
    const taken = this.box.order.flatMap((side) => [...(this.infos[this.box.n]?.[side] ?? [])]);
    if (taken.length > 0) {
      const preview = document.createElement('pre');
      preview.textContent = taken.join('\n');
      element.append(preview);
    }
    element.setAttribute('aria-label', `Conflict ${this.box.n + 1}: ${state.textContent}`);
    return element;
  }
  override ignoreEvent(): boolean { return false; }
}

/** The merged column's CONFLICT boxes, one over each open conflict. */
export function conflictBoxes(labels: MergePageData['labels'], leftSide: Side, infos: Infos) {
  return EditorView.decorations.compute([boxes], (state) => {
    const builder = new RangeSetBuilder<Decoration>();
    for (const box of [...state.field(boxes)].sort((a, b) => a.from - b.from)) {
      if (box.resolved) continue;
      const widget = new ConflictWidget(box, labels, leftSide, infos);
      if (box.to > box.from) builder.add(box.from, box.to, Decoration.replace({ widget, block: true }));
      else builder.add(box.from, box.from, Decoration.widget({ widget, block: true, side: -1 }));
    }
    return builder.finish();
  });
}

export const setMarks = StateEffect.define<DecorationSet>();

export const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, transaction) => {
    for (const effect of transaction.effects) if (effect.is(setMarks)) return effect.value;
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** The zero-based lines `[first, end)` of a view's viewport. */
export function viewportLines(view: EditorView): [number, number] {
  const { doc } = view.state;
  return [doc.lineAt(view.viewport.from).number - 1, doc.lineAt(view.viewport.to).number];
}

/** Whether the zero-based range `[from, to)` touches `[first, end)`; an empty range counts at its line. */
export const touches = (from: number, to: number, [first, end]: readonly [number, number]): boolean =>
  from <= end && Math.max(to, from + 1) > first;

/**
 * A line class on each line of `lines` by kind against the merged text (REQ-DIF-105): `tw-conflict` inside
 * an open conflict, else added, changed, or the insertion line where the merged text has lines the side lacks.
 */
export function sideMarks(doc: Text, [first, end]: readonly [number, number], conflictLines: ReadonlySet<number>,
  chunks: readonly Chunk[]): Range<Decoration>[] {
  const classes = new Map<number, string>();
  for (const chunk of chunks) {
    if (!touches(chunk.a[0], chunk.a[1], [first, end])) continue;
    const kind = mergeKind(chunk);
    if (chunk.a[0] === chunk.a[1]) {
      const below = chunk.a[0] >= doc.lines;
      classes.set(below ? doc.lines - 1 : chunk.a[0], `${below ? 'tw-gap-below' : 'tw-gap-above'} ${gapClass(kind)}`);
      continue;
    }
    for (let line = Math.max(first, chunk.a[0]); line < Math.min(end, chunk.a[1]); line++) classes.set(line, lineClass(kind));
  }
  const out: Range<Decoration>[] = [];
  for (let index = first; index < Math.min(end, doc.lines); index++) {
    const className = conflictLines.has(index) ? 'tw-conflict' : classes.get(index);
    if (className) out.push(Decoration.line({ class: className }).range(doc.line(index + 1).from));
  }
  return out;
}

/**
 * The characters of a changed line of `lines` that differ from the merged line it became, paired by likeness
 * (REQ-DIF-100, REQ-DIF-108), a line in no pair whole;
 * none on the lines of `open`, an open conflict's, where the conflict colour stands alone.
 */
export function wordMarks(doc: Text, lines: readonly [number, number], chunks: readonly Chunk[], against: readonly string[],
  open: ReadonlySet<number> = new Set()): Range<Decoration>[] {
  const out: Range<Decoration>[] = [];
  for (const chunk of chunks) {
    if (chunk.kind !== 'replace' || !touches(chunk.a[0], chunk.a[1], lines)) continue;
    const own: string[] = [];
    for (let index = chunk.a[0]; index < Math.min(chunk.a[1], doc.lines); index++) own.push(doc.line(index + 1).text);
    const ranges = blockRanges(own, against.slice(chunk.b[0], chunk.b[1])).a;
    for (let offset = 0; offset < own.length; offset++) {
      const index = chunk.a[0] + offset;
      if (index < lines[0] || index >= lines[1] || open.has(index)) continue;
      const line = doc.line(index + 1);
      for (const [from, to] of ranges[offset] ?? []) out.push(Decoration.mark({ class: 'tw-text-inserted' }).range(line.from + from, line.from + to));
    }
  }
  return out;
}
