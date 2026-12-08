import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';
import { emptyState } from '../../../src/core/changes/rows';

/**
 * IT-GIT-001 — while repositories are being looked for, the Changes view says so.
 *
 * @covers REQ-GIT-001
 *
 * DP2's design review, B1: `gongjubao.hasRepository` is false until discovery has found
 * something, so the empty Changes view said "No Git repository is open" and offered Initialize
 * Repository… during every scan. `gongjubao.scanning` is true from activation until the walk
 * ends, set with the repository count in one update, and the no-repository text needs it false.
 */
describe('IT-GIT-001 — the Changes view says it is looking while repositories are found', function () {
  this.timeout(30_000);

  it('shows "no repository" only once a scan has ended without one', async () => {
    // The view is a webview page, which `viewsWelcome` does not reach; the page draws the three
    // states itself (UT-CMT-090), from the two keys this case reads.
    const manifest = vscode.extensions.all.find((extension) => extension.id.endsWith('.gongjubao'))?.packageJSON;
    const welcome = ((manifest.contributes.viewsWelcome ?? []) as { view: string }[]).filter((entry) => entry.view === 'gongjubao.changes');
    assert.deepEqual(welcome, [], 'no welcome content left for a view that cannot show it');
    const extension = await api();
    const keys = extension.contextKeys();
    const state = emptyState(keys['gongjubao.scanning'] as boolean, keys['gongjubao.hasRepository'] as boolean);
    assert.equal(state.text.message, 'There are no changes: every file matches the last commit.', 'with a repository open');
    assert.ok(emptyState(true, false).text.message.startsWith('Looking for Git repositories'));
    assert.ok(emptyState(false, false).text.message.startsWith('No Git repository is open'));
  });

  it('turns gongjubao.scanning on for a rescan and off after it, with the repository count in the same update', async () => {
    const extension = await api();
    assert.equal(extension.contextKeys()['gongjubao.scanning'], false, 'the control: activation\'s scan has ended');
    assert.equal(extension.contextKeys()['gongjubao.hasRepository'], true);
    const seen: Array<{ scanning: boolean; keys: Record<string, unknown> }> = [];
    const listener = extension.repositories.onDidChangeScanning((scanning) => {
      // After the publisher's update, which the extension's own listener started first.
      setImmediate(() => seen.push({ scanning, keys: { ...extension.contextKeys() } }));
    });
    try {
      await extension.repositories.rescan();
      await waitFor(() => seen.length >= 2, 'both scanning events read back');
    } finally {
      listener.dispose();
    }
    assert.deepEqual(seen.map((each) => each.scanning), [true, false], JSON.stringify(seen));
    assert.equal(seen[0]?.keys['gongjubao.scanning'], true, 'on while looking');
    assert.equal(seen[1]?.keys['gongjubao.scanning'], false, 'off after');
    assert.equal(seen[1]?.keys['gongjubao.hasRepository'], true, 'and the repository still there in the same update');
  });
});
