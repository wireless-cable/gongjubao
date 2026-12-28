import * as assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { addToIgnoreRevsFile, ignoredIn } from '../../../src/blame/ignore-revs';
import { BranchManagement } from '../../../src/branches/manage';
import { BranchRemover } from '../../../src/branches/remove';
import { readHeader } from '../../../src/conflicts/header';
import { GitExecutor } from '../../../src/git/executor';
import { operationState } from '../../../src/git/lock-retry';
import { editList } from '../../../src/git/repository-list';
import type { Repository, RepositoryManager } from '../../../src/repository/manager';
import { createSandbox, removeSandbox } from '../../../src/review/sandbox';
import { api, skipBecause, trustFolder } from '../support/harness';

/**
 * A named pipe in the place of a file that the extension reads itself.
 *
 * @covers REQ-ARC-041
 *
 * The writer comes late and again, so that a reader that waits gets its text: the case fails and does not hang. Git itself
 * waits for some of these files.
 */
describe('IT-ARC-041 — a named pipe in the place of a file is not waited for', function () {
  this.timeout(60_000);
  let base = '';
  let root = '';
  let hash = '';
  let git: RepositoryManager['git'];
  const sh = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();

  before(async function () {
    if (process.platform === 'win32') skipBecause(this, 'Windows has no mkfifo');
    base = realpathSync(mkdtempSync(join(tmpdir(), 'gongjubao-pipe-')));
    root = join(base, 'r');
    execFileSync('git', ['init', '-q', '-b', 'main', root]);
    writeFileSync(join(root, 'a.txt'), 'a\n');
    sh('add', 'a.txt');
    sh('commit', '-q', '-m', 'one');
    hash = sh('rev-parse', 'HEAD');
    git = ((await api()).repositories as unknown as RepositoryManager).git;
    // The files are the subject here, and not the trust of the repository that holds them.
    await trustFolder(root);
  });
  after(() => { if (base) rmSync(base, { recursive: true, force: true }); });

  async function piped<T>(path: string, late: string, body: () => T | Promise<T>): Promise<T> {
    execFileSync('mkfifo', [path]);
    const writer = spawn('sh', ['-c', 'while sleep 0.2; do echo "$1" > "$0"; done', path, late], { stdio: 'ignore' });
    try {
      return await body();
    } finally {
      writer.kill();
      rmSync(path);
    }
  }

  it('in the header of an operation', async () => {
    mkdirSync(join(root, '.git', 'rebase-merge'));
    const repository = { root, gitDir: join(root, '.git'), state: { operation: 'rebase', branch: 'main' } } as unknown as Repository;
    const header = await piped(join(root, '.git', 'rebase-merge', 'head-name'), 'refs/heads/late', () => readHeader(git, repository));
    rmSync(join(root, '.git', 'rebase-merge'), { recursive: true });
    assert.equal(header?.branch, 'main');
  });

  it('in a head of an operation, and the state is then not known', async () => {
    // With the reftable format two heads are refs: git answers that they are not there.
    const noRef = async () => '';
    assert.notEqual(await operationState(join(root, '.git'), noRef), null, 'the control');
    assert.equal(await piped(join(root, '.git', 'MERGE_HEAD'), hash, () => operationState(join(root, '.git'), noRef)), null);
  });

  it('in the list of the commits that blame ignores, and nothing is added to it', async () => {
    const file = join(root, '.git-blame-ignore-revs');
    assert.equal((await piped(file, hash, () => ignoredIn(git, root))).size, 0);
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const said: string[] = [];
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await piped(file, 'f'.repeat(40), async () => {
        assert.equal(await addToIgnoreRevsFile(git, root, [hash]), false);
        assert.ok(lstatSync(file).isFIFO());
      });
      assert.match(said.join('\n'), /^Could not read \.git-blame-ignore-revs, so nothing was written/);
    } finally {
      window.showWarningMessage = warn;
    }
  });

  it('in a list of the git directory, which is left alone', async () => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    window.showWarningMessage = async () => undefined;
    mkdirSync(join(root, '.git', 'info'), { recursive: true });
    const list = join(root, '.git', 'info', 'piped');
    try {
      await piped(list, 'late', () => {
        let given: string | null = null;
        assert.equal(editList({ root, commonDir: join(root, '.git') } as unknown as Repository, 'info/piped', 'A change', (text) => (given = text), () => 'refused', git), false);
        assert.equal(given, null);
      });
    } finally {
      window.showWarningMessage = warn;
    }
  });

  const silent = { debug() {}, info() {}, warn() {}, error() {}, show() {} } as unknown as vscode.LogOutputChannel;
  const manager = () => ({ git, all: [] }) as unknown as RepositoryManager;

  it('in the records of the worktrees, before a branch is deleted', async () => {
    const record = join(root, '.git', 'worktrees', 'w');
    mkdirSync(record, { recursive: true });
    sh('branch', 'gone');
    const window = vscode.window as unknown as Record<string, unknown>;
    const error = window.showErrorMessage;
    const said: string[] = [];
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    const remover = new BranchRemover(manager(), silent) as unknown as {
      removeBranch(target: Repository, branch: string, fact: { sha: string; tracking: string; lost: [] }): Promise<unknown>;
    };
    const target = { root, gitDir: join(root, '.git'), commonDir: join(root, '.git') } as unknown as Repository;
    try {
      // The late text would say that this worktree holds the branch.
      const kept = await piped(join(record, 'HEAD'), 'ref: refs/heads/gone', () => remover.removeBranch(target, 'gone', { sha: hash, tracking: '', lost: [] }));
      assert.deepEqual(said, [], 'the branch is deleted');
      assert.notEqual(kept, null);
      assert.equal(sh('branch', '--list', 'gone'), '');
    } finally {
      window.showErrorMessage = error;
      rmSync(join(root, '.git', 'worktrees'), { recursive: true });
    }
  });

  it('in the record of a worktree that is gone, before the records are pruned', async () => {
    const record = join(root, '.git', 'worktrees', 'w');
    mkdirSync(record, { recursive: true });
    const management = new BranchManagement(manager(), silent, undefined as never) as unknown as {
      lossySubmodules(target: Repository, worktrees: readonly unknown[]): Promise<{ unlisted: string[] }>;
    };
    try {
      const { unlisted } = await piped(join(record, 'gitdir'), join(base, 'late', '.git'),
        () => management.lossySubmodules({ root, commonDir: join(root, '.git') } as unknown as Repository, [{ path: join(base, 'late'), prunable: 'gone' }]));
      assert.deepEqual(unlisted, [record]);
    } finally {
      rmSync(join(root, '.git', 'worktrees'), { recursive: true });
    }
  });

  it('in the list of the other object stores, when a dry run copies the repository', async () => {
    const executor = new GitExecutor(git.path, undefined, undefined, undefined, () => false);
    const storage = join(base, 'storage');
    mkdirSync(storage);
    executor.sandboxStorage(storage);
    await piped(join(root, '.git', 'objects', 'info', 'alternates'), '/late', async () => {
      const sandbox = await createSandbox(executor, { root, gitDir: join(root, '.git'), trusted: true }, storage, 'pipe');
      const written = readFileSync(join(sandbox.tree, '.git', 'objects', 'info', 'alternates'), 'utf8');
      await removeSandbox(sandbox);
      assert.doesNotMatch(written, /late/);
    });
  });
});
