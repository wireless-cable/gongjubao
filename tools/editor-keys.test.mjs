/**
 * UT-DIF-113 — the user's editor keys in the diff and merge columns (REQ-DIF-113): VS Code keys as
 * CodeMirror names them, the keymap the columns take from the user's Keyboard Shortcuts, and comment tokens.
 */

import { describe, it, expect } from 'vitest';
import { codeMirrorKey, editorKeymap, commentTokens, EDITOR_COMMANDS } from '../src/core/commands/keys.ts';

const DEFAULTS = [
  { key: 'ctrl+a', command: 'editor.action.selectAll' },
  { key: 'ctrl+z', command: 'undo' },
  { key: 'ctrl+y', command: 'redo' },
  { key: 'ctrl+shift+z', command: 'redo' },
  { key: 'ctrl+home', command: 'cursorTop', when: 'textInputFocus' },
  { key: 'ctrl+end', command: 'cursorBottom', when: 'textInputFocus' },
  { key: 'ctrl+shift+k', command: 'editor.action.deleteLines', when: 'textInputFocus && !editorReadonly' },
  { key: 'ctrl+d', command: 'editor.action.addSelectionToNextFindMatch', when: 'editorFocus' },
  { key: 'alt+up', command: 'editor.action.moveLinesUpAction', when: 'editorTextFocus && !editorReadonly' },
  { key: 'alt+down', command: 'editor.action.moveLinesDownAction', when: 'editorTextFocus && !editorReadonly' },
  { key: 'ctrl+/', command: 'editor.action.commentLine', when: 'editorTextFocus && !editorReadonly' },
  { key: 'ctrl+k ctrl+c', command: 'editor.action.addCommentLine', when: 'editorTextFocus' },
  { key: 'ctrl+u', command: 'cursorUndo', when: 'textInputFocus' },
];
const OURS = [
  { key: 'alt+up', command: 'gongjubao.diffView.previousChange', when: 'activeWebviewPanelId == \'gongjubao.sideBySide\'' },
  { key: 'alt+down', command: 'gongjubao.diffView.nextChange', when: 'activeWebviewPanelId == \'gongjubao.sideBySide\'' },
  // Ours, but only in the Changes view: it cannot be active in a diff or merge tab, so it takes nothing from them.
  { key: 'ctrl+d', command: 'gongjubao.showDiff', when: 'focusedView == gongjubao.changes || gongjubao.focusedPage == gongjubao.changes' },
];

describe('UT-DIF-113 — the user\'s editor keys in the diff and merge columns', () => {
  /** @covers REQ-DIF-113 */
  it('names a VS Code key as CodeMirror does, and refuses what has no one-for-one name', () => {
    expect(codeMirrorKey('ctrl+shift+k')).toBe('Ctrl-Shift-k');
    expect(codeMirrorKey('Shift+Ctrl+K')).toBe('Ctrl-Shift-k');
    expect(codeMirrorKey('alt+up')).toBe('Alt-ArrowUp');
    expect(codeMirrorKey('cmd+/')).toBe('Meta-/');
    expect(codeMirrorKey('ctrl+pagedown')).toBe('Ctrl-PageDown');
    expect(codeMirrorKey('ctrl+f12')).toBe('Ctrl-F12');
    expect(codeMirrorKey('ctrl+space')).toBe('Ctrl-Space');
    expect(codeMirrorKey('ctrl+k ctrl+c')).toBeNull();
    expect(codeMirrorKey('ctrl+[KeyA]')).toBeNull();
    expect(codeMirrorKey('ctrl+numpad1')).toBeNull();
  });

  /** @covers REQ-DIF-113 */
  it('takes VS Code\'s default keys, leaving ours, chords and commands outside the table alone', () => {
    expect(editorKeymap(DEFAULTS, [], OURS)).toEqual({
      'Ctrl-a': 'selectAll', 'Ctrl-z': 'undo', 'Ctrl-y': 'redo', 'Ctrl-Shift-z': 'redo',
      'Ctrl-Home': 'cursorDocStart', 'Ctrl-End': 'cursorDocEnd', 'Ctrl-Shift-k': 'deleteLine',
      'Ctrl-d': 'selectNextOccurrence', 'Ctrl-/': 'toggleComment',
    });
  });

  /** @covers REQ-DIF-113 */
  it('follows the user\'s file: a moved key, a removed one, and the user\'s binding winning a shared key', () => {
    const user = [
      { key: 'ctrl+y', command: 'editor.action.deleteLines' },
      { key: 'ctrl+shift+k', command: '-editor.action.deleteLines' },
      { key: 'ctrl+d', command: 'workbench.action.something' },
    ];
    const keymap = editorKeymap(DEFAULTS, user, OURS);
    expect(keymap['Ctrl-y']).toBe('deleteLine');
    expect(keymap['Ctrl-Shift-k']).toBeUndefined();
    expect(keymap['Ctrl-d']).toBeUndefined();
    expect(keymap['Ctrl-Shift-z']).toBe('redo');
  });

  /** @covers REQ-DIF-113 */
  it('gives Move Line its Alt+Up/Down only once the user took them from Previous/Next Change', () => {
    const user = [
      { key: 'alt+up', command: '-gongjubao.diffView.previousChange' },
      { key: 'alt+down', command: '-gongjubao.diffView.nextChange' },
    ];
    expect(editorKeymap(DEFAULTS, user, OURS)).toMatchObject({ 'Alt-ArrowUp': 'moveLineUp', 'Alt-ArrowDown': 'moveLineDown' });
    expect(editorKeymap(DEFAULTS, [{ key: 'ctrl+alt+up', command: 'editor.action.moveLinesUpAction' }], OURS))
      .toMatchObject({ 'Ctrl-Alt-ArrowUp': 'moveLineUp' });
  });

  /** @covers REQ-DIF-113 */
  it('knows the comment tokens of the common languages, and none of an unknown one', () => {
    expect(commentTokens('typescript')).toEqual({ line: '//', block: { open: '/*', close: '*/' } });
    expect(commentTokens('python')).toEqual({ line: '#' });
    expect(commentTokens('html')).toEqual({ block: { open: '<!--', close: '-->' } });
    expect(commentTokens('plaintext')).toBeUndefined();
    expect(commentTokens(undefined)).toBeUndefined();
    expect(Object.values(EDITOR_COMMANDS)).toContain('toggleComment');
  });
});
