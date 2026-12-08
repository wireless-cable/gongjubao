import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { reset, write, git, root } from '../support/harness';
import { ancestryArgs, actionFor, hunkVerdict, olderFirst } from '../../../src/core/diff/hunk-direction';
import { applyArgs } from '../../../src/core/patch/apply';

/**
 * The hunk menu's two decisions, against real git.
 *
 * @covers REQ-DIF-045
 * @covers REQ-DIF-046
 *
 * `UT-DIF-045` asserts the argument list and `UT-DIF-046` the truth table, and neither runs
 * git. That gap is the one `tsconfig.test.json` names in its own comment: *"exactly how
 * `filterArgs` shipped emitting `--all` after `--end-of-options` — every test asserted the
 * argument list and none ran git with it"*. Both builders here are executed.
 *
 * `--is-ancestor` and `apply --check` are **exit-code** interfaces — 1 is an answer, not a
 * failure — so these run through `spawnSync` rather than the harness's `git()`, which throws
 * on a non-zero status and would turn every negative answer into an error.
 */
describe('IT-DIF-045 — which direction a comparison implies, decided by git', function () {
  this.timeout(60_000);

  /** Exit code and stderr, where a non-zero status is one of the answers. */
  const run = (args: string[], stdin?: string): { code: number; stderr: string } => {
    const result = spawnSync('git', args, {
      cwd: root(),
      encoding: 'utf8',
      input: stdin,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
    return { code: result.status ?? -1, stderr: result.stderr ?? '' };
  };

  /** A commit on `HEAD`, and one on a branch that is never merged into it. */
  const topology = async (): Promise<{ onHead: string; offHead: string }> => {
    await reset();
    write('direction.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'on head');
    const onHead = git('rev-parse', 'HEAD').trim();

    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    // `-B` rather than `-b`: this runs once per test, and the second call would otherwise
    // fail with "a branch named … already exists" before reaching any assertion.
    git('checkout', '-q', '-B', 'hunk-direction-side');
    write('direction.txt', 'one\ntwo\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'off head');
    const offHead = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', branch);
    return { onHead, offHead };
  };

  after(() => {
    // The scratch repository is shared; other suites count its refs.
    spawnSync('git', ['branch', '-D', 'hunk-direction-side'], { cwd: root() });
  });

  it('calls a commit in HEAD history an ancestor, and offers Revert for it', async () => {
    const { onHead } = await topology();
    const probe = run(ancestryArgs(onHead));
    assert.equal(probe.code, 0, '--is-ancestor exits 0 for a commit already on this branch');
    assert.equal(actionFor(onHead, probe.code === 0), 'revert');
  });

  it('calls a commit on an unmerged branch not an ancestor, and offers Apply for it', async () => {
    const { offHead } = await topology();
    const probe = run(ancestryArgs(offHead));
    // Read before asserting: `assert.equal` from `node:assert/strict` narrows the type, so
    // testing for 0 afterwards is a compile error rather than the check it looks like.
    const isAncestor = probe.code === 0;
    // 1 is the answer "no", and anything else is git failing to understand the question —
    // which is the case this assertion exists to tell apart from it.
    assert.equal(probe.code, 1, `--is-ancestor answered ${probe.code}: ${probe.stderr.trim()}`);
    assert.equal(actionFor(offHead, isAncestor), 'apply');
  });

  it('orders a hand-picked pair oldest first, whichever way round it was given', async () => {
    // REQ-DIF-045 reads the right-hand side as the newer one, and every route that builds a
    // comparison from history already orders it that way. `Compare Versions` over two picked
    // revisions did not, so this runs the ordering probe against real git in both directions
    // and checks the answer is the same pair either way.
    const { onHead } = await topology();
    const older = git('rev-parse', 'HEAD~1').trim();
    // The new argument: the question asked of a named revision rather than of HEAD.
    // Both booleans read before either assertion: `assert.equal` from `node:assert/strict`
    // narrows the type, so testing the same code afterwards is a compile error rather than
    // the check it looks like — the trap the case above already records.
    const forward = run(ancestryArgs(older, onHead));
    const backward = run(ancestryArgs(onHead, older));
    const [forwardIsAncestor, backwardIsAncestor] = [forward.code === 0, backward.code === 0];
    assert.equal(forward.code, 0, `--is-ancestor answered ${forward.code}: ${forward.stderr.trim()}`);
    assert.equal(backward.code, 1, `--is-ancestor answered ${backward.code}: ${backward.stderr.trim()}`);
    // Picked newest first, and picked oldest first, must give the same pair.
    assert.deepEqual(olderFirst(onHead, older, forwardIsAncestor), [older, onHead]);
    assert.deepEqual(olderFirst(older, onHead, backwardIsAncestor), [older, onHead]);
  });

  it('makes git read a flag-like revision as a revision, which is what --end-of-options buys', async () => {
    await topology();
    // git refuses to *create* a ref starting with `-`, so this cannot arrive as a branch —
    // it arrives as the decoded text of a diff URI, which is not a name git vouched for.
    // The guard works if git complains about an unknown *revision* rather than an unknown
    // option, and it is `--end-of-options` that decides which.
    const probe = run(ancestryArgs('--output=/dev/null'));
    assert.notEqual(probe.code, 0, 'a bogus revision must not be treated as a success');
    assert.doesNotMatch(probe.stderr, /unknown option|usage: git merge-base/i,
      `git parsed it as an option: ${probe.stderr.trim()}`);
  });
});

describe('IT-DIF-046 — already applied, told apart from will not fit, by git', function () {
  this.timeout(60_000);

  const run = (args: string[], stdin?: string): number => spawnSync('git', args, {
    cwd: root(),
    encoding: 'utf8',
    input: stdin,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  }).status ?? -1;

  /** A one-hunk patch that turns the committed file into its next version. */
  const patchFor = async (): Promise<string> => {
    await reset();
    write('verdict.txt', 'alpha\nbeta\ngamma\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'verdict base');
    const base = git('rev-parse', 'HEAD').trim();
    write('verdict.txt', 'alpha\nBETA\ngamma\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'verdict next');
    const next = git('rev-parse', 'HEAD').trim();
    const patch = git('diff', '--no-textconv', base, next, '--', 'verdict.txt');
    // Back to the base content, so the patch has somewhere to go.
    git('checkout', '-q', base, '--', 'verdict.txt');
    git('reset', '-q');
    return patch;
  };

  const verdict = (patch: string): string => hunkVerdict(
    run(applyArgs(1, { check: true }), patch) === 0,
    run(applyArgs(1, { check: true, reverse: true }), patch) === 0,
  );

  it('proceeds while the change is not yet in the tree', async () => {
    assert.equal(verdict(await patchFor()), 'proceed');
  });

  it('says already once the tree holds the result', async () => {
    const patch = await patchFor();
    assert.equal(run(applyArgs(1, {}), patch), 0, 'the patch applied');
    // This is REQ-DIF-046's whole case: forward now fails and reverse succeeds, and without
    // the reverse run the only thing to report would be git's "patch does not apply".
    assert.equal(verdict(patch), 'already');
  });

  it('keeps git words when the file has moved on some other way', async () => {
    const patch = await patchFor();
    write('verdict.txt', 'something else entirely\n');
    assert.equal(verdict(patch), 'refused');
  });
});
