import * as assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, fileRows, git, reset, root, waitFor } from '../support/harness';

/**
 * IT-CMT-083 — stash from a row of the Changes tree, and Stash All from its title bar.
 *
 * @covers REQ-CMT-083
 *
 * Asserted against git: `git stash list`, `git stash show` and `git status`. The message box and
 * the untracked choice are answered by replacing `showInputBox` and `showQuickPick`; what the
 * result said is read from `showInformationMessage`.
 */
describe('IT-CMT-083 — stash from a row, and Stash All', function () {
  this.timeout(30_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { input: window.showInputBox, pick: window.showQuickPick, info: window.showInformationMessage };
  let said: string[] = [];
  let typed: (string | undefined)[] = [];
  let picked: string | undefined;

  beforeEach(async () => {
    await reset();
    said = [];
    window.showInputBox = async () => typed.shift();
    window.showQuickPick = async (items: unknown) => {
      const list = (await (items as Promise<unknown[]> | unknown[])) as { label: string; description?: string }[];
      return list.find((item) => item.description === picked);
    };
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
  });
  afterEach(async () => {
    window.showInputBox = saved.input;
    window.showQuickPick = saved.pick;
    window.showInformationMessage = saved.info;
    await reset();
  });

  const write = (path: string, text: string) => writeFileSync(join(root(), path), text);
  const status = () => git('status', '--porcelain').split('\n').filter(Boolean).sort();
  const row = async (path: string) => {
    const { repositories, changes } = await api();
    await repositories.rescan();
    const find = () => fileRows(changes).find((each) => each.path === path || each.path.endsWith(`/${path}`));
    await waitFor(() => find() !== undefined, `the row ${path}`);
    return find();
  };

  it('stashes one file from its row and leaves the other change', async () => {
    write('README.md', 'one\n');
    write('second.txt', 'two\n');
    git('add', 'second.txt');
    git('-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'second');
    write('second.txt', 'two changed\n');
    assert.deepEqual(status(), [' M README.md', ' M second.txt'], 'the control: both files are changed');
    typed = ['one file'];
    await vscode.commands.executeCommand('gongjubao.stashRow', await row('README.md'));
    assert.deepEqual(status(), [' M second.txt'], 'the other file is still changed');
    assert.match(git('stash', 'list', '-1', '--format=%s'), /one file/);
    assert.deepEqual(git('stash', 'show', '--name-only', 'stash@{0}').trim().split('\n'), ['README.md']);
    assert.deepEqual(said, ['Stashed README.md as stash@{0}.']);
  });

  it('stashes a file whose name has glob characters, and only that file', async () => {
    write('star*.txt', 'one\n');
    write('starX.txt', 'two\n');
    git('add', '--', 'star*.txt', 'starX.txt');
    git('-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stars');
    write('star*.txt', 'one changed\n');
    write('starX.txt', 'two changed\n');
    typed = ['star'];
    await vscode.commands.executeCommand('gongjubao.stashRow', await row('star*.txt'));
    assert.deepEqual(status(), [' M starX.txt'], 'the glob stashed starX.txt too');
    assert.deepEqual(git('stash', 'show', '--name-only', 'stash@{0}').trim().split('\n'), ['star*.txt']);
  });

  it('Stash All with --include-untracked leaves a clean tree, untracked files included', async () => {
    write('README.md', 'changed\n');
    write('untracked.txt', 'new\n');
    typed = ['everything'];
    picked = '--include-untracked';
    await vscode.commands.executeCommand('gongjubao.stashAll');
    assert.deepEqual(status(), [], 'the tree is not clean');
    assert.match(git('stash', 'list', '-1', '--format=%s'), /everything/);
    assert.ok(git('stash', 'show', '--include-untracked', '--name-only', 'stash@{0}').includes('untracked.txt'), 'the untracked file is not in the stash');
    assert.equal(said.length, 1);
    assert.match(said[0] ?? '', /^Stashed the changes of \S+ as stash@\{0\}\.$/);
  });

  it('Stash All without it keeps the untracked file', async () => {
    write('README.md', 'changed\n');
    write('untracked.txt', 'new\n');
    typed = [''];
    picked = '';
    await vscode.commands.executeCommand('gongjubao.stashAll');
    assert.deepEqual(status(), ['?? untracked.txt']);
    assert.match(git('stash', 'list', '-1', '--format=%s'), /stashed at/, 'an empty message did not take the default');
  });
});
