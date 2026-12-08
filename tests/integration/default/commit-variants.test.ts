import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { chmodSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, write, git, root, waitFor, quiesce, fileRows } from '../support/harness';

/**
 * Stashing, and the three commits that are not the ordinary one.
 *
 * @covers REQ-SHV-002, REQ-TST-054
 *
 * All four of these resolved quietly when the probe invoked them on a clean repository, which
 * is why each case here builds the state that makes the command mean something and then reads
 * the answer out of git rather than out of a view.
 */
describe('IT-SHV-002 — stashing without being asked anything', function () {
  this.timeout(120_000);

  beforeEach(async () => reset());

  const stashes = (): string[] =>
    git('stash', 'list').trim().split('\n').filter(Boolean);

  it('stashes the working tree and leaves it clean', async () => {
    const extension = await api();
    write('stashed.txt', 'edited\n');
    git('add', '-A');
    await waitFor(() => fileRows(extension.changes).length > 0, 'the change');
    assert.deepEqual(stashes(), [], 'the control: nothing is stashed yet');

    // `stashSilently` is the one that asks nothing — `stashChanges` opens a message prompt,
    // which a headless run cannot answer. Both go through the same code below the prompt.
    await vscode.commands.executeCommand('gongjubao.stashSilently');
    await waitFor(() => stashes().length === 1, 'the stash to exist');

    // Out of git, not out of the tree: a view that had merely stopped listing the file would
    // look identical and would have lost the user's work.
    assert.equal(git('status', '--porcelain').trim(), '');
    assert.equal(git('stash', 'show', '--name-only', 'stash@{0}').trim(), 'stashed.txt');
    // "using an auto-generated message": git's own `WIP on <branch>` would mean none was given.
    const listed = git('stash', 'list', '--format=%s').trim();
    assert.doesNotMatch(listed, /^WIP on /, `the stash has a message of its own: ${listed}`);
    assert.notEqual(listed, '', 'and it is listed');
  });
});

