import * as assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { skipBecause, api, reset, git, root, write, waitFor } from '../support/harness';
import { PUSH_TAG_MODE_LABELS } from '../../../src/core/sync/push';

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
  const remoteHook = (name: string) => join(remote(), 'hooks', name);
  // The remote's main back where the test found it, as the tracking ref: a later push would be a rejection.
  let main = '';
  beforeEach(async () => { await reset(); main = git('--git-dir', remote(), 'rev-parse', 'main').trim(); });
  afterEach(() => {
    for (const file of [hook(), remoteHook('post-receive'), remoteHook('pre-receive')]) rmSync(file, { force: true });
    git('--git-dir', remote(), 'update-ref', 'refs/heads/main', main);
    git('update-ref', 'refs/remotes/origin/main', main);
  });

  /** Push of one new commit, `rows` picked in its review one after another, its notification cancelled once `when` holds; what was said, and how long it took. */
  const pushAndCancel = async (when: (head: string) => boolean, what: string, rows = ['$(cloud-upload) Push']) => {
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'pushed, then cancelled');
    const head = git('rev-parse', 'HEAD').trim();
    await (await api()).repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage, progress: window.withProgress };
    const said: string[] = [];
    const picks = [...rows];
    const record = async (text: string) => { said.push(text); return undefined; };
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label === picks[0] && picks.shift());
    Object.assign(window, { showInformationMessage: record, showWarningMessage: record, showErrorMessage: record });
    window.withProgress = async (options: vscode.ProgressOptions, task: Task) => {
      const source = new vscode.CancellationTokenSource();
      if (options.title?.startsWith('Pushing')) void waitFor(() => when(head), what).then(() => source.cancel());
      return task({ report: () => undefined }, source.token);
    };
    const started = Date.now();
    try {
      await vscode.commands.executeCommand('gongjubao.push');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error, withProgress: saved.progress });
    }
    return { head, said, took: Date.now() - started };
  };
  const remoteMain = () => git('--git-dir', remote(), 'rev-parse', 'main').trim();

  it('says Pushed when Cancel comes after git pushed, and does not wait for the hook\'s background job', async () => {
    // The job is killed with the run's process group at the latest; 20 s is far past this test's wait.
    writeFileSync(hook(), '#!/bin/sh\nsleep 20 &\nexit 0\n', { mode: 0o755 });
    const executor = (await api()).repositories.git as unknown as { diagnostics(): { running: { argv: string[]; exitedMsAgo: number | null }[] } };
    // Cancel once git itself has ended and only the hook's job holds its output.
    const { head, said, took } = await pushAndCancel(
      () => executor.diagnostics().running.some((run) => run.argv.includes('push') && run.exitedMsAgo !== null), 'git\'s own end, its output still held');
    assert.equal(remoteMain(), head, 'the control: the push reached the remote');
    // Not the words of a Cancel that stopped git: the remote was not asked.
    assert.deepEqual(said, ['Pushed main to origin.']);
    assert.ok(took < 10_000, `waited for the hook's job: ${took} ms`);
  });

  it('ends at Cancel when the read before the push never ends: nothing is pushed, that read is told, and the next push runs', async () => {
    const git = (await api()).repositories.git as unknown as { run: (args: readonly string[], options: { signal?: AbortSignal }) => Promise<unknown> };
    const own = Object.getOwnPropertyDescriptor(git, 'run');
    const run = git.run.bind(git);
    // A git that answers nothing, for the read of the commit about to be pushed.
    let held: { signal?: AbortSignal } | undefined;
    git.run = (args, options) => {
      if (args.join(' ') !== 'rev-parse --verify --end-of-options refs/heads/main') return run(args, options);
      held = options;
      return new Promise(() => undefined);
    };
    try {
      const { said, took } = await pushAndCancel(() => held !== undefined, 'the read before the push');
      assert.deepEqual(said, []);
      assert.equal(held?.signal?.aborted, true, 'the read was not told of the Cancel');
      assert.equal(remoteMain(), main, 'nothing was pushed');
      assert.ok(took < 10_000, `waited for the read: ${took} ms`);
    } finally {
      if (own) Object.defineProperty(git, 'run', own); else delete (git as { run?: unknown }).run;
    }
    const next = await (await api()).repositories.git.run(['push', '--end-of-options', 'origin', 'refs/heads/main:refs/heads/main'], { cwd: root(), intent: 'mutate' });
    assert.equal(next.exitCode, 0, `the control: the next push runs: ${next.stderr}`);
    assert.notEqual(remoteMain(), main, 'the control: the next push reached the remote');
  });

  it('says Pushed when Cancel stops git after the remote moved, while the remote\'s own hook still runs', async () => {
    writeFileSync(remoteHook('post-receive'), '#!/bin/sh\nsleep 20\n', { mode: 0o755 });
    const { head, said, took } = await pushAndCancel((pushed) => remoteMain() === pushed, 'the push');
    assert.equal(remoteMain(), head, 'the control: the push reached the remote');
    assert.deepEqual(said, ['Pushed main to origin. Cancel came too late to stop it. Fetch to see the push here.']);
    assert.ok(took < 10_000, `waited for the remote's hook: ${took} ms`);
  });

  it('says Pushed when the local branch moved on while the push ran', async () => {
    writeFileSync(remoteHook('post-receive'), '#!/bin/sh\nsleep 20\n', { mode: 0o755 });
    const { head, said } = await pushAndCancel((pushed) => {
      if (remoteMain() !== pushed) return false;
      git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'made while the push ran');
      return true;
    }, 'the push');
    assert.notEqual(git('rev-parse', 'main').trim(), head, 'the control: the branch moved on');
    assert.deepEqual(said, ['Pushed main to origin. Cancel came too late to stop it. Fetch to see the push here.']);
  });

  it('says the remote may have the commits when Cancel comes after git sent them and before the remote moved', async () => {
    const reached = join(remote(), 'pre-receive-reached');
    writeFileSync(remoteHook('pre-receive'), `#!/bin/sh\n: > '${reached}'\nsleep 20\n`, { mode: 0o755 });
    try {
      const { said, took } = await pushAndCancel(() => existsSync(reached), 'the remote\'s hook');
      assert.equal(remoteMain(), main, 'the control: the remote did not move');
      assert.deepEqual(said, ['The push was cancelled, but origin may already have the commits. Fetch to find out.']);
      assert.ok(took < 10_000, `waited for the remote's hook: ${took} ms`);
    } finally {
      rmSync(reached, { force: true });
    }
  });

  it('asks the push URL, not a fetch URL that is another server and has the commit already', async () => {
    const reached = join(remote(), 'pre-receive-reached');
    const other = `${root()}-fetched.git`;
    const url = git('config', 'remote.origin.url').trim();
    writeFileSync(remoteHook('pre-receive'), `#!/bin/sh\n: > '${reached}'\nsleep 20\n`, { mode: 0o755 });
    git('init', '-q', '--bare', other);
    git('config', 'remote.origin.pushurl', remote());
    git('config', 'remote.origin.url', other);
    try {
      const { head, said } = await pushAndCancel((pushed) => {
        if (!existsSync(reached)) return false;
        git('push', '-q', '--no-verify', other, `${pushed}:refs/heads/main`);
        return true;
      }, 'the remote\'s hook');
      assert.equal(git('ls-remote', 'origin', 'refs/heads/main').split('\t')[0], head, 'the control: the fetch URL has the commit');
      assert.equal(remoteMain(), main, 'the control: the push URL does not');
      assert.deepEqual(said, ['The push was cancelled, but origin may already have the commits.']);
    } finally {
      git('config', '--unset', 'remote.origin.pushurl');
      git('config', 'remote.origin.url', url);
      for (const path of [reached, other]) rmSync(path, { recursive: true, force: true });
    }
  });

  it('says the remote may have them when tags were asked for too, as only the branch was looked up', async () => {
    writeFileSync(remoteHook('post-receive'), '#!/bin/sh\nsleep 20\n', { mode: 0o755 });
    const { said } = await pushAndCancel((pushed) => remoteMain() === pushed, 'the push',
      ['$(tag) Push tags…', PUSH_TAG_MODE_LABELS.currentBranch, '$(cloud-upload) Push']);
    assert.deepEqual(said, ['The push was cancelled, but origin may already have the commits. Fetch to find out.']);
  });

  /** The remote pushed to over `ssh`: a program that writes down how it was called, then runs git here. `reply` runs before `ls-remote`'s. */
  const overSsh = async (reply: string, body: (calls: () => string[]) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-ssh-'));
    const log = join(dir, 'log');
    // Named `ssh`, so that git takes it for OpenSSH and does not probe it.
    writeFileSync(join(dir, 'ssh'), `#!/bin/sh
for last; do :; done
echo "askpass=\${GIT_ASKPASS-unset} $*" >> '${log}'
case "$last" in *upload-pack*) ${reply} ;; esac
exec sh -c "$last"
`, { mode: 0o755 });
    git('config', 'core.sshCommand', `'${join(dir, 'ssh')}' -o Mark=own`);
    git('config', 'remote.origin.pushurl', `ssh://remote.invalid${remote()}`);
    writeFileSync(remoteHook('post-receive'), '#!/bin/sh\nsleep 20\n', { mode: 0o755 });
    try {
      await body(() => readFileSync(log, 'utf8').trim().split('\n'));
    } finally {
      git('config', '--unset', 'core.sshCommand');
      git('config', '--unset', 'remote.origin.pushurl');
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('asks an ssh remote with the user\'s own ssh command, and so that nothing can prompt', () => overSsh(':', async (calls) => {
    const { said } = await pushAndCancel((pushed) => remoteMain() === pushed, 'the push');
    const asked = calls().filter((line) => line.includes('upload-pack'));
    assert.equal(asked.length, 1, `the control: the remote was asked: ${JSON.stringify(calls())}`);
    assert.match(asked[0] as string, /^askpass= -o Mark=own -o BatchMode=yes /);
    assert.ok(calls().some((line) => line.includes('receive-pack') && !line.includes('BatchMode')), 'the push itself is as the user set it');
    assert.deepEqual(said, ['Pushed main to origin. Cancel came too late to stop it.']);
  }));

  it('answers within its 5 s when a process outside git\'s group holds the output of the question', function () {
    // `setsid` takes the process out of the group that a Cancel or a timeout ends.
    if (process.platform !== 'linux') skipBecause(this, 'setsid is a Linux program');
    return overSsh('setsid sleep 30 & sleep 30', async (calls) => {
      const { said, took } = await pushAndCancel((pushed) => remoteMain() === pushed, 'the push');
      assert.ok(calls().some((line) => line.includes('upload-pack')), 'the control: the remote was asked');
      assert.ok(took < 15_000, `waited for the process: ${took} ms`);
      assert.deepEqual(said, ['The push was cancelled, but origin may already have the commits.']);
    });
  });

  it('says nothing when Cancel comes before git sent anything, though a hook printed a line that starts with Total', async () => {
    const reached = join(root(), '.git', 'pre-push-reached');
    writeFileSync(hook(), `#!/bin/sh\necho 'Total 5 tests' >&2\n: > '${reached}'\nsleep 20\n`, { mode: 0o755 });
    try {
      const { said } = await pushAndCancel(() => existsSync(reached), 'the hook');
      assert.equal(remoteMain(), main, 'nothing was pushed');
      assert.deepEqual(said, []);
    } finally {
      rmSync(reached, { force: true });
    }
  });
});

