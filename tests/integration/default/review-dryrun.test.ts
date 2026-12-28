import * as assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { api, skipBecause, trustFolder } from '../support/harness';
import { DRIVERS_DEADLINE_MS, GitExecutor, type RunOptions, type RunResult } from '../../../src/git/executor';
import {
  conflictsIn, createSandbox, removeSandbox, runInSandbox, sizeOf, sweepSandboxes, type Sandbox,
} from '../../../src/review/sandbox';
import { applyAfterDryRun, dryRun, plainSteps, resumeDryRun, takeFingerprint } from '../../../src/review/apply';
import { nodeFileSystem } from '../../../src/repository/filesystem';
import { repositoryNow } from '../../../src/commit/files-now';
import { replayDecision } from '../../../src/core/review/sandbox';
import { oneStepPlan } from '../../../src/core/review/plan';

/**
 * Review mode's dry-run sandbox, against real git (design §4).
 *
 * A throwaway repository with a bare `file` remote, a pre-commit hook that leaves a marker, a
 * branch that conflicts and an ignored file. The sandbox is built through the extension's own
 * executor; every claim is checked against the **real** repository and remote, byte for byte:
 * their files (the git directories included) hash the same before and after everything the
 * sandbox ran. Each isolation claim has its control: the same command in a plain copy, or in
 * the real repository, does what the sandbox must not.
 */
