import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, waitFor, fileRows, giveBackViews, showStub } from '../support/harness';

/**
 * A repository inside another repository's working tree.
 *
 * @covers REQ-GIT-031, REQ-GIT-032
 *
 * This is REQ-GIT-001's acceptance shape and the product's headline claim, and the
 * `nestedRepos` label was defined for it in WP-0.9 and never given a test to run. What it
 * would have caught immediately: every editor-side command resolved the owning repository
 * by handing `PathResolver` an absolute path, which only ever answers when the repository
 * *is* the workspace folder. Here it is not, and all of them silently did nothing.
 */
describe('IT-GIT-031 — the nested workspace', function () {
  this.timeout(30_000);

  const folder = (name: string): string => {
    const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === name);
    assert.ok(found, `the ${name} folder should be open`);
    return found.uri.fsPath;
  };

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });

  it('opens two folders and discovers three repositories', async () => {
    const { repositories } = await api();
    await waitFor(() => repositories.all.length === 3, 'app, sdk and docs to be discovered');
  });

  it('attributes a file in the nested repository to the nested one', async () => {
    const app = folder('app');
    const sdk = join(app, 'vendor', 'sdk');
    const { repositories, changes } = await api();

    writeFileSync(join(sdk, 'client.ts'), 'export const sdk = 3;\n');
    await repositories.rescan();

    // Git's own view first, because it is the thing REQ-GIT-032 exists to correct: the
    // host reports `?? vendor/` whether the nested repository has changed or not, since
    // to git the nested working tree is just untracked content of `app`.
    assert.equal(git(sdk, 'status', '--porcelain').trim(), 'M client.ts');
    assert.equal(git(app, 'status', '--porcelain').trim(), '?? vendor/');

    // REQ-GIT-032: the extension must not repeat that. Exactly one entry, attributed to
    // sdk, and nothing at all attributed to app.
    await waitFor(() => fileRows(changes).length === 1, 'exactly one change, in sdk');
    const [row] = fileRows(changes);
    assert.ok(row?.path.endsWith('client.ts'), `unexpected row: ${row?.path}`);

    git(sdk, 'checkout', '--', 'client.ts');
    await repositories.rescan();
  });

  it('resolves an editor command to the repository that owns the file', async () => {
    const sdk = join(folder('app'), 'vendor', 'sdk');
    const { repositories } = await api();

    writeFileSync(join(sdk, 'client.ts'), 'export const sdk = 4;\n');
    await repositories.rescan();

    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(sdk, 'client.ts')));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 0, 0, 0);

    // Before the single `RepositoryManager.locate`, this returned without a word: the
    // resolver was asked in the wrong path space and answered null.
    await vscode.commands.executeCommand('gongjubao.stageChange');
    await waitFor(
      () => git(sdk, 'status', '--porcelain').trim() === 'M  client.ts',
      'the change to be staged in the nested repository',
    );

    git(sdk, 'reset', '--hard', 'HEAD');
    await repositories.rescan();
  });

  /**
   * The gutter's question, which is asked about **every** file VS Code opens.
   *
   * A file in a nested repository (`src/1234-build/.git`) is checked against that repository,
   * not the outer `src/.git`; otherwise `git show :0:<path>` fails against a repository that
   * never tracked the file. An absolute `fsPath` handed to `PathResolver` matches no relative
   * root except `''` — which contains everything — so in a workspace whose folder is itself a
   * repository, every file in every nested repository would resolve to the outer one.
   * `RepositoryManager.locate` exists for exactly this.
   *
   * Asserted at `locate` rather than at the provider because that is what the requirement
   * names — and because bypassing it is an architecture failure (REQ-GIT-031), so the two
   * halves together cover the class rather than the instance.
   */
  it('locates a file in the nested repository to the nested repository, path and all', async () => {
    const sdk = join(folder('app'), 'vendor', 'sdk');
    const { repositories } = await api();
    const located = repositories.locate(vscode.Uri.file(join(sdk, 'client.ts')));

    assert.ok(located, 'a file inside the nested repository located to nothing at all');
    assert.equal(located.root, sdk,
      `the file located to ${located.root}, not to the repository that owns it`);
    // The path is the one git in *that* repository expects. The outer answer would be
    // `vendor/sdk/client.ts`: a path handed to a repository
    // that has never tracked it.
    assert.equal(located.path, 'client.ts', `the path is ${located.path}, not repository-relative`);
  });
});

/**
 * The followed file names its own repository.
 *
 * @covers REQ-HIS-035
 *
 * **The defect this guards against.** `followActive` resolves the active editor through `locate`,
 * which answers with the repository it found. Recording only the **path** would make `load`
 * ask `repository()`, whose fallback is REQ-HIS-028's *"the one, when the window has exactly
 * one"* — so with three repositories open it answers `undefined` and `load` returns at its
 * first guard. Silently: an empty list, no warning, nothing in either output channel, and the
 * History view never shows any history.
 *
 * **Why this workspace is where it is caught.** With
 * one repository the fallback is right and the defect is invisible; with many repositories
 * (REQ-GIT-039's ceiling) the guard fires. `nested` is the smallest workspace in this suite where "exactly one"
 * is false.
 */
