import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { skipBecause, git, root } from '../support/harness';

/**
 * The control for the `sha256Reftable` label (REQ-GIT-053): before anything else in that label is
 * believed, the scratch repository really is sha256 + reftable, and so is a repository a test makes
 * for itself. In every other label it checks that the label is not mistaken for this one.
 *
 * @covers REQ-GIT-053
 */
describe('IT-GIT-053 — the sha256Reftable label runs on sha256 + reftable repositories', () => {
  // The label's scratch repository, or one of its halves' (`sha256Reftable-1/scratch`): the halves
  // are named `sha256Reftable1`/`2`, and checking the label's own folder name took them for a SHA-1 label.
  const inLabel = basename(root()) === 'scratch-sha256' || /^sha256Reftable-[12]$/.test(basename(dirname(root())));

  it('has a sha256 + reftable scratch repository, and git makes new ones the same way', function () {
    if (!inLabel) {
      assert.notEqual(process.env.GIT_DEFAULT_HASH, 'sha256', 'GIT_DEFAULT_HASH leaked into a SHA-1 label');
      skipBecause(this, 'not the sha256Reftable label');
    }
    assert.equal(git('rev-parse', '--show-object-format', '--show-ref-format').trim(), 'sha256\nreftable');
    assert.equal(process.env.GIT_DEFAULT_HASH, 'sha256', 'the label does not set GIT_DEFAULT_HASH');
    assert.equal(process.env.GIT_DEFAULT_REF_FORMAT, 'reftable', 'the label does not set GIT_DEFAULT_REF_FORMAT');
    const fresh = mkdtempSync(join(tmpdir(), 'gongjubao-format-'));
    try {
      execFileSync('git', ['init', '-q', fresh]);
      assert.equal(execFileSync('git', ['rev-parse', '--show-object-format', '--show-ref-format'], { cwd: fresh, encoding: 'utf8' }).trim(), 'sha256\nreftable');
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
    assert.match(git('rev-parse', 'HEAD').trim(), /^[0-9a-f]{64}$/);
  });
});
