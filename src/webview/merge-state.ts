/**
 * The merge view's conflicts as CodeMirror state (REQ-CNF-040…043), with no DOM: the page
 * draws them, and tier 1 drives the same state in Node (tools/merge3.test.mjs), undo included.
 *
 * The merged document opens already merged (`core/conflicts/merge3`): one-sided changes in, each
 * conflict's base text in place under a box. A conflict is resolved only when both of its sides
 * are decided: take and take (in the order taken), take and
 * deny, or deny and deny (nothing). Each decision is a transaction with an inverted effect, so
 * undo covers typing, takes and denies alike; an open box cannot be typed into.
 */

import { Annotation, EditorState, StateEffect, StateField, type ChangeDesc, type Extension, type Text, type TransactionSpec } from '@codemirror/state';
import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { mergeModel, resumeModel, type Box, type ConflictInfo, type MergeModel, type Decision, type Side } from '../core/conflicts/merge3';
import { autoResolution } from '../core/conflicts/merge-session';
import { conflictAnnouncement } from '../core/a11y/announce';
import { renderMessage } from '../core/l10n/render';

export { mergeModel, resumeModel };
export type { Box, ConflictInfo, MergeModel };

/**
 * A box through a change: text inserted at either edge stays outside it (start mapped forward,
 * end backward), so an undo that puts lines back beside a box does not hide them under it.
 * A box over no lines stays where it is, above text put in at its place (it sits before a line, so that text is
 * the line's), and one past the last line stays at the end. Undo puts every box back exactly
 * (`conflictExtensions`), since lines deleted above a box and below it map to one place.
 */
function mapBox(box: Box, changes: ChangeDesc): Box {
  if (box.lines === 0) {
    const at = changes.mapPos(box.from, box.past ? 1 : -1);
    return { ...box, from: at, to: at };
  }
  const from = changes.mapPos(box.from, 1);
  return { ...box, from, to: Math.max(from, changes.mapPos(box.to, -1)) };
}

export const setBox = StateEffect.define<Box>({ map: mapBox });
/** A decision's own transaction: the one kind of change allowed inside an open conflict. */
const deciding = Annotation.define<boolean>();

export const boxes = StateField.define<readonly Box[]>({
  create: () => [],
  update: (value, transaction) => {
    let next = transaction.docChanged ? value.map((box) => mapBox(box, transaction.changes)) : value;
    for (const effect of transaction.effects) {
      if (effect.is(setBox)) next = next.map((box) => (box.n === effect.value.n ? effect.value : box));
    }
    return next;
  },
});

