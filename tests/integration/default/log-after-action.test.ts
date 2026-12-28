import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, git, reset, root, waitFor, withGatedGit, write, giveBackViews, showStub } from '../support/harness';

/**
 * IT-GIT-011 — after a git action, the Log shows the state the action left.
 *
 * @covers REQ-GIT-011, REQ-LOG-141
 *
 * Reported: a rebase onto a remote branch from the Branches view left the Log on an in-between
 * state of the rebase until a manual refresh. Found: with uncommitted changes, Stash and Continue
 * sets them aside in `refs/stash`, whose parent is the branch before the rebase. The Log drew the old commits and the
 * entry beside the new ones, and the pop after it moved only that ref. The Log leaves the ref out now. The pop is held
 * by a gated git until the Log has drawn the rebase, so the order is the same on every run.
 *
 * The second case holds the rebase in a `post-checkout` hook (git runs it once, as the rebase
 * starts, HEAD detached at the new base), so the Log draws the in-between state before the rebase
 * goes on; the third stops the rebase on a conflict. Every hold ends by removing a file, never on a
 * timer. The oracle is `git log --all` without the stash after the action; the control is that it differs from the
 * rows drawn before.
 */
describe('IT-GIT-011 — after a git action, the Log shows the state the action left', function () {
  after(giveBackViews);
  this.timeout(60_000);

  const gitDir = () => join(root(), '.git');
  const hook = () => join(gitDir(), 'hooks', 'post-checkout');
  const held = () => join(gitDir(), 'it-git-011-held');
  const reached = () => join(gitDir(), 'it-git-011-reached');

  /** A webview that records what the extension posts to it. */
  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    return {
      posted,
      view: {
        visible: true,
        webview: {
          options: {},
          html: '',
          cspSource: 'self',
          asWebviewUri: (uri: vscode.Uri) => uri,
          onDidReceiveMessage: () => ({ dispose: () => undefined }),
          postMessage: (message: Record<string, unknown>) => {
            posted.push(message);
            return Promise.resolve(true);
          },
        },
        onDidChangeVisibility: new vscode.EventEmitter<void>().event,
        onDidDispose: new vscode.EventEmitter<void>().event,
        show: () => undefined,
      },
    };
  };

  /** The hashes of the rows on screen: the last `graph` and the `appendGraph` slices after it. */
  const rowsOf = (posted: readonly Record<string, unknown>[]): string[] => {
    const start = posted.map((message) => message.kind).lastIndexOf('graph');
    if (start < 0) return [];
    return posted.slice(start)
      .filter((message) => message.kind === 'graph' || message.kind === 'appendGraph')
      .flatMap((message) => (message.rows as { hash: string }[]).map((row) => row.hash));
  };
  const oracle = () => git('log', '--exclude=refs/stash', '--all', '--date-order', '--format=%H').split('\n').filter(Boolean);

  /** Open the Branches popup, pick `refName`, then `action`; the options list is answered with none. */
  async function branchAction(refName: string, action: string): Promise<void> {
    type Item = { ref?: { name: string }; id?: string };
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const create = window.createQuickPick;
    const none = () => ({ dispose: () => undefined });
    window.createQuickPick = () => {
      let accept = () => undefined as unknown;
      const picker = {
        items: [] as Item[], selectedItems: [] as Item[], buttons: [] as unknown[],
        title: '', placeholder: '', matchOnDescription: false, matchOnDetail: false,
        onDidTriggerButton: none, onDidTriggerItemButton: none, onDidHide: none,
        onDidAccept: (listener: () => unknown) => { accept = listener; return none(); },
        show: () => {
          picker.selectedItems = picker.items.filter((item) => item.ref?.name === refName);
          accept();
        },
        dispose: () => undefined,
      };
      return picker;
    };
    window.showQuickPick = async (items: readonly Item[], options?: { canPickMany?: boolean }) =>
      (options?.canPickMany ? [] : items.find((item) => item.id === action));
    try {
      await vscode.commands.executeCommand('gongjubao.showBranches');
    } finally {
      window.showQuickPick = pick;
      window.createQuickPick = create;
    }
  }

  const commit = (name: string) => {
    write(`${name}.txt`, `${name}\n`);
    git('add', '--', `${name}.txt`);
    git('commit', '-q', '--no-gpg-sign', '-m', name);
  };

  beforeEach(async () => {
    await reset();
    // `origin/feature/base` is three commits ahead of the seed; `work`, three of its own.
    git('checkout', '-q', '-b', 'feature/base');
    for (const name of ['base-1', 'base-2', 'base-3']) commit(name);
    git('push', '-q', 'origin', 'feature/base');
    git('checkout', '-q', 'main');
    git('branch', '-D', 'feature/base');
    git('checkout', '-q', '-b', 'work');
    for (const name of ['work-1', 'work-2', 'work-3']) commit(name);
    await (await api()).repositories.rescan();
  });

  afterEach(async () => {
    rmSync(hook(), { force: true });
    rmSync(held(), { force: true });
    rmSync(reached(), { force: true });
    for (const args of [['rebase', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'work'],
      ['branch', '-dr', 'origin/feature/base'], ['push', '-q', 'origin', '--delete', 'feature/base']]) {
      try {
        git(...args);
      } catch {
        // Not there.
      }
    }
    await reset();
  });

  it('draws the rebased history once Stash and Continue has put the changes back', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);
    const file = git('ls-files').split('\n')[0] as string;
    write(file, 'uncommitted\n');
    await extension.repositories.rescan();
    await extension.graph.reload();
    const before = oracle();
    await waitFor(() => isDeepEqual(rowsOf(stub.posted), before), () => `the Log to draw the start: ${rowsOf(stub.posted).join(' ')}`);

    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) => rest.find((each) => each === 'Stash and Continue');
    try {
      await withGatedGit(async (gate) => {
        gate.hold('pop');
        const rebased = branchAction('origin/feature/base', 'rebaseCurrentOnto');
        await waitFor(() => gate.reached('pop'), 'the rebase to finish and the pop to start');
        // While the entry keeps the old commits, the Log shows neither.
        const rebasedRows = oracle();
        assert.ok(!rebasedRows.includes(git('rev-parse', 'refs/stash').trim()) && !rebasedRows.includes(before[0]!), 'the control: the entry and the old tip are not in the oracle');
        await waitFor(() => isDeepEqual(rowsOf(stub.posted), rebasedRows), () => `the Log to draw the rebase without its stash entry: ${rowsOf(stub.posted).join(' ')}`);
        gate.release('pop');
        await rebased;
      });
    } finally {
      window.showWarningMessage = warn;
    }

    const after = oracle();
    assert.equal(git('stash', 'list').trim(), '', 'the entry was put back');
    assert.equal(readFileSync(join(root(), file), 'utf8'), 'uncommitted\n', 'the change is back in the working tree');
    assert.notDeepEqual(after, before, 'the control: the rebase changed what git log shows');
    await waitFor(() => isDeepEqual(rowsOf(stub.posted), after),
      () => `the Log to draw the rebased history\n  drawn: ${rowsOf(stub.posted).join(' ')}\n  git:   ${after.join(' ')}`, 10_000);
  });

  it('draws the rebased history after drawing the rebase held part-way', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);
    await extension.graph.reload();
    const before = oracle();
    await waitFor(() => isDeepEqual(rowsOf(stub.posted), before), () => `the Log to draw the start: ${rowsOf(stub.posted).join(' ')}`);

    // Held at its start, HEAD detached at the new base: the watcher publishes that, and the Log draws it.
    writeFileSync(held(), '');
    writeFileSync(hook(), `#!/bin/sh\n: > '${reached()}'\nwhile [ -e '${held()}' ]; do sleep 0.02; done\n`);
    chmodSync(hook(), 0o755);
    const detached = new Promise<void>((resolve) => {
      const listening = extension.repositories.onDidChange(() => {
        const repository = extension.repositories.all.find((each) => each.root === root());
        if (repository?.state.detached) {
          listening.dispose();
          resolve();
        }
      });
    });
    const drawnSince = () => stub.posted.filter((message) => message.kind === 'graph').length;
    const rebased = branchAction('origin/feature/base', 'rebaseCurrentOnto');
    await waitFor(() => existsSync(reached()), 'the rebase to reach its post-checkout hook');
    await detached;
    const graphsAtDetached = drawnSince();
    await waitFor(() => drawnSince() > graphsAtDetached, 'the Log to draw the in-between state');
    rmSync(held());
    await rebased;

    const after = oracle();
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'work', 'the rebase finished on work');
    assert.notDeepEqual(after, before, 'the control: the rebase changed what git log shows');
    await waitFor(() => isDeepEqual(rowsOf(stub.posted), after),
      () => `the Log to draw the rebased history\n  drawn: ${rowsOf(stub.posted).join(' ')}\n  git:   ${after.join(' ')}`, 10_000);
  });

  it('draws the stopped state when a conflict stops the rebase', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);
    // work-2.txt on the remote branch too, with other content: work-1 is picked, then work-2 conflicts.
    git('checkout', '-q', 'origin/feature/base');
    write('work-2.txt', 'theirs\n');
    git('add', '--', 'work-2.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base clash');
    git('push', '-q', 'origin', 'HEAD:feature/base');
    git('fetch', '-q', 'origin');
    git('checkout', '-q', 'work');
    await extension.repositories.rescan();
    await extension.graph.reload();
    const before = oracle();
    await waitFor(() => isDeepEqual(rowsOf(stub.posted), before), () => `the Log to draw the start: ${rowsOf(stub.posted).join(' ')}`);

    const window = vscode.window as unknown as Record<string, unknown>;
    const error = window.showErrorMessage;
    window.showErrorMessage = async () => undefined;
    try {
      await branchAction('origin/feature/base', 'rebaseCurrentOnto');
    } finally {
      window.showErrorMessage = error;
    }

    assert.ok(existsSync(join(gitDir(), 'rebase-merge')), 'the control: the rebase stopped');
    const stopped = oracle();
    assert.notDeepEqual(stopped, before, 'the control: the stopped rebase changed what git log shows');
    await waitFor(() => isDeepEqual(rowsOf(stub.posted), stopped),
      () => `the Log to draw the stopped rebase\n  drawn: ${rowsOf(stub.posted).join(' ')}\n  git:   ${stopped.join(' ')}`, 10_000);
  });
});

function isDeepEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((each, index) => each === b[index]);
}
