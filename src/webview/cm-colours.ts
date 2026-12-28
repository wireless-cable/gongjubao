/**
 * Syntax colours in CodeMirror panes (REQ-DIF-058): one implementation for every page
 * whose panes are CodeMirror views — the side-by-side comparison and the merge view. A second decoration
 * field holds the colours, apart from the page's own line marks; a pane asks the host for the
 * lines on screen and a screen either side, after it scrolls, after an edit and on a new theme.
 */

import { RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, Decoration, highlightSpecialChars, type DecorationSet } from '@codemirror/view';
import { characterCode, HIDDEN_CHARACTERS } from '../core/l10n/shown';
import { lineToPaint, requestWindow } from '../core/theme/paint';
import { TokenColours } from './token-colours';

const setSyntax = StateEffect.define<DecorationSet>();
const syntax = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, transaction) => {
    for (const effect of transaction.effects) if (effect.is(setSyntax)) return effect.value;
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * The selection in the theme's colours. CodeMirror's base theme picks its light variant (no
 * `EditorView.darkTheme` is declared) and paints #d7d4f0 behind a focused selection in every theme; these rules
 * are scoped to the view and win over it. The selected text takes `--ij-selection-foreground` when the guard
 * (`selection.ts`) sets one.
 */
export const selectionTheme = EditorView.theme({
  '.cm-selectionBackground': { background: 'var(--vscode-editor-inactiveSelectionBackground, var(--vscode-editor-selectionBackground))' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { background: 'var(--vscode-editor-selectionBackground)' },
  '.cm-content ::selection, .cm-content::selection': { color: 'var(--ij-selection-foreground, inherit)' },
});

/** Each hidden character drawn as its code. Only the drawing changes: the document, its offsets and what is saved keep it. */
export const hiddenCharacters = highlightSpecialChars({
  specialChars: HIDDEN_CHARACTERS,
  render: (code) => {
    const mark = document.createElement('span');
    mark.className = 'hidden-character';
    mark.dataset.code = characterCode(code);
    return mark;
  },
});

export class CodeMirrorColours {
  private readonly colours: TokenColours;
  /** Per pane, the host's spans by line: present means coloured, absent means the editor's colour. */
  private readonly painted: Map<number, unknown>[];
  private readonly views: (EditorView | undefined)[];
  private readonly timers: (ReturnType<typeof setTimeout> | undefined)[];

  /**
   * `ask` posts the page's own request message: the two pages name it differently
   * (`kind` on the side-by-side page, `type` on the merge page), and the host checks every field.
   */
  constructor(root: HTMLElement, private generation: number, panes: number,
    private readonly ask: (pane: number, from: number, to: number, generation: number) => void) {
    this.colours = new TokenColours(root, generation, panes);
    this.painted = Array.from({ length: panes }, () => new Map());
    this.views = Array.from({ length: panes });
    this.timers = Array.from({ length: panes });
  }

  /** The extensions a pane's view needs: the colour field, and a re-ask once typing pauses. */
  extension(pane: number): Extension {
    return [syntax, EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      this.painted[pane]?.clear();
      this.request(pane, 150);
    })];
  }

  /** Start colouring `view` as pane `pane`: now, and after each scroll. */
  attach(pane: number, view: EditorView): void {
    this.views[pane] = view;
    view.scrollDOM.addEventListener('scroll', () => this.request(pane));
    this.request(pane, 0);
  }

  /** Other texts in the same views: what is painted goes, and each pane asks for the new comparison. */
  restart(generation: number): void {
    this.generation = generation;
    this.colours.generation = generation;
    this.painted.forEach((map, pane) => { map.clear(); this.request(pane, 0); });
  }

  /** Every pane asks again: the theme changed. */
  retheme(): void {
    this.views.forEach((_view, pane) => this.request(pane, 50));
  }

  /** The host's `tokens` message; anything this page did not ask for is ignored. */
  receive(message: { pane?: unknown; generation?: unknown; answer?: unknown }): void {
    const accepted = this.colours.accept(message);
    if (!accepted) return;
    if (accepted.retheme) this.painted.forEach((map) => map.clear());
    const map = this.painted[accepted.pane];
    if (!map) return;
    for (let line = accepted.from; line < accepted.to; line++) map.delete(line);
    for (const [line, spans] of accepted.lines) map.set(line, spans);
    this.paint(accepted.pane);
    if (accepted.partial) this.request(accepted.pane, 0, accepted.to);
  }

  private paint(pane: number): void {
    const view = this.views[pane];
    const map = this.painted[pane];
    if (!view || !map) return;
    const builder = new RangeSetBuilder<Decoration>();
    const doc = view.state.doc;
    for (const line of [...map.keys()].sort((a, b) => a - b)) {
      if (line >= doc.lines) break;
      const text = doc.line(line + 1);
      for (const span of lineToPaint(map.get(line), text.length, this.colours.colours)) {
        builder.add(text.from + span.from, text.from + span.to, Decoration.mark({ class: span.className }));
      }
    }
    view.dispatch({ effects: setSyntax.of(builder.finish()) });
  }

  private request(pane: number, delay = 100, from?: number): void {
    clearTimeout(this.timers[pane]);
    this.timers[pane] = setTimeout(() => {
      const view = this.views[pane];
      if (!view) return;
      const doc = view.state.doc;
      const first = doc.lineAt(view.viewport.from).number - 1;
      const last = doc.lineAt(view.viewport.to).number;
      const window = requestWindow(from ?? first, last, doc.lines, last - first);
      this.ask(pane, window.from, window.to, this.generation);
    }, delay);
  }
}
