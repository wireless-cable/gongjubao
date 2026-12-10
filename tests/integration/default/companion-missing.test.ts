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

  it('Install installs the companion from the gallery, else opens the release page; the store button opens its page; installed, it is asked again', async () => {
    const extension = await seam();
    const client = extension.companion as unknown as {
      forceRemote: string | undefined; missingSaid: boolean; run: (command: string, ...args: unknown[]) => Promise<unknown>;
    };
    const window = vscode.window as unknown as Record<string, unknown>;
    const env = vscode.env as unknown as Record<string, unknown>;
    const saved = { show: window.showInformationMessage, open: env.openExternal, run: client.run };
    const ran: unknown[][] = [];
    const opened: string[] = [];
    let pick = 'Install';
    let gallery = false;
    let declined = false;
    let installed = false;
    // The local host registers the companion a moment after the install resolves: the first asks still find nothing.
    let late = 2;
    const said: string[] = [];
    // The companion's commands, and VS Code's install and open commands, as this stub answers them.
    client.run = async (command: string, ...args: unknown[]) => {
      ran.push([command, ...args]);
      if (command === 'workbench.extensions.installExtension') {
        if (declined) { const canceled = new Error('Canceled'); canceled.name = 'Canceled'; throw canceled; }
        if (!gallery) throw new Error('Extension \'wireless-cable.gongjubao-companion\' not found.');
        installed = true;
        return undefined;
      }
      if (command === 'extension.open') return undefined;
      if (!installed || (command === 'gongjubaoCompanion.theme' && late-- > 0)) throw new Error(`command '${command}' not found`);
      if (command === 'gongjubaoCompanion.theme') {
        return { protocol: 1, kind: 'dark', id: 'Dark Modern', label: 'Dark Modern', foreground: '#CCCCCC', rules: [{ scope: 'keyword', settings: { foreground: '#C586C0' } }] };
      }
      return undefined;
    };
    window.showInformationMessage = async (text: string, ...items: string[]) => { said.push(text); return items.find((item) => item === pick); };
    env.openExternal = async (uri: vscode.Uri) => { opened.push(uri.toString(true)); return true; };
    // The notice is said once per session, and the test before this one said it.
    // Reading the theme is what asks the companion.
    const again = async () => { client.missingSaid = false; await reresolve(); void extension.tokenTheme.theme; };
    const id = 'wireless-cable.gongjubao-companion';
    try {
      client.forceRemote = 'wsl-test';
      await again();
      await waitFor(() => opened.length === 1, 'the release page after the install failed');
      assert.deepEqual(ran.filter(([command]) => command === 'workbench.extensions.installExtension'), [['workbench.extensions.installExtension', id]]);
      assert.ok((opened[0] ?? '').startsWith('https://github.com/wireless-cable/gongjubao/releases'), opened[0]);

      pick = 'Show in Marketplace';
      await again();
      await waitFor(() => ran.some(([command]) => command === 'extension.open'), 'the companion\'s extension page');
      assert.deepEqual(ran.filter(([command]) => command === 'extension.open'), [['extension.open', id]]);
      assert.equal(opened.length, 1, 'the release page opened only for the failed install');

      // The publisher trust question declined: no release page, and no install.
      pick = 'Install';
      declined = true;
      await again();
      await waitFor(() => ran.filter(([command]) => command === 'workbench.extensions.installExtension').length === 2, 'the second install');

      // Installed, but never found within the 10 s bound: the reload notice, and only after the bound.
      declined = false;
      gallery = true;
      late = Number.POSITIVE_INFINITY;
      const clicked = Date.now();
      await again();
      await waitFor(() => said.some((text) => /Reload the window/.test(text)), 'the reload notice after the bound', 20_000);
      assert.ok(Date.now() - clicked >= 9_000, `the reload notice came ${Date.now() - clicked} ms after Install, before the bound`);
      said.length = 0;

      late = 2;
      await again();
      await waitFor(() => /^companion:Dark Modern#/.test(extension.tokenTheme.theme.id), 'the companion\'s theme after the install, with no reload');
      assert.equal(opened.length, 1, 'no release page after the declined install or the one that worked');
      assert.ok(!said.some((text) => /Reload/.test(text)), `no reload notice for a companion that registered late: ${JSON.stringify(said)}`);
    } finally {
      window.showInformationMessage = saved.show;
      env.openExternal = saved.open;
      client.run = saved.run;
      client.forceRemote = undefined;
      await reresolve();
    }
  });
});
