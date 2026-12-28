const TEXT = new Set(['text', 'search', 'url', 'email', 'password', 'tel']);

/** Whether an element is a field that a person types text in. */
export function isTextField(element: EventTarget | null): element is HTMLInputElement | HTMLTextAreaElement {
  return element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && TEXT.has(element.type));
}

/** Whether a key event is `key` as CodeMirror names it (`Ctrl-Shift-Home`). */
export function isKey(event: KeyboardEvent, key: string): boolean {
  const parts = key.split('-');
  const base = parts.pop() ?? '';
  const name = base === 'Space' ? ' ' : base;
  return event.ctrlKey === parts.includes('Ctrl') && event.shiftKey === parts.includes('Shift')
    && event.altKey === parts.includes('Alt') && event.metaKey === parts.includes('Meta')
    && event.key.toLowerCase() === name.toLowerCase();
}

/** REQ-DIF-113: the keys the user's Keyboard Shortcuts give Select All, once a page has them; until then Ctrl/Cmd+A. */
let selectAllKeys: readonly string[] | undefined;
export function setSelectAllKeys(keys: readonly string[]): void {
  selectAllKeys = keys;
}
const isSelectAll = (event: KeyboardEvent): boolean => selectAllKeys
  ? selectAllKeys.some((key) => isKey(event, key))
  : (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a';

/**
 * Ctrl+A in a page's text field selects the field here and goes no further, so VS Code does not run Select All too.
 *
 * VS Code's webview frame forwards a keydown that reaches the document to the window, and Ctrl+A comes back as
 * `document.execCommand('selectAll')` a round trip later. Text typed meanwhile is selected again by it and the next
 * key replaces it: Ctrl+A then `needle` in the find field left `e` (E2E-DIF-110, recorded with a probe on
 * the field: the late `selectAll` called by VS Code's frame after `needl`). Measured: `preventDefault` alone still
 * gets the round trip; a keydown stopped before the document does not. Caught in the capture phase, so the field's
 * own handlers do not see it either.
 *
 * REQ-DIF-116: anywhere else on a page with text columns, `column` selects the text of the column
 * that has the focus, else the one last used, and answers whether it did; the page DOM is never selected (a
 * read-only column took the line numbers, the titles and the scrollbar).
 */
export function keepSelectAllInFields(column?: () => boolean): void {
  document.addEventListener('keydown', (event) => {
    if (!isSelectAll(event)) return;
    const field = event.target;
    if (isTextField(field)) field.select();
    // Behind a question over the page nothing is selected.
    else if ((field as Element | null)?.closest?.('dialog') || !column?.()) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}
