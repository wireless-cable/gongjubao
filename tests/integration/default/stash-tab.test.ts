import * as assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, remove, reset, root, waitFor, write, hideChanges } from '../support/harness';
import { rowContext, type TreeRow } from '../../../src/core/tree-page';
import type { ChangesPage } from '../../../src/views/changes-page';
import type { ChangesView } from '../../../src/views/changes';
import type { GitExecutor, RunResult } from '../../../src/git/executor';

type Row = TreeRow & { kind: string; age?: string; tags?: { text: string }[] };

/** The Stashes tab of the Changes view, driven by the page's own messages; every outcome is read from git or the disk. */
const pages = async () => {
  const changesPage = (await api()).changesPage as unknown as ChangesPage;
  assert.ok(changesPage.stashes);
  return { changes: changesPage, stashes: changesPage.stashes };
};
const rows = async () => ((await pages()).stashes.posted.at(-1)?.rows ?? []) as unknown as Row[];
const rowOf = async (label: string): Promise<Row> => {
  let found: Row | undefined;
  await waitFor(async () => (found = (await rows()).find((row) => row.label === label)) !== undefined, `the row ${label}`);
  return found!;
};
const send = async (message: unknown) => (await pages()).changes.receive(message as never);
const run = async (command: string, row: Row) => vscode.commands.executeCommand(command, rowContext(row.id, row.viewItem));
const text = (path: string) => readFileSync(join(root(), path), 'utf8');

function commit(files: Record<string, string>, message: string): void {
  for (const [path, content] of Object.entries(files)) write(path, content);
  git('add', '--', ...Object.keys(files));
  git('commit', '-q', '--no-gpg-sign', '-m', message);
}

const window = vscode.window as unknown as Record<string, unknown>;
const originals = { showQuickPick: window.showQuickPick, showWarningMessage: window.showWarningMessage, showInputBox: window.showInputBox };
let start = '';
let said: string[] = [];
let asked: string[] = [];
let button: string | undefined;

/** A stash of a staged, a changed, a deleted, a renamed and an unversioned file, and an older one; the Stashes tab open. */
async function setUp(): Promise<void> {
  await reset();
  await hideChanges();
  start = git('rev-parse', 'HEAD').trim();
  said = [];
  asked = [];
  button = undefined;
  window.showWarningMessage = async (message: string) => { said.push(message); return button; };
  window.showQuickPick = async (_items: unknown, options: { title: string }) => { asked.push(options.title); return undefined; };
  const lines = 'one\ntwo\nthree\nfour\nfive\n';
  commit({ 'st/a.txt': lines, 'st/b.txt': lines, 'st/gone.txt': 'gone\n', 'st/old.txt': `${lines}old\n` }, 'base');
  write('st/a.txt', 'older\n');
  git('stash', 'push', '-q', '-m', 'the older one');
  write('st/a.txt', lines.replace('one', 'ONE'));
  git('add', 'st/a.txt');
  write('st/b.txt', lines.replace('two', 'TWO'));
  remove('st/gone.txt');
  git('mv', 'st/old.txt', 'st/new.txt');
  write('st/todo.txt', 'todo\n');
  git('stash', 'push', '-q', '--include-untracked', '-m', 'Login form checks');
  await (await api()).repositories.rescan();
  await send({ type: 'tab', tab: 'stashes' });
  await rowOf('Login form checks');
}
async function tearDown(): Promise<void> {
  Object.assign(window, originals);
  await send({ type: 'tab', tab: 'changes' });
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  git('stash', 'clear');
  git('reset', '-q', '--hard', start);
  await reset();
}
const openStash = async (label: string) => send({ type: 'open', id: (await rowOf(label)).id });

/** Runs with the repository's own list of Always Take Incoming marks, which is put back. */
async function withMarks(run: (marks: () => string, list: string) => Promise<void>): Promise<void> {
  const list = join(root(), '.git', 'info', 'gongjubao-take-incoming');
  const before = existsSync(list) ? readFileSync(list, 'utf8') : null;
  mkdirSync(join(root(), '.git', 'info'), { recursive: true });
  writeFileSync(list, '');
  try {
    await run(() => readFileSync(list, 'utf8'), list);
  } finally {
    if (before === null) rmSync(list); else writeFileSync(list, before);
  }
}

