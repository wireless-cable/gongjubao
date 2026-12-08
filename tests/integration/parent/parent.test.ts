import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, waitFor, fileRows } from '../support/harness';

/**
 * One folder, and the repository is one directory down inside it.
 *
 * @covers REQ-GIT-030, REQ-GIT-031
 *
 * The regression pin for the widest defect of repository location, and the last of
 * the three shapes `RepositoryManager.locate` records as measured-broken to get one:
 *
 *     root ""     resolve("/home/u/proj/added.txt")           -> { root: "" }   default
 *     root "inj"  resolve("/home/u/proj/inj/added.txt")       -> null           ← here
 *     nested      resolve("/home/u/proj/app/vendor/sdk/x.ts") -> null           nestedRepos
 *
 * The first masked the bug and the third had a label since WP-1.9. The middle one had
 * neither — and it is its own branch, not a variation of the others: `toWorkspacePath`
 * prefixes the folder name only when several folders are open, so with one folder it
 * returns a bare `inj`. `scratch` and `untrusted` put the repository *at* the folder and
 * yield `''`; `multi-root` and `nested` open more than one folder. Nothing reached this
 * branch, and `tests/workspaces/README.md` said as much about the multi-root fixture
 * without anything acting on it.
 *
 * Both assertions below fail if a surface goes back to handing `PathResolver` an absolute
 * `fsPath`: in this shape that resolves to null, and the command does nothing, silently.
 */
describe('IT-GIT-031 — a repository below a single workspace folder', function () {
  this.timeout(30_000);

  const folder = (): string => {
    const found = vscode.workspace.workspaceFolders?.[0];
    assert.ok(found, 'one workspace folder should be open');
    return found.uri.fsPath;
  };
  const repo = (): string => join(folder(), 'inj');

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });

  it('discovers the repository below the folder, not the folder', async () => {
    const { repositories } = await api();
    await waitFor(() => repositories.all.length === 1, 'the repository in inj/ to be discovered');
    // The control for the fixture itself: the repository must be the subdirectory, not the
    // folder. If the fixture ever put it at the folder, its workspace path would be `''`,
    // which contains everything — and the two tests below would pass for the wrong reason
    // while guarding nothing. The workspace path is asserted directly in the next test,
    // which reads it out of a change row; the API surface here exposes only the absolute
    // root.
    assert.equal(repositories.all[0]?.root, repo());
  });

  it('attributes a change to it, in the workspace path space', async () => {
    const { repositories, changes } = await api();
    writeFileSync(join(repo(), 'src', 'main.ts'), 'export const answer = 43;\n');
    await repositories.rescan();

    await waitFor(() => fileRows(changes).length === 1, 'exactly one change');
    const [row] = fileRows(changes);
    // REQ-GIT-030: workspace-relative, so the repository directory is part of the path.
    assert.equal(row?.path, 'inj/src/main.ts');

    git(repo(), 'checkout', '--', 'src/main.ts');
    await repositories.rescan();
  });

  it('resolves an editor command to it', async () => {
    const { repositories } = await api();
    writeFileSync(join(repo(), 'src', 'main.ts'), 'export const answer = 44;\n');
    await repositories.rescan();

    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(repo(), 'src', 'main.ts')));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 0, 0, 0);

    // This is the assertion that was red against the defect: the resolver was asked in
    // the wrong path space, answered null, and the command returned without a word.
    await vscode.commands.executeCommand('gongjubao.stageChange');
    await waitFor(
      () => git(repo(), 'status', '--porcelain').trim() === 'M  src/main.ts',
      'the change to be staged in the repository below the folder',
    );

    git(repo(), 'reset', '--hard', 'HEAD');
    await repositories.rescan();
  });
});
