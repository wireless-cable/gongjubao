import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { keymap, type Command, type EditorView, type KeyBinding } from '@codemirror/view';
import {
  copyLineDown, copyLineUp, cursorDocEnd, cursorDocStart, defaultKeymap, deleteLine, historyKeymap, indentLess, indentMore,
  insertBlankLine, moveLineDown, moveLineUp, redo, selectAll, selectDocEnd, selectDocStart, toggleComment, undo,
} from '@codemirror/commands';
import { selectNextOccurrence } from '@codemirror/search';
import { isKey, setSelectAllKeys } from './select-all';

export { isKey };

/** VS Code's Insert Line Above: a blank line above each caret's line, the caret on it. CodeMirror has none. */
const insertLineBefore: Command = (view) => {
  if (view.state.readOnly) return false;
  view.dispatch(view.state.changeByRange((range) => {
    const line = view.state.doc.lineAt(range.head);
    return { changes: { from: line.from, insert: view.state.lineBreak }, range: EditorSelection.cursor(line.from) };
  }), { scrollIntoView: true, userEvent: 'input' });
  return true;
};

/** The commands `EDITOR_COMMANDS` (src/core/commands/keys.ts) names, by those names. */
const COMMANDS: Readonly<Record<string, Command>> = {
  selectAll, undo, redo, cursorDocStart, cursorDocEnd, selectDocStart, selectDocEnd, deleteLine, selectNextOccurrence,
  copyLineUp, copyLineDown, moveLineUp, moveLineDown, insertLineAfter: insertBlankLine, insertLineBefore, indentMore,
  indentLess, toggleComment,
};
const MANAGED = new Set<Command>(Object.values(COMMANDS));

/** The keys VS Code delivers as `gongjubao.diffView.*` commands (REQ-DIF-055); the editor must not act on them too. */
export const CONTRIBUTED = new Set(['Alt-ArrowUp', 'Alt-ArrowDown', 'Alt-ArrowLeft', 'Alt-ArrowRight']);

/** CodeMirror's own keys, without the commands the user's bindings decide (REQ-DIF-113) and without ours. */
export const baseKeymap: readonly KeyBinding[] = [...historyKeymap, ...defaultKeymap]
  .filter((binding) => !(binding.run && MANAGED.has(binding.run)) && !CONTRIBUTED.has(binding.key ?? ''));

/**
 * REQ-DIF-113: the columns' editing keys, the ones the user's Keyboard Shortcuts
 * hold for VS Code's own commands, reconfigured when the host sends them. Every key here is stopped on the editor,
 * `preventDefault` and `stopPropagation` both: VS Code's webview frame forwards every keydown that reaches the window
 * to the workbench, which answers Ctrl+Z and Ctrl+A a second time with `document.execCommand('undo')` and
 * `('selectAll')` a round trip later. `preventDefault` alone does not stop that (CodeMirror stops propagation only
 * when a binding asks): E2E-CNF-041: Ctrl+Z reached the window with `defaultPrevented` set, the late
 * `undo` put back the `X` CodeMirror had just undone, and the next Ctrl+Z took the wrong step (1 run in 5 alone).
 */
export const editorKeys = new Compartment();

/** The extension a keymap and comment tokens make; `allowMultipleSelections` for Add Selection to Next Find Match. */
function extensionFor(bindings: readonly KeyBinding[], comment: unknown): Extension {
  return [
    keymap.of(bindings.map((binding) => ({ ...binding, preventDefault: true, stopPropagation: true }))),
    EditorState.allowMultipleSelections.of(true),
    comment ? EditorState.languageData.of(() => [{ commentTokens: comment }]) : [],
  ];
}

/** Until the host has said: CodeMirror's own keys for those commands, stopped the same way. */
export const initialEditorKeys = (): Extension => editorKeys.of(extensionFor(
  [...historyKeymap, ...defaultKeymap].filter((binding) => binding.run && MANAGED.has(binding.run) && !CONTRIBUTED.has(binding.key ?? '')),
  undefined,
));

/** The host's keys, checked: an object of key → one of the commands above; anything else is dropped. */
export function keysOf(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null) return {};
  return Object.fromEntries(Object.entries(raw).filter(([key, run]) => typeof key === 'string' && typeof run === 'string' && run in COMMANDS));
}

/** The host's comment tokens, checked: a string `line`, a `block` of two strings, or none. */
function commentOf(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { line, block } = raw as { line?: unknown; block?: { open?: unknown; close?: unknown } };
  const tokens = {
    ...(typeof line === 'string' ? { line } : {}),
    ...(block && typeof block.open === 'string' && typeof block.close === 'string' ? { block: { open: block.open, close: block.close } } : {}),
  };
  return Object.keys(tokens).length > 0 ? tokens : undefined;
}

/** The host's `keys` message, for every column. */
export function applyEditorKeys(views: readonly EditorView[], raw: unknown, comment: unknown): void {
  const keys = keysOf(raw);
  const extension = extensionFor(Object.entries(keys).map(([key, run]) => ({ key, run: COMMANDS[run]! })), commentOf(comment));
  for (const view of views) view.dispatch({ effects: editorKeys.reconfigure(extension) });
  setSelectAllKeys(selectAllOf(keys));
  // How many keys the columns hold now: E2E-DIF-113 waits for a binding added to keybindings.json to arrive.
  document.body.dataset.editorKeys = String(Object.keys(keys).length);
}

/** The keys among `keys` that run Select All: the text fields' Select All follows the columns' (select-all.ts). */
export const selectAllOf = (keys: Readonly<Record<string, string>>): string[] =>
  Object.entries(keys).filter(([, run]) => run === 'selectAll').map(([key]) => key);
