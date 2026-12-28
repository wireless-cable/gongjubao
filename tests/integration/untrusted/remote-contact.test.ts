import * as assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GitExecutor } from '../../../src/git/executor';
import { STATUS_ARGS, UNTRUSTED_READ_REFUSAL } from '../../../src/core/git/invocation';
import { lsRemoteArgs } from '../../../src/core/branches/list';
import { pruneDryRunArgs } from '../../../src/core/branches/manage';

/**
 * The executor against real git, in repositories that plant a program where a read in Restricted
 * Mode was measured running one: a remote's `uploadpack`, `core.gitProxy`, and a
 * submodule's own filter and diff command.
 *
 * @covers REQ-ARC-041
 *
 * The runner forces trust (IT-TST-020), so, as IT-ARC-041 in the default label does, this builds
 * the executor with `trusted` answering `false`. Each plant touches a marker file; the trusted run
 * is the control that proves each plant is live on this machine's git.
 */
describe('IT-ARC-041 — an untrusted read contacts no remote, runs no submodule program and writes nothing', function () {
  this.timeout(60_000);

  let dir: string;
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' };
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env });

  /**
   * A shell script that leaves a marker and passes its input through. Git runs it through its own `sh`
   * on Windows too, which reads `C:/…` and takes a backslash as an escape: the paths are written with `/`.
   */
  const slashed = (path: string): string => path.replace(/\\/g, '/');
  const plant = (name: string, then = 'cat'): string => {
    const path = join(dir, `${name}.sh`);
    writeFileSync(path, `#!/bin/sh\ntouch "${slashed(dir)}/ran-${name}"\n${then}\n`);
    chmodSync(path, 0o755);
    return slashed(path);
  };
  const ran = (names: readonly string[]): string[] => names.filter((name) => existsSync(join(dir, `ran-${name}`)));

  async function through(trusted: boolean, cwd: string, args: readonly string[]): Promise<{ exitCode: number; stderr: string }> {
    const result = await new GitExecutor('git', undefined, () => trusted, undefined, () => false).run([...args], { cwd });
    return { exitCode: result.exitCode, stderr: result.stderr };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gongjubao-sec100-'));
  });

  afterEach(async () => {
    // Windows refuses to delete a directory while a handle to it is still open, and this host closes
    // the handles of a finished git asynchronously: the promise form retries without blocking it.
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  });

  describe('S1: the commands that contact a remote', () => {
    const PLANTS = ['uploadpack', 'gitproxy'] as const;
    let repo: string;
    /** The three call sites that contacted a remote while untrusted: the Branches view's Remote, Push Tag, Prune Remote's preview; and a git:// remote. */
    const CALLS = (): string[][] => [
      lsRemoteArgs('origin'),
      ['ls-remote', '--tags', '--end-of-options', 'origin', 'refs/tags/v1', 'refs/tags/v1^{}'],
      pruneDryRunArgs('origin'),
      lsRemoteArgs('proxied'),
    ];

    beforeEach(() => {
      repo = join(dir, 'repo');
      execFileSync('git', ['init', '-q', '-b', 'main', repo], { env });
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'root');
      git(repo, 'config', 'remote.origin.url', repo);
      git(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
      // As measured: the upload-pack program runs through the shell, then serves.
      git(repo, 'config', 'remote.origin.uploadpack', `${plant('uploadpack', 'true')}; git-upload-pack`);
      git(repo, 'config', 'remote.proxied.url', 'git://example.invalid/x.git');
      git(repo, 'config', 'core.gitProxy', plant('gitproxy', 'true'));
    });

    it('runs both plants when trusted — the control', async () => {
      for (const args of CALLS()) await through(true, repo, args);
      assert.deepEqual(ran(PLANTS), [...PLANTS]);
    });

    it('runs neither when untrusted, and says why', async () => {
      for (const args of CALLS()) {
        const result = await through(false, repo, args);
        assert.equal(result.exitCode, 128, args.join(' '));
        assert.equal(result.stderr, UNTRUSTED_READ_REFUSAL, args.join(' '));
      }
      assert.deepEqual(ran(PLANTS), []);
    });

    it('the second lock alone stops the transport: an empty GIT_ALLOW_PROTOCOL', () => {
      // The executor never spawns these while untrusted, so the environment it adds is shown here
      // on its own, on this machine's git: the same ls-remote with only the variable set.
      const result = spawnSync('git', lsRemoteArgs('origin'), { cwd: repo, env: { ...env, GIT_ALLOW_PROTOCOL: '' }, encoding: 'utf8' });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /transport 'file' not allowed/);
      assert.deepEqual(ran(PLANTS), []);
    });
  });

  describe('N1: a read in a partial clone fetches the missing object from its promisor remote', () => {
    const PLANTS = ['lazyfetch'] as const;
    let partial: string;

    beforeEach(() => {
      const origin = join(dir, 'origin');
      execFileSync('git', ['init', '-q', '-b', 'main', origin], { env });
      writeFileSync(join(origin, 'f.txt'), 'one\n');
      git(origin, 'add', 'f.txt');
      git(origin, 'commit', '-q', '-m', 'f');
      git(origin, 'config', 'uploadpack.allowFilter', 'true');
      partial = join(dir, 'partial');
      execFileSync('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', pathToFileURL(origin).href, partial], { env });
      // The clone has the commit and no blob: `show HEAD:f.txt` starts `git fetch`, which runs this program.
      git(partial, 'config', 'remote.origin.uploadpack', `${plant('lazyfetch', 'exec "$@"')} git-upload-pack`);
    });

    it('fetches when trusted — the control', async () => {
      assert.equal((await through(true, partial, ['show', 'HEAD:f.txt'])).exitCode, 0);
      assert.deepEqual(ran(PLANTS), [...PLANTS]);
    });

    it('does not fetch when untrusted', async () => {
      await through(false, partial, ['show', 'HEAD:f.txt']);
      await through(false, partial, ['cat-file', '-p', 'HEAD:f.txt']);
      assert.deepEqual(ran(PLANTS), []);
    });

    it('GIT_NO_LAZY_FETCH alone stops the fetch, without the transport lock', () => {
      const result = spawnSync('git', ['show', 'HEAD:f.txt'], { cwd: partial, env: { ...env, GIT_NO_LAZY_FETCH: '1' }, encoding: 'utf8' });
      assert.notEqual(result.status, 0);
      assert.deepEqual(ran(PLANTS), []);
    });
  });

  describe('S3: a write its caller ran as a read', () => {
    let repo: string;
    /** Writes with the default intent, `read`: before the allow-list, the gate let each through. */
    const WRITES: readonly string[][] = [['update-ref', 'refs/tags/planted', 'HEAD'], ['config', 'sec.planted', 'yes'], ['branch', 'planted']];
    const written = (): string[] => [
      git(repo, 'tag', '--list', 'planted').trim(),
      spawnSync('git', ['config', '--get', 'sec.planted'], { cwd: repo, env, encoding: 'utf8' }).stdout.trim(),
      git(repo, 'branch', '--list', 'planted').trim(),
    ].filter((each) => each !== '');

    beforeEach(() => {
      repo = join(dir, 'repo');
      execFileSync('git', ['init', '-q', '-b', 'main', repo], { env });
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'root');
    });

    it('writes all three when trusted — the control', async () => {
      for (const args of WRITES) assert.equal((await through(true, repo, args)).exitCode, 0, args.join(' '));
      assert.equal(written().length, 3);
    });

    it('writes none when untrusted, and says why', async () => {
      for (const args of WRITES) assert.equal((await through(false, repo, args)).stderr, UNTRUSTED_READ_REFUSAL, args.join(' '));
      assert.deepEqual(written(), []);
    });
  });

  describe('S2: a submodule\'s filter and diff command, from reads in the superproject', () => {
    const PLANTS = ['clean', 'diffcmd'] as const;
    let superproject: string;

    beforeEach(() => {
      superproject = join(dir, 'super');
      execFileSync('git', ['init', '-q', '-b', 'main', superproject], { env });
      git(superproject, 'commit', '-q', '--allow-empty', '-m', 'root');
      const sub = join(superproject, 'sub');
      execFileSync('git', ['init', '-q', '-b', 'main', sub], { env });
      writeFileSync(join(sub, 'f.txt'), 'hi\n');
      writeFileSync(join(sub, '.gitattributes'), '* filter=evil diff=evil\n');
      git(sub, 'add', '.');
      git(sub, 'commit', '-q', '-m', 's');
      git(superproject, 'add', 'sub');
      git(superproject, 'commit', '-q', '-m', 'add sub');
      writeFileSync(join(sub, 'f.txt'), 'hi\nmore\n');
      git(sub, 'commit', '-q', '-am', 's2');
      git(superproject, 'commit', '-q', '-am', 'bump sub');
      // The submodule's own config: the superproject's driver list never sees these.
      git(sub, 'config', 'filter.evil.clean', plant('clean'));
      git(sub, 'config', 'diff.evil.command', plant('diffcmd'));
      // The superproject's: show a submodule's change as a diff inside it, and never ignore it.
      git(superproject, 'config', 'diff.submodule', 'diff');
      git(superproject, 'config', 'submodule.sub.ignore', 'none');
    });

    /** The reads measured to run planted programs, as the extension runs them; a stale stat on each, as in a copied folder. */
    async function readEverything(trusted: boolean): Promise<number[]> {
      const exits: number[] = [];
      for (const args of [[...STATUS_ARGS], ['diff', 'HEAD', '--'], ['log', '-p', '-1'], ['show', 'HEAD'], ['diff-index', 'HEAD']]) {
        const old = new Date('2020-01-01');
        utimesSync(join(superproject, 'sub', 'f.txt'), old, old);
        exits.push((await through(trusted, superproject, args)).exitCode);
      }
      return exits;
    }

    it('runs both plants when trusted — the control', async () => {
      await readEverything(true);
      assert.deepEqual(ran(PLANTS), [...PLANTS]);
    });

    it('runs neither when untrusted, and every read still answers', async () => {
      assert.deepEqual(await readEverything(false), [0, 0, 0, 0, 0]);
      assert.deepEqual(ran(PLANTS), []);
    });
  });
});
