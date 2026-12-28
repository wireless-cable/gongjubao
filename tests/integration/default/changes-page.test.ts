import * as assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { rowContext } from '../../../src/core/tree-page';
import { api, hideChanges, reset, write, rowsFor, waitFor, statusOf, git, root, withGatedGit, type PageMessage } from '../support/harness';

/**
 * IT-CMT-090 — the Changes view as a webview page keeps what the tree did.
 *
 * @covers REQ-CMT-090, REQ-CMT-091, REQ-CMT-015
 *
 * Tier 2 cannot click inside a webview, so it sends the page's own messages to the host (`receive`) and reads
 * what the host sent back (`posted`); E2E-CMT-090 clicks the real page.
 */
describe('IT-CMT-090 — the Changes page', function () {
  this.timeout(60_000);

  /** The rows the page was last sent, after a fresh draw. */
  async function drawn(): Promise<PageMessage> {
    const { changesPage } = await api();
    // By identity: the host keeps the last 50 messages, so the count stops growing.
    const before = changesPage.posted[changesPage.posted.length - 1];
    await changesPage.receive({ type: 'ready' });
    await waitFor(() => changesPage.posted[changesPage.posted.length - 1] !== before, 'the page to be drawn');
    return changesPage.posted[changesPage.posted.length - 1]!;
  }
  const rowOf = (message: PageMessage, label: string) => message.rows.find((row) => row.label === label);

  beforeEach(async () => {
    await reset();
    write('page-a.txt', 'a\n');
    write('page-b.txt', 'b\n');
    write('page-c.txt', 'c\n');
    git('add', '--', 'page-a.txt', 'page-b.txt', 'page-c.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'page base');
    write('page-a.txt', 'a changed\n');
    write('page-b.txt', 'b changed\n');
    write('page-c.txt', 'c changed\n');
    git('add', '--', 'page-c.txt');
    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => rowsFor(changes, 'page-a.txt').length === 1 && rowsFor(changes, 'page-c.txt').length === 1, 'the three rows');
  });

  it('draws Staged on the band, the line under it, and each box as the index says', async () => {
    const page = await drawn();
    const staged = page.rows.find((row) => row.level === 1 && row.viewItem === 'section.staged');
    const unstaged = page.rows.find((row) => row.level === 1 && row.viewItem === 'section.unstaged');
    assert.ok(staged && unstaged, JSON.stringify(page.rows.map((row) => row.label)));
    assert.equal(staged.staged, true);
    assert.equal(rowOf(page, 'page-c.txt')?.staged, true, 'a staged file sits on the band');
    assert.equal(rowOf(page, 'page-a.txt')?.staged, false);
    assert.equal(unstaged.divider, true, 'the line above Unstaged');
    assert.deepEqual(page.rows.filter((row) => row.divider).length, 1, 'and nowhere else');
    assert.equal(rowOf(page, 'page-c.txt')?.mark, 'checked');
    assert.equal(rowOf(page, 'page-a.txt')?.mark, 'unchecked');
  });

  it('names each row for a screen reader and gives it the menu context the tree gave', async () => {
    const page = await drawn();
    const row = rowOf(page, 'page-a.txt')!;
    assert.match(row.name, /^page-a\.txt, Modified/);
    // The page builds the menu context from the row's id and view item (`rowContext`), and reads its actions from the
    // message's table by view item (once a message, not on every row).
    assert.deepEqual(rowContext(row.id, row.viewItem), { webviewSection: 'row', viewItem: 'file.modified', rowId: row.id, preventDefaultContextMenuItems: true });
    assert.deepEqual(page.actions[row.viewItem]?.map((action) => action.command), ['gongjubao.showLocalVersion', 'gongjubao.rollback', 'gongjubao.stashRow', 'gongjubao.stage']);
  });

  it('runs a menu command on the whole selection when the clicked row is in it', async () => {
    const { changesPage } = await api();
    const page = await drawn();
    const a = rowOf(page, 'page-a.txt')!;
    const b = rowOf(page, 'page-b.txt')!;
    await changesPage.receive({ type: 'select', ids: [a.id, b.id], focus: b.id });
    assert.deepEqual(changesPage.rowsOf(rowContext(b.id, b.viewItem)).map((row) => row.path).sort(), ['page-a.txt', 'page-b.txt']);
    await vscode.commands.executeCommand('gongjubao.stage', rowContext(b.id, b.viewItem));
    await waitFor(() => statusOf('page-a.txt') === 'M ' && statusOf('page-b.txt') === 'M ', 'both staged');
  });

  it('runs a menu command on the clicked row alone when it is outside the selection', async () => {
    const { changesPage } = await api();
    const page = await drawn();
    const a = rowOf(page, 'page-a.txt')!;
    const b = rowOf(page, 'page-b.txt')!;
    await changesPage.receive({ type: 'select', ids: [a.id], focus: a.id });
    assert.deepEqual(changesPage.rowsOf(rowContext(b.id, b.viewItem)).map((row) => row.path), ['page-b.txt']);
  });

  it('runs a command by path on a file that went to another section after the page drew its row, and Rollback refuses it', async () => {
    const { changesPage, changes, repositories } = await api();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warning: window.showWarningMessage, information: window.showInformationMessage };
    const told: string[] = [];
    let questions = 0;
    window.showWarningMessage = async () => { questions += 1; return 'Rollback'; };
    window.showInformationMessage = async (text: string) => { told.push(text); return undefined; };
    try {
      const page = await drawn();
      const a = rowOf(page, 'page-a.txt')!;
      const c = rowOf(page, 'page-c.txt')!;
      // The menu is open on the drawn rows; then a refresh puts page-a.txt under Staged and page-c.txt under Unstaged.
      git('add', '--', 'page-a.txt');
      git('reset', '-q', '--', 'page-c.txt');
      await repositories.rescan();
      await waitFor(() => rowsFor(changes, 'page-a.txt').some((row) => row.id !== a.id) && rowsFor(changes, 'page-c.txt').some((row) => row.id !== c.id), 'both rows moved');
      assert.deepEqual(changesPage.rowsOf(rowContext(a.id, a.viewItem), undefined, true).map((row) => row.path), ['page-a.txt'], 'by path');
      // Rollback on the Staged row resets the index only; on the moved row it would discard page-c.txt's change.
      await hideChanges();
      await vscode.commands.executeCommand('gongjubao.rollback', rowContext(c.id, c.viewItem));
      assert.equal(questions, 0, 'Rollback asked nothing');
      assert.equal(statusOf('page-c.txt'), ' M', 'the change in the working tree is kept');
      assert.deepEqual(told, ['page-c.txt moved to Unstaged; nothing was done.']);
    } finally {
      Object.assign(window, { showWarningMessage: saved.warning, showInformationMessage: saved.information });
    }
  });

  it('stages a row ticked on the page, and runs only the actions a row was offered', async () => {
    const { changesPage } = await api();
    const page = await drawn();
    const a = rowOf(page, 'page-a.txt')!;
    await changesPage.receive({ type: 'action', id: a.id, command: 'gongjubao.unstage' });
    assert.equal(statusOf('page-a.txt'), ' M', 'Unstage was not offered on an unstaged row, so nothing ran');
    await changesPage.receive({ type: 'toggle', id: a.id, checked: true });
    await waitFor(() => statusOf('page-a.txt') === 'M ', 'the tick to stage it');
  });

  it('folds a section the page closes and keeps it folded across a redraw', async () => {
    const { changesPage } = await api();
    const page = await drawn();
    const staged = page.rows.find((row) => row.viewItem === 'section.staged')!;
    await changesPage.receive({ type: 'expand', id: staged.id, open: false });
    const after = await drawn();
    assert.equal(after.rows.find((row) => row.id === staged.id)?.expanded, false);
    assert.equal(rowOf(after, 'page-c.txt'), undefined, 'its file is not drawn');
    await changesPage.receive({ type: 'expand', id: staged.id, open: true });
    assert.ok(rowOf(await drawn(), 'page-c.txt'));
  });

  it('opens a diff while a stage is held, and the stages asked meanwhile run in order', async () => {
    const { changesPage } = await api();
    const page = await drawn();
    const a = rowOf(page, 'page-a.txt')!;
    const b = rowOf(page, 'page-b.txt')!;
    const c = rowOf(page, 'page-c.txt')!;
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stages = [changesPage.receive({ type: 'toggle', id: a.id, checked: true })];
      await waitFor(() => gate.reached('add'), 'the stage of page-a.txt held in git add');
      // Space on b, then Space again on a's row, before the first stage is done.
      stages.push(changesPage.receive({ type: 'toggle', id: b.id, checked: true }));
      stages.push(changesPage.receive({ type: 'toggle', id: a.id, checked: false }));
      await changesPage.receive({ type: 'open', id: c.id });
      const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).map((tab) => tab.label);
      assert.ok(tabs.some((label) => label.startsWith('page-c.txt')), `page-c.txt's diff open while git add is held: ${JSON.stringify(tabs)}`);
      gate.release('add');
      await Promise.all(stages);
    });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.deepEqual(['page-a.txt', 'page-b.txt', 'page-c.txt'].map(statusOf), [' M', 'M ', 'M '],
      'the last ask for each row: a unstaged again, b staged, c as it was');
  });
});

