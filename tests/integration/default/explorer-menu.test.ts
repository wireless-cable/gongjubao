import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, root, waitFor, write } from '../support/harness';
import { EXPLORER_GIT_ABSENT, explorerGitCommands } from '../support/spec-tables';

/**
 * Every row of the Explorer's Git submenu runs something.
 *
 * @covers REQ-EDT-053
 *
 * `UT-EDT-053` holds the manifest to the table; this holds the **running host** to it. The
 * two are different claims: a command can be contributed in `package.json` and never
 * registered at activation, and VS Code shows that row anyway — it fails on click with
 * *"command 'x' not found"*, which is the greyed-out row REQ-LOG-121 forbids, arrived at
 * from the other side.
 */
describe('IT-EDT-053 — the Explorer submenu\'s commands all exist at runtime', function () {
  this.timeout(30_000);

  it('registers every command the submenu offers', async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    // The control: an empty command list would report every row as missing, not as present,
    // so this assertion is about the set being real.
    assert.ok(registered.has('gongjubao.showBranches'), 'the extension did not activate');

    const missing = explorerGitCommands().filter((command) => !registered.has(command));
    assert.deepEqual(missing, [], `contributed but never registered: ${missing.join(', ')}`);
  });

  it('does not register the four rows the requirement\'s audit claims it does', async () => {
    // REQ-EDT-053's audit says "every one of them is a command this build already
    // registers". These four are not registered, which is why they are absent from the menu
    // rather than greyed in it. The day one is built, this fails and its row is owed.
    const registered = await vscode.commands.getCommands(true);
    const ours = registered.filter((command) => command.startsWith('gongjubao.'));
    assert.ok(ours.length > 100, `only ${ours.length} commands — the host is not the one under test`);

    for (const suspect of ['gongjubao.commitFile', 'gongjubao.showCurrentRevision',
      'gongjubao.resetHead', 'gongjubao.clone']) {
      assert.ok(!registered.includes(suspect), `${suspect} exists now — EXPLORER_GIT_ABSENT is stale`);
    }
    assert.equal(EXPLORER_GIT_ABSENT.length, 4);
  });

  // Stage has its own case (IT-NTF-022). Pull, push and fetch run on the repository, with no file to read.
  it('takes the clicked file, as the Explorer gives it', async () => {
    write('one.txt', 'changed\n');
    await (await api()).repositories.rescan();
    const uri = vscode.Uri.file(join(root(), 'one.txt'));
    const window = vscode.window as unknown as Record<string, unknown>;
    const names = ['showQuickPick', 'showInputBox', 'showWarningMessage', 'showInformationMessage', 'showErrorMessage'];
    const saved = Object.fromEntries(names.map((name) => [name, window[name]]));
    // Each question is cancelled.
    for (const name of names) window[name] = async () => undefined;
    const threw: string[] = [];
    try {
      for (const command of explorerGitCommands().filter((each) => !/\.(stage|annotate|pull|push|fetch|openOnRemote)$/.test(each))) {
        let ended = false;
        void Promise.resolve(vscode.commands.executeCommand(command, uri, [uri]))
          .catch((error: Error) => { threw.push(`${command}: ${error.message}`); })
          .finally(() => { ended = true; });
        // A list of its own stays open until something closes it.
        await waitFor(async () => {
          await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
          return ended;
        }, `${command} to end`);
      }
    } finally {
      Object.assign(window, saved);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await reset();
    }
    assert.deepEqual(threw, []);
  });
});
