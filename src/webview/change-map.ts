import { lineAtMap, mapMarks, mapSpan, type MapBlock } from '../core/diff/change-map';
import { lineAtY, type ColumnGeometry } from '../core/diff/scroll-sync';
import type { EditorView } from '@codemirror/view';
import { lead, placeLine } from './column-geometry';

/**
 * The change map's strip (REQ-DIF-059), at the right edge of `column`, as tall as
 * `scroller`'s track. The positions come from `core/diff/change-map`; `pick` gets the line under a
 * click or a drag and scrolls the columns there.
 *
 * It is the column's only vertical scrollbar. The scroller's own is hidden
 * (`.cmap-scroller`; the horizontal one stays), the part in view is the thumb, a drag moves the view
 * by the drag's distance instead of jumping to the pointer, and the wheel over the strip scrolls the
 * column. Every column of every view has one; there is no find-only strip.
 */
/** VS Code's own scrollbar thumb is never shorter than this. */
const MIN_THUMB = 20;

export class ChangeMap {
  private readonly strip = document.createElement('div');
  private readonly marks = document.createElement('div');
  private readonly view = document.createElement('div');
  /** REQ-DIF-112: the find widget's matches, ticks over the strip's right part. */
  private readonly finds = document.createElement('div');
  private found: { lines: readonly number[]; current: number | null; total: number } = { lines: [], current: null, total: 0 };
  private blocks: readonly MapBlock[] = [];
  private lines = 0;
  /** The height the marks were drawn for: they are rebuilt only when it or the blocks change. */
  private drawnFor = -1;

  /** While a press on the strip lasts: the pixels from the pointer to the thumb's middle, kept through the drag. */
  private grip: number | null = null;

  constructor(private readonly column: HTMLElement, private readonly scroller: HTMLElement, pick: (line: number) => void) {
    this.strip.className = 'cmap';
    this.strip.title = 'Change map and scrollbar: drag the highlighted part, or click to scroll there';
    this.strip.setAttribute('aria-hidden', 'true');
    this.view.className = 'cmap-view';
    this.finds.className = 'cmap-finds';
    this.strip.append(this.marks, this.view, this.finds);
    column.classList.add('cmap-host');
    // The native bar's thickness, before it goes: the horizontal one and the strip take it, so the columns' tracks
    // stay equal and the corner is square. Measured once: a zoom after it keeps the
    // first value (ponytail: re-measure on `resize` if a zoomed window shows a step at the corner).
    column.style.setProperty('--cmap-bar', `${(scroller.offsetWidth - scroller.clientWidth) || 12}px`);
    scroller.classList.add('cmap-scroller');
    column.append(this.strip);
    const at = (y: number) => pick(lineAtMap(y - this.strip.getBoundingClientRect().top, this.lines, this.strip.clientHeight));
    this.strip.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      const thumb = this.view.getBoundingClientRect();
      const middle = thumb.top + thumb.height / 2;
      if (event.clientY >= thumb.top && event.clientY <= thumb.bottom) {
        // On the thumb: no jump; the drag keeps the pointer where it took the thumb.
        this.grip = middle - event.clientY;
      } else {
        // Elsewhere, the jump first: a pointer the page cannot capture (a synthetic one) still scrolls there.
        this.grip = 0;
        at(event.clientY);
      }
      this.strip.classList.add('cmap-dragging');
      try { this.strip.setPointerCapture(event.pointerId); } catch { /* a synthetic pointer: the moves come to the strip anyway */ }
    });
    this.strip.addEventListener('pointermove', (event) => {
      if (this.grip !== null) at(event.clientY + this.grip);
    });
    const release = () => { this.grip = null; this.strip.classList.remove('cmap-dragging'); };
    this.strip.addEventListener('pointerup', release);
    this.strip.addEventListener('pointercancel', release);
    this.strip.addEventListener('lostpointercapture', release);
    // A scrollbar takes the wheel: over the strip it scrolls the column, as over the scroller's own.
    this.strip.addEventListener('wheel', (event) => {
      // Ctrl+wheel is VS Code's zoom: not the strip's.
      if (event.ctrlKey) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scroller.clientHeight : 1;
      scroller.scrollTop += event.deltaY * unit;
      scroller.scrollLeft += event.deltaX * unit;
    }, { passive: false });
  }

  /** The blocks of the mapped column, re-computed (an edit, a decision). */
  setBlocks(blocks: readonly MapBlock[], lines: number): void {
    this.blocks = blocks;
    this.lines = lines;
    this.drawnFor = -1;
  }

  /** REQ-DIF-112: the matches' lines and the current one's (null: none) in a column of `total` lines; none clears them. */
  setFinds(lines: readonly number[], current: number | null, total: number): void {
    this.found = { lines, current, total };
    this.drawFinds(this.place());
  }

  private place(): number {
    const top = this.scroller.getBoundingClientRect().top - this.column.getBoundingClientRect().top;
    const height = this.scroller.clientHeight;
    this.strip.style.top = `${top}px`;
    this.strip.style.height = `${height}px`;
    return height;
  }

  private drawFinds(height: number): void {
    const { lines, current, total } = this.found;
    const tick = (line: number, now: boolean) => {
      const element = document.createElement('div');
      element.className = now ? 'cmap-hit cmap-hit-current' : 'cmap-hit';
      element.style.top = `${Math.round(mapSpan(line, line + 1, total, height).top)}px`;
      return element;
    };
    this.finds.replaceChildren(...lines.map((line) => tick(line, false)), ...(current === null ? [] : [tick(current, true)]));
  }

  /** Place the strip along the scroller's track, the marks if needed, and the part now in view. */
  draw(geometry: ColumnGeometry): void {
    const height = this.place();
    if (this.drawnFor !== height) {
      this.drawFinds(height);
      this.drawnFor = height;
      this.marks.replaceChildren(...mapMarks(this.blocks, this.lines, height).map((mark) => {
        const element = document.createElement('div');
        element.className = `cmap-mark cmap-${mark.kind}${mark.resolved ? ' cmap-resolved' : ''}`;
        element.style.top = `${mark.top}px`;
        element.style.height = `${mark.height}px`;
        return element;
      }));
    }
    const first = lineAtY(geometry, geometry.scrollTop);
    const last = lineAtY(geometry, geometry.scrollTop + geometry.clientHeight);
    const span = mapSpan(first, last, this.lines, height);
    // No thumb when everything fits (it read as a selection over the whole strip), and never
    // shorter than VS Code's own, 20 px, grown about its middle (so a drag keeps it under the pointer) and kept
    // inside the strip.
    this.view.hidden = this.scroller.scrollHeight <= this.scroller.clientHeight;
    const thumb = Math.min(height, Math.max(MIN_THUMB, span.height));
    const top = span.top + (span.height - thumb) / 2;
    this.view.style.top = `${Math.max(0, Math.min(top, height - thumb))}px`;
    this.view.style.height = `${thumb}px`;
  }
}

/**
 * The map beside a CodeMirror column (the two-column diff, the merge view): a click or a drag puts
 * that line of `view` at its middle, and `others` places the other columns from it; the column's
 * scrollbar too.
 */
export function editorChangeMap(view: EditorView, others: (line: number) => void): ChangeMap {
  return new ChangeMap(view.dom.parentElement as HTMLElement, view.scrollDOM, (line) => {
    lead(view.scrollDOM);
    placeLine(view, line);
    others(line);
  });
}
