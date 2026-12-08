import * as assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, git, root, write, waitFor } from '../support/harness';

/**
 * "it hanged for minutes at pushing … canceled in gongjubao and did git push force with
 * lease myself in the cli and it worked fast". A pre-push hook that leaves a job in the background
 * holds git's output after git has pushed and exited; the Cancel that followed was reported as a
 * cancel, and Push said nothing, though the remote had moved.
 *
 * @covers REQ-SYN-030, REQ-CMT-075
 */
type Task = (progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken) => Thenable<unknown>;

describe('IT-SYN-030 — a push git made is reported as made, Cancel or not', function () {
  this.timeout(60_000);
  const remote = () => `${root()}-remote.git`;
  const hook = () => join(root(), '.git', 'hooks', 'pre-push');
  // The remote's main back where the test found it, as the tracking ref: a later push would be a rejection.
  let main = '';
  beforeEach(async () => { await reset(); main = git('--git-dir', remote(), 'rev-parse', 'main').trim(); });
  afterEach(() => {
    rmSync(hook(), { force: true });
    git('--git-dir', remote(), 'update-ref', 'refs/heads/main', main);
    git('update-ref', 'refs/remotes/origin/main', main);
  });

  it('says Pushed when Cancel comes after git pushed, and does not wait for the hook\'s background job', async () => {
    // The job is killed with the run's process group at the latest; 20 s is far past this test's wait.
    writeFileSync(hook(), '#!/bin/sh\nsleep 20 &\nexit 0\n', { mode: 0o755 });
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'pushed under a held hook');
    const head = git('rev-parse', 'HEAD').trim();
    await (await api()).repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, info: window.showInformationMessage, error: window.showErrorMessage, progress: window.withProgress };
    const said: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    window.withProgress = async (options: vscode.ProgressOptions, task: Task) => {
      const source = new vscode.CancellationTokenSource();
      if (options.title?.startsWith('Pushing')) {
        // Cancel once git has pushed: the remote moved, and git's own work is done.
        void waitFor(() => git('--git-dir', remote(), 'rev-parse', 'main').trim() === head, 'the push').then(() => source.cancel());
      }
      return task({ report: () => undefined }, source.token);
    };
    const started = Date.now();
    try {
      await vscode.commands.executeCommand('gongjubao.push');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showInformationMessage: saved.info, showErrorMessage: saved.error, withProgress: saved.progress });
    }
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'main').trim(), head, 'the control: the push reached the remote');
    assert.ok(said.some((text) => /^Pushed main to origin\./.test(text)), `not reported as pushed: ${JSON.stringify(said)}`);
    assert.ok(Date.now() - started < 10_000, `waited for the hook's job: ${Date.now() - started} ms`);
  });
});

