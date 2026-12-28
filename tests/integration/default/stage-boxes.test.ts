import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { lineChunks } from '../../../src/core/diff/align';
import { stagedIndex } from '../../../src/core/diff/stage-boxes';
import { splitLines } from '../../../src/core/diff/three-way-view';
import { joinLines } from '../../../src/core/diff/two-way';
import { api, git, reset, root, rowsFor, waitFor, withGatedGit, withSideBySideStyle, write, dropBackupRefs } from '../support/harness';

/**
 * IT-DIF-103 — staging by checkbox, the host's half.
 *
 * @covers REQ-DIF-103
 *
 * The page computes the index text from its boxes (UT-DIF-103) and E2E-DIF-103 clicks them; this
 * plays the page's messages against the real host: Show Diff opens HEAD ↔ working tree with the
 * boxes' data, nothing is written while a choice is pending, and focus loss, the tab going to the
 * back, and closing write it. Show Diff in New Window, Show Diff for This Change and a staged row's click open the
 * same view; Compare with Staged Version keeps Staged ↔ Local and its arrows. Another
 * file opens while the boxes' write is held in a gated git, and the old file's late refresh does not reach the new tab.
 * The same file shown again while its write is held waits for it, so the next box ticked
 * is written over the index that write left and both blocks stay staged.
 */
