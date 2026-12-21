/**
 * UT-CMT-081 — a change row's inline actions, as the manifest offers them.
 *
 * @covers REQ-CMT-081
 *
 * The mockup (docs/design/mockups/commit-rows.html): on hover or keyboard focus an
 * unstaged file offers Rollback, Stash… and Stage, a staged file Rollback and Unstage, an unversioned file
 * Delete… and Stage, and a folder or section row the same for what is under it; each is an icon. Delete… is
 * also in the row's context menu. The `when` clauses are evaluated here against each row's context value.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { inlineActionsFor } from '../src/core/changes/rows.ts';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const items = manifest.contributes.menus['webview/context'];
const icons = Object.fromEntries(manifest.contributes.commands.map((command) => [command.command, command.icon]));

/** Whether `when` holds for a row of the Changes view with context value `viewItem` (the clause forms the manifest uses). */
function holds(when, viewItem, incoming = 'off') {
  return when.split('&&').map((clause) => clause.trim()).every((clause) => {
    let m;
    if ((m = clause.match(/^webviewId == '(\S+)'$/))) return m[1] === 'gongjubao.changes';
    // The Log's rows say which they are by section; a Changes row's is `row`.
    if ((m = clause.match(/^webviewSection == (\S+)$/))) return m[1] === 'row';
    if ((m = clause.match(/^viewItem =~ \/(.+)\/$/))) return new RegExp(m[1]).test(viewItem);
    if ((m = clause.match(/^viewItem == (\S+)$/))) return viewItem === m[1];
    if ((m = clause.match(/^viewItem != (\S+)$/))) return viewItem !== m[1];
    // A row without the mark of Always Take Incoming, unless the test says one (REQ-CMT-110).
    if ((m = clause.match(/^incoming(?: == (\S+))?$/))) return (m[1] ?? incoming) === incoming;
    // The Changes tab is open, and one row is selected.
    if (clause === 'gongjubao.changesTab != stashes' || clause === '!listMultiSelection') return true;
    if (clause === 'listMultiSelection') return false;
    throw new Error(`a clause this test cannot read: ${clause}`);
  });
}

const inline = (viewItem) => inlineActionsFor(viewItem).map((action) => action.command.replace('gongjubao.', ''));

describe('UT-CMT-081 — a change row\'s inline actions, each an icon', () => {
  it('offers Rollback, Stash… and Stage on what is unstaged', () => {
    for (const row of ['file.modified', 'file.missing', 'directory.unstaged', 'section.unstaged']) {
      expect([row, inline(row).filter((name) => name !== 'showLocalVersion')]).toEqual([row, ['rollback', 'stashRow', 'stage']]);
    }
  });

  it('offers Rollback and Unstage on what is staged', () => {
    for (const row of ['file.modified.staged', 'file.added.staged', 'directory.staged', 'section.staged']) {
      expect([row, inline(row).filter((name) => name !== 'showLocalVersion')]).toEqual([row, ['rollback', 'unstage']]);
    }
  });

  it('offers Delete… and Stage on what is unversioned, and Delete… in its context menu too', () => {
    for (const row of ['file.unversioned', 'directory.unversioned', 'section.unversioned']) {
      expect([row, inline(row).filter((name) => name !== 'showLocalVersion')]).toEqual([row, ['deleteUntracked', 'stage']]);
      expect(items.some((item) => item.command === 'gongjubao.deleteUntracked' && !item.group.startsWith('inline') && holds(item.when, row))).toBe(true);
    }
    expect(items.some((item) => item.command === 'gongjubao.deleteUntracked' && holds(item.when, 'file.modified'))).toBe(false);
  });

  it('offers only Show Local Version inline on an ignored row, and the conflict actions on a conflicted one (REQ-CNF-034, REQ-CMT-098)', () => {
    expect([inline('file.ignored'), inline('section.ignored')]).toEqual([['showLocalVersion'], []]);
    expect([inline('file.conflicted'), inline('file.conflicted.deletion')]).toEqual([['showLocalVersion', 'openMergeEditor', 'acceptYours', 'acceptTheirs'], ['keepModified', 'keepDeleted']]);
  });

  it('offers no stash, stage-section or three-version entry on a Conflicts row\'s menu (REQ-CNF-034)', () => {
    for (const row of ['file.conflicted.deletion', 'section.conflicts', 'directory.conflicts']) {
      const menu = items.filter((item) => holds(item.when, row)).map((item) => item.command.replace('gongjubao.', ''));
      expect([row, menu.filter((command) => ['stashRow', 'compareThreeVersions', 'acceptYours', 'openMergeEditor'].includes(command))]).toEqual([row, []]);
    }
    const menu = items.filter((item) => holds(item.when, 'file.conflicted.deletion')).map((item) => item.command.replace('gongjubao.', ''));
    expect(menu).toEqual(expect.arrayContaining(['keepModified', 'keepDeleted']));
  });

  it('offers one of Always Take Incoming and its counterpart, in one place, on file and folder rows only (REQ-CMT-110)', () => {
    const offered = (row, mark) => items.filter((item) => /akeIncoming$|TakingIncoming$/.test(item.command) && holds(item.when, row, mark)).map((item) => [item.command.replace('gongjubao.', ''), item.group]);
    for (const row of ['file.modified', 'file.conflicted', 'directory.staged.partial']) {
      expect([row, offered(row, 'off'), offered(row, 'on')]).toEqual([row, [['takeIncoming', '6_incoming@1']], [['stopTakingIncoming', '6_incoming@1']]]);
    }
    expect(offered('section.staged', 'off')).toEqual([]);
  });

  it('offers no entry of Always Take Incoming on a row of the Stashes tab (REQ-CMT-110)', () => {
    const entries = items.filter((item) => /akeIncoming|TakingIncoming/.test(item.command));
    expect(entries).toHaveLength(3);
    const offered = (row, mark) => entries.filter((item) => holds(item.when, row, mark)).length;
    expect([offered('file.modified', 'on'), offered('file.modified', 'off')]).toEqual([2, 2]);
    for (const row of ['stash', 'stashRoot', 'stashFile', 'stashFile.deleted', 'stashUnread']) expect([row, offered(row, 'on'), offered(row, 'off')]).toEqual([row, 0, 0]);
  });

  it('draws each with its icon, the codicon of its command', () => {
    const page = Object.fromEntries(['file.modified', 'file.modified.staged', 'file.unversioned']
      .flatMap((row) => inlineActionsFor(row)).map((action) => [action.command.replace('gongjubao.', ''), action.icon]));
    expect(page).toEqual({ showLocalVersion: 'go-to-file', rollback: 'revert', stashRow: 'archive', stage: 'add', unstage: 'remove', deleteUntracked: 'trash' });
    expect(['rollback', 'stashRow', 'stage', 'unstage', 'deleteUntracked'].map((name) => [name, icons[`gongjubao.${name}`]]))
      .toEqual([['rollback', '$(discard)'], ['stashRow', '$(archive)'], ['stage', '$(add)'], ['unstage', '$(remove)'], ['deleteUntracked', '$(trash)']]);
  });

  it('offers Rollback, Stash…, Stage and Unstage on a partly staged file, its menu Stage and Unstage', () => {
    expect(inline('file.modified.partial')).toEqual(['showLocalVersion', 'rollback', 'stashRow', 'stage', 'unstage']);
    const menu = items.filter((item) => holds(item.when, 'file.modified.partial')).map((item) => item.command.replace('gongjubao.', ''));
    expect(menu).toEqual(expect.arrayContaining(['stage', 'unstage']));
  });
});