describe('IT-CMT-075 — Commit and Push shows its push, and Cancel stops it', function () {
  this.timeout(60_000);
  const remote = () => `${root()}-remote.git`;
  const hook = () => join(root(), '.git', 'hooks', 'pre-push');
  beforeEach(async () => reset());
  afterEach(async () => {
    rmSync(hook(), { force: true });
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const message = vscode.window.activeTextEditor;
    if (message) await message.edit((builder) => builder.replace(new vscode.Range(0, 0, message.document.lineCount, 0), ''));
    await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', undefined, vscode.ConfigurationTarget.Global);
  });

  it('reports the hook\'s line in a cancellable Pushing notification, and Cancel keeps the commit and sends nothing', async () => {
    // The hook says something, then hangs as an ssh or credential prompt with nowhere to show would.
    writeFileSync(hook(), '#!/bin/sh\necho "pre-push: checking the branch" >&2\nsleep 30\nexit 0\n', { mode: 0o755 });
    await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', 'never', vscode.ConfigurationTarget.Global);
    const before = git('--git-dir', remote(), 'rev-parse', 'main').trim();
    write('held.txt', 'held\n');
    git('add', '--', 'held.txt');
    const { repositories } = await api();
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'Open Commit Message should focus an editor');
    await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), 'held commit'));

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage, progress: window.withProgress };
    const said: string[] = [];
    const titles: string[] = [];
    const reported: string[] = [];
    const record = async (text: string) => { said.push(text); return undefined; };
    Object.assign(window, { showInformationMessage: record, showWarningMessage: record, showErrorMessage: record });
    window.withProgress = async (options: vscode.ProgressOptions, task: Task) => {
      const source = new vscode.CancellationTokenSource();
      if (options.title) titles.push(options.title);
      const pushing = options.title?.startsWith('Pushing') === true;
      return task({
        report: (value) => {
          if (value.message === undefined) return;
          reported.push(value.message);
          // Cancel once the hook has spoken: git is inside the push, waiting on it.
          if (pushing && value.message.includes('checking the branch')) source.cancel();
        },
      }, source.token);
    };
    const started = Date.now();
    try {
      await vscode.commands.executeCommand('gongjubao.commitAndPush');
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error, withProgress: saved.progress });
    }
    assert.equal(git('log', '-1', '--format=%s').trim(), 'held commit', 'the commit is kept');
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'main').trim(), before, 'nothing was pushed');
    assert.ok(titles.some((title) => title === 'Pushing main to origin'), `no Pushing notification: ${JSON.stringify(titles)}`);
    assert.ok(reported.some((text) => text.includes('pre-push: checking the branch')), `the hook's line was not shown: ${JSON.stringify(reported)}`);
    assert.ok(said.some((text) => /could not push: the push was cancelled/.test(text)), `the cancel was not reported: ${JSON.stringify(said)}`);
    assert.ok(Date.now() - started < 20_000, `Cancel did not stop the push: ${Date.now() - started} ms`);
  });
});