/**
 * IT-CMT-096 — a partly staged file's row, and + and − in the box's place.
 *
 * @covers REQ-CMT-096
 *
 * No checkboxes: + and − stage and unstage, and a partly staged file's row has a background of its own and the
 * hover says "partly staged". What the host sends the page for a file
 * staged and changed again, and for one staged or changed only; then + on the partly staged row, sent as the page
 * sends it, stages the rest and the row is no longer partly staged. E2E-CMT-096 reads the drawn row.
 */
describe('IT-CMT-096 — the partly staged row', function () {
  this.timeout(60_000);

  async function drawn(): Promise<PageMessage> {
    const { changesPage } = await api();
    const before = changesPage.posted[changesPage.posted.length - 1];
    await changesPage.receive({ type: 'ready' });
    await waitFor(() => changesPage.posted[changesPage.posted.length - 1] !== before, 'the page to be drawn');
    return changesPage.posted[changesPage.posted.length - 1]!;
  }
  const rowOf = (message: PageMessage, label: string) => message.rows.find((row) => row.label === label);

  beforeEach(async () => {
    await reset();
    for (const name of ['part-p.txt', 'part-s.txt', 'part-u.txt']) write(name, `${name}\n`);
    git('add', '--', 'part-p.txt', 'part-s.txt', 'part-u.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'part base');
    write('part-p.txt', 'p staged\n');
    write('part-s.txt', 's staged\n');
    git('add', '--', 'part-p.txt', 'part-s.txt');
    write('part-p.txt', 'p staged\nand changed again\n');
    write('part-u.txt', 'u changed\n');
    assert.equal(statusOf('part-p.txt'), 'MM', 'the fixture: a partly staged file');
    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => rowsFor(changes, 'part-p.txt').length === 1 && rowsFor(changes, 'part-u.txt').length === 1, 'the three rows');
  });

  it('marks the partly staged file partial and its hover says (partly staged); a staged or changed file neither', async () => {
    const page = await drawn();
    const partial = rowOf(page, 'part-p.txt')!;
    assert.equal(partial.partial, true);
    assert.match(partial.tooltip, /^Modified \(partly staged\)$/m, partial.tooltip);
    assert.match(partial.name, /partly staged/);
    for (const label of ['part-s.txt', 'part-u.txt']) {
      const row = rowOf(page, label)!;
      assert.equal(row.partial, false, label);
      assert.doesNotMatch(row.tooltip, /partly staged/, label);
    }
    assert.ok(page.rows.filter((row) => row.kind !== 'file').every((row) => !row.partial), 'no folder or section is partial');
  });

  it('stages the rest on + and unstages it all on −, as the page sends them', async () => {
    const { changesPage } = await api();
    const partial = rowOf(await drawn(), 'part-p.txt')!;
    assert.deepEqual((await drawn()).actions[partial.viewItem]?.map((action) => action.command).filter((command) => /stage$/.test(command)),
      ['gongjubao.stage', 'gongjubao.unstage'], 'both + and − on the row');
    await changesPage.receive({ type: 'action', id: partial.id, command: 'gongjubao.stage' });
    await waitFor(() => statusOf('part-p.txt') === 'M ', 'the + to stage the rest');
    await waitFor(async () => rowOf(await drawn(), 'part-p.txt')?.partial === false, 'the row no longer partly staged');
    const staged = rowOf(await drawn(), 'part-p.txt')!;
    await changesPage.receive({ type: 'action', id: staged.id, command: 'gongjubao.unstage' });
    await waitFor(() => statusOf('part-p.txt') === ' M', 'the − to unstage it');
  });
});

