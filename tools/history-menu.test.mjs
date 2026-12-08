/**
 * UT-HIS-005 — the History row menu is VS Code's own.
 *
 * The rendered menu is `E2E-HIS-032`'s; the commands it runs are `IT-HIS-005`'s.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HISTORY_ACTIONS, HISTORY_MENU, HISTORY_NATIVE_MENU, HISTORY_SECTION,
  historyContext, historyMenuMessage, isFromHistoryPage,
} from '../src/core/history/protocol.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const HASH = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
/** The History-only commands: registered by the History, hidden from the palette. */
const HISTORY_MENU_COMMANDS = HISTORY_NATIVE_MENU.map((entry) => entry.command).filter((id) => id.startsWith('gongjubao.history'));

describe('UT-HIS-005 — the History row menu is VS Code\'s own, contributed from the table', () => {
  it('contributes exactly the table, in its groups and order', () => {
    const contributed = manifest.contributes.menus['webview/context']
      .filter((entry) => entry.when.startsWith(`webviewSection == ${HISTORY_SECTION}`));
    const order = new Map();
    expect(contributed).toEqual(HISTORY_NATIVE_MENU.map((entry) => {
      const at = (order.get(entry.group) ?? 0) + 1;
      order.set(entry.group, at);
      return {
        command: entry.command,
        when: [`webviewSection == ${HISTORY_SECTION}`, ...(entry.when ? [entry.when] : [])].join(' && '),
        group: `${entry.group}@${at}`,
      };
    }));
  });

  it('loses nothing the drawn menu had: every action and every row of REQ-HIS-004', () => {
    const runs = HISTORY_NATIVE_MENU.map((entry) => entry.run);
    for (const action of HISTORY_ACTIONS) expect(runs.some((run) => run.action === action.id), action.id).toBe(true);
    for (const row of HISTORY_MENU) {
      expect(runs.some((run) => run.command === row.id && (run.whole === true) === (row.whole === true)), row.title).toBe(true);
    }
    // Both change actions on selected lines too, as the drawn "(selected lines)" items.
    expect(runs.filter((run) => run.lines).map((run) => run.action)).toEqual(['cherryPickChange', 'revertChange']);
  });

  it('declares the History-only commands with a title, hidden from the palette', () => {
    expect(HISTORY_MENU_COMMANDS).toHaveLength(8);
    const nls = JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8'));
    for (const id of HISTORY_MENU_COMMANDS) {
      const command = manifest.contributes.commands.find((each) => each.command === id);
      expect(command, id).toBeDefined();
      expect(nls[command.title.slice(1, -1)], id).toBeTruthy();
      expect(manifest.contributes.menus.commandPalette).toContainEqual({ command: id, when: 'false' });
    }
    // The twins read apart: the whole commit keeps the Log's title, the file's says so.
    expect(nls['command.gongjubao.historyCopyFilePatch.title']).toBe('Copy Diff for This File');
    expect(nls['command.gongjubao.historySaveFilePatch.title']).toBe('Save Patch for This File…');
    // DESIGN §9.1 Title Case, and the Log's words: Compare Versions is the Log's title for the same compare.
    expect(['CherryPickChange', 'CherryPickLines', 'RevertChange', 'RevertLines', 'CompareVersions']
      .map((id) => nls[`command.gongjubao.history${id}.title`]))
      .toEqual(["Apply This File's Changes", 'Apply Selected Lines', "Revert This File's Changes", 'Revert Selected Lines', 'Compare Versions']);
    expect(nls['command.gongjubao.historyCompareVersions.title']).toBe(nls['command.gongjubao.compareVersions.title']);
  });

  it('hands the when clauses what a row knows: selected lines, a second revision', () => {
    expect(historyContext({ hash: HASH })).toEqual({
      webviewSection: HISTORY_SECTION, preventDefaultContextMenuItems: true, hash: HASH, historyLines: false, historyCompare: false,
    });
    const both = historyContext({ hash: HASH, lines: [{ start: 2, end: 3 }], other: OTHER });
    expect(both).toMatchObject({ historyLines: true, historyCompare: true, lines: [{ start: 2, end: 3 }], other: OTHER });
    // The row marked is the row clicked: nothing to compare with.
    expect(historyContext({ hash: HASH, other: HASH }).historyCompare).toBe(false);
  });

  it('turns a clicked entry into the message the drawn menu posted', () => {
    const context = historyContext({ hash: HASH, lines: [{ start: 2, end: 3 }], other: OTHER });
    expect(historyMenuMessage('gongjubao.historyCherryPickLines', context))
      .toEqual({ kind: 'action', action: 'cherryPickChange', hash: HASH, lines: [{ start: 2, end: 3 }] });
    expect(historyMenuMessage('gongjubao.historyRevertChange', context)).toEqual({ kind: 'action', action: 'revertChange', hash: HASH });
    expect(historyMenuMessage('gongjubao.historyCompareVersions', context))
      .toEqual({ kind: 'action', action: 'compareVersions', hash: HASH, other: OTHER });
    expect(historyMenuMessage('gongjubao.copyCommitPatch', context))
      .toEqual({ kind: 'command', command: 'gongjubao.copyCommitPatch', hash: HASH, whole: true });
    expect(historyMenuMessage('gongjubao.historyCopyFilePatch', context))
      .toEqual({ kind: 'command', command: 'gongjubao.copyCommitPatch', hash: HASH });
    expect(historyMenuMessage('gongjubao.historyBlameRevision', context))
      .toEqual({ kind: 'command', command: 'gongjubao.annotateRevision', hash: HASH });
  });

  it('refuses a context the page could have forged (REQ-ARC-031)', () => {
    const good = historyContext({ hash: HASH });
    expect(historyMenuMessage('workbench.action.reloadWindow', good)).toBeNull();
    expect(historyMenuMessage('gongjubao.createTag', { ...good, hash: 'HEAD~1' })).toBeNull();
    expect(historyMenuMessage('gongjubao.createTag', { ...good, webviewSection: 'logCommit' })).toBeNull();
    expect(historyMenuMessage('gongjubao.historyCompareVersions', good)).toBeNull();
    expect(historyMenuMessage('gongjubao.historyCompareVersions', { ...good, other: '--output=x' })).toBeNull();
    for (const lines of [undefined, [], [{ start: 3, end: 2 }], [{ start: 0, end: 1 }], [{ start: '1', end: 2 }], 'x', [null]]) {
      expect(historyMenuMessage('gongjubao.historyRevertLines', { ...good, lines }), JSON.stringify(lines)).toBeNull();
    }
    // The control: the same entry on a good context runs.
    expect(historyMenuMessage('gongjubao.historyRevertLines', { ...good, lines: [{ start: 1, end: 1 }] })).not.toBeNull();
  });

  it('accepts no menu item posted by the page itself: they run from VS Code\'s menu only', () => {
    expect(isFromHistoryPage({ kind: 'command', command: 'gongjubao.createTag', hash: 'abc1234' })).toBe(false);
    expect(isFromHistoryPage({ kind: 'action', action: 'revertChange', hash: 'abc1234' })).toBe(false);
    expect(isFromHistoryPage({ kind: 'activate', hash: 'abc1234' })).toBe(true);
  });
});
