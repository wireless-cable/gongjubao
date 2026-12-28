import * as assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, git, root, dropBackupRefs } from '../support/harness';

/**
 * IT-RWR-064 — Modify and Drop of a pushed commit: a warning, the rewrite, Force Push… offered, and a plain push's
 * rejection that does not offer the update that would undo it.
 *
 * @covers REQ-RWR-064
 *
 * The fixture's `origin` is a bare repository beside it (`<root>-remote.git`); the branch is `work` (main is protected).
 */
describe('IT-RWR-064 — a pushed commit is modified or dropped after a warning', function () {
  this.timeout(60_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { warn: window.showWarningMessage, info: window.showInformationMessage, pick: window.showQuickPick };
  let asked: string[];
  let details: string[];
  let told: Array<{ text: string; items: string[] }>;
  let answer: (text: string, items: string[]) => string | undefined;
  let start: string;
  const remote = (...args: string[]) => git('--git-dir', `${root()}-remote.git`, ...args);
  const subjects = () => git('log', '--format=%s', `${start}..HEAD`).trim().split('\n').filter(Boolean);
  const rebasing = () => existsSync(join(root(), git('rev-parse', '--git-path', 'rebase-merge').trim()));
  const commit = (path: string, content: string, subject: string): string => {
    write(path, content);
    git('add', '--', path);
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
    return git('rev-parse', 'HEAD').trim();
  };
  const settings = () => vscode.workspace.getConfiguration('gongjubao');

  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-B', 'work');
    commit('a.txt', 'a1\n', 'A');
    commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    git('push', '-q', '-u', 'origin', 'work');
    await (await api()).repositories.rescan();
    asked = [];
    details = [];
    told = [];
    answer = () => undefined;
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      asked.push(text);
      const options = rest[0] as { detail?: string } | undefined;
      if (typeof options === 'object' && options?.detail) details.push(options.detail);
      return answer(text, rest.filter((each): each is string => typeof each === 'string'));
    };
    window.showInformationMessage = async (text: string, ...rest: unknown[]) => {
      told.push({ text, items: rest.filter((each): each is string => typeof each === 'string') });
      return undefined;
    };
  });
  afterEach(async () => {
    window.showWarningMessage = saved.warn;
    window.showInformationMessage = saved.info;
    window.showQuickPick = saved.pick;
    await settings().update('confirmDropCommits', undefined, vscode.ConfigurationTarget.Global);
    try {
      git('rebase', '--abort');
    } catch {
      // None.
    }
    git('checkout', '-q', '--force', 'main');
    git('branch', '-D', 'work');
    try {
      remote('update-ref', '-d', 'refs/heads/work');
    } catch {
      // Not there.
    }
    git('update-ref', '-d', 'refs/remotes/origin/work');
    git('reset', '-q', '--hard', start);
    dropBackupRefs();
    await (await api()).repositories.rescan();
  });

  it('warns before a Modify of a pushed commit, Cancel changes nothing, Modify Anyway modifies it and offers Force Push…', async () => {
    const b = git('rev-parse', 'HEAD~1').trim();
    const pushedTip = git('rev-parse', 'HEAD').trim();
    await vscode.commands.executeCommand('gongjubao.modifyCommit', b);
    // The fact is the modal's title, the rest its detail.
    assert.equal(asked[0], `${b.slice(0, 8)} is already on origin/work.`);
    assert.equal(details[0], 'Modifying it rewrites it and the 1 commit after it; publishing the result needs a force push to origin/work, which overwrites what the remote has and breaks anyone who has already pulled it.');
    assert.equal(rebasing(), false, 'Cancel: nothing started');

    answer = (_text, items) => items.find((item) => item === 'Modify Anyway');
    await vscode.commands.executeCommand('gongjubao.modifyCommit', b);
    await (await api()).repositories.rescan();
    assert.equal(rebasing(), true, `Modify Anyway: the Modify started: ${asked.join(' | ')}`);
    write('b.txt', 'b2\n');
    git('add', '--', 'b.txt');
    await ((await api()) as unknown as { messageView: { receive(message: unknown): Promise<void> } }).messageView.receive({ type: 'edit', text: 'B changed' });
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => !rebasing() && subjects()[1] === 'B changed', `the replay: ${asked.join(' | ')}`);
    const isDone = (each: { text: string }) => each.text.startsWith(`Modified ${b.slice(0, 8)}`);
    await waitFor(() => told.some(isDone), `the notification: ${JSON.stringify(told)}`);
    const done = told.find(isDone)!;
    assert.match(done.text, /work and origin\/work have diverged; publish with a force push\./);
    assert.equal(done.items[0], 'Force Push…');
    assert.equal(remote('rev-parse', 'work').trim(), pushedTip, 'nothing was pushed');

    // A plain push is rejected; its message does not offer the update that would bring B back.
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    asked = [];
    let offered: string[] | undefined;
    answer = (text, items) => {
      if (text.includes('was rewritten here')) offered = items;
      return undefined;
    };
    await vscode.commands.executeCommand('gongjubao.push');
    await waitFor(() => offered !== undefined, `the rejection: ${asked.join(' | ')}`);
    // work is not protected, so the force push is offered, and only it.
    assert.deepEqual(offered, ['Force push anyway']);
    assert.equal(asked.find((text) => text.includes('was rewritten here')), 'work was rewritten here after it was pushed, so origin/work still has the old commits. Updating would bring them back; publish the rewrite with a force push, or leave it as it is.');
  });

  it('asks before dropping a pushed commit even with confirmDropCommits off, and Drop Anyway drops it', async () => {
    await settings().update('confirmDropCommits', false, vscode.ConfigurationTarget.Global);
    const b = git('rev-parse', 'HEAD~1').trim();
    answer = (_text, items) => items.find((item) => item === 'Drop Anyway');
    await vscode.commands.executeCommand('gongjubao.dropCommits', b);
    assert.equal(asked[0], `${b.slice(0, 8)} is already on origin/work.`);
    assert.equal(details[0], 'Dropping it rewrites the 1 commit after it; publishing the result needs a force push to origin/work, which overwrites what the remote has and breaks anyone who has already pulled it.');
    await waitFor(() => subjects().join(' ') === 'C A', `the drop: ${asked.join(' | ')}`);
    await waitFor(() => told.some((each) => each.items[0] === 'Force Push…'), `Force Push… offered: ${JSON.stringify(told)}`);
  });

  it('knows the rewrite also when the fetch refspec puts the remote branch under another name', async () => {
    const standard = git('config', '--get-all', 'remote.origin.fetch').trim();
    git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/mirror/*');
    try {
      git('update-ref', '-d', 'refs/remotes/origin/work');
      git('fetch', '-q', 'origin');
      await (await api()).repositories.rescan();
      answer = (_text, items) => items.find((item) => item === 'Drop Anyway');
      await vscode.commands.executeCommand('gongjubao.dropCommits', git('rev-parse', 'HEAD~1').trim());
      await waitFor(() => subjects().join(' ') === 'C A', `the drop: ${asked.join(' | ')}`);
      window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
      asked = [];
      await vscode.commands.executeCommand('gongjubao.push');
      await waitFor(() => asked.length > 0, 'the rejection');
      assert.match(asked.join(' | '), /work was rewritten here after it was pushed/);
    } finally {
      git('config', 'remote.origin.fetch', standard);
      for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/remotes/mirror').split('\n').filter(Boolean)) git('update-ref', '-d', ref);
      git('fetch', '-q', 'origin');
    }
  });

  it('still refuses every other rewrite of a pushed commit', async () => {
    await vscode.commands.executeCommand('gongjubao.interactiveRebase', git('rev-parse', 'HEAD~1').trim());
    assert.match(asked[0] ?? '', /^Cannot Interactively Rebase from Here…: [0-9a-f]{8} is already on the upstream/);
    assert.deepEqual(subjects(), ['C', 'B', 'A']);
  });
});
