import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, write, root, waitFor, withSideBySideStyle, giveBackViews, showStub } from '../support/harness';
import { join } from 'node:path';

/**
 * What the History view loses when the sidebar goes away, and what it must put back.
 *
 * @covers REQ-HIS-022, REQ-HIS-023, REQ-HIS-032, REQ-ARC-033
 *
 * Two failures, one gesture between them — *switch to the explorer and come back*:
 *
 * 1. A commit diff opened from the History view, then the Explorer shown and the History view
 *    again: the diff stayed in a permanent loading state.
 * 2. The file pinned, the Explorer shown and another file opened, then the History view again:
 *    its tab was empty and stayed empty.
 *
 * Both are about state that survived on one side of the boundary and not the other, so both
 * are driven here through the real seam — the webview protocol and the view's own visibility
 * hook — rather than through a DOM a tier-2 host does not have.
 */

/** A stand-in for the `WebviewView` VS Code hands the provider, recording what is posted. */
function stubView(): {
  view: unknown;
  posted: Array<Record<string, unknown>>;
  becomeVisible(): void;
} {
  const posted: Array<Record<string, unknown>> = [];
  const visibility = new vscode.EventEmitter<void>();
  const view = {
    // The provider reads `visible` when it resolves and again on every change; a real hidden
    // view would answer `false`, and a test that left it so would never reach the restore.
    visible: true,
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-webview:',
      asWebviewUri: (uri: vscode.Uri) => uri,
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: Record<string, unknown>) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidChangeVisibility: visibility.event,
    onDidDispose: new vscode.EventEmitter<void>().event,
    show: () => undefined,
  };
  return { view, posted, becomeVisible: () => visibility.fire() };
}

describe('IT-HIS-032 — an open diff survives the view being hidden', function () {
  after(giveBackViews);
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
  });

  it('sends the open row its diff again when the view comes back', async () => {
    const extension = await api();
    for (const text of ['first', 'second']) {
      write('reloaded.txt', `${text}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `reloaded ${text}`);
    }
    await extension.repositories.rescan();
    await vscode.commands.executeCommand(
      'gongjubao.showHistory', vscode.Uri.file(join(root(), 'reloaded.txt')));

    const { view, posted, becomeVisible } = stubView();
    showStub(extension.history, view);

    const rows = extension.history.rows().filter((row) => row.hash !== '');
    assert.ok(rows.length >= 2, `expected two revisions, got ${rows.length}`);
    await extension.history.receive({ kind: 'activate', hash: rows[0]!.hash });

    // The control. Opening a row must post a diff in the first place, or "a diff arrives
    // after the view returns" would pass against a view that posts diffs unconditionally.
    const opening = posted.filter((message) => message.kind === 'diff');
    assert.equal(opening.length, 1, `activating posted ${opening.length} diffs`);
    assert.equal(opening[0]!.hash, rows[0]!.hash);

    // Hidden, then shown: VS Code reloads the page, so the diff the page held is gone while
    // `openRevision` here is not. Nothing on the page will ask again — from its side the
    // diff was requested long ago — so the extension has to send it unasked.
    posted.length = 0;
    becomeVisible();
    await waitFor(
      () => posted.some((message) => message.kind === 'diff' && message.hash === rows[0]!.hash),
      'the open row\'s diff to be sent again after the view returned',
      15_000,
    );
    assert.equal(extension.history.openRevision, rows[0]!.hash,
      'the view forgot which row was open');
  });

  /** Two files changed by the same commit, the history of the first one open on that commit. */
  const openInFirst = async () => {
    const extension = await api();
    for (const text of ['one', 'two']) {
      for (const name of ['harmless.txt', 'other.txt']) write(name, `${name} ${text}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `both ${text}`);
    }
    await extension.repositories.rescan();
    const show = (name: string) => vscode.commands.executeCommand('gongjubao.showHistory', vscode.Uri.file(join(root(), name)));
    await show('harmless.txt');
    const { view, posted } = stubView();
    showStub(extension.history, view);
    const hash = git('rev-parse', 'HEAD').trim();
    /** The diffs that the page keeps: those of the file of the last rows before them. */
    const kept = () => {
      let path: unknown = null;
      let diffs: string[] = [];
      for (const message of posted) {
        if (message.kind === 'rows' && message.path !== path) { path = message.path; diffs = []; }
        if (message.kind === 'diff') diffs.push(String(message.diff));
      }
      return { path, diffs };
    };
    return { extension, show, posted, hash, kept };
  };

  it('sends the open commit\'s diff again when the history changes to another file of that commit', async () => {
    const { extension, show, hash, kept } = await openInFirst();
    if (extension.history.openRevision !== hash) await extension.history.receive({ kind: 'activate', hash });
    await waitFor(() => kept().diffs.some((diff) => diff.includes('+harmless.txt two')), 'the control: the diff of the first file');
    await show('other.txt');
    await waitFor(() => kept().path === 'other.txt' && kept().diffs.length > 0, 'a diff after the rows of the other file', 15_000);
    assert.equal(extension.history.openRevision, hash, 'the control: the same commit is still open');
    for (const diff of kept().diffs) assert.ok(diff.includes('+other.txt two') && !diff.includes('harmless'), diff);
  });

  it('drops a diff whose file is no longer the one shown when git answers', async () => {
    const { extension, show, posted, hash, kept } = await openInFirst();
    if (extension.history.openRevision !== null) await extension.history.receive({ kind: 'activate', hash: extension.history.openRevision });
    const executor = extension.repositories.git as unknown as { text(args: string[], options: unknown): Promise<string> };
    const own = executor.text;
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let asked = false;
    executor.text = async (args, options) => {
      const text = await own.call(executor, args, options);
      if (args.includes('harmless.txt') && args.includes(hash)) { asked = true; await held; }
      return text;
    };
    try {
      const opening = extension.history.receive({ kind: 'activate', hash });
      await waitFor(() => asked, 'the control: git asked for the diff of the first file');
      posted.length = 0;
      await show('other.txt');
      release();
      await opening;
      await waitFor(() => kept().path === 'other.txt' && kept().diffs.length > 0, 'the diff of the other file', 15_000);
    } finally {
      release();
      executor.text = own;
    }
    assert.ok(!posted.some((message) => message.kind === 'diff' && String(message.diff).includes('harmless')), 'the late diff went to the page');
  });

  it('sends no diff when no row is open', async () => {
    // The other half of the control: `restore` must not invent a diff for a closed accordion,
    // which is what a fix that simply re-sent the last hash would do.
    const extension = await api();
    write('closed.txt', 'only\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'closed once');
    await extension.repositories.rescan();
    await vscode.commands.executeCommand(
      'gongjubao.showHistory', vscode.Uri.file(join(root(), 'closed.txt')));

    const { view, posted, becomeVisible } = stubView();
    showStub(extension.history, view);
    assert.equal(extension.history.openRevision, null, 'the control: nothing is open');

    posted.length = 0;
    becomeVisible();
    await waitFor(() => posted.some((message) => message.kind === 'rows'),
      'the rows to be republished', 15_000);
    assert.ok(!posted.some((message) => message.kind === 'diff'),
      'a diff was sent for a row nobody had opened');
  });
});