/** The state a merged editor needs: the boxes, their undo, and the guard on open ones. */
export function conflictExtensions(model: MergeModel): Extension[] {
  return [
    boxes.init(() => model.boxes),
    EditorState.lineSeparator.of(model.lineBreak),
    // Undo restores a box's decisions along with the text: each decision's inverse is the box before it. After a
    // change to the text, every box as it was (mapping alone cannot tell lines put back above a box from below).
    invertedEffects.of((transaction) => {
      const before = transaction.startState.field(boxes);
      if (transaction.docChanged) return before.map((box) => setBox.of(box));
      return transaction.effects.flatMap((effect) => {
        const box = effect.is(setBox) ? before.find((each) => each.n === effect.value.n) : undefined;
        return box ? [setBox.of(box)] : [];
      });
    }),
    // An open conflict is not typed into: only a decision changes it.
    EditorState.changeFilter.of((transaction) => {
      if (transaction.annotation(deciding)) return true;
      const blocked: number[] = [];
      for (const box of transaction.startState.field(boxes)) if (!box.resolved) blocked.push(box.from, box.to);
      return blocked;
    }),
    // An empty first or last line of an open box has no inside for the guard above to keep, so an edit (as the guard
    // left it) after which that line is no longer a line of its own is refused whole: typed on, joined to
    // a neighbour, shared with the next box (two boxes over blank lines fused into one line), or with a box over no
    // lines that comes after it (which would then sit before that line). A box past the last line may share the
    // place after an empty last line (`resolveMany` keeps the two apart). Only an edge that is its own line before
    // the edit is held to it, so a box that is somehow off its line never locks the editor.
    EditorState.transactionFilter.of((transaction) => {
      if (!transaction.docChanged || transaction.annotation(deciding)) return transaction;
      const { doc } = transaction.startState;
      const { newDoc } = transaction;
      const open = transaction.startState.field(boxes).filter((box) => !box.resolved);
      const after = open.map((box) => mapBox(box, transaction.changes));
      const own = (list: readonly Box[], text: Text, index: number, edge: 'from' | 'to') => {
        const [prev, at, next] = [list[index - 1], list[index]![edge], list[index + 1]];
        return (edge === 'from' ? text.lineAt(at).from : text.lineAt(at).to) === at
          && !(prev && prev.lines > 0 && prev.to >= at) && !(next && (next.lines > 0 || !next.past) && next.from <= at);
      };
      for (const [index, box] of open.entries()) {
        if (box.lines === 0) continue;
        for (const edge of ['from', 'to'] as const) {
          const empty = edge === 'from' ? doc.lineAt(box.from).to === box.from : doc.lineAt(box.to).from === box.to;
          if (empty && own(open, doc, index, edge) && !own(after, newDoc, index, edge)) return [];
        }
      }
      return transaction;
    }),
  ];
}

export function remaining(state: EditorState): number {
  return state.field(boxes).filter((box) => !box.resolved).length;
}

/** A line of the file Save writes (`savedText`): a text line and where it starts in the document, or an open box's block. */
type SavedLine = { readonly text: string; readonly at: number } | Box;
const isBox = (line: SavedLine): line is Box => 'n' in line;

/**
 * The file Save writes, as lines: every open box's block on lines of its own, in file order. Text that
 * shares a line with a box keeps a line of its own before or after the block; a box over no lines sits before
 * the line it starts, or after the last line; two boxes brought to one place are two blocks.
 */
function savedLines(state: EditorState): SavedLine[] {
  const eol = state.lineBreak;
  const doc = state.doc;
  const out: SavedLine[] = [];
  // The line being written, or null right after a block (the text after it starts with a line break, or is a block).
  let line: { text: string; at: number } | null = { text: '', at: 0 };
  let at = 0;
  const put = (to: number) => {
    let offset = at;
    for (const [index, part] of state.sliceDoc(at, to).split(eol).entries()) {
      if (index === 0 && line) line = { text: line.text + part, at: line.at };
      else {
        // After a block the text goes on with a line break (`end`); its first part is the block's line, so empty.
        if (index > 0 && line) out.push(line);
        line = index > 0 || part !== '' ? { text: part, at: offset } : null;
      }
      offset += part.length + 1;
    }
  };
  for (const box of [...state.field(boxes)].filter((each) => !each.resolved).sort((a, b) => a.from - b.from || a.n - b.n)) {
    put(box.from);
    const start = !box.past && doc.lineAt(box.from).from === box.from;
    const end = doc.lineAt(box.to).to === box.to;
    // A box where the block before it ended (two boxes brought onto one line, or to one place): one line break.
    // A box after the last line has that line before it, unless the text has no line at all (`bare`).
    const before = !line || line.text !== '' || (box.past && !(box.bare && doc.length === 0));
    if (before && line) out.push(line);
    out.push(box);
    line = (box.lines > 0 ? !end : start || !end) ? { text: '', at: box.to } : null;
    at = box.to;
  }
  put(doc.length);
  if (line) out.push(line);
  return out;
}

/**
 * Decided boxes and their changes as one transaction (one undo step), defined by Save: the text is the file Save would write now with each decided box's block replaced by
 * its lines — `lines`, else the sides taken in order — and read back as `resumeModel` reads it, every open box over
 * its base lines again. Each box, open or resolved, is placed by its line in that file, never by mapping a position, so
 * a box over no lines, an empty last line and the end of a file with no final newline mean one thing each, and the
 * order of the decisions changes nothing. The change is the difference, line by line, so text elsewhere maps exactly.
 */