describe('IT-HIS-035 — following a file in a window with several repositories', function () {
  this.timeout(60_000);

  it('shows the history of a file in the nested repository, not nothing', async () => {
    const { repositories, history } = await api();
    await waitFor(() => repositories.all.length === 3, 'app, sdk and docs to be discovered');

    // The control: with one repository this passes whether or not the bug is present, so the
    // count is asserted rather than assumed.
    assert.ok(repositories.all.length > 1,
      'with one repository the fallback is right and this test proves nothing');

    const sdk = join(folderPath('app'), 'vendor', 'sdk', 'client.ts');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(sdk));
    await vscode.window.showTextDocument(document);

    // How a user drives it: the view becomes visible and follows whatever is in front. No
    // `show`, which sets the repository itself and is the path that always worked.
    history.setVisible(true);
    try {
      await waitFor(() => history.rows().length > 0,
        'the followed file to have a history');
    } finally {
      history.setVisible(false);
    }
  });
});

/** The same lookup the suite above uses, hoisted so both describes can reach it. */
function folderPath(name: string): string {
  const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === name);
  assert.ok(found, `the ${name} folder should be open`);
  return found.uri.fsPath;
}

/**
 * A cached page is never painted into a scope it was not drawn for (REQ-LOG-120).
 *
 * @covers REQ-LOG-120
 *
 * The other half of REQ-LOG-120, and it needs a window with more than one repository — which
 * is why it is here rather than beside `IT-LOG-120` in the `default` label. A wrong answer
 * shown instantly is worse than a right one shown in a second: the whole value of the cached
 * paint is that the rows are the ones the user was just looking at.
 */
describe('IT-LOG-120 — the cached page belongs to one scope', function () {
  after(giveBackViews);
  this.timeout(60_000);

  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    const visibility = new vscode.EventEmitter<void>();
    const view = {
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
      onDidChangeVisibility: visibility.event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    };
    return { view, posted };
  };

  it('draws the second repository rather than the first one it had cached', async () => {
    const extension = await api();
    await waitFor(() => extension.repositories.all.length === 3, 'three repositories');
    // **Workspace-relative, not absolute** — REQ-TW-021's rule, which the harness states in
    // as many words. Scoping by `root` matches nothing, `repositoriesInScope` falls back to
    // all of them, and the test then proves nothing; measured, by watching it do exactly that.
    const roots = extension.repositories.all.map((each) => each.workspacePath).sort();
    const [one, two] = roots;
    assert.ok(one && two && one !== two, 'this needs two distinct repositories');

    try {
      // Draw and cache the first repository's history.
      extension.scope.set({ kind: 'repositories', roots: [one] });
      const opened = stubView();
      showStub(extension.graph, opened.view);
      await extension.graph.receive({ kind: 'ready' });
      const cached = opened.posted.filter((message) => message.kind === 'graph').at(-1);
      const cachedHashes = (cached?.rows as { hash: string }[] | undefined) ?? [];
      // The control: without rows here, nothing was cached and the assertion below is vacuous.
      assert.ok(cachedHashes.length > 0, `no rows were drawn for ${one}`);

      // Now the other one, into a fresh webview — the reopen shape, with a scope change in
      // between, which is the state the guard exists for.
      extension.scope.set({ kind: 'repositories', roots: [two] });
      const reopened = stubView();
      showStub(extension.graph, reopened.view);
      await extension.graph.receive({ kind: 'ready' });

      /**
       * **The order, not the rows, and that is not a shortcut.** The three fixture
       * repositories are built from the same content by the same author within the same
       * second, so their seed commits hash **identically** — measured: comparing hashes here
       * reported three stale rows against a guard that was working perfectly. What the guard
       * actually does is decline to paint, and `IT-LOG-120`'s own control is what that looks
       * like from outside: with a cached page the reopen posts `graph` before `busy`, and
       * without one it posts `busy` first, because `load` is then the only thing sending
       * either.
       */
      const order = reopened.posted.map((message) => message.kind);
      const firstGraph = order.indexOf('graph');
      const firstBusy = order.indexOf('busy');
      assert.ok(firstBusy >= 0, 'the reopen never said it was busy');
      assert.ok(firstBusy < firstGraph || firstGraph === -1,
        `a page cached for ${one} was painted into ${two}'s scope: graph at ${firstGraph},`
        + ` busy at ${firstBusy}`);
    } finally {
      extension.scope.clear();
      await extension.graph.reload();
    }
  });
});
