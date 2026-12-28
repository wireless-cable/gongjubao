import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitExecutor } from '../../../src/git/executor';

/**
 * IT-GIT-024 — mutations through `index.lock`, against real git.
 *
 * @covers REQ-GIT-024
 *
 * Our own mutations are queued per repository, so stage and commit fired together never meet
 * each other's lock (REQ-GIT-024's acceptance). Another program's lock, held briefly, is waited
 * out: a commit git refused on it made nothing, so the retry commits exactly once (here, not in
 * tier 1, which spawns no git). Every outcome is read from git: `rev-list --count`,
 * the subject, and each run's exit code and stderr. With them: a child that exits before
 * reading its stdin is an EPIPE the executor handles, not an uncaught error.
 */
describe('IT-GIT-024 — mutations through index.lock, with real git', function () {
  this.timeout(30_000);

  let dir: string;
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gongjubao-lock-'));
    git('init', '-q');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@t.invalid');
    git('config', 'commit.gpgsign', 'false');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('stages and commits fired at once without an index.lock error (REQ-GIT-024)', async () => {
    const executor = new GitExecutor('git', undefined, undefined, undefined, () => false);
    const runs = [];
    for (let i = 0; i < 10; i++) {
      writeFileSync(join(dir, `f${i}.txt`), `${i}\n`);
      runs.push(executor.run(['add', '--', `f${i}.txt`], { cwd: dir, intent: 'mutate' }));
      runs.push(executor.run(['commit', '-q', '-m', `c${i}`], { cwd: dir, intent: 'mutate' }));
    }
    const results = await Promise.all(runs);
    assert.deepEqual(results.filter((result) => /index\.lock/.test(result.stderr)), [], 'no run met the lock');
    assert.deepEqual(results.map((result) => result.exitCode), Array(20).fill(0));
    assert.equal(git('rev-list', '--count', 'HEAD').trim(), '10', 'ten commits, one per add');
  });

  it('commits exactly once through another program\'s index.lock, released after the first refusal', async () => {
    writeFileSync(join(dir, 'x.txt'), 'x\n');
    git('add', 'x.txt');
    const lock = join(dir, '.git', 'index.lock');
    writeFileSync(lock, '');
    const attempts: number[] = [];
    const executor = new GitExecutor('git', undefined, undefined, undefined, () => false);
    // The other program lets go once git has refused us: on the event, not after a fixed wait.
    executor.observe((run) => {
      attempts.push(run.exitCode);
      if (run.exitCode !== 0 && existsSync(lock)) unlinkSync(lock);
    });
    const result = await executor.run(['commit', '--file=-'], { cwd: dir, intent: 'mutate', stdin: 'one commit\n' });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(attempts.length > 1, `the control: the lock was met (${JSON.stringify(attempts)})`);
    assert.equal(attempts.at(-1), 0);
    assert.equal(git('rev-list', '--count', 'HEAD').trim(), '1');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'one commit');
  });

  // Continue runs right after the last file was staged, when another git client refreshes on that change.
  for (const operation of ['merge', 'cherry-pick', 'revert']) {
    it(`${operation} --continue finishes through another program's index.lock, released after the first refusal`, async () => {
      const commit = (text: string) => {
        writeFileSync(join(dir, 'x.txt'), `${text}\n`);
        git('add', 'x.txt');
        git('commit', '-q', '-m', text);
      };
      git('checkout', '-q', '-b', 'main');
      commit('base');
      git('checkout', '-q', '-b', 'other');
      commit('theirs');
      git('checkout', '-q', 'main');
      commit('ours');
      if (operation === 'revert') commit('later');
      const start = { merge: ['merge', 'other'], 'cherry-pick': ['cherry-pick', 'other'], revert: ['revert', '--no-edit', 'HEAD~1'] }[operation] as string[];
      assert.throws(() => execFileSync('git', start, { cwd: dir, env, stdio: 'ignore' }), 'the control: the operation stops on a conflict');
      writeFileSync(join(dir, 'x.txt'), 'resolved\n');
      git('add', 'x.txt');
      const before = Number(git('rev-list', '--count', 'HEAD'));
      const lock = join(dir, '.git', 'index.lock');
      writeFileSync(lock, '');
      const attempts: number[] = [];
      const executor = new GitExecutor('git', undefined, undefined, undefined, () => false);
      executor.observe((run) => {
        if (!run.args.includes('--continue')) return;
        attempts.push(run.exitCode);
        if (run.exitCode !== 0 && existsSync(lock)) unlinkSync(lock);
      });
      const result = await executor.run([operation, '--continue'], { cwd: dir, intent: 'mutate', env: { GIT_EDITOR: ':' } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(attempts.length > 1, `the control: the lock was met (${JSON.stringify(attempts)})`);
      assert.equal(git('show', 'HEAD:x.txt'), 'resolved\n');
      assert.equal(git('status', '--porcelain'), '', 'nothing is left over');
      // A merge brings the other side's commit too.
      assert.equal(Number(git('rev-list', '--count', 'HEAD')), before + (operation === 'merge' ? 2 : 1), 'one commit made');
      assert.ok(!['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((name) => existsSync(join(dir, '.git', name))), 'the operation is over');
    });
  }

  const commitFile = (file: string, text: string, subject: string) => {
    writeFileSync(join(dir, file), `${text}\n`);
    git('add', file);
    git('commit', '-q', '-m', subject);
  };
  const lockFile = () => join(dir, '.git', 'index.lock');
  const hook = (name: string, body: string) => writeFileSync(join(dir, '.git', 'hooks', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const subjects = (range = 'HEAD') => git('log', '--reverse', '--format=%s', range).trim().split('\n');
  /** `--continue` through the executor; the lock goes after the first refusal, as another program's would. */
  const goOn = async (operation: string) => {
    const attempts: number[] = [];
    const executor = new GitExecutor('git', undefined, undefined, undefined, () => false);
    executor.observe((run) => {
      if (!run.args.includes('--continue')) return;
      attempts.push(run.exitCode);
      rmSync(lockFile(), { force: true });
    });
    return { result: await executor.run([operation, '--continue'], { cwd: dir, intent: 'mutate', env: { GIT_EDITOR: ':' } }), attempts };
  };
  /** `main` with a conflict in x.txt against the first of three commits of `other`; the other two add a file each. */
  const threeAgainstMain = () => {
    git('checkout', '-q', '-b', 'main');
    commitFile('x.txt', 'base', 'base');
    git('checkout', '-q', '-b', 'other');
    commitFile('x.txt', 'theirs', 'pick 1');
    commitFile('two.txt', 'two', 'pick 2');
    commitFile('three.txt', 'three', 'pick 3');
    git('checkout', '-q', 'main');
    commitFile('x.txt', 'ours', 'ours');
  };
  const stopsOnConflict = (...args: string[]) => {
    assert.throws(() => execFileSync('git', args, { cwd: dir, env, stdio: 'ignore' }), 'the control: the operation stops on a conflict');
    writeFileSync(join(dir, 'x.txt'), 'resolved\n');
    git('add', 'x.txt');
  };

  it('cherry-pick --continue of three commits makes all three when the lock refused its first step', async () => {
    threeAgainstMain();
    stopsOnConflict('cherry-pick', 'other~2', 'other~1', 'other');
    writeFileSync(lockFile(), '');
    const { result, attempts } = await goOn('cherry-pick');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(attempts, [128, 0], 'the lock was met once');
    assert.deepEqual(subjects(), ['base', 'ours', 'pick 1', 'pick 2', 'pick 3']);
  });

  it('cherry-pick --continue does not run again, and skips no commit, when it had made one before it met the lock', async () => {
    threeAgainstMain();
    stopsOnConflict('cherry-pick', 'other~2', 'other~1', 'other');
    // The lock comes after the first commit: the hook meets it, and git goes on to the next commit and meets it too.
    hook('post-commit', `[ -e .git/met ] && exit 0\n: > .git/met\n: > .git/index.lock\ngit add x.txt`);
    const { result, attempts } = await goOn('cherry-pick');
    assert.ok(existsSync(join(dir, '.git', 'met')), 'the control: the hook ran');
    assert.deepEqual(subjects(), ['base', 'ours', 'pick 1'], 'nothing after the commit it made');
    assert.match(result.stderr, /^fatal: Unable to create '[^']*index\.lock': File exists/m, 'the control: the hook printed the line');
    assert.deepEqual(attempts, [128], 'tried once');
    assert.match(readFileSync(join(dir, '.git', 'sequencer', 'todo'), 'utf8'), /pick 2\n.*pick 3/, 'both others are still to do');
  });

  it('merge --continue does not run the hooks again when a hook met the lock and git then failed for another reason', async () => {
    threeAgainstMain();
    stopsOnConflict('merge', 'other');
    hook('pre-commit', `echo ran >> .git/ran\n: > .git/index.lock\ngit add x.txt\nrm -f .git/index.lock`);
    git('config', 'commit.gpgsign', 'true');
    git('config', 'gpg.program', 'false');
    const { result, attempts } = await goOn('merge');
    assert.match(result.stderr, /^fatal: Unable to create '[^']*index\.lock': File exists/m, 'the control: the hook printed the line');
    assert.deepEqual(attempts, [128], 'the control: git failed with the exit code of a refusal, and was tried once');
    assert.equal(readFileSync(join(dir, '.git', 'ran'), 'utf8'), 'ran\n');
  });

  it('rebase --continue of two commits reports the lock, changes nothing, and finishes when run again', async () => {
    threeAgainstMain();
    git('checkout', '-q', '-B', 'topic', 'other~1');
    stopsOnConflict('rebase', '--no-autostash', 'main');
    const before = git('rev-parse', 'HEAD');
    writeFileSync(lockFile(), '');
    const refused = await goOn('rebase');
    assert.match(refused.result.stderr, /index\.lock': File exists/);
    assert.deepEqual(refused.attempts, [1], 'tried once');
    assert.equal(git('rev-parse', 'HEAD'), before);
    const { result } = await goOn('rebase');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(subjects(), ['base', 'ours', 'pick 1', 'pick 2']);
    assert.equal(git('show', 'HEAD:x.txt'), 'resolved\n');
  });

  it('survives a child that exits before reading its stdin (EPIPE is not uncaught)', async () => {
    const result = await new GitExecutor('git', undefined, undefined, undefined, () => false).run(['--version'], { cwd: dir, stdin: 'x'.repeat(8 * 1024 * 1024) });
    assert.equal(result.exitCode, 0, result.stderr);
  });
});
