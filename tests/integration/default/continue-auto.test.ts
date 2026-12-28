import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, waitFor as waitOnly, git, gitWithEnv, root, statusOf, cancellingPages } from '../support/harness';

/**
 * The last Save and Stage continues the operation by itself, and a Continue refused over unstaged
 * changes offers the three ways on.
 *
 * The merge view's page is not reachable from tier 2, so Save and Stage is posted to the host as the
 * page posts it (`mergeEditor.receive`). The stash used here is the scratch repository's own.
 */

type Window = Record<string, unknown>;

let said: string[] = [];
let commands: string[] = [];
/** The status bar's messages (`setStatusBarMessage`). */
let bar: string[] = [];
let restore: () => void = () => undefined;

/**
 * Record every notification; a warning matching `when` is answered with `button`, and any message
 * matching one of `more` with its button.
 */
function answering(when: RegExp | null, button?: string, more: readonly [RegExp, string][] = []): void {
  const window = vscode.window as unknown as Window;
  const [warn, error, info, status, run] = [window.showWarningMessage, window.showErrorMessage, window.showInformationMessage, window.setStatusBarMessage, vscode.commands.executeCommand];
  said = [];
  commands = [];
  bar = [];
  const record = (kind: string) => async (text: string, ...items: unknown[]) => {
    said.push(`${kind}: ${text} [${items.filter((item) => typeof item === 'string').join(' | ')}]`);
    if (kind === 'warning' && when?.test(text)) return button;
    return more.find(([pattern]) => pattern.test(text))?.[1];
  };
  window.showWarningMessage = record('warning');
  window.showErrorMessage = record('error');
  window.showInformationMessage = record('info');
  window.setStatusBarMessage = (text: string) => {
    bar.push(text);
    return new vscode.Disposable(() => undefined);
  };
  // Show Changes focuses the Changes tree: recorded, then run.
  (vscode.commands as unknown as Record<string, unknown>).executeCommand = (command: string, ...rest: unknown[]) => {
    commands.push(command);
    return run.call(vscode.commands, command, ...rest);
  };
  restore = () => {
    window.showWarningMessage = warn;
    window.showErrorMessage = error;
    window.showInformationMessage = info;
    window.setStatusBarMessage = status;
    (vscode.commands as unknown as Record<string, unknown>).executeCommand = run;
  };
}

async function cleanup(): Promise<void> {
  restore();
  const window = vscode.window as unknown as Window;
  const warn = window.showWarningMessage;
  window.showWarningMessage = async () => 'Exit';
  try {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  } finally {
    window.showWarningMessage = warn;
  }
  for (const args of [['merge', '--abort'], ['rebase', '--abort'], ['update-ref', '-d', 'REBASE_HEAD'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming'], ['branch', '-D', 'topic'], ['branch', '-D', 'up'], ['stash', 'clear']]) {
    try {
      git(...args);
    } catch {
      // Already in that state.
    }
  }
  // An Abort or Skip keeps a copy of each file it discards under refs/gongjubao/backup/, and
  // `reset` does not touch refs: left here, IT-CNF-003's K1 found them and failed (k1leak).
  for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean)) git('update-ref', '-d', ref);
  await reset();
}

const commit = (subject: string): void => void git('commit', '-q', '--no-gpg-sign', '-am', subject);

/**
 * `topic` rebased onto `up`, stopped on its first commit with a.txt conflicted. `commits` more
 * commits follow; with `conflictLater` the last of them conflicts in c.txt as well, or the one
 * `clean` commits before the last. `last` runs before the last commit is made.
 */
async function rebaseStop(commits: number, conflictLater = false, last: () => void = () => undefined, clean = 0): Promise<void> {
  for (const file of ['a.txt', 'c.txt', 'd.txt']) write(file, 'base\n');
  git('add', '-A');
  commit('base');
  git('checkout', '-q', '-B', 'up');
  write('a.txt', 'up\n');
  if (conflictLater) write('c.txt', 'up\n');
  commit('up');
  git('checkout', '-q', '-B', 'topic', 'HEAD~1');
  write('a.txt', 'topic\n');
  commit('topic 1');
  for (let n = 2; n <= commits + 1; n += 1) {
    write(n === commits + 1 - clean && conflictLater ? 'c.txt' : `t${n}.txt`, `topic ${n}\n`);
    if (n === commits + 1) last();
    git('add', '-A');
    commit(`topic ${n}`);
  }
  try {
    git('rebase', 'up');
  } catch {
    // Stops on topic 1.
  }
  assert.equal(statusOf('a.txt'), 'UU', 'the control: the rebase stopped on a conflict');
}

/** Open the merge view on `path` and Save and Stage it resolved. */
async function saveAndStage(path: string, text = 'resolved\n'): Promise<void> {
  const extension = await api();
  await extension.repositories.rescan();
  await vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.file(join(root(), path)));
  await waitFor(() => extension.mergeEditor.lastData?.path === path, `${path} in the merge view`);
  await extension.mergeEditor.receive({ type: 'save-stage', path, text, remaining: 0 });
}

const rebasing = (): boolean => existsSync(join(root(), '.git', 'rebase-merge'));

/**
 * The harness's `waitFor`, and on a timeout what was stuck: what was said, the status, the stash,
 * whether the rebase is still on, and what the extension last read (rather than only "timed out").
 */
