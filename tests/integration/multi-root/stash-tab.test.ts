import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Repository } from '../../../src/repository/manager';
import type { ChangesPage } from '../../../src/views/changes-page';
import { api, waitFor } from '../support/harness';

/**
 * IT-SHV-012 — the Stashes tab with more than one repository.
 *
 * @covers REQ-SHV-009
 *
 * Two repositories get a stash and the third none, so "a root per repository with stashes" can fail both ways.
 */
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args],
  { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
type PageRow = { label: string; level: number; kind: string; slot?: number | null };

describe('IT-SHV-012 — the Stashes tab with more than one repository', function () {
  this.timeout(60_000);
  let roots: readonly Repository[] = [];
  const page = async () => (await api()).changesPage as unknown as ChangesPage;
  const rows = async () => ((await page()).stashes?.posted.at(-1)?.rows ?? []) as unknown as PageRow[];
  const send = async (message: unknown) => (await page()).receive(message as never);

  before(async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    roots = repositories.all as unknown as readonly Repository[];
    for (const [at, repository] of roots.slice(0, 2).entries()) {
      writeFileSync(join(repository.root, 'stashed.txt'), `${at}\n`);
      git(repository.root, 'stash', 'push', '-q', '--include-untracked', '-m', `of repository ${at}`, '--', 'stashed.txt');
    }
    await repositories.rescan();
    await send({ type: 'tab', tab: 'stashes' });
  });
  after(async () => {
    await send({ type: 'tab', tab: 'changes' });
    for (const repository of roots.slice(0, 2)) {
      git(repository.root, 'stash', 'clear');
      rmSync(join(repository.root, 'stashed.txt'), { force: true });
    }
    await (await api()).repositories.rescan();
  });

  it('has a root in its own colour for each repository with stashes, and none for the third', async () => {
    await waitFor(async () => (await rows()).length === 4, 'two roots with a stash each');
    const shown = await rows();
    assert.deepEqual(shown.map((row) => [row.level, row.label]), [
      [1, roots[0]!.identity.label], [2, 'of repository 0'], [1, roots[1]!.identity.label], [2, 'of repository 1'],
    ]);
    assert.equal((await page()).tabs.stashes, 2);
    const slots = shown.filter((row) => row.level === 1).map((row) => row.slot);
    assert.ok(slots.every((slot) => typeof slot === 'number') && slots[0] !== slots[1], JSON.stringify(slots));
  });

  it('applies a file of the second repository in the second repository', async () => {
    const stash = (await rows() as unknown as { id: string; label: string }[]).find((row) => row.label === 'of repository 1')!;
    await send({ type: 'open', id: stash.id });
    let file: { id: string } | undefined;
    await waitFor(async () => (file = (await rows() as unknown as { id: string; label: string }[]).find((row) => row.label === 'stashed.txt')) !== undefined, 'its file');
    await send({ type: 'select', ids: [file!.id], focus: file!.id });
    await send({ type: 'action', command: 'gongjubao.applyStashedFiles', id: file!.id });
    const changed = (root: string) => git(root, 'status', '--porcelain', '--', 'stashed.txt').trim();
    assert.deepEqual([changed(roots[0]!.root), changed(roots[1]!.root)], ['', '?? stashed.txt']);
  });
});
