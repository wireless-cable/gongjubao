import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { settingProperties } from './manifest.mjs';
import { focusedAfter, isPageFocus } from '../src/core/page-focus.ts';
import { operationsPopup, POPUP_TITLE } from '../src/core/commands/operations-popup.ts';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const keybindings = manifest.contributes.keybindings;
const commands = new Set(manifest.contributes.commands.map((entry) => entry.command));
/** The views a binding may be scoped to without shadowing a VS Code default (REQ-CMD-031). */
const OWN_VIEW = /\bfocusedView == gongjubao\.\w+|\bactiveWebviewPanelId == '?gongjubao\.\w+/;
/**
 * Editor keys VS Code leaves free, measured (`vscode://defaultsettings/keybindings.json`,
 * VS Code 1.138): no default takes them in an editor. IT-CMD-030 checks the same
 * against the running VS Code, so a release that takes one fails there.
 */
const FREE_IN_EDITOR = new Set(['ctrl+alt+a', 'ctrl+alt+z', 'ctrl+alt+shift+a']);

const base = {
  operation: 'none', dirty: false, conflicted: false,
  hasFile: false, hasCommits: true, hasUpstream: true,
};

/** @covers REQ-CMD-031 */
describe('UT-CMD-031 — no binding shadows a VS Code default outside this extension\'s views', () => {
  it('scopes every keybinding to one of this extension\'s views, or to an editor key VS Code leaves free', () => {
    // REQ-CMD-031's acceptance: no entry takes a key without a when clause naming one of this
    // extension's views. With the profile gone (REQ-CMD-030 withdrawn) there is no other way
    // to be allowed a key, so every binding is held to it, not only the five named defaults.
    const unscoped = keybindings.filter((entry) => !OWN_VIEW.test(entry.when ?? '')
      && !(FREE_IN_EDITOR.has(entry.key) && (entry.when ?? '').startsWith('editorTextFocus')));
    expect(unscoped.map((entry) => `${entry.key} -> ${entry.command}`)).toEqual([]);
  });

  it('takes no Ctrl+K, which begins the chords of VS Code', () => {
    expect(keybindings.filter((entry) => [entry.key, entry.mac].some((key) => /^(ctrl|cmd)\+k\b/.test(key ?? ''))).map((entry) => entry.command)).toEqual([]);
  });

  it('names the focus in the page of a view beside `focusedView`, which VS Code does not set there', () => {
    const views = new Set(Object.values(manifest.contributes.views).flat().filter((view) => view.type === 'webview').map((view) => view.id));
    const scoped = keybindings.flatMap((entry) => [...(entry.when ?? '').matchAll(/\bfocusedView == ([\w.]+)([^|]*)/g)]
      .filter((match) => views.has(match[1])).map((match) => ({ entry, page: `gongjubao.focusedPage == ${match[1]}${match[2]}`.trim() })));
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.filter(({ entry, page }) => !entry.when.split('||').some((side) => side.trim() === page)).map(({ entry }) => entry.key)).toEqual([]);
  });

  it('keeps the page that has the focus, whichever of a focus and a blur comes first', () => {
    expect(focusedAfter('', 'a', true, true)).toBe('a');
    expect(focusedAfter('a', 'b', true, true)).toBe('b');
    expect(focusedAfter('b', 'a', false, true)).toBe('b');
    expect(focusedAfter('b', 'b', false, true)).toBe('');
    expect(isPageFocus({ type: 'pageFocus', focused: true })).toBe(true);
    for (const raw of [null, 'pageFocus', { type: 'pageFocus' }, { type: 'pageFocus', focused: 'yes' }, { type: 'ready', focused: true }]) {
      expect(isPageFocus(raw)).toBe(false);
    }
  });

  it('takes no focus from a page that is hidden or closed: its message came late', () => {
    expect(focusedAfter('', 'a', true, false)).toBe('');
    expect(focusedAfter('b', 'a', true, false)).toBe('b');
    expect(focusedAfter('a', 'a', true, false)).toBe('');
  });

  it('rejects a binding scoped to nothing, or to an editor — the control', () => {
    expect(OWN_VIEW.test('gongjubao.hasRepository')).toBe(false);
    expect(OWN_VIEW.test('editorTextFocus && gongjubao.hasRepository')).toBe(false);
    expect(OWN_VIEW.test('view == gongjubao.changes')).toBe(false);
    expect(OWN_VIEW.test('focusedView == gongjubao.graph')).toBe(true);
  });

  it('binds nothing to a command this build does not have', () => {
    // A binding for a command that does not exist is a key the user presses to no effect.
    const orphans = keybindings
      .map((entry) => entry.command)
      .filter((command) => command.startsWith('gongjubao.') && !commands.has(command));
    expect(orphans).toEqual([]);
  });
});

