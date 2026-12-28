import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, waitFor, write, giveBackViews, showStub } from '../support/harness';
import { commitContext, refContext } from '../../../src/core/log/menu';

/**
 * The Log's menu is VS Code's own: VS Code runs the row's command with the row's
 * `data-vscode-context`, and what the `when` clauses could not hide is refused at the click with the reference implementation's reason.
 *
 * @covers REQ-LOG-091, REQ-LOG-092, REQ-LOG-131
 *
 * Driven as VS Code drives it: `executeCommand(id, context)` with the context the page writes and the `webview`
 * VS Code adds. The view is resolved against a stub, as in `log-details-pane.test.ts`, so its rows are loaded.
 */

type Posted = Record<string, unknown> & { kind: string };

function stubView(): { view: unknown; posted: Posted[] } {
  const posted: Posted[] = [];
  const view = {
    visible: true,
    webview: {
      options: {}, html: '', cspSource: 'self',
      asWebviewUri: (uri: vscode.Uri) => uri,
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: Posted) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidChangeVisibility: new vscode.EventEmitter<void>().event,
    onDidDispose: new vscode.EventEmitter<void>().event,
    show: () => undefined,
  };
  return { view, posted };
}

const commit = (message: string, file: string): string => {
  write(file, `${message}\n`);
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', message);
  return git('rev-parse', 'HEAD').trim();
};

/** The row's context as VS Code hands it to the command. */
const fromRow = (hash: string) =>
  ({ ...commitContext({ hash, selection: [hash], merge: false, tip: null }), webview: 'gongjubao.graph' });

describe('IT-LOG-091 — a Log menu item clicked and refused names the state', function () {
  after(giveBackViews);
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const originals = { warning: window.showWarningMessage, input: window.showInputBox };
  let warnings: string[];
  let asked: number;

  beforeEach(async () => {
    await reset();
    // The fixture works on `main`, which the shipped `protectedBranches` default protects, and the guard reports
    // protection before the branch a commit is on (core/rewrite/guard.ts). Unprotected here, so each case reads
    // the refusal it is about, and the control can run.
    await vscode.workspace.getConfiguration('gongjubao').update('protectedBranches', [], vscode.ConfigurationTarget.Global);
    warnings = [];
    asked = 0;
    window.showWarningMessage = async (text: string) => { warnings.push(text); return undefined; };
    window.showInputBox = async () => { asked++; return undefined; };
  });

  afterEach(async () => {
    await vscode.workspace.getConfiguration('gongjubao').update('protectedBranches', undefined, vscode.ConfigurationTarget.Global);
    window.showWarningMessage = originals.warning;
    window.showInputBox = originals.input;
    for (const args of [['rebase', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'side']]) {
      try { git(...args); } catch { /* nothing of that kind to undo */ }
    }
  });

  async function openLog(): Promise<Posted[]> {
    const extension = await api();
    const { view, posted } = stubView();
    showStub(extension.graph, view as vscode.WebviewView);
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the first page of rows');
    return posted;
  }

  it('refuses Edit Commit Message… on a commit off the current branch, in the reference implementation\'s words', async () => {
    git('checkout', '-q', '-b', 'side');
    const side = commit('on side', 'side.txt');
    git('checkout', '-q', 'main');
    const extension = await api();
    await extension.repositories.rescan();
    // The Log shows every ref by default (`--all`), so the side commit is a row the view owns.
    await openLog();

    await vscode.commands.executeCommand('gongjubao.editCommitMessage', fromRow(side));
    await waitFor(() => warnings.length > 0, 'the refusal');
    assert.deepEqual(warnings, [`Commit ${side.slice(0, 8)} is not in the current branch`]);
    assert.equal(asked, 0, 'it asked for the new message anyway');
  });

  it('runs it on a commit of the current branch (the control)', async () => {
    const head = commit('on main', 'main.txt');
    await (await api()).repositories.rescan();
    await openLog();
    await vscode.commands.executeCommand('gongjubao.editCommitMessage', fromRow(head));
    await waitFor(() => asked > 0, 'the new message to be asked for');
    assert.deepEqual(warnings, []);
  });

  it('refuses it during a paused rebase, naming the rebase (REQ-LOG-091\'s acceptance)', async () => {
    commit('base', 'clash.txt');
    git('checkout', '-q', '-b', 'side');
    commit('side clash', 'clash.txt');
    git('checkout', '-q', 'main');
    const head = commit('main clash', 'clash.txt');
    git('checkout', '-q', 'side');
    try { git('rebase', 'main'); } catch { /* the clash stops it */ }
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => (extension.repositories.all[0]?.state as { operation?: string } | undefined)?.operation === 'rebase',
      'the rebase to show');
    await openLog();

    await vscode.commands.executeCommand('gongjubao.editCommitMessage', fromRow(head));
    await waitFor(() => warnings.length > 0, 'the refusal');
    assert.deepEqual(warnings, ['Cannot Edit Commit Message… during rebase']);
    assert.equal(asked, 0);
  });

  it('refuses a commit no Log lists, and runs nothing', async () => {
    await openLog();
    const unlisted = 'f'.repeat(40);
    let rebased = 0;
    const quickPick = window.showQuickPick;
    window.showQuickPick = async () => { rebased++; return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.interactiveRebase', fromRow(unlisted));
      await waitFor(() => warnings.length > 0, 'the refusal');
    } finally {
      window.showQuickPick = quickPick;
    }
    assert.deepEqual(warnings, [`Commit ${unlisted.slice(0, 8)} is no longer listed in the Log; right-click it again`]);
    assert.equal(rebased, 0);
  });

  it('runs no rewrite the page asks for in an invoke message', async () => {
    const head = commit('kept', 'kept.txt');
    await (await api()).repositories.rescan();
    await openLog();
    await (await api()).graph.receive({ kind: 'invoke', command: 'gongjubao.undoCommit', hash: head });
    await (await api()).graph.receive({ kind: 'invoke', command: 'gongjubao.editCommitMessage', hash: head });
    // `receive` awaits the command it runs, so whatever an accepted invoke did has happened by now.
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'Undo Commit ran from a page message');
    assert.equal(asked, 0, 'Edit Commit Message… ran from a page message');
    assert.deepEqual(warnings, []);
  });

  it('sends the page each branch\'s tip for the menu\'s Push (REQ-LOG-131)', async () => {
    const head = commit('unpublished tip', 'tip.txt');
    git('checkout', '-q', '-b', 'side');
    const extension = await api();
    await extension.repositories.rescan();
    const posted = await openLog();
    await waitFor(() => posted.some((message) => message.kind === 'tips'), 'the tips');
    const tips = posted.filter((message) => message.kind === 'tips').at(-1)?.tips as [string, string][];
    // `side` has no upstream: its push opens the Push dialog.
    assert.deepEqual(tips.find(([hash]) => hash === head), [head, 'unpublished']);
  });

  it('hands a ref chip\'s command the ref (REQ-LOG-092)', async () => {
    git('tag', 'menu-tag');
    assert.ok(git('tag', '--list').includes('menu-tag'), 'the control: the tag exists');
    await vscode.commands.executeCommand('gongjubao.deleteTag', { ...refContext('menu-tag', 'tag'), webview: 'gongjubao.graph' });
    await waitFor(() => !git('tag', '--list').includes('menu-tag'), 'the tag to be deleted');
  });
});
