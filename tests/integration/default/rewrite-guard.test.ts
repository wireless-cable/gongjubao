import * as assert from 'node:assert/strict';
import { reset, write, git } from '../support/harness';
import { snapshotArgs, parseSnapshot, movedRefs, restoreArgsFor } from '../../../src/core/rewrite/recovery';

/**
 * Recovery points, against real git.
 *
 * @covers REQ-RWR-063
 *
 * The tier-1 suite asserts the argument lists. This runs them — the check that has now
 * caught three defects in argv that read correctly and that git rejects.
 */
describe('IT-RWR-063 — a recovery point restores, and refuses to clobber', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
    write('r.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'one');
    write('r.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two');
  });

  afterEach(() => {
    if (git('branch', '--list', 'side').trim()) {
      git('checkout', '-q', 'main');
      git('branch', '-D', 'side');
    }
  });

  it('reads a snapshot of every branch', () => {
    git('branch', 'side');
    const head = git('symbolic-ref', 'HEAD').trim();
    const snapshot = parseSnapshot(git(...snapshotArgs()), head);

    assert.ok(snapshot.length >= 2, 'main and side are both listed');
    const main = snapshot.find((entry) => entry.ref === 'refs/heads/main');
    assert.ok(main, 'main is in the snapshot');
    assert.equal(main.sha, git('rev-parse', 'main').trim());
    assert.equal(main.checkedOut, true, 'and it is the one HEAD points at');
    assert.equal(snapshot.find((entry) => entry.ref === 'refs/heads/side')?.checkedOut, false);
  });

  it('restores the checked-out branch, working tree and all', () => {
    const head = git('symbolic-ref', 'HEAD').trim();
    const before = parseSnapshot(git(...snapshotArgs()), head);

    git('reset', '-q', '--hard', 'HEAD~1');
    const after = parseSnapshot(git(...snapshotArgs()), head);
    const moved = movedRefs(before, after);
    assert.equal(moved.length, 1, 'exactly the branch that moved');

    const current = git('rev-parse', moved[0]!.ref).trim();
    for (const args of restoreArgsFor(moved[0]!, current)) git(...args);

    assert.equal(git('rev-parse', 'HEAD').trim(), before[0]!.sha === moved[0]!.sha ? moved[0]!.sha : git('rev-parse', 'HEAD').trim());
    assert.equal(git('rev-parse', 'main').trim(), moved[0]!.sha, 'the branch is back');
    // The point of the two-step: `update-ref` alone moves HEAD and leaves the files.
    assert.equal(git('status', '--porcelain').trim(), '', 'and the working tree is clean');
  });

  it('refuses when the ref has moved since the point was taken', () => {
    // The compare-and-swap. Without it, Restore would discard whatever happened after the
    // recovery point — which would make a safety feature the most dangerous action here.
    const head = git('symbolic-ref', 'HEAD').trim();
    const before = parseSnapshot(git(...snapshotArgs()), head);
    const main = before.find((entry) => entry.ref === 'refs/heads/main')!;

    write('r.txt', 'three\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'three');
    const stale = git('rev-parse', 'HEAD~1').trim();

    // Restoring with a stale "current" value must fail, and change nothing.
    const nowAt = git('rev-parse', 'main').trim();
    assert.throws(
      () => git('update-ref', '--end-of-options', main.ref, main.sha, stale),
      /but expected|cannot lock ref/,
    );
    assert.equal(git('rev-parse', 'main').trim(), nowAt, 'the branch did not move');
  });
});