function resolveMany(state: EditorState, infos: readonly ConflictInfo[], decided: readonly (readonly [Box, readonly string[] | undefined])[]): TransactionSpec | null {
  if (decided.length === 0) return null;
  const eol = state.lineBreak;
  const chosen = new Map(decided.map(([box, lines]) => [box.n, { box, lines: lines ?? box.order.flatMap((side) => [...(infos[box.n]?.[side] ?? [])]) }]));
  const lines: { text: string; at: number | null }[] = [];
  const placed: [Box, number, number, boolean][] = [];
  // In file order: a line (its index in `lines`) or a decided box (its old range and its first new line).
  const order: ({ index: number } | { from: number; to: number; first: number })[] = [];
  for (const entry of savedLines(state)) {
    if (!isBox(entry)) {
      order.push({ index: lines.length });
      lines.push(entry);
      continue;
    }
    const decision = chosen.get(entry.n);
    const own = decision ? decision.lines : entry.lines > 0 ? state.sliceDoc(entry.from, entry.to).split(eol) : [];
    if (decision) order.push({ from: entry.from, to: entry.to, first: lines.length });
    placed.push([decision ? decision.box : entry, lines.length, own.length, !!decision]);
    let at = entry.from;
    for (const text of own) {
      if (!decision) order.push({ index: lines.length });
      lines.push({ text, at: decision ? null : at });
      at += text.length + 1;
    }
  }
  // Positions in CodeMirror's coordinates, one character per line break; split as the editor splits (its
  // separator, so a lone \n in a CRLF file stays inside its line). No line at all is the empty text.
  const text = state.toText(lines.map((each) => each.text).join(eol));
  const offsets: number[] = [];
  let offset = 0;
  for (const each of lines) {
    offsets.push(offset);
    offset += each.text.length + 1;
  }
  const changes: { from: number; to: number; insert: Text }[] = [];
  let [oldAt, newAt] = [0, 0];
  // The decided boxes since the last piece kept, by their place in the file (never by position, so a box over
  // no lines at a blank kept line belongs to one side of it only).
  let inside: [number, number][] = [];
  const keep = (old: number, now: number, length: number) => {
    if (old < oldAt || now < newAt) return;
    const [was, is] = [state.doc.sliceString(oldAt, old), text.sliceString(newAt, now)];
    if (was !== is) {
      // Only the lines that differ: the line breaks shared with the lines above and below
      // stay out of the change, so the caret stays in the conflict and typing beside it is not undone with it. Never
      // past a decided box's own range, so lines equal to its new ones (blank lines) keep the caret on its line.
      const [first, last] = inside.length > 0 ? [Math.min(...inside.map(([from]) => from)) - oldAt, Math.max(...inside.map(([, to]) => to)) - oldAt] : [was.length, 0];
      let head = 0;
      while (head < first && head < was.length && head < is.length && was[head] === is[head]) head += 1;
      head = head > 0 ? was.lastIndexOf('\n', head - 1) + 1 : 0;
      let tail = 0;
      while (tail < was.length - Math.max(head, last) && tail < is.length - head && was[was.length - 1 - tail] === is[is.length - 1 - tail]) tail += 1;
      const cut = was.indexOf('\n', was.length - tail);
      tail = cut < 0 ? 0 : was.length - cut;
      // A text of its own, not a slice of the whole new text, which would keep it alive (a file's copy per decision).
      changes.push({ from: oldAt + head, to: old - tail, insert: state.toText(text.sliceString(newAt + head, now - tail, state.lineBreak)) });
    }
    [oldAt, newAt] = [old + length, now + length];
    inside = [];
  };
  // Each decided box its own change: a second decided box with no kept line since the first starts a
  // change of its own at its place, so a caret in it stays in it; the line breaks between go with the first.
  for (const item of order) {
    if ('index' in item) {
      const each = lines[item.index]!;
      if (each.at !== null) keep(each.at, offsets[item.index]!, each.text.length);
    } else {
      if (inside.length > 0) keep(item.from, offsets[item.first] ?? text.length, 0);
      inside.push([item.from, item.to]);
    }
  }
  keep(state.doc.length, text.length, 0);
  const effects = placed.map(([box, first, count, resolved]) => {
    const { past: _past, bare: _bare, ...rest } = box;
    const from = offsets[first] ?? text.length;
    const to = count === 0 ? from : offsets[first + count - 1]! + lines[first + count - 1]!.text.length;
    const past = !resolved && count === 0 && first >= lines.length;
    return setBox.of({ ...rest, from, to, lines: count, resolved, ...(past ? { past: true as const } : {}), ...(past && lines.length === 0 ? { bare: true as const } : {}) });
  });
  // Every resolving decision an undo step of its own, apart from typing before and after it, as VS Code's own command edits are (`undoStopBefore`/`undoStopAfter`):
  // CodeMirror joins changes within 500 ms that touch, and a decision changes the lines typing beside a box touches.
  return { changes, effects, annotations: [deciding.of(true), isolateHistory.of('full')] };
}

