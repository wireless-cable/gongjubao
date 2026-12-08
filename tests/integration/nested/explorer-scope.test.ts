import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { api, waitFor, withBranchName } from '../support/harness';
import { repositoryScopedRows } from '../support/spec-tables';

/**
 * A menu opened on a file acts on that file's repository.
 *
 * @covers REQ-EDT-054
 *
 * In a monorepo with nested repositories, creating a branch from a file creates it in the
 * repository the file belongs to, and in no other. The defect: a branch in
 * `this.repositories.all[0]` — whichever repository discovery happened to list first — with
 * nothing said about it.
 *
 * **Asserted on both repositories.** Checking only the inner one passes while the command
 * branches both, which is the failure mode that survives review.
 */
describe('IT-EDT-054 — New Branch… from the Explorer branches one repository', function () {
  this.timeout(60_000);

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

  const branches = (cwd: string): string[] =>
    git(cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')
      .split('\n').map((line) => line.trim()).filter(Boolean);

  /**
   * Drive the dialogs the command opens, so the assertion is about which repository it
   * acted on and not about which widget appeared.
   *
   * `showQuickPick` answers `[]` — the options step is `canPickMany`, and no options chosen
   * is a plain `git branch`. The branch's name box is `withBranchName`'s, the tag's an input box.
   */
  async function withDialogs<T>(name: string, run: () => Promise<T>): Promise<T> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const input = window.showInputBox;
    const pick = window.showQuickPick;
    window.showInputBox = async () => name;
    window.showQuickPick = async () => [];
    try {
      return await withBranchName(name, run);
    } finally {
      window.showInputBox = input;
      window.showQuickPick = pick;
    }
  }

  before(async () => {
    const { repositories } = await api();
    await waitFor(() => repositories.all.length === 3, 'app, sdk and docs to be discovered');
  });

  afterEach(() => {
    for (const cwd of [folder('app'), join(folder('app'), 'vendor', 'sdk'), folder('docs')]) {
      for (const name of branches(cwd)) {
        if (name.startsWith('scoped/')) git(cwd, 'branch', '-D', name);
      }
    }
  });

  it('creates the branch in the nested repository and in no other', async () => {
    const app = folder('app');
    const sdk = join(app, 'vendor', 'sdk');
    const docs = folder('docs');
    const before = { app: branches(app), sdk: branches(sdk), docs: branches(docs) };

    const file = vscode.Uri.file(join(sdk, 'client.ts'));
    await withDialogs('scoped/inner', () =>
      vscode.commands.executeCommand('gongjubao.createBranch', file, [file]) as Promise<void>);

    await waitFor(() => branches(sdk).includes('scoped/inner'),
      'the branch to appear in the repository the file belongs to');
    // And nowhere else. `app` contains `sdk`, so a resolver that stopped at the outermost
    // match would land here; `docs` is the "first repository" guess's other victim.
    assert.deepEqual(branches(app), before.app, 'the outer repository was branched too');
    assert.deepEqual(branches(docs), before.docs, 'an unrelated repository was branched');
  });

  it('creates it in the outer repository for a file that is the outer one\'s', async () => {
    // The control, and it is the assertion that makes the case above mean anything: a
    // resolver hard-wired to the innermost *nested* repository, or to `sdk` by accident,
    // would pass the first test and fail this one.
    const app = folder('app');
    const sdk = join(app, 'vendor', 'sdk');
    const before = branches(sdk);

    const file = vscode.Uri.file(join(app, 'README.md'));
    await withDialogs('scoped/outer', () =>
      vscode.commands.executeCommand('gongjubao.createBranch', file, [file]) as Promise<void>);

    await waitFor(() => branches(app).includes('scoped/outer'), 'the branch to appear in app');
    assert.deepEqual(branches(sdk), before, 'the nested repository was branched too');
  });

  it('tags the nested repository, which is the row that used to pick the first one', async () => {
    // **The defect's exact shape.** With `BranchManagement.target` as
    // `repository ?? this.repositories.all[0]`, and `gongjubao.createTag` dropping its
    // argument, New Tag… on a file in `sdk` tags whichever repository discovery
    // listed first, silently. New Branch… asks instead (`pickRoots` prompts when there is
    // more than one), so this is the row where the wrong answer would come without a word.
    const app = folder('app');
    const sdk = join(app, 'vendor', 'sdk');
    const docs = folder('docs');
    const tags = (cwd: string) => git(cwd, 'tag', '--list').split('\n').map((l) => l.trim()).filter(Boolean);
    const before = { app: tags(app), docs: tags(docs) };

    const file = vscode.Uri.file(join(sdk, 'client.ts'));
    try {
      await withDialogs('scoped-tag', () =>
        vscode.commands.executeCommand('gongjubao.createTag', file) as Promise<void>);

      // The failure names where it *did* go, because "not in sdk" is only half the answer:
      // under the code before the fix the tag is created in `all[0]` and nothing says so.
      // `waitFor` takes its message up front, so the state is read here, after the wait.
      try {
        await waitFor(() => tags(sdk).includes('scoped-tag'), 'the tag to appear in sdk');
      } catch {
        assert.fail(`the tag never reached sdk — app: [${tags(app)}]`
          + ` sdk: [${tags(sdk)}] docs: [${tags(docs)}]`);
      }
      assert.deepEqual(tags(app), before.app, 'the outer repository was tagged too');
      assert.deepEqual(tags(docs), before.docs, 'an unrelated repository was tagged');
    } finally {
      for (const cwd of [app, sdk, docs]) {
        if (tags(cwd).includes('scoped-tag')) git(cwd, 'tag', '-d', 'scoped-tag');
      }
    }
  });

  it('has a repository-level row for every command that could get this wrong', () => {
    // The eleven rows of the Explorer's submenu that act on a repository rather than on the
    // clicked file. They all reach it through one resolution — `invokedOn` reading the URI —
    // so this pins the list that resolution has to cover.
    assert.equal(repositoryScopedRows().length, 11);
    assert.ok(repositoryScopedRows().some((row) => row.command === 'gongjubao.createBranch'));
  });
});
