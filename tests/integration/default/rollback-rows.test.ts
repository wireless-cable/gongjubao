import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, hideChanges, reset, write, git, root, waitFor, fileRows } from '../support/harness';

/**
 * IT-CMT-060 — Rollback and Unstage act on what the row is: a staged rename whole, an Unstaged
 * row's working tree alone.
 *
 * @covers REQ-CMT-060, REQ-CMT-023
 *
 * Each case is read back from outside, by git and the file system: the index (`ls-files -s`),
 * `status --porcelain`, and the files on disk, including the ones the action must not touch.
 */
describe('IT-CMT-060 — Rollback and Unstage on a staged rename and on a file in both sections', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await hideChanges();
    await reset();
  });

  const status = (): string => git('status', '--porcelain', '--untracked-files=all', '--', 'old.txt', 'new.txt', 'both.txt', 'other.txt');
  const disk = (path: string): string | null => (existsSync(join(root(), path)) ? readFileSync(join(root(), path), 'utf8') : null);

  /** old.txt committed, then `git mv old.txt new.txt`; other.txt edited and staged, a bystander. */
  async function renamed(): Promise<void> {
    write('old.txt', 'committed\n');
    write('other.txt', 'other\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'old');
    git('mv', 'old.txt', 'new.txt');
    write('other.txt', 'other staged\n');
    git('add', 'other.txt');
    await (await api()).repositories.rescan();
    await waitFor(() => fileRows(extensionChanges()).some((row) => row.path === 'new.txt' && row.entry?.side === 'staged'),
      'the staged rename row');
  }
  let extensionChanges: () => Parameters<typeof fileRows>[0];
  before(async () => {
    const extension = await api();
    extensionChanges = () => extension.changes;
  });

  /** Answer each question with the first of `answers` it offers: Rollback, and for a – row the part to discard. */
  async function answering<T>(work: () => Promise<T>, ...answers: string[]): Promise<T> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    const wanted = ['Rollback', ...answers];
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) => rest.find((item) => wanted.includes(item as string));
    try {
      return await work();
    } finally {
      window.showWarningMessage = saved;
    }
  }

  const row = (path: string, side: string) => fileRows(extensionChanges()).find((each) => each.path === path && each.entry?.side === side)!;

  /** Answer Rollback, recording each question with its detail. */
  async function recording(work: () => Promise<unknown>): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    const asked: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      const options = rest.find((item) => typeof item === 'object' && item !== null) as { detail?: string } | undefined;
      asked.push(`${text}\n${options?.detail ?? ''}`);
      return rest.find((item) => item === 'Rollback');
    };
    try {
      await work();
    } finally {
      window.showWarningMessage = saved;
    }
    return asked;
  }

  it('names an old path recreated on disk before rolling the rename back over it', async () => {
    await renamed();
    write('old.txt', 'a new file of the same name\n');
    await (await api()).repositories.rescan();
    const asked = await recording(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', row('new.txt', 'staged'))));
    assert.match(asked[0] ?? '', /overwrite old\.txt on disk with the committed version/, `the question names old.txt: ${JSON.stringify(asked)}`);
  });

  it('rolls back a copy without touching its source\'s own staged change', async () => {
    write('old.txt', 'committed\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'old');
    git('config', 'status.renames', 'copies');
    try {
      write('old.txt', 'committed\nsource edited\n');
      write('new.txt', 'committed\n');
      git('add', '-A');
      await (await api()).repositories.rescan();
      await waitFor(() => fileRows(extensionChanges()).some((each) => each.path === 'new.txt' && each.entry?.status === 'copied'), 'the copy row');
      await answering(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', row('new.txt', 'staged'))));
      assert.equal(git('show', ':old.txt'), 'committed\nsource edited\n', 'the source keeps its staged change');
      assert.equal(disk('old.txt'), 'committed\nsource edited\n', 'and its file');
    } finally {
      git('config', '--unset', 'status.renames');
    }
  });

  it('rolls back only the edits of an edited rename (RM), the rename staged as it was', async () => {
    await renamed();
    write('new.txt', 'committed\nedited after the move\n');
    await (await api()).repositories.rescan();
    // The edit after the move makes the Staged row partly staged; there is no Unstaged row.
    await waitFor(() => fileRows(extensionChanges()).some((each) => each.path === 'new.txt' && each.entry?.partial !== undefined), 'the partly staged row');
    await answering(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', row('new.txt', 'staged'))), 'Discard Unstaged Changes Only');
    assert.equal(disk('new.txt'), 'committed\n', 'the edits are gone');
    assert.match(status(), /^R  old\.txt -> new\.txt$/m, 'the rename is still staged');
  });

  it('rolls back only the edits of an added and edited file (AM), keeping it staged', async () => {
    write('both.txt', 'added\n');
    git('add', 'both.txt');
    write('both.txt', 'added and then edited\n');
    await (await api()).repositories.rescan();
    await waitFor(() => fileRows(extensionChanges()).some((each) => each.path === 'both.txt' && each.entry?.partial !== undefined), 'the partly staged row');
    await answering(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', row('both.txt', 'staged'))), 'Discard Unstaged Changes Only');
    assert.equal(git('show', ':both.txt'), 'added\n', 'still staged as added');
    assert.equal(disk('both.txt'), 'added\n', 'the edit is gone');
  });

  it('rolls back a staged rename whole: the old file back, the new one gone, a bystander kept', async () => {
    await renamed();
    await answering(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', row('new.txt', 'staged'))));
    assert.equal(disk('old.txt'), 'committed\n', 'the old path is back on disk with HEAD\'s content');
    assert.equal(disk('new.txt'), null, 'the new path is gone');
    assert.equal(status(), 'M  other.txt\n', 'the index holds nothing of the rename; the staged bystander is untouched');
  });

  it('unstages a staged rename whole: the old path an unstaged deletion, the new file untracked', async () => {
    await renamed();
    await vscode.commands.executeCommand('gongjubao.unstage', row('new.txt', 'staged'));
    assert.equal(status(), ' D old.txt\nM  other.txt\n?? new.txt\n', 'nothing of the rename stays staged');
    assert.equal(disk('new.txt'), 'committed\n', 'the file itself is untouched');
  });

  /** both.txt committed, staged with one change, then changed again: one – row under Staged. */
  async function partlyStaged(): Promise<void> {
    write('both.txt', 'committed\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'both');
    write('both.txt', 'staged\n');
    git('add', 'both.txt');
    write('both.txt', 'staged and then edited\n');
    await (await api()).repositories.rescan();
    await waitFor(() => fileRows(extensionChanges()).some((each) => each.path === 'both.txt' && each.entry?.partial !== undefined), 'the partly staged row');
    assert.deepEqual(fileRows(extensionChanges()).filter((each) => each.path === 'both.txt').map((each) => each.section), ['staged'], 'one row');
  }

  it('asks what a partly staged row discards, and Discard Unstaged Changes Only keeps the staged change (REQ-CMT-092)', async () => {
    await partlyStaged();
    const asked: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      asked.push([text, ...rest.filter((item) => typeof item === 'string')].join(' | '));
      return rest.find((item) => item === 'Discard Unstaged Changes Only' || item === 'Rollback');
    };
    try {
      await vscode.commands.executeCommand('gongjubao.rollback', row('both.txt', 'staged'));
    } finally {
      window.showWarningMessage = saved;
    }
    assert.match(asked[0] ?? '', /partly staged.*\| Discard Unstaged Changes Only \| Discard All Changes$/, `the question and its order: ${JSON.stringify(asked)}`);
    assert.equal(git('show', ':both.txt'), 'staged\n', 'the staged change is still in the index');
    assert.equal(disk('both.txt'), 'staged\n', 'the working tree is back to the index');
    assert.equal(status(), 'M  both.txt\n');
  });

  it('discards everything with Discard All Changes, and nothing when the question is dismissed (REQ-CMT-092)', async () => {
    await partlyStaged();
    await answering(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', row('both.txt', 'staged'))));
    assert.equal(status(), 'MM both.txt\n', 'dismissed: nothing discarded');
    await answering(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', row('both.txt', 'staged'))), 'Discard All Changes');
    assert.equal(status(), '', 'index and working tree back to HEAD');
    assert.equal(disk('both.txt'), 'committed\n');
  });
});