describe('IT-DIF-103 — staging by checkbox, the host\'s half', function () {
  this.timeout(60_000);

  const file = (name: string) => vscode.Uri.file(join(root(), name));
  const sideBySideTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.sideBySideDiff'));
  const indexOf = (name: string) => git('show', `:${name}`);

  beforeEach(async () => {
    await reset();
    write('s.txt', 'one\ntwo\nthree\n');
    git('add', 's.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'stage boxes');
    write('s.txt', 'one\nTWO\nthree\nfour\n');
  });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    dropBackupRefs();
    await reset();
  });

  it('opens HEAD on the left, the working tree on the right, and nothing is staged by opening', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showDiff', file('s.txt'));
      await waitFor(() => extension.sideBySide.texts.length === 2, 'the side-by-side view');
      assert.deepEqual(extension.sideBySide.texts, ['one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n']);
      await waitFor(() => sideBySideTabs()[0]?.label === 's.txt (HEAD ↔ Local)', `the label: ${String(sideBySideTabs()[0]?.label)}`);
    });
    assert.equal(indexOf('s.txt'), 'one\ntwo\nthree\n');
  });

  it('writes the boxes\' text on focus loss, and not before', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showDiff', file('s.txt'));
      await waitFor(() => extension.sideBySide.texts.length === 2, 'the side-by-side view');
      await extension.sideBySide.receive({ kind: 'stagePending', text: 'one\nTWO\nthree\n', remove: false });
      assert.equal(indexOf('s.txt'), 'one\ntwo\nthree\n', 'a pending choice is not staged');
      await extension.sideBySide.receive({ kind: 'stageNow' });
      assert.equal(indexOf('s.txt'), 'one\nTWO\nthree\n');
      // HEAD is not changed by staging.
      assert.equal(git('show', 'HEAD:s.txt'), 'one\ntwo\nthree\n');
    });
  });

  it('says so in an error notification when the write fails on focus loss, and stages nothing', async () => {
    // A failed stage must reach the user, not only the page's live region.
    const extension = await api();
    const window = vscode.window as unknown as Record<string, unknown>;
    const error = window.showErrorMessage;
    const said: string[] = [];
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    // Another git holding the index: update-index cannot take the lock.
    const lock = join(root(), '.git', 'index.lock');
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.showDiff', file('s.txt'));
        await waitFor(() => extension.sideBySide.texts.length === 2, 'the side-by-side view');
        await extension.sideBySide.receive({ kind: 'stagePending', text: 'one\nTWO\nthree\n', remove: false });
        write('.git/index.lock', '');
        await extension.sideBySide.receive({ kind: 'stageNow' });
      });
    } finally {
      window.showErrorMessage = error;
      rmSync(lock, { force: true });
    }
    assert.equal(said.length, 1, `one error: ${JSON.stringify(said)}`);
    // git's cause, its fatal line naming the lock, not the advice after it (failureReason).
    assert.match(said[0] ?? '', /^Could not stage s\.txt: Unable to create '.*index\.lock': File exists\.$/);
    assert.equal(indexOf('s.txt'), 'one\ntwo\nthree\n', 'nothing staged');
  });

  it('writes what is pending when the tab closes', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showDiff', file('s.txt'));
      await waitFor(() => extension.sideBySide.texts.length === 2, 'the side-by-side view');
      await extension.sideBySide.receive({ kind: 'stagePending', text: 'one\ntwo\nthree\nfour\n', remove: false });
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await waitFor(() => indexOf('s.txt') === 'one\ntwo\nthree\nfour\n', 'closing to stage the pending choice');
    });
  });

  it('forgets a choice the page took back, and removes a new file\'s entry when nothing of it is left', async () => {
    const extension = await api();
    write('new.txt', 'fresh\n');
    git('add', 'new.txt');
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showDiff', file('s.txt'));
      await waitFor(() => extension.sideBySide.texts.length === 2, 'the side-by-side view');
      await extension.sideBySide.receive({ kind: 'stagePending', text: 'one\nTWO\nthree\n', remove: false });
      await extension.sideBySide.receive({ kind: 'stagePending', text: null, remove: false });
      await extension.sideBySide.receive({ kind: 'stageNow' });
      assert.equal(indexOf('s.txt'), 'one\ntwo\nthree\n', 'nothing pending, nothing written');

      await vscode.commands.executeCommand('gongjubao.showDiff', file('new.txt'));
      await waitFor(() => extension.sideBySide.texts[1] === 'fresh\n', 'the new file');
      await extension.sideBySide.receive({ kind: 'stagePending', text: '', remove: true });
      await extension.sideBySide.receive({ kind: 'stageNow' });
      assert.equal(git('ls-files', '--', 'new.txt').trim(), '', 'unstaging all of a new file removes its entry');
    });
  });

  // Every diff opened from the Changes view is the staging view.
  it('opens Show Diff in New Window as the checkbox view, in a new group', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showDiffInNewWindow', file('s.txt'));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side view');
      await waitFor(() => sideBySideTabs()[0]?.label === 's.txt (HEAD ↔ Local)', `the label: ${sideBySideTabs()[0]?.label}`);
      assert.equal(vscode.window.tabGroups.all.length, 2, 'split first');
      assert.deepEqual(extension.sideBySide.texts, ['one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n']);
      // The control for the stage flag: a stage message is refused on a comparison without boxes (Compare with
      // Staged Version keeps the arrows), and written here.
      await extension.sideBySide.receive({ kind: 'stagePending', text: 'one\nTWO\nthree\n', remove: false });
      await extension.sideBySide.receive({ kind: 'stageNow' });
      assert.equal(indexOf('s.txt'), 'one\nTWO\nthree\n', 'the boxes stage');
    });
  });

  it('opens Show Diff for This Change as the checkbox view, at the change under the caret', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      const editor = await vscode.window.showTextDocument(file('s.txt'));
      // Line 4 ("four", 0-based 3): the second change.
      editor.selection = new vscode.Selection(3, 0, 3, 0);
      await vscode.commands.executeCommand('gongjubao.showDiffForChange');
      await waitFor(() => sideBySideTabs()[0]?.label === 's.txt (HEAD ↔ Local)', `the label: ${String(sideBySideTabs()[0]?.label)}`);
      assert.equal(extension.sideBySide.shownLine, 3, 'the page is told the caret\'s working-tree line');
      await extension.sideBySide.receive({ kind: 'stagePending', text: 'one\nTWO\nthree\n', remove: false });
      await extension.sideBySide.receive({ kind: 'stageNow' });
      assert.equal(indexOf('s.txt'), 'one\nTWO\nthree\n', 'the boxes stage');
    });
  });

  it('opens a staged row\'s click as the same checkbox view, HEAD ↔ Local; unchecking unstages', async () => {
    const extension = await api();
    git('add', 's.txt');
    write('s.txt', 'one\nTWO\nthree\nfour\nfive\n');
    await waitFor(() => rowsFor(extension.changes, 's.txt').some((row) => row.entry?.side === 'staged'), 'the staged row', 30_000);
    const staged = rowsFor(extension.changes, 's.txt').find((row) => row.entry?.side === 'staged')!;
    await withSideBySideStyle(async () => {
      // Read with the side-by-side view on: with `diff.viewer: native` the row keeps HEAD ↔ Staged (no boxes there).
      const item = extension.changes.getTreeItem(staged);
      assert.equal(item.command?.command, 'gongjubao.showDiff');
      await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
      await waitFor(() => sideBySideTabs()[0]?.label === 's.txt (HEAD ↔ Local)', `the label: ${String(sideBySideTabs()[0]?.label)}`);
      assert.deepEqual(extension.sideBySide.texts, ['one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\nfive\n']);
      // Unchecking every staged block: the index is HEAD's text again.
      await extension.sideBySide.receive({ kind: 'stagePending', text: 'one\ntwo\nthree\n', remove: false });
      await extension.sideBySide.receive({ kind: 'stageNow' });
      assert.equal(indexOf('s.txt'), 'one\ntwo\nthree\n', 'unstaged');
    });
  });

  // The boxes are read from the index, so every write to it redraws them, not only the tab's own.
  it('redraws its boxes when the index changes elsewhere: + in the Changes view, git reset and git add outside', async () => {
    const extension = await api();
    write('s.txt', 'one\nTWO\nthree\n');
    git('add', 's.txt');
    write('s.txt', 'one\nTWO\nthree\nfour\n');
    // A file staged and changed again is one row, on the staged side, which + stages whole (REQ-CMT-096).
    await waitFor(() => rowsFor(extension.changes, 's.txt').some((row) => row.entry?.side === 'staged'), 'the staged row', 30_000);
    await withSideBySideStyle(async () => {
      (extension.sideBySide.busyPosts as unknown[]).splice(0);
      await vscode.commands.executeCommand('gongjubao.showDiff', file('s.txt'));
      await waitFor(() => extension.sideBySide.stageIndex === 'one\nTWO\nthree\n', () => `boxes from the partly staged index: ${JSON.stringify(extension.sideBySide.stageIndex)}`);
      // The page's own first redraw is done before the index moves, so only a redraw for the move can draw it.
      await waitFor(() => extension.sideBySide.busyPosts.length > 0, 'the page to be ready');
      await extension.sideBySide.refresh();
      const row = rowsFor(extension.changes, 's.txt').find((each) => each.entry?.side === 'staged')!;
      await vscode.commands.executeCommand('gongjubao.stage', row);
      assert.equal(indexOf('s.txt'), 'one\nTWO\nthree\nfour\n', '+ staged the whole file');
      await waitFor(() => extension.sideBySide.stageIndex === 'one\nTWO\nthree\nfour\n', () => `boxes after +: ${JSON.stringify(extension.sideBySide.stageIndex)}`, 15_000);
      git('reset', '-q', '--', 's.txt');
      await waitFor(() => extension.sideBySide.stageIndex === 'one\ntwo\nthree\n', () => `boxes after git reset: ${JSON.stringify(extension.sideBySide.stageIndex)}`, 15_000);
      git('add', 's.txt');
      await waitFor(() => extension.sideBySide.stageIndex === 'one\nTWO\nthree\nfour\n', () => `boxes after git add: ${JSON.stringify(extension.sideBySide.stageIndex)}`, 15_000);
      // The texts are the same throughout: only the index moved.
      assert.deepEqual(extension.sideBySide.texts, ['one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n']);
    });
  });

  // Only a refresh of the tab's own repository reads its file again.
  it('reads nothing for a refresh of another repository, and reads its file again for one of its own', async () => {
    const extension = await api();
    const other = join(root(), '.vendored', `other-${Date.now()}`);
    mkdirSync(other, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: other });
    try {
      await vscode.commands.executeCommand('gongjubao.addRepository', other);
      await waitFor(() => extension.repositories.all.some((repository) => repository.root === other), 'the other repository');
      await withSideBySideStyle(async () => {
        (extension.sideBySide.busyPosts as unknown[]).splice(0);
        await vscode.commands.executeCommand('gongjubao.showDiff', file('s.txt'));
        await waitFor(() => extension.sideBySide.texts.length === 2 && extension.sideBySide.busyPosts.length > 0, 'the page to be ready');
        await extension.sideBySide.refresh();
        const reads: string[] = [];
        let lastRead = Date.now();
        const watching = extension.repositories.git.observe((record) => {
          if (record.args.some((arg) => arg.endsWith('s.txt'))) { reads.push(record.args.join(' ')); lastRead = Date.now(); }
        });
        try {
          // Quiet first: a refresh of its own repository still due from the set-up (the watcher's debounce) would read s.txt.
          await extension.repositories.refresh(root());
          await waitFor(() => Date.now() - lastRead > 700, 'no read of s.txt for 700 ms', 15_000);
          reads.splice(0);
          await extension.repositories.refresh(other);
          // The listener's reads start in the same turn as the event; 500 ms lets them reach the executor.
          const refreshed = Date.now();
          await waitFor(() => Date.now() - refreshed > 500, '500 ms after the other repository\'s refresh');
          assert.deepEqual(reads, [], 'no read of s.txt for the other repository\'s refresh');
          // The control: a refresh of its own repository reads s.txt again.
          await extension.repositories.refresh(root());
          await waitFor(() => reads.length > 0, 'a read of s.txt for its own repository\'s refresh');
        } finally {
          watching.dispose();
        }
      });
    } finally {
      await vscode.commands.executeCommand('gongjubao.removeRepository', { root: other });
      rmSync(join(root(), '.vendored'), { recursive: true, force: true });
    }
  });

  it('keeps Compare with Staged Version on Staged ↔ Local, with the arrows and no boxes', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('s.txt'));
      await waitFor(() => sideBySideTabs()[0]?.label === 's.txt (Staged ↔ Local)', `the label: ${String(sideBySideTabs()[0]?.label)}`);
      await extension.sideBySide.receive({ kind: 'stagePending', text: 'x\n', remove: false });
      await extension.sideBySide.receive({ kind: 'stageNow' });
      assert.equal(indexOf('s.txt'), 'one\ntwo\nthree\n', 'no boxes: nothing staged');
    });
  });

  /** Two changed files, `e.txt` shown with a choice pending. */
  async function pendingOnE(extension: Awaited<ReturnType<typeof api>>): Promise<void> {
    write('e.txt', 'e1\ne2\n');
    write('f.txt', 'f1\nf2\n');
    git('add', 'e.txt', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'e and f');
    write('e.txt', 'e1\nE2\n');
    write('f.txt', 'f1\nF2\n');
    await vscode.commands.executeCommand('gongjubao.showDiff', file('e.txt'));
    await waitFor(() => extension.sideBySide.texts[1] === 'e1\nE2\n', 'e.txt in the side-by-side view');
    await extension.sideBySide.receive({ kind: 'stagePending', text: 'e1\nE2\n', remove: false });
  }

  it('opens another file at once while the boxes\' write is held, and the old file\'s refresh leaves its tab alone', async () => {
    const extension = await api();
    await withSideBySideStyle(() => withGatedGit(async (gate) => {
      await pendingOnE(extension);
      gate.hold('update-index');
      gate.hold('HEAD:f.txt');
      const opening = vscode.commands.executeCommand('gongjubao.showDiff', file('f.txt'));
      // Without the fix, f.txt was not read until the write, the rescan and e.txt's refresh were done.
      await waitFor(() => gate.reached('update-index') && gate.reached('HEAD:f.txt'), 'f.txt read while the write of e.txt is held');
      // The write lands while f.txt is still being read, and the rescan after it is held; then e.txt, still on the tab,
      // is refreshed once the rescan is let go, and its read is held too (a read of e.txt before the rescan is not it).
      gate.hold('status');
      gate.release('update-index');
      await waitFor(() => gate.reached('status'), 'the rescan after the write');
      gate.hold('HEAD:e.txt');
      gate.release('status');
      await waitFor(() => gate.reached('HEAD:e.txt'), 'e.txt\'s refresh after the rescan');
      gate.release('HEAD:f.txt');
      await opening;
      assert.deepEqual(extension.sideBySide.texts, ['f1\nf2\n', 'f1\nF2\n'], 'f.txt shown');
      gate.release('HEAD:e.txt');
      await extension.sideBySide.staging;
      // Without the fix, the late refresh put e.txt's texts on f.txt's tab.
      assert.deepEqual(extension.sideBySide.texts, ['f1\nf2\n', 'f1\nF2\n'], 'f.txt still shown, not e.txt\'s late refresh');
      await waitFor(() => sideBySideTabs()[0]?.label === 'f.txt (HEAD ↔ Local)', `the label: ${String(sideBySideTabs()[0]?.label)}`);
    }));
    assert.equal(indexOf('e.txt'), 'e1\nE2\n', 'the choice was written');
    assert.equal(indexOf('f.txt'), 'f1\nf2\n', 'f.txt untouched');
  });

  it('reads the same file\'s index only once its boxes\' write is done', async () => {
    const extension = await api();
    let calls: string[] = [];
    await withSideBySideStyle(() => withGatedGit(async (gate) => {
      await pendingOnE(extension);
      const from = gate.calls().length;
      gate.hold('update-index');
      const again = vscode.commands.executeCommand('gongjubao.showDiff', file('e.txt'));
      await waitFor(() => gate.reached('update-index'), 'the write of e.txt held');
      // Asked of the comparison itself: a refresh after the writes above can read the index too, and drops what it read.
      await waitFor(() => extension.sideBySide.waiting === 1, 'the comparison to wait, before it reads anything');
      gate.release('update-index');
      await again;
      calls = gate.calls().slice(from);
    }));
    const written = calls.findIndex((call) => call.includes('update-index'));
    const read = calls.findIndex((call, at) => at > written && / :(0:)?e\.txt$/.test(call));
    assert.ok(written >= 0 && read > written, `the write, then the index read: ${JSON.stringify(calls)}`);
    assert.equal(indexOf('e.txt'), 'e1\nE2\n');
  });

  /**
   * E.txt with two blocks, the first one's box ticked, and the write of that choice held at update-index by `hold`;
   * then e.txt shown again. The test plays the page's boxes alone: the page's own stagePending and stageNow are
   * dropped (its stagePending null after a load would take the test's choice back), and its `ready`, a redraw of its
   * own, is awaited.
   */
  async function shownAgainWhileWritten(hold: (send: (message: Record<string, unknown>) => Promise<void>, pageReady: () => Promise<void>) => Promise<void>): Promise<Shown> {
    const extension = await api();
    const sideBySide = extension.sideBySide;
    const real = sideBySide.receive;
    let ready: Promise<unknown> | undefined;
    sideBySide.receive = function (message) {
      if (message.kind === 'stagePending' || message.kind === 'stageNow') return Promise.resolve(undefined);
      const handled = real.call(this, message);
      if (message.kind === 'ready') ready = handled;
      return handled;
    };
    const send = async (message: Record<string, unknown>) => { await real.call(sideBySide, message); };
    const pageReady = async () => {
      await waitFor(() => ready !== undefined, 'the side-by-side page to say it is ready');
      await ready;
    };
    let calls: string[] = [];
    let landed = -1;
    let drawnFrom: string | undefined;
    try {
      await withSideBySideStyle(() => withGatedGit(async (gate) => {
        write('e.txt', 'e1\ne2\ne3\ne4\ne5\n');
        write('f.txt', 'f1\nf2\n');
        git('add', 'e.txt', 'f.txt');
        git('commit', '-q', '--no-gpg-sign', '-m', 'e and f');
        write('e.txt', 'E1\ne2\ne3\ne4\nE5\n');
        write('f.txt', 'f1\nF2\n');
        await vscode.commands.executeCommand('gongjubao.showDiff', file('e.txt'));
        await pageReady();
        await send({ kind: 'stagePending', text: 'E1\ne2\ne3\ne4\ne5\n', remove: false });
        const from = gate.calls().length;
        gate.hold('update-index');
        ready = undefined;
        await hold(send, pageReady);
        await waitFor(() => gate.reached('update-index'), 'the write of e.txt held');
        ready = undefined;
        const again = vscode.commands.executeCommand('gongjubao.showDiff', file('e.txt'));
        // Red before B1: e.txt is shown again at once, from the index the write has not reached, and its page's ready
        // reads that index again. After B1 it waits for the write, before it reads anything.
        await waitFor(() => sideBySide.waiting > 0 || ready !== undefined, 'e.txt waiting for its write, or shown again');
        if (ready) await ready;
        // The gate logs a call as it starts: what was logged before this was started before the write could land.
        landed = gate.calls().length - from;
        gate.release('update-index');
        await again;
        await sideBySide.staging;
        await pageReady();
        calls = gate.calls().slice(from);
        drawnFrom = sideBySide.stageIndex;
        // The second block's box ticked on the page, written over the index it was drawn from (as sendPending does).
        const head = splitLines('e1\ne2\ne3\ne4\ne5\n');
        const work = splitLines('E1\ne2\ne3\ne4\nE5\n');
        const index = drawnFrom ?? '';
        await send({ kind: 'stagePending', text: joinLines(stagedIndex(head, splitLines(index), work, lineChunks(head, work), new Map([[1, [true]]])), index), remove: false });
        await send({ kind: 'stageNow' });
      }));
    } finally {
      sideBySide.receive = real;
    }
    return { calls, landed, drawnFrom };
  }

  interface Shown { calls: string[]; landed: number; drawnFrom: string | undefined }
  function assertBothBlocksKept({ calls, landed, drawnFrom }: Shown): void {
    assert.ok(calls.slice(0, landed).some((call) => call.includes('update-index')), `the write held: ${JSON.stringify(calls)}`);
    // Without the wait, the second box's write takes the first block back out (e1 instead of E1).
    assert.equal(indexOf('e.txt'), 'E1\ne2\ne3\ne4\nE5\n', 'both blocks staged');
    assert.equal(drawnFrom, 'E1\ne2\ne3\ne4\ne5\n', 'the boxes drawn from the index the write left');
    assert.ok(calls.slice(landed).some((call) => / :(0:)?e\.txt$/.test(call)), `e.txt's index read after its write landed: ${JSON.stringify(calls)}`);
  }

  it('B1: e.txt shown again after f.txt, while the write of its boxes is held, keeps both blocks once the next box is ticked', async () => {
    assertBothBlocksKept(await shownAgainWhileWritten(async (_send, pageReady) => {
      // Showing f.txt writes e.txt's boxes, and opens at once; its page's ready is awaited first.
      await vscode.commands.executeCommand('gongjubao.showDiff', file('f.txt'));
      await pageReady();
    }));
  });

  it('B1: e.txt shown again while the write of its boxes on focus loss is held keeps both blocks once the next box is ticked', async () => {
    let blur: Promise<void> | undefined;
    assertBothBlocksKept(await shownAgainWhileWritten(async (send) => {
      blur = send({ kind: 'stageNow' });
    }));
    await blur;
  });
});
