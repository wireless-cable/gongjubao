import type { EditorView } from '@codemirror/view';
import { linkAt } from '../core/diff/links';

/**
 * Ctrl+click (Cmd+click on macOS) on a web link in a compared file's text opens it, as in VS Code's editor; while
 * the key is held over one, the pointer is a hand. The host checks the address and asks the user.
 */

/** A line's whole text and the place of a character in it, from the text node that draws the character. */
type Locate = (node: Text, offset: number) => { readonly text: string; readonly column: number } | null;

const MAC = /Mac/.test(navigator.platform);
const held = (event: MouseEvent | KeyboardEvent): boolean =>
  (MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey;

/**
 * The character drawn at a point. `caretRangeFromPoint` gives the nearest gap between two characters, also for a
 * point past the line's end, so the boxes of the characters on both sides of the gap decide.
 */
function characterAt(x: number, y: number): { node: Text; offset: number } | null {
  const caret = document.caretRangeFromPoint(x, y);
  const node = caret?.startContainer;
  if (!caret || !(node instanceof Text)) return null;
  for (const offset of [caret.startOffset, caret.startOffset - 1]) {
    if (offset < 0 || offset >= node.length) continue;
    const character = document.createRange();
    character.setStart(node, offset);
    character.setEnd(node, offset + 1);
    if ([...character.getClientRects()].some((box) => x >= box.left && x < box.right && y >= box.top && y < box.bottom)) return { node, offset };
  }
  return null;
}

export function openLinks(surface: HTMLElement, locate: Locate, open: (url: string) => void): void {
  let pointer: { x: number; y: number } | null = null;
  let pressed: string | null = null;
  const linkUnder = (x: number, y: number): string | null => {
    const character = characterAt(x, y);
    if (!character || !surface.contains(character.node)) return null;
    const place = locate(character.node, character.offset);
    return place && linkAt(place.text, place.column);
  };
  const showHand = (event: MouseEvent | KeyboardEvent | null): void => {
    const cursor = event && pointer && held(event) && linkUnder(pointer.x, pointer.y) !== null ? 'pointer' : '';
    if (surface.style.cursor !== cursor) surface.style.cursor = cursor;
  };
  surface.addEventListener('mousemove', (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    showHand(event);
  });
  surface.addEventListener('mouseleave', () => { pointer = null; showHand(null); });
  window.addEventListener('keydown', showHand, true);
  window.addEventListener('keyup', showHand, true);
  window.addEventListener('blur', () => showHand(null));
  // Captured: CodeMirror adds a cursor on Ctrl+mousedown, and leaves alone an event already prevented.
  surface.addEventListener('mousedown', (event) => {
    pressed = event.button === 0 && held(event) ? linkUnder(event.clientX, event.clientY) : null;
    if (pressed !== null) event.preventDefault();
  }, true);
  // On release, and only where the press was, so a press can be taken back by moving away.
  surface.addEventListener('click', (event) => {
    if (pressed !== null && linkUnder(event.clientX, event.clientY) === pressed) open(pressed);
    pressed = null;
  });
}

/** `openLinks` for a CodeMirror column: the line is the document's, as a long one is drawn in part only. */
export function openEditorLinks(view: EditorView, open: (url: string) => void): void {
  openLinks(view.contentDOM, (node, offset) => {
    if (!node.parentElement?.closest('.cm-line')) return null;
    const at = view.posAtDOM(node, offset);
    const line = view.state.doc.lineAt(at);
    return { text: line.text, column: at - line.from };
  }, open);
}
