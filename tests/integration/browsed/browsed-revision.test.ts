import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { api, waitFor } from '../support/harness';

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

/**
 * IT-HIS-029 — leaving a browsed revision.
 *
 * @covers REQ-HIS-029
 *
 * **A label of its own, and that is a measurement rather than a preference.** This test adds a
 * workspace folder, and there is no shared workspace it can do that in. In `default` — one
 * folder — the addition turns the workspace multi-root and restarts the extension host: 44
 * unrelated cases went red. In `multiRoot` nothing restarts, but the added folder is visible
 * to every other suite in the label and the two race; two consecutive runs failed in two
 * different places. `browsedRevision` opens the same multi-root workspace and shares it with
 * nothing.
 */
describe('IT-HIS-029 — leaving a browsed revision', function () {
  this.timeout(60_000);

  // Always, even when the assertions fail: a browsed folder left in the workspace changes what
  // every later suite is looking at, and the first version of this test proved it by leaving
  // one behind and taking a dozen unrelated suites down with it.
  // Both ends, because a run that failed part-way leaves a folder behind and the next run's
  // `find` then picks *that* one up — which is how this test reported a folder named for a
  // revision it had never asked for.
  const clear = async (): Promise<void> => {
    await vscode.commands.executeCommand('gongjubao.closeBrowsedRevision');
    await waitFor(
      () => (vscode.workspace.workspaceFolders ?? [])
        .every((each) => each.uri.scheme !== 'gongjubao-rev'),
      'no browsed folder to be left in the workspace',
    );
  };

  before(clear);

  after(async () => {
    await vscode.commands.executeCommand('gongjubao.closeBrowsedRevision');
    // Waited for, not fired and forgotten: `updateWorkspaceFolders` is asynchronous, and the
    // next suite counted four folders where it expected three because this returned first.
    await waitFor(
      () => (vscode.workspace.workspaceFolders ?? [])
        .every((each) => each.uri.scheme !== 'gongjubao-rev'),
      'the browsed folder to be gone before the next suite runs',
    );
  });

  it('adds a folder named for the revision, and takes it away again', async () => {
    await api();
    const head = git(folder('app'), 'rev-parse', 'HEAD').trim();
    const before = vscode.workspace.workspaceFolders?.length ?? 0;

    await vscode.commands.executeCommand('gongjubao.showRepositoryAtRevision', head);
    await waitFor(
      () => (vscode.workspace.workspaceFolders?.length ?? 0) > before, 'the browsed folder to appear');
    const added = vscode.workspace.workspaceFolders?.find(
      (folder) => folder.uri.scheme === 'gongjubao-rev');
    assert.ok(added, 'no folder was added for the revision');
    // *"The folder's name MUST name the revision"* — otherwise a list of folders says nothing
    // about which one is a point in the past.
    assert.ok(added.name.includes(head.slice(0, 8)), `the folder is named ${added.name}`);

    await vscode.commands.executeCommand('gongjubao.closeBrowsedRevision');
    await waitFor(
      () => (vscode.workspace.workspaceFolders?.length ?? 0) === before, 'the folder to be removed');
  });
});