async function waitFor(predicate: () => boolean | Promise<boolean>, what: string, timeoutMs?: number): Promise<void> {
  try {
    await waitOnly(predicate, what, timeoutMs);
  } catch (error) {
    type Held = { root: string; state: { operation: string; status: { entries: { path: string; staged: string; unstaged: string }[] } } };
    const held = ((await api()).repositories as unknown as { all: Held[] }).all.find((each) => each.root === root());
    throw new Error(`${(error as Error).message}; rebasing ${rebasing()}; said ${JSON.stringify(said)}; bar ${JSON.stringify(bar)}; `
      + `status ${JSON.stringify(git('status', '--porcelain'))}; stash ${JSON.stringify(git('stash', 'list', '--format=%h %s'))}; `
      + `the extension's state: operation ${held?.state.operation}, ${JSON.stringify(held?.state.status.entries.map((entry) => `${entry.staged}/${entry.unstaged} ${entry.path}`))}`, { cause: error });
  }
}

/** Let what follows a finished Continue run (the merge view's status bar message): a rescan is git processes, many turns. */
const settle = async (): Promise<void> => (await api()).repositories.rescan();

/** @covers REQ-CNF-051 */
describe('IT-CNF-051 — a rebase of several commits runs through once its conflict is staged', function () {
  this.timeout(120_000);
  beforeEach(async () => reset());
  afterEach(cleanup);

  it('replays the four commits after the conflicted one with no click after Save and Stage', async () => {
    // On main the rebase stayed stopped on topic 1 until Continue Rebase was clicked.
    await rebaseStop(4);
    answering(null);
    await saveAndStage('a.txt');
    await waitFor(() => !rebasing(), 'the rebase to finish by itself');
    assert.deepEqual(git('log', '--format=%s', 'up..HEAD').trim().split('\n'), ['topic 5', 'topic 4', 'topic 3', 'topic 2', 'topic 1']);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'topic', 'the branch is back');
    assert.equal(git('show', 'HEAD~4:a.txt'), 'resolved\n', 'topic 1 carries the resolution');
    // Something must say that the rebase has ended. The status bar's line comes
    // after the rebase has ended, where a message would have come: "nothing was said" is read after it.
    await waitFor(() => bar.length > 0, 'the status bar message');
    await settle();
    assert.deepEqual(said, [], 'nothing was said: nothing needed the user');
    assert.match(bar.join('\n'), /^Continued the rebase in \S+\.$/, JSON.stringify(bar));
  });
});

