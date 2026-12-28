import type { BlameColumn, BlameRow } from '../core/blame/columns';
import type { Chunk } from '../core/diff/align';
import { ARROW_PX, blameStrip, centredRoom, equalPairs, stripFit, type StripLine } from '../core/blame/strip';
import { visibleText } from '../core/l10n/shown';
import { BLAME_TEXT, namesOnly, paintCell } from './blame-cells';

/**
 * The side-by-side diff's blame strip (REQ-BLM-032): left blame, the link band, right blame, both
 * columns inwards. Which names are shared and level is `core/blame/strip`; this places them at the
 * lines' drawn tops, so it is redrawn with the links on every scroll and geometry change.
 *
 * The diff keeps its sides level at the middle of the view (REQ-DIF-053), so a shared name is
 * centred where its run is level and split into the two columns where it is not; that changes as
 * the view scrolls.
 */

/** A column cell's padding: 6 px at its outer edge, 10 px towards the band, 4 px clear of a copy arrow (side-by-side.css). */
const PADDING_PX = 16;

export interface StripSide {
  readonly lines: number;
  /** The first and last line drawn (CodeMirror's viewport), zero-based. */
  readonly from: number;
  readonly to: number;
  /** The lines wholly in view, `[first, end)`: a run's name goes on its first line in view. */
  readonly shown: readonly [number, number];
  /** A line's drawn top, against the strip's top. */
  readonly top: (line: number) => number;
  readonly charWidth: number;
}

const lineOf = (row: BlameRow | undefined): StripLine | null =>
  (row?.u ? { commit: '', uncommitted: true } : row?.k ? { commit: row.k, uncommitted: false } : null);

/**
 * Draw the strip into `layer` and return its two columns' widths in pixels (0 for a side with no
 * blame, both 0 while blame is hidden). `diff` is the diff's width, `band` the link band's between the columns.
 */