/** @covers REQ-SHV-009 */
describe('IT-SHV-009 — the Stashes tab', function () {
  this.timeout(60_000);
  beforeEach(setUp);
  afterEach(tearDown);

  it('lists the stashes, newest first, with branch and age, and counts them on the tab', async () => {
    const branch = git('branch', '--show-current').trim();
    assert.deepEqual((await rows()).map(({ label, description, age, expanded, viewItem }) => ({ label, description, age, expanded, viewItem })), [
      { label: 'Login form checks', description: branch, age: 'now', expanded: false, viewItem: 'stash' },
      { label: 'the older one', description: branch, age: 'now', expanded: false, viewItem: 'stash' },
    ]);
    assert.deepEqual((await pages()).changes.tabs, { type: 'tabs', open: 'stashes', changes: 0, stashes: 2 });
  });

  it('opens a stash to its files, the staged and the unversioned ones marked, and reads no other stash', async () => {
    const { git: executor } = (await api()).repositories;
    const original = executor.run.bind(executor);
    const read: string[] = [];
    executor.run = (args, options) => { if (args[0] === 'rev-list' && args.includes('--parents')) read.push(args.at(-1)!); return original(args, options); };
    try {
      await openStash('Login form checks');
      await rowOf('todo.txt');
    } finally {
      executor.run = original;
    }
    assert.deepEqual(read, [git('rev-parse', 'refs/stash').trim()]);
    assert.deepEqual((await rows()).filter((row) => row.kind === 'file').map((row) => [row.label, row.description, row.status?.badge, ...row.tags!.map((tag) => tag.text)]), [
      ['a.txt', 'st', 'M', 'staged'], ['b.txt', 'st', 'M'], ['gone.txt', 'st', 'D'], ['new.txt', 'st ← st/old.txt', 'R', 'staged'], ['todo.txt', 'st', '?', 'unversioned'],
    ]);
  });

  it('follows a stash made and dropped outside, and says when there is none', async () => {
    git('stash', 'drop', '-q', 'stash@{1}');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await rows()).length === 1, 'the dropped stash is gone');
    git('stash', 'clear');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await rows()).length === 0, 'the list is empty');
    const posted = (await pages()).stashes.posted.at(-1);
    assert.equal(posted?.empty?.text, 'There are no stashes.');
    assert.deepEqual(posted?.empty?.links.map((link) => link.command), ['gongjubao.stashAll']);
    const changes = (await api()).changes as unknown as { setPathFilter(text: string | null): void };
    changes.setPathFilter('*.txt');
    try {
      const filtered = (await pages()).stashes.posted.at(-1);
      assert.deepEqual(filtered?.empty?.links, [{ label: 'Stash All (Filtered)…', command: 'gongjubao.stashAllFiltered' }]);
    } finally {
      changes.setPathFilter(null);
    }
    assert.deepEqual((await pages()).stashes.posted.at(-1)?.empty?.links.map((link) => link.command), ['gongjubao.stashAll']);
  });

  it('keeps the selections of the two tabs apart, and takes no Changes message while Stashes is open', async () => {
    const row = await rowOf('Login form checks');
    await send({ type: 'select', ids: [row.id], focus: row.id });
    await send({ type: 'filter', text: 'nothing' });
    const { changes, stashes } = await pages();
    assert.equal(((await api()).changes as unknown as ChangesView).pathFilterText, null);
    assert.deepEqual([stashes.selection.length, changes.selection.length], [1, 0]);
    await send({ type: 'tab', tab: 'changes' });
    assert.equal(changes.tabs.open, 'changes');
    await send({ type: 'tab', tab: 'stashes' });
    assert.equal(stashes.selection.length, 1, 'the selection is back with the tab');
  });

  it('draws nothing again for a refresh that changed no stash, and keeps the file rows it made', async () => {
    const { stashes } = await pages();
    const { repositories } = await api();
    await openStash('Login form checks');
    const file = await rowOf('b.txt');
    const node = stashes.rowOf(rowContext(file.id, file.viewItem));
    const drawn = stashes.posted.at(-1);
    let drawings = 0;
    const listening = (stashes as unknown as { source: { onDidChangeTreeData: vscode.Event<void> } }).source.onDidChangeTreeData(() => { drawings += 1; });
    try {
      write('st/a.txt', 'a change that is no stash\n');
      await repositories.rescan();
      await repositories.rescan();
      assert.equal(drawings, 0, 'no stash changed');
      assert.equal(stashes.posted.at(-1), drawn);
      git('stash', 'drop', '-q', 'stash@{1}');
      await repositories.rescan();
      await waitFor(async () => !(await rows()).some((row) => row.label === 'the older one'), 'the dropped stash is gone');
    } finally {
      listening.dispose();
    }
    assert.equal(stashes.rowOf(rowContext(file.id, file.viewItem)), node, 'the row of a read file is made once');
  });

  it('says that the files of a stash cannot be read, and asks git again only when the stash is opened again', async () => {
    const { git: executor } = (await api()).repositories;
    const original = executor.run.bind(executor);
    let asks = 0;
    let broken = true;
    executor.run = async (args, options) => {
      if (args[0] !== 'rev-list' || !args.includes('--parents')) return original(args, options);
      asks += 1;
      const result = await original(args, options);
      return broken ? { ...result, exitCode: 128, stderr: 'fatal: bad object' } : result;
    };
    try {
      await openStash('Login form checks');
      await rowOf('Could not read the files of the stash: bad object');
      await openStash('the older one');
      await rowOf('the older one');
      const first = asks;
      write('st/a.txt', 'third\n');
      git('stash', 'push', '-q', '-m', 'a third');
      await (await api()).repositories.rescan();
      await rowOf('a third');
      assert.equal(asks, first, 'a draw does not ask again');
      broken = false;
      await openStash('Login form checks');
      await openStash('Login form checks');
      await rowOf('todo.txt');
    } finally {
      executor.run = original;
    }
  });

  it('a command of the Changes tab does nothing for a row of the Stashes tab', async () => {
    write('st/b.txt', 'my work\n');
    const { repositories } = await api();
    await repositories.rescan();
    const { changes } = await pages();
    await send({ type: 'tab', tab: 'changes' });
    let row: Row | undefined;
    await waitFor(() => (row = (changes.posted.at(-1)?.rows as unknown as Row[]).find((each) => each.label === 'b.txt')) !== undefined, 'the changed file');
    await send({ type: 'select', ids: [row!.id], focus: row!.id });
    await send({ type: 'tab', tab: 'stashes' });
    button = 'Rollback';
    await run('gongjubao.rollback', await rowOf('Login form checks'));
    assert.deepEqual([said, text('st/b.txt')], [[], 'my work\n']);
  });

  it('Always Take Incoming is the Changes tab\'s: no sign on a stashed file, and no mark from here', async () => {
    write('st/b.txt', 'my work\n');
    await withMarks(async (marks) => {
      await (await api()).repositories.rescan();
      const { changes, stashes } = await pages();
      const changed = () => (changes.posted.at(-1)!.rows as unknown as (Row & { incoming: boolean })[]).find((each) => each.label === 'b.txt');
      await send({ type: 'tab', tab: 'changes' });
      await waitFor(() => changed() !== undefined, 'the changed file');
      const row = changed()!;
      await send({ type: 'select', ids: [row.id], focus: row.id });
      await send({ type: 'tab', tab: 'stashes' });
      await openStash('Login form checks');
      await run('gongjubao.takeIncoming', await rowOf('b.txt'));
      await vscode.commands.executeCommand('gongjubao.takeIncoming');
      assert.equal(marks(), '', 'the selected file of the Changes tab is hidden here');
      await run('gongjubao.takeIncoming', row);
      assert.equal(marks(), 'st/b.txt\n', 'the control: its own row marks it');
      await waitFor(() => changed()?.incoming === true, 'the sign in the Changes tab');
      const drawn = stashes.posted.at(-1)!.rows as unknown as (Row & { incoming: boolean; context?: unknown })[];
      assert.ok(drawn.some((each) => each.label === 'b.txt'));
      assert.deepEqual(drawn.filter((each) => each.incoming || each.context !== undefined), []);
    });
  });

  it('Show Diff on a stash row opens what the stash did', async () => {
    await run('gongjubao.showStashedChange', await rowOf('the older one'));
    await waitFor(() => /^\+older$/m.test(vscode.window.activeTextEditor?.document.getText() ?? ''), 'the diff of the stash');
  });

  it('names the new branch box after its command', async () => {
    const titles: (string | undefined)[] = [];
    window.showInputBox = async (options: { title?: string }) => { titles.push(options.title); return undefined; };
    await run('gongjubao.branchFromStash', await rowOf('the older one'));
    assert.deepEqual(titles, ['New Branch from Stash']);
  });

  it('applies, pops and drops the stash of the row, not the newest', async () => {
    const older = await rowOf('the older one');
    await run('gongjubao.applyStash', older);
    assert.equal(text('st/a.txt'), 'older\n');
    assert.equal(git('stash', 'list').trim().split('\n').length, 2, 'Apply keeps it');
    git('checkout', '-q', '--', 'st/a.txt');
    await run('gongjubao.popStash', await rowOf('the older one'));
    assert.equal(text('st/a.txt'), 'older\n');
    assert.match(git('stash', 'list').trim(), /^stash@\{0\}: On [^\n]*: Login form checks$/);
    button = 'Drop Stash';
    await run('gongjubao.dropStash', await rowOf('Login form checks'));
    assert.equal(git('stash', 'list').trim(), '');
    assert.equal(said.length, 1, 'Drop asked first');
    assert.deepEqual(asked, [], 'nothing was staged in the older one, so nothing was asked');
  });

  it('a Pop of a stash with staged files asks about the index; cancelled, nothing changes', async () => {
    await run('gongjubao.popStash', await rowOf('Login form checks'));
    assert.deepEqual(asked, ['Pop Stash']);
    assert.equal(git('status', '--porcelain').trim(), '');
  });

  it('an apply that conflicts opens the Changes tab and keeps the stash', async () => {
    commit({ 'st/a.txt': 'mine\n' }, 'clash');
    await run('gongjubao.applyStash', await rowOf('the older one'));
    assert.equal((await pages()).changes.tabs.open, 'changes');
    assert.equal((await pages()).changes.tabs.stashes, 2);
    assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'st/a.txt');
  });

  it('an apply that git refuses leaves the Stashes tab open', async () => {
    write('st/a.txt', 'local\n');
    await run('gongjubao.applyStash', await rowOf('the older one'));
    assert.match(said[0] ?? '', /^Could not apply the stash .*st\/a\.txt\. The stash was kept\.$/);
    assert.equal((await pages()).changes.tabs.open, 'stashes');
    assert.equal(text('st/a.txt'), 'local\n');
  });
});

