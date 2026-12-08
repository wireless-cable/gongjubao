import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { reset, write, git, root } from '../support/harness';
import { rewordPlan, type RewritePlan } from '../../../src/core/rewrite/reword';
import { squashPlan, combinedMessage, fixupMessage } from '../../../src/core/rewrite/squash';

/**
 * Reword and squash, against real git.
 *
 * @covers REQ-RWR-020
 * @covers REQ-RWR-030
 *
 * These plans detach HEAD and put it back, so a wrong argument list does not merely fail —
 * it strands the repository. Every step is executed here, including the `--end-of-options`
 * placement, which four separate defects in this project have turned on.
 */
describe('IT-RWR-020 — reword and squash rebuild history without disturbing the rest', function () {
  this.timeout(60_000);

  /** Run a plan the way the extension does, stdin included. */
  const apply = (plan: RewritePlan): void => {
    for (const step of plan.steps) {
      execFileSync('git', step.args, {
        cwd: root(),
        encoding: 'utf8',
        input: step.stdin ?? '',
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
      });
    }
  };

  /** Four commits on top of the fixture's own history. */
  const history = async (): Promise<string[]> => {
    await reset();
    for (const n of ['1', '2', '3', '4']) {
      write(`r${n}.txt`, `${n}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `r${n}`);
    }
    return git('rev-list', 'HEAD').split('\n').map((line) => line.trim()).filter(Boolean);
  };

  const context = (hash: string, head: string) => ({
    hash, abbreviated: hash.slice(0, 8), head, branch: 'main',
    protectedPatterns: [] as string[], parents: 1,
  });

  it('amends in place when the commit is HEAD', async () => {
    const [head] = await history();
    apply(rewordPlan(context(head as string, head as string), 'r4 reworded\n'));

    assert.equal(git('log', '-1', '--format=%s').trim(), 'r4 reworded');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  });

  it('rewords an older commit and leaves every other tree byte-identical', async () => {
    // REQ-RWR-020's acceptance, literally: "Rewording the third-from-HEAD commit preserves
    // all other commits' trees and messages."
    const ordered = await history();
    const before = git('log', '--format=%s=%T').split('\n').filter(Boolean);
    const target = ordered[2] as string;

    apply(rewordPlan(context(target, ordered[0] as string), 'r2 reworded\n'));

    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main',
      'the rebase reattaches HEAD by itself — no checkout in the plan');
    const after = git('log', '--format=%s=%T').split('\n').filter(Boolean);
    assert.equal(after.length, before.length, 'no commit was added or lost');

    const trees = (rows: string[]) => rows.map((row) => row.split('=')[1]);
    assert.deepEqual(trees(after), trees(before), 'every tree is unchanged');

    const subjects = after.map((row) => row.split('=')[0]);
    assert.deepEqual(subjects.slice(0, 4), ['r4', 'r3', 'r2 reworded', 'r1'],
      'and only the one message changed');
  });

  it('puts HEAD back on its branch when a step fails part-way', async () => {
    // The window between detach and replay is the dangerous one. The recovery commands are
    // expected to fail harmlessly when there is nothing to undo, which is why the extension
    // ignores their exit codes — asserted here by running them in exactly that state.
    const ordered = await history();
    const plan = rewordPlan(context(ordered[2] as string, ordered[0] as string), 'x\n');
    git(...(plan.steps[0] as { args: string[] }).args);
    assert.throws(() => git('symbolic-ref', 'HEAD'), 'the control: HEAD really is detached now');

    for (const args of plan.recovery) {
      try {
        git(...args);
      } catch {
        // `git rebase --abort` with no rebase in progress is fatal, and expected.
      }
    }
    // The branch is checked out again without --force, as the extension does when HEAD is
    // still detached after the recovery commands.
    assert.ok(plan.returnTo, 'the plan names the branch to return to');
    git('checkout', '-q', '--end-of-options', plan.returnTo as string);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main', 'and HEAD is back');
  });

  it('squashes an unbroken run into one commit carrying every message', async () => {
    // REQ-RWR-030's acceptance: "Squashing three commits yields one whose message contains
    // all three subjects by default."
    const ordered = await history();
    const summaries = ['r1', 'r2', 'r3'].map((message, index) => ({
      hash: ordered[3 - index] as string, abbreviated: '', message, parents: 1, onCurrentBranch: true,
    }));
    const message = combinedMessage(summaries);

    apply(squashPlan({ oldest: ordered[3] as string, newest: ordered[1] as string }, 'main', `${message}\n`));

    const subjects = git('log', '--format=%s').split('\n').filter(Boolean);
    assert.equal(subjects[0], 'r4', 'the commit after the run is untouched');
    assert.equal(subjects[1], 'r1', 'and the run is one commit, whose subject is the oldest message');

    const body = git('log', '-1', '--skip=1', '--format=%B');
    for (const subject of ['r1', 'r2', 'r3']) assert.match(body, new RegExp(subject));

    // The tree is what the run produced — all three files are present in the one commit.
    for (const n of ['1', '2', '3']) {
      assert.match(git('ls-tree', '--name-only', 'HEAD~1'), new RegExp(`r${n}\\.txt`));
    }
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  });

  it('fixup keeps the target message alone', async () => {
    const ordered = await history();
    const target = { hash: ordered[3] as string, abbreviated: '', message: 'r1', parents: 1, onCurrentBranch: true };

    apply(squashPlan(
      { oldest: ordered[3] as string, newest: ordered[2] as string }, 'main', `${fixupMessage(target)}\n`,
    ));

    const body = git('log', '-1', '--skip=2', '--format=%B').trim();
    assert.equal(body, 'r1', 'the folded message is discarded');
    assert.doesNotMatch(body, /r2/);
  });
});
