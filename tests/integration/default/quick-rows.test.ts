import * as assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { api, git, reset, root, rowsFor, statusOf, waitFor, withGatedGit, write, type ChangeRow } from '../support/harness';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';

/**
 * IT-CMT-096 — the rows show an action while git still works.
 *
 * @covers REQ-CMT-096, REQ-CMT-060, REQ-CMT-083
 *
 * Each case holds the git command itself (`withGatedGit`) and reads the rows before it is let go, with git's own
 * status beside them as the control that nothing has happened yet. UT-CMT-096 has the rules for each kind of file.
 */
describe('IT-CMT-096 — the rows show an action while git still works', function () {
  this.timeout(60_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { input: window.showInputBox, warning: window.showWarningMessage, error: window.showErrorMessage, pick: window.showQuickPick, progress: window.withProgress };
  let failures: string[] = [];

  beforeEach(async () => {
    await reset();
    for (const name of ['quick-a.txt', 'quick-b.txt']) write(name, 'base\n');
    git('add', '--', 'quick-a.txt', 'quick-b.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'quick base');
    for (const name of ['quick-a.txt', 'quick-b.txt']) write(name, 'changed\n');
    failures = [];
    window.showErrorMessage = async (text: string) => { failures.push(text); return undefined; };
    await (await api()).repositories.rescan();
    await waitFor(async () => (await section('quick-a.txt')) === 'unstaged' && (await section('quick-b.txt')) === 'unstaged', 'the two rows');
  });
  afterEach(async () => {
    Object.assign(window, { showInputBox: saved.input, showWarningMessage: saved.warning, showErrorMessage: saved.error, showQuickPick: saved.pick, withProgress: saved.progress });
    await reset();
  });

  /** The section the file's one row is in; null when it has none. */
  const section = async (path: string): Promise<string | null> => rowsFor((await api()).changes, path)[0]?.section ?? null;
  /** The index side of quick-a.txt in the state that the commands read. */
  const stagedInState = (all: readonly { root: string; state: { status: { entries: readonly { path: string; staged: string }[] } } }[]) =>
    all.find((each) => each.root === root())?.state.status.entries.find((entry) => entry.path === 'quick-a.txt')?.staged;
  const row = async (path: string) => rowsFor((await api()).changes, path)[0]!;

  const messageTyped = async (text: string) => {
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), text));
  };

  it('moves the row on + while git add is held, keeps it there over an older status, and leaves the state git\'s', async () => {
    const { repositories } = await api();
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
      await waitFor(() => gate.reached('add'), 'git add to be held');
      assert.equal(await section('quick-a.txt'), 'staged');
      assert.equal(statusOf('quick-a.txt'), ' M', 'the control: git has not staged it');
      // A status read while the add is held says what was before it.
      write('quick-new.txt', 'new\n');
      await repositories.refresh(root());
      assert.equal(await section('quick-new.txt'), 'unversioned', 'the control: that status landed');
      assert.equal(await section('quick-a.txt'), 'staged', 'and the row did not go back');
      assert.equal(stagedInState(repositories.all), 'unmodified', 'what commands read is what git said');
      gate.release('add');
      await stage;
    });
    assert.equal(statusOf('quick-a.txt'), 'M ');
    assert.equal(await section('quick-a.txt'), 'staged');
    assert.equal(stagedInState(repositories.all), 'modified');
  });

  it('puts the row back, with the message, when git refuses the file', async () => {
    const attributes = join(root(), '.git', 'info', 'attributes');
    git('config', 'filter.refuse.clean', 'false');
    git('config', 'filter.refuse.required', 'true');
    try {
      await withGatedGit(async (gate) => {
        gate.hold('add');
        const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
        await waitFor(() => gate.reached('add'), 'git add to be held');
        assert.equal(await section('quick-a.txt'), 'staged', 'the control: the row had moved');
        writeFileSync(attributes, 'quick-a.txt filter=refuse\n');
        gate.release('add');
        await stage;
      });
      assert.equal(await section('quick-a.txt'), 'unstaged');
      assert.equal(failures.length, 1, JSON.stringify(failures));
    } finally {
      rmSync(attributes, { force: true });
      git('config', '--remove-section', 'filter.refuse');
    }
  });

  it('commits the file when Commit is pressed while its stage is held', async () => {
    await messageTyped('quick commit');
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
      await waitFor(() => gate.reached('add'), 'git add to be held');
      const commit = vscode.commands.executeCommand('gongjubao.commit');
      gate.release('add');
      await Promise.all([stage, commit]);
    });
    assert.deepEqual(failures, [], 'Commit did not say that nothing is staged');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'quick commit');
    assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').trim().split('\n'), ['quick-a.txt']);
  });

  it('takes the row away on Stash while git stash is held, after the question and not before', async () => {
    let asked: string | null = '';
    window.showInputBox = async () => { asked = await section('quick-a.txt'); return 'quick'; };
    await withGatedGit(async (gate) => {
      gate.hold('push');
      const stash = vscode.commands.executeCommand('gongjubao.stashRow', await row('quick-a.txt'));
      await waitFor(() => gate.reached('push'), 'git stash to be held');
      assert.equal(asked, 'unstaged', 'the row is there while the message is asked for');
      assert.equal(await section('quick-a.txt'), null);
      assert.equal(await section('quick-b.txt'), 'unstaged', 'the other row stays');
      assert.equal(statusOf('quick-a.txt'), ' M', 'the control: git has not stashed it');
      gate.release('push');
      await stash;
    });
    assert.equal(statusOf('quick-a.txt'), '');
    assert.equal(await section('quick-a.txt'), null);
  });

  it('takes the row away on Rollback while git restore is held, and keeps it when the question is declined', async () => {
    window.showWarningMessage = async () => undefined;
    await vscode.commands.executeCommand('gongjubao.rollback', await row('quick-a.txt'));
    assert.equal(await section('quick-a.txt'), 'unstaged', 'declined');
    window.showWarningMessage = async () => 'Rollback';
    await withGatedGit(async (gate) => {
      gate.hold('restore');
      const rollback = vscode.commands.executeCommand('gongjubao.rollback', await row('quick-a.txt'));
      await waitFor(() => gate.reached('restore'), 'git restore to be held');
      assert.equal(await section('quick-a.txt'), null);
      assert.equal(statusOf('quick-a.txt'), ' M', 'the control: git has not restored it');
      gate.release('restore');
      await rollback;
    });
    assert.equal(statusOf('quick-a.txt'), '');
  });

  it('reads one repository again after a stage, without a walk for repositories', async () => {
    const extension = await api();
    const calls: string[] = [];
    const watching = extension.repositories.git.observe((record) => { calls.push(record.args.join(' ')); });
    let scans = 0;
    const scanning = extension.repositories.onDidChangeScanning(() => { scans += 1; });
    try {
      await vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
    } finally {
      watching.dispose();
      scanning.dispose();
    }
    assert.ok(calls.some((each) => / status /.test(each)), `the control: a status ran: ${JSON.stringify(calls)}`);
    assert.equal(scans, 0);
    assert.deepEqual(calls.filter((each) => each.includes('--show-toplevel')), []);
  });

  /** A review page per command, at level `all`; the case answers it. `open` is the number of pages shown so far. */
  const withPages = async (work: (page: { open: () => number; answer: (go: boolean) => void }) => Promise<void>) => {
    const executor = (await api()).repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    let open = 0;
    let answer: (go: boolean) => void = () => undefined;
    executor.reviewer = {
      level: () => 'all',
      review: (plan: Plan, executable: (step: PlanStep) => string) => new Promise((resolve) => {
        open += 1;
        answer = (go) => resolve(go ? ticketFor(plan, executable) : 'cancel');
      }),
    };
    try {
      await work({ open: () => open, answer: (go) => answer(go) });
    } finally {
      executor.reviewer = real;
    }
  };

  it('moves no row while the review page is open, none on its Cancel, and the row after Continue', () => withPages(async (page) => {
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const cancelled = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
      await waitFor(() => page.open() === 1, 'the review page');
      assert.equal(await section('quick-a.txt'), 'unstaged', 'the page is open');
      page.answer(false);
      await cancelled;
      assert.equal(await section('quick-a.txt'), 'unstaged', 'cancelled');
      assert.equal(gate.reached('add'), false, 'the control: git add did not run');
      const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
      await waitFor(() => page.open() === 2, 'the second review page');
      assert.equal(await section('quick-a.txt'), 'unstaged', 'the second page is open');
      page.answer(true);
      await waitFor(() => gate.reached('add'), 'git add to be held');
      assert.equal(await section('quick-a.txt'), 'staged');
      assert.equal(statusOf('quick-a.txt'), ' M', 'the control: git has not staged it');
      gate.release('add');
      await stage;
    });
    assert.equal(statusOf('quick-a.txt'), 'M ');
  }));

  it('moves no row while the review page of a Rollback is open, nor on its Cancel', () => withPages(async (page) => {
    window.showWarningMessage = async () => 'Rollback';
    const rollback = vscode.commands.executeCommand('gongjubao.rollback', await row('quick-a.txt'));
    await waitFor(() => page.open() === 1, 'the review page');
    assert.equal(await section('quick-a.txt'), 'unstaged', 'the page is open');
    page.answer(false);
    await rollback;
    assert.equal(await section('quick-a.txt'), 'unstaged');
    assert.equal(statusOf('quick-a.txt'), ' M');
  }));

  it('moves the rows of a stage only after Stage Anyway', async () => {
    const blob = git('rev-parse', 'HEAD:quick-b.txt').trim();
    execFileSync('git', ['update-index', '--index-info'], { cwd: root(),
      input: `0 ${'0'.repeat(blob.length)}\tquick-b.txt\n${[1, 2, 3].map((stage) => `100644 ${blob} ${stage}\tquick-b.txt\n`).join('')}` });
    write('quick-b.txt', '<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await section('quick-b.txt')) === 'conflicts', 'the conflict row');
    const rows = [await row('quick-a.txt'), await row('quick-b.txt')];
    const seen: (string | null)[] = [];
    let answer: string | undefined;
    window.showWarningMessage = async () => { seen.push(await section('quick-a.txt')); return answer; };
    await vscode.commands.executeCommand('gongjubao.stage', rows[0], rows);
    assert.equal(await section('quick-a.txt'), 'unstaged', 'declined');
    answer = 'Stage Anyway';
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stage = vscode.commands.executeCommand('gongjubao.stage', rows[0], rows);
      await waitFor(() => gate.reached('add'), 'git add to be held');
      assert.equal(await section('quick-a.txt'), 'staged');
      gate.release('add');
      await stage;
    });
    assert.deepEqual(seen, ['unstaged', 'unstaged'], 'while the question is open');
    assert.equal(statusOf('quick-a.txt'), 'M ');
  });

  it('moves the row on − while git restore is held', async () => {
    git('add', '--', 'quick-a.txt');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await section('quick-a.txt')) === 'staged', 'the staged row');
    await withGatedGit(async (gate) => {
      gate.hold('restore');
      const unstage = vscode.commands.executeCommand('gongjubao.unstage', await row('quick-a.txt'));
      await waitFor(() => gate.reached('restore'), 'git restore to be held');
      assert.equal(await section('quick-a.txt'), 'unstaged');
      assert.equal(statusOf('quick-a.txt'), 'M ', 'the control: git has not unstaged it');
      gate.release('restore');
      await unstage;
    });
    assert.equal(statusOf('quick-a.txt'), ' M');
  });

  it('moves every row on Stage All while git add is held', async () => {
    write('quick-new.txt', 'new\n');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await section('quick-new.txt')) === 'unversioned', 'the new file');
    const paths = ['quick-a.txt', 'quick-b.txt', 'quick-new.txt'];
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stage = vscode.commands.executeCommand('gongjubao.stageAll');
      await waitFor(() => gate.reached('add'), 'git add to be held');
      assert.deepEqual(await Promise.all(paths.map(section)), ['staged', 'staged', 'staged']);
      assert.deepEqual(paths.map(statusOf), [' M', ' M', '??'], 'the control: git has staged nothing');
      gate.release('add');
      await stage;
    });
    assert.deepEqual(paths.map(statusOf), ['M ', 'M ', 'A ']);
  });

  for (const untracked of [false, true]) {
    it(`keeps the staged row on Stash with Keep index${untracked ? ', and takes a new file away with Include untracked files' : ', and a new file'}`, async () => {
      git('add', '--', 'quick-a.txt');
      write('quick-new.txt', 'new\n');
      const { repositories } = await api();
      await repositories.rescan();
      await waitFor(async () => (await section('quick-a.txt')) === 'staged' && (await section('quick-new.txt')) === 'unversioned', 'the rows');
      window.showInputBox = async () => 'quick';
      window.showQuickPick = async (items: readonly { option: string }[]) => items.filter(({ option }) => option === 'keepIndex' || untracked);
      const paths = ['quick-a.txt', 'quick-b.txt', 'quick-new.txt'];
      const expected = ['staged', null, untracked ? null : 'unversioned'];
      await withGatedGit(async (gate) => {
        gate.hold('push');
        const stash = vscode.commands.executeCommand('gongjubao.stashChanges');
        await waitFor(() => gate.reached('push'), 'git stash to be held');
        assert.deepEqual(await Promise.all(paths.map(section)), expected);
        assert.deepEqual(paths.map(statusOf), ['M ', ' M', '??'], 'the control: git has stashed nothing');
        gate.release('push');
        await stash;
      });
      assert.deepEqual(await Promise.all(paths.map(section)), expected, 'and that is what git left');
    });
  }

  it('runs nothing for a row id that moved before the wait ended', async () => {
    let questions = 0;
    window.showWarningMessage = async () => { questions += 1; return 'Rollback'; };
    const { changesPage } = await api();
    const { id } = await row('quick-a.txt');
    const context = { webviewSection: 'row', rowId: id };
    assert.deepEqual(changesPage.rowsOf(context).map((each: ChangeRow) => each.path), ['quick-a.txt'], 'the control: the id names the row');
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
      await waitFor(() => gate.reached('add'), 'git add to be held');
      const rollback = vscode.commands.executeCommand('gongjubao.rollback', context);
      gate.release('add');
      await Promise.all([stage, rollback]);
    });
    assert.equal(questions, 0);
    assert.equal(statusOf('quick-a.txt'), 'M ');
  });

  it('commits one time when Commit is pressed two times while a stage is held', async () => {
    await messageTyped('quick once');
    const before = Number(git('rev-list', '--count', 'HEAD'));
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
      await waitFor(() => gate.reached('add'), 'git add to be held');
      const first = vscode.commands.executeCommand('gongjubao.commit');
      // The second press ends while the first one still waits.
      await vscode.commands.executeCommand('gongjubao.commit');
      assert.equal(Number(git('rev-list', '--count', 'HEAD')), before, 'the control: nothing is committed yet');
      gate.release('add');
      await Promise.all([stage, first]);
    });
    assert.deepEqual(failures, []);
    assert.equal(Number(git('rev-list', '--count', 'HEAD')), before + 1);
  });

  it('says that another commit command is not started while Commit waits', async () => {
    await messageTyped('quick variant');
    const before = Number(git('rev-list', '--count', 'HEAD'));
    const said: string[] = [];
    const information = window.showInformationMessage;
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await withGatedGit(async (gate) => {
        gate.hold('add');
        const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
        await waitFor(() => gate.reached('add'), 'git add to be held');
        const first = vscode.commands.executeCommand('gongjubao.commit');
        await vscode.commands.executeCommand('gongjubao.commitNoVerify');
        assert.deepEqual(said, ['Commit without Running Hooks was not started: Commit already waits for the change before it to finish.']);
        gate.release('add');
        await Promise.all([stage, first]);
      });
    } finally {
      window.showInformationMessage = information;
    }
    assert.equal(Number(git('rev-list', '--count', 'HEAD')), before + 1);
  });

  it('asks for two rows one after the other, as pressed, when both Rollbacks wait for a stage', async () => {
    write('quick-c.txt', 'new\n');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await section('quick-c.txt')) === 'unversioned', 'the new file');
    const asked: string[] = [];
    let open = 0;
    window.showWarningMessage = async (_text: string, options: { detail: string }) => {
      open += 1;
      assert.equal(open, 1, 'one question at a time');
      asked.push(options.detail);
      await new Promise((resolve) => { setImmediate(resolve); });
      open -= 1;
      return 'Rollback';
    };
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-c.txt'));
      await waitFor(() => gate.reached('add'), 'git add to be held');
      const rows = [await row('quick-a.txt'), await row('quick-b.txt')];
      const both = rows.map((each) => vscode.commands.executeCommand('gongjubao.rollback', each));
      gate.release('add');
      await Promise.all([stage, ...both]);
    });
    assert.deepEqual(asked, ['quick-a.txt', 'quick-b.txt']);
    assert.deepEqual(['quick-a.txt', 'quick-b.txt', 'quick-c.txt'].map(statusOf), ['', '', 'A ']);
  });

  it('shows the wait of Commit with Cancel, and Cancel commits nothing', async () => {
    await messageTyped('quick never');
    const before = git('rev-parse', 'HEAD');
    const real = saved.progress as (...args: unknown[]) => unknown;
    let cancel: (() => void) | undefined;
    window.withProgress = (options: vscode.ProgressOptions, task: (progress: unknown, token: unknown) => unknown) => {
      if (options.title !== 'Commit') return real.call(vscode.window, options, task);
      assert.equal(options.cancellable, true);
      return task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: (listener: () => void) => { cancel = listener; return { dispose: () => undefined }; } });
    };
    await withGatedGit(async (gate) => {
      gate.hold('add');
      const stage = vscode.commands.executeCommand('gongjubao.stage', await row('quick-a.txt'));
      await waitFor(() => gate.reached('add'), 'git add to be held');
      const commit = vscode.commands.executeCommand('gongjubao.commit');
      await waitFor(() => cancel !== undefined, 'the progress of the wait');
      cancel!();
      await commit;
      assert.equal(await section('quick-a.txt'), 'staged', 'the stage goes on');
      gate.release('add');
      await stage;
    });
    assert.equal(git('rev-parse', 'HEAD'), before);
    assert.equal(statusOf('quick-a.txt'), 'M ');
  });
});
