import * as assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, git, root, waitFor } from '../support/harness';

/**
 * What a commit or push does is in the Git console while it runs —
 * its start, what it is queued behind, and its hooks' lines as they come — and its notification
 * carries the seconds and Show Git Console.
 *
 * @covers REQ-TW-032
 */
type Task = (progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken) => Thenable<unknown>;

/** The Git console's text, as the Output view holds it: shown, then read as the document it is. */
async function consoleText(): Promise<string> {
  await vscode.commands.executeCommand('gongjubao.showConsole');
  const document = vscode.workspace.textDocuments.find((each) => each.uri.scheme === 'output' && each.uri.path.includes('Git Console'));
  return document?.getText() ?? '';
}

describe('IT-TW-032 — a running commit or push is in the Git console while it runs', function () {
  this.timeout(60_000);
  const remote = () => `${root()}-remote.git`;
  const hook = () => join(root(), '.git', 'hooks', 'pre-push');
  // The remote's main back where the test found it, as the tracking ref: a later push would be a rejection.
  let main = '';
  beforeEach(async () => {
    await reset();
    main = git('--git-dir', remote(), 'rev-parse', 'main').trim();
    await vscode.commands.executeCommand('gongjubao.clearConsole');
  });
  afterEach(() => {
    rmSync(hook(), { force: true });
    git('--git-dir', remote(), 'update-ref', 'refs/heads/main', main);
    git('update-ref', 'refs/remotes/origin/main', main);
  });

  it('writes the hook\'s lines before the push ends, then its end', async () => {
    // Each line carries a marker the command line itself does not, so a match is the hook's output.
    writeFileSync(hook(), '#!/bin/sh\necho "hook: step one" >&2\nsleep 3\necho "hook: step two" >&2\nsleep 2\nexit 0\n', { mode: 0o755 });
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'pushed with a talking hook');
    const head = git('rev-parse', 'HEAD').trim();
    const { repositories } = await api();
    await repositories.rescan();
    let ended = false;
    const watching = repositories.git.observe((record) => { if (record.args.includes('push')) ended = true; });
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, info: window.showInformationMessage };
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    window.showInformationMessage = async () => undefined;
    try {
      const pushing = vscode.commands.executeCommand('gongjubao.push');
      await waitFor(async () => (await consoleText()).includes('hook: step one'), 'the hook\'s first line in the console', 10_000);
      const during = await consoleText();
      assert.equal(ended, false, 'the control: the push was still running');
      assert.match(during, /\$ git .*push --progress.*\n {2}→ running…/, `no start line: ${during}`);
      assert.doesNotMatch(during, /hook: step two/, 'the second line before the hook wrote it');
      await pushing;
    } finally {
      watching.dispose();
      Object.assign(window, { showQuickPick: saved.pick, showInformationMessage: saved.info });
    }
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'main').trim(), head, 'the control: the push reached the remote');
    await waitFor(async () => /→ exit 0 in/.test((await consoleText()).split('hook: step two')[1] ?? ''), 'the end after the hook\'s last line', 5_000);
    const after = await consoleText();
    // Streamed once: the end does not repeat the hook's lines.
    assert.equal(after.split('hook: step one').length - 1, 1, after);
  });

  it('says what a mutation is queued behind, and that it ran after waiting', async () => {
    writeFileSync(hook(), '#!/bin/sh\nsleep 3\nexit 0\n', { mode: 0o755 });
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'held push');
    const { repositories } = await api();
    const cwd = root();
    const executor = repositories.git as unknown as {
      run(args: string[], options: { cwd: string; intent: 'mutate'; onWait?: (ahead: string | null) => void }): Promise<unknown>;
    };
    const held = executor.run(['push', '--end-of-options', 'origin', 'refs/heads/main:refs/heads/main'], { cwd, intent: 'mutate' });
    await waitFor(async () => /\$ git .*push --end-of-options origin/.test(await consoleText()), 'the push to start', 10_000);
    const waits: Array<string | null> = [];
    const queued = executor.run(['tag', 'it-tw-032'], { cwd, intent: 'mutate', onWait: (ahead) => waits.push(ahead) });
    await waitFor(async () => /tag it-tw-032\n {2}→ waiting for git push --end-of-options origin/.test(await consoleText()), 'the queued line', 5_000);
    await Promise.all([held, queued]);
    git('tag', '-d', 'it-tw-032');
    assert.deepEqual(waits, ['git push --end-of-options origin', null]);
    // The full command once, then its later lines by its subcommand.
    // The Output view's document follows the channel asynchronously: wait for the last line, then read the earlier ones.
    await waitFor(async () => /\n {2}\[git tag\] → exit 0 in/.test(await consoleText()), 'the tag\'s end line', 5_000);
    const text = await consoleText();
    assert.equal(text.split(' tag it-tw-032\n').length - 1, 1, `the command line not written once: ${text}`);
    assert.match(text, /\n {2}\[git tag\] → running… \(waited \d[^\n]*\n(?:.*\n)*? {2}\[git tag\] → exit 0 in/, `no started-after-waiting line before the end: ${text}`);
  });

  it('puts the seconds and Show Git Console in the Push notification, and the link opens the console', async () => {
    // Past one tick of the seconds (`PROGRESS_TICK_MS`, 5 s), with nothing said meanwhile.
    writeFileSync(hook(), '#!/bin/sh\nsleep 6\nexit 0\n', { mode: 0o755 });
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'pushed while counting');
    await (await api()).repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, info: window.showInformationMessage, progress: window.withProgress };
    const reported: string[] = [];
    let cancellable: boolean | undefined;
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    window.showInformationMessage = async () => undefined;
    window.withProgress = async (options: vscode.ProgressOptions, task: Task) => {
      if (options.title?.startsWith('Pushing')) cancellable = options.cancellable;
      return task({ report: (value) => { if (options.title?.startsWith('Pushing') && value.message) reported.push(value.message); } }, new vscode.CancellationTokenSource().token);
    };
    try {
      await vscode.commands.executeCommand('gongjubao.push');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showInformationMessage: saved.info, withProgress: saved.progress });
    }
    assert.equal(cancellable, true);
    assert.ok(reported.length > 0 && reported.every((text) => text.endsWith('s\u00a0·\u00a0[Show Git Console](command:gongjubao.showConsole)')), JSON.stringify(reported));
    assert.ok(reported.some((text) => /\b[1-9]\d*s\u00a0·/.test(text)), `no seconds counted while the hook slept: ${JSON.stringify(reported)}`);
    // The link's command opens the console: its document is then open in the Output view.
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await vscode.commands.executeCommand('gongjubao.showConsole');
    await waitFor(() => vscode.workspace.textDocuments.some((each) => each.uri.scheme === 'output' && each.uri.path.includes('Git Console')), 'the console to open');
  });

  it('puts the seconds, Show Git Console and Cancel on the Commit notification', async () => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { progress: window.withProgress };
    const seen: Array<{ title?: string; cancellable?: boolean; messages: string[] }> = [];
    window.withProgress = async (options: vscode.ProgressOptions, task: Task) => {
      const shown = { ...(options.title !== undefined ? { title: options.title } : {}), ...(options.cancellable !== undefined ? { cancellable: options.cancellable } : {}), messages: [] as string[] };
      seen.push(shown);
      return task({ report: (value) => { if (value.message) shown.messages.push(value.message); } }, new vscode.CancellationTokenSource().token);
    };
    try {
      writeFileSync(join(root(), 'it-tw-032.txt'), 'committed\n');
      git('add', '--', 'it-tw-032.txt');
      const { repositories } = await api();
      await repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.openCommitMessage');
      const editor = vscode.window.activeTextEditor;
      assert.ok(editor, 'Open Commit Message should focus an editor');
      await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), 'it-tw-032 commit'));
      await vscode.commands.executeCommand('gongjubao.commit');
      await waitFor(() => git('log', '-1', '--format=%s').trim() === 'it-tw-032 commit', 'the commit');
    } finally {
      window.withProgress = saved.progress;
      await vscode.commands.executeCommand('gongjubao.openCommitMessage');
      const message = vscode.window.activeTextEditor;
      if (message) await message.edit((builder) => builder.replace(new vscode.Range(0, 0, message.document.lineCount, 0), ''));
    }
    const commit = seen.find((each) => each.title === 'Commit');
    assert.ok(commit, JSON.stringify(seen));
    assert.equal(commit.cancellable, true);
    assert.ok(commit.messages.some((text) => /^Committing… — \d+s\u00a0·\u00a0\[Show Git Console\]\(command:gongjubao\.showConsole\)$/.test(text)), JSON.stringify(commit.messages));
  });
});