/** @covers REQ-SHV-010 */
describe('IT-SHV-010 — a click on a stashed file compares it with the local file', function () {
  this.timeout(60_000);
  beforeEach(setUp);
  afterEach(tearDown);

  /** The two sides of the comparison that a click on the file opens, and its title. */
  async function click(name: string): Promise<{ title: string; left: string; right: vscode.Uri }> {
    if (!(await rows()).some((row) => row.kind === 'file')) await openStash('Login form checks');
    await send({ type: 'open', id: (await rowOf(name)).id });
    const active = () => vscode.window.tabGroups.activeTabGroup.activeTab;
    await waitFor(() => active()?.input instanceof vscode.TabInputTextDiff && active()!.label.startsWith(name), `the comparison of ${name}`);
    const input = active()!.input as vscode.TabInputTextDiff;
    return { title: active()!.label, left: (await vscode.workspace.openTextDocument(input.original)).getText(), right: input.modified };
  }

  it('shows the stashed version on the left, read only, and the local file on the right', async () => {
    const { title, left, right } = await click('b.txt');
    assert.equal(title, 'b.txt (Stash “Login form checks” ↔ Local)');
    assert.equal(left, 'one\nTWO\nthree\nfour\nfive\n');
    assert.equal(right.toString(), vscode.Uri.file(join(root(), 'st/b.txt')).toString());
    const document = await vscode.workspace.openTextDocument(right);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(right, new vscode.Position(0, 0), 'edited\n');
    assert.equal(await vscode.workspace.applyEdit(edit), true);
    assert.equal(await document.save(), true);
    assert.match(text('st/b.txt'), /^edited\n/);
  });

  it('reads an unversioned file from the stash, also when no local file is there', async () => {
    assert.equal(existsSync(join(root(), 'st/todo.txt')), false, 'the control');
    const { left, right } = await click('todo.txt');
    assert.equal(left, 'todo\n');
    assert.equal((await vscode.workspace.openTextDocument(right)).getText(), '', 'an empty side, not an error');
  });

  it('has an empty side for a file that the stash deletes, and names the local file of a renamed one', async () => {
    const gone = await click('gone.txt');
    assert.equal(gone.left, '');
    assert.equal(gone.right.path.endsWith('/st/gone.txt'), true);
    await send({ type: 'open', id: (await rowOf('new.txt')).id });
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label.includes('new.txt') === true, 'the comparison of the renamed file');
    const input = vscode.window.tabGroups.activeTabGroup.activeTab!.input as vscode.TabInputTextDiff;
    assert.equal(input.modified.path.endsWith('/st/old.txt'), true);
    assert.equal(input.original.path.endsWith('/st/new.txt'), true);
  });
});

