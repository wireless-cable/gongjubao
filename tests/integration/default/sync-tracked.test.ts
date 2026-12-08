import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, root, subcommandOf, withWorkspaceSettings } from '../support/harness';

/**
 * Fetch reads the tracked remote, and a push is retried only after an update that worked.
 *
 * @covers REQ-SYN-001, REQ-SYN-036
 *
 * With remotes `aaa` and the tracked `origin`, Fetch must not run
 * `git fetch aaa`; and after a rejected push, Update and Retry must not push again when
 * the update failed on a conflict. Every assertion is about which git processes ran.
 */
const remote = (...args: string[]) => git('--git-dir', `${root()}-remote.git`, ...args);

async function recording(work: () => Thenable<unknown>): Promise<string[][]> {
  const { repositories } = await api();
  const seen: string[][] = [];
  const watching = repositories.git.observe((record) => seen.push([...record.args]));
  try {
    await work();
  } finally {
    watching.dispose();
  }
  return seen;
}

describe('IT-SYN-001 — Fetch reads the remote the branch tracks', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(() => {
    try {
      git('remote', 'remove', 'aaa');
    } catch {
      // Already gone.
    }
  });

  it('fetches origin, not the first remote in alphabetical order', async () => {
    git('remote', 'add', 'aaa', `${root()}-remote.git`);
    git('branch', '--set-upstream-to', 'origin/main');
    await (await api()).repositories.rescan();
    const seen = await recording(() => vscode.commands.executeCommand('gongjubao.fetch'));
    const fetches = seen.filter((args) => subcommandOf(args) === 'fetch');
    assert.equal(fetches.length, 1, `one fetch; saw ${fetches.map((args) => args.join(' ')).join(' | ')}`);
    assert.ok(fetches[0]?.includes('origin') && !fetches[0]?.includes('aaa'), String(fetches[0]));
  });
});

describe('IT-SYN-040 — Update and Retry pushes again only after an update that worked', function () {
  this.timeout(60_000);
  let seed = '';

  beforeEach(async () => {
    await reset();
    seed = git('rev-parse', 'HEAD').trim();
  });
  afterEach(() => {
    for (const args of [['merge', '--abort'], ['rebase', '--abort'], ['reset', '-q', '--hard', seed]]) {
      try {
        git(...args);
      } catch {
        // Not in that state.
      }
    }
    remote('update-ref', 'refs/heads/main', seed);
  });

  it('does not push a second time when the update hits a conflict', async () => {
    // The remote gets one change to README.md, and the local branch a conflicting one.
    write('README.md', 'theirs\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'remote side');
    git('push', '-q', 'origin', 'main');
    git('reset', '-q', '--hard', seed);
    write('README.md', 'ours\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'local side');
    git('branch', '--set-upstream-to', 'origin/main');
    git('fetch', '-q', 'origin');
    await (await api()).repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const warn = window.showWarningMessage;
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) =>
      items.find((item) => item.label.includes('Push'));
    window.showWarningMessage = async (_text: string, ...items: unknown[]) =>
      items.find((item) => item === 'Update and Retry');
    let seen: string[][];
    try {
      seen = await recording(() => vscode.commands.executeCommand('gongjubao.push'));
    } finally {
      window.showQuickPick = pick;
      window.showWarningMessage = warn;
    }
    const pushes = seen.filter((args) => subcommandOf(args) === 'push');
    const pulls = seen.filter((args) => ['pull', 'merge', 'rebase'].includes(subcommandOf(args)));
    assert.ok(pulls.length > 0, 'the control: the update ran');
    assert.equal(pushes.length, 1, 'the rejected push, and no retry after the failed update');
  });

  it('asks after a rejection, also with a leftover autoUpdateIfPushRejected: true', async () => {
    write('README.md', 'theirs\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'remote side');
    git('push', '-q', 'origin', 'main');
    git('reset', '-q', '--hard', seed);
    write('NOTES.md', 'ours\n');
    git('add', 'NOTES.md');
    git('commit', '-q', '--no-gpg-sign', '-m', 'local side');
    git('branch', '--set-upstream-to', 'origin/main');
    git('fetch', '-q', 'origin');
    await (await api()).repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const warn = window.showWarningMessage;
    const asked: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) =>
      items.find((item) => item.label.includes('Push'));
    window.showWarningMessage = async (text: string) => { asked.push(text); return undefined; };
    let seen: string[][] = [];
    try {
      await withWorkspaceSettings({ 'gongjubao.autoUpdateIfPushRejected': true }, async () => {
        seen = await recording(() => vscode.commands.executeCommand('gongjubao.push'));
      });
    } finally {
      window.showQuickPick = pick;
      window.showWarningMessage = warn;
    }
    assert.equal(seen.filter((args) => subcommandOf(args) === 'push').length, 1, 'the control: the push ran and was rejected');
    assert.ok(asked.some((text) => /Update and try again/.test(text)), `the rejection was not asked: ${JSON.stringify(asked)}`);
    assert.deepEqual(seen.filter((args) => ['pull', 'merge', 'rebase'].includes(subcommandOf(args))), [], 'updated without asking');
  });
});
