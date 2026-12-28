/**
 * The Stashes tab's pure parts: a stash's files, its age, the tabs' messages and the manifest's split by tab.
 *
 * @covers REQ-SHV-009
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { stashFilesFrom, stashAge, stashTitle } from '../src/core/stash/files.ts';
import { entriesAt, indexUpdate, parseIndexed, pathsOf } from '../src/core/stash/partial.ts';
import { isFromPage } from '../src/core/changes/rows.ts';
import { render } from './render.mjs';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).contributes;
const nul = (...fields) => fields.map((field) => `${field}\0`).join('');

/** @covers REQ-SHV-009 */
describe('UT-SHV-009 — the Stashes tab', () => {
  it('lists the files with their status, the staged and the unversioned ones marked', () => {
    const files = stashFilesFrom(
      nul('M', 'src/login.ts', 'D', 'legacy.ts', 'R090', 'old.ts', 'new.ts', 'A', 'added.ts'),
      nul('src/login.ts', 'added.ts'),
      nul('notes/todo.txt'));
    expect(files).toEqual([
      { path: 'added.ts', status: 'added', staged: true, untracked: false },
      { path: 'legacy.ts', status: 'deleted', staged: false, untracked: false },
      { path: 'new.ts', status: 'renamed', originalPath: 'old.ts', staged: false, untracked: false },
      { path: 'notes/todo.txt', status: 'unversioned', staged: false, untracked: true },
      { path: 'src/login.ts', status: 'modified', staged: true, untracked: false },
    ]);
  });

  it('says the age in the largest whole unit', () => {
    const now = Date.parse('2026-12-19T12:00:00Z');
    const age = (iso) => render(stashAge(iso, now));
    expect(age('2026-12-19T11:59:40Z')).toBe('now');
    expect(age('2026-12-19T11:15:00Z')).toBe('45 min');
    expect(age('2026-12-19T10:00:00Z')).toBe('2 h');
    expect(age('2026-12-18T11:00:00Z')).toBe('1 day');
    expect(age('2026-12-16T12:00:00+02:00')).toBe('3 days');
    expect(age('2026-12-05T12:00:00Z')).toBe('2 weeks');
    expect(age('2026-08-01T12:00:00Z')).toBe('4 months');
    expect(age('2024-11-01T12:00:00Z')).toBe('2 years');
    // A clock that is behind, and a date git could not write.
    expect(age('2026-12-19T13:00:00Z')).toBe('now');
    expect(age('')).toBe('');
  });

  it('names the stash on its side of a comparison, a long message cut', () => {
    expect(stashTitle('Login form checks\nmore')).toBe('Stash “Login form checks”');
    expect(stashTitle('a\u202eb\u0007c')).toBe('Stash “a⟨U+202E⟩bc”');
    expect(stashTitle('x'.repeat(60))).toBe(`Stash “${'x'.repeat(39)}…”`);
  });

  it('takes a switch to one of the two tabs from the page, and nothing else', () => {
    expect(isFromPage({ type: 'tab', tab: 'stashes' })).toBe(true);
    expect(isFromPage({ type: 'tab', tab: 'changes' })).toBe(true);
    for (const tab of ['log', '', null, undefined, 1]) expect(isFromPage({ type: 'tab', tab })).toBe(false);
  });

  it('shows in the title bar the icons of the open tab, and gives Ctrl+F to Changes only', () => {
    const title = manifest.menus['view/title'].filter((entry) => /view == gongjubao\.changes\b/.test(entry.when));
    const icons = (tab) => title.filter((entry) => entry.group.startsWith('navigation')
      && !entry.when.includes(tab === 'stashes' ? 'gongjubao.changesTab != stashes' : 'gongjubao.changesTab == stashes')).map((entry) => entry.command);
    expect(icons('stashes')).toEqual(['gongjubao.stashAll', 'gongjubao.stashAllFiltered', 'gongjubao.refreshChanges']);
    expect(icons('changes')).toContain('gongjubao.filterChanges');
    const keys = manifest.keybindings.filter((entry) => entry.when.includes('gongjubao.focusedPage == gongjubao.changes'));
    for (const { command, when } of keys) {
      const tab = command === 'gongjubao.showStashedChange' ? 'gongjubao.changesTab == stashes' : 'gongjubao.changesTab != stashes';
      expect(when.split('||').every((side) => side.includes(tab)), command).toBe(true);
    }
  });

  /** @covers REQ-CMT-106, REQ-CNF-005 */
  it('names Stash All as filtered, in the title bar of both tabs and in the palette, exactly while a filter is on', () => {
    for (const [menu, base] of [['view/title', 'view == gongjubao.changes'], ['commandPalette', 'gongjubao.hasRepository']]) {
      const when = (command) => manifest.menus[menu].filter((entry) => entry.command === command).map((entry) => entry.when);
      expect(when('gongjubao.stashAll')).toEqual([`${base} && !gongjubao.changesFiltered`]);
      expect(when('gongjubao.stashAllFiltered')).toEqual([`${base} && gongjubao.changesFiltered`]);
    }
  });

  it('gives a stash row and a stash file their own menus, and the rows of Changes none of theirs', () => {
    const entries = manifest.menus['webview/context'].filter((entry) => entry.when.includes("webviewId == 'gongjubao.changes'"));
    const titles = (viewItem) => entries.filter((entry) => entry.when.endsWith(viewItem)).map((entry) => entry.command);
    expect(titles('viewItem == stash')).toEqual(['gongjubao.applyStash', 'gongjubao.popStash', 'gongjubao.branchFromStash', 'gongjubao.showStashDiff',
      'gongjubao.compareStashWithLocal', 'gongjubao.copyStashRevision', 'gongjubao.dropStash', 'gongjubao.clearStashes']);
    expect(titles('viewItem =~ /^stashFile/').slice(0, 2)).toEqual(['gongjubao.openStashedFile', 'gongjubao.showStashedChange']);
    // A file that the stash deletes has no stashed version to show.
    expect(titles('viewItem == stashFile')).toEqual(['gongjubao.showStashedVersion']);
    for (const entry of entries.filter((each) => !/viewItem (==|=~) (\/\^)?stash/.test(each.when))) {
      const viewItem = /viewItem =~ \/(.+?)\/(?: |$)/.exec(entry.when)?.[1] ?? /viewItem == (\S+)/.exec(entry.when)?.[1];
      expect(viewItem ? ['stash', 'stashFile', 'stashRoot'].some((each) => new RegExp(viewItem).test(each)) : !entry.when.includes('gongjubao.changesTab != stashes'), entry.command).toBe(false);
    }
  });
});

