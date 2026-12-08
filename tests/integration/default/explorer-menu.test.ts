import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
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
});
