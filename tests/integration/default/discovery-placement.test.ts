import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RepositoryManager } from '../../../src/repository/manager';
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

  it('lists a folder whose .git file points at a repository made for another working tree, read-only', async () => {
    init(real());
    mkdirSync(lure());
    writeFileSync(join(lure(), '.git'), `gitdir: ${join(real(), '.git')}\n`);
    writeFileSync(join(lure(), 'readme'), 'lure\n');
    assert.equal(await listed(lure()), true);
    const repositories = (await api()).repositories as unknown as RepositoryManager;
    assert.equal(repositories.git.trusts(lure()), false, 'the lure borrows another repository');
    assert.equal(repositories.git.trusts(real()), true);
    assert.equal(await listed(real()), true, 'the real one is untouched');
  });

  it('leaves out a folder whose .git file names a bare repository, and lists the worktrees beside that one with their trust', async () => {
    const repositories = (await api()).repositories as unknown as RepositoryManager;
    const said: unknown[] = [];
    const trust = repositories.trust as unknown as { offer(repository: { root: string }): Promise<void> };
    const offer = trust.offer.bind(repositories.trust);
    trust.offer = async (repository) => { if (repository.root.startsWith(lure()) && !repositories.git.trusts(repository.root)) said.push(repository.root); await offer(repository); };
    try {
      init(real());
      git(real(), '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'one');
      mkdirSync(lure());
      git(lure(), 'clone', '-q', '--bare', real(), '.bare');
      writeFileSync(join(lure(), '.git'), 'gitdir: ./.bare\n');
      git(lure(), 'worktree', 'add', '-q', 'main');
      git(lure(), 'worktree', 'add', '-q', '-b', 'topic', 'topic');
      assert.equal(await listed(lure()), false, 'it has no files of its own');
      assert.equal(repositories.git.trusts(lure()), false, 'nothing says that it is the folder of that repository');
      for (const name of ['main', 'topic']) {
        assert.equal(await listed(join(lure(), name)), true, name);
        assert.equal(repositories.git.trusts(join(lure(), name)), true, name);
      }
      assert.deepEqual(said, []);
    } finally {
      delete (trust as Partial<typeof trust>).offer;
    }
  });
});
