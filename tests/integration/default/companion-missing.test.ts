import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-ARC-045 — without the companion, said once, and the views fall back to the local path.
 *
 * @covers REQ-ARC-045
 *
 * The default label loads GongJuBao alone, so `gongjubaoCompanion.theme` is not found. With
 * the seam `companion.forceRemote` GongJuBao asks as in a remote session.
 */
describe('IT-ARC-045 — without the companion, said once, and the views fall back to the local path', function () {
  this.timeout(60_000);
  const editor = vscode.workspace.getConfiguration('editor');
  const reresolve = async () => {
    await editor.update('tokenColorCustomizations', {}, vscode.ConfigurationTarget.Global);
    await editor.update('tokenColorCustomizations', undefined, vscode.ConfigurationTarget.Global);
  };
  const seam = async () => (await api()) as unknown as { companion: { forceRemote: string | undefined }; tokenTheme: { theme: { id: string; rules: readonly unknown[] } } };

  it('shows the install notice once per session, and colours with this side\'s theme meanwhile', async () => {
    const extension = await seam();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInformationMessage;
    const said: string[] = [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      extension.companion.forceRemote = 'wsl-test';
      await reresolve();
      await waitFor(() => !extension.tokenTheme.theme.id.startsWith('companion:'), 'the local path after no companion answered');
      assert.ok(extension.tokenTheme.theme.rules.length > 0, 'the local theme\'s rules meanwhile');
      await waitFor(() => said.some((text) => /Install the GongJuBao Companion extension locally/.test(text)), 'the notice');
      await reresolve();
      await waitFor(() => !extension.tokenTheme.theme.id.startsWith('companion:'), 'resolved again');
      assert.equal(said.filter((text) => /GongJuBao Companion/.test(text)).length, 1, `once per session: ${JSON.stringify(said)}`);
      assert.match(said[0] ?? '', /remote session \(wsl-test\)/);
    } finally {
      window.showInformationMessage = saved;
      extension.companion.forceRemote = undefined;
      await reresolve();
    }
  });
});
