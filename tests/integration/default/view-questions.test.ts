import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { Question, ToQuestion } from '../../../src/core/question';
import { rowContext } from '../../../src/core/tree-page';
import type { GitExecutor } from '../../../src/git/executor';
import { askEither, PageQuestions } from '../../../src/notify/question';
import type { TreeNode } from '../../../src/core/changes/tree';
import type { ChangesView } from '../../../src/views/changes';
import type { ChangesPage } from '../../../src/views/changes-page';
import { api as extension, dropBackupRefs, fileRows, git, gitWithEnv, hideChanges, remove, reset, root, waitFor, withWorkspaceSettings, write } from '../support/harness';

/**
 * IT-NTF-022 — the questions of the Changes view and its Stashes tab, over the page and in the popup.
 *
 * @covers REQ-NTF-021, REQ-SHV-005, REQ-SHV-011, REQ-CNF-036, REQ-CMT-053, REQ-CMT-081
 *
 * The real view is open, so each question goes to a real page; the answer is given as the page's message. Each outcome
 * is read from git and the disk. E2E-NTF-022 presses the keys in the page.
 */
const api = async () => {
  const { repositories, changesPage } = await extension();
  return { repositories, changesPage: changesPage as unknown as ChangesPage };
};

describe('IT-NTF-022 — the Changes view asks its other questions over its page', function () {
  this.timeout(60_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = window.showWarningMessage;
  /** VS Code's popups, each answered with `button`. */
  let popups: { text: string; detail?: string; buttons: string[] }[] = [];
  let button: string | undefined;

  beforeEach(async () => {
    await reset();
    popups = [];
    button = undefined;
    window.showWarningMessage = async (text: string, options?: { modal?: boolean; detail?: string }, ...buttons: string[]) => {
      popups.push({ text, ...(options?.detail === undefined ? {} : { detail: options.detail }), buttons });
      return button;
    };
  });
  afterEach(async () => {
    window.showWarningMessage = saved;
    await (await api()).changesPage.receive({ type: 'tab', tab: 'changes' });
    await hideChanges();
    git('stash', 'clear');
    await reset();
  });

  /** The view open on `tab`, after git changed outside. */
  async function show(tab: 'changes' | 'stashes'): Promise<void> {
    const { repositories, changesPage } = await api();
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.changes.focus');
    await waitFor(() => changesPage.canAsk || changesPage.stashes!.canAsk, 'the page to run');
    await changesPage.receive({ type: 'tab', tab });
  }
  /** Starts `command`, up to its question. */
  async function ask(command: string, ...args: unknown[]): Promise<{ done: Promise<unknown>; asked: ToQuestion }> {
    const { changesPage } = await api();
    const last = () => changesPage.question;
    const before = last();
    const done = Promise.resolve(vscode.commands.executeCommand(command, ...args));
    await waitFor(() => last() !== before || popups.length > 0, 'the question');
    assert.deepEqual(popups, [], 'no popup');
    return { done, asked: last()! };
  }
  const answer = async (asked: ToQuestion, more: Record<string, unknown> = {}) =>
    (await api()).changesPage.receive({ type: 'answer', id: asked.id, confirm: true, choice: 0, checked: false, ...more });
  /** What the question says, in the form of the popup's record. */
  const words = ({ question }: ToQuestion) => ({ text: question.title, detail: question.options[0]!.text.off, buttons: [question.confirm!, ...(question.more ?? [])] });

  describe('of the Stashes tab', () => {
    const subjects = () => git('stash', 'list', '--format=%gs').trim().split('\n').filter(Boolean).map((line) => line.replace(/^On \w+: /, ''));
    const row = async (label: string) => {
      const find = async () => (await api()).changesPage.stashes!.posted.at(-1)?.rows.find((each) => each.label === label);
      await waitFor(async () => (await find()) !== undefined, `the row ${label}`);
      const found = (await find())!;
      return rowContext(found.id, found.viewItem);
    };
    beforeEach(() => {
      for (const name of ['first', 'second']) {
        write('README.md', `${name}\n`);
        git('stash', 'push', '-q', '-m', name);
      }
    });

    for (const { command, left, expected } of [
      { command: 'gongjubao.dropStash', left: ['first'], expected: () => ({ text: `Drop Stash ${git('rev-parse', 'stash@{0}').slice(0, 12)}?`, detail: '"second". Its changes are kept nowhere else.', buttons: ['Drop Stash'] }) },
      { command: 'gongjubao.clearStashes', left: [], expected: () => ({ text: 'Clear All Stashes?', detail: '2 stashes. This cannot be undone.', buttons: ['Clear All Stashes'] }) },
    ]) {
      it(`${command} asks over the page, and in the popup with the same words when the view is hidden`, async () => {
        await show('stashes');
        const at = await row('second');
        const says = expected();
        const first = await ask(command, at);
        assert.deepEqual(words(first.asked), says);
        assert.equal(first.asked.question.safe, undefined, 'Cancel has the focus');
        await answer(first.asked, { confirm: false });
        await first.done;
        assert.deepEqual(subjects(), ['second', 'first'], 'Cancel changes nothing');

        await hideChanges();
        await vscode.commands.executeCommand(command, at);
        assert.deepEqual(popups.splice(0), [says]);
        assert.deepEqual(subjects(), ['second', 'first'], 'nor does the popup\'s');

        await show('stashes');
        const second = await ask(command, at);
        await answer(second.asked);
        await second.done;
        assert.deepEqual(subjects(), left);
        assert.deepEqual(popups, []);
      });
    }

    it('Apply File on a partly staged file asks over the page, and starts nothing when another file is partly staged since', async () => {
      const text = () => readFileSync(join(root(), 'README.md'), 'utf8');
      git('stash', 'clear');
      const start = text();
      write('more.txt', 'more\n');
      write('README.md', `${start}stashed\n`);
      git('stash', 'push', '-q', '--include-untracked', '-m', 'two files');
      write('README.md', `staged\n${start}`);
      git('add', '--', 'README.md');
      write('README.md', `later\nstaged\n${start}`);
      await show('stashes');
      const { changesPage } = await api();
      await row('two files');
      await changesPage.receive({ type: 'open', id: changesPage.stashes!.posted.at(-1)!.rows.find((each) => each.label === 'two files')!.id });
      await row('README.md');
      const ids = changesPage.stashes!.posted.at(-1)!.rows.filter((each) => ['README.md', 'more.txt'].includes(each.label)).map((each) => each.id);
      assert.equal(ids.length, 2);
      await changesPage.receive({ type: 'select', ids, focus: ids[0]! });
      const before = text();
      const first = await ask('gongjubao.applyStashedFiles', await row('README.md'));
      assert.equal(words(first.asked).text, 'Merge the stash into partly staged files?');
      write('more.txt', 'staged\n');
      git('add', '--', 'more.txt');
      write('more.txt', 'later\n');
      await answer(first.asked);
      await first.done;
      assert.equal(text(), before);
      assert.match(popups.splice(0).map((each) => each.text).join(), /was not started: the files or the repository changed while the question was open/);
      git('rm', '-q', '--force', '--', 'more.txt');

      const edited = await ask('gongjubao.applyStashedFiles', await row('README.md'));
      write('README.md', `${before}more\n`);
      await answer(edited.asked);
      await edited.done;
      assert.equal(text(), `${before}more\n`);
      assert.match(popups.splice(0).map((each) => each.text).join(), /changed while the question was open/);
      write('README.md', before);

      const second = await ask('gongjubao.applyStashedFiles', await row('README.md'));
      await answer(second.asked);
      await second.done;
      assert.equal(text(), `later\nstaged\n${start}stashed\n`);
    });

    it('takes the question off the page as a Cancel when the other tab opens, where the popup asks', async () => {
      await show('stashes');
      const at = await row('second');
      const { done, asked } = await ask('gongjubao.dropStash', at);
      await (await api()).changesPage.receive({ type: 'tab', tab: 'changes' });
      await done;
      await answer(asked);
      assert.deepEqual(subjects(), ['second', 'first']);
      button = 'Drop Stash';
      await vscode.commands.executeCommand('gongjubao.dropStash', at);
      assert.equal(popups.length, 1, 'the stashes do not show');
      assert.deepEqual(subjects(), ['first']);
    });
  });

  describe('of the Changes tab', () => {
    const pick = window.showQuickPick;
    /** Whether a cherry-pick is in progress. git answers, because its marker is a ref and not a file in a reftable repository. */
const picking = (): boolean => {
  try {
    git('rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD');
    return true;
  } catch {
    return false;
  }
};

const MEANWHILE = (action: string) => `${action} was not started: the files or the repository changed while the question was open. Nothing was changed.`;
    const rowAt = async (label: string) => {
      const { changesPage } = await api();
      const find = () => changesPage.posted.at(-1)?.rows.find((each) => each.label === label);
      await waitFor(() => find() !== undefined, `the row ${label}`);
      return rowContext(find()!.id, find()!.viewItem);
    };
    const text = (path: string) => readFileSync(join(root(), path), 'utf8');
    const unmerged = () => git('ls-files', '-u', '--', 'one.txt').trim() !== '';
    /** What the question says over the page, whole. */
    const page = ({ question }: ToQuestion) => ({ ...words({ question } as ToQuestion), safe: question.safe === true, list: question.options[0]!.files.map((each) => each.path) });
    const head = () => git('rev-parse', 'HEAD').trim();

    /** A cherry-pick that stopped at a conflict in one.txt. */
    function conflict(): void {
      const commit = (content: string) => { write('one.txt', content); git('add', '--', 'one.txt'); git('commit', '-q', '--no-gpg-sign', '-m', content.trim()); };
      commit('base\n');
      git('checkout', '-q', '-B', 'incoming');
      commit('theirs\n');
      git('checkout', '-q', 'main');
      commit('ours\n');
      assert.throws(() => git('cherry-pick', 'incoming'));
    }
    /** The commit message, over what git has now. */
    const say = async (subject: string) => {
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.openCommitMessage');
      const editor = vscode.window.activeTextEditor!;
      await editor.edit((edit) => edit.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), subject));
    };
    /** Skip or Abort from the list of the operation row. */
    const choose = async (action: string) => {
      window.showQuickPick = async (items: { action: string }[]) => items.find((item) => item.action === action);
      return ask('gongjubao.showOperationActions', root());
    };
    afterEach(() => {
      window.showQuickPick = pick;
      for (const args of [['rebase', '--abort'], ['merge', '--abort'], ['cherry-pick', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming']]) {
        try {
          git(...args);
        } catch {
          // Already in that state.
        }
      }
      dropBackupRefs();
    });

    it('Stage on a file with conflict markers: Open in Merge View has the focus; with the view hidden, the popup asks', async () => {
      conflict();
      await show('changes');
      const at = await rowAt('one.txt');
      const first = await ask('gongjubao.stage', at);
      assert.deepEqual(page(first.asked), {
        text: 'Stage it anyway?', detail: 'one.txt still has 1 conflict.', buttons: ['Open in Merge View', 'Stage Anyway'], safe: true, list: [],
      });
      await answer(first.asked, { confirm: false });
      await first.done;
      assert.ok(unmerged(), 'Cancel stages nothing');

      await hideChanges();
      await vscode.commands.executeCommand('gongjubao.stage', at);
      assert.deepEqual(popups.splice(0), [{ text: 'one.txt still has 1 conflict. Stage it anyway?', buttons: ['Stage Anyway', 'Open in Merge View'] }]);
      assert.ok(unmerged());

      await show('changes');
      const second = await ask('gongjubao.stage', at);
      await answer(second.asked, { more: 0 });
      await second.done;
      await waitFor(() => !unmerged(), 'Stage Anyway');
      assert.match(git('show', ':one.txt'), /^<<<<<<< /m);
    });

    it('Accept Theirs over a file changed after the conflict: the list names it; a file changed since the question stays', async () => {
      conflict();
      write('one.txt', 'by hand\n');
      await show('changes');
      const at = await rowAt('one.txt');
      const first = await ask('gongjubao.acceptTheirs', at);
      const { list, safe, text: title } = page(first.asked);
      assert.deepEqual({ list, safe, title }, { list: ['one.txt'], safe: false, title: 'Replace the changes made after the conflict?' });
      git('add', '--', 'one.txt');
      await answer(first.asked);
      await first.done;
      assert.equal(text('one.txt'), 'by hand\n', 'resolved in a terminal while the question was open');
      assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Accept Theirs')]);

      git('cherry-pick', '--abort');
      assert.throws(() => git('cherry-pick', 'incoming'));
      write('one.txt', 'by hand\n');
      await show('changes');
      const edited = await ask('gongjubao.acceptTheirs', await rowAt('one.txt'));
      write('one.txt', 'by hand, and more\n');
      await answer(edited.asked);
      await edited.done;
      assert.equal(text('one.txt'), 'by hand, and more\n', 'edited while the question was open');
      assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Accept Theirs')]);

      git('cherry-pick', '--abort');
      assert.throws(() => git('cherry-pick', 'incoming'));
      write('one.txt', 'by hand\n');
      await show('changes');
      const second = await ask('gongjubao.acceptTheirs', await rowAt('one.txt'));
      await answer(second.asked);
      await second.done;
      assert.equal(text('one.txt'), 'theirs\n');
    });

    it('Abort of the operation row; Abort from the status bar asks in the popup', async () => {
      conflict();
      await show('changes');
      const { changesPage } = await api();
      await waitFor(() => changesPage.posted.at(-1)?.rows[0]?.viewItem === 'operation', 'the operation row');
      const row = changesPage.posted.at(-1)!.rows[0]!;
      const first = await ask('gongjubao.abortOperation', rowContext(row.id, row.viewItem));
      const said = page(first.asked);
      assert.equal(said.text, 'Abort Cherry-Pick?');
      assert.match(said.detail, /^Abort Cherry-Pick will discard the changes to 1 file: one\.txt\./);
      write('two.txt', 'new\n');
      git('add', '--', 'two.txt');
      await answer(first.asked);
      await first.done;
      assert.ok(picking(), 'a file that the question did not name was staged meanwhile');
      assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Abort Cherry-Pick')]);
      git('rm', '-q', '--force', '--', 'two.txt');

      const edited = await ask('gongjubao.abortOperation', rowContext(row.id, row.viewItem));
      write('one.txt', 'resolved by hand\n');
      await answer(edited.asked);
      await edited.done;
      assert.equal(text('one.txt'), 'resolved by hand\n', 'edited while the question was open');
      assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Abort Cherry-Pick')]);

      window.showQuickPick = async (items: { action: string }[]) => items.find((item) => item.action === 'abort');
      await vscode.commands.executeCommand('gongjubao.showOperationActions');
      assert.deepEqual(popups.splice(0).map((each) => each.buttons), [['Abort Cherry-Pick']], 'from the status bar, with the view open');
      assert.ok(picking());

      const second = await ask('gongjubao.abortOperation', rowContext(row.id, row.viewItem));
      await answer(second.asked);
      await second.done;
      assert.equal(picking(), false);
      assert.equal(text('one.txt'), 'ours\n');
    });

    it('Delete lists the files, and deletes none when one was staged while the question was open', async () => {
      write('a.new', 'a\n');
      write('b.new', 'b\n');
      await show('changes');
      const { changesPage } = await api();
      await rowAt('b.new');
      const ids = changesPage.posted.at(-1)!.rows.filter((each) => each.label.endsWith('.new')).map((each) => each.id);
      await changesPage.receive({ type: 'select', ids, focus: ids[0]! });
      const { done, asked } = await ask('gongjubao.deleteUntracked', await rowAt('a.new'));
      const said = page(asked);
      assert.deepEqual([said.text, said.list, said.buttons, said.safe], ['Are you sure you want to delete the following 2 files?', ['a.new', 'b.new'], ['Move to Trash'], false]);
      git('add', '--', 'b.new');
      await answer(asked);
      await done;
      assert.ok(existsSync(join(root(), 'a.new')) && existsSync(join(root(), 'b.new')));
      assert.deepEqual(popups.map((each) => each.text), [MEANWHILE('Delete')]);
    });

    it('Commit on a detached HEAD, and nothing when the index changed since', async () => {
      git('checkout', '-q', '--detach');
      try {
        write('one.txt', 'one\n');
        git('add', '--', 'one.txt');
        await say('on no branch');
        const before = head();
        await show('changes');
        const first = await ask('gongjubao.commit');
        assert.deepEqual(page(first.asked), {
          text: 'Commit anyway?', detail: 'HEAD is detached, so this commit will not update any branch and is easily lost.', buttons: ['Commit'], safe: false, list: [],
        });
        write('one.txt', 'another\n');
        git('add', '--', 'one.txt');
        await answer(first.asked);
        await first.done;
        assert.equal(head(), before, 'the index changed while the question was open');
        assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Commit')]);

        const second = await ask('gongjubao.commit');
        await answer(second.asked);
        await second.done;
        assert.notEqual(head(), before);
        assert.equal(git('log', '-1', '--format=%s').trim(), 'on no branch');
      } finally {
        git('checkout', '-q', '--force', 'main');
      }
    });

    it('Skip drops only the commit it asked about: none when the rebase went on to the next conflict in the same file', async () => {
      const commit = (content: string) => { write('one.txt', content); git('add', '--', 'one.txt'); git('commit', '-q', '--no-gpg-sign', '-m', content.trim()); };
      commit('base\n');
      git('checkout', '-q', '-B', 'incoming');
      commit('first\n');
      commit('second\n');
      git('checkout', '-q', 'main');
      commit('ours\n');
      git('checkout', '-q', 'incoming');
      assert.throws(() => git('rebase', 'main'));
      await show('changes');
      const first = await choose('skip');
      assert.equal(page(first.asked).text, 'Skip Commit?');
      write('one.txt', 'both\n');
      git('add', '--', 'one.txt');
      assert.throws(() => gitWithEnv({ GIT_EDITOR: 'true' }, '-c', 'commit.gpgSign=false', 'rebase', '--continue'));
      const stopped = git('rev-parse', 'REBASE_HEAD').trim();
      assert.equal(git('log', '-1', '--format=%s', stopped).trim(), 'second', 'the control: the rebase stopped at the second commit, in the same file');
      assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'one.txt');
      await answer(first.asked);
      await first.done;
      assert.ok(existsSync(join(root(), '.git/rebase-merge')), 'the second commit was not asked about');
      assert.equal(git('rev-parse', 'REBASE_HEAD').trim(), stopped);
      assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Skip Commit')]);

      const second = await choose('skip');
      await answer(second.asked);
      await second.done;
      assert.deepEqual(popups.map((each) => each.text), []);
      assert.equal(existsSync(join(root(), '.git/rebase-merge')), false, git('status'));
      assert.equal(git('log', '-1', '--format=%s').trim(), 'first', 'the second commit was skipped');
    });

    it('Abort names the copies of the files first, then the commits that it undoes', async () => {
      const commit = (path: string, content: string) => { write(path, content); git('add', '--', path); git('commit', '-q', '--no-gpg-sign', '-m', `${path} ${content.trim()}`); };
      commit('one.txt', 'base\n');
      git('checkout', '-q', '-B', 'incoming');
      commit('two.txt', 'two\n');
      commit('one.txt', 'theirs\n');
      git('checkout', '-q', 'main');
      commit('one.txt', 'ours\n');
      assert.throws(() => git('-c', 'commit.gpgSign=false', 'cherry-pick', 'incoming~1', 'incoming'));
      await show('changes');
      const { asked, done } = await choose('abort');
      const said = page(asked);
      assert.match(said.detail, /the GongJuBao log names it\.\n\nThese commits are undone:$/);
      assert.equal(said.list.length, 1);
      assert.match(said.list[0]!, / two\.txt two$/);
      await answer(asked, { confirm: false });
      await done;
    });

    for (const [command, kept] of [['gongjubao.keepModified', true], ['gongjubao.keepDeleted', false]] as const) {
      it(`${command} asks before it replaces a file that was changed after the conflict`, async () => {
        const commit = (subject: string) => { git('add', '-A', '--', 'one.txt'); git('commit', '-q', '--no-gpg-sign', '-m', subject); };
        write('one.txt', 'base\n');
        commit('base');
        git('checkout', '-q', '-B', 'incoming');
        remove('one.txt');
        commit('gone');
        git('checkout', '-q', 'main');
        write('one.txt', 'ours\n');
        commit('ours');
        assert.throws(() => git('cherry-pick', 'incoming'));
        write('one.txt', 'by hand\n');
        await show('changes');
        const at = await rowAt('one.txt');
        const first = await ask(command, at);
        assert.deepEqual(page(first.asked).list, ['one.txt']);
        await answer(first.asked, { confirm: false });
        await first.done;
        assert.equal(text('one.txt'), 'by hand\n');
        const second = await ask(command, at);
        await answer(second.asked);
        await second.done;
        assert.equal(existsSync(join(root(), 'one.txt')), kept);
        if (kept) assert.equal(text('one.txt'), 'ours\n');
      });
    }

    it('Delete deletes nothing when a file was edited while the question was open, and says "it" of one file', async () => {
      write('a.new', 'a\n');
      await show('changes');
      const { done, asked } = await ask('gongjubao.deleteUntracked', await rowAt('a.new'));
      assert.equal(page(asked).detail, 'You can restore it from the Trash.');
      write('a.new', 'a\nand more\n');
      await answer(asked);
      await done;
      assert.equal(text('a.new'), 'a\nand more\n');
      assert.deepEqual(popups.map((each) => each.text), [MEANWHILE('Delete')]);
    });

    it('a click that stages one file and unstages another does neither when the question of the first is refused', async () => {
      conflict();
      write('two.txt', 'new\n');
      git('add', '--', 'two.txt');
      await show('changes');
      await rowAt('two.txt');
      const { changes } = await extension();
      const node = (path: string) => fileRows(changes).find((each) => each.path === path) as unknown as TreeNode;
      const { changesPage } = await api();
      const done = (changes as unknown as ChangesView).onDidChangeCheckbox([
        [node('one.txt'), vscode.TreeItemCheckboxState.Checked], [node('two.txt'), vscode.TreeItemCheckboxState.Unchecked],
      ], changesPage);
      await waitFor(() => changesPage.question?.question.title === 'Stage it anyway?', 'the question');
      write('one.txt', `${text('one.txt')}by hand\n`);
      await answer(changesPage.question!, { more: 0 });
      await done;
      assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Stage')]);
      assert.ok(unmerged());
      assert.equal(git('diff', '--cached', '--name-only', '--', 'two.txt').trim(), 'two.txt', 'nothing was changed');
    });

    it('the popup has each name of its list on one line', async () => {
      await askEither(undefined, { message: 'Delete?', list: ['a\nb.txt', 'c.txt'], detail: 'Gone.', buttons: ['Delete'], repository: null });
      assert.deepEqual(popups.splice(0).map((each) => each.detail), ['a b.txt\nc.txt\n\nGone.']);
    });

    it('a long list is cut, and the text says that the action is for all of it', async () => {
      const asked: Question[] = [];
      const over = new PageQuestions({ visible: () => true, focus: () => undefined, post: (message) => {
        if (message.type !== 'question') return;
        asked.push(message.question);
        queueMicrotask(() => over.answer({ type: 'answer', id: message.id, confirm: false, choice: 0, checked: false }));
      } });
      over.ready();
      const list = (count: number) => Array.from({ length: count }, (_, at) => `${at}.txt`);
      await askEither(over, { message: 'Delete?', list: list(500), detail: 'Gone.', buttons: ['Delete'], repository: null });
      await askEither(over, { message: 'Delete?', list: list(1234), detail: 'Gone.', buttons: ['Delete'], repository: null });
      const said = asked.map(({ options }) => [options[0]!.files.length, options[0]!.text.off]);
      assert.deepEqual(said, [[500, 'Gone.'], [500, 'Gone.\n\nThe list shows the first 500 of 1234. The action is for all 1234.']]);

      // A choice and the check box, as Rollback has them: together at most 500, and each text gives its own number.
      const files = (count: number) => list(count).map((path) => ({ path }));
      asked.length = 0;
      await over.ask({
        title: 'Roll back?', lead: '', options: [499, 700].map((count) => ({ label: '', hint: '', text: { off: 'off', on: 'on' }, files: files(count) })),
        check: { labels: ['Also', 'Also'], files: [files(3), files(3)] }, cancel: 'Cancel', confirm: 'Rollback',
      });
      const [{ options, check }] = asked as [Question];
      assert.deepEqual(options.map((each) => [each.files.length, each.text.off, each.text.on]), [
        [499, 'off', 'on\n\nThe list shows the first 500 of 502. The action is for all 502.'],
        [500, 'off\n\nThe list shows the first 500 of 700. The action is for all 700.', 'on\n\nThe list shows the first 500 of 703. The action is for all 703.'],
      ]);
      assert.deepEqual(check!.files.map((each) => each.length), [1, 0]);
    });

    it('Delete of a file with a long name cuts it in the title and has it whole in the list', async () => {
      const name = `${'a-long-name-'.repeat(16)}end.new`;
      write(name, 'a\n');
      await show('changes');
      const { done, asked } = await ask('gongjubao.deleteUntracked', await rowAt(name));
      const said = page(asked);
      assert.match(said.text, /^Are you sure you want to delete 'a-long-name-.*….*end\.new'\?$/);
      assert.ok(said.text.length < 130, said.text);
      assert.deepEqual([said.list, said.detail], [[name], 'You can restore it from the Trash.']);
      await answer(asked, { confirm: false });
      await done;
      assert.ok(existsSync(join(root(), name)));
    });

    it('Abort does nothing when a command of ours that was still queued at the answer changed the operation', async () => {
      conflict();
      await show('changes');
      const { changesPage, repositories } = await api();
      await waitFor(() => changesPage.posted.at(-1)?.rows[0]?.viewItem === 'operation', 'the operation row');
      const row = changesPage.posted.at(-1)!.rows[0]!;
      const { asked, done } = await ask('gongjubao.abortOperation', rowContext(row.id, row.viewItem));
      const executor = repositories.git as unknown as GitExecutor;
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      // Holds the queue of the repository, as a slow command does: reads go on beside it, and the abort waits behind it.
      const slow = executor.runPlanned(root(), 'slow', async () => {
        await held;
        write('two.txt', 'staged by the slow command\n');
        git('add', '--', 'two.txt');
        return { exitCode: 0, commandLine: '', stderr: '', cancelled: false, durationMs: 0 };
      });
      await answer(asked);
      const queued = () => ((executor.diagnostics() as { queued: Record<string, unknown[]> }).queued[root()] ?? []).length;
      await waitFor(() => queued() > 1, 'the abort to wait');
      release();
      await slow;
      await done;
      assert.ok(picking(), 'the question did not name two.txt');
      assert.equal(git('diff', '--cached', '--name-only', '--', 'two.txt').trim(), 'two.txt');
      assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Abort Cherry-Pick')]);
      git('rm', '-q', '--force', '--', 'two.txt');
    });

    it('Stage from the Explorer says what is true when it stages nothing, and leaves the conflicts of a folder', async () => {
      const information = window.showInformationMessage;
      const told: string[] = [];
      window.showInformationMessage = async (text: string) => { told.push(text); return undefined; };
      const { repositories } = await api();
      const hidden = join(root(), '.git/info/gongjubao-hidden');
      const stage = async (path: string) => {
        const uri = vscode.Uri.file(join(root(), path));
        await vscode.commands.executeCommand('gongjubao.stage', uri, [uri]);
        return told.splice(0);
      };
      try {
        // A conflict with no markers: deleted here, changed there.
        const commit = (subject: string) => { git('add', '-A', '--', 'dir'); git('commit', '-q', '--no-gpg-sign', '-m', subject); };
        write('dir/gone.txt', 'base\n');
        commit('base');
        git('checkout', '-q', '-B', 'incoming');
        write('dir/gone.txt', 'theirs\n');
        commit('theirs');
        git('checkout', '-q', 'main');
        remove('dir/gone.txt');
        commit('gone');
        assert.throws(() => git('cherry-pick', 'incoming'));
        write('dir/hidden.txt', 'new\n');
        writeFileSync(hidden, 'dir/hidden.txt\n');
        await repositories.rescan();
        const conflicted = () => git('ls-files', '-u', '--', 'dir').trim() !== '';
        assert.deepEqual(await stage('dir'), ['Nothing was staged: dir has only files with a conflict. Resolve each of them, or stage it by itself.']);
        assert.ok(conflicted(), 'a folder resolves no conflict');
        assert.deepEqual(await stage('dir/hidden.txt'), ['Nothing was staged: the changes in hidden.txt are hidden from the Changes view.']);
        assert.deepEqual(await stage('README.md'), ['There is nothing to stage: no unstaged changes in README.md.']);
        assert.deepEqual(await stage('dir/gone.txt'), []);
        assert.equal(conflicted(), false, 'the file itself is staged, as its row stages it');
      } finally {
        window.showInformationMessage = information;
        rmSync(hidden, { force: true });
        await repositories.rescan();
      }
    });

    it('Commit in a merge makes no commit when the merge ended while the question was open', async () => {
      conflict();
      git('cherry-pick', '--abort');
      assert.throws(() => git('merge', 'incoming'));
      write('one.txt', 'both\n');
      git('add', '--', 'one.txt');
      await say('merged');
      const before = head();
      await show('changes');
      const first = await ask('gongjubao.commit');
      assert.equal(page(first.asked).detail, 'A merge is in progress, so this commit becomes part of it.');
      git('merge', '--quit');
      await answer(first.asked);
      await first.done;
      assert.equal(head(), before, 'it would have one parent');
      assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Commit')]);
    });

    it('Commit amends nothing when the commit was pushed while the question was open', async () => {
      write('aux.txt', 'one\n');
      git('add', '--', 'aux.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'not pushed');
      const tracked = git('rev-parse', 'refs/remotes/origin/main').trim();
      write('aux.txt', 'two\n');
      git('add', '--', 'aux.txt');
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.toggleAmend');
      // The warning of Amend itself: main is a protected branch.
      popups = [];
      try {
        await say('amended');
        const before = head();
        await show('changes');
        const first = await ask('gongjubao.commit');
        // What a push leaves here.
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        await answer(first.asked);
        await first.done;
        assert.equal(head(), before);
        assert.deepEqual(popups.splice(0).map((each) => each.text), [MEANWHILE('Commit')]);
      } finally {
        git('update-ref', 'refs/remotes/origin/main', tracked);
        await vscode.commands.executeCommand('gongjubao.stopAmending');
      }
    });

    for (const { guard, file, content, config, setting, buttons, says } of [
      { guard: 'CRLF', file: 'crlf.txt', content: 'one\r\n', config: 'input', setting: {}, buttons: ['Fix and Commit', 'Commit As Is'], says: /^1 staged file uses CRLF line separators, .*: crlf\.txt\.$/ },
      { guard: 'large file', file: 'big.bin', content: 'x'.repeat(1_200_000), config: 'false', setting: { 'gongjubao.warnAboutLargeFilesMb': 1 }, buttons: ['Commit'], says: /^Committing large file: big\.bin \(/ },
      { guard: 'file name', file: 'aux.txt', content: 'one\n', config: 'false', setting: {}, buttons: ['Commit'], says: /^1 staged file has a name that may cause problems on other systems: aux\.txt/ },
    ]) {
      it(`the ${guard} check of a commit: Cancel commits nothing, the first button commits`, async () => {
        git('config', 'core.autocrlf', 'false');
        write(file, content);
        git('add', '--', file);
        git('config', 'core.autocrlf', config);
        try {
          await withWorkspaceSettings(setting, async () => {
            await say(guard);
            const before = head();
            await show('changes');
            const first = await ask('gongjubao.commit');
            const said = page(first.asked);
            assert.deepEqual([said.text, said.buttons, said.safe], ['Commit anyway?', buttons, false]);
            assert.match(said.detail, says);
            await answer(first.asked, { confirm: false });
            await first.done;
            assert.equal(head(), before);
            const second = await ask('gongjubao.commit');
            await answer(second.asked);
            await second.done;
            assert.equal(git('rev-parse', 'HEAD~1').trim(), before);
            assert.equal(git('show', `HEAD:${file}`), content.replace('\r', ''));
          });
        } finally {
          git('config', '--unset', 'core.autocrlf');
        }
      });
    }

    it('Stage from the Explorer stages the file or the folder, and asks in the popup for conflict markers', async () => {
      conflict();
      write('dir/new.txt', 'new\n');
      write('dir/other.txt', 'other\n');
      await show('changes');
      await rowAt('new.txt');
      const uri = (path: string) => vscode.Uri.file(join(root(), path));
      const staged = () => git('diff', '--cached', '--name-only', '--diff-filter=A').trim().split('\n').filter(Boolean);
      await vscode.commands.executeCommand('gongjubao.stage', uri('dir/new.txt'), [uri('dir/new.txt')]);
      assert.deepEqual(staged(), ['dir/new.txt']);
      await vscode.commands.executeCommand('gongjubao.stage', uri('dir'), [uri('dir')]);
      assert.deepEqual(staged(), ['dir/new.txt', 'dir/other.txt']);
      await vscode.commands.executeCommand('gongjubao.stage', uri('one.txt'), [uri('one.txt')]);
      assert.deepEqual(popups.splice(0).map((each) => each.text), ['one.txt still has 1 conflict. Stage it anyway?']);
      assert.ok(unmerged());
    });
  });
});
