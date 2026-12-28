import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, whileUntrusted, withWorkspaceSettings } from '../support/harness';

/**
 * The actions that write a setting of the workspace, which is a file in the folder.
 *
 * @covers REQ-ARC-041
 *
 * The runner forces trust (IT-TST-020), so `whileUntrusted` answers for `isTrusted`.
 */
describe('IT-ARC-041 — an untrusted workspace keeps its settings', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = window.showWarningMessage;
  let said: string[] = [];
  before(reset);
  beforeEach(() => {
    said = [];
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
  });
  afterEach(() => { window.showWarningMessage = saved; });

  const settings = { 'gongjubao.changes.layout': 'sections', 'gongjubao.log.hiddenColumns': ['date'] };
  const held = () => JSON.stringify([...Object.keys(settings), 'gongjubao.diff.viewer', 'git.enabled'].map((key) => {
    const found = vscode.workspace.getConfiguration(undefined, vscode.workspace.workspaceFolders?.[0]?.uri).inspect(key);
    return [key, found?.globalValue, found?.workspaceValue, found?.workspaceFolderValue];
  }));

  it('refuses each action with a message, and changes no setting', async () => {
    const extension = await api();
    const welcome = extension.firstRunFor({ keys: () => [], get: () => undefined, update: async () => undefined } as unknown as vscode.Memento);
    const actions: Record<string, () => Thenable<unknown>> = {
      'the built-in Git': () => vscode.commands.executeCommand('gongjubao.disableBuiltInGit'),
      'the Changes layout': () => vscode.commands.executeCommand('gongjubao.showRepositoriesFirst'),
      'the Log columns': () => extension.graph.receive({ kind: 'toggleColumn', column: 'hash' }),
      'the settings page': () => welcome.receive({ kind: 'set', key: 'diff.viewer', value: 'native', tab: 'workspace' }),
      'its reset': () => welcome.receive({ kind: 'reset', key: 'diff.viewer', tab: 'workspace' }),
      'its settings file': () => welcome.receive({ kind: 'json', tab: 'workspace' }),
    };
    await withWorkspaceSettings(settings, async () => {
      const before = held();
      for (const [name, action] of Object.entries(actions)) {
        said = [];
        await whileUntrusted(async () => { await action(); });
        assert.deepEqual(said, ['Changing a workspace setting does not run in an untrusted workspace. Trust this folder to enable it.'], name);
        assert.equal(held(), before, name);
      }
    });
  });

  it('still changes the user\'s own setting', async () => {
    const extension = await api();
    const columns = () => vscode.workspace.getConfiguration('gongjubao.log').inspect('hiddenColumns')?.globalValue;
    const found = columns();
    try {
      await whileUntrusted(async () => { await extension.graph.receive({ kind: 'toggleColumn', column: 'hash' }); });
      assert.deepEqual(columns(), ['hash']);
      assert.deepEqual(said, []);
    } finally {
      await vscode.workspace.getConfiguration('gongjubao.log').update('hiddenColumns', found, vscode.ConfigurationTarget.Global);
    }
  });
});
