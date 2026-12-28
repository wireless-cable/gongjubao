import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, waitFor, fileRows, subcommandOf } from '../support/harness';

/**
 * Three sibling repositories, three workspace folders.
 *
 * @covers REQ-GIT-030, REQ-GIT-031
 *
 * No repository is at a folder root the way the single-folder case has it — each folder
 * *is* a repository, so every repository's workspace path is its folder name rather than
 * `''`. That is the shape in which resolving an absolute path returned null, and with it
 * every editor-side command did nothing at all.
 */
describe('IT-GIT-030 — the multi-root workspace', function () {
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

  it('discovers one repository per folder', async () => {
    const { repositories } = await api();
    await waitFor(() => repositories.all.length === 3, 'app, sdk and docs to be discovered');
  });

  it('skips a listed folder that is not on disk: the others are found, and Add Repository works', async () => {
    const { repositories } = await api();
    await waitFor(() => repositories.all.length === 3, 'app, sdk and docs to be discovered');
    const missing = join(tmpdir(), `gongjubao-missing-folder-${process.pid}`);
    const added = realpathSync(mkdtempSync(join(tmpdir(), 'gongjubao-added-')));
    git(added, 'init', '-q');
    const count = vscode.workspace.workspaceFolders?.length ?? 0;
    const folders = (change: () => boolean) => new Promise<void>((resolve) => {
      const listening = vscode.workspace.onDidChangeWorkspaceFolders(() => { listening.dispose(); resolve(); });
      assert.ok(change(), 'VS Code took the workspace folder change');
    });
    await folders(() => vscode.workspace.updateWorkspaceFolders(count, 0, { uri: vscode.Uri.file(missing) }));
    try {
      // On main this rejected with "spawn git ENOENT" and registered nothing from any folder.
      await repositories.rescan();
      assert.equal(repositories.all.length, 3, 'the three repositories beside the missing folder');
      // It is outside the workspace: the command asks for its trust.
      const window = vscode.window as unknown as Record<string, unknown>;
      const warn = window.showWarningMessage;
      window.showWarningMessage = async () => 'Trust Repository';
      try {
        await vscode.commands.executeCommand('gongjubao.addRepository', added);
      } finally {
        window.showWarningMessage = warn;
      }
      await waitFor(() => repositories.all.some((repository) => repository.root === added), 'the added repository to become live');
    } finally {
      await vscode.commands.executeCommand('gongjubao.removeRepository', { root: added });
      await folders(() => vscode.workspace.updateWorkspaceFolders(count, 1));
      rmSync(added, { recursive: true, force: true });
    }
    await waitFor(() => repositories.all.length === 3, 'back to the three folders');
  });

  it('attributes a change to the folder that owns it', async () => {
    const { repositories, changes } = await api();
    writeFileSync(join(folder('sdk'), 'src', 'sdk.ts'), 'export const sdk = 9;\n');
    await repositories.rescan();

    await waitFor(() => fileRows(changes).length === 1, 'exactly one change');
    assert.ok(fileRows(changes)[0]?.path.endsWith('sdk.ts'));
    assert.equal(git(folder('app'), 'status', '--porcelain').trim(), '');

    git(folder('sdk'), 'checkout', '--', 'src/sdk.ts');
    await repositories.rescan();
  });

  it('runs an editor command against the right repository', async () => {
    const sdk = folder('sdk');
    const { repositories } = await api();
    writeFileSync(join(sdk, 'src', 'sdk.ts'), 'export const sdk = 10;\n');
    await repositories.rescan();

    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(sdk, 'src', 'sdk.ts')));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 0, 0, 0);

    await vscode.commands.executeCommand('gongjubao.stageChange');
    await waitFor(
      () => git(sdk, 'status', '--porcelain').trim() === 'M  src/sdk.ts',
      'the change to be staged in sdk, the folder that owns the file',
    );

    git(sdk, 'reset', '--hard', 'HEAD');
    await repositories.rescan();
  });
});

/**
 * IT-TW-021 — the log shows the repositories that are selected.
 *
 * @covers REQ-TW-021
 *
 * Asserted on the **processes**, not on the rows. The graph posts its rows to a webview, and
 * a tier-2 host has none to post to; what a test can see is which repositories were asked, and
 * that is exactly what the requirement is about — "commits from exactly the selected
 * repositories". `git log` in a repository that was not selected is the defect, and it is
 * visible here whether or not anything renders.
 *
 * The selection itself is set through the extension's own `ScopeHolder`, which is the object
 * the view consults. Clicking a tree row is tier 3's job; substituting a private copy of the
 * scope would test a mock.
 *
 * **Only runs that started inside the window count.** The executor tells observers when a run
 * *ends*. The previous case's walk of `docs` (a stream the next refresh ends, or a walk still
 * exiting on a loaded machine) ended inside this case's window and was counted as read for a
 * selection without `docs`: IT-TW-021's intermittent failure. The last case holds such a walk
 * open across a refresh, so the old count fails it every time, not only under load.
 *
 * **Only the Log's page reads count**: the `git log` runs that carry
 * `--decorate=full`, which every route that gives the view its rows uses (`graphArgs`,
 * `streamGraphArgs`, `hashPageArgs`). Two other `git log`s run in every repository on their own
 * clock and walk no page: the webview's signature lookup for rows already on screen
 * (`log --no-walk=unsorted --format=%H%x1f%G?`, REQ-LOG-115) and the commit index
 * (`log --name-only --stdin`). Counted, they failed this suite in 2 of 3 release runs and 3 of 6
 * runs with every core busy: a lookup of `docs`' row from the page before, asked inside the next
 * window. In the last case the held run was that lookup, not the walk the case means to hold.
 */
