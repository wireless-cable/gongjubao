import * as assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { subcommandOf } from '../../../src/core/review/describe';
import { rowContext } from '../../../src/core/tree-page';
import { api, git, hideChanges, reset, root, rowsFor, skipBecause, waitFor, write } from '../support/harness';

/** An action writes the file that was chosen, and no other one. */

const text = (path: string) => readFileSync(join(root(), path), 'utf8');
const commit = (message: string): string => {
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', message);
  return git('rev-parse', 'HEAD').trim();
};

/** Run `work` with each warning answered by its last button; what was said. */
async function answered(work: () => Thenable<unknown>): Promise<string[]> {
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { warn: window.showWarningMessage, error: window.showErrorMessage };
  const said: string[] = [];
  window.showWarningMessage = async (message: string, ...rest: unknown[]) => {
    said.push(message);
    return rest.filter((item) => typeof item === 'string').at(-1);
  };
  window.showErrorMessage = async (message: string) => { said.push(message); return undefined; };
  try {
    await work();
  } finally {
    Object.assign(window, { showWarningMessage: saved.warn, showErrorMessage: saved.error });
  }
  return said;
}

/** @covers REQ-HIS-021 */
describe('IT-HIS-022 — Get Version writes the version of the file, or says that there is none', function () {
  this.timeout(60_000);
  beforeEach(reset);
  afterEach(reset);
  const getVersion = (hash: string, path: string) => answered(() => vscode.commands.executeCommand('gongjubao.getVersion', hash, path));

  it('keeps the file, and asks nothing, when the revision has no file there', async () => {
    write('dir/x.txt', 'x\n');
    const before = commit('before the file');
    write('late.txt', 'one\n');
    const first = commit('the file');
    write('late.txt', 'edited\n');
    await (await api()).repositories.rescan();
    for (const [hash, path] of [[before, 'late.txt'], ['0123456789abcdef0123456789abcdef01234567', 'late.txt'], [before, 'dir']] as const) {
      const said = await getVersion(hash, path);
      assert.equal(said.length, 1, JSON.stringify(said));
      assert.match(said[0] ?? '', /^Get Version was not started: .*Nothing was changed\.$/);
      assert.equal(text('late.txt'), 'edited\n');
      assert.equal(text('dir/x.txt'), 'x\n');
    }
    // The control: a revision that has the file.
    await getVersion(first, 'late.txt');
    assert.equal(text('late.txt'), 'one\n');
  });

  it('takes the commit by its full ID, also when it was asked with a short one', async () => {
    write('short.txt', 'one\n');
    const first = commit('one');
    write('short.txt', 'two\n');
    const { repositories } = await api();
    await repositories.rescan();
    const seen: string[] = [];
    const observer = repositories.git.observe((record) => {
      if (['ls-tree', 'restore'].includes(subcommandOf(record.args) ?? '') && record.args.includes('short.txt')) seen.push(record.args.join(' '));
    });
    try {
      await getVersion(first.slice(0, 8), 'short.txt');
    } finally {
      observer.dispose();
    }
    assert.equal(text('short.txt'), 'one\n');
    assert.equal(seen.length, 2, JSON.stringify(seen));
    assert.ok(seen.every((args) => args.includes(first)), JSON.stringify(seen));
  });

  it('writes the file whose name has a backslash, and not the one in the folder', async function () {
    if (process.platform === 'win32') skipBecause(this, 'on win32: a backslash is a separator');
    mkdirSync(join(root(), 'dir'));
    for (const path of ['dir\\a.txt', 'dir/a.txt']) writeFileSync(join(root(), path), 'old\n');
    const first = commit('both files');
    for (const path of ['dir\\a.txt', 'dir/a.txt']) writeFileSync(join(root(), path), 'new\n');
    await (await api()).repositories.rescan();
    await getVersion(first, 'dir\\a.txt');
    assert.deepEqual([text('dir\\a.txt'), text('dir/a.txt')], ['old\n', 'new\n']);
  });
});

/** @covers REQ-GIT-030, REQ-CMT-060 */
describe('IT-GIT-030 — a name with a backslash is one file, on Linux and macOS', function () {
  this.timeout(60_000);
  beforeEach(async function () {
    if (process.platform === 'win32') skipBecause(this, 'on win32: a backslash is a separator');
    await reset();
  });
  afterEach(reset);

  it('stages and rolls back that file, and not the one in the folder', async () => {
    const [named, inFolder] = ['dir\\b.txt', 'dir/b.txt'];
    mkdirSync(join(root(), 'dir'));
    for (const path of [named, inFolder]) writeFileSync(join(root(), path), 'old\n');
    commit('both files');
    for (const path of [named, inFolder]) writeFileSync(join(root(), path), 'new\n');
    const { repositories, changes } = await api();
    await repositories.rescan();
    assert.equal(repositories.locate(vscode.Uri.file(join(root(), named)))?.path, named);
    await waitFor(() => rowsFor(changes, named).length === 1 && rowsFor(changes, inFolder).length === 1, 'a row for each file');
    const row = () => { const [found] = rowsFor(changes, named); assert.ok(found); return rowContext(found.id, 'file.modified'); };
    const status = () => git('-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '--', 'dir', named).split('\0').filter(Boolean).sort();
    await vscode.commands.executeCommand('gongjubao.stage', row());
    assert.deepEqual(status(), [` M ${inFolder}`, `M  ${named}`]);
    git('reset', '-q');
    await repositories.rescan();
    await hideChanges();
    await answered(() => vscode.commands.executeCommand('gongjubao.rollback', row()));
    assert.deepEqual(status(), [` M ${inFolder}`]);
    assert.deepEqual([text(named), text(inFolder)], ['old\n', 'new\n']);
    assert.ok(existsSync(join(root(), named)));
  });
});
