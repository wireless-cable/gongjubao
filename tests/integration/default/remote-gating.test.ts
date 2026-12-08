import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, git, root, waitFor } from '../support/harness';

/**
 * IT-EDT-052 — Open on Remote is offered only where there is a remote.
 *
 * @covers REQ-EDT-052
 *
 * Without the fix the menus asked only for a repository, so with no
 * remote the entries were offered and answered "This repository has no remote to open."
 * after the click. They now also need `gongjubao.hasRemote`, which the extension publishes
 * through `setContext` — recorded here, since no API reads a context key back.
 */
describe('IT-EDT-052 — Open on Remote is offered only where there is a remote', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    try {
      git('remote', 'add', 'origin', `${root()}-remote.git`);
    } catch {
      // Still there.
    }
    // `remote remove` also took origin/main and main's upstream with it; later suites push and
    // pull against them (IT-SYN-030 c1 failed on 'no upstream configured' in the minimum label).
    git('fetch', '-q', 'origin');
    git('branch', '-q', '--set-upstream-to=origin/main', 'main');
    await (await api()).repositories.rescan();
  });

  async function published(work: () => void): Promise<boolean[]> {
    const commands = vscode.commands as unknown as Record<string, unknown>;
    const execute = commands.executeCommand as (...args: unknown[]) => Thenable<unknown>;
    const values: boolean[] = [];
    commands.executeCommand = (...args: unknown[]) => {
      if (args[0] === 'setContext' && args[1] === 'gongjubao.hasRemote') values.push(args[2] as boolean);
      return execute(...args);
    };
    try {
      work();
      await (await api()).repositories.rescan();
      // The key is published from the change handler, which settles after `rescan` does.
      await waitFor(() => values.length > 0, 'hasRemote to be published', 5_000);
    } finally {
      commands.executeCommand = execute;
    }
    return values;
  }

  it('gates both commands on the key in every menu', () => {
    const manifest = vscode.extensions.all.find((extension) => extension.id.endsWith('.gongjubao'))?.packageJSON;
    const entries = Object.values(manifest.contributes.menus as Record<string, { command?: string; when?: string }[]>)
      .flat()
      .filter((entry) => entry.command === 'gongjubao.openOnRemote' || entry.command === 'gongjubao.copyLinkToRemote')
      .filter((entry) => !/view == gongjubao\.changes|webviewId == 'gongjubao\.changes'/.test(entry.when ?? ''));
    assert.ok(entries.length >= 4, 'the control: the entries exist');
    for (const entry of entries) assert.match(entry.when ?? '', /gongjubao\.hasRemote/, JSON.stringify(entry));
  });

  it('publishes false once the only remote is removed, and true with it', async () => {
    const without = await published(() => git('remote', 'remove', 'origin'));
    assert.equal(without.at(-1), false);
    const withRemote = await published(() => git('remote', 'add', 'origin', `${root()}-remote.git`));
    assert.equal(withRemote.at(-1), true);
  });
});