describe('review mode: the dry-run sandbox leaves the real repository and its remote byte-identical', function () {
  this.timeout(60_000);
  let base = '';
  let real = '';
  let remote = '';
  let marker = '';
  let storage = '';
  let git: GitExecutor;
  let sandbox: Sandbox | undefined;
  // No background maintenance from the fixture's own commits and fetches: git 2.56 runs it detached, and the daemon's
  // objects/maintenance.lock outlives the command and broke a byte-identical snapshot (IT-RVW-015, measured).
  const env = {
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'gc.auto', GIT_CONFIG_VALUE_1: '0',
  };
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });

  /** Every file under `dir` (symlinks by target) as `path sha256`, sorted: what "byte-identical" compares. */
  const snapshot = (dir: string): string => {
    const out: string[] = [];
    const walk = (at: string) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.isSymbolicLink()) out.push(`${relative(dir, path)} -> ${readlinkSync(path)}`);
        else out.push(`${relative(dir, path)} ${createHash('sha256').update(readFileSync(path)).digest('hex')} ${(lstatSync(path).mode & 0o777).toString(8)}`);
      }
    };
    walk(dir);
    return out.sort().join('\n');
  };

  let realBefore = '';
  let remoteBefore = '';

  before(async () => {
    base = mkdtempSync(join(tmpdir(), 'gongjubao-dryrun-'));
    real = join(base, 'real');
    remote = join(base, 'remote.git');
    marker = join(base, 'hook-ran');
    storage = join(base, 'storage');
    sh(base, 'init', '-q', '--bare', remote);
    sh(base, 'init', '-q', '-b', 'main', real);
    writeFileSync(join(real, 'f.txt'), 'a\nb\nc\n');
    writeFileSync(join(real, '.gitignore'), 'build/\n');
    sh(real, 'add', '.');
    sh(real, 'commit', '-qm', 'base');
    sh(real, 'checkout', '-qb', 'other');
    writeFileSync(join(real, 'f.txt'), 'a\nB-T\nc\n');
    sh(real, 'commit', '-qam', 'theirs');
    sh(real, 'checkout', '-q', 'main');
    writeFileSync(join(real, 'f.txt'), 'a\nB-O\nc\n');
    sh(real, 'commit', '-qam', 'ours');
    sh(real, 'remote', 'add', 'origin', remote);
    sh(real, 'push', '-q', 'origin', 'main', 'other');
    mkdirSync(join(real, 'build'));
    writeFileSync(join(real, 'build', 'ignored.bin'), 'x');
    writeFileSync(join(real, 'untracked.txt'), 'new\n');
    writeFileSync(join(real, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(join(real, '.git', 'hooks', 'pre-commit'), 0o755);
    // The same for a hook of the configuration, which `core.hooksPath` does not switch off (git 2.54 and later).
    sh(real, 'config', 'hook.configured.event', 'pre-commit');
    sh(real, 'config', 'hook.configured.command', `touch '${marker}-configured'`);
    git = (await api()).repositories.git as unknown as GitExecutor;
    realBefore = snapshot(real);
    remoteBefore = snapshot(remote);
  });

  after(async () => {
    if (sandbox) await removeSandbox(sandbox);
    rmSync(base, { recursive: true, force: true });
  });

  /** @covers REQ-RVW-008 */
  describe('IT-RVW-008 — the dry run runs in a copy and leaves the repository byte-identical', () => {
    it('builds the sandbox: history through the borrowed objects, untracked files in, ignored files out, the size said first', async () => {
      const size = await sizeOf(git, { root: real, gitDir: join(real, '.git'), trusted: true });
      assert.equal(size.complete, true);
      assert.equal(size.files, 3, 'f.txt, .gitignore and untracked.txt');
      sandbox = await sandboxIn(git, { root: real, gitDir: join(real, '.git'), trusted: true }, storage, 'plan1');
      assert.equal(sh(sandbox.tree, 'log', '--format=%s', 'main').trim(), 'ours\nbase');
      assert.ok(existsSync(join(sandbox.tree, 'untracked.txt')));
      assert.equal(existsSync(join(sandbox.tree, 'build')), false, 'ignored files left out');
      // Files, not folders: git 2.98 makes an empty `pack` folder when it refreshes the index.
      const ownObjects = readdirSync(join(sandbox.tree, '.git', 'objects'), { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory()).map((entry) => entry.name).filter((name) => name !== 'alternates');
      assert.deepEqual(ownObjects, [], 'no object copied: they are borrowed');
      assert.equal(snapshot(real), realBefore, 'building the sandbox changed nothing in the real repository');
    });

    it('runs a conflicting merge in the sandbox, records the conflict, and commits the resolution without the hook', async () => {
      const box = sandbox as Sandbox;
      const merged = await runInSandbox(git, box, { argv: ['merge', 'other'], cwd: real, network: false });
      assert.equal(merged.kind, 'ran');
      assert.notEqual(merged.kind === 'ran' && merged.result.exitCode, 0, 'the merge stopped on the conflict');
      const conflicts = await conflictsIn(git, box);
      assert.deepEqual(conflicts.map((each) => each.path), ['f.txt']);
      writeFileSync(join(box.tree, 'f.txt'), 'a\nB-RESOLVED\nc\n');
      for (const argv of [['add', 'f.txt'], ['commit', '--no-edit']]) {
        const ran = await runInSandbox(git, box, { argv, cwd: real, network: false });
        assert.ok(ran.kind === 'ran' && ran.result.exitCode === 0, JSON.stringify(ran));
      }
      assert.equal(existsSync(marker), false, 'the pre-commit hook did not run in the sandbox');
      assert.equal(existsSync(`${marker}-configured`), false, 'nor the one of the configuration');
      assert.equal(sh(box.tree, 'rev-list', '--count', 'main').trim(), '4', 'the merge commit exists in the sandbox');
      // The same conflict in the real repository would be replayed; this checks only the decision.
      const recorded = conflicts.map((preimage) => ({ preimage, resolution: { mode: '100644', oid: '0'.repeat(40) } }));
      assert.ok('replay' in replayDecision(recorded, conflicts));
      assert.equal(snapshot(real), realBefore, 'the real repository is byte-identical');
      // The control: the same commit in a plain copy runs the hook.
      const plain = join(base, 'plain');
      execFileSync('cp', ['-a', real, plain]);
      sh(plain, 'commit', '-q', '--allow-empty', '-m', 'control');
      assert.ok(existsSync(marker), 'the control: a plain copy runs the pre-commit hook');
      const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(sh(plain, '--version')) ?? []).slice(1).map(Number);
      if (major > 2 || (major === 2 && minor >= 54)) assert.ok(existsSync(`${marker}-configured`), 'the control: and the configured one');
      rmSync(marker);
    });
  });

  /** @covers REQ-RVW-009 */
  describe('IT-RVW-009 — a dry run reaches no remote', () => {
    it('refuses a plan with a push, skips a network step, and cannot reach the remote even when asked directly', async () => {
      const box = sandbox as Sandbox;
      assert.equal((await runInSandbox(git, box, { argv: ['fetch', 'origin'], cwd: real, network: true })).kind, 'skipped');
      // Forced, as a step mislabelled not-network would be: refused by the environment.
      const forced = await runInSandbox(git, box, { argv: ['push', 'origin', 'main'], cwd: real, network: false });
      assert.ok(forced.kind === 'refused' || (forced.kind === 'ran' && forced.result.exitCode !== 0), JSON.stringify(forced));
      // By hand in the sandbox, without the environment: refused by its own config.
      const byHand = spawnSync('git', ['push', 'origin', 'main'], { cwd: box.tree, encoding: 'utf8', env: { ...process.env, ...env } });
      assert.notEqual(byHand.status, 0, byHand.stderr);
      assert.equal(snapshot(remote), remoteBefore, 'the remote is byte-identical');
      assert.equal(snapshot(real), realBefore, 'the real repository is byte-identical');
      // The control: the real repository reaches the remote.
      const trace = join(base, 'fetch-trace.json');
      assert.equal(spawnSync('git', ['fetch', 'origin'], { cwd: real, env: { ...process.env, ...env, GIT_TRACE2_EVENT: trace } }).status, 0);
      // No-flaky (IT-RVW-015): the fixture's own git starts no `maintenance run --auto --detach`, whose daemon holds
      // objects/maintenance.lock after the fetch has exited and would land in a later snapshot of the real repository.
      assert.doesNotMatch(readFileSync(trace, 'utf8'), /"argv":\[[^\]]*"maintenance"/, 'the fixture started background maintenance');
      rmSync(trace);
      realBefore = snapshot(real);
    });
  });

  /** @covers REQ-RVW-015 */
  describe('IT-RVW-015 — a step outside the copy is refused, and only copies older than a day are swept', () => {
    it('refuses a step outside the sandbox, and sweeps only sandboxes older than a day', async () => {
      const box = sandbox as Sandbox;
      const outside = await runInSandbox(git, box, { argv: ['status'], cwd: base, network: false });
      assert.equal(outside.kind, 'refused');
      const old = join(storage, 'sandbox', 'old');
      mkdirSync(old, { recursive: true });
      utimesSync(old, new Date(Date.now() - 2 * 86_400_000), new Date(Date.now() - 2 * 86_400_000));
      assert.equal(await sweepSandboxes(storage), 1);
      assert.equal(existsSync(old), false);
      assert.ok(existsSync(box.tree), 'a fresh sandbox is kept');
      assert.equal(snapshot(real), realBefore);
    });
  });
});

/**
 * Each case against real git with its control:
 * the same thing outside the sandbox, or in a plain copy, does what the sandbox must not.
 *
 * @covers REQ-RVW-010
 */
