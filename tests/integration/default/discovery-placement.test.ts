import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, root } from '../support/harness';

/**
 * A folder can say its repository lives somewhere else, and the extension
 * must not believe it. Both lures were measured with the extension's own `status` argv
 * before this test existed; the control is the honest folder, which must still be found.
 *
 * @covers REQ-GIT-001
 */
describe('IT-GIT-001 — a folder whose repository says it lives elsewhere is ignored', function () {
  this.timeout(60_000);

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, {
      cwd, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
  const lure = (): string => join(root(), 'lure');
  const real = (): string => join(root(), 'real');

  const init = (folder: string): void => {
    mkdirSync(folder, { recursive: true });
    git(folder, 'init', '-q', '-b', 'main', '.');
    writeFileSync(join(folder, 'readme'), 'x\n');
  };
  const listed = async (folder: string): Promise<boolean> => {
    const extension = await api();
    await extension.repositories.rescan();
    return extension.repositories.all.some((repository) => repository.root === folder);
  };

  beforeEach(async () => {
    await reset();
    for (const folder of [lure(), real()]) rmSync(folder, { recursive: true, force: true });
  });

  afterEach(async () => {
    for (const folder of [lure(), real()]) rmSync(folder, { recursive: true, force: true });
    await (await api()).repositories.rescan();
  });

  it('lists the folder when its configuration is honest — the control', async () => {
    init(lure());
    assert.equal(await listed(lure()), true);
  });

  it('leaves it out once core.worktree points at the parent, and finds it again when that goes', async () => {
    init(lure());
    git(lure(), 'config', 'core.worktree', root());
    assert.equal(await listed(lure()), false, 'a folder whose working tree is the parent must not be a repository here');
    git(lure(), 'config', '--unset', 'core.worktree');
    assert.equal(await listed(lure()), true, 'seen again on the next walk, without a restart');
  });

  it('leaves out a .git file that points at a repository made for another working tree', async () => {
    init(real());
    mkdirSync(lure());
    writeFileSync(join(lure(), '.git'), `gitdir: ${join(real(), '.git')}\n`);
    writeFileSync(join(lure(), 'readme'), 'lure\n');
    assert.equal(await listed(lure()), false, 'the lure borrows another repository');
    assert.equal(await listed(real()), true, 'the real one is untouched');
  });
});
