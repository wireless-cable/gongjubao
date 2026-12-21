import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api } from '../support/harness';

/**
 * A link in the text of the diff and merge views, opened by the host.
 *
 * @covers REQ-DIF-126, REQ-ARC-031
 *
 * The test plays the three pages. `vscode.open` is replaced by a recorder, so no browser opens.
 */
describe('IT-DIF-126 — the three views open a web link of the text, and nothing else', function () {
  this.timeout(60_000);

  it('opens http and https, and refuses each other scheme and a malformed address', async () => {
    const extension = await api();
    type Host = { receive(message: Record<string, unknown>): Promise<unknown> };
    const hosts: [Host, string][] = [
      [extension.sideBySide as unknown as Host, 'kind'],
      [extension.threeWay as unknown as Host, 'type'],
      [extension.mergeEditor as unknown as Host, 'type'],
    ];
    const commands = vscode.commands as unknown as Record<string, unknown>;
    const execute = commands.executeCommand as typeof vscode.commands.executeCommand;
    const opened: unknown[] = [];
    commands.executeCommand = async (command: string, ...rest: unknown[]) => {
      if (command === 'vscode.open') { opened.push(rest[0]); return undefined; }
      return execute(command, ...rest);
    };
    try {
      for (const [host, key] of hosts) {
        for (const url of [
          'command:workbench.action.quit', 'file:///etc/passwd', 'vscode://a.b/c', 'vscode-insiders://a.b/c', 'javascript:alert(1)',
          'data:text/html,x', 'mailto:a@b.example', 'ftp://a.example/', 'ssh://a.example/', '//a.example/', 'a.example', '', 'https://',
          ' https://a.example/', 'ht\ntps://a.example/', 'https:a.example', 'https://a.example/ b', 'https://a.example/\u202eb',
          'https://good.example%2F@bad.example/', 'https://good.example@bad.example/', 'https://a:b@c.example/',
          `https://a.example/${'a'.repeat(5000)}`, 42, null, ['https://a.example/'], { toString: () => 'https://a.example/' },
        ]) {
          await host.receive({ [key]: 'openLink', url });
          assert.deepEqual(opened, [], `${JSON.stringify(url)} was opened`);
        }
        // The control: a web address does open, from the same view.
        await host.receive({ [key]: 'openLink', url: 'http://a.example/b' });
        await host.receive({ [key]: 'openLink', url: 'https://a.example/c?d=e#f' });
        // Each escape as the text has it: `vscode.Uri` would give `?q=a&b=c+d` for the next one.
        await host.receive({ [key]: 'openLink', url: 'https://a.example/x%2Fy?q=a%26b%3Dc%2Bd&e=f%20g' });
        await host.receive({ [key]: 'openLink', url: 'https://A.example:8443/%E4' });
        assert.deepEqual(opened.splice(0), ['http://a.example/b', 'https://a.example/c?d=e#f',
          'https://a.example/x%2Fy?q=a%26b%3Dc%2Bd&e=f%20g', 'https://a.example:8443/%E4']);
      }
    } finally {
      commands.executeCommand = execute;
    }
  });
});
