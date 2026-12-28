import * as assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, fileRows, git, reset, root, skipBecause, waitFor, type ChangeRow } from '../support/harness';

/**
 * IT-CMT-082 — hide a file or folder from the Changes tree.
 *
 * @covers REQ-CMT-082
 *
 * Asserted against git and the list file: the list is `.git/info/gongjubao-hidden` and `git
 * status` does not change; Commit commits only what is shown and says what it left out; Stage All
 * and Stash All leave hidden paths alone. The Hidden Changes pick is a stand-in `createQuickPick`.
 */
describe('IT-CMT-082 — hidden changes', function () {
  this.timeout(30_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { info: window.showInformationMessage, error: window.showErrorMessage, input: window.showInputBox, pick: window.showQuickPick, create: window.createQuickPick };
  let said: string[] = [];

  beforeEach(async () => {
    rmSync(list(), { force: true });
    await reset();
    said = [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
  });
  afterEach(async () => {
    Object.assign(window, { showInformationMessage: saved.info, showErrorMessage: saved.error, showInputBox: saved.input, showQuickPick: saved.pick, createQuickPick: saved.create });
    git('stash', 'clear');
    rmSync(list(), { force: true });
    await reset();
  });

  function list(): string {
    return join(git('rev-parse', '--git-common-dir').trim().replace(/^(?!\/)/, `${root()}/`), 'info', 'gongjubao-hidden');
  }
  const write = (path: string, text: string) => {
    mkdirSync(join(root(), path, '..'), { recursive: true });
    writeFileSync(join(root(), path), text);
  };
  const status = () => git('status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).sort();
  const commitFiles = (...paths: string[]) => {
    for (const path of paths) write(path, 'base\n');
    git('add', '--', ...paths);
    git('-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'base');
  };
  const shown = async () => {
    const { repositories, changes } = await api();
    await repositories.rescan();
    return fileRows(changes).map((row) => row.path);
  };
  const directory = async (name: string): Promise<ChangeRow> => {
    const { repositories, changes } = await api();
    await repositories.rescan();
    const all = (rows: readonly ChangeRow[]): ChangeRow[] => rows.flatMap((row) => [row, ...all(row.children)]);
    const find = () => all(changes.getChildren() as ChangeRow[]).find((row) => row.kind === 'directory' && (row.path === name || row.path.endsWith(`/${name}`)));
    await waitFor(() => find() !== undefined, `the folder row ${name}`);
    return find() as ChangeRow;
  };
  /** The tree as it is now, nothing rescanned: what the view shows without a repository event. */
  const rows = async () => fileRows((await api()).changes).map((row) => row.path);
  const hidden = async () => ((await api()).changes as unknown as { hiddenCount: number }).hiddenCount;

  /** 2 visible changes and 3 in `build/`, the folder hidden from its row. */
  const twoAndThreeHidden = async () => {
    commitFiles('README.md', 'other.txt', 'build/a.js', 'build/b.js', 'build/c.js');
    for (const path of ['README.md', 'other.txt', 'build/a.js', 'build/b.js', 'build/c.js']) write(path, 'changed\n');
    await vscode.commands.executeCommand('gongjubao.hideFromChanges', await directory('build'));
  };

  it('hides a folder from its row: gone from the tree, counted, listed in .git/info/, git status unchanged', async () => {
    commitFiles('README.md', 'build/a.js');
    write('README.md', 'changed\n');
    write('build/a.js', 'changed\n');
    const before = status();
    assert.ok((await shown()).some((path) => path.endsWith('build/a.js')), 'the control: build/a.js is a row');
    await vscode.commands.executeCommand('gongjubao.hideFromChanges', await directory('build'));
    await waitFor(async () => !(await shown()).some((path) => path.endsWith('build/a.js')), 'build/a.js to leave the tree');
    assert.ok((await shown()).some((path) => path.endsWith('README.md')), 'README.md went too');
    assert.equal(await hidden(), 1);
    assert.equal(readFileSync(list(), 'utf8'), 'build/\n');
    assert.deepEqual(status(), before, 'the list showed up in git status');
    assert.equal((await api()).contextKeys()['gongjubao.hasHiddenChanges'], true);
  });

  it('refuses a name with a line break, which would hide another folder, and names it', async function () {
    if (process.platform === 'win32') skipBecause(this, 'Windows has no line break in a file name');
    commitFiles('src/main.js');
    write('src/main.js', 'changed\n');
    // Its folder is `build.log`, a line break, `src`: as a list, the entries `build.log` and `src/`.
    write('build.log\nsrc/x', 'noise\n');
    const warn = window.showWarningMessage;
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.hideFromChanges', await directory('build.log\nsrc'));
    } finally {
      window.showWarningMessage = warn;
    }
    assert.deepEqual(said, ['Not hidden: build.log\\nsrc/. A name with a line break cannot be in the list.']);
    assert.equal(existsSync(list()), false, 'the list was written');
    assert.ok((await shown()).some((path) => path.endsWith('src/main.js')), 'src/main.js is hidden');
  });

  it('Hidden Changes lists it with its count, and Unhide brings it back', async () => {
    commitFiles('build/a.js');
    write('build/a.js', 'changed\n');
    await vscode.commands.executeCommand('gongjubao.hideFromChanges', await directory('build'));
    await waitFor(async () => (await hidden()) === 1, 'the folder to be hidden');
    type Item = vscode.QuickPickItem;
    const fake = {
      items: [] as Item[], selectedItems: [] as Item[], buttons: [], title: '', placeholder: '',
      button: undefined as undefined | ((event: { item: Item }) => void),
      hidden: undefined as undefined | (() => void),
      onDidTriggerItemButton(listener: (event: { item: Item }) => void) { fake.button = listener; },
      onDidAccept() {}, onDidTriggerButton() {},
      onDidHide(listener: () => void) { fake.hidden = listener; },
      show() {}, hide() { fake.hidden?.(); }, dispose() {},
    };
    window.createQuickPick = () => fake;
    const done = vscode.commands.executeCommand('gongjubao.hiddenChanges');
    await waitFor(() => fake.items.length > 0, 'the pick to be filled');
    assert.match(fake.title, /^Hidden Changes — /);
    assert.equal(fake.placeholder, 'Select a path to unhide it');
    assert.deepEqual(fake.items.map((item) => [item.label, item.description]), [['build/', '1 change']]);
    fake.button?.({ item: fake.items[0] as Item });
    await done;
    assert.equal(readFileSync(list(), 'utf8'), '');
    // Back in the tree from the eye button alone; `shown` rescans, which would hide a missed refresh.
    await waitFor(async () => (await rows()).some((path) => path.endsWith('build/a.js')), 'build/a.js to come back without a rescan');
  });

  // The list edited outside VS Code (a terminal, another editor) is noticed too.
  it('follows the list file edited outside VS Code, hiding and unhiding with no save in an editor', async () => {
    commitFiles('build/a.js');
    write('build/a.js', 'changed\n');
    await waitFor(async () => (await shown()).some((path) => path.endsWith('build/a.js')), 'the control: build/a.js is a row');
    mkdirSync(join(list(), '..'), { recursive: true });
    writeFileSync(list(), 'build/\n');
    await waitFor(async () => !(await rows()).some((path) => path.endsWith('build/a.js')), 'build/a.js to leave the tree when the list names it');
    writeFileSync(list(), '');
    await waitFor(async () => (await rows()).some((path) => path.endsWith('build/a.js')), 'build/a.js to come back when the list no longer names it');
  });

  it('Stage All and Commit leave the hidden changes out, and Commit says how many', async () => {
    await twoAndThreeHidden();
    await vscode.commands.executeCommand('gongjubao.stageAll');
    assert.deepEqual(status(), ['M  README.md', 'M  other.txt', ' M build/a.js', ' M build/b.js', ' M build/c.js'].sort(), 'Stage All staged a hidden change');
    const before = git('rev-parse', 'HEAD').trim();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor as vscode.TextEditor;
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'visible only'));
    void vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit');
    assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort(), ['README.md', 'other.txt']);
    await waitFor(() => said.some((text) => text.includes('3 hidden changes were not committed.')), 'Commit to say what it left out');
  });

  it('Commit refuses a hidden change that is staged', async () => {
    await twoAndThreeHidden();
    git('add', '--', 'README.md', 'build/a.js');
    await (await api()).repositories.rescan();
    const before = git('rev-parse', 'HEAD').trim();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor as vscode.TextEditor;
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'not this'));
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'a hidden staged change was committed');
    assert.ok(said.includes('Commit was not started: 1 hidden change is staged, and Commit leaves hidden changes out. Unstage or unhide it first.'), said.join(' | '));
    // The refused message stays in the draft; the next suite starts with none.
    await editor.edit((builder) => builder.delete(new vscode.Range(0, 0, editor.document.lineCount, 0)));
    await editor.document.save();
  });

  it('Stash All leaves the hidden changes out and says so', async () => {
    await twoAndThreeHidden();
    window.showInputBox = async () => 'shown only';
    window.showQuickPick = async (items: unknown) =>
      ((await (items as Promise<unknown[]> | unknown[])) as { description?: string }[]).find((item) => item.description === '');
    await vscode.commands.executeCommand('gongjubao.stashAll');
    assert.deepEqual(status(), [' M build/a.js', ' M build/b.js', ' M build/c.js']);
    assert.deepEqual(git('stash', 'show', '--name-only', 'stash@{0}').trim().split('\n').sort(), ['README.md', 'other.txt']);
    assert.equal(said.length, 1);
    assert.match(said[0] ?? '', /^Stashed the changes of \S+ as stash@\{0\}\. 3 hidden changes were not stashed\.$/);
    assert.ok(existsSync(list()));
  });
});
