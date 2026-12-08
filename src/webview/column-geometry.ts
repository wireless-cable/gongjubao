import type { EditorView } from '@codemirror/view';
import { scrollTopFor } from '../core/diff/scroll-sync';
import { evenTop, type ColumnGeometry } from '../core/diff/scroll-sync';

/**
 * A CodeMirror column's lines as drawn (REQ-DIF-053), for `core/diff/scroll-sync`.
 *
 * `lineBlockAt` gives a line's block with any block widget attached to it, and a replaced range
 * (a CONFLICT box over its base text) as one block, so a box, a wrapped line or a widget is as
 * tall here as on screen. Positions are in the scroller's content: the document starts below the
 * editor's padding, which `documentTop` includes.
 */
export function editorGeometry(view: EditorView): ColumnGeometry {
  const scroller = view.scrollDOM;
  const doc = view.state.doc;
  const offset = view.documentTop - scroller.getBoundingClientRect().top + scroller.scrollTop;
  return {
    lines: doc.lines,
    top: evenTop(doc.lines, (line) => {
      const block = view.lineBlockAt(doc.line(line + 1).from);
      return {
        firstLine: doc.lineAt(block.from).number - 1,
        lastLine: doc.lineAt(block.to).number - 1,
        top: offset + block.top,
        bottom: offset + block.bottom,
      };
    }),
    scrollTop: scroller.scrollTop,
    clientHeight: scroller.clientHeight,
    scrollHeight: scroller.scrollHeight,
  };
}

/** A column of plain rows (the three-pane view's `.tw-line` elements), measured the same way. */
export function rowsGeometry(scroller: HTMLElement, rows: ArrayLike<Element>): ColumnGeometry {
  const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
  // Read on demand: the binary search asks a few boundaries, not every row of a long file.
  const top = (line: number): number => {
    const row = rows[Math.min(Math.max(line, 0), rows.length - 1)];
    if (!row) return 0;
    const rect = row.getBoundingClientRect();
    return (line >= rows.length ? rect.bottom : rect.top) - origin;
  };
  return { lines: rows.length, top, scrollTop: scroller.scrollTop, clientHeight: scroller.clientHeight, scrollHeight: scroller.scrollHeight };
}

/**
 * A scroll the sync made is told from the user's by position, not by a time window. A
 * window long enough for the second placement dropped the user's own next scroll (E2E-CNF-045: the
 * left column stayed 14 px behind the last nudge of the right one).
 */
const placed = new WeakMap<Element, number>();

/** Scroll `scroller` to `top` as a synced move. */
export function placeScroll(scroller: Element, top: number): void {
  scroller.scrollTop = top;
  placed.set(scroller, scroller.scrollTop);
}

/** Whether `scroller` is where `placeScroll` last put it, so its scroll event is not the user's. */
export function ownScroll(scroller: Element): boolean {
  const at = placed.get(scroller);
  if (at !== undefined && Math.abs(scroller.scrollTop - at) < 1) return true;
  placed.delete(scroller);
  return false;
}

/**
 * The column the user is moving leads, and only its scroll events drive the others.
 * A target whose scroll position CodeMirror corrects after measuring (a scrollbar drag, Next Conflict,
 * `scrollIntoView`) would otherwise drive the source back. Set by the user's own input on a column,
 * and by a page action that scrolls one column on purpose (`lead`).
 */
let leader: Element | undefined;

/** Follow the user's input on `scroller`: wheel, pointer, key or touch makes it the leader. */
export function trackLeader(scroller: Element): void {
  for (const type of ['wheel', 'pointerdown', 'keydown', 'touchstart']) {
    scroller.addEventListener(type, () => { leader = scroller; }, { capture: true, passive: true });
  }
}

/** A page action that scrolls `scroller` on purpose makes it the leader. */
export function lead(scroller: Element): void {
  leader = scroller;
}

/** Whether `scroller`'s scroll events may drive the other columns: it leads, or nothing has yet. */
export function leads(scroller: Element): boolean {
  return leader === undefined || leader === scroller;
}

/**
 * Put `line` of `view` at its middle now, and again inside CodeMirror's own measure cycle, once the
 * lines just brought into view have their real heights (a next-frame pass could run
 * before CodeMirror had measured). One pending request per view: a newer sync replaces it.
 */
export function placeLine(view: EditorView, line: number): void {
  placeScroll(view.scrollDOM, scrollTopFor(editorGeometry(view), line));
  view.requestMeasure({
    key: view,
    read: () => scrollTopFor(editorGeometry(view), line),
    write: (top) => placeScroll(view.scrollDOM, top),
  });
}

/**
 * Every column of `targets` but `from` put at the line `line` of `from` maps to there (REQ-DIF-053,
 * through the alignment), and the page's bands redrawn once they have moved.
 */
export function placeColumns(from: EditorView, line: number, targets: readonly (readonly [EditorView, (line: number) => number])[], redraw: () => void): void {
  for (const [view, map] of targets) if (view !== from) placeLine(view, map(line));
  requestAnimationFrame(redraw);
}
