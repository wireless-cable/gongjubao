import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, root } from '../support/harness';

/**
 * IT-LOG-133 — Compare with Remote.
 *
 * @covers REQ-LOG-133
 *
 * The branch two commits ahead of its upstream: the action, invoked as the Repositories row invokes it
 * (`{ root }`), always asks which remote branch with the upstream first (preselected), and lists the two
 * commits' files in a root of the Compare view (REQ-DIF-114), as Compare Versions does.
 */
describe('IT-LOG-133 — Compare with Remote', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());
  // Back to the seed, where `reset()` puts the branch (IT-SYN-043's lesson: anything else breaks a later push).
  afterEach(() => git('push', '-q', '--force', 'origin', `${git('rev-list', '--max-parents=0', 'HEAD').trim().split('\n')[0]}:refs/heads/main`));

  it('asks with the upstream first and lists the files the two commits ahead change', async () => {
    git('push', '-q', '--force', 'origin', 'HEAD:refs/heads/main');
    git('fetch', '-q', 'origin');
    git('branch', '-q', '--set-upstream-to=origin/main');
    for (const name of ['ahead1', 'ahead2']) {
      write(`${name}.txt`, `${name}\n`);
      git('add', '--', `${name}.txt`);
      git('commit', '-q', '--no-gpg-sign', '-m', name);
    }
    const extension = await api();
    await extension.repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    let offered: string[] = [];
    window.showQuickPick = async (items: unknown) => {
      const list = (await (items as Promise<vscode.QuickPickItem[]>)) as vscode.QuickPickItem[];
      offered = list.map((item) => item.label);
      return list[0];
    };
    try {
      await vscode.commands.executeCommand('gongjubao.compareWithRemote', { root: root() });
    } finally {
      window.showQuickPick = pick;
    }
    assert.equal(offered[0], 'origin/main', `the upstream is not first: ${JSON.stringify(offered)}`);
    const [top] = extension.comparisons.getChildren();
    assert.ok(top, 'no root in the Compare view');
    assert.equal(String(extension.comparisons.getTreeItem(top).label), 'origin/main ↔ HEAD');
    const walk = (nodes: ReturnType<typeof extension.comparisons.getChildren>): string[] => nodes.flatMap((node) =>
      node.kind === 'row' && node.node.kind === 'file' ? [node.node.path] : walk(extension.comparisons.getChildren(node)));
    assert.deepEqual(walk([top]).sort(), ['ahead1.txt', 'ahead2.txt']);
  });
});