/**
 * UT-CMT-098 — the go-to-source icon on a file row.
 *
 * @covers REQ-CMT-098
 *
 * Each file row has a go-to-source icon, like staging or rollback: Show Local Version, the row menu's open-the-source entry, is also the first icon of every file row that
 * has a working-tree file, as VS Code's Source Control puts Open File first (`inline@1`). A file deleted from the
 * working tree (staged, `file.deleted`, or not, `file.missing`) has none, and neither has a delete/modify conflict.
 */
describe('UT-CMT-098 — the go-to-source icon on a file row', () => {
  it('is the first icon of a file row that has a working-tree file, the go-to-file codicon', () => {
    for (const row of ['file.modified', 'file.modified.staged', 'file.modified.partial', 'file.added', 'file.added.staged',
      'file.renamed.staged', 'file.copied.staged', 'file.unversioned', 'file.ignored', 'file.conflicted']) {
      expect([row, inlineActionsFor(row)[0]]).toEqual([row, { command: 'gongjubao.showLocalVersion', icon: 'go-to-file' }]);
    }
  });

  it('is not on a deleted file, a delete/modify conflict, a folder, a section or the operation header', () => {
    for (const row of ['file.deleted', 'file.deleted.staged', 'file.missing', 'file.conflicted.deletion',
      'directory.unstaged', 'directory.staged', 'section.unstaged', 'section.staged', 'section.unversioned', 'operation']) {
      expect([row, inline(row).includes('showLocalVersion')]).toEqual([row, false]);
    }
  });
});

/**
 * UT-CMT-099 — Stage on a staged folder that holds a partly staged file.
 *
 * @covers REQ-CMT-099
 *
 * A folder with changed files has the + icon to stage the files below it fully. A folder or
 * the Staged section with a partly staged file under it is `directory.staged.partial` (`section.staged.partial`) and
 * offers Stage beside Rollback and Unstage, inline and in its menu; a folder whose files are all fully staged offers no
 * Stage, as before.
 */
describe('UT-CMT-099 — Stage on a staged folder that holds a partly staged file', () => {
  it('offers Rollback, Stage and Unstage inline, and Stage and Unstage in the menu', () => {
    for (const row of ['directory.staged.partial', 'section.staged.partial']) {
      expect([row, inline(row)]).toEqual([row, ['rollback', 'stage', 'unstage']]);
      const menu = items.filter((item) => holds(item.when, row)).map((item) => item.command.replace('gongjubao.', ''));
      expect([row, menu]).toEqual([row, expect.arrayContaining(['stage', 'unstage', 'rollback'])]);
    }
  });

  it('offers no Stage on a staged folder whose files are all fully staged', () => {
    for (const row of ['directory.staged', 'section.staged']) {
      expect([row, inline(row).includes('stage')]).toEqual([row, false]);
      expect([row, items.some((item) => item.command === 'gongjubao.stage' && holds(item.when, row))]).toEqual([row, false]);
    }
  });
});
