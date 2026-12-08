import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reset, write, git, root } from '../support/harness';
import { pullArgs, defaultPullOptions } from '../../../src/core/sync/pull';

/**
 * The pull button's default, run rather than quoted.
 *
 * @covers REQ-SYN-042
 *
 * REQ-SYN-042 rests on three measurements — that `--autostash` lets a rebase pull run on a
 * dirty tree, that plain `--rebase` refuses one, and that `--ff-only` beats `--rebase` and
 * refuses a diverged pull outright. All three were taken by hand while the requirement was
 * being written; this is them in the suite, against the `scratch` workspace's real `origin`,
 * so the day git changes its mind the requirement's reasoning fails with it.
 */
describe('IT-SYN-045 — pull defaults to rebase with an autostash', function () {
  this.timeout(60_000);

  const remote = (): string => `${root()}-remote.git`;
  let scratch: string | undefined;

  const away = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: scratch as string,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });

  /** A commit pushed to the remote by somebody else, so the local branch is behind. */
  function pushFromElsewhere(name: string): void {
    scratch = mkdtempSync(join(tmpdir(), 'gongjubao-pull-'));
    execFileSync('git', ['clone', '-q', remote(), scratch], {
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
    away('config', 'user.email', 'away@gongjubao.invalid');
    away('config', 'user.name', 'Somebody Else');
    away('commit', '-q', '--allow-empty', '-m', name);
    away('push', '-q', 'origin', 'HEAD:main');
  }

  /**
   * `git pull` exactly as the extension would build it, from the pure layer.
   *
   * Never a hand-written argv: the whole claim is about what `pullArgs` produces, and a test
   * that spelled the flags itself would pass against a build that sent different ones.
   */
  const pull = (options: readonly string[]): { code: number; output: string } => {
    // `spawnSync`, not `execFileSync`: git puts *"Applied autostash."* on **stderr** and the
    // fast-forward summary on stdout, and `execFileSync` returns only the second. The first
    // version of this asserted on stdout alone and failed against a pull that had done
    // exactly what it was asked to.
    const finished = spawnSync('git', pullArgs({ remote: 'origin', branch: 'main', options }) ?? [], {
      cwd: root(),
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
    return { code: finished.status ?? 1, output: `${finished.stdout ?? ''}${finished.stderr ?? ''}` };
  };

  // No identity is configured here, deliberately: the fixture already sets one, and the
  // first version of this suite overwrote it. Nothing asserted on it, so nothing failed —
  // and a test that quietly edits the fixture's config is a test that will break a suite
  // nowhere near it.
  beforeEach(async () => reset());

  afterEach(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    scratch = undefined;
    // A teardown step that can throw must not be able to skip the ones after it: `reset()`
    // in `beforeEach` handles the local branch, but the *remote* is shared state and putting
    // it back is what keeps the next test level.
    try {
      git('rebase', '--abort');
    } catch {
      // No rebase in progress, which is the ordinary case.
    }
    git('push', '-q', '--force', 'origin', 'HEAD:main');
  });

  it('pulls onto a dirty tree, keeps the change, and leaves no stash behind', () => {
    pushFromElsewhere('from elsewhere');
    write('dirty.txt', 'local work\n');
    git('add', '--', 'dirty.txt');

    const { code, output } = pull(defaultPullOptions('rebaseAutostash'));
    assert.equal(code, 0, output);
    assert.match(output, /Applied autostash/, output);
    // The user's work is where they left it, and nothing was parked anywhere.
    assert.equal(readFileSync(join(root(), 'dirty.txt'), 'utf8'), 'local work\n');
    assert.equal(git('stash', 'list').trim(), '', 'an autostash entry was left behind');
    assert.match(git('log', '--oneline', '-1'), /from elsewhere/);
  });

  it('is refused without the autostash, which is what makes the flag the default', () => {
    // The control, and REQ-SYN-042's own evidence. Same dirty tree, same commit to pull;
    // the only difference is the flag, and without it git will not start.
    pushFromElsewhere('from elsewhere too');
    write('dirty.txt', 'local work\n');
    git('add', '--', 'dirty.txt');

    const { code, output } = pull(['rebase']);
    assert.notEqual(code, 0, `the pull succeeded without --autostash:\n${output}`);
    assert.match(output, /cannot pull with rebase/, output);
  });

  it('refuses a diverged pull when ffOnly is asked for beside rebase', () => {
    // Why the two are declared in conflict rather than merely discouraged: `--ff-only`
    // **wins**, so a user who ticked both would get neither a rebase nor a pull.
    pushFromElsewhere('their commit');
    write('mine.txt', 'mine\n');
    git('add', '--', 'mine.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'my commit');

    const { code, output } = pull(['rebase', 'ffOnly']);
    assert.notEqual(code, 0, `a diverged --rebase --ff-only pull succeeded:\n${output}`);
    assert.match(output, /can't be fast-forwarded|Not possible to fast-forward/, output);
    // And the rebase the user asked for did not happen either, which is the point.
    assert.match(git('log', '--oneline', '-1'), /my commit/);
  });

  it('sends no flags at all when the setting defers to the user\'s git config', () => {
    pushFromElsewhere('deferred');
    const argv = pullArgs({ remote: 'origin', branch: 'main', options: defaultPullOptions('branchDefault') });
    assert.deepEqual(argv, ['pull', '--progress', '--end-of-options', 'origin', 'refs/heads/main']);

    const { code, output } = pull(defaultPullOptions('branchDefault'));
    assert.equal(code, 0, output);
    assert.match(git('log', '--oneline', '-2'), /deferred/);
  });

  it('declares the setting, defaulting to the rebase-and-autostash pair', () => {
    // The manifest's own answer, read out of the running host rather than off disk: a
    // default that never reached the registry is a default nobody gets.
    const setting = vscode.workspace.getConfiguration('gongjubao').inspect('pullDefault');
    assert.equal(setting?.defaultValue, 'rebaseAutostash');
  });
});
