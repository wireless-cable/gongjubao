import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * Set Review Mode… and the status-bar item, in a real host. The quick pick is answered by
 * the test (showQuickPick replaced for the call); no VS Code API reads a status-bar item back, so the
 * item prototype's `text` setter and `hide` are wrapped and what the item was given is recorded.
 *
 * @covers REQ-RVW-006
 */
describe('IT-RVW-006 — Set Review Mode… writes the user setting and the status bar follows it', function () {
  this.timeout(30_000);
  const setting = () => vscode.workspace.getConfiguration('gongjubao');
  afterEach(async () => setting().update('reviewMode', undefined, vscode.ConfigurationTarget.Global));

  it('writes the machine-scope setting to the user settings, shows Review: Some, and hides the item again at None', async () => {
    await api();
    const probe = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
    const prototype = Object.getPrototypeOf(probe) as Record<string, unknown>;
    probe.dispose();
    const text = Object.getOwnPropertyDescriptor(prototype, 'text');
    const hide = prototype.hide as (this: vscode.StatusBarItem) => void;
    assert.ok(text?.set && text.get && typeof hide === 'function', 'the control: StatusBarItem has a text accessor and hide');
    const shown: string[] = [];
    let hidden = 0;
    Object.defineProperty(prototype, 'text', {
      configurable: true, get: text.get,
      set(value: string) { if (/Review:/.test(value)) shown.push(value); text.set?.call(this, value); },
    });
    prototype.hide = function (this: vscode.StatusBarItem) { if (/Review:/.test(this.text)) hidden += 1; return hide.call(this); };
    const window = vscode.window as unknown as Record<string, unknown>;
    const showQuickPick = window.showQuickPick;
    let offered: { label: string; detail?: string; description?: string }[] = [];
    let answer = 'Some';
    window.showQuickPick = async (items: { label: string }[]) => {
      offered = items;
      return items.find((item) => item.label === answer);
    };
    try {
      await vscode.commands.executeCommand('gongjubao.setReviewMode');
      assert.deepEqual(offered.map((item) => [item.label, item.description]), [['None', 'Current'], ['Some', undefined], ['All', undefined]]);
      assert.match(offered[1]?.detail ?? '', /^Review what changes history/);
      const inspected = setting().inspect('reviewMode');
      assert.equal(inspected?.globalValue, 'some', 'in the user settings');
      assert.equal(inspected?.workspaceValue, undefined);
      await waitFor(() => shown.at(-1) === '$(eye) Review: Some', 'the status bar to read Review: Some');
      answer = 'None';
      await vscode.commands.executeCommand('gongjubao.setReviewMode');
      assert.equal(setting().inspect('reviewMode')?.globalValue, 'none');
      await waitFor(() => hidden > 0, 'the item to be hidden at None');
    } finally {
      window.showQuickPick = showQuickPick;
      Object.defineProperty(prototype, 'text', text);
      prototype.hide = hide;
    }
  });
});
