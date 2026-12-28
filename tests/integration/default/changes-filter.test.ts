import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, hideChanges, fileRows, git, reset, root, waitFor, write, type ChangeRow, type PageMessage } from '../support/harness';

/**
 * IT-CMT-106 — the Changes view's file filter, and what each action takes while it is on.
 *
 * @covers REQ-CMT-106, REQ-CNF-005
 *
 * The pattern arrives as the page sends it; the results are read from git. An action on a section, a folder or all
 * files takes the files the view shows; Commit takes what is staged, and the strip says how much of that is hidden.
 */
describe('IT-CMT-106 — the Changes file filter', function () {
  this.timeout(30_000);
  type Page = { receive(message: unknown): Promise<void>; readonly posted: readonly (PageMessage & { filter?: string | null; focusFilter?: true })[] };
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { showInformationMessage: window.showInformationMessage, showWarningMessage: window.showWarningMessage, showInputBox: window.showInputBox, showQuickPick: window.showQuickPick };
  let said: string[] = [];

  const page = async () => (await api()).changesPage as unknown as Page;
  const filter = async (text: string | null) => (await page()).receive({ type: 'filter', text });
  const last = async () => (await page()).posted.at(-1);
  const list = () => join(git('rev-parse', '--git-common-dir').trim().replace(/^(?!\/)/, `${root()}/`), 'info', 'gongjubao-hidden');
  const status = () => git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).sort();
  const names = async () => fileRows((await api()).changes).map((row) => `${row.section}:${row.path.split('/').at(-1)}`).sort();
  const nodes = (rows: readonly ChangeRow[]): ChangeRow[] => rows.flatMap((row) => [row, ...nodes(row.children)]);
  const row = async (id: (row: ChangeRow) => boolean): Promise<ChangeRow> => {
    const found = nodes((await api()).changes.getChildren() as ChangeRow[]).find(id);
    assert.ok(found, 'the row is not in the tree');
    return found;
  };

  beforeEach(async () => {
    rmSync(list(), { force: true });
    await reset();
    await hideChanges();
    said = [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    for (const path of ['f/a.lst', 'f/a.java', 'f/b.lst', 'f/b.java']) write(path, 'base\n');
    git('add', '--', 'f');
    git('-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'base');
    for (const path of ['f/a.lst', 'f/a.java', 'f/b.lst', 'f/b.java', 'f/new.lst', 'f/new.java']) write(path, 'changed\n');
    git('add', '--', 'f/b.lst', 'f/b.java');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await names()).length === 6, 'the six changes');
  });
  afterEach(async () => {
    Object.assign(window, saved);
    await filter(null);
    git('stash', 'clear');
    rmSync(list(), { force: true });
    await reset();
  });

  it('shows the matching files of each section, with the counts and the hidden staged files in the strip', async () => {
    assert.equal((await last())?.filtered, null, 'the control: no filter');
    await filter('*.lst');
    assert.deepEqual(await names(), ['staged:b.lst', 'unstaged:a.lst', 'unversioned:new.lst']);
    assert.equal((await last())?.filtered, 'Filtered: 3 of 6 files, 1 staged file hidden');
    await filter(null);
    assert.equal((await names()).length, 6);
  });

  it('stays on when the list refreshes, and an empty result offers Clear Filter', async () => {
    await filter('*.none');
    write('f/late.java', 'late\n');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await last())?.empty?.text === 'No files match the filter. It hides 7 changed files.', 'the empty page over the new change');
    assert.deepEqual((await last())?.empty?.links, [{ label: 'Clear Filter', command: 'gongjubao.clearChangesFilter' }]);
    await vscode.commands.executeCommand('gongjubao.clearChangesFilter');
    assert.equal((await names()).length, 7);
    assert.equal((await last())?.filter, null, 'the page is told to close its field');
  });

  it('stages a section, and Stage All, as shown, and says what Stage All left', async () => {
    await filter('*.lst');
    await vscode.commands.executeCommand('gongjubao.stage', await row((each) => each.id === 'section:unstaged'));
    assert.deepEqual(status(), [' M f/a.java', '?? f/new.java', '?? f/new.lst', 'M  f/a.lst', 'M  f/b.java', 'M  f/b.lst'].sort());
    await vscode.commands.executeCommand('gongjubao.stageAll');
    assert.deepEqual(status(), [' M f/a.java', '?? f/new.java', 'A  f/new.lst', 'M  f/a.lst', 'M  f/b.java', 'M  f/b.lst'].sort());
    assert.deepEqual(said, ['A filter is on: 2 changed files that it hides were not staged.']);
  });

  it('unstages, rolls back and deletes only the shown files of a section', async () => {
    await filter('*.lst');
    await vscode.commands.executeCommand('gongjubao.unstage', await row((each) => each.id === 'section:staged'));
    assert.ok(status().includes('M  f/b.java') && status().includes(' M f/b.lst'), status().join());
    const asked: string[] = [];
    window.showWarningMessage = async (text: string, options: { detail?: string }, ...buttons: unknown[]) => {
      asked.push(`${text} ${options?.detail ?? ''}`);
      const button = buttons[0] as string | { title: string };
      return button;
    };
    await hideChanges();
    await vscode.commands.executeCommand('gongjubao.rollback', await row((each) => each.id === 'section:unstaged'));
    await waitFor(() => !status().some((line) => line.endsWith('a.lst')), () => `a.lst rolled back: ${asked.join()}`);
    assert.ok(status().includes(' M f/a.java') && status().includes('M  f/b.java'), status().join());
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', await row((each) => each.id === 'section:unversioned'));
    await waitFor(() => !existsSync(join(root(), 'f/new.lst')), 'new.lst deleted');
    assert.ok(existsSync(join(root(), 'f/new.java')), 'a file the filter hides was deleted');
  });

  it('stashes the shown files with Stash All (Filtered), which is its name only while the filter is on', async () => {
    const filtered = async () => (await api()).contextKeys()['gongjubao.changesFiltered'];
    assert.equal(await filtered(), false);
    await filter('');
    assert.equal(await filtered(), false, 'an empty field filters nothing');
    await filter('a.*');
    assert.equal(await filtered(), true);
    const titles: (string | undefined)[] = [];
    window.showInputBox = async (options: vscode.InputBoxOptions) => { titles.push(options.title); return 'shown'; };
    await vscode.commands.executeCommand('gongjubao.stashAllFiltered');
    assert.deepEqual(titles, ['Stash All (Filtered)']);
    assert.deepEqual(status().filter((line) => line.includes('/a.')), []);
    assert.equal(status().length, 4, status().join());
  });

  it('hides the shown files of a folder row, not the folder', async () => {
    await filter('*.lst');
    await vscode.commands.executeCommand('gongjubao.hideFromChanges', await row((each) => each.id.startsWith('unversioned:') && each.kind === 'directory'));
    await waitFor(() => existsSync(list()), 'the hidden list');
    assert.equal(readFileSync(list(), 'utf8'), 'f/new.lst\n');
  });

  it('commits every staged file, the hidden ones too', async () => {
    await filter('*.lst');
    const before = git('rev-parse', 'HEAD').trim();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor as vscode.TextEditor;
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'all staged'));
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit');
    assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort(), ['f/b.java', 'f/b.lst']);
  });

  /** A merge that stops on f/a.java, around `work`. */
  const conflicted = async (work: () => Promise<void>) => {
    git('checkout', '-q', '-f', '-b', 'filter-other', 'HEAD');
    const commit = (text: string) => {
      write('f/a.java', text);
      git('-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', text.trim(), '--', 'f/a.java');
    };
    try {
      commit('theirs\n');
      git('checkout', '-q', '-f', '-');
      commit('ours\n');
      assert.throws(() => git('-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'merge', '--no-gpg-sign', 'filter-other'), 'the merge has no conflict');
      await work();
    } finally {
      git('merge', '--abort');
      git('branch', '-D', 'filter-other');
    }
  };

  it('keeps Resolve Conflicts on a conflicted file that the filter hides', () => conflicted(async () => {
    await filter('*.lst');
    const { changes, repositories } = await api();
    await repositories.rescan();
    await waitFor(() => changes.getChildren().some((each) => each.kind === 'action'), 'the Resolve Conflicts row');
    assert.ok(!(await names()).some((name) => name.startsWith('conflicts:')), 'the control: the filter hides the conflicted file');
    const item = (changes as unknown as { getTreeItem(node: ChangeRow): vscode.TreeItem }).getTreeItem(await row((each) => each.kind === 'action'));
    assert.equal(item.command?.command, 'gongjubao.openMergeEditor', 'the row says that no file can be merged');
  }));

  it('stages with Stage All only the conflicted files of Filter by Conflicted File, and asks about their markers first', () => conflicted(async () => {
    const { repositories } = await api();
    write('f/b.java', 'changed\n');
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    try {
      await waitFor(async () => (await names()).join() === 'conflicts:a.java', 'only the conflicted file');
      const before = status();
      let asked = 0;
      let answer: string | undefined;
      window.showWarningMessage = async () => { asked++; return answer; };
      await vscode.commands.executeCommand('gongjubao.stageAll');
      assert.equal(asked, 1, 'no question about the conflict markers');
      assert.deepEqual(status(), before, 'staged without the answer');
      said = [];
      answer = 'Stage Anyway';
      await vscode.commands.executeCommand('gongjubao.stageAll');
      assert.deepEqual(status(), [' M f/b.java', '?? f/new.java', '?? f/new.lst', 'M  f/a.java'].sort());
      assert.deepEqual(said, ['A filter is on: 3 changed files that it hides were not staged.']);
    } finally {
      await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    }
  }));

  it('stashes nothing with Stash All when Filter by Conflicted File hides every change', async () => {
    window.showInputBox = async () => 'all';
    window.showQuickPick = async (items: readonly unknown[]) => items[0];
    const before = status();
    await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    try {
      await vscode.commands.executeCommand('gongjubao.stashAll');
      assert.equal(git('stash', 'list').trim(), '');
      assert.deepEqual(status(), before);
    } finally {
      await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    }
  });

  it('finds a renamed file by its old name, and unstages both names of it', async () => {
    git('checkout', '-q', '--', 'f/a.lst');
    git('mv', 'f/a.lst', 'f/renamed.txt');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await names()).includes('staged:renamed.txt'), 'the rename');
    await filter('a.l*');
    assert.deepEqual(await names(), ['staged:renamed.txt']);
    await vscode.commands.executeCommand('gongjubao.unstage', await row((each) => each.id === 'section:staged'));
    assert.deepEqual(status(), [' D f/a.lst', ' M f/a.java', '?? f/new.java', '?? f/new.lst', '?? f/renamed.txt', 'M  f/b.java', 'M  f/b.lst'].sort());
  });

  it('opens an empty field for the command, focused until the page answers, and gives a new page its text', async () => {
    await vscode.commands.executeCommand('gongjubao.filterChanges');
    const changes = (await api()).changes as unknown as { pathFilterText: string | null };
    assert.equal(changes.pathFilterText, '');
    assert.equal((await last())?.filtered, null, 'an empty field filters nothing');
    await filter('*.lst');
    await (await page()).receive({ type: 'ready' });
    assert.equal((await last())?.filter, '*.lst');
    assert.equal((await last())?.focusFilter, undefined, 'a page that answered is not focused again');
  });
});
