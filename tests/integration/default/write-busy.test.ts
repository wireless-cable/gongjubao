import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write, dropBackupRefs } from '../support/harness';

/**
 * The diff (the side-by-side view) and merge views show their writes and refuse a press while one runs (REQ-DIF-118),
 * and turn their writes off while another GongJuBao git command runs in the repository (REQ-DIF-119).
 *
 * The test is the page (`receive`), as in IT-DIF-073; what it reads is git, the file, and the busy states the host
 * posted (`busyPosts`). The rescan after a write is held by the test, so a second press lands while the first is
 * still being drawn, which is where the page's text is stale.
 */

const sideBySideTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
  .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.sideBySideDiff'));
const file = (name: string) => vscode.Uri.file(join(root(), name));
const IDLE = { label: null, reason: null };

/** The rescan hold of the running case, let go after each case even when the case timed out. */
let unhold: () => void = () => undefined;

/** Every queue hold of the running case, let go after it even when it timed out, so the queue is not left held. */
const holds: (() => void)[] = [];

/** Hold every rescan and refresh until `release`; `reached` counts those waiting. */
async function holdRescan(): Promise<{ reached: () => number; release: () => void; restore: () => void }> {
  const repositories = (await api()).repositories as unknown as Record<'rescan' | 'refresh', (root?: string) => Promise<void>>;
  const real = { rescan: repositories.rescan, refresh: repositories.refresh };
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  let waiting = 0;
  for (const name of ['rescan', 'refresh'] as const) {
    repositories[name] = async (root) => {
      waiting += 1;
      await gate;
      return real[name].call(repositories, root);
    };
  }
  const restore = () => { open(); Object.assign(repositories, real); unhold = () => undefined; };
  unhold = restore;
  return { reached: () => waiting, release: () => open(), restore };
}

/**
 * The second press, while the first one's rescan is held: settled when the host answers it (refused) or when it
 * reaches a rescan of its own (it wrote, the old behaviour); awaiting it alone would wait on the held rescan.
 */
async function secondPress(send: Promise<unknown>, held: { reached: () => number }): Promise<void> {
  let answered = false;
  void send.then(() => { answered = true; }, () => { answered = true; });
  await waitFor(() => answered || held.reached() >= 2, 'the second press to be answered or to reach its own rescan');
}

/** Hold the repository's queue with one planned job until `release` (another GongJuBao write, as far as a view can tell). */
async function holdQueue(): Promise<{ release: () => void; done: Promise<unknown> }> {
  type Planned = (cwd: string, label: string, plan: () => Promise<Record<string, unknown>>) => Promise<unknown>;
  const executor = (await api()).repositories.git as unknown as { runPlanned: Planned };
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const done = executor.runPlanned.call(executor, root(), 'IT-DIF-119 hold', async () => {
    await gate;
    return { exitCode: 0, commandLine: 'hold', stderr: '', cancelled: false, durationMs: 0 };
  });
  holds.push(open);
  return { release: () => open(), done };
}

/**
 * Hold one command of `args` (run through the executor's `run`, as a caller does) before git starts, until `release`:
 * what it locks is what the executor makes of `args` (a fetch locks nothing, an add the index).
 */
async function holdRun(args: string[]): Promise<{ release: () => void; done: Promise<unknown>; reached: () => boolean }> {
  type Call = (...rest: unknown[]) => Promise<unknown>;
  const executor = (await api()).repositories.git as unknown as { run: Call; execute: Call };
  const real = executor.execute;
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  let reached = false;
  const wanted = JSON.stringify(args);
  executor.execute = async (...rest: unknown[]) => {
    // `run` copies the argv at its door (review mode), so it is matched by its words.
    if (JSON.stringify(rest[0]) === wanted) {
      reached = true;
      await gate;
    }
    return real.apply(executor, rest);
  };
  const done = executor.run(args, { cwd: root(), intent: 'mutate' });
  const release = () => { open(); executor.execute = real; };
  holds.push(release);
  return { release, done, reached: () => reached };
}