describe('IT-TW-021 — the log follows the repository selection', function () {
  this.timeout(60_000);

  /** A `git log` that reads a page of the Log's rows; see the note above. */
  const isPageRead = (args: readonly string[]): boolean => subcommandOf(args) === 'log' && args.includes('--decorate=full');

  /** Where a page read ran while `run` was running; `ended` also gets every one that ended then. */
  const logCwds = async (run: () => Promise<void>, ended = new Set<string>()): Promise<string[]> => {
    const { repositories } = await api();
    const seen = new Set<string>();
    const started = Date.now();
    const watching = repositories.git.observe(({ args, cwd, durationMs }) => {
      if (!isPageRead(args)) return;
      ended.add(cwd);
      if (Date.now() - durationMs >= started) seen.add(cwd);
    });
    try {
      await run();
    } finally {
      watching.dispose();
    }
    return [...seen].sort();
  };

  it('reads every repository when nothing is selected', async () => {
    const { graph, repositories, scope } = await api();
    await waitFor(() => repositories.all.length === 3, 'all three repositories');
    scope.clear();

    const asked = await logCwds(() => graph.refresh());
    assert.deepEqual(asked, repositories.all.map((each) => each.root).sort(),
      'the combined view must read all three, not the first');
  });

  it('reads exactly the selected repositories, and no others', async () => {
    const { graph, repositories, scope } = await api();
    const chosen = repositories.all.slice(0, 2);
    scope.set({ kind: 'repositories', roots: chosen.map((each) => each.workspacePath) });

    const asked = await logCwds(() => graph.refresh());
    assert.deepEqual(asked, chosen.map((each) => each.root).sort());
    const excluded = repositories.all[2];
    assert.ok(excluded && !asked.includes(excluded.root),
      `the unselected repository was read anyway: ${JSON.stringify(asked)}`);
  });

  it('restores every repository when the selection is cleared', async () => {
    const { graph, repositories, scope } = await api();
    scope.clear();
    const asked = await logCwds(() => graph.refresh());
    assert.deepEqual(asked, repositories.all.map((each) => each.root).sort());
  });

  it('does not count a walk of another repository that started before and ends inside the window', async () => {
    const { graph, repositories, scope } = await api();
    const docs = repositories.all.find((each) => each.root.endsWith('/docs'));
    assert.ok(docs, 'the docs repository');
    // The injected delay: docs' `git log` exits only when the test lets it, as on a loaded machine.
    const executor = repositories.git as unknown as { spawn: (...args: unknown[]) => import('node:child_process').ChildProcess };
    const spawn = executor.spawn;
    const held: (() => void)[] = [];
    executor.spawn = (...args: unknown[]) => {
      const child = spawn(...args);
      const [, argv, options] = args as [string, string[], { cwd?: string }];
      if (options.cwd === docs.root && isPageRead(argv)) {
        const on = child.on.bind(child);
        child.on = ((event: string, listener: (...a: unknown[]) => void) => (event === 'close'
          ? on('close', (...a: unknown[]) => { held.push(() => listener(...a)); })
          : on(event, listener))) as typeof child.on;
      }
      return child;
    };
    let first: Promise<void> | undefined;
    try {
      scope.clear();
      first = graph.refresh();
      await waitFor(() => held.length > 0, 'docs\' walk to exit and be held');
      executor.spawn = spawn;
      const chosen = repositories.all.filter((each) => each.root !== docs.root);
      scope.set({ kind: 'repositories', roots: chosen.map((each) => each.workspacePath) });
      const ended = new Set<string>();
      const asked = await logCwds(async () => {
        const second = graph.refresh();
        for (const release of held.splice(0)) release();
        await second;
      }, ended);
      assert.ok(ended.has(docs.root), `the control: docs' held walk ended inside the window (${JSON.stringify([...ended])})`);
      assert.deepEqual(asked, chosen.map((each) => each.root).sort());
    } finally {
      executor.spawn = spawn;
      for (const release of held.splice(0)) release();
      await first;
      scope.clear();
    }
  });
});