describe('IT-HIS-022 — the following tab keeps up while a pinned tab is in front', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('retargets the following tab at the editor opened while a pinned tab was up', async () => {
    const extension = await api();
    for (const name of ['pinned.txt', 'readme.txt']) {
      write(name, `${name}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `added ${name}`);
    }
    await extension.repositories.rescan();

    // From the log, which pins (REQ-HIS-023) and so puts a pinned tab in front.
    await vscode.commands.executeCommand(
      'gongjubao.showHistory', vscode.Uri.file(join(root(), 'pinned.txt')));
    extension.history.setVisible(true);
    const pinnedAt = extension.history.tabState.active;
    assert.equal(extension.history.tabState.tabs[pinnedAt]!.kind, 'pinned',
      'the control: the log pins, so a pinned tab is the active one');

    // The gesture: away to the explorer, open another file, back.
    await vscode.window.showTextDocument(
      await vscode.workspace.openTextDocument(vscode.Uri.file(join(root(), 'readme.txt'))));
    extension.history.setVisible(true);

    await waitFor(
      () => extension.history.tabState.tabs[0]!.path === 'readme.txt',
      'the following tab to point at the file that is now open',
      15_000,
    );
    // Still pinned in front, and still pointing where it was pinned — the tracking must not
    // have dragged the pinned tab along, which is the whole meaning of pinning.
    assert.equal(extension.history.tabState.active, pinnedAt);
    assert.equal(extension.history.tabState.tabs[pinnedAt]!.path, 'pinned.txt');

    // And selecting it fills, which is the part the report said never happened.
    await extension.history.selectTab(0);
    const subjects = extension.history.rows().map((row) => row.subject);
    assert.ok(subjects.includes('added readme.txt'),
      `the following tab showed ${JSON.stringify(subjects)}`);
  });

  it('follows the file the side-by-side comparison shows, though it is not a text editor', async () => {
    // A webview in front means VS Code reports no active editor, and a Compared row's click
    // swaps the tab's file without any editor event: the following tab went blank.
    const extension = await api();
    for (const name of ['one.txt', 'two.txt']) write(name, `${name}\n`);
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two files');
    write('one.txt', 'one changed\n');
    write('two.txt', 'two changed\n');
    await extension.repositories.rescan();
    extension.history.setVisible(true);
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showDiff', vscode.Uri.file(join(root(), 'one.txt')));
      await waitFor(() => vscode.window.activeTextEditor === undefined, 'the control: the comparison in front is no text editor');
      await waitFor(() => extension.history.tabState.tabs[0]!.path === 'one.txt', 'History to follow one.txt', 15_000);
      await vscode.commands.executeCommand('gongjubao.showDiff', vscode.Uri.file(join(root(), 'two.txt')));
      await waitFor(() => extension.history.tabState.tabs[0]!.path === 'two.txt', 'History to follow the swap to two.txt', 15_000);
    });
  });
});