/** A conflict in m.txt between main and incoming, rescanned. */
async function conflictM(): Promise<void> {
  write('m.txt', 'one\ntwo\nthree\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'base');
  git('checkout', '-q', '-b', 'incoming');
  write('m.txt', 'one\nTHEIRS\nthree\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
  git('checkout', '-q', 'main');
  write('m.txt', 'one\nOURS\nthree\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
  try {
    git('merge', 'incoming');
  } catch {
    // The conflict is the point.
  }
  await (await api()).repositories.rescan();
}

/** The merge view closed without its question, and the merge and its branch gone. */
async function endMerge(): Promise<void> {
  const window = vscode.window as unknown as Record<string, unknown>;
  const warn = window.showWarningMessage;
  window.showWarningMessage = async () => 'Exit';
  try {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  } finally {
    window.showWarningMessage = warn;
  }
  for (const args of [['merge', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming']]) {
    try {
      git(...args);
    } catch {
      // Already in that state.
    }
  }
}

/** The merge view open on m.txt, its first state posted, and the states emptied. */
async function openMerge(): Promise<void> {
  const extension = await api();
  (extension.mergeEditor.busyPosts as unknown[]).splice(0);
  await vscode.commands.executeCommand('gongjubao.openMergeEditor', file('m.txt'));
  await waitFor(() => extension.mergeEditor.lastData?.path === 'm.txt', 'the merge view');
  await waitFor(() => extension.mergeEditor.busyPosts.length > 0, 'the page to be ready');
  (extension.mergeEditor.busyPosts as unknown[]).splice(0);
}

async function closeAll(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  dropBackupRefs();
}

/** Two changed blocks, lines 1 and 5, in the working tree; the index is HEAD. */
function twoBlocks(): void {
  write('two.txt', 'a\nb\nc\nd\ne\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'two blocks');
  write('two.txt', 'A\nb\nc\nd\nE\n');
}

/** @covers REQ-DIF-118 */
describe('IT-DIF-118 — a write in the diff view is shown, and a second press while it runs is refused', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    unhold();
    await closeAll();
    await reset();
  });

  it('a second arrow into the index while the first is drawn does not overwrite it; pressed again, it builds on the new index', async () => {
    twoBlocks();
    const extension = await api();
    const held = await holdRescan();
    try {
      await withSideBySideStyle(async () => {
        // Emptied first: the host keeps only the last hundred states, so a length read across tests means nothing.
        (extension.sideBySide.busyPosts as unknown[] | undefined)?.splice(0);
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('two.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        // The page's `ready` is answered with its first state; the arrows come after it.
        await waitFor(() => (extension.sideBySide.busyPosts?.length ?? 1) > 0, 'the page to be ready');
        const before = extension.sideBySide.busyPosts?.length ?? 0;
        // The first block's arrow: the index takes line 1.
        const first = extension.sideBySide.receive({ kind: 'setIndex', text: 'A\nb\nc\nd\ne\n' });
        await waitFor(() => held.reached() >= 1, 'the first arrow\'s rescan');
        assert.equal(git('show', ':two.txt'), 'A\nb\nc\nd\ne\n', 'the control: the first arrow wrote the index');
        // The second block's arrow, as the page builds it while it still shows the old index: line 5 only.
        const second = extension.sideBySide.receive({ kind: 'setIndex', text: 'a\nb\nc\nd\nE\n' });
        await secondPress(second, held);
        held.release();
        await Promise.all([first, second]);
        assert.equal(git('show', ':two.txt'), 'A\nb\nc\nd\ne\n', 'the second arrow overwrote the first');
        // The page was told it was busy, told again on the refused press, and idle at the end.
        const posts = extension.sideBySide.busyPosts.slice(before);
        console.log(`IT-DIF-118 posts: ${JSON.stringify(posts)}`);
        assert.deepEqual(posts, [
          { label: 'Staging…', reason: null },
          { label: 'Refreshing…', reason: null },
          { label: 'Refreshing…', reason: null, refused: true },
          IDLE,
        ]);
        // Pressed again on the redrawn page: built on the new index, both blocks staged.
        await extension.sideBySide.receive({ kind: 'setIndex', text: 'A\nb\nc\nd\nE\n' });
      });
    } finally {
      held.restore();
    }
    assert.equal(git('show', ':two.txt'), 'A\nb\nc\nd\nE\n');
  });

  it('a second Ctrl+S while the first is written writes nothing', async () => {
    write('s.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 's');
    write('s.txt', 'ONE\n');
    const extension = await api();
    const held = await holdRescan();
    const backups = () => git('for-each-ref', '--format=%(refname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean).length;
    const kept = backups();
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('s.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        const first = extension.sideBySide.receive({ kind: 'save', text: 'FIRST\n' });
        await waitFor(() => held.reached() >= 1, 'the first save\'s rescan');
        const second = extension.sideBySide.receive({ kind: 'save', text: 'SECOND\n' });
        await secondPress(second, held);
        held.release();
        await Promise.all([first, second]);
      });
    } finally {
      held.restore();
    }
    assert.equal(readFileSync(join(root(), 's.txt'), 'utf8'), 'FIRST\n', 'the second Ctrl+S wrote the file again');
    assert.equal(backups() - kept, 1, 'one write keeps one copy');
  });

  it('the merge view says Saving, Staging and Refreshing for Save and Stage, then idle', async () => {
    await conflictM();
    const extension = await api();
    try {
      await openMerge();
      // The last file: Save and Stage also continues the merge, after the view has closed.
      await extension.mergeEditor.receive({ type: 'save-stage', path: 'm.txt', text: 'one\nSAVED\nthree\n', remaining: 0, changes: 1 });
      await extension.mergeEditor.continuing;
      // The three steps of the Save and Stage; the continue it started then holds the repository (the view has closed),
      // and once that has ended the view is idle again.
      assert.deepEqual(extension.mergeEditor.busyPosts.slice(0, 3), [
        { label: 'Saving…', reason: null },
        { label: 'Staging…', reason: null },
        { label: 'Refreshing…', reason: null },
      ]);
      await waitFor(() => extension.mergeEditor.busyPosts.at(-1)?.reason === null && extension.mergeEditor.busyPosts.at(-1)?.label === null,
        'idle once the continue ended');
      assert.equal(git('show', ':m.txt'), 'one\nSAVED\nthree\n', 'the control: Save and Stage staged the file');
    } finally {
      await endMerge();
    }
  });

  it('the merge view refuses a Save made while a save in VS Code is adopted, with the reason', async () => {
    await conflictM();
    const extension = await api();
    try {
      await openMerge();
      // A save of m.txt in VS Code is adopted; its read of the index is held, and the page's Save lands then.
      type Call = (...rest: unknown[]) => Promise<unknown>;
      const editor = extension.mergeEditor as unknown as { unmergedEntries: Call };
      const real = editor.unmergedEntries;
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => { open = resolve; });
      let reached = false;
      editor.unmergedEntries = async (...rest: unknown[]) => { reached = true; await gate; return real.apply(editor, rest); };
      try {
        // The user's edit and save in a text editor: VS Code saves only a document with changes.
        const document = await vscode.workspace.openTextDocument(file('m.txt'));
        // Read again: VS Code can still hold the file of the test before, and refuses to save over a newer one.
        await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.Beside });
        await vscode.commands.executeCommand('workbench.action.files.revert');
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), 'one\nIN VS CODE\nthree\n');
        assert.ok(await vscode.workspace.applyEdit(edit), 'the control: the edit applied');
        assert.ok(await document.save(), 'the control: VS Code saved the file');
        await waitFor(() => reached, 'the adopted save to read the index');
        await extension.mergeEditor.receive({ type: 'save', path: 'm.txt', text: 'one\nFROM THE PAGE\nthree\n', remaining: 1, changes: 1 });
        assert.equal(readFileSync(join(root(), 'm.txt'), 'utf8'), 'one\nIN VS CODE\nthree\n', 'the page\'s Save wrote over the adopted file');
        assert.deepEqual(extension.mergeEditor.busyPosts.at(-1), { label: 'Refreshing…', reason: null, refused: true }, 'the Save was dropped without a reason');
      } finally {
        open();
        editor.unmergedEntries = real;
      }
    } finally {
      await endMerge();
    }
  });
});