describe('IT-CMT-075 — Commit and Push shows its push, and Cancel stops it', function () {
  this.timeout(60_000);
  const remote = () => `${root()}-remote.git`;
  const hook = () => join(root(), '.git', 'hooks', 'pre-push');
  const postReceive = () => join(remote(), 'hooks', 'post-receive');
  // The remote's main back where the test found it, as the tracking ref: a later push would be a rejection.
  let main = '';
  beforeEach(async () => { await reset(); main = git('--git-dir', remote(), 'rev-parse', 'main').trim(); });
  afterEach(async () => {
    for (const file of [hook(), postReceive()]) rmSync(file, { force: true });
    git('--git-dir', remote(), 'update-ref', 'refs/heads/main', main);
    git('update-ref', 'refs/remotes/origin/main', main);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const message = vscode.window.activeTextEditor;
    if (message) await message.edit((builder) => builder.replace(new vscode.Range(0, 0, message.document.lineCount, 0), ''));
    await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', undefined, vscode.ConfigurationTarget.Global);
  });

  /** Commit and Push of one file; `watch` gets the push's Cancel and answers each line its notification shows. */
  const commitAndPush = async (watch: (cancel: () => void) => (line: string) => void) => {
    await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', 'never', vscode.ConfigurationTarget.Global);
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
      const line = options.title?.startsWith('Pushing') ? watch(() => source.cancel()) : () => undefined;
      return task({
        report: (value) => {
          if (value.message === undefined) return;
          reported.push(value.message);
          line(value.message);
        },
      }, source.token);
    };
    const started = Date.now();
    try {
      await vscode.commands.executeCommand('gongjubao.commitAndPush');
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error, withProgress: saved.progress });
    }
    return { said, titles, reported, took: Date.now() - started };
  };

  it('reports the hook\'s line in a cancellable Pushing notification, and Cancel keeps the commit and sends nothing', async () => {
    // The hook says something, then hangs as an ssh or credential prompt with nowhere to show would.
    writeFileSync(hook(), '#!/bin/sh\necho "pre-push: checking the branch" >&2\nsleep 30\nexit 0\n', { mode: 0o755 });
    // Cancel once the hook has spoken: git is inside the push, waiting on it.
    const { said, titles, reported, took } = await commitAndPush((cancel) => (line) => { if (line.includes('checking the branch')) cancel(); });
    assert.equal(git('log', '-1', '--format=%s').trim(), 'held commit', 'the commit is kept');
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'main').trim(), main, 'nothing was pushed');
    assert.ok(titles.some((title) => title === 'Pushing main to origin'), `no Pushing notification: ${JSON.stringify(titles)}`);
    assert.ok(reported.some((text) => text.includes('pre-push: checking the branch')), `the hook's line was not shown: ${JSON.stringify(reported)}`);
    assert.ok(said.some((text) => /could not push: the push was cancelled/.test(text)), `the cancel was not reported: ${JSON.stringify(said)}`);
    assert.ok(took < 20_000, `Cancel did not stop the push: ${took} ms`);
  });

  it('says that the commit was not made when a hook refuses it, and that it was made when only the push fails', async () => {
    const label = ((await api()).repositories as unknown as { atRoot(root: string): { identity: { label: string } } | undefined }).atRoot(root())?.identity.label;
    const refuse = join(root(), '.git', 'hooks', 'pre-commit');
    const before = git('rev-parse', 'HEAD').trim();
    writeFileSync(refuse, '#!/bin/sh\necho "no commit today" >&2\nexit 1\n', { mode: 0o755 });
    try {
      const { said } = await commitAndPush(() => () => undefined);
      assert.equal(git('rev-parse', 'HEAD').trim(), before, 'the control: no commit was made');
      assert.deepEqual(said, [`Could not commit in ${label}. no commit today`]);
    } finally {
      rmSync(refuse, { force: true });
    }
    writeFileSync(hook(), '#!/bin/sh\necho "no push today" >&2\nexit 1\n', { mode: 0o755 });
    const { said } = await commitAndPush(() => () => undefined);
    const hash = git('rev-parse', '--short', 'HEAD').trim();
    assert.equal(git('log', '-1', '--format=%s').trim(), 'held commit', 'the control: the commit was made');
    assert.deepEqual(said, [`Committed — ${label} — ${hash}  1 file — could not push: no push today`]);
  });

  it('says that the commit was made when its push throws', async () => {
    const { repositories } = await api();
    const label = (repositories as unknown as { atRoot(root: string): { identity: { label: string } } | undefined }).atRoot(root())?.identity.label;
    const executor = repositories.git as unknown as { run: (args: readonly string[], options: unknown) => Promise<unknown> };
    const own = Object.getOwnPropertyDescriptor(executor, 'run');
    const run = executor.run.bind(executor);
    let thrown = 0;
    executor.run = (args, options) => {
      if (args[0] !== 'push') return run(args, options);
      thrown += 1;
      return Promise.reject(new Error('the push broke.'));
    };
    let said: string[];
    try {
      ({ said } = await commitAndPush(() => () => undefined));
    } finally {
      if (own) Object.defineProperty(executor, 'run', own); else delete (executor as { run?: unknown }).run;
    }
    assert.equal(thrown, 1, 'the control: the push threw');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'held commit', 'the control: the commit was made');
    assert.deepEqual(said, [`Committed — ${label} — ${git('rev-parse', '--short', 'HEAD').trim()}  1 file — could not push: the push broke`]);
  });

  it('reports the push as made when Cancel stops git after the remote moved', async () => {
    writeFileSync(postReceive(), '#!/bin/sh\nsleep 20\n', { mode: 0o755 });
    const remoteMain = () => git('--git-dir', remote(), 'rev-parse', 'main').trim();
    const { said, took } = await commitAndPush((cancel) => { void waitFor(() => remoteMain() !== main, 'the push').then(cancel); return () => undefined; });
    assert.equal(remoteMain(), git('rev-parse', 'HEAD').trim(), 'the control: the push reached the remote');
    assert.ok(said.some((text) => text.startsWith('Committed')), `the commit was not reported: ${JSON.stringify(said)}`);
    assert.ok(said.some((text) => /1 file — pushed$/m.test(text)), `not reported as pushed: ${JSON.stringify(said)}`);
    assert.ok(took < 10_000, `waited for the remote's hook: ${took} ms`);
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
