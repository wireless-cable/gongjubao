import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { CommitRunner } from '../../../src/commit/execute';
import { rollbackRows } from '../../../src/commit/rollback-rows';
import { ChangesPage } from '../../../src/views/changes-page';
import type { ToQuestion } from '../../../src/core/question';
import { api, git, hideChanges, reset, root, rowsFor, statusOf, waitFor, write, type ChangeRow } from '../support/harness';

/**
 * IT-NTF-021 — Rollback asks over the Changes view while it shows, and only the open question's answer counts.
 *
 * @covers REQ-NTF-021, REQ-CMT-060, REQ-CMT-061, REQ-CMT-092
 *
 * The real view is open, so the question is posted to a real page; the answer is given as the page's message. Each
 * outcome is read from git and the disk. E2E-NTF-021 presses the keys in the page.
 */
describe('IT-NTF-021 — Rollback asks over the Changes view', function () {
  this.timeout(60_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = window.showWarningMessage;
  /** VS Code's popups and messages, each answered with nothing. */
  let popups: { text: string; modal: boolean }[] = [];

  beforeEach(async () => {
    await reset();
    for (const name of ['ask-a.txt', 'ask-b.txt']) write(name, 'base\n');
    git('add', '--', 'ask-a.txt', 'ask-b.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'ask base');
    write('ask-a.txt', 'staged\n');
    git('add', '--', 'ask-a.txt');
    write('ask-a.txt', 'staged and edited\n');
    write('ask-b.txt', 'edited\n');
    write('ask-new.txt', 'new\n');
    popups = [];
    window.showWarningMessage = async (text: string, options?: { modal?: boolean }) => { popups.push({ text, modal: options?.modal === true }); return undefined; };
    await (await api()).repositories.rescan();
    await waitFor(async () => (await Promise.all(['ask-a.txt', 'ask-b.txt', 'ask-new.txt'].map(row))).every(Boolean), 'the three rows');
    await vscode.commands.executeCommand('gongjubao.changes.focus');
    const { changesPage } = await api();
    await waitFor(() => changesPage.canAsk, 'the Changes page to run');
  });
  afterEach(async () => {
    window.showWarningMessage = saved;
    await hideChanges();
    await reset();
  });

  const row = async (path: string) => rowsFor((await api()).changes, path)[0]!;
  const statuses = () => ['ask-a.txt', 'ask-b.txt', 'ask-new.txt'].map(statusOf);
  const read = (path: string) => readFileSync(join(root(), path), 'utf8');
  const REFUSED = 'Rollback was not started: the files changed, or git could not read them. Nothing was changed.';
  const UNTOUCHED = ['MM', ' M', '??'];

  /** Rollback on the three rows, up to its question. */
  async function rollback(): Promise<{ done: Promise<unknown>; asked: ToQuestion }> {
    const { changesPage } = await api();
    const before = changesPage.question;
    const rows = await Promise.all(['ask-a.txt', 'ask-b.txt', 'ask-new.txt'].map(row));
    const done = Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows));
    await waitFor(() => changesPage.question !== before, 'the question');
    return { done, asked: changesPage.question! };
  }
  const answer = async (asked: ToQuestion, more: Record<string, unknown> = {}) =>
    (await api()).changesPage.receive({ type: 'answer', id: asked.id, confirm: true, choice: 0, checked: false, ...more });

  it('asks both of the popup\'s questions in one, and discards the unstaged changes only by default', async () => {
    const { done, asked: { question }, asked } = await rollback();
    assert.equal(question.title, 'Roll back 2 files?');
    assert.deepEqual(question.options.map(({ label }) => label), ['Unstaged changes only', 'All changes']);
    assert.deepEqual(question.check?.labels, ['Also delete 1 untracked file', 'Also delete 1 untracked file']);
    assert.deepEqual(statuses(), UNTOUCHED, 'nothing runs before the answer');
    await answer(asked);
    await done;
    assert.deepEqual(popups, [], 'no popup');
    assert.deepEqual(statuses(), ['M ', '', '??'], 'the staged change and the untracked file are kept');
    assert.equal(read('ask-a.txt'), 'staged\n');
  });

  it('discards all changes and deletes the untracked file when both are selected', async () => {
    const { done, asked } = await rollback();
    await answer(asked, { choice: 1, checked: true });
    await done;
    assert.deepEqual(statuses(), ['', '', '']);
    assert.equal(read('ask-a.txt'), 'base\n');
    assert.ok(!existsSync(join(root(), 'ask-new.txt')));
  });

  it('discards nothing on Cancel, on a wrong answer, and on a late one', async () => {
    const { done, asked } = await rollback();
    await answer({ ...asked, id: 'another' });
    assert.deepEqual(statuses(), UNTOUCHED, 'an answer to another question');
    await answer(asked, { confirm: false });
    await done;
    await answer(asked, { choice: 1, checked: true });
    assert.deepEqual(statuses(), UNTOUCHED, 'a yes after the Cancel');
  });

  it('is cancelled when the view is hidden, and the popup asks then', async () => {
    const { done, asked } = await rollback();
    await hideChanges();
    await done;
    await answer(asked);
    assert.deepEqual(statuses(), UNTOUCHED);
    assert.deepEqual(popups, []);
    await vscode.commands.executeCommand('gongjubao.rollback', await row('ask-b.txt'));
    assert.deepEqual(popups, [{ text: 'Rollback will discard changes to 1 file. This cannot be undone.', modal: true }]);
    assert.deepEqual(statuses(), UNTOUCHED);
  });

  it('asks in the popup for a file of the Explorer or an editor, also while the view shows', async () => {
    const { changesPage } = await api();
    const before = changesPage.question;
    await vscode.commands.executeCommand('gongjubao.rollback', vscode.Uri.file(join(root(), 'ask-b.txt')));
    assert.deepEqual(popups.map(({ modal }) => modal), [true]);
    assert.equal(changesPage.question, before, 'nothing asked over the view');
    assert.deepEqual(statuses(), UNTOUCHED);
  });

  it('does not run when a file changed after the question named it', async () => {
    const { done, asked } = await rollback();
    write('ask-b.txt', 'edited again, after the question\n');
    await answer(asked, { choice: 1 });
    await done;
    assert.equal(read('ask-b.txt'), 'edited again, after the question\n');
    assert.deepEqual(statuses(), UNTOUCHED);
    assert.deepEqual(popups, [{ text: REFUSED, modal: false }]);
  });

  it('does not run when only the index changed: one of two staged hunks is unstaged, and the letters stay MM', async () => {
    const lines = (first: string, last: string) => `${first}\n${'same\n'.repeat(12)}${last}\n`;
    write('ask-a.txt', lines('one', 'two'));
    git('add', '--', 'ask-a.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two hunks');
    write('ask-a.txt', lines('ONE', 'TWO'));
    git('add', '--', 'ask-a.txt');
    write('ask-a.txt', lines('ONE!', 'TWO'));
    const { repositories, changesPage } = await api();
    await repositories.rescan();
    await waitFor(async () => (await row('ask-a.txt'))?.entry?.partial !== undefined, 'the partly staged row');
    const before = changesPage.question;
    const done = vscode.commands.executeCommand('gongjubao.rollback', await row('ask-a.txt'));
    await waitFor(() => changesPage.question !== before, 'the question');
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root(), input: lines('ONE', 'two'), encoding: 'utf8' }).trim();
    git('update-index', '--cacheinfo', `100644,${blob},ask-a.txt`);
    assert.equal(statusOf('ask-a.txt'), 'MM', 'the control: git shows the same letters');
    await answer(changesPage.question!, { choice: 1 });
    await done;
    assert.deepEqual(popups, [{ text: REFUSED, modal: false }]);
    assert.equal(git('show', ':ask-a.txt'), lines('ONE', 'two'), 'the index is as it was left');
    assert.equal(read('ask-a.txt'), lines('ONE!', 'TWO'));
  });

  it('runs while an untracked file that stays grows, and refuses when the check box deletes that file', async () => {
    const first = await rollback();
    write('ask-new.txt', 'new\nmore\n');
    await answer(first.asked, { checked: true });
    await first.done;
    assert.deepEqual(statuses(), UNTOUCHED);
    assert.deepEqual(popups, [{ text: REFUSED, modal: false }]);
    await (await api()).repositories.rescan();
    const second = await rollback();
    write('ask-new.txt', 'new\nmore\nand more\n');
    await answer(second.asked);
    await second.done;
    assert.deepEqual(statuses(), ['M ', '', '??']);
    assert.equal(read('ask-new.txt'), 'new\nmore\nand more\n');
    assert.equal(popups.length, 1, 'no second message');
  });

  it('does not ask from rows older than git\'s status', async () => {
    const { changesPage } = await api();
    const stale = await row('ask-b.txt');
    const before = changesPage.question;
    // In the same turn, so no refresh of the rows comes between.
    git('add', '--', 'ask-b.txt');
    await vscode.commands.executeCommand('gongjubao.rollback', stale);
    assert.equal(changesPage.question, before);
    assert.deepEqual(popups, [{ text: REFUSED, modal: false }]);
    assert.equal(statusOf('ask-b.txt'), 'M ');
  });

  it('says that a file staged whole loses its staged change, in the question and in the popup, and it does', async () => {
    write('ask-staged.txt', 'staged only\n');
    git('add', '--', 'ask-staged.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a third file');
    write('ask-staged.txt', 'staged work\n');
    write('ask-a.txt', 'staged again\n');
    git('add', '--', 'ask-staged.txt', 'ask-a.txt');
    write('ask-a.txt', 'staged and edited\n');
    const { repositories, changesPage } = await api();
    await repositories.rescan();
    const paths = ['ask-a.txt', 'ask-staged.txt', 'ask-b.txt'];
    await waitFor(async () => (await row('ask-staged.txt'))?.entry?.side === 'staged' && (await row('ask-a.txt'))?.entry?.partial !== undefined, 'the rows');
    const rows = await Promise.all(paths.map(row));
    const losses = 'Rollback will discard changes to 1 file, discard the staged changes to 1 file, and discard the unstaged changes to 1 partly staged file, keeping the staged part. This cannot be undone.';

    const before = changesPage.question;
    const done = vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows);
    await waitFor(() => changesPage.question !== before, 'the question');
    const { question } = changesPage.question!;
    assert.equal(question.lead, '1 of the 3 files is partly staged. Which changes should Rollback discard?');
    assert.equal(question.options[0]!.text.off, losses);
    await answer(changesPage.question!, { confirm: false });
    await done;

    await hideChanges();
    const asked: string[] = [];
    window.showWarningMessage = async (text: string, options: { detail?: string }, first: string) => {
      asked.push(text, options.detail ?? '');
      return first;
    };
    await vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows);
    assert.deepEqual(asked.slice(0, 3), [
      '1 of the 3 files is partly staged. Which changes should Rollback discard?',
      'Discard Unstaged Changes Only keeps the staged part of a partly staged file. Both buttons discard the staged changes to 1 other file.',
      losses,
    ]);
    assert.deepEqual(paths.map(statusOf), ['M ', '', ''], 'what the sentences say');
    assert.equal(read('ask-staged.txt'), 'staged only\n');
  });

  it('names a file out of the index that it writes over, in the question and in the popup, and writes over it', async () => {
    git('commit', '-q', '--no-gpg-sign', '-m', 'only ask-a', '--', 'ask-a.txt');
    git('rm', '-q', '--cached', '--', 'ask-a.txt');
    write('ask-a.txt', 'not in git\n');
    const { repositories, changes, changesPage } = await api();
    await repositories.rescan();
    const both = () => rowsFor(changes, 'ask-a.txt').filter((each) => ['staged', 'unversioned'].includes(each.entry?.side ?? ''));
    await waitFor(() => both().length === 2, 'the deleted and the untracked row');
    const says = 'Rollback will discard changes to 1 file and overwrite ask-a.txt on disk with the committed version. This cannot be undone.';

    for (const rows of [both().slice(0, 1), both()]) {
      const before = changesPage.question;
      const done = vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows);
      await waitFor(() => changesPage.question !== before, 'the question');
      const { question } = changesPage.question!;
      assert.equal(question.options[0]!.text.off, says);
      assert.equal(question.check, undefined, 'no file is left to delete');
      // An edit of the file that goes is a change of what was asked.
      write('ask-a.txt', `not in git, edited with ${rows.length} open\n`);
      await answer(changesPage.question!);
      await done;
      assert.deepEqual(popups.splice(0), [{ text: REFUSED, modal: false }]);
      assert.equal(read('ask-a.txt'), `not in git, edited with ${rows.length} open\n`);
    }

    await hideChanges();
    const rows = both();
    window.showWarningMessage = async (text: string, options: { detail?: string }, ...buttons: string[]) => {
      popups.push({ text: `${text}|${options.detail}|${buttons.join('|')}`, modal: true });
      return 'Rollback';
    };
    await vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows);
    assert.deepEqual(popups.map(({ text }) => text), [`${says}|ask-a.txt|Rollback`]);
    assert.equal(statusOf('ask-a.txt'), '');
    assert.equal(read('ask-a.txt'), 'staged and edited\n', 'what the sentence says');
  });

  it('counts on the popup\'s button both files that it deletes, a staged added one and an untracked one', async () => {
    write('n.txt', 'never committed\n');
    git('add', '--', 'n.txt');
    write('u.txt', 'untracked\n');
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(async () => (await row('n.txt'))?.entry?.side === 'staged' && (await row('u.txt')) !== undefined, 'the rows');
    await hideChanges();
    const rows = [await row('n.txt'), await row('u.txt')];
    let press = 0;
    window.showWarningMessage = async (text: string, options: { detail?: string }, ...buttons: string[]) => {
      popups.push({ text: [text, options.detail, ...buttons].join('|'), modal: true });
      return buttons[press];
    };
    const both = 'Delete 2 files: 1 untracked, 1 added';
    const says = 'Rollback will unstage 1 added file and leave what is on disk and leave 1 untracked file alone. This cannot be undone. '
      + `"${both}" does the same, but deletes the untracked and the added files from disk.|n.txt\nu.txt|Rollback|${both}`;
    await vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows);
    assert.deepEqual(['n.txt', 'u.txt'].map(statusOf), ['??', '??'], 'Rollback leaves both on disk');
    git('add', '--', 'n.txt');
    await repositories.rescan();
    await waitFor(async () => (await row('n.txt'))?.entry?.side === 'staged', 'the staged row again');
    press = 1;
    const again = [await row('n.txt'), await row('u.txt')];
    await vscode.commands.executeCommand('gongjubao.rollback', again[0], again);
    assert.deepEqual(['n.txt', 'u.txt'].map((path) => existsSync(join(root(), path))), [false, false], 'the other button deletes both');
    assert.deepEqual(popups.map(({ text }) => text), [says, says]);
  });

  it('asks about a rename that git pairs with a copy too', async () => {
    write('ask-old.txt', 'one\ntwo\nthree\nfour\n');
    git('add', '--', 'ask-old.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a source', '--', 'ask-old.txt');
    git('config', 'status.renames', 'copies');
    try {
      git('mv', 'ask-old.txt', 'ask-n2.txt');
      write('ask-n1.txt', 'one\ntwo\nthree\nfour\n');
      git('add', '--', 'ask-n1.txt');
      const { repositories, changesPage } = await api();
      await repositories.rescan();
      await waitFor(async () => (await row('ask-n1.txt'))?.entry?.side === 'staged' && (await row('ask-n2.txt'))?.entry?.side === 'staged', 'the rows');
      assert.match(git('status', '--porcelain', '--', 'ask-n1.txt', 'ask-old.txt'), /^R /m, 'the control: with paths, git pairs them in another way');
      assert.equal((await row('ask-n1.txt'))!.entry!.status, 'copied');
      const before = changesPage.question;
      const index = readFileSync(join(root(), '.git', 'index'));
      const done = vscode.commands.executeCommand('gongjubao.rollback', await row('ask-n1.txt'));
      await waitFor(() => changesPage.question !== before || popups.length > 0, 'the question');
      assert.deepEqual(popups, []);
      assert.deepEqual(readFileSync(join(root(), '.git', 'index')), index, 'the reads leave the index as it is');
      await answer(changesPage.question!);
      await done;
      assert.match(git('status', '--porcelain', '--untracked-files=all'), /^R {2}ask-old\.txt -> ask-n2\.txt$/m, 'the rename stays');
      assert.equal(existsSync(join(root(), 'ask-n1.txt')), false, 'the copy is gone');
    } finally {
      git('config', '--unset', 'status.renames');
    }
  });

  it('says in a message, with no button, that nothing of the Explorer\'s file or folder can be rolled back', async () => {
    write('.gitignore', 'ask-ignored.txt\nask-ignored-folder/\n');
    write('ask-same/file.txt', 'as committed\n');
    git('add', '--', '.gitignore', 'ask-same/file.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'ignore', '--', '.gitignore', 'ask-same/file.txt');
    write('ask-ignored.txt', 'ignored\n');
    write('ask-ignored-folder/in.txt', 'ignored\n');
    write('ask-changed/new.txt', 'new\n');
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(async () => (await row('ask-changed/new.txt')) !== undefined, 'the refresh');
    const said: unknown[][] = [];
    const information = window.showInformationMessage;
    window.showInformationMessage = async (...all: unknown[]) => { said.push(all); return undefined; };
    try {
      for (const path of ['ask-ignored.txt', 'ask-ignored-folder/in.txt', 'ask-ignored-folder', 'ask-same/file.txt', 'ask-same']) {
        await vscode.commands.executeCommand('gongjubao.rollback', vscode.Uri.file(join(root(), path)));
        assert.deepEqual(said.splice(0), [['Nothing in the selection can be rolled back.']], path);
      }
      await vscode.commands.executeCommand('gongjubao.rollback', vscode.Uri.file(join(root(), 'ask-changed')));
      assert.deepEqual(said, [['Rollback was not started: select the changes of the folder ask-changed in the Changes view. Nothing was changed.']]);
    } finally {
      window.showInformationMessage = information;
      // `git clean` leaves the ignored files.
      for (const path of ['ask-ignored.txt', 'ask-ignored-folder']) rmSync(join(root(), path), { recursive: true });
    }
    assert.deepEqual(popups, []);
  });

  it('refuses in both forms when a restore would delete a git repository, and runs nothing for the other files', async () => {
    rmSync(join(root(), 'ask-b.txt'));
    write('ask-b.txt/work.txt', 'nested work\n');
    const nested = (...args: string[]) => execFileSync('git', args, { cwd: join(root(), 'ask-b.txt'), encoding: 'utf8' });
    nested('init', '-q');
    nested('add', '--', 'work.txt');
    nested('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'nested');
    const { repositories, changesPage } = await api();
    try {
      await repositories.rescan();
      const host = async () => (await row('ask-b.txt'));
      await waitFor(async () => (await host())?.entry?.submodule !== undefined, 'the row of the repository in the place of the file');
      const text = 'Rollback was not started: it would delete the Git repository in the folder ask-b.txt. Nothing was changed.';
      const before = changesPage.question;
      for (const hidden of [false, true]) {
        if (hidden) await hideChanges();
        const rows = [await host(), await row('ask-a.txt')];
        await vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows);
        assert.deepEqual(popups.splice(0), [{ text, modal: false }]);
      }
      assert.equal(changesPage.question, before, 'no question');
      assert.equal(read('ask-b.txt/work.txt'), 'nested work\n');
      assert.match(nested('log', '--format=%s'), /nested/);
      assert.equal(statusOf('ask-a.txt'), 'MM', 'the other file is as it was');
    } finally {
      // `git reset --hard` and `git clean -fd` both keep a repository.
      rmSync(join(root(), 'ask-b.txt'), { recursive: true, force: true });
      await repositories.rescan();
    }
  });

  it('does not run when the folder it replaces got another file while the question was open', async () => {
    rmSync(join(root(), 'ask-b.txt'));
    write('ask-b.txt/one.txt', 'one\n');
    const { repositories, changesPage } = await api();
    await repositories.rescan();
    await waitFor(async () => (await row('ask-b.txt'))?.entry?.status === 'missing', 'the missing file');
    const before = changesPage.question;
    // Its own row only: no row of the selection has the new file.
    const done = vscode.commands.executeCommand('gongjubao.rollback', await row('ask-b.txt'));
    await waitFor(() => changesPage.question !== before, 'the question');
    assert.match(changesPage.question!.question.options[0]!.text.off, /replace the folder ask-b\.txt and everything in it/);
    write('ask-b.txt/two.txt', 'two\n');
    await answer(changesPage.question!);
    await done;
    assert.deepEqual(popups, [{ text: REFUSED, modal: false }]);
    assert.equal(read('ask-b.txt/two.txt'), 'two\n');
  });

  it('names the old path of a rename that is on disk again, not the folder at its new path', async () => {
    git('commit', '-q', '--no-gpg-sign', '-m', 'only ask-b', '--', 'ask-b.txt');
    git('mv', 'ask-b.txt', 'ask-moved.txt');
    rmSync(join(root(), 'ask-moved.txt'));
    write('ask-moved.txt/in.txt', 'in\n');
    write('ask-b.txt', 'not in git\n');
    const { repositories, changes, changesPage } = await api();
    await repositories.rescan();
    const rows = () => ['ask-moved.txt', 'ask-moved.txt/in.txt', 'ask-b.txt'].flatMap((path) => rowsFor(changes, path));
    await waitFor(() => rows().length === 3 && rows()[0]!.entry?.partial !== undefined, 'the three rows');
    const before = changesPage.question;
    const done = vscode.commands.executeCommand('gongjubao.rollback', rows()[0], rows());
    await waitFor(() => changesPage.question !== before, 'the question');
    assert.equal(changesPage.question!.question.options[1]!.text.off,
      'Rollback will discard changes to 1 file, overwrite ask-b.txt on disk with the committed version, and leave 1 untracked file alone. This cannot be undone.');
    await answer(changesPage.question!, { choice: 1 });
    await done;
    assert.equal(read('ask-b.txt'), 'edited\n', 'what the sentence says');
    assert.equal(read('ask-moved.txt/in.txt'), 'in\n');
  });

  it('says that a git that did not start failed, and rolls the next repository back', async () => {
    const { repositories } = await api();
    const real = repositories as unknown as { all: { workspacePath: string; identity: object }[]; git: { run(args: string[], options: object): Promise<unknown> } };
    const [host] = real.all;
    const ran: string[] = [];
    const twice = Object.create(real as object, {
      all: { value: ['one', 'two'].map((label) => Object.create(host!, { workspacePath: { value: label }, identity: { value: { label } } })) },
      git: {
        value: Object.create(real.git, {
          run: { value: async (args: string[]) => {
            ran.push(args.at(-1)!);
            if (args.at(-1) === 'first.txt') throw Object.assign(new Error('spawn E2BIG'), { code: 'E2BIG' });
            return { exitCode: 0, stdout: '', stderr: '' };
          } },
        }),
      },
    });
    const errors: string[] = [];
    const error = window.showErrorMessage;
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      const target = (owner: string, path: string) => ({ path: `${owner}/${path}`, repositoryPath: path, owner, status: 'modified' as const });
      await new CommitRunner(twice, undefined as never, undefined as never).rollbackConfirmed([target('one', 'first.txt'), target('two', 'second.txt')], false);
    } finally {
      window.showErrorMessage = error;
    }
    assert.deepEqual(ran, ['first.txt', 'second.txt']);
    assert.deepEqual(errors, ['Could not roll back 1 repository: one: spawn E2BIG.']);
  });

  it('names a file that stands in the place of a deleted folder', async () => {
    write('ask-place/one.txt', 'one\n');
    git('add', '--', 'ask-place/one.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a folder', '--', 'ask-place/one.txt');
    rmSync(join(root(), 'ask-place'), { recursive: true });
    write('ask-place', 'a file now\n');
    const { repositories, changesPage } = await api();
    await repositories.rescan();
    await waitFor(async () => (await row('ask-place/one.txt'))?.entry?.status === 'missing', 'the missing file');
    const before = changesPage.question;
    const done = vscode.commands.executeCommand('gongjubao.rollback', await row('ask-place/one.txt'));
    await waitFor(() => changesPage.question !== before, 'the question');
    assert.match(changesPage.question!.question.options[0]!.text.off, /overwrite ask-place on disk with the staged version/);
    await answer(changesPage.question!);
    await done;
    assert.equal(read('ask-place/one.txt'), 'one\n', 'what the sentence says');
  });

  it('counts a file once when its folder is selected with it, and does not ask about ignored files only', async () => {
    write('ask-folder/one.txt', 'one\n');
    write('ask-folder/two.txt', 'two\n');
    const { repositories, changes, changesPage } = await api();
    await repositories.rescan();
    await waitFor(async () => (await row('ask-folder/two.txt')) !== undefined, 'the folder\'s files');
    const folder = (nodes: readonly ChangeRow[]): ChangeRow | undefined => nodes.map((node) =>
      node.kind === 'directory' && node.path === 'ask-folder' ? node : folder(node.children as readonly ChangeRow[])).find(Boolean);
    const rows = [folder(changes.getChildren())!, await row('ask-folder/one.txt'), await row('ask-folder/two.txt')];
    const before = changesPage.question;
    const done = vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows);
    await waitFor(() => changesPage.question !== before, 'the question');
    const { question } = changesPage.question!;
    assert.equal(question.title, 'Roll back 2 files?');
    assert.equal(question.check!.files[0]!.length, 2);
    await answer(changesPage.question!, { confirm: false });
    await done;

    const ignored = { kind: 'file', id: 'ignored', label: 'x', path: 'x', children: [], entry: { path: 'x', status: 'ignored', repository: '', side: 'ignored' } };
    const said: string[] = [];
    const information = window.showInformationMessage;
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      const never = () => assert.fail('it asked');
      await rollbackRows([ignored as never], repositories as never, { canAsk: true, ask: never }, { rollback: never, rollbackConfirmed: never } as never);
    } finally {
      window.showInformationMessage = information;
    }
    assert.deepEqual(said, ['Nothing in the selection can be rolled back.']);
  });

  it('cancels a second Rollback while a question is open, and the first one still takes its answer', async () => {
    const { changesPage } = await api();
    const { done, asked } = await rollback();
    await vscode.commands.executeCommand('gongjubao.rollback', await row('ask-b.txt'));
    assert.equal(changesPage.question!.id, asked.id, 'the same question');
    assert.deepEqual(popups, []);
    await answer(asked);
    await done;
    assert.deepEqual(statuses(), ['M ', '', '??']);
  });

  it('does not ask over a page that VS Code still loads, whose start would cancel the question', async () => {
    const extension = await api();
    const page = new ChangesPage(vscode.extensions.getExtension('wireless-cable.gongjubao')!.extensionUri,
      extension.changes as unknown as ConstructorParameters<typeof ChangesPage>[1], () => ({ scanning: false, hasRepository: true }));
    try {
      const view = fakeView();
      page.resolveWebviewView(view as unknown as vscode.WebviewView);
      const show = (visible: boolean) => { view.visible = visible; view.shown.fire(); };
      show(false);
      view.said.fire({ type: 'ready' });
      show(true);
      assert.equal(page.canAsk, false, 'the page of the show before is gone, and the new one has not said that it runs');
      view.said.fire({ type: 'ready' });
      assert.equal(page.canAsk, true, 'the control');
    } finally {
      page.dispose();
    }
  });

  it('asks in the popup when the view is hidden while git reads the files', async () => {
    const { repositories } = await api();
    let asked = 0;
    const page = { get canAsk() { return asked++ === 0; }, ask: () => assert.fail('it asked over a page that is gone') };
    await rollbackRows([(await row('ask-b.txt')) as never], repositories as never, page as never, new CommitRunner(repositories as never, undefined as never, undefined as never));
    assert.deepEqual(popups, [{ text: 'Rollback will discard changes to 1 file. This cannot be undone.', modal: true }]);
    assert.deepEqual(statuses(), UNTOUCHED);
  });

  it('is a Cancel when the page is hidden, closed or loaded again', async () => {
    const extension = await api();
    const gone: [string, (view: ReturnType<typeof fakeView>) => void][] = [
      ['hidden', (view) => { view.visible = false; view.shown.fire(); }],
      ['closed', (view) => view.closed.fire()],
      ['loaded again', (view) => view.said.fire({ type: 'ready' })],
    ];
    for (const [how, act] of gone) {
      const page = new ChangesPage(vscode.extensions.getExtension('wireless-cable.gongjubao')!.extensionUri,
        extension.changes as unknown as ConstructorParameters<typeof ChangesPage>[1], () => ({ scanning: false, hasRepository: true }));
      try {
        const view = fakeView();
        page.resolveWebviewView(view as unknown as vscode.WebviewView);
        assert.equal(page.canAsk, false, 'not before the page has said that it runs');
        view.said.fire({ type: 'ready' });
        assert.equal(page.canAsk, true);
        const option = { label: '', hint: '', text: { off: '', on: '' }, files: [] };
        const answered = page.ask({ title: how, lead: '', options: [option], cancel: '', confirm: '' });
        act(view);
        view.said.fire({ type: 'answer', id: page.question!.id, confirm: true, choice: 0, checked: false });
        assert.equal(await answered, undefined, how);
      } finally {
        page.dispose();
      }
    }
  });
});

/** A webview view whose page the test plays. */
function fakeView() {
  const said = new vscode.EventEmitter<unknown>();
  const shown = new vscode.EventEmitter<void>();
  const closed = new vscode.EventEmitter<void>();
  return {
    said, shown, closed, visible: true, viewType: 'gongjubao.test', show: () => undefined,
    onDidChangeVisibility: shown.event, onDidDispose: closed.event,
    webview: { cspSource: 'test:', options: {}, html: '', onDidReceiveMessage: said.event, postMessage: async () => true },
  };
}
