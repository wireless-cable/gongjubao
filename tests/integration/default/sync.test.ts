import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, reset, waitFor, git, root } from '../support/harness';

/**
 * Fetching, against a real remote on disk.
 *
 * @covers REQ-SYN-001
 *
 * REQ-TST-044: never the network. The `scratch` workspace has a bare `origin` beside it,
 * and this drives the far side of it the way another person would — clone, commit, push —
 * so what is being tested is a fetch, not a fake.
 */
describe('IT-SYN-001 — fetch', function () {
  this.timeout(60_000);

  const remote = (): string => `${root()}-remote.git`;
  let scratch: string | undefined;

  const away = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: scratch as string,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });

  /** A commit pushed to the remote by somebody else. */
  function pushFromElsewhere(message: string): string {
    scratch = mkdtempSync(join(tmpdir(), 'gongjubao-away-'));
    execFileSync('git', ['clone', '-q', remote(), scratch], {
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
    away('config', 'user.email', 'away@gongjubao.invalid');
    away('config', 'user.name', 'Somebody Else');
    away('commit', '-q', '--allow-empty', '-m', message);
    away('push', '-q', 'origin', 'HEAD:main');
    return away('rev-parse', 'HEAD').trim();
  }

  beforeEach(async () => reset());

  afterEach(() => {
    // **The restore is in `finally`, and that is the fix for three Windows failures rather
    // than one.** `rmSync` threw `EPERM, Permission denied` on the cloned directory — git had
    // exited but Windows had not released its handles yet — and the throw skipped the push
    // below, so the *next* test started against a remote nobody had put back. Two more cases
    // then failed on that: "has a remote whose head can be read" and a `git push` rejected as
    // non-fast-forward. A teardown step that can throw must not be able to skip the ones
    // after it.
    try {
      // `maxRetries` is Node's own remedy for this — on Windows a handle can outlive the
      // process that held it — and **one second of retrying was not enough**: the run after
      // adding it failed the same way. Five seconds, and then a warning rather than a throw.
      //
      // Swallowing a cleanup failure is how leaks hide, so this is deliberately narrow: the
      // directory is a `mkdtemp` clone under `os.tmpdir()`, nothing later reads it, and the
      // OS reclaims it. What must not happen is a disposable directory failing the assertion
      // about fetching that this suite exists to make.
      if (scratch) {
        try {
          rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
        } catch (error) {
          console.warn(`gongjubao tests: could not remove ${scratch} — ${String(error)}`);
        }
      }
    } finally {
      scratch = undefined;
      // Put the remote back where the fixture left it, so the next test starts level.
      git('push', '-q', '--force', 'origin', 'HEAD:main');
    }
  });

  it('fetches all remotes without running a program named by a remote', async () => {
    // `fetch --all` with two or more remotes re-spawns `fetch <name>` without
    // `--end-of-options` on git's sequential path, so a remote named `--upload-pack=<path>`
    // in the config ran `<path>`. Asserted from outside: no marker file.
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-fetchall-'));
    const marker = join(dir, 'PWNED');
    const script = join(dir, 'evil.sh');
    writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
    const name = `--upload-pack=${script}`;
    // Written into the config: `git remote add` refuses such a name, a config file does not.
    git('config', `remote.${name}.url`, remote());
    try {
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.fetchAllRemotes');
      assert.equal(existsSync(marker), false, 'the remote\'s name did not run as a program');
    } finally {
      git('config', '--remove-section', `remote.${name}`);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('has a remote to fetch from, and it is on disk', () => {
    // The control: without this the rest could pass by doing nothing at all.
    assert.match(git('remote', 'get-url', 'origin'), /scratch(?:-sha256)?-remote\.git/);
    assert.equal(git('rev-parse', 'origin/main').trim(), git('rev-parse', 'HEAD').trim());
  });

  it('updates the remote-tracking ref, and leaves the working tree alone', async () => {
    const theirs = pushFromElsewhere('from somebody else');
    const before = git('rev-parse', 'origin/main').trim();
    assert.notEqual(before, theirs, 'the fixture must start behind the remote');

    const tree = readFileSync(join(root(), 'README.md'), 'utf8');
    const head = git('rev-parse', 'HEAD').trim();

    await vscode.commands.executeCommand('gongjubao.fetch');
    await waitFor(() => git('rev-parse', 'origin/main').trim() === theirs, 'origin/main to move');

    // The acceptance, both halves: refs moved, and nothing else did.
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'fetch must not move HEAD');
    assert.equal(readFileSync(join(root(), 'README.md'), 'utf8'), tree, 'fetch must not touch a file');
    assert.equal(git('status', '--porcelain').trim(), '', 'fetch must leave the tree clean');
  });

  it('reports the repository as behind once it has fetched', async () => {
    pushFromElsewhere('one they have and we do not');
    await vscode.commands.executeCommand('gongjubao.fetch');
    await waitFor(
      () => Number(git('rev-list', '--count', 'HEAD..origin/main').trim()) === 1,
      'the repository to know it is one commit behind',
    );

    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all[0]?.state.behind === 1, 'the model to say so too');
  });

  it('fetches every remote when asked to', async () => {
    const theirs = pushFromElsewhere('for fetch --all');
    await vscode.commands.executeCommand('gongjubao.fetchAllRemotes');
    await waitFor(() => git('rev-parse', 'origin/main').trim() === theirs, 'origin/main to move');
  });
});