/** @covers REQ-CNF-050 */
describe('IT-CNF-052 — Continue by itself, and the three ways on from a refusal over unstaged changes', function () {
  this.timeout(120_000);
  beforeEach(async () => reset());
  afterEach(cleanup);

  it('reads the state git has now when another rescan starts while its status runs', async () => {
    // The Save and Stage's rescan met one the file watcher started. Before REQ-GIT-086 the watcher's
    // cancelled its `status`; now the second waits, but it
    // replaces the Repository objects while the first's `status` runs, copying the state from before the
    // add. Here the first rescan's `status` is held until the
    // second has swapped the objects; the first must still answer with the state after the add, and no
    // second `status` may start while the first runs.
    const extension = await api();
    await extension.repositories.rescan();
    write('n.txt', 'n\n');
    git('add', '--', 'n.txt');
    const executor = extension.repositories.git as unknown as { records: (args: readonly string[], ...rest: unknown[]) => Promise<unknown> };
    const records = executor.records;
    let statuses = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    executor.records = async function (this: unknown, args, ...rest) {
      if (args[0] === 'status' && ++statuses === 1) await gate;
      return records.call(this, args, ...rest);
    };
    type Held = { root: string; state: { status: { entries: { path: string; staged: string }[] } } };
    const held = (): Held | undefined => (extension.repositories as unknown as { all: Held[] }).all.find((each) => each.root === root());
    const staged = (): string | undefined => held()?.state.status.entries.find((entry) => entry.path === 'n.txt')?.staged;
    try {
      const first = extension.repositories.rescan();
      await waitFor(() => statuses === 1, 'the first rescan to ask for the status');
      const before = held();
      const second = extension.repositories.rescan();
      await waitFor(() => held() !== before, 'the second rescan to replace the repository objects');
      assert.equal(statuses, 1, 'no second status while the first runs');
      release();
      await first;
      assert.equal(staged(), 'added', 'the first rescan answers with the state after the add');
      await second;
    } finally {
      executor.records = records;
      release();
    }
  });

  it('makes the merge commit once the last conflict of a merge is staged', async () => {
    for (const file of ['a.txt', 'b.txt']) write(file, 'base\n');
    git('add', '-A');
    commit('base');
    git('checkout', '-q', '-B', 'incoming');
    for (const file of ['a.txt', 'b.txt']) write(file, 'theirs\n');
    commit('theirs');
    git('checkout', '-q', 'main');
    for (const file of ['a.txt', 'b.txt']) write(file, 'ours\n');
    commit('ours');
    try {
      git('merge', 'incoming');
    } catch {
      // The conflict is the point.
    }
    answering(null);
    await saveAndStage('a.txt');
    assert.ok(existsSync(join(root(), '.git', 'MERGE_HEAD')), 'one file staged of two: the merge waits');
    await waitFor(() => (async () => (await api()).mergeEditor.lastData?.path === 'b.txt')(), 'the walk to open b.txt');
    await (await api()).mergeEditor.receive({ type: 'save-stage', path: 'b.txt', text: 'resolved\n', remaining: 0 });
    await waitFor(() => !existsSync(join(root(), '.git', 'MERGE_HEAD')), 'the merge to finish by itself');
    assert.equal(git('rev-list', '--parents', '-1', 'HEAD').trim().split(' ').length, 3, 'HEAD is a merge commit');
  });

  it('with an unrelated file unstaged, runs nothing and names it with the three ways on', async () => {
    await rebaseStop(1);
    write('d.txt', 'mine\n');
    answering(null);
    const stop = git('rev-parse', 'HEAD').trim();
    await saveAndStage('a.txt');
    await waitFor(() => said.some((each) => /was not started/.test(each)), 'the refusal');
    assert.equal(git('rev-parse', 'HEAD').trim(), stop, 'nothing was applied');
    assert.ok(rebasing(), 'the rebase waits');
    assert.equal(statusOf('d.txt'), ' M', 'd.txt is left as it was');
    const refusal = said.find((each) => /was not started/.test(each)) ?? '';
    assert.match(refusal, /d\.txt has changes that are not/);
    // Short button names: longer ones are cut off in the 460 px toast ("Stash, Continue, Rest…").
    assert.match(refusal, /Stash and Continue sets them aside and puts them back afterwards\. Nothing was changed\. \[Stage and Continue \| Show Changes \| Stash and Continue\]$/, refusal);
  });

  it('Stage and Continue puts the file into the replayed commit, goes on and says so', async () => {
    await rebaseStop(1);
    write('d.txt', 'mine\n');
    answering(/was not started/, 'Stage and Continue');
    await saveAndStage('a.txt');
    await waitFor(() => !rebasing(), 'the rebase to finish').catch((error: Error) => {
      throw new Error(`${error.message}; said ${JSON.stringify(said)}; status ${JSON.stringify(git('status', '--porcelain'))}`);
    });
    assert.equal(git('show', 'HEAD~1:d.txt'), 'mine\n', 'd.txt went into topic 1');
    assert.equal(git('log', '-1', '--format=%s', 'HEAD~1').trim(), 'topic 1');
    assert.equal(git('status', '--porcelain').trim(), '', 'nothing left over');
    // The rebase does not end in silence.
    await waitFor(() => said.some((each) => each.startsWith('info:')), 'the success message');
    assert.ok(said.includes('info: Staged your changes to d.txt and continued the rebase. []'), JSON.stringify(said));
    // The status bar does not say it again beside the toast.
    await settle();
    assert.deepEqual(bar, [], 'no status bar message beside it');
  });

  it('Stash and Continue keeps the file out of the commit, puts it back after and says so', async () => {
    await rebaseStop(1);
    write('d.txt', 'mine\n');
    git('stash', 'clear');
    answering(/was not started/, 'Stash and Continue');
    await saveAndStage('a.txt');
    // Restored, then the entry dropped: both, before anything is read.
    await waitFor(() => !rebasing() && statusOf('d.txt') === ' M' && git('stash', 'list') === '', 'the rebase to finish, d.txt to be back and the entry dropped');
    assert.equal(git('show', 'HEAD~1:d.txt'), 'base\n', 'd.txt stayed out of topic 1');
    assert.equal(git('show', 'HEAD~1:a.txt'), 'resolved\n', 'the staged resolution went in');
    assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'mine\n', 'the edit is back');
    assert.equal(git('stash', 'list'), '', 'the entry was popped');
    await waitFor(() => said.length > 1, 'the success message');
    assert.deepEqual(said.filter((each) => !/was not started/.test(each)), ['info: Continued the rebase in workspace and restored your changes to d.txt. []'], 'the success, past tense');
    await settle();
    assert.deepEqual(bar, [], 'no status bar message beside it');
  });

  it('Stash and Continue that stops at the next conflict keeps the changes in the stash, offers it, and copies a restore that works from a subdirectory', async () => {
    mkdirSync(join(root(), 'sub'), { recursive: true });
    write('sub/s.txt', 'base\n');
    await rebaseStop(1, true);
    write('d.txt', 'mine\n');
    write('sub/s.txt', 'mine\n');
    git('stash', 'clear');
    answering(/was not started/, 'Stash and Continue', [[/stopped before its end/, 'Copy Restore Command']]);
    await saveAndStage('a.txt');
    await waitFor(() => bar.some((each) => /^Copied the command/.test(each)), 'the command to be copied');
    assert.ok(rebasing(), 'stopped on topic 2');
    assert.equal(statusOf('c.txt'), 'UU');
    const kept = git('stash', 'list', '--format=%H').trim();
    assert.match(kept, /^(?:[0-9a-f]{64}|[0-9a-f]{40})$/, 'one entry kept');
    const short = kept.slice(0, 12);
    const named = said.find((each) => /stopped before its end/.test(each)) ?? '';
    // A button, not the command in the prose, and "stopped before its end", not "did not finish".
    assert.equal(named, `warning: Your changes are in the stash ${short}: the rebase stopped before its end. `
      + 'They are restored when the rebase finishes with Continue; if it ends another way, Copy Restore Command gives the command that restores only them. [Show Stash | Drop Stash | Copy Restore Command]');
    const patch = `gongjubao-restore-${kept}.patch`;
    assert.deepEqual(bar, [`Copied the commands that restore the stash ${short}. They leave the file ${patch} in the git directory.`]);
    const command = await vscode.env.clipboard.readText();
    assert.equal(command, `git -C ${root()} --no-pager diff --output=${root()}/.git/${patch} --binary --no-color --no-ext-diff --no-textconv --no-renames -U3 --src-prefix=a/ --dst-prefix=b/ '${kept}^2' ${kept}\n`
      + `git -C ${root()} apply --whitespace=nowarn ${root()}/.git/${patch}`);
    // The rebase finished in a terminal, which restores nothing (only Continue does), then the
    // copied command run from sub/: it restores every file, not only sub/s.txt with exit 0, after which
    // Drop Stash would lose d.txt's change.
    write('c.txt', 'resolved\n');
    git('add', '--', 'c.txt');
    gitWithEnv({ GIT_EDITOR: ':' }, 'rebase', '--continue');
    await settle();
    assert.ok(!rebasing(), 'the rebase finished');
    assert.equal(statusOf('d.txt'), '', 'the control: nothing restored it');
    execFileSync('sh', ['-c', command], { cwd: join(root(), 'sub'), env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
    assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'mine\n', 'd.txt, outside sub/, is restored');
    assert.equal(readFileSync(join(root(), 'sub', 's.txt'), 'utf8'), 'mine\n');
    assert.equal(statusOf('d.txt'), ' M');
  });

  describe('the kept entry restored when the operation finishes later', () => {
    /** Stash and Continue from the first stop, answered with `more` too, and wait for the stop at c.txt and its warning. */
    async function stashToSecondStop(more: readonly [RegExp, string][] = [], last?: () => void, clean = 0): Promise<string> {
      await rebaseStop(1 + clean, true, last, clean);
      write('d.txt', 'mine\n');
      git('stash', 'clear');
      answering(/was not started/, 'Stash and Continue', more);
      await saveAndStage('a.txt');
      await waitFor(() => said.some((each) => /stopped before its end/.test(each)), 'the kept warning');
      assert.ok(rebasing(), 'the control: stopped on topic 2');
      assert.equal(statusOf('c.txt'), 'UU');
      assert.notEqual(readFileSync(join(root(), 'd.txt'), 'utf8'), 'mine\n', 'the control: the edit is in the stash');
      return git('stash', 'list', '--format=%H').trim();
    }

    it('the last Save and Stage of the later stop restores the changes and drops the entry', async () => {
      // On 05f5cffc the entry stayed in the stash and d.txt stayed as HEAD has it.
      await stashToSecondStop();
      said = [];
      await saveAndStage('c.txt');
      await waitFor(() => !rebasing() && statusOf('d.txt') === ' M' && git('stash', 'list') === '', 'the rebase to finish, d.txt to be back and the entry dropped');
      assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'mine\n');
      assert.equal(git('show', 'HEAD:d.txt'), 'base\n', 'd.txt stayed out of both commits');
      await waitFor(() => said.length > 0, 'the success message');
      assert.deepEqual(said, ['info: Continued the rebase in workspace and restored your changes to d.txt. []']);
      await settle();
      assert.deepEqual(bar, [], 'no status bar message beside it');
    });

    it('a manual Continue that ends the rebase restores them too', async () => {
      await stashToSecondStop();
      write('c.txt', 'resolved\n');
      git('add', '--', 'c.txt');
      await settle();
      said = [];
      await vscode.commands.executeCommand('gongjubao.continueOperation', root());
      assert.ok(!rebasing(), 'the rebase finished');
      assert.equal(statusOf('d.txt'), ' M', `d.txt is back: ${JSON.stringify(said)}`);
      assert.equal(git('stash', 'list'), '', 'the entry was dropped');
      assert.deepEqual(said, ['info: Continued the rebase in workspace and restored your changes to d.txt. []']);
    });

    it('changes that do not fit over the later commit stay in the entry, named, and no file changes', async () => {
      // topic 2 edits d.txt's line, which the user changed and left unstaged at the first stop.
      const kept = await stashToSecondStop([], () => write('d.txt', 'theirs\n'));
      said = [];
      await saveAndStage('c.txt');
      await waitFor(() => !rebasing() && said.some((each) => /could not be restored/.test(each)), 'the rebase to finish and the entry to be named');
      const short = kept.slice(0, 12);
      assert.deepEqual(said, [`warning: Continued the rebase in workspace, but your changes could not be restored over the new commits: they are still in the stash ${short}. `
        + 'Once the files allow it, Copy Restore Command gives the command that restores only them. [Show Stash | Drop Stash | Copy Restore Command]']);
      assert.equal(git('stash', 'list', '--format=%H').trim(), kept, 'the entry is kept');
      assert.equal(statusOf('d.txt'), '', 'd.txt as HEAD has it');
      assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'theirs\n');
    });

    it('an entry the user dropped meanwhile is not restored, and nothing is said about it', async () => {
      // The dropped entry's commit is still in the object store: a restore by its id alone would bring it back.
      const kept = await stashToSecondStop();
      git('stash', 'drop', '-q');
      assert.equal(git('cat-file', '-t', kept).trim(), 'commit', 'the control: the dropped entry can still be read');
      said = [];
      await saveAndStage('c.txt');
      // The status bar's line comes after the rebase has ended, once the restore was decided;
      // waiting only for the end read it too early under load (sha256Reftable, insiders). A restore message would
      // come before it, so "nothing is said" is read after it.
      await waitFor(() => !rebasing() && bar.length > 0, 'the rebase to finish and the status bar message');
      await settle();
      assert.equal(statusOf('d.txt'), '', 'd.txt as HEAD has it');
      assert.deepEqual(said, [], 'no warning, no error, no restore message');
      assert.equal(bar.length, 1, JSON.stringify(bar));
      assert.match(bar[0] ?? '', /^Continued the rebase in /, 'the usual status bar message');
    });

    it('an entry kept at a stop is restored by the Continue that ends the rebase after a window reload', async () => {
      await stashToSecondStop();
      const reload = (await api()).reloadConflictMemory;
      assert.ok(reload, 'the control: the test host has the hook');
      reload();
      said = [];
      await saveAndStage('c.txt');
      await waitFor(() => !rebasing() && statusOf('d.txt') === ' M' && git('stash', 'list') === '', 'the rebase to finish, d.txt back and the entry dropped');
      assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'mine\n');
      // The control: without the fix the memory was the window's, so the entry stayed in the stash and d.txt as HEAD has it.
      await waitFor(() => said.some((each) => /restored your changes/.test(each)), 'the success message');
      assert.ok(said.includes('info: Continued the rebase in workspace and restored your changes to d.txt. []'), JSON.stringify(said));
    });

    it('an entry of a rebase aborted in a terminal is not restored by the same rebase started again', async () => {
      const kept = await stashToSecondStop();
      git('rebase', '--abort');
      // Started again the same way: the same `orig-head` and `onto`, a new start.
      try {
        git('rebase', 'up');
      } catch {
        // Stops on topic 1 again.
      }
      assert.equal(statusOf('a.txt'), 'UU', 'the control: the same rebase stopped again');
      said = [];
      await saveAndStage('a.txt');
      await waitFor(() => rebasing() && statusOf('c.txt') === 'UU', 'the stop at c.txt');
      bar = [];
      await saveAndStage('c.txt');
      // What the end says: the status bar's line when nothing was restored, a message when something was.
      await waitFor(() => !rebasing() && (bar.length > 0 || said.some((each) => /restored/.test(each))), 'the rebase to finish and say so');
      await settle();
      assert.deepEqual(bar, ['Continued the rebase in workspace.'], JSON.stringify(said));
      // The control: without the fix the old entry was restored (d.txt ` M`, the entry dropped), or, when it did not fit, reported as not restored.
      assert.equal(statusOf('d.txt'), '', 'd.txt as HEAD has it');
      assert.equal(git('stash', 'list', '--format=%H').trim(), kept, 'the entry is kept');
      assert.ok(!said.some((each) => /restored/.test(each)), JSON.stringify(said));
    });

    it('Abort keeps the entry, restores nothing over the branch it went back to, and says so', async () => {
      const kept = await stashToSecondStop([[/^Abort Rebase will /, 'Abort Rebase']]);
      const window = vscode.window as unknown as Window;
      const pick = window.showQuickPick;
      window.showQuickPick = async (items: unknown) => (await (items as Promise<{ label: string }[]>)).find((item) => item.label === 'Abort Rebase');
      said = [];
      try {
        await vscode.commands.executeCommand('gongjubao.showOperationActions');
      } finally {
        window.showQuickPick = pick;
      }
      assert.ok(!rebasing(), `the rebase was aborted: ${JSON.stringify(said)}`);
      assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'topic');
      assert.equal(statusOf('d.txt'), '', 'nothing restored');
      assert.equal(git('stash', 'list', '--format=%H').trim(), kept, 'the entry is kept');
      const short = kept.slice(0, 12);
      // The confirmation says the entry stays.
      assert.ok(said.some((each) => each.startsWith('warning: Abort Rebase will ') && each.includes(` Your changes in the stash ${short} stay there.`)), JSON.stringify(said));
      await waitFor(() => said.some((each) => /^warning: Aborted/.test(each)), 'the abort to name the entry');
      // No Show Stash, whose Pop and Apply conflict on every resolved file after an abort.
      assert.ok(said.includes(`warning: Aborted the rebase in workspace, so your changes were not restored: they are still in the stash ${short}. `
        + 'Copy Restore Command gives the command that restores only them. [Drop Stash | Copy Restore Command]'), JSON.stringify(said));
      // Not restored by a later rebase that finishes, either.
      said = [];
      await rebaseAgainAndFinish();
      assert.equal(git('stash', 'list', '--format=%H').trim(), kept, 'still kept after another rebase finished');
      assert.ok(!said.some((each) => /restored/.test(each)), JSON.stringify(said));
    });

    it('a Skip that ends the rebase keeps the entry and says so, as an Abort does', async () => {
      const kept = await stashToSecondStop([[/^Skip Commit will /, 'Skip Commit']]);
      const window = vscode.window as unknown as Window;
      const pick = window.showQuickPick;
      window.showQuickPick = async (items: unknown) => (await (items as Promise<{ label: string }[]>)).find((item) => item.label === 'Skip Commit');
      said = [];
      try {
        await vscode.commands.executeCommand('gongjubao.showOperationActions');
      } finally {
        window.showQuickPick = pick;
      }
      assert.ok(!rebasing(), `the Skip ended the rebase: ${JSON.stringify(said)}`);
      assert.equal(statusOf('d.txt'), '', 'nothing restored');
      assert.equal(git('stash', 'list', '--format=%H').trim(), kept, 'the entry is kept');
      const short = kept.slice(0, 12);
      // The control: on main the Skip ended the rebase in silence, the entry left in the stash.
      await waitFor(() => said.some((each) => /^warning: The rebase in .* ended after a Skip/.test(each)), 'the Skip to name the entry');
      assert.ok(said.includes(`warning: The rebase in workspace ended after a Skip, so your changes were not restored: they are still in the stash ${short}. `
        + 'Copy Restore Command gives the command that restores only them. [Drop Stash | Copy Restore Command]'), JSON.stringify(said));
    });

    it('a Skip of a commit before the last, the rest applied cleanly, names the entry without calling it the last commit', async () => {
      // Three commits: the first and second conflict, the third applies cleanly after the Skip of the second.
      const kept = await stashToSecondStop([[/^Skip Commit will /, 'Skip Commit']], undefined, 1);
      const window = vscode.window as unknown as Window;
      const pick = window.showQuickPick;
      window.showQuickPick = async (items: unknown) => (await (items as Promise<{ label: string }[]>)).find((item) => item.label === 'Skip Commit');
      said = [];
      try {
        await vscode.commands.executeCommand('gongjubao.showOperationActions');
      } finally {
        window.showQuickPick = pick;
      }
      assert.ok(!rebasing(), `the Skip and the clean third commit ended the rebase: ${JSON.stringify(said)}`);
      assert.equal(git('log', '-1', '--format=%s').trim(), 'topic 3', 'the control: the third commit was applied');
      assert.equal(statusOf('d.txt'), '', 'nothing restored');
      assert.equal(git('stash', 'list', '--format=%H').trim(), kept, 'the entry is kept');
      const short = kept.slice(0, 12);
      // The control: without the fix "Skipped the last commit of the rebase", though the last commit was applied.
      await waitFor(() => said.some((each) => /stash/.test(each) && /^warning: /.test(each)), 'the Skip to name the entry');
      assert.ok(said.includes(`warning: The rebase in workspace ended after a Skip, so your changes were not restored: they are still in the stash ${short}. `
        + 'Copy Restore Command gives the command that restores only them. [Drop Stash | Copy Restore Command]'), JSON.stringify(said));
    });

    it('two entries kept at two stops of one rebase are restored with one message naming all their files', async () => {
      // Stash and Continue at the first stop (d.txt), then again at the second (a.txt).
      await stashToSecondStop();
      write('a.txt', 'mine too\n');
      said = [];
      await saveAndStage('c.txt');
      await waitFor(() => !rebasing() && statusOf('d.txt') === ' M' && statusOf('a.txt') === ' M' && git('stash', 'list') === '', 'the rebase to finish, both files back and both entries dropped');
      assert.equal(readFileSync(join(root(), 'a.txt'), 'utf8'), 'mine too\n');
      assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'mine\n');
      await waitFor(() => said.some((each) => /restored your changes/.test(each)), 'the success message');
      await settle();
      // One toast, not one per entry (two without the fix). The files sorted.
      const restored = said.filter((each) => /restored your changes/.test(each));
      assert.deepEqual(restored, ['info: Continued the rebase in workspace and restored your changes to a.txt and d.txt. []'], JSON.stringify(said));
    });

    /** topic rebased onto up again, both conflicts resolved, finished with Continue. */
    async function rebaseAgainAndFinish(): Promise<void> {
      try {
        git('rebase', 'up');
      } catch {
        // Stops on topic 1.
      }
      for (const file of ['a.txt', 'c.txt']) {
        if (statusOf(file) !== 'UU') continue;
        write(file, 'resolved\n');
        git('add', '--', file);
        await settle();
        await vscode.commands.executeCommand('gongjubao.continueOperation', root());
      }
      assert.ok(!rebasing(), `the second rebase finished: ${JSON.stringify(said)}`);
    }
  });

  it('Drop Stash on the kept message drops that entry once confirmed, and no other', async () => {
    write('z.txt', 'z\n');
    git('add', 'z.txt');
    commit('z');
    write('z.txt', 'somebody else\'s\n');
    git('stash', 'push', '-q', '-m', 'unrelated');
    const unrelated = git('rev-parse', 'refs/stash').trim();
    await rebaseStop(1, true);
    write('d.txt', 'mine\n');
    answering(/was not started/, 'Stash and Continue', [[/stopped before its end/, 'Drop Stash'], [/^Drop Stash /, 'Drop Stash']]);
    await saveAndStage('a.txt');
    await waitFor(() => said.some((each) => /stopped before its end/.test(each)), 'the stash to be named');
    await waitFor(() => git('stash', 'list', '--format=%H').trim() === unrelated, 'the entry to be dropped');
    assert.ok(said.some((each) => /^warning: Drop Stash [0-9a-f]{12}\? \[Drop Stash\]$/.test(each)), JSON.stringify(said));
  });

  it('the stop\'s Resolve Conflicts lists the next commit\'s conflict, read after the continue', async () => {
    // On ae9e9c50 the button got the repository as it was before the continue's rescan, with no
    // conflict left, and said "There are no conflicted files." instead of listing c.txt.
    await rebaseStop(1, true);
    write('a.txt', 'resolved\n');
    git('add', '--', 'a.txt');
    answering(/stopped at the next conflict/, 'Resolve Conflicts');
    const window = vscode.window as unknown as Window;
    const pick = window.showQuickPick;
    const picked: string[] = [];
    window.showQuickPick = async (items: unknown) => {
      picked.push(...(await (items as Promise<{ label: string }[]>)).map((item) => item.label));
      return undefined;
    };
    try {
      const extension = await api();
      await extension.repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.continueOperation', root());
      await waitFor(() => picked.length > 0 || said.some((each) => /no conflicted files/.test(each)), 'the Resolve Conflicts list or its refusal');
    } finally {
      window.showQuickPick = pick;
    }
    assert.deepEqual(picked, ['c.txt'], `the list: ${JSON.stringify(said)}`);
  });

  /** Ten lines, line `n` replaced by `text` for each pair given. */
  const lines = (...changes: [number, string][]): string =>
    Array.from({ length: 10 }, (_, at) => changes.find(([n]) => n === at + 1)?.[1] ?? String(at + 1)).map((line) => `${line}\n`).join('');

  /**
   * `topic` (commit t1, then `later`) rebased onto `up`, stopped on t1 with f.txt conflicted on line 10.
   * `extra` runs on t1 before it is committed, `laterExtra` on t2.
   */
  async function stopOnF(t1: [number, string][], later: [number, string][], extra: () => void = () => undefined, laterExtra: () => void = () => undefined): Promise<void> {
    write('f.txt', lines());
    write('d.txt', 'base\n');
    git('add', '-A');
    commit('base');
    git('checkout', '-q', '-B', 'up');
    write('f.txt', lines([10, 'up10']));
    commit('up');
    git('checkout', '-q', '-B', 'topic', 'HEAD~1');
    write('f.txt', lines(...t1));
    extra();
    git('add', '-A');
    commit('t1');
    write('f.txt', lines(...later));
    laterExtra();
    commit('t2');
    try {
      git('rebase', 'up');
    } catch {
      // Stops on t1.
    }
    assert.equal(statusOf('f.txt'), 'UU', 'the control: the rebase stopped on f.txt');
  }

  /** Stash and Continue from Save and Stage of f.txt with `resolution`, then wait for the rebase to end. */
  async function stashThrough(resolution: string, more: readonly [RegExp, string][] = []): Promise<void> {
    answering(/was not started/, 'Stash and Continue', more);
    await saveAndStage('f.txt', resolution);
    await waitFor(() => !rebasing(), 'the rebase to finish');
    // The restore runs after the rebase ends; wait for the entry to go or to be named.
    await waitFor(() => git('stash', 'list', '--format=%s').trim().split('\n').every((subject) => !/continue/.test(subject)) || said.length > 1, 'the restore');
  }

  it('the restore leaves an unnamed file as the later commits made it, when one undoes part of the conflicted commit (git-integrity B1 a)', async () => {
    // On 89a20c98 the pop replayed the staged resolution over t2: f.txt came back with t2's undo undone (` M`), said as success.
    await stopOnF([[2, 't2'], [10, 't10']], [[10, 't10']]);
    write('d.txt', 'mine\n');
    await stashThrough(lines([2, 't2'], [10, 't10']));
    assert.equal(git('show', 'HEAD:f.txt'), lines([10, 't10']), 'the control: t2 undid line 2');
    assert.equal(statusOf('f.txt'), '', `f.txt as HEAD has it: ${JSON.stringify(said)}`);
    assert.equal(statusOf('d.txt'), ' M');
    assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'mine\n');
    assert.equal(git('stash', 'list'), '', 'the entry was dropped');
  });

  it('the restore leaves an unnamed file alone when a later commit edits the resolved line (git-integrity B1 b)', async () => {
    // On 89a20c98 the pop conflicted on f.txt (`UU`), a file nobody stashed.
    await stopOnF([[10, 't10']], [[10, 't10b']]);
    write('d.txt', 'mine\n');
    await stashThrough(lines([10, 't10']));
    assert.equal(statusOf('f.txt'), '', `f.txt as HEAD has it: ${JSON.stringify(said)}`);
    assert.equal(statusOf('d.txt'), ' M');
    assert.equal(git('stash', 'list'), '', 'the entry was dropped');
  });

  it('restores an edit of a file the replayed commit adds and an unstaged deletion as unstaged, an untracked file and another stash entry untouched', async () => {
    // Without the fix n.txt came back as an add/add conflict (`AA`) and the deletion staged (`D `).
    write('z.txt', 'z\n');
    git('add', 'z.txt');
    commit('z');
    write('z.txt', 'somebody else\'s\n');
    git('stash', 'push', '-q', '-m', 'unrelated');
    const unrelated = git('rev-parse', 'refs/stash').trim();
    await stopOnF([[10, 't10']], [[1, 'one']], () => write('n.txt', 'n1\n'));
    assert.equal(statusOf('n.txt'), 'A ', 'the control: t1 adds n.txt, staged at the stop');
    write('n.txt', 'n1\nn2\n');
    rmSync(join(root(), 'd.txt'));
    write('u.txt', 'untracked\n');
    await stashThrough(lines([10, 't10']));
    assert.equal(statusOf('n.txt'), ' M', `n.txt: ${JSON.stringify(said)}`);
    assert.equal(readFileSync(join(root(), 'n.txt'), 'utf8'), 'n1\nn2\n');
    assert.equal(statusOf('d.txt'), ' D', 'the deletion is back unstaged');
    assert.equal(statusOf('u.txt'), '??');
    assert.equal(readFileSync(join(root(), 'u.txt'), 'utf8'), 'untracked\n');
    assert.equal(git('stash', 'list', '--format=%H').trim(), unrelated, 'only the other entry is left');
  });

  it('restores under diff.context=0', async () => {
    // On 946fe779 the patch had no context, `git apply` refused it ("patch does not apply") and the entry was kept.
    git('config', 'diff.context', '0');
    try {
      await stopOnF([[10, 't10']], [[1, 'one']], () => write('m.txt', lines()));
      write('m.txt', lines([5, 'mine']));
      await stashThrough(lines([10, 't10']));
      await waitFor(() => said.some((each) => /restored your changes|could not be restored/.test(each)), 'the restore to be said');
      assert.equal(readFileSync(join(root(), 'm.txt'), 'utf8'), lines([5, 'mine']), JSON.stringify(said));
      assert.equal(statusOf('m.txt'), ' M');
      assert.equal(git('stash', 'list'), '', 'the entry was dropped');
    } finally {
      git('config', '--unset', 'diff.context');
    }
  });

  it('keeps the entry and names it when the changes do not fit over the new commits, changing no file', async () => {
    // On 89a20c98 the pop left d.txt conflicted (`UU`).
    // t2 edits d.txt's line, which the user also changed and leaves unstaged.
    await stopOnF([[10, 't10']], [[10, 't10']], () => undefined, () => write('d.txt', 'theirs\n'));
    write('d.txt', 'mine\n');
    await stashThrough(lines([10, 't10']), [[/could not be restored/, 'Show Stash']]);
    await waitFor(() => commands.includes('gongjubao.showStash'), 'Show Stash to be run');
    const kept = git('stash', 'list', '--format=%H').trim();
    assert.match(kept, /^(?:[0-9a-f]{64}|[0-9a-f]{40})$/, 'the entry is kept');
    const short = kept.slice(0, 12);
    // A button, not the command in the prose.
    assert.ok(said.includes(`warning: Continued the rebase in workspace, but your changes could not be restored over the new commits: they are still in the stash ${short}. `
      + 'Once the files allow it, Copy Restore Command gives the command that restores only them. [Show Stash | Drop Stash | Copy Restore Command]'), JSON.stringify(said));
    await settle();
    assert.deepEqual(bar, [], 'no "Continued the rebase" beside the warning');
    assert.equal(statusOf('d.txt'), '', 'd.txt as HEAD has it');
    assert.equal(git('show', `${kept}:d.txt`), 'mine\n', 'the edit is in the entry');
  });

  it('Show Changes focuses the Changes tree and runs nothing', async () => {
    await rebaseStop(1);
    write('d.txt', 'mine\n');
    answering(/was not started/, 'Show Changes');
    const stop = git('rev-parse', 'HEAD').trim();
    await saveAndStage('a.txt');
    await waitFor(() => commands.includes('gongjubao.changes.focus'), 'the Changes tree to be focused');
    assert.equal(git('rev-parse', 'HEAD').trim(), stop, 'nothing was applied');
    assert.equal(statusOf('d.txt'), ' M');
    assert.equal(statusOf('a.txt'), 'M ');
  });

  it('a stash push that fails after making its entry names the entry, with the Git console one click away', async () => {
    // git 2.25 and 2.29 save the entry, then fail ("t.txt: wrong type") on a typechange: played here by
    // the real push answered with that failure. Without the fix the entry went unnamed and no button was offered.
    await rebaseStop(1);
    write('d.txt', 'mine\n');
    git('stash', 'clear');
    const executor = (await api()).repositories.git as unknown as { run: (args: readonly string[], ...rest: unknown[]) => Promise<Record<string, unknown>> };
    const run = executor.run;
    executor.run = async function (this: unknown, args, ...rest) {
      const result = await run.call(this, args, ...rest);
      return args[0] === 'stash' && args[1] === 'push' ? { ...result, exitCode: 1, stderr: 'error: t.txt: wrong type' } : result;
    };
    try {
      answering(/was not started/, 'Stash and Continue', [[/Could not stash/, 'Show Git Console']]);
      await saveAndStage('a.txt');
      await waitFor(() => commands.includes('gongjubao.showConsole'), 'Show Git Console to be run');
    } finally {
      executor.run = run;
    }
    const entry = git('rev-parse', 'refs/stash').trim().slice(0, 12);
    assert.ok(said.includes(`error: Could not stash your changes: t.txt: wrong type. The stash ${entry} was made all the same and may hold your changes staged; check the stash and the staged files before you continue. [Show Stash | Show Git Console]`), JSON.stringify(said));
    assert.ok(rebasing(), 'nothing was continued');
  });

  describe('a step declined on its review page', () => {
    /** Continue from the palette, awaited (it ends when the chosen way has), the step `decline` picks declined. */
    async function declining(decline: (argv: readonly string[]) => boolean, button: string): Promise<{ pages: string[]; said: string[] }> {
      write('a.txt', 'resolved\n');
      git('add', '--', 'a.txt');
      await (await api()).repositories.rescan();
      return cancellingPages(decline, () => vscode.commands.executeCommand('gongjubao.continueOperation', root()), button);
    }

    it('Stage and Continue whose add is declined stages nothing and says nothing more', async () => {
      await rebaseStop(1);
      write('d.txt', 'mine\n');
      const { pages, said: shown } = await declining((argv) => argv[0] === 'add' && argv.includes('d.txt'), 'Stage and Continue');
      assert.ok(pages.some((page) => /^add -- d\.txt$/.test(page)), `the control: the add's page was reached ${JSON.stringify(pages)}`);
      assert.deepEqual(shown.filter((each) => !/was not started/.test(each)), [], 'quiet: a decline is no failure');
      assert.equal(statusOf('d.txt'), ' M', 'd.txt is left unstaged');
      assert.ok(rebasing(), 'the rebase waits');
    });

    it('Stash and Continue whose continue is declined keeps the entry and offers it, and says no failure', async () => {
      await rebaseStop(1);
      write('d.txt', 'mine\n');
      git('stash', 'clear');
      const { pages, said: shown } = await declining((argv) => argv[0] === 'rebase' && argv.includes('--continue'), 'Stash and Continue');
      assert.ok(pages.some((page) => /^rebase --continue$/.test(page)), `the control: the continue's page was reached ${JSON.stringify(pages)}`);
      assert.deepEqual(shown.filter((each) => !/was not started|stopped before its end/.test(each)), [], 'no "Could not continue"');
      assert.ok(shown.some((each) => /stopped before its end/.test(each)), JSON.stringify(shown));
      assert.ok(rebasing(), 'the rebase waits');
      assert.equal(git('show', 'refs/stash:d.txt'), 'mine\n', 'the edit is in the kept entry');
    });
  });
});
