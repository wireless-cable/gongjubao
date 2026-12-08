import { Compartment, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { middleLine } from '../core/diff/scroll-sync';
import { NO_WRAP, pageWrap, sameWrap, type Wrap } from '../core/diff/word-wrap';
import { editorGeometry, leads } from './column-geometry';

/** REQ-DIF-107: each CodeMirror column's word wrap, reconfigured in place when the host says. */
export const wrapping = new Compartment();

/** A line's left and right padding in CodeMirror's base theme (`0 2px 0 6px`), outside the N characters. */
const LINE_PADDING = 8;

/**
 * How a column wraps: `on` at its width, `wordWrapColumn` at N characters (wider scrolls), `bounded` at the smaller.
 * `wordWrapColumn` pins the width by its minimum and maximum too: CodeMirror holds an unwrapped column as wide as
 * its widest measured line by an inline `flex-basis` on `.cm-content`, which outranks this theme's and outlives a
 * wrap until its next redraw; with no shrink that kept the merge view's Merged column 5040 px wide.
 */
export function wrapExtension(wrap: Wrap | null): Extension {
  if (!wrap || wrap.mode === 'off') return [];
  const width = `calc(${wrap.column}ch + ${LINE_PADDING}px)`;
  const content = wrap.mode === 'wordWrapColumn' ? { flex: `0 0 ${width}`, width, minWidth: width, maxWidth: width }
    : wrap.mode === 'bounded' ? { maxWidth: width } : {};
  return [EditorView.lineWrapping, EditorView.theme({ '.cm-content': content })];
}

/**
 * A scroll that comes before CodeMirror has placed the middle line wins over the placing (the gate on c1c952d5:
 * E2E-DIF-108's scroll to the top, made while frames were late, was taken back to line 50 by the held
 * `scrollIntoView` the next measure applied; a user's scroll would snap back the same way). CodeMirror applies
 * the target in the measure its own scroll handler runs, so the scroll is caught on the way down (capture, on the
 * editor), and the target replaced by the position the scroll reached. The measure that applies the target runs
 * the request below first, which ends the watch.
 */
function yieldToScroll(view: EditorView): void {
  const scrolled = () => {
    stop();
    view.dispatch({ effects: view.scrollSnapshot() });
  };
  const stop = () => view.dom.removeEventListener('scroll', scrolled, true);
  view.dom.addEventListener('scroll', scrolled, true);
  view.requestMeasure({ read: () => undefined, write: stop });
}

/** What the page shows; it starts unwrapped. */
let shown: Wrap = NO_WRAP;

/**
 * The host's `wrap`, checked, for every column. The line in the middle stays there, which a wrap moves: in the column that leads by CodeMirror's own `scrollIntoView`, which it holds through the
 * measuring of the new heights, and the others follow it through the alignment once those heights are measured, so
 * they stay level with it. Each column put at its own middle line was a row out (E2E-DIF-108: 19 px), where the
 * alignment's lines fall between them.
 */
export function applyWrap(views: readonly EditorView[], raw: unknown, follow: (view: EditorView, line: number) => void): void {
  const wrap = pageWrap(raw);
  // The same again (the page's load, with wrap off) moves nothing: the merge view's opening scroll stays.
  if (!wrap || sameWrap(wrap, shown)) return;
  shown = wrap;
  const primary = views.find((view) => leads(view.scrollDOM) && view.dom.offsetParent !== null) ?? views[0];
  if (!primary) return;
  const line = Math.min(Math.floor(middleLine(editorGeometry(primary))), primary.state.doc.lines - 1);
  for (const view of views) {
    const reconfigure = wrapping.reconfigure(wrapExtension(wrap));
    view.dispatch({ effects: view === primary ? [reconfigure, EditorView.scrollIntoView(view.state.doc.line(line + 1).from, { y: 'center' })] : reconfigure });
  }
  yieldToScroll(primary);
  requestAnimationFrame(() => follow(primary, middleLine(editorGeometry(primary))));
}
