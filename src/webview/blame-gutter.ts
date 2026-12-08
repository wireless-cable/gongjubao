import { Compartment, type Extension } from '@codemirror/state';
import { EditorView, GutterMarker, gutter } from '@codemirror/view';
import type { BlameColumn, BlameRow } from '../core/blame/columns';
import { iconButton, setPressed } from './icons';
import { BLAME_TEXT, markNoBlame, paintCell, whyTooltip } from './blame-cells';

/**
 * Blame beside a comparison's columns (REQ-BLM-030/031): the gutter one CodeMirror column draws,
 * and the toolbar toggle. The host computes the rows (`core/blame/columns`); the gutter sits
 * outside the text, so lines keep their tops and the bands, alignment and scroll sync are unchanged.
 */

class BlameMarker extends GutterMarker {
  constructor(readonly row: BlameRow | undefined, readonly width: number) { super(); }
  override eq(other: BlameMarker): boolean {
    return other.row === this.row && other.width === this.width;
  }
  override toDOM(): Node {
    const cell = document.createElement('div');
    paintCell(cell, this.row, this.width);
    return cell;
  }
}

/** One column's gutter; nothing for a column without blame. A click on an annotation shows its commit. */
function blameGutter(column: BlameColumn | undefined, show: (commit: string) => void): Extension {
  if (!column || 'why' in column) return [];
  const { rows, width } = column;
  const empty = new BlameMarker(undefined, width);
  return gutter({
    class: 'blame-gutter',
    lineMarker: (view, line) => new BlameMarker(rows[view.state.doc.lineAt(line.from).number - 1], width),
    initialSpacer: () => empty,
    domEventHandlers: {
      mousedown: (view, line) => {
        const commit = rows[view.state.doc.lineAt(line.from).number - 1]?.k;
        if (commit) show(commit);
        return Boolean(commit);
      },
    },
  });
}

/**
 * The toggle and the gutters of a page's CodeMirror columns. `extension(i)` goes into column i's
 * editor; `apply` takes the host's answer. `names[i]` heads the tooltip line saying why column i
 * has none.
 */
export class BlameColumns {
  private readonly compartments: Compartment[];
  private shown = false;
  private panes: readonly (BlameColumn | undefined)[] | null = null;
  readonly button: HTMLButtonElement;
  /** A last tooltip line, set by the page (the side-by-side diff names its blame key). */
  hint = '';

  /**
   * `columns()` gives the page's editors and their headings, in the order of `extension(i)`.
   * `draw`: the page draws the blame itself (the side-by-side diff's strip, REQ-BLM-032), given the columns
   * while they are shown and `null` otherwise; no gutter is put in.
   */
  constructor(count: number, toggle: (show: boolean) => void, private readonly show: (commit: string) => void,
    private readonly columns: () => readonly [readonly (EditorView | undefined)[], readonly string[], readonly (Element | null | undefined)[]],
    private readonly draw?: (panes: readonly (BlameColumn | undefined)[] | null) => void) {
    this.compartments = Array.from({ length: count }, () => new Compartment());
    this.button = iconButton('blame', BLAME_TEXT.label, BLAME_TEXT.show, () => toggle(!this.shown));
    setPressed(this.button, false, 'blame');
    this.button.setAttribute('aria-label', BLAME_TEXT.aria);
    // A click on the toolbar keeps the caret where it was.
    this.button.addEventListener('mousedown', (event) => event.preventDefault());
  }

  extension(index: number): Extension {
    return this.compartments[index]?.of([]) ?? [];
  }

  /** The toggle's state (unchanged when `show` is undefined) and, when given, the host's columns; redrawn. */
  apply(show: boolean | undefined, panes?: readonly (BlameColumn | undefined)[] | null): void {
    if (show !== undefined) this.shown = show;
    if (panes !== undefined) this.panes = panes;
    const [views, names, headings] = this.columns();
    markNoBlame(headings, this.shown, this.panes);
    setPressed(this.button, this.shown, 'blame');
    if (this.draw) this.draw(this.shown ? this.panes : null);
    else views.forEach((view, index) => {
      view?.dispatch({ effects: this.compartments[index]?.reconfigure(this.shown && this.panes ? blameGutter(this.panes[index], this.show) : []) ?? [] });
    });
    this.button.title = [whyTooltip(this.shown, this.panes, names), this.hint].filter(Boolean).join('\n');
  }
}