describe('IT-CMT-075 — a cancelled Commit says what it made, and pushes nothing', function () {
  this.timeout(90_000);
  const remote = () => `${root()}-remote.git`;
  const hooks = () => ['pre-commit', 'post-commit'].map((name) => join(root(), '.git', 'hooks', name));
  let main = '';
  beforeEach(async () => { await reset(); main = git('--git-dir', remote(), 'rev-parse', 'main').trim(); });
  afterEach(async () => {
    for (const hook of hooks()) rmSync(hook, { force: true });
    git('--git-dir', remote(), 'update-ref', 'refs/heads/main', main);
    git('update-ref', 'refs/remotes/origin/main', main);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const message = vscode.window.activeTextEditor;
    if (message) await message.edit((builder) => builder.replace(new vscode.Range(0, 0, message.document.lineCount, 0), ''));
    await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', undefined, vscode.ConfigurationTarget.Global);
  });

  /** Commit and Push of `held.txt` with `subject`, Commit's notification cancelled when `cancel` resolves. */
  const commitAndPush = async (subject: string, cancel: (reported: string) => Promise<void> | undefined) => {
    await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', 'never', vscode.ConfigurationTarget.Global);
    write('held.txt', `${subject}\n`);
    git('add', '--', 'held.txt');
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'Open Commit Message should focus an editor');
    await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), subject));
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage, progress: window.withProgress };
    const said: string[] = [];
    const titles: string[] = [];
    const record = async (text: string) => { said.push(text); return undefined; };
    Object.assign(window, { showInformationMessage: record, showWarningMessage: record, showErrorMessage: record });
    window.withProgress = async (options: vscode.ProgressOptions, task: Task) => {
      const source = new vscode.CancellationTokenSource();
      if (options.title) titles.push(options.title);
      let asked = false;
      return task({
        report: (value) => {
          if (asked || options.title !== 'Commit' || value.message === undefined) return;
          const when = cancel(value.message);
          if (when) { asked = true; void when.then(() => source.cancel()); }
        },
      }, source.token);
    };
    try {
      await vscode.commands.executeCommand('gongjubao.commitAndPush');
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error, withProgress: saved.progress });
    }
    return { said, titles, editor };
  };

  it('reports a commit cancelled while it waited as not made, though the command ahead moved HEAD', async () => {
    // The command ahead stands in for a Pull: it moves HEAD while Commit waits behind it, and runs on.
    const [preCommit, postCommit] = hooks();
    writeFileSync(preCommit as string, '#!/bin/sh\n[ -n "$HOLD" ] && sleep 3\nexit 0\n', { mode: 0o755 });
    writeFileSync(postCommit as string, '#!/bin/sh\n[ -n "$HOLD" ] && sleep 4\nexit 0\n', { mode: 0o755 });
    const { repositories } = await api();
    // The harness's type of `git.run` leaves out `env`, which the executor takes.
    const run = repositories.git.run as unknown as (args: string[], options: { cwd: string; intent: 'mutate'; env: Record<string, string> }) => Promise<unknown>;
    const ahead = run.call(repositories.git, ['commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'moved ahead'], { cwd: root(), intent: 'mutate', env: { HOLD: '1' } });
    const { said, editor } = await commitAndPush('queued commit', (text) =>
      text.startsWith('Waiting for') ? waitFor(() => git('log', '-1', '--format=%s').trim() === 'moved ahead', 'HEAD moved ahead') : undefined);
    await ahead;
    assert.equal(git('log', '-1', '--format=%s').trim(), 'moved ahead', 'the control: the command ahead moved HEAD');
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'main').trim(), main, 'nothing was pushed');
    assert.ok(!said.some((text) => text.startsWith('Committed')), `reported as committed: ${JSON.stringify(said)}`);
    assert.equal(editor.document.getText().trim(), 'queued commit', 'the message is kept');
    assert.ok(!git('log', '-5', '--format=%s').split('\n').includes('queued commit'), 'no commit was made');
  });

  it('keeps a commit made before Cancel, and does not push it', async () => {
    const [, postCommit] = hooks();
    writeFileSync(postCommit as string, '#!/bin/sh\nsleep 30\nexit 0\n', { mode: 0o755 });
    const started = Date.now();
    const { said, titles } = await commitAndPush('made then cancelled', () =>
      waitFor(() => git('log', '-1', '--format=%s').trim() === 'made then cancelled', 'the commit'));
    assert.equal(git('log', '-1', '--format=%s').trim(), 'made then cancelled', 'the commit is kept');
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'main').trim(), main, 'nothing was pushed');
    assert.ok(!titles.some((title) => title.startsWith('Pushing')), `a push was started: ${JSON.stringify(titles)}`);
    assert.ok(said.some((text) => /not pushed: Commit was cancelled/.test(text)), `not reported: ${JSON.stringify(said)}`);
    assert.ok(!said.some((text) => /could not push/.test(text)), `reported as a failure: ${JSON.stringify(said)}`);
    assert.ok(Date.now() - started < 20_000, `Cancel did not stop the hook: ${Date.now() - started} ms`);
  });

  it('kills a hook that ignores Ctrl+C after 10 s, and says to check the working tree and the stashes', async () => {
    const [preCommit] = hooks();
    const marker = join(root(), '.git', 'hook-started');
    rmSync(marker, { force: true });
    writeFileSync(preCommit as string, `#!/bin/sh\ntrap '' INT\ntouch '${marker}'\nsleep 40\nexit 0\n`, { mode: 0o755 });
    const before = git('rev-parse', 'HEAD').trim();
    const started = Date.now();
    const { said } = await commitAndPush('killed hook', () => waitFor(() => existsSync(marker), 'the hook'));
    const took = Date.now() - started;
    rmSync(marker, { force: true });
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'nothing was committed');
    assert.ok(took >= 10_000, `killed before the 10 s: ${took} ms`);
    assert.ok(took < 30_000, `not killed: ${took} ms`);
    assert.ok(said.some((text) => /killed/.test(text) && /git stash list/.test(text)), `not said: ${JSON.stringify(said)}`);
  });
});