/** @covers REQ-CMT-045, REQ-CMT-051, REQ-CMT-057, REQ-TST-054 */
describe('IT-CMT-051 — the commits that are not the ordinary one', function () {
  this.timeout(120_000);

  beforeEach(async () => reset());

  const head = (): string => git('rev-parse', 'HEAD').trim();
  const subject = (rev = 'HEAD'): string => git('log', '-1', '--format=%s', rev).trim();

  /**
   * `afterWrites`: the test wrote to the repository since reset(), so the refresh those writes set
   * off is waited out. Without writes there is none to wait for: reset() already waited for its own
   * (t2fast; afterWatcherRefresh in the harness).
   */
  const withMessage = async (text: string, afterWrites = false): Promise<void> => {
    const extension = await api();
    await extension.repositories.rescan();
    if (afterWrites) await quiesce(extension.repositories);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the commit message editor did not open');
    await editor.edit((builder) => {
      builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), text);
    });
    await editor.document.save();
  };

  /** Run Commit with the error message captured, and return what the user was told. */
  const commitTold = async (): Promise<string[]> => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showErrorMessage;
    const told: string[] = [];
    window.showErrorMessage = async (text: string) => {
      told.push(text);
      return undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
    } finally {
      window.showErrorMessage = saved;
    }
    return told;
  };

  it('refuses an ordinary commit with nothing staged, and says why (REQ-CMT-051)', async () => {
    // The requirement's acceptance: an empty commit is refused unless asked for. The guard
    // that says so had no caller; the commit flow carried its own copy.
    const before = head();
    await withMessage('nothing staged here');
    const told = await commitTold();
    assert.deepEqual(told, ['Nothing is staged, so there is nothing to commit. Stage a change, or choose Commit Empty.']);
    assert.equal(head(), before, 'nothing was committed');
  });

  it('asks for the message before anything else is wrong (REQ-CMT-058\'s order)', async () => {
    // Nothing staged *and* no message: the guards run trust, then message, then contents, so
    // the user is told what to fix first rather than the last thing checked.
    await withMessage('');
    const told = await commitTold();
    assert.deepEqual(told, ['A commit message is required.']);
  });

  it('commits nothing at all, on request', async () => {
    // REQ-CMT-051. An empty commit is refused by git unless asked for, so this is the one
    // command whose whole content is a flag — and the control is that the tree is unchanged.
    const before = head();
    await withMessage('an empty commit\n');
    await vscode.commands.executeCommand('gongjubao.commitEmpty');
    await waitFor(() => head() !== before, 'a new commit', 30_000);

    assert.equal(subject(), 'an empty commit');
    // The same tree as its parent is what "empty" means, and it is what distinguishes this
    // from a commit that happened to pick something up.
    assert.equal(git('rev-parse', 'HEAD^{tree}').trim(), git('rev-parse', 'HEAD~1^{tree}').trim());
  });

  /**
   * Amend on, the message set in the box, Commit run; what the user was told. Amend is
   * turned off again when the commit left it on (a refused one does), so no later case amends.
   */
  const amendTold = async (text: string): Promise<string[]> => {
    type View = { receive(message: unknown): Promise<void>; posted: { type: string; amend?: boolean }[] };
    const view = ((await api()) as unknown as { messageView: View }).messageView;
    const amending = async (): Promise<boolean | undefined> => {
      view.posted.length = 0;
      await view.receive({ type: 'ready' });
      return [...view.posted].reverse().find((each) => each.type === 'state')?.amend;
    };
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.toggleAmend');
    assert.equal(await amending(), true, 'the control: Amend is on');
    await view.receive({ type: 'edit', text });
    try {
      return await commitTold();
    } finally {
      if (await amending()) await vscode.commands.executeCommand('gongjubao.toggleAmend');
    }
  };

  // Amend a commit of the case's own, never reset()'s seed: amending the root commit makes a new root,
  // reset() goes back to that from then on, and main no longer matches the scratch remote (IT-BRN-031
  // and IT-APL-002 failed after these cases in the gate on f236f603).
  const seed = (): string => git('rev-list', '--max-parents=0', 'HEAD').trim();

  it('amends with nothing staged, changing only the message', async () => {
    const root = seed();
    write('reworded.txt', 'committed by the case\n');
    git('add', 'reworded.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'to be reworded');
    const before = head();
    const tree = git('rev-parse', 'HEAD^{tree}').trim();
    const told = await amendTold('only the message, reworded\n');
    assert.deepEqual(told, [], 'the amend was refused');
    await waitFor(() => subject() === 'only the message, reworded', 'the amended message', 30_000);
    assert.notEqual(head(), before);
    assert.equal(git('rev-parse', 'HEAD^{tree}').trim(), tree, 'the tree changed');
    assert.equal(seed(), root, 'the seed was amended');
  });

  it('amends a commit whose change the staged one undoes, leaving it empty (#130, owner A)', async () => {
    write('undone.txt', 'added by the commit amended\n');
    git('add', 'undone.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'adds undone.txt');
    const parent = git('rev-parse', 'HEAD~1').trim();
    git('rm', '-q', 'undone.txt');
    const told = await amendTold('adds nothing now\n');
    assert.deepEqual(told, [], `git refused the amend: ${JSON.stringify(told)}`);
    await waitFor(() => subject() === 'adds nothing now', 'the amended commit', 30_000);
    assert.equal(git('rev-parse', 'HEAD~1').trim(), parent, 'amended, not committed on top');
    assert.equal(git('rev-parse', 'HEAD^{tree}').trim(), git('rev-parse', 'HEAD~1^{tree}').trim(), 'the commit is empty');
    assert.equal(git('rev-list', '--max-parents=0', 'HEAD').trim(), git('rev-list', '--max-parents=0', parent).trim(), 'the seed was amended');
  });

  it('commits past a hook that would have refused it', async () => {
    // REQ-CMT-057. A hook that exits non-zero stops an ordinary commit, so the assertion is
    // that this one gets through — and the control is that the *same* commit fails without
    // the flag, or the test would pass against a hook that was never installed.
    const hook = join(root(), '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    chmodSync(hook, 0o755);
    try {
      write('hooked.txt', 'edited\n');
      git('add', '-A');
      const before = head();

      let refused = false;
      try {
        git('commit', '-m', 'should be refused');
      } catch {
        refused = true;
      }
      assert.ok(refused, 'the control: the hook must reject an ordinary commit');
      assert.equal(head(), before);

      await withMessage('past the hook\n', true);
      await vscode.commands.executeCommand('gongjubao.commitNoVerify');
      await waitFor(() => head() !== before, 'the commit to land', 30_000);
      assert.equal(subject(), 'past the hook');
    } finally {
      rmSync(hook, { force: true });
    }
  });
});
