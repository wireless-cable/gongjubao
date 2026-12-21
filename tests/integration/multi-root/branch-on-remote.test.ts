import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, waitFor } from '../support/harness';

/**
 * IT-EDT-058 — a branch on its remote, and its pull request; IT-CMT-100 — the activity bar's count of
 * changes.
 *
 * @covers REQ-EDT-058, REQ-CMT-100
 *
 * `docs` gets a second remote `gh` at `git@github.com:o/r.git` (never contacted) and a branch whose upstream
 * is on `gh`; `vscode.open` is replaced by a recorder. The Repositories row's context says
 * `:linkable` only while its branch's upstream is on that host; Open Branch on Remote and Open or Create Pull Request
 * open GitHub's branch and compare pages; a branch with no upstream opens nothing. The count is read from the badge
 * of the view VS Code shows on the activity bar's icon.
 */
describe('IT-EDT-058 — a branch on its remote, and its pull request', function () {
  this.timeout(60_000);

  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const docs = (): string => {
    const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === 'docs');
    assert.ok(found, 'the docs folder should be open');
    return found.uri.fsPath;
  };
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: docs(), encoding: 'utf8', env: ENV });
  const tryGit = (...args: string[]): void => { try { git(...args); } catch { /* not there */ } };
  let opened: string[] = [];
  let infos: string[] = [];
  let realExecute: typeof vscode.commands.executeCommand;
  let realInfo: typeof vscode.window.showInformationMessage;

  const repository = async () => {
    const { repositories } = await api();
    await repositories.rescan();
    const found = repositories.all.find((each) => each.root === docs());
    assert.ok(found, 'docs is open');
    return found;
  };
  const contextOf = async (): Promise<string> => {
    const { repositoriesView } = await api();
    return String((await repositoriesView.getTreeItem(await repository())).contextValue);
  };

  beforeEach(() => {
    git('checkout', '-q', 'main');
    git('remote', 'add', 'gh', 'git@github.com:o/r.git');
    git('branch', '-q', 'topic214');
    git('config', 'branch.topic214.remote', 'gh');
    git('config', 'branch.topic214.merge', 'refs/heads/topic214');
    git('update-ref', 'refs/remotes/gh/topic214', 'HEAD');
    git('symbolic-ref', 'refs/remotes/gh/HEAD', 'refs/remotes/gh/main');
    opened = [];
    infos = [];
    realExecute = vscode.commands.executeCommand;
    realInfo = vscode.window.showInformationMessage;
    (vscode.commands as unknown as Record<string, unknown>).executeCommand = async (command: string, ...rest: unknown[]) => {
      if (command === 'vscode.open') { opened.push(String(rest[0])); return undefined; }
      return realExecute(command, ...rest);
    };
    (vscode.window as unknown as Record<string, unknown>).showInformationMessage = async (text: string) => { infos.push(text); return undefined; };
  });
  afterEach(async () => {
    (vscode.commands as unknown as Record<string, unknown>).executeCommand = realExecute;
    (vscode.window as unknown as Record<string, unknown>).showInformationMessage = realInfo;
    git('checkout', '-q', 'main');
    tryGit('branch', '-q', '-D', 'topic214');
    tryGit('branch', '-q', '-D', 'local214');
    tryGit('remote', 'remove', 'gh');
    tryGit('update-ref', '-d', 'refs/remotes/gh/HEAD');
    await repository();
  });

  it('offers both items on a Repositories row only while its upstream is on a known host', async () => {
    assert.ok(!(await contextOf()).includes(':linkable'), 'main tracks origin, a path on disk');
    git('checkout', '-q', 'topic214');
    await waitFor(async () => (await contextOf()).includes(':linkable'), 'the row says :linkable');
  });

  it('opens the branch on its remote and the page that creates its pull request', async () => {
    git('checkout', '-q', 'topic214');
    const row = await repository();
    await vscode.commands.executeCommand('gongjubao.openBranchOnRemote', row);
    await vscode.commands.executeCommand('gongjubao.openPullRequestForBranch', row);
    assert.deepEqual(opened, ['https://github.com/o/r/tree/topic214', 'https://github.com/o/r/compare/main...topic214?expand=1']);
  });

  it('opens a remote branch chip\'s own branch (a chip names its ref; `root` stands in for the Log\'s repository)', async () => {
    await vscode.commands.executeCommand('gongjubao.openBranchOnRemote', { name: 'gh/topic214', kind: 'remoteBranch', root: docs() });
    assert.deepEqual(opened, ['https://github.com/o/r/tree/topic214']);
  });

  it('opens nothing for a branch with no upstream, and says why', async () => {
    git('checkout', '-q', '-b', 'local214');
    await vscode.commands.executeCommand('gongjubao.openBranchOnRemote', await repository());
    assert.deepEqual(opened, []);
    assert.ok(infos.some((text) => text.includes('local214 has no upstream branch')), JSON.stringify(infos));
  });
});

describe('IT-CMT-100 — the activity bar counts changes as Source Control does', function () {
  this.timeout(60_000);
  const folder = (name: string): string => vscode.workspace.workspaceFolders!.find((each) => each.name === name)!.uri.fsPath;
  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const clean = async (): Promise<void> => {
    for (const name of ['app', 'sdk']) {
      execFileSync('git', ['reset', '--hard', '-q'], { cwd: folder(name), env: ENV });
      execFileSync('git', ['clean', '-fdq'], { cwd: folder(name), env: ENV });
    }
    const { repositories } = await api();
    await repositories.rescan();
  };
  beforeEach(clean);
  afterEach(clean);

  it('counts every repository\'s changes, a file staged and changed again twice, and shows nothing at 0', async () => {
    const { changeCount, repositories } = await api();
    await waitFor(() => changeCount.badge === undefined, 'no badge with no change');
    writeFileSync(join(folder('app'), 'new-215.txt'), 'untracked\n');
    writeFileSync(join(folder('sdk'), 'staged-215.txt'), 'one\n');
    execFileSync('git', ['add', 'staged-215.txt'], { cwd: folder('sdk'), env: ENV });
    writeFileSync(join(folder('sdk'), 'staged-215.txt'), 'two\n');
    await repositories.rescan();
    await waitFor(() => changeCount.badge?.value === 3, `3 changes, saw ${JSON.stringify(changeCount.badge)}`);
    rmSync(join(folder('app'), 'new-215.txt'));
    await clean();
    await waitFor(() => changeCount.badge === undefined, 'no badge again');
  });
});