/** @covers REQ-SHV-011 */
describe('UT-SHV-011 — Apply Selected Files', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const file = (path, over = {}) => ({ path, status: 'modified', staged: false, untracked: false, ...over });

  it('takes a renamed file as both its paths', () => {
    expect(pathsOf([file('new', { status: 'renamed', originalPath: 'old' }), file('b')])).toEqual(['b', 'new', 'old']);
    // The file a copy was made from is not touched.
    expect(pathsOf([file('copy', { status: 'copied', originalPath: 'from' })])).toEqual(['copy']);
  });

  it('takes from a tree exactly the paths asked for, not a folder of the same name', () => {
    const listed = `100644 blob ${A}\tx/inside\x00120000 blob ${A}\tlink\x00100644 blob ${B}\ta b\0`;
    expect(entriesAt(listed, new Set(['x', 'a b', 'link']))).toEqual([`120000 blob ${A}\tlink`, `100644 blob ${B}\ta b`]);
  });

  it('reads the index with its stages and the files a sparse checkout left out', () => {
    expect(parseIndexed(`H 100644 ${A} 0\tx\0S 100755 ${A} 0\tleft out\0M 100644 ${B} 2\tc\0`).map(({ path, stage, skipped }) => [path, stage, skipped]))
      .toEqual([['x', '0', false], ['left out', '0', true], ['c', '2', false]]);
  });

  it('gives the index the conflicts and the added files, and no merged change', () => {
    const merged = `100644 ${A} 0\tmerged\x00100644 ${A} 0\tadded\x00100644 ${A} 1\tc\x00100644 ${B} 3\tc\0`;
    expect(indexUpdate({ merged, objectId: 40, added: new Set(['added']), shown: [`100644 ${A} 0\thidden`, `100644 ${A} 0\tc`] })).toEqual({
      conflicts: ['c'], stdin: `0 ${'0'.repeat(40)}\tc\x00100644 ${A} 1\tc\x00100644 ${B} 3\tc\x00100644 ${A} 0\tadded\x00100644 ${A} 0\thidden\0`,
    });
    expect(indexUpdate({ merged: `100644 ${A} 0\tmerged\0`, objectId: 40, added: new Set(), shown: [] })).toEqual({ conflicts: [], stdin: '' });
  });

  it('draws a selected row and the open tab in high contrast with a line, as it has no colour for them', () => {
    const css = (name) => readFileSync(new URL(`../src/webview/${name}.css`, import.meta.url), 'utf8');
    const contrast = "body\\[data-vscode-theme-kind\\^='vscode-high-contrast'\\] ";
    expect(css('tree')).toMatch(new RegExp(`${contrast}\\.row\\.selected \\{\\s+box-shadow: inset 0 0 0 1px var\\(--vscode-contrastBorder\\);`));
    expect(css('changes')).toMatch(new RegExp(`${contrast}\\.tab\\[aria-selected='true'\\] \\{[^}]*border-bottom-width: 3px;`));
  });

  it('offers Apply File for one file and Apply Selected Files for several', () => {
    const entry = (command) => manifest.menus['webview/context'].find((each) => each.command === command).when;
    expect(entry('gongjubao.applyStashedFile')).toContain('!listMultiSelection');
    expect(entry('gongjubao.applyStashedFiles')).toMatch(/ && listMultiSelection/);
  });
});
