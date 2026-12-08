import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, root, waitFor, write } from '../support/harness';

/**
 * IT-EDT-001 — the gutter's own quick-diff provider, and only where VS Code's Git draws none.
 *
 * @covers REQ-EDT-001
 *
 * A `SourceControl` named "GongJuBao" stood in Source Control's Repositories as if
 * it were one. VS Code's built-in Git already marks the gutter against the index; this
 * extension's provider (reachable only through a `SourceControl` in the stable API) is needed
 * where the built-in does not run, and is then labelled for what it is. The tier-2 host has
 * `vscode.git`, so the control is `git.enabled` turned off and on again.
 */
describe('IT-EDT-001 — gutter markers come from one provider, never a phantom repository', function () {
  this.timeout(30_000);
  const config = () => vscode.workspace.getConfiguration('git');
  let saved: boolean | undefined;
  before(() => { saved = config().inspect<boolean>('enabled')?.globalValue; });
  after(async () => { await config().update('enabled', saved, vscode.ConfigurationTarget.Global); });

  it('registers no SourceControl while the built-in Git is on', async () => {
    const extension = await api();
    const builtIn = vscode.extensions.getExtension<{ getAPI(version: 1): { repositories: { rootUri: vscode.Uri }[] } }>('vscode.git');
    assert.ok(builtIn, 'the control: the built-in Git is installed here');
    // The gutter still has markers: the built-in Git has this repository open, and draws them.
    const builtInApi = (await builtIn.activate()).getAPI(1);
    await waitFor(() => builtInApi.repositories.some((r) => r.rootUri.fsPath === root()), 'the built-in Git to open the repository');
    assert.equal(extension.quickDiff.active, false, 'a SourceControl was registered beside the built-in Git');
  });

  it('marks against the index when the built-in Git is off, and steps back when it returns', async () => {
    const extension = await api();
    write('gutter.txt', 'one\n');
    git('add', 'gutter.txt');
    await config().update('enabled', false, vscode.ConfigurationTarget.Global);
    await waitFor(() => extension.quickDiff.active, 'the provider to take over the gutter');
    const original = extension.quickDiff.provideOriginalResource(vscode.Uri.file(`${root()}/gutter.txt`));
    assert.equal(original?.scheme, 'gongjubao-git', 'the original document is not a revision');
    assert.match(original?.query ?? '', /kind%3Dindex|kind=index/, `measured against the index: ${original?.toString()}`);
    await config().update('enabled', true, vscode.ConfigurationTarget.Global);
    await waitFor(() => !extension.quickDiff.active, 'the provider to step back for the built-in Git');
  });
});
