/**
 * UT-DIF-106 — Add Selection to Chat: the working-tree lines a side-by-side selection stands for, and the chat command's
 * arguments.
 *
 * @covers REQ-DIF-106
 *
 * Measured on VS Code 1.144.1 with the built-in Copilot: `workbench.action.chat.open` with `attachFiles: [{ uri, range }]` shows the
 * chip `README.md:2-5` only when `range` is a plain 1-based IRange; a `vscode.Range` lost the range.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workingLines, chatRange, chatAttachArgs, SIDE_BY_SIDE_TEXT_CONTEXT } from '../src/core/diff/chat.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// HEAD (a) ↔ working tree (b): a line inserted at b 2; a 5 → b 6..7 replaced; a 8..9 deleted.
const chunks = [
  { kind: 'insert', a: [2, 2], b: [2, 3] },
  { kind: 'replace', a: [5, 6], b: [6, 8] },
  { kind: 'delete', a: [8, 10], b: [9, 9] },
];

describe('UT-DIF-106 — the working-tree lines of a side-by-side selection', () => {
  it('keeps a selection in the working-tree column as it is', () => {
    expect(workingLines(chunks, { pane: 1, from: 1, to: 4 }, 1)).toEqual({ from: 1, to: 4 });
  });
  it('moves a HEAD selection over unchanged lines past an insertion', () => {
    expect(workingLines(chunks, { pane: 0, from: 3, to: 4 }, 1)).toEqual({ from: 4, to: 5 });
  });
  it('takes the whole corresponding block for a HEAD line inside a changed block', () => {
    expect(workingLines(chunks, { pane: 0, from: 5, to: 5 }, 1)).toEqual({ from: 6, to: 7 });
    expect(workingLines(chunks, { pane: 0, from: 4, to: 6 }, 1)).toEqual({ from: 5, to: 8 });
  });
  it('has no lines for a HEAD selection only of lines the working tree deleted: the whole file is attached', () => {
    expect(workingLines(chunks, { pane: 0, from: 8, to: 9 }, 1)).toBeNull();
  });
  it('spans a deleted block when the selection reaches past it', () => {
    expect(workingLines(chunks, { pane: 0, from: 7, to: 10 }, 1)).toEqual({ from: 9, to: 9 });
  });
  it('has no lines when neither column is the working tree (two revisions)', () => {
    expect(workingLines(chunks, { pane: 0, from: 1, to: 2 }, null)).toBeNull();
  });
  it('works with the working tree on the left too', () => {
    expect(workingLines(chunks, { pane: 1, from: 6, to: 7 }, 0)).toEqual({ from: 5, to: 5 });
  });
});

describe('UT-DIF-106 — the chat command\'s arguments', () => {
  const lengths = ['# title', 'two', 'three', 'four', 'five!'].map((line) => line.length);
  it('is a plain, 1-based range over whole lines, several lines', () => {
    const range = chatRange({ from: 1, to: 4 }, (line) => lengths[line] ?? 0);
    expect(range).toEqual({ startLineNumber: 2, startColumn: 1, endLineNumber: 5, endColumn: 6 });
    expect(Object.getPrototypeOf(range)).toBe(Object.prototype);
  });
  it('is one line for a one-line selection', () => {
    expect(chatRange({ from: 0, to: 0 }, (line) => lengths[line] ?? 0)).toEqual({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 8 });
  });
  it('attaches the file with its range, or the whole file without one', () => {
    const uri = { fsPath: '/repo/README.md' };
    const range = { startLineNumber: 2, startColumn: 1, endLineNumber: 5, endColumn: 6 };
    expect(chatAttachArgs(uri, range)).toEqual({ attachFiles: [{ uri, range }] });
    expect(chatAttachArgs(uri, null)).toEqual({ attachFiles: [{ uri }] });
  });
});

/**
 * The right-click entry is VS Code's own menu, not one the page draws: a `webview/context` item on
 * the two columns' text (`SIDE_BY_SIDE_TEXT_CONTEXT` on each column), offered only while chat is there. VS Code keeps its own
 * Cut, Copy and Paste beside it, which a menu drawn by the page would take away.
 */
describe('UT-DIF-106 — the columns\' right-click menu is VS Code\'s own', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  it('contributes Add Selection to Chat to the diff\'s text while chat is there', () => {
    const entries = manifest.contributes.menus['webview/context'].filter((each) => each.command === 'gongjubao.diffView.addSelectionToChat');
    expect(entries).toEqual([{
      command: 'gongjubao.diffView.addSelectionToChat',
      when: `webviewId == 'gongjubao.sideBySideDiff' && webviewSection == ${SIDE_BY_SIDE_TEXT_CONTEXT.webviewSection} && gongjubao.chatAvailable`,
      group: '1_chat@1',
    }]);
    expect(SIDE_BY_SIDE_TEXT_CONTEXT).toEqual({ webviewSection: 'sideBySideText' });
  });
  it('the page writes the context on each column and draws no menu of its own for it', () => {
    const page = readFileSync(join(ROOT, 'src', 'webview', 'side-by-side.ts'), 'utf8');
    expect(page).toContain('JSON.stringify(SIDE_BY_SIDE_TEXT_CONTEXT)');
    expect(page).not.toContain('chatMenu');
    expect(page).not.toMatch(/addEventListener\('contextmenu'/);
  });
});
