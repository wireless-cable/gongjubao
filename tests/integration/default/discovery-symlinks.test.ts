import * as assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resolveAt,
} from '../../../src/core/repository/discovery';
import { nodeFileSystem } from '../../../src/repository/filesystem';
import { discover } from '../support/spec-tables';
import { skipBecause } from '../support/harness';

/**
 * Discovery against a real filesystem, with real symbolic links.
 *
 * @covers REQ-GIT-001
 * @covers REQ-GIT-003
 *
 * **The tier-1 harness disagreed with Node, and that is the whole reason this exists.** Its
 * in-memory filesystem reported a symlink with the *target's* type, so a symlinked `.git`
 * looked like an ordinary directory and every unit test passed while the real walk rejected
 * it — `readdirSync` with `withFileTypes` does not follow links, so such an entry is neither
 * a directory nor a file. The harness is fixed too, but a model that has been wrong once is
 * not the place to prove the fix: this runs the real `readdirSync` over real links.
 *
 * No git and no VS Code: `discover` is pure over a filesystem port, and the port under it is
 * the one the extension ships.
 */
describe('IT-GIT-001 — discovery over real symbolic links', function () {
  this.timeout(30_000);

  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gongjubao-discovery-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A directory holding a real, minimal git directory — enough for `HEAD` to exist. */
  const gitDirectory = (path: string): string => {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'HEAD'), 'ref: refs/heads/main\n');
    return path;
  };

  const found = (): string[] =>
    discover(nodeFileSystem, root, { maxDepth: 6, exclude: [] })
      .repositories.map((repository) => repository.root).sort();

  it('finds a repository whose .git is a symlink to a directory', () => {
    // Nested repositories under a large tree, of which only the outermost was discovered
    // without the fix.
    const elsewhere = gitDirectory(join(root, 'store', 'repo.git'));
    mkdirSync(join(root, 'src', 'nested'), { recursive: true });
    symlinkSync(elsewhere, join(root, 'src', 'nested', '.git'), 'dir');

    assert.deepEqual(found(), [join(root, 'src', 'nested')]);
  });

  it('finds one whose .git is a symlink to a gitdir pointer file', () => {
    const target = gitDirectory(join(root, 'store', 'worktrees', 'wt'));
    mkdirSync(join(root, 'pointers'), { recursive: true });
    writeFileSync(join(root, 'pointers', 'wt.gitfile'), `gitdir: ${target}\n`);
    mkdirSync(join(root, 'src', 'wt'), { recursive: true });
    symlinkSync(join(root, 'pointers', 'wt.gitfile'), join(root, 'src', 'wt', '.git'), 'file');

    const result = discover(nodeFileSystem, root, { maxDepth: 6, exclude: [] });
    assert.deepEqual(result.repositories.map((r) => [r.root, r.kind]),
      [[join(root, 'src', 'wt'), 'worktree']]);
  });

  it('still refuses to follow a directory symlink, and says it refused', () => {
    // The loop guard is not being traded away for the fix above: a link that points back up
    // its own tree would walk forever. What changes is that the refusal is now on the record.
    gitDirectory(join(root, 'real', '.git'));
    symlinkSync(root, join(root, 'loop'), 'dir');

    const result = discover(nodeFileSystem, root, { maxDepth: 6, exclude: [] });
    assert.deepEqual(result.repositories.map((r) => r.root), [join(root, 'real')]);
    assert.equal(result.skippedCounts.symlink, 1, 'the refusal was not recorded');
    assert.deepEqual(result.skipped.filter((s) => s.reason === 'symlink'), [{ path: 'loop', reason: 'symlink' }]);
  });

  it('resolves a repository inside a dot-directory by path, which the walk will not reach', () => {
    // REQ-GIT-002's *"add one discovery missed"* against a real tree. The walk skipping
    // dot-directories is what makes adding by hand necessary, so the two are asserted
    // together: discovery finds nothing, and the direct resolution finds it.
    gitDirectory(join(root, '.cache', 'vendored', '.git'));

    const walked = discover(nodeFileSystem, root, { maxDepth: 6, exclude: [] });
    assert.deepEqual(walked.repositories, []);
    assert.equal(walked.skippedCounts.hidden, 1);
    assert.equal(resolveAt(nodeFileSystem, join(root, '.cache', 'vendored'))?.root,
      join(root, '.cache', 'vendored'));
  });

  it('stops at the directory ceiling and says which bound that was', () => {
    // The failure, in miniature: *"1 repositories in 20000 directories …
    // stopped at the directory ceiling"*. The ceiling is a setting now, so this asserts it is
    // read rather than hard-coded.
    gitDirectory(join(root, 'a', '.git'));
    for (const name of ['b', 'c', 'd', 'e']) mkdirSync(join(root, name), { recursive: true });

    const result = discover(nodeFileSystem, root, { maxDepth: 6, exclude: [], maxDirectories: 2 });
    assert.equal(result.truncated, true);
    assert.equal(result.bound, 'ceiling');
  });

  it('records an unreadable directory rather than swallowing it', function () {
    if (process.getuid?.() === 0) skipBecause(this, 'running as root, which reads anything'); // so there is nothing to prove.
    gitDirectory(join(root, 'open', '.git'));
    mkdirSync(join(root, 'closed'), { mode: 0o000 });
    try {
      const result = discover(nodeFileSystem, root, { maxDepth: 6, exclude: [] });
      assert.deepEqual(result.repositories.map((r) => r.root), [join(root, 'open')]);
      assert.equal(result.skippedCounts.unreadable, 1);
      // git's own words, or rather the filesystem's: the message names the path and the errno,
      // which is what turns "not discovered" into something a user can act on.
      assert.match(result.skipped.find((s) => s.reason === 'unreadable')?.detail ?? '', /EACCES|permission/i);
    } finally {
      // Readable again before anything tries to delete it: `rm -r` on a 0o000 directory
      // fails with the same EACCES the test was arranging, and takes the temp root with it.
      chmodSync(join(root, 'closed'), 0o700);
    }
  });
});