/** Take or deny one side of conflict `n`; a later decision on a side replaces the earlier one. */
export function decide(state: EditorState, infos: readonly ConflictInfo[], n: number, side: Side, decision: Decision): TransactionSpec | null {
  const box = state.field(boxes).find((each) => each.n === n);
  if (!box || box.resolved) return null;
  const order = box.order.filter((each) => each !== side);
  const next: Box = { ...box, [side]: decision, order: decision === 'take' ? [...order, side] : order };
  if (next.ours === null || next.theirs === null) return { effects: setBox.of(next), annotations: deciding.of(true) };
  return resolveMany(state, infos, [[next, undefined]]);
}


/** REQ-CNF-042: every open conflict from one side — that side taken, the other denied. */
export function acceptAll(state: EditorState, infos: readonly ConflictInfo[], side: Side): TransactionSpec | null {
  return resolveMany(state, infos, state.field(boxes).filter((box) => !box.resolved).map((box) => [{
    ...box, ours: side === 'ours' ? 'take' : 'deny', theirs: side === 'theirs' ? 'take' : 'deny', order: [side],
  }, undefined] as const));
}

/** REQ-CNF-014: the session's rule (`autoResolution`); the spec and how many it resolves. */
export function resolveAutomatically(state: EditorState, infos: readonly ConflictInfo[]): { spec: TransactionSpec | null; count: number } {
  const decided: [Box, string[]][] = [];
  for (const box of state.field(boxes)) {
    const info = infos[box.n];
    const auto = !box.resolved && info ? autoResolution(info.ours, info.theirs) : null;
    if (auto) decided.push([{ ...box, ours: 'take', theirs: auto.order.includes('theirs') ? 'take' : 'deny', order: auto.order }, auto.lines]);
  }
  return { spec: resolveMany(state, infos, decided), count: decided.length };
}

/**
 * REQ-CNF-047: what Save writes — the merged text, with each open conflict as git writes one
 * (`<<<<<<<` its Yours lines, `|||||||` the base when `diff3`, `=======` its Theirs lines, `>>>>>>>`) in place of
 * the base text its box covers, so the file says on disk what is still open (to git, an editor, the lenses) and
 * `resumeModel` gives the view back as it was. Without an open box it is the text as it stands.
 */
