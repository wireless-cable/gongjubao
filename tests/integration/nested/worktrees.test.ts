import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor, EXTENSION_ID, hideBranches } from '../support/harness';

/**
 * IT-BRN-060 — the Worktrees view lists git worktrees, nested repositories folded into theirs.
 *
 * @covers REQ-BRN-060
 *
 * "worktree is currently showing nested repos … I want worktrees here, but
 * it shall be git worktrees … if nested repos have worktrees, omit them". Measured before the change in this very
 * workspace (app, its nested vendor/sdk, docs): three headings, `sdk` one of them, and a worktree made by hand in
 * sdk listed under it. Here: a linked worktree of app (`wtpath1`) and one of the nested sdk (`sdk-wt`); the view
 * must show two headings, app and docs, sdk and its worktree nowhere. Rows are folder / branch (*this window* on a
 * folder open here) / the full path and the nested repositories in the tooltip. The row actions (Open, Delete) and
 * the click that only scopes are kept from the multi-root version of this test.
 */
type Row = { path?: string; root?: string };
type Item = { label?: string | { label: string }; description?: string; tooltip?: { value: string } | string; contextValue?: string; command?: vscode.Command };

describe('IT-BRN-060 — the Worktrees view lists git worktrees, nested repositories folded into theirs', function () {
  this.timeout(60_000);
  before(hideBranches);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  let away = '';
  let app = '';
  let sdk = '';
  let docs = '';
  const wtpath1 = () => join(away, 'wtpath1');
  const sdkWt = () => join(away, 'sdk-wt');

  before(async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'app, sdk and docs to be discovered');
    const rootOf = (suffix: string) => repositories.all.find((repository) => repository.root.endsWith(suffix))!.root;
    app = rootOf('/nested/app');
    sdk = rootOf('/app/vendor/sdk');
    docs = rootOf('/nested/docs');
    away = realpathSync(mkdtempSync(join(tmpdir(), 'it-brn-060-')));
    git(app, 'worktree', 'add', '-q', '-b', 'it-060-app', wtpath1());
    git(sdk, 'worktree', 'add', '-q', '-b', 'it-060-sdk', sdkWt());
  });
  after(() => {
    for (const [repository, path, branch] of [[app, wtpath1(), 'it-060-app'], [sdk, sdkWt(), 'it-060-sdk']] as const) {
      try { git(repository, 'worktree', 'remove', '--force', path); } catch { /* removed by the test */ }
      try { git(repository, 'worktree', 'prune'); git(repository, 'branch', '-D', branch); } catch { /* never made */ }
    }
    rmSync(away, { recursive: true, force: true });
  });

  const read = async () => {
    const { worktrees } = await api();
    await worktrees.refresh();
    const item = (element: unknown) => worktrees.getTreeItem(element) as Item;
    const text = (element: unknown) => {
      const it = item(element);
      const label = typeof it.label === 'string' ? it.label : it.label?.label;
      const tooltip = typeof it.tooltip === 'string' ? it.tooltip : it.tooltip?.value;
      return { label, description: it.description, tooltip, contextValue: it.contextValue };
    };
    const groups = worktrees.getChildren() as Row[];
    return groups.map((group) => ({ root: group.root, heading: text(group), rows: (worktrees.getChildren(group) as Row[]).map((row) => ({ path: row.path, ...text(row) })) }));
  };

  it('shows one heading per top-level folder, and neither a nested repository nor its worktrees', async () => {
    const seen = await read();
    console.log(`IT-BRN-060 view: ${JSON.stringify(seen.map((group) => [group.root, group.rows.map((row) => row.path)]))}`);
    assert.ok(existsSync(sdkWt()), 'the control: the nested repository has a worktree of its own');
    assert.deepEqual(seen.map((group) => group.root), [app, docs], 'a heading for the nested sdk, or one missing');
    const paths = seen.flatMap((group) => group.rows.map((row) => row.path));
    assert.ok(!paths.includes(sdk) && !paths.includes(sdkWt()), `a nested repository's worktree is listed: ${JSON.stringify(paths)}`);
    assert.deepEqual(seen[0]!.rows.map((row) => row.path), [app, wtpath1()]);
    assert.deepEqual(seen[1]!.rows.map((row) => row.path), [docs]);
  });

  it('reads folder / branch · this window, the full path and the nested repositories in the tooltip', async () => {
    const seen = await read();
    const [main, linked] = seen[0]!.rows;
    const branch = git(app, 'branch', '--show-current').trim();
    assert.deepEqual([main!.label, main!.description], ['app', `${branch} · this window`]);
    assert.deepEqual([linked!.label, linked!.description], ['wtpath1', 'it-060-app']);
    assert.match(main!.tooltip ?? '', new RegExp(`\`${app}\`[\\s\\S]*with \`vendor/sdk\` \\(nested repository\\)`));
    // wtpath1 was made by hand without the nested repository: it carries none.
    assert.doesNotMatch(linked!.tooltip ?? '', /nested/);
    assert.match(linked!.tooltip ?? '', new RegExp(`\`${wtpath1()}\``));
  });

  it('offers Open and Delete on rows, never on a heading; a click only scopes, Open asks for a new window', async () => {
    const extension = await api();
    const { worktrees } = extension;
    await worktrees.refresh();
    const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as {
      contributes: { menus: Record<string, Array<{ command: string; when?: string }>> };
    };
    // The Worktrees view's own: Branches offers Open Worktree on a branch out elsewhere too (REQ-BRN-083). The view is
    // a page since, so its row menus are `webview/context`.
    const rowMenus = manifest.contributes.menus['webview/context']!.filter((entry) => /openWorktree|removeWorktree/.test(entry.command) && entry.when?.includes("webviewId == 'gongjubao.worktrees'"));
    assert.equal(rowMenus.length, 2);
    const group = (worktrees.getChildren() as Row[])[0]!;
    const row = (worktrees.getChildren(group) as Row[]).find((candidate) => candidate.path === wtpath1())!;
    const contextOf = (element: unknown) => String((worktrees.getTreeItem(element) as Item).contextValue);
    for (const entry of rowMenus) {
      const pattern = new RegExp(/viewItem =~ \/(.*)\/$/.exec(entry.when ?? '')?.[1] ?? '^$');
      assert.ok(pattern.test(contextOf(row)), `${entry.command} on a row`);
      assert.ok(!pattern.test(contextOf(group)), `${entry.command} not on a heading`);
    }
    assert.equal((worktrees.getTreeItem(row) as Item).command, undefined, 'the row runs a command on a click');
    const commands = vscode.commands as unknown as Record<string, unknown>;
    const execute = commands.executeCommand as typeof vscode.commands.executeCommand;
    const opened: unknown[][] = [];
    commands.executeCommand = (id: string, ...args: unknown[]) =>
      id === 'vscode.openFolder' ? (opened.push(args), Promise.resolve()) : execute(id, ...args);
    try {
      extension.scope.clear();
      await extension.worktreesTree.reveal(row, { select: true, focus: false });
      await waitFor(() => extension.scope.current.kind === 'repositories', 'the selection did not scope the window');
      assert.equal(opened.length, 0, 'the selection opened a window');
      await vscode.commands.executeCommand('gongjubao.openWorktree', row);
      await vscode.commands.executeCommand('gongjubao.openWorktree', group);
    } finally {
      commands.executeCommand = execute;
      extension.scope.clear();
    }
    assert.equal(opened.length, 1, 'a heading has no path, so the second call opens nothing (the control)');
    assert.equal((opened[0]![0] as vscode.Uri).fsPath, wtpath1());
    assert.deepEqual(opened[0]![1], { forceNewWindow: true });
  });

  it('a refresh that reads the same worktrees does not redraw the view, so a click is not lost to it', async () => {
    // Every redraw makes VS Code forget which element a
    // row's handle stands for until the tree has asked for its children again, and a click landing in that gap
    // reaches `onDidChangeSelection` as an empty selection, never announced again: the window was not scoped.
    // Background refreshes (`refreshIfStale`) redrew with nothing changed. Measured in the nestedRepos label: a
    // refresh at +406 ms, the selection event at +410 ms carrying [], 3 of 6 runs.
    const { worktrees } = await api();
    await worktrees.refresh();
    let redraws = 0;
    let locked = false;
    const listening = worktrees.onDidChangeTreeData(() => { redraws += 1; });
    try {
      await worktrees.refresh();
      assert.equal(redraws, 0, 'the view redrew for a list that had not changed');
      // The control: a list that did change redraws.
      git(app, 'worktree', 'lock', wtpath1());
      locked = true;
      await worktrees.refresh();
      assert.equal(redraws, 1, 'a locked worktree did not redraw the view');
    } finally {
      listening.dispose();
      if (locked) git(app, 'worktree', 'unlock', wtpath1());
    }
  });

  it('deletes a row\'s worktree in its own folder\'s repository, without asking which', async () => {
    const { worktrees } = await api();
    await worktrees.refresh();
    const row = (worktrees.getChildren((worktrees.getChildren() as Row[])[0]) as Row[]).find((candidate) => candidate.path === wtpath1());
    assert.ok(row);
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, pick: window.showQuickPick };
    let asked = false;
    window.showWarningMessage = async () => 'Delete Worktree';
    window.showQuickPick = async () => { asked = true; return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    } finally {
      window.showWarningMessage = saved.warn;
      window.showQuickPick = saved.pick;
    }
    assert.equal(asked, false, 'no repository picker');
    assert.ok(!existsSync(wtpath1()), 'the worktree is gone');
  });
});