export function drawStrip(layer: HTMLElement, panes: readonly (BlameColumn | undefined)[] | null, chunks: readonly Chunk[],
  sides: readonly [StripSide, StripSide], diff: number, band: number, arrows: readonly { readonly from: 'a' | 'b'; readonly top: number }[] = [],
  caret?: { readonly side: 0 | 1; readonly line: number }): [number, number] {
  layer.replaceChildren();
  const columns = [0, 1].map((index) => {
    const pane = panes?.[index];
    return pane && !('why' in pane) ? pane : null;
  });
  const [leftSide, rightSide] = sides;
  if (!columns[0] && !columns[1]) return [0, 0];
  // REQ-BLM-032: at most 30 % of the diff; the date first, then names down to 8 characters, then the text.
  const shown = columns.map((column, index) => {
    if (!column) return null;
    const side = sides[index] as StripSide;
    // A column with rows stays one without the dates.
    const thin = namesOnly(column) as typeof column;
    // REQ-BLM-033: the column that reads Not Committed Yet (the right, or the left when the right has no blame) has room for it.
    const words = (index === 1 || !columns[1]) && column.rows.some((row) => row.u) ? [...BLAME_TEXT.notCommitted].length : 0;
    // Such a column narrows to "Not Committed" whole, never further.
    const least = words ? [...BLAME_TEXT.notCommittedShort].length : undefined;
    const fit = stripFit({ diff, band, charWidth: side.charWidth, padding: PADDING_PX }, Math.max(column.width, words), Math.max(thin.width, words), least);
    const rows = fit.dates ? column.rows : thin.rows;
    // "Not Committed…" while the column holds it (its ellipsis), "Not Committed" once it does not.
    const notCommitted = least !== undefined && fit.width <= least ? BLAME_TEXT.notCommittedShort : BLAME_TEXT.notCommitted;
    return { rows, notCommitted, px: Math.ceil(fit.width * side.charWidth) + PADDING_PX };
  });
  const [left, right] = shown;
  const widths: [number, number] = [left?.px ?? 0, right?.px ?? 0];
  const whole = widths[0] + band + widths[1];
  const tops = (side: StripSide) => Array.from({ length: side.lines }, (_, line) => (line >= side.from && line <= side.to ? side.top(line) : undefined));
  const leftTops = tops(leftSide);
  const rightTops = tops(rightSide);
  const strip = blameStrip({
    left: left ? Array.from({ length: leftSide.lines }, (_, line) => lineOf(left.rows[line])) : null,
    right: right ? Array.from({ length: rightSide.lines }, (_, line) => lineOf(right.rows[line])) : null,
    pairs: equalPairs(chunks, leftSide.lines, rightSide.lines),
    leftTops,
    rightTops,
    leftShown: leftSide.shown,
    rightShown: rightSide.shown,
  });
  // A name for any line of its commit: a run shows its annotation on its first line only.
  const names = new Map<string, string>();
  for (const each of [left, right]) for (const row of each?.rows ?? []) if (row.k && row.t && !names.has(row.k)) names.set(row.k, row.t.trim());

  const cell = (row: BlameRow | undefined, x: number, width: number, top: number, height: number, text: string, place: 'l' | 'r' | 'c', line: number) => {
    const div = document.createElement('div');
    paintCell(div, row, 0);
    div.textContent = visibleText(text);
    div.classList.add(`blame-${place}`);
    Object.assign(div.dataset, { place, line: String(line) });
    Object.assign(div.style, { left: `${x}px`, width: `${width}px`, top: `${top}px`, height: `${height}px`, lineHeight: `${height}px` });
    layer.append(div);
    return div;
  };
  const height = (side: StripSide, line: number) => side.top(line + 1) - side.top(line);
  const own = (cells: typeof strip.left, rows: readonly BlameRow[], notCommitted: string, side: StripSide, sideTops: readonly (number | undefined)[], x: number, width: number, place: 'l' | 'r', level: (line: number) => boolean) => {
    cells?.forEach((each, line) => {
      const top = sideTops[line];
      const row = rows[line];
      // A blank left line not committed yet still says so on hover (REQ-BLM-033).
      if (top === undefined || (each.kind === 'blank' && !row?.u) || level(line)) return;
      const uncommitted = each.kind === 'uncommitted';
      const text = !each.name ? '' : uncommitted ? notCommitted : (row?.t || names.get(row?.k ?? '') || '');
      const div = cell(row, x, width, top, height(side, line), text, place, line);
      if (row?.u) {
        div.title = BLAME_TEXT.notCommittedHover;
        if (uncommitted) div.classList.add('blame-nc');
      }
    });
  };
  const inRange = (line: number, [from, to]: readonly [number, number]) => line >= from && line < to;
  // The level rows of a shared run: one band across the strip, from the left side's lines.
  const leftLevel = (line: number) => strip.centred.some((run) => inRange(line, run.leftLevel));
  const rightLevel = (line: number) => strip.centred.some((run) => inRange(line, run.rightLevel));
  if (left) own(strip.left, left.rows, left.notCommitted, leftSide, leftTops, 0, widths[0], 'l', leftLevel);
  if (right) own(strip.right, right.rows, right.notCommitted, rightSide, rightTops, widths[0] + band, widths[1], 'r', rightLevel);
  for (const run of strip.centred) {
    for (let line = run.leftLevel[0]; line < run.leftLevel[1]; line += 1) {
      const top = leftTops[line];
      if (top === undefined) continue;
      const row = left?.rows[line];
      const named = line === run.label?.leftLine;
      const div = cell(row, 0, whole, top, height(leftSide, line), named ? (names.get(run.commit) ?? '') : '', 'c', line);
      if (named) {
        // 4 px clear of a copy arrow on this row; the band still spans the strip.
        const on = (from: 'a' | 'b') => arrows.some((arrow) => arrow.from === from && arrow.top < top + height(leftSide, line) && arrow.top + ARROW_PX > top);
        const [from, to] = centredRoom(widths[0], band, widths[1], { a: on('a'), b: on('b') });
        Object.assign(div.style, { paddingLeft: `${from + 6}px`, paddingRight: `${whole - to + 6}px` });
      }
      // Both sides' line, for whoever reads the page (the tests, the blame key).
      div.dataset['right'] = String(run.rightLevel[0] + (line - run.leftLevel[0]));
    }
  }
  // The caret line's cell, outlined while its editor has focus — its column's cell, or the strip's
  // row in a centred run; drawn on its own, so a line with no name or no commit is outlined too.
  if (caret && widths[caret.side]) {
    const run = strip.centred.find((each) => inRange(caret.line, caret.side ? each.rightLevel : each.leftLevel));
    const line = run ? run.leftLevel[0] + caret.line - (caret.side ? run.rightLevel[0] : run.leftLevel[0]) : caret.line;
    const side = run || !caret.side ? leftSide : rightSide;
    const top = (run || !caret.side ? leftTops : rightTops)[line];
    if (top !== undefined) {
      const box = document.createElement('div');
      box.className = 'blame-caret';
      const x = run || !caret.side ? 0 : widths[0] + band;
      Object.assign(box.style, { left: `${x}px`, width: `${run ? whole : widths[caret.side]}px`, top: `${top}px`, height: `${height(side, line)}px` });
      Object.assign(box.dataset, { side: String(caret.side), line: String(caret.line), place: run ? 'c' : caret.side ? 'r' : 'l' });
      layer.append(box);
    }
  }
  return widths;
}
