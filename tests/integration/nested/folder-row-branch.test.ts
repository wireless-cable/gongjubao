import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, waitFor, withBranchName, type ChangeRow } from '../support/harness';

/**
 * New Branch… on a folder row of the Changes view.
 *
 * @covers REQ-BRN-071
 *
 * A folder row carries no entry of its own, so `repositoriesOf` found no repository in it and
 * New Branch asked which of the three, as the palette does. The folder's files say which: the
 * case changes a file of `sdk`, nested in `app`, so "the first repository" is the wrong answer.
 */
describe('IT-BRN-071 — New Branch… on a Changes folder row branches that folder\'s repository', function () {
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
    git(cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').map((line) => line.trim()).filter(Boolean);
  const NAME = 'scoped/folder-row';

  afterEach(() => {
    const sdk = join(folder('app'), 'vendor', 'sdk');
    git(sdk, 'checkout', '--', 'client.ts');
    for (const cwd of [folder('app'), sdk, folder('docs')]) {
      if (branches(cwd).includes(NAME)) git(cwd, 'branch', '-D', NAME);
    }
  });

  it('creates the branch in the repository of the folder\'s files, without asking which', async () => {
    const app = folder('app');
    const sdk = join(app, 'vendor', 'sdk');
    const docs = folder('docs');
    const { repositories, changes } = await api();
    await waitFor(() => repositories.all.length === 3, 'app, sdk and docs to be discovered');
    writeFileSync(join(sdk, 'client.ts'), 'export const sdk = 140;\n');
    await repositories.rescan();

    // The row VS Code hands the command: a folder holding the changed file, as the tree built it.
    const folders = (node?: ChangeRow): ChangeRow[] => changes.getChildren(node).flatMap((child) =>
      child.kind === 'directory' ? [child, ...folders(child)] : child.kind === 'section' || child.kind === 'repository' ? folders(child) : []);
    const holding = (row: ChangeRow): boolean => JSON.stringify(row.children).includes('client.ts');
    await waitFor(() => folders().some(holding), 'a folder row holding the changed file');
    const row = folders().find(holding) as ChangeRow;
    assert.equal(row.entry, undefined, 'the control: a folder row carries no entry of its own');
    const before = { app: branches(app), docs: branches(docs) };

    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const asked: string[] = [];
    window.showQuickPick = async (_items: unknown, options?: { title?: string; canPickMany?: boolean }) => {
      asked.push(options?.title ?? '');
      // The options step: none picked is a plain `git branch`. The root pick: dismissed.
      return options?.canPickMany ? [] : undefined;
    };
    try {
      await withBranchName(NAME, async () => vscode.commands.executeCommand('gongjubao.createBranch', row, [row]));
    } finally {
      window.showQuickPick = pick;
    }

    assert.ok(!asked.includes('Create the branch in'), `it asked which repository: ${JSON.stringify(asked)}`);
    assert.ok(branches(sdk).includes(NAME), `not created in sdk; asked ${JSON.stringify(asked)}`);
    assert.deepEqual(branches(app), before.app, 'the outer repository was branched too');
    assert.deepEqual(branches(docs), before.docs, 'an unrelated repository was branched');
  });
});
