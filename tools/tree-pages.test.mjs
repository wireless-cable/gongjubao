/**
 * UT-BRN-088 — Branches and Worktrees as pages that draw their own choice.
 *
 * @covers REQ-BRN-088
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { choose, isFromTreePage, rowArguments, rowContext, visibleRows } from '../src/core/tree-page.ts';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** @covers REQ-BRN-088 */
describe('UT-BRN-088 — a click, Space or Enter chooses a row or unchooses it', () => {
  it('chooses an unchosen row alone, and a second time unchooses it', () => {
    expect(choose([], 'a', 'choose', false)).toEqual(['a']);
    expect(choose(['a'], 'a', 'choose', false)).toEqual([]);
    expect(choose(['a'], 'b', 'choose', false)).toEqual(['b']);
  });

  it('adds and removes one with Ctrl, and removes only that one from several', () => {
    expect(choose(['a'], 'b', 'choose', true)).toEqual(['a', 'b']);
    expect(choose(['a', 'b'], 'a', 'choose', true)).toEqual(['b']);
    expect(choose(['a', 'b'], 'b', 'choose', false)).toEqual(['a']);
  });

  it('keeps one at most in Worktrees, Ctrl or not', () => {
    expect(choose(['a'], 'b', 'single', true)).toEqual(['b']);
    expect(choose(['a'], 'a', 'single', true)).toEqual([]);
  });
});

/** @covers REQ-BRN-088 */
describe('UT-BRN-088 — rows of any tree, and a command from a row\'s menu', () => {
  it('walks a tree through its own getChildren, a closed row\'s children unseen', () => {
    const tree = { root: ['a', 'b'], a: ['a1'], b: ['b1'] };
    const rows = visibleRows(tree.root, (node) => node === 'a', (node) => tree[node] ?? [], (node) => node in tree);
    expect(rows.map((row) => [row.node, row.level, row.expanded])).toEqual([['a', 1, true], ['a1', 2, null], ['b', 1, false]]);
  });

  it('hands a command the row and the rows it acts on, from the page whose webview the menu was', () => {
    const node = { label: 'x' };
    const page = { viewId: 'gongjubao.branches', owns: (id) => id === 'r', rowOf: () => node, rowsOf: () => [node] };
    const other = { viewId: 'gongjubao.worktrees', owns: () => true, rowOf: () => 'wrong', rowsOf: () => ['wrong'] };
    expect(rowArguments([other, page], [{ ...rowContext('r', 'branchListLocalBranch'), webview: 'gongjubao.branches' }])).toEqual([node, [node]]);
    // Another page's row (Changes) is that page's to read: passed through as it came.
    const changes = { ...rowContext('r', 'file.modified'), webview: 'gongjubao.changes' };
    expect(rowArguments([page], [changes])).toEqual([changes]);
    // The control: a node handed by anything else passes through.
    expect(rowArguments([page], [node, [node]])).toEqual([node, [node]]);
    // A context that names no webview is read by the page that owns its row; one no page owns passes through.
    const elsewhere = { ...other, owns: () => false };
    expect(rowArguments([elsewhere, page], [rowContext('r', 'branchListLocalBranch'), 'extra', 'more'])).toEqual([node, [node], 'more']);
    const unowned = rowContext('gone', 'branchListLocalBranch');
    expect(rowArguments([page], [unowned])).toEqual([unowned]);
  });

  it('declares both views webviews, their row menus on the page\'s webview menu with the conditions the tree had', () => {
    const views = Object.values(manifest.contributes.views).flat();
    for (const id of ['gongjubao.branches', 'gongjubao.worktrees']) expect(views.find((view) => view.id === id).type).toBe('webview');
    const items = manifest.contributes.menus['view/item/context'];
    expect(items.filter((entry) => /view == gongjubao\.(branches|worktrees)\b/.test(entry.when ?? ''))).toEqual([]);
    const rows = manifest.contributes.menus['webview/context'].filter((entry) => /webviewId == 'gongjubao\.(branches|worktrees)'/.test(entry.when ?? ''));
    expect(rows.find((entry) => entry.command === 'gongjubao.checkoutBranch').when)
      .toBe("webviewId == 'gongjubao.branches' && viewItem =~ /^branchList(LocalBranch|RemoteBranch)$/ && !listMultiSelection");
    expect(rows.filter((entry) => entry.when.includes('gongjubao.worktrees')).map((entry) => entry.command).sort())
      .toEqual(['gongjubao.changeSparseFolders', 'gongjubao.openWorktree', 'gongjubao.removeWorktree']);
  });

  it('shades a chosen row, with a bar and a bold label and no funnel, the focus only a ring (mockup C)', () => {
    const css = readFileSync(new URL('../src/webview/tree.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/:not\(\[data-mode='select'\]\) \.row\.selected,[^{]*\{[^}]*color-mix\(in srgb, var\(--vscode-charts-blue\) 16%, transparent\);\s*box-shadow: inset 3px 0 0 var\(--vscode-charts-blue\)/);
    expect(css).toMatch(/\.row\.selected \.label \{\s*font-weight: 600;/);
    expect(css).not.toMatch(/funnel|filter-filled|codicon-filter/);
  });
});

/**
 * REQ-ARC-031: a tree page's messages are checked at the boundary. Every member of `FromTreePage` is accepted as the
 * page sends it; a message with a field of the wrong type, a missing field or an unknown kind is refused, never thrown
 * on (a page VS Code restored from an older build).
 * @covers REQ-ARC-031
 */
describe('UT-ARC-031 — what a tree page may send', () => {
  it('accepts every kind the page sends', () => {
    for (const message of [
      { type: 'ready' },
      { type: 'select', ids: ['a', 'b'], focus: 'b' },
      { type: 'select', ids: [], focus: null },
      { type: 'open', id: 'a' },
      { type: 'expand', id: 'a', open: false },
      { type: 'action', command: 'gongjubao.checkout', id: 'a' },
      { type: 'link', command: 'gongjubao.fetch' },
    ]) expect(isFromTreePage(message), JSON.stringify(message)).toBe(true);
  });

  it('refuses a missing or mistyped field, an unknown kind and what is not an object', () => {
    for (const message of [
      null, undefined, 'ready', 7, [], {}, { type: 'reload' }, { type: 7 },
      { type: 'select', ids: 'a', focus: null }, { type: 'select', ids: ['a', 1], focus: null }, { type: 'select', ids: ['a'] },
      { type: 'select', ids: ['a'], focus: 3 },
      { type: 'open' }, { type: 'open', id: 1 },
      { type: 'expand', id: 'a' }, { type: 'expand', id: 'a', open: 'yes' }, { type: 'expand', open: true },
      { type: 'action', id: 'a' }, { type: 'action', command: 'x' }, { type: 'action', command: 1, id: 'a' },
      { type: 'link' }, { type: 'link', command: null },
    ]) expect(isFromTreePage(message), JSON.stringify(message)).toBe(false);
  });
});
