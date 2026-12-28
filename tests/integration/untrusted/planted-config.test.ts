import * as assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { RefusedReads } from '../../../src/notify/refused-reads';
import { GitExecutor } from '../../../src/git/executor';
import { STATUS_ARGS } from '../../../src/core/git/invocation';
import { UPSTREAMS_ARGS, incomingArgs, parseUpstreams } from '../../../src/core/log/incoming';
import { commitPatchArgs } from '../../../src/core/patch/apply';
import { skipBecause } from '../support/harness';

/**
 * The executor against real git, in repositories whose configuration starts a program or writes a file in a way that a
 * list of driver names can miss: a name that is empty or not UTF-8, a hook in the configuration, a driver added after
 * the first read, a textconv cache, an option in a fetch refspec, a signature file, an included named pipe.
 *
 * @covers REQ-ARC-041
 *
 * As in `remote-contact.test.ts`, the executor is built with `trusted` answering `false`, and the trusted run is the
 * control that proves that the plant is live on this machine's git.
 */
describe('IT-ARC-041 — an untrusted read starts nothing and writes nothing, whatever the configuration names', function () {
  this.timeout(60_000);

  let dir: string;
  let repo: string;
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' };
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', env });
  const slashed = (path: string): string => path.replace(/\\/g, '/');

  /** A script that leaves a marker, then passes on its input or the file git names. */
  const plant = (then = 'cat'): string => {
    const path = join(dir, 'planted.sh');
    writeFileSync(path, `#!/bin/sh\ntouch "${slashed(dir)}/ran"\n${then}\n`);
    chmodSync(path, 0o755);
    return slashed(path);
  };
  const ran = (): boolean => existsSync(join(dir, 'ran'));
  /** Bytes, because a driver's name is bytes. */
  const config = (text: string): void => appendFileSync(join(repo, '.git', 'config'), Buffer.from(text, 'latin1'));
  const attributes = (text: string): void => {
    mkdirSync(join(repo, '.git', 'info'), { recursive: true });
    writeFileSync(join(repo, '.git', 'info', 'attributes'), Buffer.from(text, 'latin1'));
  };
  let minutes = 0;
  /** The state of a file that was copied or unpacked: git reads it again. A new time on each call. */
  const stale = (): void => {
    const old = new Date(Date.UTC(2020, 0, 1, 0, minutes += 1));
    utimesSync(join(repo, 'f.txt'), old, old);
  };

  async function read(trusted: boolean, args: readonly string[], executor = new GitExecutor('git', undefined, () => trusted, undefined, () => false)): Promise<{ exitCode: number; out: string }> {
    stale();
    let out = '';
    const result = await executor.run(args, { cwd: repo, onStdout: (chunk) => (out += chunk) });
    return { exitCode: result.exitCode, out };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gongjubao-planted-config-'));
    repo = join(dir, 'repo');
    mkdirSync(repo);
    git('init', '-q', '-b', 'main');
    for (const text of ['one\n', 'two\n']) {
      writeFileSync(join(repo, 'f.txt'), text);
      git('add', 'f.txt');
      git('commit', '-q', '-m', text.trim());
    }
  });

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  });

  /** `answers`: the read still works; a name that cannot be given back to git exactly refuses it. */
  const DRIVERS: ReadonlyArray<{ what: string; name: string; attribute: string; answers: boolean }> = [
    { what: 'an empty name', name: '', attribute: '', answers: true },
    { what: 'a name that is not UTF-8', name: '\xff', attribute: '\xff', answers: false },
  ];
  for (const { what, name, attribute, answers } of DRIVERS) {
    for (const trusted of [true, false]) {
      it(`a clean filter with ${what} ${trusted ? 'runs when trusted — the control' : 'does not run when untrusted'}`, async () => {
        config(`[filter "${name}"]\n\tclean = ${plant()}\n`);
        attributes(`*.txt filter=${attribute}\n`);
        const { exitCode } = await read(trusted, STATUS_ARGS);
        assert.equal(ran(), trusted);
        assert.equal(exitCode, trusted || answers ? 0 : 128);
      });
    }
  }

  it('a filter added after the first read does not run in the next', async () => {
    const untrusted = new GitExecutor('git', undefined, () => false, undefined, () => false);
    await read(false, STATUS_ARGS, untrusted);
    config(`[filter "late"]\n\tclean = ${plant()}\n`);
    attributes('*.txt filter=late\n');
    assert.equal((await read(false, STATUS_ARGS, untrusted)).exitCode, 0);
    assert.equal(ran(), false);
    await read(true, STATUS_ARGS);
    assert.equal(ran(), true, 'the control: trusted, the same filter runs');
  });

  it('`git diff` writes no index, so it fires no hook, also one set in the configuration', async () => {
    config(`[hook "x"]\n\tevent = post-index-change\n\tcommand = ${plant()}\n`);
    const index = () => readFileSync(join(repo, '.git', 'index')).toString('hex');
    const before = index();
    assert.equal((await read(false, ['diff', '--full-index', '--', 'f.txt'])).exitCode, 0);
    assert.equal(index(), before);
    assert.equal(ran(), false);
    await read(true, ['diff', '--full-index', '--', 'f.txt']);
    assert.notEqual(index(), before, 'the control: trusted, the same diff writes the index');
    const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(git('--version')) ?? []).slice(1).map(Number);
    if (major > 2 || (major === 2 && minor >= 54)) assert.equal(ran(), true, 'the control: trusted, the hook runs');
  });

  it('a textconv cache writes no ref', async () => {
    config('[diff "x"]\n\ttextconv = cat\n\tcachetextconv = true\n[user]\n\tname = a\n\temail = a@example.com\n');
    attributes('*.txt diff=x\n');
    assert.equal((await read(false, ['diff', 'HEAD~1', 'HEAD'])).exitCode, 0);
    assert.equal((await read(false, ['blame', '--porcelain', '--', 'f.txt'])).exitCode, 0);
    assert.equal(git('for-each-ref', 'refs/notes'), '');
    await read(true, ['diff', 'HEAD~1', 'HEAD']);
    assert.match(git('for-each-ref', 'refs/notes'), /refs\/notes\/textconv\/x/, 'the control');
  });

  it('a fetch refspec that spells an option gives no upstream, and the gate refuses the option', async () => {
    config('[remote "o"]\n\turl = .\n\tfetch = refs/heads/x:--output=notes\n[branch "main"]\n\tremote = o\n\tmerge = refs/heads/x\n');
    writeFileSync(join(repo, '.git', '--output=notes'), git('rev-parse', 'HEAD'));
    git('update-ref', 'refs/heads/main', 'HEAD~1');
    writeFileSync(join(repo, 'notes'), 'precious\n');
    const listed = (await read(false, UPSTREAMS_ARGS)).out;
    assert.match(listed, /--output=notes\0\[behind 1\]/, 'the plant is live: git names the option as the upstream');
    assert.deepEqual(parseUpstreams(listed), []);
    await read(false, incomingArgs({ branch: 'refs/heads/main', upstream: '--output=notes', behind: true }));
    assert.equal((await read(false, ['rev-list', '--output=notes', 'HEAD', '--'])).exitCode, 128);
    assert.equal(readFileSync(join(repo, 'notes'), 'utf8'), 'precious\n');
    await read(true, ['rev-list', '--output=notes', 'HEAD', '--']);
    assert.equal(readFileSync(join(repo, 'notes'), 'utf8'), '', 'the control: git empties the file');
  });

  it('a signature file of the repository does not go into a commit\'s patch', async () => {
    writeFileSync(join(dir, 'private'), 'PRIVATE\n');
    config(`[format]\n\tsignatureFile = ${slashed(dir)}/private\n`);
    const args = commitPatchArgs({ left: 'HEAD~1', right: 'HEAD' }, null, false);
    const patch = await read(false, args);
    assert.match(patch.out, /^\+two$/m);
    assert.doesNotMatch(patch.out, /PRIVATE/);
    assert.match((await read(true, args)).out, /PRIVATE/, 'the control');
  });

  /**
   * Node gives git a socket as stdin, which Linux refuses to open by its path. Here it is a pipe, which opens, as a
   * socket does on macOS.
   */
  const piped = (command: string, args: readonly string[], options: SpawnOptionsWithoutStdio): ChildProcessWithoutNullStreams =>
    spawn('bash', ['-c', 'exec "$@" < <(exec cat 2>/dev/null)', 'bash', command, ...args], options);

  for (const trusted of [true, false]) {
    it(`a configuration that includes git's stdin ${trusted ? 'takes the text of a file as configuration when trusted — the control' : 'gives no read when untrusted'}`, async function () {
      if (process.platform === 'win32') skipBecause(this, 'Windows has no /dev/stdin');
      const text = `[filter "x"]\n\tclean = ${plant()}\n`;
      config('[include]\n\tpath = /dev/stdin\n');
      attributes('*.txt filter=x\n');
      const executor = new GitExecutor('git', piped, () => trusted, undefined, () => false);
      const result = await executor.run(['hash-object', '--path=f.txt', '--stdin'], { cwd: repo, stdin: text });
      assert.equal(ran(), trusted);
      assert.equal(result.exitCode, trusted ? 0 : 128);
    });
  }

  it('a refused read shows a message, until a read in that folder works', async () => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    const said: string[] = [];
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
    const executor = new GitExecutor('git', undefined, () => false, undefined, () => false);
    const notice = new RefusedReads(executor, () => undefined);
    const readable = readFileSync(join(repo, '.git', 'config'));
    const refuse = async () => {
      config('[filter "\xff"]\n\tclean = cat\n');
      for (const args of [['stash', 'list'], ['log', '-1', '--format=%s']]) assert.equal(await executor.text(args, { cwd: repo }), '');
    };
    try {
      assert.equal(await executor.text(['log', '-1', '--format=%s'], { cwd: repo }), 'two\n', 'the control: the read works');
      assert.deepEqual([said.length, notice.statusText], [0, null]);
      await refuse();
      assert.equal(said.length, 1);
      assert.ok(said[0]?.includes('could not be listed or switched off'), said[0]);
      assert.ok(notice.statusText?.includes('Git reads refused'));
      writeFileSync(join(repo, '.git', 'config'), readable);
      await executor.text(['log', '-1', '--format=%s'], { cwd: repo });
      assert.equal(notice.statusText, null);
      await refuse();
      assert.equal(said.length, 2);
      await executor.text(['stash', 'list'], { cwd: join(dir, 'gone') });
      assert.equal(said.length, 2, 'no message for a folder that is gone');
      // One warning for all folders; the tooltip names five of them and counts the others.
      const more = Array.from({ length: 6 }, (_, index) => join(dir, `more-${index}`));
      for (const folder of more) {
        execFileSync('git', ['clone', '-q', repo, folder], { env });
        appendFileSync(join(folder, '.git', 'config'), Buffer.from('[filter "\xff"]\n\tclean = cat\n', 'latin1'));
        await executor.text(['stash', 'list'], { cwd: folder });
      }
      assert.equal(said.length, 2, JSON.stringify(said));
      assert.ok(notice.tooltip.includes(`${more[3]} and 2 more`), notice.tooltip);
      for (const folder of more) await rm(folder, { recursive: true, force: true, maxRetries: 10 });
      notice.prune();
      assert.ok(notice.tooltip.includes(`read ${repo}.`), notice.tooltip);
      notice.prune([vscode.Uri.file(dir)]);
      assert.equal(notice.statusText, null, 'its workspace folder is gone');
    } finally {
      window.showWarningMessage = saved;
      notice.dispose();
    }
  });

  it('a read ends when it is cancelled while git waits on an included named pipe', async function () {
    if (process.platform === 'win32') skipBecause(this, 'Windows has no named pipe in a folder');
    execFileSync('mkfifo', [join(repo, '.git', 'pipe')]);
    config('[include]\n\tpath = pipe\n');
    const controller = new AbortController();
    const executor = new GitExecutor('git', undefined, () => false, undefined, () => false);
    const reading = executor.run(STATUS_ARGS, { cwd: repo, signal: controller.signal });
    controller.abort();
    assert.equal((await reading).cancelled, true);
    assert.equal(ran(), false);
  });
});