export function savedText(state: EditorState, infos: readonly ConflictInfo[], labels: { ours: string; theirs: string; base: string }, diff3: boolean, size = 7): string {
  const eol = state.lineBreak;
  // At the file's `conflict-marker-size`, so git and `resumeModel` read the blocks back.
  const [ours, base, theirs, ends] = ['<', '|', '=', '>'].map((mark) => mark.repeat(size)) as [string, string, string, string];
  return savedLines(state).flatMap((line) => {
    if (!isBox(line)) return [line.text];
    const info = infos[line.n];
    const covered = line.lines > 0 ? state.sliceDoc(line.from, line.to).split(eol) : [];
    if (!info) return covered;
    return [`${ours} ${labels.ours}`, ...info.ours, ...(diff3 ? [`${base} ${labels.base}`, ...covered] : []), theirs, ...info.theirs, `${ends} ${labels.theirs}`];
  }).join(eol);
}

/**
 * A take arrow outside a conflict (`takeBlock` in merge.ts): `lines` in place of the merged lines `fromLine` up to
 * `toLine` (0-based, end exclusive; `splitLines`, so a final newline is no line), on whole lines: a block put in
 * after a last line with no final newline starts a line of its own (rather than joined onto that line).
 */
export function blockChange(doc: Text, eol: string, fromLine: number, toLine: number, lines: readonly string[]): { from: number; to: number; insert: string } {
  const text = lines.join(eol);
  if (toLine > fromLine) {
    const from = doc.line(fromLine + 1).from;
    const to = doc.line(toLine).to;
    if (lines.length > 0) return { from, to, insert: text };
    // The last lines of a text with no final newline go with the line break before them, so none is left.
    return toLine === doc.lines && fromLine > 0 ? { from: from - 1, to, insert: '' } : { from, to: Math.min(doc.length, to + 1), insert: '' };
  }
  if (fromLine < doc.lines) {
    const at = doc.line(fromLine + 1).from;
    return { from: at, to: at, insert: `${text}${eol}` };
  }
  return { from: doc.length, to: doc.length, insert: `${eol}${text}` };
}

/**
 * The merged lines each open conflict covers, `[first, last)` 0-based in `splitLines` terms (a final newline is no
 * line), so tints and plain take arrows leave them to the box; a box over no lines is `[line, line]`, the line it
 * sits before, and one past the last line sits after every line (given the last line, a plain arrow
 * would be offered where the box has its own).
 */
export function openBoxLines(state: EditorState): [number, number][] {
  return state.field(boxes).filter((box) => !box.resolved).map((box) => boxLines(state, box));
}

/** The merged lines a box covers, open or resolved, as `openBoxLines` places them (the merged column's change map). */
export function boxLines(state: EditorState, box: Box): [number, number] {
  const doc = state.doc;
  const first = box.past ? doc.lines - (doc.line(doc.lines).length === 0 ? 1 : 0) : doc.lineAt(box.from).number - 1;
  return [first, box.lines > 0 ? doc.lineAt(box.to).number : first];
}

/** REQ-CNF-011: the toolbar's count, a whole sentence (REQ-A11Y-020). A conflict counts until both sides are decided. */
export function conflictsLeft(state: EditorState): string {
  return renderMessage(conflictAnnouncement(remaining(state)), (pattern) => pattern, 'en');
}

/**
 * REQ-CNF-016: the next (or previous) open conflict — from the one last gone to, else from the
 * caret — wrapping past the end, and whether it wrapped. `null` when none is open.
 */
export function nextConflict(state: EditorState, current: number | null, direction: 1 | -1): { box: Box; wrapped: boolean } | null {
  const open = state.field(boxes).filter((box) => !box.resolved).sort((a, b) => a.from - b.from);
  if (open.length === 0) return null;
  const caret = state.selection.main.head;
  const here = open.findIndex((box) => box.n === current);
  const index = here >= 0 ? here + direction
    : direction === 1 ? open.findIndex((box) => box.from >= caret) : open.map((box) => box.from < caret).lastIndexOf(true);
  const wrapped = index < 0 || index >= open.length;
  return { box: wrapped ? (direction === 1 ? open[0]! : open[open.length - 1]!) : open[index]!, wrapped: wrapped && here >= 0 };
}
