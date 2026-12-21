/**
 * Keys as a person sees them, and the bindings that take the same key — UT-DIF-055's key-binding block.
 *
 * @covers REQ-DIF-055, REQ-DIF-115
 *
 * The host reads VS Code's default keybindings and the user's file; these are the decisions
 * made on what it read: which key a tooltip names, and which other binding is a conflict.
 */

import { describe, it, expect } from 'vitest';
import {
  parseBindings, normaliseKey, labelFor, effectiveKeys, contextOf, holds, findConflicts, contributedBindings,
} from '../src/core/commands/keys.ts';

const SIDE_BY_SIDE = "activeWebviewPanelId == 'gongjubao.sideBySide'";

/** @covers REQ-DIF-055, REQ-DIF-115 */
describe('UT-DIF-055 — the key a tooltip names, and who else takes it', () => {
  it('reads a keybindings file with comments and trailing commas, and nothing else', () => {
    const text = '// user\n[\n { "key": "alt+down", "command": "x", "when": "editorTextFocus" },\n { "key": 3 },\n]';
    expect(parseBindings(text)).toEqual([{ key: 'alt+down', command: 'x', when: 'editorTextFocus' }]);
    expect(parseBindings('{}')).toEqual([]);
    expect(parseBindings('not json')).toEqual([]);
    // An entry that is not an object is skipped; a `when` that is not text is dropped, the binding kept as global.
    expect(parseBindings('[null, 3, { "key": "alt+up", "command": "y", "when": 7 }]')).toEqual([{ key: 'alt+up', command: 'y' }]);
  });

  it('treats a key the same whatever its case and modifier order', () => {
    expect(normaliseKey('Shift+Alt+Right')).toBe('shift+alt+right');
    expect(normaliseKey('alt+shift+right')).toBe('shift+alt+right');
    expect(normaliseKey('ctrl+k  ctrl+s')).toBe('ctrl+k ctrl+s');
    expect(labelFor('alt+down')).toBe('Alt+Down');
    expect(labelFor('ctrl+k ctrl+s')).toBe('Ctrl+K Ctrl+S');
    expect(labelFor('shift+f7')).toBe('Shift+F7');
  });

  it('names the key the user moved the command to, not the default', () => {
    const defaults = [{ key: 'alt+down', command: 'gongjubao.diff.nextChange', when: SIDE_BY_SIDE }];
    expect(effectiveKeys('gongjubao.diff.nextChange', defaults, [])).toEqual(['alt+down']);
    const moved = [
      { key: 'alt+down', command: '-gongjubao.diff.nextChange' },
      { key: 'ctrl+alt+n', command: 'gongjubao.diff.nextChange' },
    ];
    expect(effectiveKeys('gongjubao.diff.nextChange', defaults, moved)).toEqual(['ctrl+alt+n']);
    // Removed and not re-bound: no key, so the tooltip names none.
    expect(effectiveKeys('gongjubao.diff.nextChange', defaults, [moved[0]])).toEqual([]);
  });

  it('reads the context a binding of ours is active in from its own when clause', () => {
    expect(contextOf(`${SIDE_BY_SIDE} && gongjubao.hasRepository`)).toEqual({
      activeWebviewPanelId: 'gongjubao.sideBySide', 'gongjubao.hasRepository': true,
    });
    // A view by VS Code's key and by its page's: both, so a binding on either is seen.
    expect(contextOf('focusedView == v && n == 1 || gongjubao.focusedPage == v && n == 1')).toEqual({
      focusedView: 'v', 'gongjubao.focusedPage': 'v', n: '1',
    });
    // A binding with no clause is active everywhere: it sets nothing.
    expect(contextOf(undefined)).toEqual({});
  });

  it('evaluates the when clauses keybindings use', () => {
    const context = { activeWebviewPanelId: 'gongjubao.sideBySide' };
    expect(holds(undefined, context)).toBe(true);
    expect(holds('editorTextFocus', context)).toBe(false);
    expect(holds('!editorTextFocus', context)).toBe(true);
    expect(holds("activeWebviewPanelId == 'gongjubao.sideBySide'", context)).toBe(true);
    expect(holds('activeWebviewPanelId != gongjubao.sideBySide', context)).toBe(false);
    expect(holds('editorTextFocus || activeWebviewPanelId =~ /^gongjubao\\./', context)).toBe(true);
    expect(holds('(editorTextFocus || !terminalFocus) && !inputFocus', context)).toBe(true);
    // Unreadable is false: a missed notice rather than an invented one.
    expect(holds('a == (', context)).toBe(false);
    for (const unreadable of ['&', 'editorTextFocus &&', '(editorTextFocus', '!', 'x =~ notARegex', 'x =~', 'a b', 'activeWebviewPanelId ==']) {
      expect(holds(unreadable, context), unreadable).toBe(false);
    }
    expect(holds('   ', context)).toBe(true);
    // The literals, and window state: a key that says nothing of focus holds (Ctrl+F5 under `debuggersAvailable`),
    // a focus key and a setting do not, and neither is known to equal a value.
    expect(holds('true && !false', context)).toBe(true);
    expect(holds('debuggersAvailable', context)).toBe(true);
    expect(holds('config.editor.foo', context)).toBe(false);
    expect(holds('debuggersAvailable == true', context)).toBe(false);
    expect(holds('debuggersAvailable != true', context)).toBe(true);
    // A key the binding's own clause sets to true equals `true`; a match takes the regex's flags.
    expect(holds('gongjubao.hasRepository == true', { 'gongjubao.hasRepository': true })).toBe(true);
    expect(holds('activeWebviewPanelId =~ /^GONGJUBAO\\./i', context)).toBe(true);
    expect(holds('activeWebviewPanelId =~ /^GONGJUBAO\\./', context)).toBe(false);
    expect(holds('focusedView =~ /^$/', context)).toBe(true);
    expect(holds('activeWebviewPanelId == gongjubao.sideBySide || editorTextFocus', context)).toBe(true);
  });

  it('finds a global binding and one whose context can hold, and skips the rest', () => {
    const ours = [{ key: 'alt+down', command: 'gongjubao.diff.nextChange', when: SIDE_BY_SIDE }];
    const others = [
      { key: 'Alt+Down', command: 'user.global' },
      { key: 'alt+down', command: 'editor.action.moveLinesDownAction', when: 'editorTextFocus && !editorReadonly' },
      { key: 'alt+down', command: 'webview.thing', when: "activeWebviewPanelId == 'gongjubao.sideBySide'" },
      { key: 'alt+up', command: 'user.other' },
      { key: 'alt+down', command: '-gongjubao.diff.nextChange' },
      { key: 'alt+down', command: 'gongjubao.diff.nextChange', when: SIDE_BY_SIDE },
    ];
    expect(findConflicts(ours, others).map((conflict) => conflict.other.command))
      .toEqual(['user.global', 'webview.thing']);
  });

  // Only a binding that can take one of our keys is a conflict: VS Code ranks every extension's binding above its own
  // and its built-in extensions' (keybindingsRegistry.ts: core 0–250, built-in 300+, an extension 400+), so the user's
  // file and other extensions' contributions are the only candidates. Each in the platform's key, as VS Code reads it.
  it('reads the bindings of the extensions that can outrank ours: not built in, not ours, in the platform\'s key', () => {
    const extensions = [
      { id: 'vscode.builtin', isBuiltin: true, contributes: { keybindings: [{ key: 'ctrl+f5', command: 'builtin.run' }] } },
      { id: 'wireless-cable.gongjubao', isBuiltin: false, contributes: { keybindings: [{ key: 'ctrl+f5', command: 'gongjubao.refreshLog' }] } },
      { id: 'other.one', isBuiltin: false, contributes: { keybindings: [
        { key: 'ctrl+f9', linux: 'ctrl+f5', mac: 'cmd+f5', win: 'ctrl+f6', command: 'other.refresh', when: 'focusedView == x' },
        { key: 'alt+q', command: 'other.plain' },
        { mac: 'cmd+q', command: 'other.macOnly' },
        { key: 'alt+w' },
      ] } },
      { id: 'other.single', isBuiltin: false, contributes: { keybindings: { key: 'alt+s', command: 'other.single' } } },
      { id: 'other.none', isBuiltin: false, contributes: {} },
      { id: 'other.odd', isBuiltin: false, contributes: { keybindings: [null, 'alt+z'] } },
    ];
    expect(contributedBindings(extensions, 'wireless-cable.gongjubao', 'linux')).toEqual([
      { key: 'ctrl+f5', command: 'other.refresh', when: 'focusedView == x' },
      { key: 'alt+q', command: 'other.plain' },
      { key: 'alt+s', command: 'other.single' },
    ]);
    expect(contributedBindings(extensions, 'wireless-cable.gongjubao', 'darwin').map((binding) => binding.key))
      .toEqual(['cmd+f5', 'alt+q', 'cmd+q', 'alt+s']);
    expect(contributedBindings(extensions, 'wireless-cable.gongjubao', 'win32')[0].key).toBe('ctrl+f6');
    // A platform with no key field of its own reads `key`.
    expect(contributedBindings(extensions, 'wireless-cable.gongjubao', 'freebsd')[0].key).toBe('ctrl+f9');
  });

  it('finds none when nothing else takes the key — the control', () => {
    const ours = [{ key: 'alt+down', command: 'gongjubao.diff.nextChange', when: SIDE_BY_SIDE }];
    expect(findConflicts(ours, [{ key: 'alt+up', command: 'x' }])).toEqual([]);
  });
});