/** @covers REQ-CMD-030 */
describe('UT-CMD-030 — the keymap profile is gone', () => {
  it('has no profile setting, no command to enable it and no walkthrough step', () => {
    expect(Object.keys(settingProperties(manifest)).filter((key) => key.startsWith('gongjubao.keymap.'))).toEqual([]);
    expect([...commands].filter((command) => /keymap/i.test(command))).toEqual([]);
    const steps = manifest.contributes.walkthroughs.flatMap((walkthrough) => walkthrough.steps);
    expect(steps.map((step) => step.id).filter((id) => /keymap/i.test(id))).toEqual([]);
    expect(JSON.stringify(manifest)).not.toMatch(/keymap\.\w*Profile/);
  });
});

/** @covers REQ-CMD-020 */
describe('UT-CMD-020 — the popup lists what makes sense right now', () => {
  it('omits commit-related entries when the tree is clean', () => {
    // The acceptance's first half, verbatim.
    const labels = operationsPopup(base).map((entry) => entry.label);
    expect(labels).not.toContain('Commit…');
    expect(labels).not.toContain('Rollback');
    expect(labels).not.toContain('Stash Changes…');
  });

  it('offers them when there is something to commit — the control', () => {
    const labels = operationsPopup({ ...base, dirty: true }).map((entry) => entry.label);
    expect(labels).toContain('Commit…');
    expect(labels).toContain('Rollback');
  });

  it('puts continue and abort at the top during a paused rebase', () => {
    // The acceptance's second half. Someone who opened this mid-rebase wants out of the
    // rebase; Commit above it would be offering the one thing git will refuse.
    const entries = operationsPopup({ ...base, operation: 'rebase', dirty: true });
    expect(entries[0].label).toBe('Continue Rebase');
    expect(entries[1].label).toBe('Skip or Abort Rebase');
    expect(entries.findIndex((entry) => entry.label === 'Commit…')).toBeGreaterThan(1);
  });

  it('names the operation it is offering to continue', () => {
    expect(operationsPopup({ ...base, operation: 'cherry-pick' })[0].label).toBe('Continue Cherry-Pick');
    expect(operationsPopup({ ...base, operation: 'merge' })[0].label).toBe('Continue Merge');
  });

  it('does not offer to continue a bisect, which has no continue', () => {
    // The same carve-out REQ-RWR-061 makes: a bisect is not a half-applied commit.
    expect(operationsPopup({ ...base, operation: 'bisect' }).map((entry) => entry.group))
      .not.toContain('operation');
  });

  it('offers conflict resolution only while something is conflicted', () => {
    expect(operationsPopup({ ...base, conflicted: true }).map((entry) => entry.label))
      .toContain('Resolve Conflicts…');
    expect(operationsPopup(base).map((entry) => entry.label)).not.toContain('Resolve Conflicts…');
  });

  it('omits file actions with no file, and remote actions with no upstream', () => {
    const none = operationsPopup({ ...base, hasUpstream: false }).map((entry) => entry.label);
    expect(none).not.toContain('Show Diff');
    expect(none).not.toContain('Push…');
    const both = operationsPopup({ ...base, hasFile: true }).map((entry) => entry.label);
    expect(both).toContain('Show Diff');
    expect(both).toContain('Push…');
  });

  it('offers nothing at all in an empty repository with no remote', () => {
    expect(operationsPopup({
      operation: 'none', dirty: false, conflicted: false,
      hasFile: false, hasCommits: false, hasUpstream: false,
    })).toEqual([]);
  });

  it('lists only commands this build registers', () => {
    // A popup entry for a command that does not exist is a row that does nothing.
    const every = operationsPopup({
      operation: 'rebase', dirty: true, conflicted: true,
      hasFile: true, hasCommits: true, hasUpstream: true,
    });
    for (const entry of every) expect(commands.has(entry.command), entry.command).toBe(true);
    expect(POPUP_TITLE).toBe('VCS Operations');
  });
});