/** @covers REQ-DIF-119 */
describe('IT-DIF-119 — another GongJuBao write in the repository turns the view\'s writes off until it ends', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    for (const release of holds.splice(0)) release();
    await closeAll();
    await reset();
  });

  it('a held queue job turns the index arrows off, with the reason; a read does not; idle again after it', async () => {
    twoBlocks();
    const extension = await api();
    await withSideBySideStyle(async () => {
      (extension.sideBySide.busyPosts as unknown[]).splice(0);
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('two.txt'));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      await waitFor(() => extension.sideBySide.busyPosts.length > 0, 'the page\'s first state');
      // The control: a read takes no lock and posts nothing.
      const quiet = extension.sideBySide.busyPosts.length;
      await extension.repositories.git.text(['status', '--porcelain'], { cwd: root() });
      assert.equal(extension.sideBySide.busyPosts.length, quiet, 'a read changed the view\'s state');
      const hold = await holdQueue();
      try {
        await waitFor(() => extension.sideBySide.busyPosts.at(-1)?.reason != null, 'the lock to reach the view');
        assert.match(extension.sideBySide.busyPosts.at(-1)?.reason ?? '', /^Waiting: another git command runs in \S/);
        await extension.sideBySide.receive({ kind: 'setIndex', text: 'A\nb\nc\nd\ne\n' });
        assert.equal(git('show', ':two.txt'), 'a\nb\nc\nd\ne\n', 'an arrow wrote the index while another command held it');
      } finally {
        hold.release();
        await hold.done;
      }
      await waitFor(() => extension.sideBySide.busyPosts.at(-1)?.reason === null && extension.sideBySide.busyPosts.at(-1)?.label === null, 'idle again');
      // The view's own write: busy while it runs, idle after, never locked out by its own commands.
      await extension.sideBySide.receive({ kind: 'setIndex', text: 'A\nb\nc\nd\ne\n' });
      assert.equal(git('show', ':two.txt'), 'A\nb\nc\nd\ne\n', 'the arrow after the lock wrote the index');
      assert.deepEqual(extension.sideBySide.busyPosts.at(-1), IDLE);
      const from = performance.now();
      await waitFor(() => performance.now() - from > 200, 'past the queue\'s 50 ms grace');
      assert.deepEqual(extension.sideBySide.busyPosts.at(-1), IDLE, 'the view locked itself out after its own write');
    });
  });

  it('a fetch locks nothing: the arrows stay on and write', async () => {
    twoBlocks();
    const extension = await api();
    await withSideBySideStyle(async () => {
      (extension.sideBySide.busyPosts as unknown[]).splice(0);
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('two.txt'));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      await waitFor(() => extension.sideBySide.busyPosts.length > 0, 'the page\'s first state');
      // The queue still runs one command at a time: an accepted press's own git waits behind the held one, so a press is
      // seen accepted by its state (its label, not a refusal), and its write after the hold is let go.
      const accepted = (label: string) => extension.sideBySide.busyPosts.some((post) => post.label === label && post.refused === undefined);
      const fetch = await holdRun(['fetch', '--quiet', '.']);
      let arrow: Promise<unknown> = Promise.resolve();
      try {
        await waitFor(fetch.reached, 'the fetch to be held in the queue');
        arrow = extension.sideBySide.receive({ kind: 'setIndex', text: 'A\nb\nc\nd\ne\n' });
        await waitFor(() => accepted('Staging…'), 'the arrow to be taken while only a fetch is queued');
        assert.ok(extension.sideBySide.busyPosts.every((post) => post.reason === null), `a fetch locked the view: ${JSON.stringify(extension.sideBySide.busyPosts)}`);
      } finally {
        fetch.release();
        await fetch.done;
        await arrow;
      }
      assert.equal(git('show', ':two.txt'), 'A\nb\nc\nd\ne\n', 'the arrow taken during the fetch did not write the index');
      // The control: an add in the same repository locks the arrows, not the save to the working file.
      (extension.sideBySide.busyPosts as unknown[]).splice(0);
      const add = await holdRun(['add', '--', 'other.txt']);
      let save: Promise<unknown> = Promise.resolve();
      try {
        await waitFor(() => extension.sideBySide.busyPosts.at(-1)?.reason != null, 'the add\'s lock to reach the view');
        assert.equal(extension.sideBySide.busyPosts.at(-1)?.tree, false);
        // Refused at once: it waits for nothing.
        await extension.sideBySide.receive({ kind: 'setIndex', text: 'A\nb\nc\nd\nE\n' });
        assert.equal(extension.sideBySide.busyPosts.at(-1)?.refused, true, 'an arrow was taken while an add held the index');
        save = extension.sideBySide.receive({ kind: 'save', text: 'A\nb\nc\nd\nSAVED\n' });
        await waitFor(() => accepted('Saving…'), 'Ctrl+S to be taken while only the index is locked');
      } finally {
        add.release();
        await add.done;
        await save;
      }
      assert.equal(git('show', ':two.txt'), 'A\nb\nc\nd\ne\n', 'an arrow wrote the index while an add held it');
      assert.equal(readFileSync(join(root(), 'two.txt'), 'utf8'), 'A\nb\nc\nd\nSAVED\n', 'Ctrl+S was refused while only the index was locked');
      // A command that can change the working tree stops the save too.
      const hold = await holdQueue();
      try {
        await waitFor(() => extension.sideBySide.busyPosts.at(-1)?.tree === true, 'the working tree\'s lock to reach the view');
        await extension.sideBySide.receive({ kind: 'save', text: 'A\nb\nc\nd\nAGAIN\n' });
        assert.equal(readFileSync(join(root(), 'two.txt'), 'utf8'), 'A\nb\nc\nd\nSAVED\n', 'Ctrl+S wrote while the working tree was locked');
      } finally {
        hold.release();
        await hold.done;
      }
    });
  });

  it('a commit locks the working tree; one cancelled while it waits stops locking at once', async () => {
    twoBlocks();
    const extension = await api();
    await withSideBySideStyle(async () => {
      (extension.sideBySide.busyPosts as unknown[]).splice(0);
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('two.txt'));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      await waitFor(() => extension.sideBySide.busyPosts.length > 0, 'the page\'s first state');
      // The job ahead: a fetch, which locks nothing and stays running until released.
      const fetch = await holdRun(['fetch', '--quiet', '.']);
      type Executor = { run: (args: string[], options: Record<string, unknown>) => Promise<{ cancelled?: boolean }>; busyAt: (root: string) => unknown };
      const executor = extension.repositories.git as unknown as Executor;
      const cancel = new AbortController();
      let commit: Promise<{ cancelled?: boolean }> = Promise.resolve({});
      try {
        await waitFor(fetch.reached, 'the fetch to be held in the queue');
        (extension.sideBySide.busyPosts as unknown[]).splice(0);
        commit = executor.run(['commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'queued'], { cwd: root(), intent: 'mutate', signal: cancel.signal });
        await waitFor(() => extension.sideBySide.busyPosts.at(-1)?.reason != null, 'the queued commit\'s lock to reach the view');
        // Its hooks (pre-commit, lint-staged) may stash, rewrite and restore the working file: Ctrl+S waits too.
        assert.equal(extension.sideBySide.busyPosts.at(-1)?.tree, true, `a commit locked only the index: ${JSON.stringify(extension.sideBySide.busyPosts)}`);
        await extension.sideBySide.receive({ kind: 'save', text: 'A\nb\nc\nd\nSAVED\n' });
        assert.equal(extension.sideBySide.busyPosts.at(-1)?.refused, true, 'Ctrl+S was taken while a commit was queued');
        assert.equal(readFileSync(join(root(), 'two.txt'), 'utf8'), 'A\nb\nc\nd\nE\n', 'Ctrl+S wrote while a commit was queued');
        cancel.abort();
        assert.equal((await commit).cancelled, true, 'the queued commit was not cancelled');
        // The fetch ahead still runs; the cancelled commit locks nothing any more, so the view is idle after the grace.
        await waitFor(() => extension.sideBySide.busyPosts.at(-1)?.reason === null, 'the view to be idle after the queued commit was cancelled', 2000);
        assert.equal(executor.busyAt(root()), null);
        assert.equal(fetch.reached(), true);
      } finally {
        fetch.release();
        await fetch.done;
        await commit;
      }
      assert.equal(git('log', '-1', '--format=%s').trim(), 'two blocks', 'the cancelled commit ran');
    });
  });

  it('a comparison of two commits has no write control: it never locks and never says so', async () => {
    write('c.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'c1');
    write('c.txt', 'two\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'c2');
    const extension = await api();
    const sideBySide = extension.sideBySide as unknown as { show(comparison: unknown): Promise<boolean>; busyPosts: { label: string | null; reason: string | null }[] };
    await withSideBySideStyle(async () => {
      sideBySide.busyPosts.splice(0);
      assert.ok(await sideBySide.show({ repositoryRoot: root(), path: 'c.txt', leftPath: 'c.txt', left: { kind: 'commit', rev: 'HEAD~1' }, right: { kind: 'commit', rev: 'HEAD' } }));
      await waitFor(() => sideBySide.busyPosts.length > 0, 'the page\'s first state');
      const hold = await holdQueue();
      try {
        // Past the page's 300 ms clock, where a lock would show.
        const from = performance.now();
        await waitFor(() => performance.now() - from > 400, 'past the clock');
        assert.ok(sideBySide.busyPosts.every((post) => post.reason === null), `a commit against a commit locked: ${JSON.stringify(sideBySide.busyPosts)}`);
      } finally {
        hold.release();
        await hold.done;
      }
    });
  });

  it('the merge view refuses Save while another command holds the repository, with the reason', async () => {
    await conflictM();
    const extension = await api();
    try {
      await openMerge();
      const hold = await holdQueue();
      try {
        await waitFor(() => extension.mergeEditor.busyPosts.at(-1)?.reason != null, 'the lock to reach the merge view');
        const before = readFileSync(join(root(), 'm.txt'), 'utf8');
        await extension.mergeEditor.receive({ type: 'save', path: 'm.txt', text: 'one\nLOCKED\nthree\n', remaining: 1, changes: 1 });
        assert.equal(readFileSync(join(root(), 'm.txt'), 'utf8'), before, 'Save wrote while another command held the repository');
        const last = extension.mergeEditor.busyPosts.at(-1);
        assert.equal(last?.refused, true, 'the refusal was not marked for the page to read out');
        assert.match(last?.reason ?? '', /^Waiting: another git command runs in \S/);
      } finally {
        hold.release();
        await hold.done;
      }
      await waitFor(() => extension.mergeEditor.busyPosts.at(-1)?.reason === null, 'idle again');
    } finally {
      await endMerge();
    }
  });
});
