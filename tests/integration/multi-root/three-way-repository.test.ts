import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-DIF-061 — the three-pane comparison reads the file's own repository.
 *
 * @covers REQ-DIF-061
 *
 * The view took `repositories.all[0]`, so in a workspace with several repositories it read
 * the versions of the same path in the first one. Three repositories; the one used is not
 * the first.
 */
describe('IT-DIF-061 — the three-pane comparison reads the file\'s own repository', function () {
  this.timeout(60_000);

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });

  it('shows HEAD, Staged and Local of the second repository', async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'all three repositories to be discovered');
    const repository = repositories.all[1];
    assert.ok(repository);
    const path = git(repository.root, 'ls-files').split('\n').filter(Boolean)[0] as string;
    const file = join(repository.root, path);
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, `${original}local line\n`);

    const window = vscode.window as unknown as Record<string, unknown>;
    const create = window.createWebviewPanel as typeof vscode.window.createWebviewPanel;
    let html = '';
    window.createWebviewPanel = (...args: Parameters<typeof vscode.window.createWebviewPanel>) => {
      const panel = create(...args);
      // Read when the page is set: the panel is closed in `finally`, and a closed one throws.
      const webview = panel.webview;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(webview), 'html');
      Object.defineProperty(webview, 'html', {
        configurable: true,
        get: () => html,
        set: (value: string) => { html = value; set?.set?.call(webview, value); },
      });
      return panel;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.compareThreeVersions', vscode.Uri.file(file));
    } finally {
      window.createWebviewPanel = create;
      writeFileSync(file, original);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
    const json = html.match(/id="three-way-data">([\s\S]*?)<\/script>/)?.[1];
    assert.ok(json, 'the three-pane view opened');
    const data = JSON.parse(json) as { panes: Array<{ text: string }> };
    assert.equal(data.panes[0]?.text, git(repository.root, 'show', `HEAD:${path}`));
    assert.equal(data.panes[2]?.text, `${original}local line\n`);
  });
});
