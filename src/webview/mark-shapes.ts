/**
 * REQ-DIF-123: the changed-character highlights of a CodeMirror pane drawn as shapes, in a layer under the text.
 * The marks and the lines in no pair keep their classes (`tw-text-removed`, `tw-text-inserted`) and paint nothing
 * themselves; this layer measures their boxes in the viewport and draws one path per shape of touching highlights
 * (`shapeOutlines`): the theme's text colour as its fill, in high contrast the dashed text border as one closed
 * outline. Only what is rendered is measured, so a keystroke costs the viewport, not the document.
 */

import type { Extension, StateEffectType } from '@codemirror/state';
import { Direction, EditorView, layer, type DecorationSet, type LayerMarker } from '@codemirror/view';
import { shapeOutlines, type Box } from '../core/diff/shapes';

const SVG = 'http://www.w3.org/2000/svg';
const KINDS = ['tw-text-removed', 'tw-text-inserted'] as const;

/** One kind's shapes in a pane: an SVG at the layer's origin with a path per shape. */
class Shapes implements LayerMarker {
  constructor(private readonly kind: string, private readonly paths: readonly string[]) {}

  eq(other: LayerMarker): boolean {
    return other instanceof Shapes && other.kind === this.kind && other.paths.join() === this.paths.join();
  }

  draw(): HTMLElement {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'tw-shapes');
    for (const d of this.paths) {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('class', `tw-shape ${this.kind}`);
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg as unknown as HTMLElement;
  }
}

/** A marker that only says so: the pane paints its marks plainly, one box each, while it is drawn. */
class Plain implements LayerMarker {
  eq(other: LayerMarker): boolean {
    return other instanceof Plain;
  }

  draw(): HTMLElement {
    const element = document.createElement('div');
    element.className = 'tw-plain-marks';
    return element;
  }
}

/** The boxes of `kind`'s highlights on screen, in the layer's coordinates (CodeMirror's own `getBase`). */
function boxes(view: EditorView, kind: string): Box[] {
  const rect = view.scrollDOM.getBoundingClientRect();
  const left = (view.textDirection === Direction.LTR ? rect.left : rect.right - view.scrollDOM.clientWidth * view.scaleX) - view.scrollDOM.scrollLeft * view.scaleX;
  const top = rect.top - view.scrollDOM.scrollTop * view.scaleY;
  return [...view.contentDOM.querySelectorAll(`.${kind}`)].flatMap((element) => {
    // A line in no pair: its text's box, without the line's padding, so it lines up with a mark at column 0 under it.
    const style = element.classList.contains('cm-line') ? getComputedStyle(element) : null;
    const [padLeft, padRight] = style ? [parseFloat(style.paddingLeft) * view.scaleX, parseFloat(style.paddingRight) * view.scaleX] : [0, 0];
    // Each box an element has (a mark is an inline block, one box; the boxes of one row are joined into one span).
    return [...element.getClientRects()].map((box) => ({ left: (box.left + padLeft - left) / view.scaleX, right: (box.right - padRight - left) / view.scaleX,
      top: (box.top - top) / view.scaleY, bottom: (box.bottom - top) / view.scaleY }));
  });
}

/**
 * The layer for a page whose marks arrive by `setMarks`: drawn again after the text, the viewport or the layout
 * changed, after new marks and after a reconfiguration, and on nothing else (a find, a scroll into view, new syntax
 * colours leave the marks' boxes as they were).
 */
export const markShapes = (setMarks: StateEffectType<DecorationSet>): Extension => layer({
  above: false,
  update: (update) => update.docChanged || update.viewportChanged || update.geometryChanged
    || update.transactions.some((transaction) => transaction.reconfigured || transaction.effects.some((effect) => effect.is(setMarks))),
  markers: (view) => KINDS.flatMap((kind) => {
    const paths = shapeOutlines(boxes(view, kind));
    // Too many highlights on screen to join: each mark paints its own box (`.tw-plain-marks`, three-way.css).
    if (paths === null) return [new Plain()];
    return paths.length > 0 ? [new Shapes(kind, paths)] : [];
  }),
});