/** @covers REQ-SHV-011 */
describe('IT-SHV-011 — Apply Selected Files', function () {
  this.timeout(60_000);
  beforeEach(setUp);
  afterEach(tearDown);

  /** Selects the files of the first stash and runs the action the bar runs. */
  async function apply(...names: string[]): Promise<void> {
    if (!(await rows()).some((row) => row.kind === 'file')) await openStash('Login form checks');
    const picked = await Promise.all(names.map((name) => rowOf(name)));
    await send({ type: 'select', ids: picked.map((row) => row.id), focus: picked[0]!.id });
    await send({ type: 'action', command: 'gongjubao.applyStashedFiles', id: picked[0]!.id });
  }
  const status = () => git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).sort();
  const index = () => git('ls-files', '-s');
  const base = 'one\ntwo\nthree\nfour\nfive\n';
  const stashes = () => git('stash', 'list').trim().split('\n').length;

  it('applies only the selected files, leaves the index and every other file as they are, and keeps the stash', async () => {
    write('st/gone.txt', 'local work\n');
    git('add', 'st/gone.txt');
    write('st/gone.txt', 'more local work\n');
    const before = index();
    await apply('b.txt');
    assert.equal(text('st/b.txt'), base.replace('two', 'TWO'));
    assert.deepEqual(status(), [' M st/b.txt', 'MM st/gone.txt']);
    assert.equal(text('st/gone.txt'), 'more local work\n');
    assert.equal(index(), before, 'the index is as it was');
    assert.equal(stashes(), 2);
    assert.equal((await pages()).changes.tabs.open, 'stashes');
    assert.deepEqual(said, []);
  });

  it('merges into a local change of the same file', async () => {
    write('st/b.txt', base.replace('five', 'FIVE'));
    await apply('b.txt');
    assert.equal(text('st/b.txt'), base.replace('two', 'TWO').replace('five', 'FIVE'));
    assert.deepEqual(status(), [' M st/b.txt']);
  });

  it('takes a deleted, a renamed and an unversioned file', async () => {
    write('st/old.txt', `${base}old\nlocal\n`);
    await apply('gone.txt', 'new.txt', 'todo.txt');
    assert.equal(existsSync(join(root(), 'st/gone.txt')), false);
    assert.equal(existsSync(join(root(), 'st/old.txt')), false);
    assert.equal(text('st/new.txt'), `${base}old\nlocal\n`, 'the local change moved with the rename');
    assert.equal(text('st/todo.txt'), 'todo\n');
    assert.deepEqual(status(), [' D st/gone.txt', ' D st/old.txt', '?? st/todo.txt', 'A  st/new.txt']);
  });

  it('a conflict is in the file and in the index, opens the Changes tab, and keeps the stash', async () => {
    write('st/b.txt', base.replace('two', 'MINE'));
    await apply('b.txt', 'a.txt');
    assert.match(text('st/b.txt'), /<<<<<<<[^\n]*\nMINE\n=======\nTWO\n>>>>>>>/);
    assert.deepEqual(status(), [' M st/a.txt', 'UU st/b.txt']);
    assert.equal(git('show', ':2:st/b.txt'), base.replace('two', 'MINE'), 'ours is the local file');
    assert.equal(git('show', ':1:st/b.txt'), base);
    assert.equal(stashes(), 2);
    assert.equal((await pages()).changes.tabs.open, 'changes');
    assert.match(said[0] ?? '', /conflicted, so the stash was kept/);
  });

  it('an unversioned local file is never replaced: it conflicts', async () => {
    write('st/todo.txt', 'my own list\n');
    await apply('todo.txt');
    assert.match(text('st/todo.txt'), /my own list/);
    assert.deepEqual(status(), ['AA st/todo.txt']);
    assert.equal(git('show', ':2:st/todo.txt'), 'my own list\n');
  });

  it('asks before a partly staged file, and changes nothing without the answer', async () => {
    write('st/b.txt', base.replace('five', 'STAGED'));
    git('add', 'st/b.txt');
    write('st/b.txt', base.replace('five', 'LATER'));
    const before = index();
    await apply('b.txt');
    assert.deepEqual(said, ['Merge the stash into partly staged files?']);
    assert.equal(text('st/b.txt'), base.replace('five', 'LATER'));
    button = 'Apply File';
    await apply('b.txt');
    assert.equal(text('st/b.txt'), base.replace('five', 'LATER').replace('two', 'TWO'));
    assert.equal(index(), before, 'the staged version is as it was');
  });

  it('applies nothing over an unresolved conflict, or with something else in the file\'s place', async () => {
    write('st/b.txt', base.replace('two', 'MINE'));
    await apply('b.txt');
    const conflicted = text('st/b.txt');
    said = [];
    await send({ type: 'tab', tab: 'stashes' });
    await apply('b.txt', 'todo.txt');
    assert.equal(text('st/b.txt'), conflicted);
    assert.equal(existsSync(join(root(), 'st/todo.txt')), false);
    assert.deepEqual(said, ['Apply Selected Files was not started: st/b.txt has a conflict. Nothing was changed. Resolve it first.']);
    said = [];
    write('st/todo.txt/inside.txt', 'mine\n');
    await apply('todo.txt');
    assert.equal(text('st/todo.txt/inside.txt'), 'mine\n');
    assert.deepEqual(said, ['Apply File was not started: st/todo.txt is in the way of a stashed file. Nothing was changed. Move it first.']);
  });

  it('asks before a file that is staged as deleted and still on disk', async () => {
    git('rm', '-q', '--cached', 'st/b.txt');
    await apply('b.txt');
    assert.deepEqual(said, ['Merge the stash into partly staged files?']);
    assert.equal(text('st/b.txt'), base);
  });

  it('a file marked Always Take Incoming conflicts as any other, and keeps the local version', async () => {
    const backups = () => git('for-each-ref', 'refs/gongjubao/backup');
    const kept = backups();
    await withMarks(async (_marks, list) => {
      writeFileSync(list, 'st/b.txt\n');
      write('st/b.txt', base.replace('two', 'MINE'));
      await apply('b.txt');
      assert.deepEqual(status(), ['UU st/b.txt']);
      assert.match(text('st/b.txt'), /MINE\n=======\nTWO/);
      assert.equal(backups(), kept, 'nothing was taken, so no copy was made');
    });
  });

  it('a conflict that git has a recorded resolution for is still a conflict to look at', async () => {
    git('config', 'rerere.enabled', 'true');
    git('config', 'rerere.autoUpdate', 'true');
    try {
      const head = git('rev-parse', 'HEAD').trim();
      commit({ 'st/b.txt': base.replace('two', 'MINE') }, 'mine');
      assert.throws(() => git('stash', 'apply', '-q', 'stash@{0}'));
      write('st/b.txt', base.replace('two', 'BOTH'));
      git('add', 'st/b.txt');
      git('rerere');
      git('reset', '-q', '--hard', head);
      rmSync(join(root(), 'st/todo.txt'), { force: true });
      assert.deepEqual(status(), [], 'the control: as the stash was made');
      write('st/b.txt', base.replace('two', 'MINE'));
      await apply('b.txt');
      assert.deepEqual(status(), ['UU st/b.txt']);
      assert.match(text('st/b.txt'), /MINE\n=======\nTWO/);
      assert.match(said[0] ?? '', /conflicted, so the stash was kept/);
    } finally {
      git('config', '--unset', 'rerere.enabled');
      git('config', '--unset', 'rerere.autoUpdate');
      rmSync(join(root(), '.git', 'rr-cache'), { recursive: true, force: true });
    }
  });

  it('shows the change of a file that git was told not to look at, and leaves the mark of a file it did not write', async () => {
    git('update-index', '--skip-worktree', 'st/b.txt', 'st/a.txt');
    git('update-index', '--assume-unchanged', 'st/gone.txt');
    try {
      rmSync(join(root(), 'st/b.txt'));
      await apply('b.txt', 'gone.txt');
      assert.equal(text('st/b.txt'), base.replace('two', 'TWO'));
      const marks = git('ls-files', '-v', 'st').trim().split('\n');
      assert.deepEqual(marks, ['S st/a.txt', 'H st/b.txt', 'H st/gone.txt', 'H st/old.txt']);
      assert.deepEqual(status(), [' D st/gone.txt', ' M st/b.txt']);
    } finally {
      git('update-index', '--no-skip-worktree', 'st/b.txt', 'st/a.txt');
      git('update-index', '--no-assume-unchanged', 'st/gone.txt');
    }
  });

  /** Runs Apply with the end of the job changed: what git answered to it, and what the real index's own command answers. */
  async function ending(change: (result: RunResult) => RunResult, index: ((result: RunResult) => RunResult) | null, run: () => Promise<void>): Promise<void> {
    const executor = (await api()).repositories.git as unknown as GitExecutor;
    const original = executor.runPlanned.bind(executor);
    executor.runPlanned = (cwd, label, plan, after) => original(cwd, label, plan, after && ((result, read, mutate) =>
      after(change(result), read, index === null ? mutate : async () => index({ ...result, exitCode: 128, stderr: 'fatal: no index' }))));
    try {
      await run();
    } finally {
      executor.runPlanned = original;
    }
  }

  it('a stop after git wrote the conflict lists the conflict', async () => {
    write('st/b.txt', base.replace('two', 'MINE'));
    await ending((result) => ({ ...result, exitCode: 130, cancelled: true }), null, () => apply('b.txt'));
    assert.deepEqual(status(), ['UU st/b.txt']);
    assert.equal((await pages()).changes.tabs.open, 'changes');
  });

  it('names the files that changed when git did not finish, stopped or failed', async () => {
    await ending((result) => ({ ...result, exitCode: 130, cancelled: true }), null, () => apply('b.txt'));
    assert.deepEqual(said, ['Apply File did not finish: it was stopped. These files changed: st/b.txt. The stash was kept.']);
    git('checkout', '-q', '--', 'st/b.txt');
    said = [];
    await ending((result) => ({ ...result, exitCode: 1, stderr: 'fatal: disk full' }), null, () => apply('b.txt'));
    assert.deepEqual(said, ['Apply File did not finish: disk full. These files changed: st/b.txt. The stash was kept.']);
  });

  it('says that a new file is not staged when git did not take it into the index', async () => {
    await ending((result) => result, (result) => result, () => apply('new.txt'));
    assert.equal(existsSync(join(root(), 'st/new.txt')), true);
    assert.deepEqual(said, ['Apply File changed the files, but could not update the index: no index. The stash was kept.']);
  });

  it('leaves no file of a split index in the repository', async () => {
    git('config', 'core.splitIndex', 'true');
    const shared = () => readdirSync(join(root(), '.git')).filter((name) => name.startsWith('sharedindex.'));
    try {
      const before = shared();
      await apply('b.txt');
      assert.equal(text('st/b.txt'), base.replace('two', 'TWO'));
      assert.deepEqual(shared(), before);
    } finally {
      git('config', '--unset', 'core.splitIndex');
    }
  });

  it('applies no files of two stashes at once, and a row outside the selection alone', async () => {
    await openStash('Login form checks');
    await rowOf('b.txt');
    await openStash('the older one');
    let all: Row[] = [];
    await waitFor(async () => (all = (await rows()).filter((row) => row.label === 'a.txt')).length === 2, 'both stashes are open');
    await send({ type: 'select', ids: all.map((row) => row.id), focus: all[0]!.id });
    await send({ type: 'action', command: 'gongjubao.applyStashedFiles', id: all[0]!.id });
    assert.deepEqual(said, ['Apply Selected Files was not started: the selected files are from more than one stash. Nothing was changed. Select files of one stash.']);
    assert.deepEqual(status(), []);
    await send({ type: 'action', command: 'gongjubao.applyStashedFiles', id: (await rowOf('b.txt')).id });
    assert.deepEqual(status(), [' M st/b.txt']);
  });
});
