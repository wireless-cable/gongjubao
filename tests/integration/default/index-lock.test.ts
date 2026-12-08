import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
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
    const executor = new GitExecutor('git');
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
    const executor = new GitExecutor('git');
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

  it('survives a child that exits before reading its stdin (EPIPE is not uncaught)', async () => {
    const result = await new GitExecutor('git').run(['--version'], { cwd: dir, stdin: 'x'.repeat(8 * 1024 * 1024) });
    assert.equal(result.exitCode, 0, result.stderr);
  });
});