/**
 * IT-CMT-098 — the go-to-source icon on a file row.
 *
 * @covers REQ-CMT-098
 *
 * Each file row has a go-to-source icon beside the stage and revert icons. What the host sends the page: Show Local
 * Version first on a changed, a staged and an unversioned file's
 * row, by the row's context value, and not on a file deleted in the working tree or staged as deleted. Sent as the page
 * sends it, it opens the working-tree file in a text editor. E2E-CMT-098 reads the drawn icon.
 */
describe('IT-CMT-098 — the go-to-source icon on a file row', function () {
  this.timeout(60_000);

  async function drawn(): Promise<PageMessage> {
    const { changesPage } = await api();
    const before = changesPage.posted[changesPage.posted.length - 1];
    await changesPage.receive({ type: 'ready' });
    await waitFor(() => changesPage.posted[changesPage.posted.length - 1] !== before, 'the page to be drawn');
    return changesPage.posted[changesPage.posted.length - 1]!;
  }
  const rowOf = (message: PageMessage, label: string) => message.rows.find((row) => row.label === label);
  const offered = (message: PageMessage, label: string) => message.actions[rowOf(message, label)!.viewItem]?.map((action) => action.command) ?? [];

  beforeEach(async () => {
    await reset();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const name of ['src-m.txt', 'src-s.txt', 'src-d.txt', 'src-r.txt']) write(name, `${name}\n`);
    git('add', '--', 'src-m.txt', 'src-s.txt', 'src-d.txt', 'src-r.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'source base');
    write('src-m.txt', 'm changed\n');
    write('src-s.txt', 's changed\n');
    git('add', '--', 'src-s.txt');
    write('src-u.txt', 'u new\n');
    git('rm', '-q', '--', 'src-d.txt');
    rmSync(join(root(), 'src-r.txt'));
    assert.deepEqual(['src-m.txt', 'src-s.txt', 'src-d.txt', 'src-r.txt'].map(statusOf), [' M', 'M ', 'D ', ' D'], 'the fixture');
    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => ['src-m.txt', 'src-s.txt', 'src-u.txt', 'src-d.txt', 'src-r.txt'].every((name) => rowsFor(changes, name).length === 1), 'the five rows');
  });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('offers Open File (Show Local Version) first on a file row with a working-tree file, and not on a deleted file', async () => {
    const page = await drawn();
    for (const label of ['src-m.txt', 'src-s.txt', 'src-u.txt']) {
      assert.equal(offered(page, label)[0], 'gongjubao.showLocalVersion', `${label}: ${rowOf(page, label)!.viewItem} ${JSON.stringify(offered(page, label))}`);
      assert.equal(page.actions[rowOf(page, label)!.viewItem]?.[0]?.icon, 'go-to-file', label);
    }
    for (const label of ['src-d.txt', 'src-r.txt']) {
      assert.ok(!offered(page, label).includes('gongjubao.showLocalVersion'), `${label}: ${rowOf(page, label)!.viewItem} ${JSON.stringify(offered(page, label))}`);
    }
    assert.deepEqual(['src-d.txt', 'src-r.txt'].map((label) => rowOf(page, label)!.viewItem), ['file.deleted.staged', 'file.missing'], 'the control: the rows say deleted');
    assert.match(page.actions[rowOf(page, 'src-m.txt')!.viewItem]?.[0]?.title ?? '', /^Open File/, 'its hover');
  });

  it('opens the working-tree file in a text editor, from a changed and from a staged row', async () => {
    const { changesPage } = await api();
    for (const label of ['src-m.txt', 'src-s.txt']) {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      assert.notEqual(vscode.window.activeTextEditor?.document.uri.fsPath, join(root(), label), 'the control: not open before');
      const row = rowOf(await drawn(), label)!;
      await changesPage.receive({ type: 'action', id: row.id, command: 'gongjubao.showLocalVersion' });
      await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === join(root(), label), `${label} open in an editor`);
      assert.equal(vscode.window.activeTextEditor?.document.uri.scheme, 'file', 'the working-tree file, not a revision');
    }
  });
});