describe('IT-RVW-010 — review mode: the dry-run sandbox refuses what it cannot contain', function () {
  this.timeout(60_000);
  let base = '';
  let git: GitExecutor;
  // No background maintenance from the fixture's own commits and fetches: git 2.56 runs it detached, and the daemon's
  // objects/maintenance.lock outlives the command and broke a byte-identical snapshot (IT-RVW-015, measured).
  const env = {
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'gc.auto', GIT_CONFIG_VALUE_1: '0',
  };
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  const run = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  let count = 0;

  /** A repository with one commit, a marker-leaving pre-commit hook and a `file` remote. */
  const repository = () => {
    count += 1;
    const dir = join(base, `r${count}`);
    const real = join(dir, 'real');
    const remote = join(dir, 'remote.git');
    const marker = join(dir, 'hook-ran');
    mkdirSync(dir);
    sh(dir, 'init', '-q', '--bare', remote);
    sh(dir, 'init', '-q', '-b', 'main', real);
    writeFileSync(join(real, 'f.txt'), 'a\n');
    sh(real, 'add', '.');
    sh(real, 'commit', '-qm', 'base');
    sh(real, 'remote', 'add', 'origin', remote);
    sh(real, 'push', '-q', 'origin', 'main');
    writeFileSync(join(real, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(join(real, '.git', 'hooks', 'pre-commit'), 0o755);
    return { dir, real, remote, marker, source: { root: real, gitDir: join(real, '.git'), trusted: true } };
  };
  const refusal = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
      return 'built';
    } catch (error) {
      return (error as Error).message;
    }
  };

  before(async () => {
    base = mkdtempSync(join(tmpdir(), 'gongjubao-dryrun-refuse-'));
    git = (await api()).repositories.git as unknown as GitExecutor;
    await trustFolder(base);
  });
  after(() => rmSync(base, { recursive: true, force: true }));

  it('B1: refuses a git directory with a symbolic link in it, and writes nothing through it', async () => {
    const { dir, real, source } = repository();
    const shared = join(dir, 'shared');
    mkdirSync(shared);
    for (const name of ['config', 'packed-refs']) {
      if (!existsSync(join(real, '.git', name))) writeFileSync(join(real, '.git', name), '');
      execFileSync('mv', [join(real, '.git', name), join(shared, name)]);
      symlinkSync(join(shared, name), join(real, '.git', name));
    }
    // The control: git follows the links in the real repository.
    assert.equal(sh(real, 'config', 'remote.origin.url').trim().endsWith('remote.git'), true);
    const before = `${hash(join(shared, 'config'))} ${hash(join(shared, 'packed-refs'))}`;
    assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p1')), /symbolic link/);
    assert.equal(`${hash(join(shared, 'config'))} ${hash(join(shared, 'packed-refs'))}`, before, 'the real config and packed-refs are untouched');
    assert.equal(existsSync(join(dir, 'storage', 'sandbox', 'p1')), false, 'nothing left behind');
  });

  it('refuses a repository with a driver that git cannot be told to switch off', async () => {
    const { dir, real, source } = repository();
    writeFileSync(join(real, '.git', 'config'), Buffer.concat([readFileSync(join(real, '.git', 'config')), Buffer.from('[filter "\xff"]\n\tclean = cat\n', 'latin1')]));
    const refused = sandboxIn(git, source, join(dir, 'storage'), 'p1');
    assert.match(await refusal(refused), /could not be listed or switched off/);
    await assert.rejects(refused, (error: { reason?: unknown }) => error.reason !== undefined, 'the reason is a message the page can translate');
    assert.equal(existsSync(join(dir, 'storage', 'sandbox', 'p1')), false, 'nothing left behind');
  });

  it('does not wait for a named pipe in the place of a file of the operation', async function () {
    if (process.platform === 'win32') skipBecause(this, 'Windows has no mkfifo');
    const { real } = repository();
    mkdirSync(join(real, '.git', 'rebase-merge'));
    const pipe = join(real, '.git', 'rebase-merge', 'done');
    execFileSync('mkfifo', [pipe]);
    // The writer comes late, so that a reader that waits gets its text, and the test fails and does not hang.
    const writer = spawn('sh', ['-c', 'sleep 3; echo late > "$0"', pipe], { stdio: 'ignore' });
    try {
      assert.equal(nodeFileSystem.readFile(pipe), null);
      const piped = await takeFingerprint(git, real);
      assert.equal((await repositoryNow(git, real))?.operation, piped.operation);
      // What a reader that waits gets: the text of the writer.
      rmSync(pipe);
      writeFileSync(pipe, 'late\n');
      assert.notEqual((await takeFingerprint(git, real)).operation, piped.operation);
    } finally {
      writer.kill();
    }
  });

  it('B2: refuses a repository with linked worktrees, and steps that would act outside the copy', async () => {
    const { dir, real, source } = repository();
    sh(real, 'worktree', 'add', '-q', '-b', 'side', join(dir, 'linked'));
    assert.equal(sh(real, 'worktree', 'list').trim().split('\n').length, 2, 'the control: the linked worktree is there');
    assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p1')), /linked worktrees/);
    sh(real, 'worktree', 'remove', join(dir, 'linked'));
    const box = await sandboxIn(git, source, join(dir, 'storage'), 'p2');
    const before = snapshotOf(real);
    for (const argv of [
      ['worktree', 'add', '-q', '--detach', '--end-of-options', join(real, 'wt'), 'HEAD'],
      ['worktree', 'repair'],
      ['bundle', 'create', join(dir, 'out.bundle'), 'HEAD'],
      ['apply', '--allow-empty', join(dir, 'x.patch')],
    ]) {
      const ran = await runInSandbox(git, box, { argv, cwd: real, network: false });
      assert.equal(ran.kind, 'refused', argv.join(' '));
    }
    assert.equal(existsSync(join(real, 'wt')), false);
    assert.equal(existsSync(join(dir, 'out.bundle')), false);
    assert.equal(snapshotOf(real), before, 'the real repository is byte-identical');
    // The control: the same apply, of a patch inside the copy, runs.
    writeFileSync(join(box.tree, 'x.patch'), '');
    const inside = await runInSandbox(git, box, { argv: ['apply', '--allow-empty', 'x.patch'], cwd: real, network: false });
    assert.ok(inside.kind === 'ran' && inside.result.exitCode === 0, JSON.stringify(inside));
    await removeSandbox(box);
  });

  it('B3: hooks and remotes stay blocked by hand in the copy, against an include, config.worktree and -c core.hooksPath', async () => {
    const { dir, real, remote, marker, source } = repository();
    writeFileSync(join(dir, 'inc.cfg'), `[core]\n\thooksPath = .git/hooks\n[protocol]\n\tallow = always\n[protocol "file"]\n\tallow = always\n[remote "inc"]\n\turl = ${remote}\n`);
    sh(real, 'config', 'include.path', join(dir, 'inc.cfg'));
    sh(real, 'config', 'extensions.worktreeConfig', 'true');
    sh(real, 'config', '--worktree', 'core.hooksPath', join(real, '.git', 'hooks'));
    const box = await sandboxIn(git, source, join(dir, 'storage'), 'p1');
    for (const args of [['commit', '-q', '--allow-empty', '-m', 'x'], ['-c', 'core.hooksPath=.git/hooks', 'commit', '-q', '--allow-empty', '-m', 'y']]) {
      assert.equal(run(box.tree, ...args).status, 0, args.join(' '));
    }
    assert.equal(existsSync(marker), false, 'no hook ran by hand in the copy');
    const included = run(box.tree, 'fetch', 'inc', 'main');
    assert.notEqual(included.status, 0, 'the included remote is not reached');
    assert.match(included.stderr, /not allowed/, 'refused as a transport');
    assert.notEqual(run(box.tree, 'fetch', 'origin', 'main').status, 0);
    // The control: a plain copy runs the hook and reaches the included remote.
    const plain = join(dir, 'plain');
    execFileSync('cp', ['-a', real, plain]);
    assert.equal(run(plain, 'commit', '-q', '--allow-empty', '-m', 'control').status, 0);
    assert.ok(existsSync(marker), 'the control: the hook runs in a plain copy');
    assert.equal(run(plain, 'fetch', 'inc', 'main').status, 0, 'the control: the include opens the remote');
  });

  it('NB1: refuses core.worktree, in the config or in config.worktree, which would make the real tree the copy\'s', async () => {
    for (const where of ['config', 'config.worktree']) {
      const { dir, real, source } = repository();
      if (where === 'config') sh(real, 'config', 'core.worktree', real);
      else {
        sh(real, 'config', 'extensions.worktreeConfig', 'true');
        sh(real, 'config', '--worktree', 'core.worktree', real);
      }
      writeFileSync(join(real, 'untracked.txt'), 'precious\n');
      // The control: a plain copy of this repository works on the real tree.
      const plain = join(dir, 'plain');
      execFileSync('cp', ['-a', real, plain]);
      assert.equal(sh(plain, 'rev-parse', '--show-toplevel').trim(), real, `the control (${where}): the copy's git sees the real tree`);
      const before = snapshotOf(real);
      assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p1')), /core\.worktree/, where);
      assert.equal(snapshotOf(real), before, `${where}: the real tree is untouched`);
    }
  });

  it('refuses a git directory whose commondir file names another repository, which the steps would change', async () => {
    const { dir, real, source } = repository();
    const other = repository().real;
    sh(other, 'config', 'extensions.worktreeConfig', 'true');
    writeFileSync(join(real, '.git', 'commondir'), `${join(other, '.git')}\n`);
    assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p1')), /commondir/);
    assert.equal(existsSync(join(dir, 'storage', 'sandbox', 'p1')), false, 'nothing copied');
    // The control: in a plain copy, git makes the branch in the other repository.
    const plain = join(dir, 'plain');
    execFileSync('cp', ['-a', real, plain]);
    sh(plain, 'branch', 'planted');
    assert.match(sh(other, 'branch', '--list', 'planted'), /planted/);
  });

  it('refuses a store of the references at a path of its own, from the configuration or the environment', async function () {
    const { dir, real, source } = repository();
    sh(real, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'second');
    const head = sh(real, 'rev-parse', 'HEAD').trim();
    const store = `files://${join(real, '.git')}`;
    // The control: a reset in a plain copy with this store moves the branch of the real repository.
    const plain = join(dir, 'plain');
    execFileSync('cp', ['-a', real, plain]);
    sh(plain, 'config', 'core.repositoryFormatVersion', '1');
    sh(plain, 'config', 'extensions.refStorage', store);
    if (run(plain, 'reset', '-q', '--hard', 'HEAD~1').status !== 0) skipBecause(this, 'this git has no path in extensions.refStorage');
    assert.notEqual(sh(real, 'rev-parse', 'HEAD').trim(), head);
    sh(real, 'reset', '-q', '--hard', head);

    // The second name is the one of git 2.98.
    for (const name of ['GIT_REFERENCE_BACKEND', 'GIT_REF_STORAGE_FORMAT']) {
      process.env[name] = store;
      try {
        assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p1')), /references/, `the environment: ${name}`);
      } finally {
        delete process.env[name];
      }
    }
    sh(real, 'config', 'core.repositoryFormatVersion', '1');
    sh(real, 'config', 'extensions.refStorage', store);
    assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p2')), /references/, 'the configuration');
    sh(real, 'config', 'extensions.refStorage', 'files');
    await removeSandbox(await sandboxIn(git, source, join(dir, 'storage'), 'p3'));
  });

  it('refuses a store of the objects at a path of its own, from the configuration or the environment', async () => {
    const { dir, real, source } = repository();
    const objects = join(real, '.git', 'objects');
    const store = `files://${objects}`;
    process.env.GIT_OBJECT_STORAGE_FORMAT = store;
    try {
      assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p1')), /objects/, 'the environment');
    } finally {
      delete process.env.GIT_OBJECT_STORAGE_FORMAT;
    }
    // The control: an object that is written in a plain copy with this store is in the real repository.
    const plain = join(dir, 'plain');
    execFileSync('cp', ['-a', real, plain]);
    sh(plain, 'config', 'core.repositoryFormatVersion', '1');
    sh(plain, 'config', 'extensions.objectStorage', store);
    writeFileSync(join(plain, 'new.txt'), 'only in the copy\n');
    const written = run(plain, 'hash-object', '-w', 'new.txt');
    if (written.status !== 0) {
      // Before 2.98 git takes no repository with this extension, so there is nothing to copy.
      assert.match(written.stderr, /unknown repository extension/);
      return;
    }
    const id = written.stdout.trim();
    assert.ok(existsSync(join(objects, id.slice(0, 2), id.slice(2))), 'the control: the object is in the real store');
    sh(real, 'config', 'core.repositoryFormatVersion', '1');
    sh(real, 'config', 'extensions.objectStorage', store);
    assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p2')), /objects/, 'the configuration');
    sh(real, 'config', 'extensions.objectStorage', 'files');
    await removeSandbox(await sandboxIn(git, source, join(dir, 'storage'), 'p3'));
  });

  it('refuses a configuration that includes a file of the working tree, where a step can put a new program', async () => {
    const { dir, real, source } = repository();
    const ran = join(dir, 'filter-ran');
    sh(real, 'checkout', '-q', '-b', 'topic');
    for (const name of ['one', 'two']) {
      writeFileSync(join(real, name), name);
      sh(real, 'add', name);
      sh(real, 'commit', '-q', '--no-verify', '-m', name);
    }
    sh(real, 'checkout', '-q', 'main');
    writeFileSync(join(real, 'shared.cfg'), `[filter "x"]\n\tclean = "touch '${ran}'; cat"\n`);
    writeFileSync(join(real, '.gitattributes'), '* filter=x\n');
    sh(real, 'add', '.');
    sh(real, 'commit', '-q', '--no-verify', '-m', 'a filter');
    sh(real, 'checkout', '-q', 'topic');
    // The file is not there yet: only the other branch has it.
    sh(real, 'config', 'include.path', '../shared.cfg');
    assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p1')), /includes \.\.\/shared\.cfg/);
    // The control: one command brings the file and starts the program, so a look between two commands is too late.
    const plain = join(dir, 'plain');
    execFileSync('cp', ['-a', real, plain]);
    execFileSync('git', ['rebase', '-q', '-i', 'main'], { cwd: plain, stdio: 'ignore', env: { ...process.env, ...env, GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: 'sed -i.bak 2s/pick/squash/' } });
    assert.ok(existsSync(ran));
    // An include in the git directory, which no step writes, is no reason to refuse.
    writeFileSync(join(real, '.git', 'own.cfg'), '[user]\n\tname = t\n');
    sh(real, 'config', 'include.path', 'own.cfg');
    await removeSandbox(await sandboxIn(git, source, join(dir, 'storage'), 'p2'));
  });

  it('stops when a step switches on a program that the copy did not have before', async () => {
    const { dir, real, source } = repository();
    const ran = join(dir, 'filter-ran');
    writeFileSync(join(real, '.gitattributes'), '* filter=x\n');
    sh(real, 'add', '.');
    sh(real, 'commit', '-q', '--no-verify', '-m', 'attributes');
    sh(real, 'branch', 'topic');
    writeFileSync(join(real, '.git', 'topic.cfg'), `[filter "x"]\n\tclean = "touch '${ran}'; tr a-z A-Z"\n`);
    sh(real, 'config', 'includeIf.onbranch:topic.path', 'topic.cfg');
    const box = await sandboxIn(git, source, join(dir, 'storage'), 'p1');
    const plan = oneStepPlan({ id: 'topic', executable: 'git', argv: ['checkout', 'topic'], cwd: real, repository: { root: real, label: 'repo' } });
    const stopped = dryRun(git, box, plainSteps(git, box), plan);
    await assert.rejects(stopped, (error: { reason?: { args: unknown[] } }) => {
      assert.deepEqual(error.reason?.args, [['filter.x.clean']]);
      return true;
    });
    await assert.rejects(runInSandbox(git, box, { argv: ['add', '--', 'f.txt'], cwd: real, network: false }), /not switched off/);
    assert.equal(existsSync(ran), false);
    // The control: the program is on in the copy now.
    sh(box.tree, 'hash-object', 'f.txt');
    assert.ok(existsSync(ran));
    await removeSandbox(box);
  });

  /** On `topic`, to rebase on `main`: a commit whose message has an `exec` line, and a format that puts it in the todo. */
  const withExec = () => {
    const { dir, real, source } = repository();
    const ran = join(dir, 'exec-ran');
    sh(real, 'checkout', '-q', '-b', 'topic');
    sh(real, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'empty');
    writeFileSync(join(real, 't.txt'), 't');
    sh(real, 'add', '.');
    sh(real, 'commit', '-q', '--no-verify', '-m', 'topic', '-m', `exec touch '${ran}'`);
    sh(real, 'checkout', '-q', 'main');
    writeFileSync(join(real, 'm.txt'), 'm');
    sh(real, 'add', '.');
    sh(real, 'commit', '-q', '--no-verify', '-m', 'main');
    sh(real, 'checkout', '-q', 'topic');
    sh(real, 'config', 'rebase.instructionFormat', '%s%n%b');
    return { dir, real, source, ran };
  };

  it('runs no command that the message of a commit puts in the todo, in a rebase and a pull of the extension', async () => {
    for (const argv of [['rebase', '--no-autostash', 'main'], ['pull', '--rebase', '--no-autostash', '.', 'main']]) {
      const { real, ran } = withExec();
      const result = await git.run(argv, { cwd: real, intent: 'mutate', env });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(sh(real, 'merge-base', 'main', 'topic'), sh(real, 'rev-parse', 'main'), 'rebased');
      assert.equal(existsSync(ran), false, argv.join(' '));
    }
  });

  it('runs no command that the message of a commit puts in the todo, in the copy and on Apply', async () => {
    const { dir, real, source, ran } = withExec();
    const box = await sandboxIn(git, source, join(dir, 'storage'), 'p1');
    const plain = join(dir, 'plain');
    execFileSync('cp', ['-a', real, plain]);
    const plan = oneStepPlan({ id: 'rebase', executable: 'git', argv: ['rebase', '--no-autostash', 'main'], cwd: real, repository: { root: real, label: 'repo' } });
    const steps = plainSteps(git, box);
    const done = await dryRun(git, box, steps, plan);
    assert.equal(existsSync(ran), false, 'in the copy');
    if (done.kind !== 'done') return assert.fail(JSON.stringify(done));
    const applied = await applyAfterDryRun(git, steps, done.record);
    assert.equal(existsSync(ran), false, 'in the real repository');
    assert.equal(applied.kind, 'same', JSON.stringify(applied));
    // The control: git itself runs the line, in a rebase that shows no todo.
    sh(plain, 'rebase', '--no-autostash', '-q', 'main');
    assert.ok(existsSync(ran));
    await removeSandbox(box);
  });

  /** On `topic`, to rebase on `main`: a merge to recreate, and a comment marker that is a command of a todo. */
  const withMarker = (real: string, ran: string) => {
    const commit = (name: string) => {
      writeFileSync(join(real, `${name}.txt`), name);
      sh(real, 'add', '.');
      sh(real, 'commit', '-q', '--no-verify', '-m', name);
    };
    sh(real, 'checkout', '-q', '-b', 'topic');
    commit('one');
    sh(real, 'checkout', '-q', '-b', 'side');
    commit('two');
    sh(real, 'checkout', '-q', 'topic');
    commit('three');
    sh(real, 'merge', '-q', '--no-verify', '--no-ff', '-m', 'merge', 'side');
    sh(real, 'checkout', '-q', 'main');
    commit('four');
    sh(real, 'checkout', '-q', 'topic');
    sh(real, 'config', 'rebase.rebaseMerges', 'true');
    sh(real, 'config', 'core.commentString', `x touch '${ran}' #`);
  };

  it('starts no rebase whose comment marker is a command, in the copy, on the repository or in a pull', async () => {
    const { dir, real, source } = repository();
    const ran = join(dir, 'marker-ran');
    withMarker(real, ran);
    const box = await sandboxIn(git, source, join(dir, 'storage'), 'p1');
    const argv = ['rebase', '--no-autostash', '--rebase-merges', 'main'];
    const done = await dryRun(git, box, plainSteps(git, box), oneStepPlan({ id: 'rebase', executable: 'git', argv, cwd: real, repository: { root: real, label: 'repo' } }));
    assert.equal(existsSync(ran), false, 'in the copy');
    assert.notEqual(done.kind, 'done');
    assert.match(JSON.stringify(done), /core\.commentString/);
    const tip = sh(real, 'rev-parse', 'topic');
    for (const each of [argv, ['pull', '--no-autostash', '--rebase=merges', '.', 'main']]) {
      const result = await git.run(each, { cwd: real, intent: 'mutate', env });
      assert.equal(existsSync(ran), false, each.join(' '));
      assert.match(result.stderr, /core\.commentString/);
      assert.equal(sh(real, 'rev-parse', 'topic'), tip);
    }
    // An honest marker starts it.
    sh(real, 'config', 'core.commentString', ';');
    const honest = await git.run(argv, { cwd: real, intent: 'mutate', env });
    assert.equal(honest.exitCode, 0, honest.stderr);
    assert.notEqual(sh(real, 'rev-parse', 'topic'), tip);
    await removeSandbox(box);
  });

  it('gives the marker to a rebase that a pull starts in a submodule, whose configuration is its own', async () => {
    const { dir, real: lib } = repository();
    const ran = join(dir, 'submodule-ran');
    const up = repository().real;
    const file = ['-c', 'protocol.file.allow=always'];
    sh(up, ...file, 'submodule', '--quiet', 'add', lib, 'lib');
    sh(up, 'commit', '-q', '--no-verify', '-m', 'lib');
    const me = join(dir, 'me');
    sh(dir, ...file, 'clone', '-q', '--recurse-submodules', up, me);
    withMarker(join(me, 'lib'), ran);
    writeFileSync(join(lib, 'new.txt'), 'new');
    sh(lib, 'add', '.');
    sh(lib, 'commit', '-q', '--no-verify', '-m', 'new');
    sh(join(up, 'lib'), 'fetch', '-q');
    sh(join(up, 'lib'), 'checkout', '-q', sh(lib, 'rev-parse', 'HEAD').trim());
    sh(up, 'commit', '-q', '--no-verify', '-am', 'bump');
    sh(me, 'config', 'submodule.recurse', 'true');
    sh(me, 'config', 'protocol.file.allow', 'always');
    const result = await git.run(['pull', '--rebase', '--no-autostash'], { cwd: me, intent: 'mutate', env });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(sh(join(me, 'lib'), 'log', '--format=%s').includes('new'), 'the submodule is rebased');
    assert.equal(existsSync(ran), false);
  });

  /** `git`, where `answer` can take the place of a run. */
  const standIn = (answer: (args: readonly string[], options: RunOptions) => Promise<RunResult> | undefined): GitExecutor =>
    Object.create(git, { run: { value: (args: readonly string[], options: RunOptions) => answer(args, options) ?? git.run(args, options) } }) as GitExecutor;
  const ended = (cancelled: boolean): RunResult => ({ exitCode: cancelled ? 130 : 128, commandLine: 'git', stderr: '', cancelled, durationMs: 0 });

  it('fails when the result in the copy cannot be read, and takes no failed list as a deletion', async () => {
    const { dir, real, source } = repository();
    const box = await sandboxIn(git, source, join(dir, 'storage'), 'p1');
    const plan = oneStepPlan({ id: 'tag', executable: 'git', argv: ['tag', 'v1'], cwd: real, repository: { root: real, label: 'repo' } });
    const unread = (error: { reason?: { message: string } }) => /could not read its result/.test(error.reason?.message ?? '');
    const noRefs = standIn((args, options) => (args[0] === 'for-each-ref' && options.cwd === box.tree ? Promise.resolve(ended(false)) : undefined));
    await assert.rejects(dryRun(noRefs, box, plainSteps(git, box), plan), unread);
    const noFiles = standIn((args) => (args[0] === 'ls-files' ? Promise.resolve(ended(false)) : undefined));
    const outcome = { tree: null, branch: null, refs: {}, index: '', status: {}, contents: {}, unreadable: false };
    const stopped = { plan, fingerprint: await takeFingerprint(git, real), before: { copy: outcome, real: outcome }, step: 0, conflicts: [{ path: 'f.txt' }], todo: '' };
    await assert.rejects(resumeDryRun(noFiles, box, plainSteps(git, box), stopped, []), unread);
    await removeSandbox(box);
  });

  it('stops a read of the configuration that does not end, at the deadline and on Cancel, and leaves no copy', async () => {
    const { dir, source } = repository();
    let hanging = () => {};
    const hangs = standIn((args, options) => (args.includes('core.worktree') ? new Promise((resolve) => {
      options.signal?.addEventListener('abort', () => resolve(ended(true)), { once: true });
      hanging();
    }) : undefined));
    const started = Date.now();
    const cancel = new AbortController();
    hanging = () => cancel.abort();
    assert.equal(await refusal(sandboxIn(hangs, source, join(dir, 'storage'), 'p1', cancel.signal)), 'cancelled');
    hanging = () => {};
    assert.ok(Date.now() - started < DRIVERS_DEADLINE_MS);
    assert.match(await refusal(sandboxIn(hangs, source, join(dir, 'storage'), 'p2')), /did not finish in time/);
    assert.deepEqual(readdirSync(join(dir, 'storage', 'sandbox')), []);
  });

  it('runs nothing in a copy that got a commondir file after it was made', async () => {
    const { dir, real, source } = repository();
    const other = repository().real;
    const box = await sandboxIn(git, source, join(dir, 'storage'), 'p1');
    writeFileSync(join(box.tree, '.git', 'commondir'), `${join(other, '.git')}\n`);
    await assert.rejects(runInSandbox(git, box, { argv: ['branch', 'planted'], cwd: real, network: false }), /not on the copy/);
    assert.equal(sh(other, 'branch', '--list', 'planted'), '');
    // The control: git itself makes the branch in the other repository.
    sh(box.tree, 'branch', 'planted');
    assert.match(sh(other, 'branch', '--list', 'planted'), /planted/);
    await removeSandbox(box);
  });

  it('names the version that it needs to a git before 2.31, and makes no copy', async function () {
    if (process.platform === 'win32') skipBecause(this, 'the stand-in for an old git is a shell script');
    const { dir, source } = repository();
    const old = join(dir, 'old-git');
    writeFileSync(old, `#!/bin/sh\ncase "$*" in *--version) echo git version 2.30.9; exit;; esac\nexec '${git.path}' "$@"\n`);
    chmodSync(old, 0o755);
    const executor = new GitExecutor(old, undefined, () => true, undefined, () => false);
    assert.match(await refusal(sandboxIn(executor, source, join(dir, 'storage'), 'p1')), /needs git 2\.31 or later.*2\.30\.9/);
    assert.equal(existsSync(join(dir, 'storage', 'sandbox')), false);
  });

  it('refuses when git does not read its configuration from the environment, whatever version it says', async function () {
    if (process.platform === 'win32') skipBecause(this, 'the stand-in for an old git is a shell script');
    const { dir, source } = repository();
    const old = join(dir, 'old-git');
    writeFileSync(old, `#!/bin/sh\nunset GIT_CONFIG_COUNT\nexec '${git.path}' "$@"\n`);
    chmodSync(old, 0o755);
    const executor = new GitExecutor(old, undefined, () => true, undefined, () => false);
    assert.match(await refusal(sandboxIn(executor, source, join(dir, 'storage'), 'p1')), /could not be listed or switched off/);
  });

  it('NF2, NF3: refuses a step that leaves the copy through a tracked link or moves git, and a linked .git/hooks', async () => {
    const { dir, real, marker, source } = repository();
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'e.patch'), '');
    symlinkSync(outside, join(real, 'link-dir'));
    symlinkSync(real, join(real, 'link-real'));
    sh(real, 'add', 'link-dir', 'link-real');
    sh(real, 'commit', '-q', '--no-verify', '-m', 'links');
    const box = await sandboxIn(git, source, join(dir, 'storage'), 'p1');
    const before = snapshotOf(real);
    for (const [argv, env] of [
      [['bundle', 'create', 'link-dir/b.bundle', 'HEAD'], {}],
      [['apply', '--allow-empty', 'link-dir/e.patch'], {}],
      [['format-patch', '-o', 'link-dir', 'HEAD~1'], {}],
      [['archive', '-o', 'link-dir/a.tar', 'HEAD'], {}],
      [['-C', 'link-real', 'reset', '--hard', 'HEAD~1'], {}],
      [['-c', `core.hooksPath=${join(real, '.git', 'hooks')}`, 'commit', '--allow-empty', '-m', 'x'], {}],
      [['commit', '--allow-empty', '-m', 'y'], { GIT_CONFIG_PARAMETERS: `'core.hookspath'='${join(real, '.git', 'hooks')}'` }],
    ] as Array<[string[], Record<string, string>]>) {
      const ran = await runInSandbox(git, box, { argv, cwd: real, network: false, env });
      assert.equal(ran.kind, 'refused', `${argv.join(' ')} ${JSON.stringify(ran)}`);
    }
    assert.deepEqual(readdirSync(outside), ['e.patch'], 'nothing written through the link');
    assert.equal(existsSync(marker), false, 'no real hook ran');
    assert.equal(snapshotOf(real), before, 'the real repository is byte-identical');
    // The control: the same apply, of a patch in the copy, runs.
    writeFileSync(join(box.tree, 'e.patch'), '');
    const inside = await runInSandbox(git, box, { argv: ['apply', '--allow-empty', 'e.patch'], cwd: real, network: false });
    assert.ok(inside.kind === 'ran' && inside.result.exitCode === 0, JSON.stringify(inside));
    await removeSandbox(box);
    // A linked .git/hooks refuses (its control: git runs the hook through the link).
    const linked = repository();
    execFileSync('mv', [join(linked.real, '.git', 'hooks'), join(linked.dir, 'hooks')]);
    symlinkSync(join(linked.dir, 'hooks'), join(linked.real, '.git', 'hooks'));
    assert.equal(run(linked.real, 'commit', '-q', '--allow-empty', '-m', 'control').status, 0);
    assert.ok(existsSync(linked.marker), 'the control: the hook runs through the link');
    assert.match(await refusal(sandboxIn(git, linked.source, join(linked.dir, 'storage'), 'p1')), /hooks is a symbolic link/);
  });

  it('N4-N6: refuses a linked storage, a nested repository and a bare repository; a sweep never follows a link', async () => {
    const { dir, real, source } = repository();
    const victim = join(dir, 'victim');
    mkdirSync(join(victim, 'old'), { recursive: true });
    const old = new Date(Date.now() - 3 * 86_400_000);
    utimesSync(join(victim, 'old'), old, old);
    const linked = join(dir, 'linked-storage');
    mkdirSync(linked);
    symlinkSync(victim, join(linked, 'sandbox'));
    assert.equal(await sweepSandboxes(linked), 0);
    assert.ok(existsSync(join(victim, 'old')), 'the sweep did not follow <storage>/sandbox');
    assert.match(await refusal(sandboxIn(git, source, linked, 'p1')), /symbolic link/);
    const planted = join(dir, 'planted-storage');
    mkdirSync(join(planted, 'sandbox'), { recursive: true });
    symlinkSync(victim, join(planted, 'sandbox', 'p1'));
    assert.match(await refusal(sandboxIn(git, source, planted, 'p1')), /symbolic link/);
    assert.deepEqual(readdirSync(victim), ['old'], 'nothing written into a planted link');
    sh(real, 'init', '-q', 'nested');
    writeFileSync(join(real, 'nested', 'n.txt'), 'n');
    assert.match(await refusal(sandboxIn(git, source, join(dir, 'storage'), 'p2')), /nested repository/);
    assert.match(await refusal(sandboxIn(git, { root: join(dir, 'remote.git'), gitDir: join(dir, 'remote.git'), trusted: true }, join(dir, 'storage'), 'p3')), /bare/);
  });
});

/** Every file under `dir` (symlinks by target) as `path sha256`, sorted. */
function snapshotOf(dir: string): string {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isSymbolicLink()) out.push(`${relative(dir, path)} -> ${readlinkSync(path)}`);
      else out.push(`${relative(dir, path)} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
    }
  };
  walk(dir);
  return out.sort().join('\n');
}

/** createSandbox, with its storage named to the executor first (NF1: the setup exemption runs only there). */
function sandboxIn(executor: GitExecutor, ...rest: Parameters<typeof createSandbox> extends [unknown, ...infer R] ? R : never): ReturnType<typeof createSandbox> {
  executor.sandboxStorage(rest[1]);
  return createSandbox(executor, ...rest);
}
