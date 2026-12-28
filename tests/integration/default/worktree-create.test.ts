import * as assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { readAddresses } from '../../../src/branches/worktree-create';
import type { GitExecutor } from '../../../src/git/executor';
import { hostOf, shownAddress } from '../../../src/core/branches/submodules';
import { redactUrls } from '../../../src/core/git/redact';
import { api, root, hideBranches, skipBecause, trustFolder } from '../support/harness';

/**
 * Create Worktree with its nested repositories, run through the code the page runs.
 *
 * A repository of its own in a temporary folder, shaped like the mockup: `src` with `app/core`, `app/ui`, `docs`;
 * a submodule `lib/proto`; a plain nested repository `vendor/sdk` (ignored in src) cloned from a bare origin. The
 * submodule's URL is a local path; the product adds no `protocol.file.allow` override, and
 * tier 2's own global git config allows it (`.vscode-test/gitenv/<label>/gitconfig`), as a user's might. IT-BRN-065
 * makes the URL unreachable instead.
 */
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' };
const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8', env });

type Outcome = { nested?: string; ok: boolean; declined?: true; reason?: string | { message: string; args: readonly unknown[] }; source?: string; head?: string; args: readonly string[] };
type Ask = (path: string, address: string) => Promise<boolean>;
type Create = (form: unknown, ask?: Ask) => Promise<Outcome[]>;

let place = '';
let src = '';
const fixture = async () => {
  place = realpathSync(mkdtempSync(join(tmpdir(), 'it-brn-061-')));
  run(place, 'init', '-q', '-b', 'main', 'proto');
  writeFileSync(join(place, 'proto', 'p.proto'), 'p\n');
  run(join(place, 'proto'), 'add', '-A');
  run(join(place, 'proto'), 'commit', '-q', '-m', 'proto');
  run(place, 'init', '-q', '--bare', '-b', 'main', 'sdk-remote.git');
  run(place, 'init', '-q', '-b', 'main', 'sdk-seed');
  writeFileSync(join(place, 'sdk-seed', 'f'), 'sdk\n');
  run(join(place, 'sdk-seed'), 'add', '-A');
  run(join(place, 'sdk-seed'), 'commit', '-q', '-m', 'sdk');
  run(join(place, 'sdk-seed'), 'push', '-q', join(place, 'sdk-remote.git'), 'main', 'main:refs/heads/feature/x');
  src = join(place, 'src');
  run(place, 'init', '-q', '-b', 'main', 'src');
  for (const file of ['app/core/a', 'app/ui/b', 'docs/d', 'tests/t', 'vendor/v', 'README']) {
    mkdirSync(join(src, file, '..'), { recursive: true });
    writeFileSync(join(src, file), `${file}\n`);
  }
  writeFileSync(join(src, '.gitignore'), 'vendor/sdk/\n');
  run(src, 'add', '-A');
  run(src, 'commit', '-q', '-m', 'seed');
  run(src, 'submodule', 'add', '-q', join(place, 'proto'), 'lib/proto');
  run(src, 'commit', '-q', '-m', 'proto');
  run(src, 'clone', '-q', join(place, 'sdk-remote.git'), 'vendor/sdk');
  await trustFolder(src);
};
const form = (branch: string, over: Record<string, unknown> = {}) => ({
  root: src, branch, from: 'main', path: join(place, `src-${branch.replace(/\//g, '-')}`), folders: null,
  nested: [
    { path: 'lib/proto', kind: 'submodule', root: join(src, 'lib/proto'), keep: true },
    { path: 'vendor/sdk', kind: 'plain', root: join(src, 'vendor/sdk'), keep: true },
  ],
  ...over,
});
const create = async (value: unknown, ask?: Ask) => ((await api()) as unknown as { createWorktree: Create }).createWorktree(value, ask);
const cleanUp = () => rmSync(place, { recursive: true, force: true });

/** @covers REQ-BRN-061 */
describe('IT-BRN-061 — Create makes the worktree with its nested repositories at the branch', function () {
  this.timeout(60_000);
  before(hideBranches);
  beforeEach(fixture);
  afterEach(cleanUp);

  it('a new branch from main: vendor/sdk a worktree of the nested repository on it, lib/proto at the recorded commit', async () => {
    const target = form('feature/x');
    const outcomes = await create(target);
    console.log(`IT-BRN-061: ${JSON.stringify(outcomes.map((each) => [each.args.slice(0, 4).join(' '), each.ok, each.source ?? '', each.reason ?? '']))}`);
    assert.ok(outcomes.every((each) => each.ok), JSON.stringify(outcomes));
    assert.equal(run(target.path, 'branch', '--show-current').trim(), 'feature/x');
    const sdk = join(target.path, 'vendor/sdk');
    assert.equal(run(sdk, 'branch', '--show-current').trim(), 'feature/x');
    assert.equal(run(sdk, 'rev-parse', '--abbrev-ref', '@{u}').trim(), 'origin/feature/x', 'not tracking origin/feature/x');
    assert.match(run(join(src, 'vendor/sdk'), 'worktree', 'list', '--porcelain'), new RegExp(`worktree ${sdk}\\n`), 'not a worktree of the nested repository');
    assert.equal(run(join(target.path, 'lib/proto'), 'rev-parse', 'HEAD').trim(), run(src, 'rev-parse', 'HEAD:lib/proto').trim());
    assert.ok(existsSync(join(target.path, 'app/core/a')), 'full checkout');
    assert.equal(outcomes.find((each) => each.nested === 'vendor/sdk')?.source, 'tracking');
  });
});

/** @covers REQ-BRN-061 */
describe('IT-BRN-064 — a nested repository gets its own branch, else one tracking origin, else a new one, and says which', function () {
  this.timeout(90_000);
  before(hideBranches);
  beforeEach(fixture);
  afterEach(cleanUp);
  const sdkOf = (outcomes: Outcome[]) => outcomes.find((each) => each.nested === 'vendor/sdk')!;
  const only = (branch: string) => form(branch, { nested: [form(branch).nested[1]] });

  it('takes its local branch, then one tracking origin/<branch>, then a new one from its HEAD; detached when its own checkout has it', async () => {
    const sdk = join(src, 'vendor/sdk');
    run(sdk, 'branch', 'mine');
    const local = await create(only('mine'));
    assert.deepEqual([sdkOf(local).ok, sdkOf(local).source], [true, 'local'], JSON.stringify(local));
    const tracking = await create(only('feature/x'));
    assert.deepEqual([sdkOf(tracking).ok, sdkOf(tracking).source], [true, 'tracking'], JSON.stringify(tracking));
    const fresh = await create(only('nobody-has-it'));
    assert.deepEqual([sdkOf(fresh).ok, sdkOf(fresh).source], [true, 'new'], JSON.stringify(fresh));
    assert.equal(run(join(only('nobody-has-it').path, 'vendor/sdk'), 'branch', '--show-current').trim(), 'nobody-has-it');
    // The result row's commit: the new branch starts at the nested repository's HEAD.
    assert.equal(sdkOf(fresh).head, run(sdk, 'rev-parse', '--short', 'HEAD').trim(), 'the commit its row names');
    // An existing branch the nested repository's own checkout has (main) is refused by git
    // in a second worktree, so it is taken detached at that commit, and the outcome says so.
    run(sdk, 'branch', 'release');
    run(sdk, 'switch', '-q', 'release');
    const detached = await create(only('release'));
    run(sdk, 'switch', '-q', 'main');
    console.log(`IT-BRN-064 detached: ${JSON.stringify(detached)}`);
    assert.deepEqual([sdkOf(detached).ok, sdkOf(detached).source], [true, 'detached'], JSON.stringify(detached));
    assert.equal(run(join(only('release').path, 'vendor/sdk'), 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'HEAD', 'not detached');
  });
});

/** @covers REQ-BRN-061 */
describe('IT-BRN-065 — a submodule that cannot be cloned is reported; the worktree and the other nested repositories are kept', function () {
  this.timeout(60_000);
  before(hideBranches);
  beforeEach(fixture);
  afterEach(cleanUp);

  it('keeps the worktree and vendor/sdk, and names the failure with git\'s reason and the command to retry', async () => {
    // The submodule's URL, a local path, no longer answers.
    renameSync(join(place, 'proto'), join(place, 'proto-gone'));
    const target = form('feature/x');
    const outcomes = await create(target);
    console.log(`IT-BRN-065: ${JSON.stringify(outcomes.map((each) => [each.args.slice(0, 4).join(' '), each.ok, each.reason ?? '']))}`);
    const proto = outcomes.find((each) => each.nested === 'lib/proto')!;
    assert.equal(proto.ok, false, 'the clone of an unreachable URL succeeded');
    // The cause, not the retry's last word, "Failed to clone 'lib/proto' a second time, aborting".
    assert.match(String(proto.reason), /^repository '.*proto' does not exist$/, 'not git\'s cause');
    assert.deepEqual(proto.args, ['submodule', 'update', '--init', '--', 'lib/proto'], 'the command to retry');
    assert.ok(outcomes.find((each) => each.nested === 'vendor/sdk')?.ok, 'the other nested repository was not made');
    assert.ok(existsSync(join(target.path, 'vendor/sdk/f')) && existsSync(join(target.path, 'README')), 'nothing may be rolled back');
  });
});

/** @covers REQ-BRN-061 */
describe('IT-BRN-065 — a nested repository whose folder is behind a symbolic link of the branch is not made', function () {
  this.timeout(60_000);
  before(function () {
    if (process.platform === 'win32') skipBecause(this, 'a symbolic link needs a privilege on Windows');
    return hideBranches();
  });
  beforeEach(fixture);
  afterEach(cleanUp);

  it('names the link, writes nothing in the folder that it points to, and makes the other nested repositories', async () => {
    const outside = join(place, 'outside');
    mkdirSync(outside);
    run(src, 'switch', '-q', '-c', 'linked');
    run(src, 'rm', '-q', '--', 'vendor/v');
    renameSync(join(src, 'vendor'), join(place, 'kept'));
    symlinkSync(outside, join(src, 'vendor'));
    run(src, 'add', '--', 'vendor');
    run(src, 'commit', '-q', '-m', 'vendor is a link');
    rmSync(join(src, 'vendor'));
    renameSync(join(place, 'kept'), join(src, 'vendor'));
    run(src, 'switch', '-q', '-f', 'main');
    const target = form('feature/x', { from: 'linked' });
    const outcomes = await create(target);
    assert.deepEqual(readdirSync(outside), [], 'a nested worktree was made outside of the worktree');
    const sdk = outcomes.find((each) => each.nested === 'vendor/sdk')!;
    assert.deepEqual([sdk.ok, (sdk as { notStarted?: true }).notStarted, sdk.reason], [false, true, { message: '{0} is a symbolic link', args: ['vendor'] }]);
    assert.ok(outcomes.find((each) => each.nested === 'lib/proto')?.ok, JSON.stringify(outcomes));
  });
});

/** @covers REQ-BRN-061, REQ-BRN-069 */
describe('IT-BRN-061 — a submodule whose address only the commit names is cloned after a yes to that address', function () {
  this.timeout(60_000);
  before(hideBranches);
  beforeEach(async () => {
    await fixture();
    // The branch gives the submodule another name, which the configuration does not have, and another address.
    run(place, 'clone', '-q', join(place, 'proto'), 'other');
    run(src, 'switch', '-q', '-c', 'renamed');
    writeFileSync(join(src, '.gitmodules'), `[submodule "new"]\n\tpath = lib/proto\n\turl = ${join(place, 'other')}\n`);
    run(src, 'commit', '-q', '-a', '-m', 'renamed');
    run(src, 'switch', '-q', 'main');
  });
  afterEach(cleanUp);

  const configured = () => spawnSync('git', ['config', '--get', 'submodule.new.url'], { cwd: src, encoding: 'utf8', env }).stdout.trim();
  const proto = (outcomes: Outcome[]) => outcomes.find((each) => each.nested === 'lib/proto')!;
  const target = () => form('feature/x', { from: 'renamed' });
  const cloned = () => existsSync(join(target().path, 'lib/proto/p.proto'));

  it('is not cloned, and leaves no address in the configuration, without an answer and with a no', async () => {
    for (const ask of [undefined, async () => false]) {
      const outcomes = await create(target(), ask);
      assert.equal(cloned(), false, 'cloned without a yes');
      assert.deepEqual([proto(outcomes).ok, proto(outcomes).declined, configured()], [false, true, '']);
      assert.ok(outcomes.filter((each) => each.nested !== 'lib/proto').every((each) => each.ok), JSON.stringify(outcomes));
      run(join(src, 'vendor/sdk'), 'worktree', 'remove', '--force', join(target().path, 'vendor/sdk'));
      run(src, 'worktree', 'remove', '--force', target().path);
      run(src, 'branch', '-D', 'feature/x');
    }
  });

  it('is cloned from the address of the question after a yes', async () => {
    // git does not read this for the clone of a submodule, so the question must not show it.
    run(src, 'config', `url.${join(place, 'nowhere')}.insteadOf`, join(place, 'other'));
    const asked: string[][] = [];
    const outcomes = await create(target(), async (...each) => { asked.push(each); return true; });
    assert.deepEqual(asked, [['lib/proto', join(place, 'other')]]);
    assert.ok(outcomes.every((each) => each.ok), JSON.stringify(outcomes));
    assert.ok(cloned());
    assert.equal(run(join(target().path, 'lib/proto'), 'config', '--get', 'remote.origin.url').trim(), join(place, 'other'));
  });

  it('is not cloned when its address changes while the question is open', async () => {
    const outcomes = await create(target(), async () => {
      run(target().path, 'config', '--file', '.gitmodules', 'submodule.new.url', join(place, 'proto'));
      return true;
    });
    assert.equal(cloned(), false);
    assert.deepEqual([proto(outcomes).ok, proto(outcomes).declined, configured()], [false, undefined, '']);
    assert.match(JSON.stringify(proto(outcomes).reason), /changed while the question was open/);
  });

  it('asks nothing for one whose address is in the configuration', async () => {
    const outcomes = await create(form('feature/x'), async () => assert.fail('asked'));
    assert.ok(proto(outcomes).ok && cloned(), JSON.stringify(outcomes));
  });

  it('shows the step that writes the address before Create, as it then runs', async () => {
    const git = (await api()).repositories.git as unknown as GitExecutor;
    const { path, nested, branch } = target();
    const next = { rev: 'renamed', branch, path };
    const [[at, own] = []] = await readAddresses(git, nested as Parameters<typeof readAddresses>[1], src, next);
    assert.deepEqual([at, own?.name, own?.address], ['lib/proto', 'new', join(place, 'other')]);
    assert.equal((await readAddresses(git, nested as Parameters<typeof readAddresses>[1], src, { ...next, rev: 'main' })).size, 0, 'one with its address in the configuration');
    await create(target(), async () => true);
    assert.equal(configured(), own?.address);
  });

  it('reads .gitmodules and the configuration one time for all submodules', async () => {
    const { git } = (await api()).repositories as unknown as { git: GitExecutor };
    const names = ['lib/a', 'lib/b', 'lib/c'];
    run(src, 'switch', '-q', 'renamed');
    writeFileSync(join(src, '.gitmodules'), names.map((name) => `[submodule "${name}"]\n\tpath = ${name}\n\turl = ../${name}\n`).join(''));
    run(src, 'commit', '-q', '-a', '-m', 'three');
    run(src, 'switch', '-q', 'main');
    const ran: string[] = [];
    const counting = { textOrNull: (args: string[], options: { cwd: string }) => { ran.push(args.join(' ')); return git.textOrNull(args, options); } } as unknown as GitExecutor;
    const nested = names.map((path) => ({ path, kind: 'submodule' })) as unknown as Parameters<typeof readAddresses>[1];
    const read = (path: string) => readAddresses(counting, nested, src, { rev: 'renamed', branch: 'feature/x', path });
    // The repository has no remote, so the address is relative to the new folder.
    assert.deepEqual([...await read('/one/w')].map(([, own]) => own?.address), names.map((name) => `/one/${name}`));
    assert.equal(ran.filter((line) => line.includes('.gitmodules')).length, 1, ran.join('\n'));
    assert.equal(ran.filter((line) => line.includes('ls-remote')).length, 3, ran.join('\n'));
    assert.ok(ran.length <= 7, ran.join('\n'));
  });

  /** The addresses that Create asks about for `url`, each answered with a no. */
  const askedFor = async (url: string): Promise<string[]> => {
    run(src, 'switch', '-q', 'renamed');
    run(src, 'config', '--file', '.gitmodules', 'submodule.new.url', url);
    run(src, 'commit', '-q', '-a', '-m', 'address');
    run(src, 'switch', '-q', 'main');
    const asked: string[] = [];
    await create(target(), async (_path, address) => { asked.push(address); return false; });
    return asked;
  };

  it('asks without the password, and with a hidden character made visible', async () => {
    assert.deepEqual(await askedFor('https://user:secret@h.example/a\u202Eb'), ['https://user:***@h.example/a⟨U+202E⟩b']);
  });

  it('asks nothing and clones nothing for an address that can hide its host', async () => {
    assert.deepEqual(await askedFor('https://other.example?:a/@h.example/r'), []);
    assert.equal(cloned(), false);
    assert.equal(configured(), '');
  });

  describe('with remotes in the configuration of the user', () => {
    const saved = process.env.GIT_CONFIG_GLOBAL;
    const global = (text: string) => {
      const file = join(place, 'global');
      writeFileSync(file, `[user]\n\tname = t\n\temail = t@t.invalid\n[protocol "file"]\n\tallow = always\n${text}`);
      process.env.GIT_CONFIG_GLOBAL = file;
    };
    afterEach(() => { process.env.GIT_CONFIG_GLOBAL = saved; });

    it('shows the URL of the remote that the clone then takes, and git clones from it', async () => {
      // The third repository has a branch that the other one does not have.
      run(place, 'clone', '-q', join(place, 'proto'), 'third');
      run(join(place, 'third'), 'branch', 'only-third');
      global(`[clone]\n\tdefaultRemoteName = up\n[remote "up"]\n\turl = ${join(place, 'third')}\n`);
      const asked: string[] = [];
      await create(target(), async (_path, address) => { asked.push(address); return true; });
      assert.deepEqual(asked, [join(place, 'third')]);
      assert.match(run(join(target().path, 'lib/proto'), 'branch', '-r'), /up\/only-third/);
    });

    it('takes the name of that remote from the configuration of the user, as the clone does', async () => {
      run(src, 'config', 'clone.defaultRemoteName', 'up');
      global('[remote "up"]\n\turl = https://up.example/r\n[remote "origin"]\n\turl = https://origin.example/r\n');
      assert.deepEqual(await askedFor('https://h.example/r'), ['https://origin.example/r']);
    });

    it('does not show the URL of a remote with the address as its name, which the clone does not read', async () => {
      global('[remote "https://h.example/r"]\n\turl = https://other.example/r\n');
      assert.deepEqual(await askedFor('https://h.example/r'), ['https://h.example/r']);
    });
  });

  it('shows the host that git asks', async function () {
    if (process.platform === 'win32') skipBecause(this, 'the programs that take the place of ssh are shell scripts');
    // Nothing leaves this computer: HTTP goes to a proxy in this process, and ssh and git:// to a script that notes its arguments.
    const asks: string[] = [];
    const proxy = createServer((request, response) => { asks.push(new URL(request.url!).hostname); response.writeHead(403).end(); });
    proxy.on('connect', (request, socket) => { asks.push(new URL(`http://${request.url!}`).hostname); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
    await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
    const noted = join(place, 'noted');
    const script = join(place, 'connect');
    writeFileSync(script, `#!/bin/sh\nfor each; do case $each in git-upload-pack*) break;; *) last=$each;; esac; done\n[ "$NOTE" = first ] && last=$1\nprintf %s "$last" > '${noted}'\nexit 1\n`);
    chmodSync(script, 0o755);
    /** The host that git asks for `address`, without the brackets of an IPv6 one. */
    const hostAsked = async (address: string): Promise<string> => {
      asks.length = 0;
      rmSync(noted, { force: true });
      await new Promise((done) => {
        execFile('git', ['-c', `http.proxy=http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, '-c', `core.gitProxy=${script}`, 'ls-remote', '--', address], {
          cwd: place, timeout: 20_000,
          env: { ...env, no_proxy: '', NO_PROXY: '', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'false', SSH_ASKPASS: 'false', GIT_SSH: script, GIT_SSH_VARIANT: 'ssh', NOTE: address.startsWith('git:') ? 'first' : '' },
        }, done);
      });
      const host = asks[0] ?? (existsSync(noted) ? readFileSync(noted, 'utf8').split('@').at(-1)! : '');
      return host.replace(/^\[|\]$/g, '');
    };
    try {
      for (const address of ['https://h.example/r', 'http://h.example:8080/r', 'https://user:secret@h.example/r', 'https://other.example%2f@h.example/r', 'https://[::1]:8080/r',
        'ssh://git@h.example:22/r', 'ssh://git:secret@h.example/r', 'git://h.example/r', 'ssh://a%40b.example@h.example/r', 'git@h.example:@scope/r', 'git@h.example:o/a@b', 'git@h.example:o/r', 'h.example:/r', 'git@[::1]:r']) {
        const shown = shownAddress(address);
        assert.notEqual(shown, null, address);
        const host = hostOf(shown!)!.replace(/^\[|\]$/g, '');
        assert.equal(host, address.includes('::1') ? '::1' : 'h.example', address);
        assert.equal(await hostAsked(address), host, address);
      }
      // git takes the host from the brackets, or gives ssh the port as a part of it: refused.
      for (const [address, host] of [['ssh://a%40[other.example]@h.example/r', 'other.example'], ['ssh://h.example/x@[other.example]/r', 'other.example'],
        ['ssh://h.example/x%40%5Bother.example%5D/r', 'other.example'], ['ssh://[a:22]/r', 'a'], ['[a:22]:r', 'a'], ['ssh://a:b@h.example:22/r', 'h.example:22'], ['ssh://h.example:65536/r', 'h.example:65536']] as const) {
        assert.deepEqual([await hostAsked(address), shownAddress(address)], [host, null], address);
      }
      // git has no program for a scheme in upper case, so nothing is lost when the question refuses it.
      assert.deepEqual([await hostAsked('HTTPS://h.example/r'), await hostAsked('SSH://git@h.example/r')], ['', '']);
      // The control: the text of the log names another host than git asks, and the question refuses the address.
      const hidden = 'http://other.example?:a/@h.example/r';
      assert.equal(await hostAsked(hidden), 'other.example');
      assert.deepEqual([redactUrls(hidden), shownAddress(hidden)], ['http://***:***@h.example/r', null]);
    } finally {
      proxy.close();
    }
  });

  it('finds the host that git finds, in some thousand addresses made at random', async function () {
    if (process.platform === 'win32') skipBecause(this, 'the loop over the addresses is a shell script');
    this.timeout(180_000); // 2000 processes, on a computer that can be busy
    // `--diag-url` prints what git gives to ssh, and connects to nothing. The start of the sequence is fixed, so each run has the same addresses.
    let seed = 7;
    const pick = (from: readonly string[]): string => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return from[(seed >>> 8) % from.length]!;
    };
    const parts = [...'@:/[]%405BD?#\\a.', '%40', '%5B', '%5d', '@[', ']:', '://', 'h.example', 'o.example', 'h.example', 'o.example', '[::1]'];
    const counts = [...'234567890'];
    const accepted = new Set<string>();
    while (accepted.size < 2000) {
      let address = pick(['ssh://', 'ssh://', 'git+ssh://', 'ssh://a@', 'a@', '']);
      for (let left = Number(pick(counts)); left >= 0; left--) address += pick(parts);
      if (hostOf(address)) accepted.add(address);
    }
    // One shell starts git for all of them: a process of its own from here costs much more.
    const told = await new Promise<string>((done) => {
      execFile('sh', ['-c', 'for each; do git fetch-pack --diag-url "$each" 2>&1; done', 'sh', ...accepted], { cwd: src, env, maxBuffer: 1e8 }, (_error, stdout) => done(stdout));
    });
    const wrong: string[] = [];
    let compared = 0;
    // git refuses some of them, such as one without a path, and then names no host.
    for (const [, address, given] of told.matchAll(/^Diag: url=(.*)\nDiag: protocol=ssh\nDiag: userandhost=(.*)$/gm)) {
      compared++;
      const host = given!.split('@').at(-1);
      if (host !== hostOf(address!)!.replace(/^\[|\]$/g, '')) wrong.push(`${address}: ${host}`);
    }
    assert.deepEqual(wrong, []);
    assert.ok(compared > 1000, `${compared} compared`);
  });

  it('asks in Change Sparse Folders too', async () => {
    const all = target();
    await create({ ...all, folders: ['docs'], nested: [] });
    const change = ((await api()) as unknown as { changeSparse(form: unknown, ask?: Ask): Promise<Outcome[]> }).changeSparse;
    const form_ = { root: src, path: all.path, branch: 'feature/x', sparse: true, before: ['docs'], folders: ['docs'], nested: [all.nested[0]], present: [] };
    assert.equal(proto(await change(form_)).declined, true);
    assert.equal(cloned(), false);
    assert.equal(proto(await change(form_, async () => true)).ok, true);
    assert.ok(cloned());
  });
});

/** @covers REQ-BRN-064 */
describe('IT-BRN-066 — a sparse worktree holds the checked folders, and a later sparse-checkout keeps its nested worktree', function () {
  this.timeout(60_000);
  before(hideBranches);
  beforeEach(fixture);
  afterEach(cleanUp);

  it('checks out app/core, app/ui, docs and the top-level files only; a dirty vendor/sdk survives reapply, and not without the guard', async () => {
    run(src, 'commit', '-q', '--allow-empty', '-m', 'mark');
    const before = run(src, 'status', '--porcelain');
    const target = form('feature/x', { folders: ['app/core', 'app/ui', 'docs'] });
    const outcomes = await create(target);
    console.log(`IT-BRN-066: ${JSON.stringify(outcomes.map((each) => [each.args.join(' '), each.ok, each.reason ?? '']))}`);
    assert.ok(outcomes.every((each) => each.ok), JSON.stringify(outcomes));
    const at = (path: string) => existsSync(join(target.path, path));
    // vendor/v comes along: cone mode takes the files of every folder on the way to one in the set (the page's
    // "on the way" box).
    assert.deepEqual(['app/core/a', 'app/ui/b', 'docs/d', 'README', '.gitignore', 'vendor/v', 'vendor/sdk/f', 'lib/proto/p.proto'].filter((path) => !at(path)), [], 'missing');
    assert.deepEqual(['tests/t'].filter(at), [], 'outside the cone, yet checked out');
    assert.deepEqual(run(target.path, 'sparse-checkout', 'list').trim().split('\n'), ['app/core', 'app/ui', 'docs', 'vendor/sdk']);
    assert.equal(run(src, 'status', '--porcelain'), before, 'the main checkout changed');
    assert.equal(existsSync(join(src, '.git', 'info', 'sparse-checkout')), false, 'the main checkout went sparse');
    assert.ok(existsSync(join(src, 'tests', 't')), 'the main checkout lost a folder');
    // Work in the nested worktree that git does not know is there: a change and a new file.
    const sdk = join(target.path, 'vendor/sdk');
    writeFileSync(join(sdk, 'f'), 'unsaved\n');
    writeFileSync(join(sdk, 'new.txt'), 'new\n');
    run(target.path, 'sparse-checkout', 'reapply');
    assert.equal(run(sdk, 'status', '--porcelain'), ' M f\n?? new.txt\n', 'the nested worktree lost its work');
    // The control: the same set without the nested repository deletes it, work and all (measured on git 2.56).
    run(target.path, 'sparse-checkout', 'set', '--cone', 'app/core', 'app/ui', 'docs');
    assert.equal(existsSync(join(sdk, 'new.txt')), false, 'the control: git kept it even without the guard, so this test proves nothing');
  });
});

/** @covers REQ-BRN-065 */
describe('IT-BRN-067 — Delete and Prune take the nested repositories\' worktree records with the worktree', function () {
  this.timeout(90_000);
  before(hideBranches);
  const scratch = () => (vscode.workspace.workspaceFolders ?? [])[0]!.uri.fsPath;
  const NESTED = ['nest067/sdk', 'nest067/gen'];
  let away = '';
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { showWarningMessage: window.showWarningMessage, showQuickPick: window.showQuickPick, showInformationMessage: window.showInformationMessage };
  const asked: string[] = [];
  /** Answers the confirmation with `button`, and a repository picker with the scratch repository. */
  const answer = (button: string) => {
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      asked.push(`${text}\n${(rest[0] as { detail?: string } | undefined)?.detail ?? ''}`);
      return rest.find((item) => item === button);
    };
    window.showQuickPick = async (items: readonly { candidate?: { root: string } }[]) => (await items).find((item) => item.candidate?.root === scratch());
    window.showInformationMessage = async () => undefined;
  };
  const records = (nested: string) => run(join(scratch(), nested), 'worktree', 'list', '--porcelain');
  const made = () => join(away, 'scratch-it-067');

  beforeEach(async () => {
    asked.length = 0;
    away = realpathSync(mkdtempSync(join(tmpdir(), 'it-brn-067-')));
    for (const nested of NESTED) {
      const at = join(scratch(), nested);
      mkdirSync(at, { recursive: true });
      run(at, 'init', '-q', '-b', 'main');
      writeFileSync(join(at, 'f'), `${nested}\n`);
      run(at, 'add', '-A');
      run(at, 'commit', '-q', '-m', nested);
    }
    writeFileSync(join(scratch(), '.git', 'info', 'exclude'), 'nest067/\n');
    const outcomes = await create({
      root: scratch(), branch: 'it-067', from: 'HEAD', path: made(), folders: null,
      nested: NESTED.map((path) => ({ path, kind: 'plain', root: join(scratch(), path), keep: true })),
    });
    assert.ok(outcomes.every((each) => each.ok), JSON.stringify(outcomes));
    for (const nested of NESTED) assert.match(records(nested), new RegExp(`worktree ${join(made(), nested)}\\n`), `the control: ${nested} has no record`);
  });
  afterEach(() => {
    Object.assign(window, saved);
    for (const nested of NESTED) { try { run(join(scratch(), nested), 'worktree', 'prune'); } catch { /* gone */ } }
    if (existsSync(made())) run(scratch(), 'worktree', 'remove', '--force', made());
    run(scratch(), 'worktree', 'prune');
    try { run(scratch(), 'branch', '-D', 'it-067'); } catch { /* gone */ }
    rmSync(join(scratch(), 'nest067'), { recursive: true, force: true });
    writeFileSync(join(scratch(), '.git', 'info', 'exclude'), '');
    rmSync(away, { recursive: true, force: true });
  });

  it('Delete removes each nested worktree in its own repository first: no record is left, and Cancel keeps all', async () => {
    const row = { path: made(), branch: 'it-067', head: '', locked: false, prunable: null, root: scratch(), nested: [] };
    answer('Cancel');
    await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    assert.ok(existsSync(made()) && NESTED.every((nested) => records(nested).includes(join(made(), nested))), 'Cancel removed something');
    answer('Delete Worktree');
    await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    assert.equal(existsSync(made()), false, `not removed: ${JSON.stringify(asked)}`);
    for (const nested of NESTED) assert.doesNotMatch(records(nested), /it-067/, `${nested} keeps a record`);
  });

  it('Prune, after the folder was deleted by hand, prunes the nested repositories\' records too, and names them first', async () => {
    rmSync(made(), { recursive: true, force: true });
    answer('Prune');
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    for (const nested of NESTED) assert.ok(asked[0]?.includes(`${join(made(), nested)} — the record in the nested repository ${join(scratch(), nested)}`), `${nested} not named first`);
    assert.doesNotMatch(run(scratch(), 'worktree', 'list', '--porcelain'), /it-067/, 'the worktree\'s own record');
    for (const nested of NESTED) assert.doesNotMatch(records(nested), /scratch-it-067/, `${nested} keeps a record`);
  });

  // The nested repository's other gone records are not Prune's to drop.
  it('Prune leaves a nested repository\'s other gone record alone', async () => {
    const other = join(away, 'other-sdk');
    run(join(scratch(), 'nest067/sdk'), 'worktree', 'add', '-q', '-b', 'it-067-other', other);
    rmSync(other, { recursive: true, force: true });
    rmSync(made(), { recursive: true, force: true });
    answer('Prune');
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    assert.doesNotMatch(records('nest067/sdk'), /scratch-it-067/, 'the record of the worktree pruned here stays');
    assert.match(records('nest067/sdk'), /other-sdk/, 'another gone record of the nested repository was pruned too');
    run(join(scratch(), 'nest067/sdk'), 'worktree', 'prune');
    run(join(scratch(), 'nest067/sdk'), 'branch', '-D', 'it-067-other');
  });

  // A checkout Create stopped after `--no-checkout` (a failure, or Cancel) has an empty index, every file
  // a staged deletion; Delete removes it rather than refuse it as one with changes.
  it('Delete removes a worktree whose checkout never finished (an empty index)', async () => {
    const unfinished = join(away, 'unfinished');
    run(scratch(), 'worktree', 'add', '-q', '--no-checkout', '-b', 'it-067-unfinished', unfinished);
    assert.match(run(unfinished, 'status', '--porcelain'), /^D {2}/m, 'the control: every file a staged deletion');
    answer('Delete Worktree');
    await vscode.commands.executeCommand('gongjubao.removeWorktree',
      { path: unfinished, branch: 'it-067-unfinished', head: '', locked: false, prunable: null, root: scratch(), nested: [] });
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.equal(existsSync(unfinished), false, `refused: ${JSON.stringify(asked)}`);
    assert.ok(asked[0]?.includes('Its checkout never finished'), 'the confirm does not say why it is removed forced');
    run(scratch(), 'branch', '-D', 'it-067-unfinished');
  });

  // A nested worktree Create made detached, with a commit only it has.
  const detachedCommit = () => {
    const at = join(made(), 'nest067/sdk');
    run(at, 'checkout', '-q', '--detach');
    writeFileSync(join(at, 'only-here'), 'work\n');
    run(at, 'add', 'only-here');
    run(at, 'commit', '-q', '-m', 'only in the nested worktree');
    return run(at, 'rev-parse', 'HEAD').trim();
  };
  const holders = (sha: string) => run(join(scratch(), 'nest067/sdk'), 'for-each-ref', '--format=%(refname)', '--contains', sha).trim();

  it('Delete keeps the commit of a detached nested worktree reachable, and names it first', async () => {
    const sha = detachedCommit();
    const row = { path: made(), branch: 'it-067', head: '', locked: false, prunable: null, root: scratch(), nested: [] };
    answer('Delete Worktree');
    await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(asked[0]?.includes(sha.slice(0, 12)), `the commit is not named: ${JSON.stringify(asked)}`);
    assert.notEqual(holders(sha), '', `the nested worktree's commit ${sha} is reachable from nothing after Delete`);
  });

  it('Prune keeps the commit of a detached nested worktree reachable, and names it first', async () => {
    const sha = detachedCommit();
    rmSync(made(), { recursive: true, force: true });
    answer('Prune');
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(asked[0]?.includes(sha.slice(0, 12)), `the commit is not named: ${JSON.stringify(asked)}`);
    assert.notEqual(holders(sha), '', `the nested worktree's commit ${sha} is reachable from nothing after Prune`);
  });
});

/**
 * A submodule's repository in a linked worktree lives under
 * `<common>/worktrees/<id>/modules/`, so Prune, and Delete with `--force`, delete it with the record.
 */
describe('IT-BRN-067 — Delete and Prune keep a worktree\'s submodule work', function () {
  this.timeout(90_000);
  before(hideBranches);
  const scratch = () => (vscode.workspace.workspaceFolders ?? [])[0]!.uri.fsPath;
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { showWarningMessage: window.showWarningMessage, showQuickPick: window.showQuickPick, showInformationMessage: window.showInformationMessage };
  const asked: string[] = [];
  let away = '';
  let start = '';
  const made = () => join(away, 'scratch-it-067s');
  const sub = () => join(made(), 'nest067s/proto');
  const answer = (button: string) => {
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      asked.push(`${text}\n${(rest[0] as { detail?: string } | undefined)?.detail ?? ''}`);
      return rest.find((item) => item === button);
    };
    window.showQuickPick = async (items: readonly { candidate?: { root: string } }[]) => (await items).find((item) => item.candidate?.root === scratch());
    window.showInformationMessage = async () => undefined;
  };

  beforeEach(() => {
    asked.length = 0;
    away = realpathSync(mkdtempSync(join(tmpdir(), 'it-brn-067s-')));
    start = run(scratch(), 'rev-parse', 'HEAD').trim();
    run(away, 'init', '-q', '-b', 'main', 'proto');
    writeFileSync(join(away, 'proto', 'p'), 'p\n');
    run(join(away, 'proto'), 'add', '-A');
    run(join(away, 'proto'), 'commit', '-q', '-m', 'proto');
    run(scratch(), 'submodule', 'add', '-q', join(away, 'proto'), 'nest067s/proto');
    run(scratch(), 'commit', '-q', '-m', 'it-067s: a submodule');
    run(scratch(), 'worktree', 'add', '-q', '-b', 'it-067s', made());
    run(made(), 'submodule', 'update', '-q', '--init', '--', 'nest067s/proto');
  });
  let unreadable = '';
  const extra: string[] = [];
  const records: string[] = [];
  const undo: (() => void)[] = [];
  afterEach(() => {
    Object.assign(window, saved);
    if (unreadable !== '') chmodSync(unreadable, 0o755);
    unreadable = '';
    for (const path of extra.splice(0)) if (existsSync(path)) run(scratch(), 'worktree', 'remove', '--force', path);
    for (const path of records.splice(0)) rmSync(path, { recursive: true, force: true });
    for (const step of undo.splice(0)) step();
    if (existsSync(made())) run(scratch(), 'worktree', 'remove', '--force', made());
    run(scratch(), 'worktree', 'prune');
    try { run(scratch(), 'branch', '-D', 'it-067s'); } catch { /* gone */ }
    run(scratch(), 'reset', '-q', '--hard', start);
    rmSync(join(scratch(), 'nest067s'), { recursive: true, force: true });
    rmSync(join(scratch(), '.git', 'modules', 'nest067s'), { recursive: true, force: true });
    try { run(scratch(), 'config', '--remove-section', 'submodule.nest067s/proto'); } catch { /* none */ }
    try { run(scratch(), 'config', '--remove-section', 'submodule.proto2'); } catch { /* none */ }
    try { run(scratch(), 'branch', '-D', 'it-067s-rel'); } catch { /* none */ }
    rmSync(away, { recursive: true, force: true });
  });

  it('Prune does not delete a gone worktree\'s submodule with a commit on no remote, and names it', async () => {
    writeFileSync(join(sub(), 's'), 's\n');
    run(sub(), 'add', 's');
    run(sub(), 'commit', '-q', '-m', 'only in the submodule');
    const sha = run(sub(), 'rev-parse', 'HEAD').trim();
    const store = run(sub(), 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    assert.match(store, /\/worktrees\/[^/]+\/modules\//, `the control: the submodule's repository is not under the record: ${store}`);
    rmSync(made(), { recursive: true, force: true });
    answer('Prune');
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    // The store's own worktree is gone: git reads it only with a work tree named (`cannot chdir` otherwise).
    assert.ok(asked.some((text) => text.includes('nest067s/proto')), `the submodule is not named: ${JSON.stringify(asked)}`);
    assert.equal(run(scratch(), '--git-dir', store, '--work-tree', store, 'cat-file', '-t', sha).trim(), 'commit', 'the submodule\'s commit went with the record');
  });

  it('Delete refuses a worktree whose submodule holds only a stash, and names it', async () => {
    writeFileSync(join(sub(), 'p'), 'changed\n');
    run(sub(), 'stash', '-q');
    assert.equal(run(sub(), 'status', '--porcelain'), '', 'the control: the submodule is clean');
    answer('Delete Worktree');
    const row = { path: made(), branch: 'it-067s', head: '', locked: false, prunable: null, root: scratch(), nested: [] };
    await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(existsSync(made()), 'the worktree was deleted with the submodule\'s stash');
    assert.ok(asked.some((text) => /nest067s\/proto.*stash/.test(text)), `the stash is not named: ${JSON.stringify(asked)}`);
  });

  it('Delete refuses a worktree whose folder is gone and whose submodule has a commit on no remote, and names it', async () => {
    writeFileSync(join(sub(), 's'), 's\n');
    run(sub(), 'add', 's');
    run(sub(), 'commit', '-q', '-m', 'only in the submodule');
    const sha = run(sub(), 'rev-parse', 'HEAD').trim();
    const store = run(sub(), 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    rmSync(made(), { recursive: true, force: true });
    answer('Delete Worktree');
    await vscode.commands.executeCommand('gongjubao.removeWorktree', { path: made(), branch: 'it-067s', head: '', locked: false, prunable: null, root: scratch(), nested: [] });
    assert.ok(asked.some((text) => text.includes('nest067s/proto')), `the submodule is not named: ${JSON.stringify(asked)}`);
    assert.equal(run(scratch(), '--git-dir', store, '--work-tree', store, 'cat-file', '-t', sha).trim(), 'commit', 'the submodule\'s commit went with the record');
  });

  // A failed status is not a clean worktree: a submodule makes the delete a forced one, which takes the edits.
  it('Delete refuses a worktree whose status git cannot read, with git\'s reason; without its folder it is deleted', async () => {
    writeFileSync(join(made(), 'README.md'), 'my unsaved work\n');
    writeFileSync(join(made(), '.gitmodules'), '[submodule "nest067s/proto"\n');
    assert.throws(() => run(made(), 'status', '--porcelain'), Error, 'the control: git still reads the status');
    answer('Delete Worktree');
    const errors: string[] = [];
    const realError = window.showErrorMessage;
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    undo.push(() => { window.showErrorMessage = realError; });
    const row = { path: made(), branch: 'it-067s', head: '', locked: false, prunable: null, root: scratch(), nested: [] };
    await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    console.log(`IT-BRN-067 asked: ${JSON.stringify({ asked, errors })}`);
    assert.equal(readFileSync(join(made(), 'README.md'), 'utf8'), 'my unsaved work\n');
    assert.deepEqual(asked, [], 'nothing to confirm');
    assert.match(errors.join(), /was not deleted, because git could not read its changes: .*bad config/);

    rmSync(made(), { recursive: true, force: true });
    await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    assert.equal(asked.length, 1);
    assert.ok(!run(scratch(), 'worktree', 'list').includes(made()), 'the record of a worktree without its folder is deleted');
  });

  // A store git cannot read holds unknown work, not none.
  it('Prune does not delete a gone worktree\'s submodule it cannot read, and says so', async () => {
    writeFileSync(join(sub(), 's'), 's\n');
    run(sub(), 'add', 's');
    run(sub(), 'commit', '-q', '-m', 'only in the submodule');
    const sha = run(sub(), 'rev-parse', 'HEAD').trim();
    const store = run(sub(), 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    rmSync(made(), { recursive: true, force: true });
    unreadable = join(store, 'objects');
    chmodSync(unreadable, 0o000);
    assert.throws(() => run(scratch(), '--git-dir', store, '--work-tree', store, 'rev-list', '--count', '--all'), Error, 'the control: git still reads the store');
    answer('Prune');
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(asked.some((text) => /nest067s\/proto could not be read/.test(text)), `the unreadable submodule is not named: ${JSON.stringify(asked)}`);
    chmodSync(unreadable, 0o755);
    assert.equal(run(scratch(), '--git-dir', store, '--work-tree', store, 'cat-file', '-t', sha).trim(), 'commit', 'the submodule\'s commit went with the record');
  });

  // A record whose `gitdir` file is gone is not listed, but `worktree prune` deletes it with its submodules.
  it('Prune does not delete the submodule work of a record git lists no worktree for, and names the record', async () => {
    writeFileSync(join(sub(), 's'), 's\n');
    run(sub(), 'add', 's');
    run(sub(), 'commit', '-q', '-m', 'only in the submodule');
    const sha = run(sub(), 'rev-parse', 'HEAD').trim();
    const store = run(sub(), 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    const record = store.slice(0, store.indexOf('/modules/'));
    rmSync(made(), { recursive: true, force: true });
    rmSync(join(record, 'gitdir'));
    const other = join(away, 'scratch-it-067s-other');
    run(scratch(), 'worktree', 'add', '-q', '--detach', other, 'HEAD');
    rmSync(other, { recursive: true, force: true });
    assert.ok(!run(scratch(), 'worktree', 'list', '--porcelain').split('\n').includes(`worktree ${made()}`), 'the control: git still lists the worktree');
    answer('Prune');
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(asked.some((text) => text.includes(record) && text.includes('nest067s/proto')), `the record and its submodule are not named: ${JSON.stringify(asked)}`);
    assert.equal(run(scratch(), '--git-dir', store, '--work-tree', store, 'cat-file', '-t', sha).trim(), 'commit', 'the submodule\'s commit went with the record');
  });

  // A submodule's own submodule keeps its repository under the outer one's store, which Delete --force deletes.
  it('Delete refuses a worktree whose submodule\'s submodule holds a commit on no remote, and names it', async () => {
    run(away, 'init', '-q', '-b', 'main', 'inner');
    writeFileSync(join(away, 'inner', 'i'), 'i\n');
    run(join(away, 'inner'), 'add', '-A');
    run(join(away, 'inner'), 'commit', '-q', '-m', 'inner');
    run(sub(), 'submodule', 'add', '-q', join(away, 'inner'), 'inner');
    run(sub(), 'commit', '-q', '-m', 'an inner submodule');
    writeFileSync(join(sub(), 'inner', 'i'), 'ii\n');
    run(join(sub(), 'inner'), 'commit', '-q', '-a', '-m', 'only in the inner submodule');
    const sha = run(join(sub(), 'inner'), 'rev-parse', 'HEAD').trim();
    const store = run(join(sub(), 'inner'), 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    run(sub(), 'add', 'inner');
    run(sub(), 'commit', '-q', '-m', 'bump inner');
    run(sub(), 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    run(made(), 'add', 'nest067s/proto');
    run(made(), 'commit', '-q', '-m', 'bump proto');
    assert.match(store, /\/worktrees\/[^/]+\/modules\/nest067s\/proto\/modules\/inner$/, `the control: the inner repository is elsewhere: ${store}`);
    assert.equal(run(made(), 'status', '--porcelain'), '', 'the control: the worktree is not clean');
    assert.equal(run(sub(), 'rev-list', '--count', '--all', '--not', '--remotes').trim(), '0', 'the control: the submodule has commits on no remote');
    answer('Delete Worktree');
    const row = { path: made(), branch: 'it-067s', head: '', locked: false, prunable: null, root: scratch(), nested: [] };
    await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(existsSync(made()), 'the worktree was deleted with the inner submodule\'s commit');
    assert.ok(asked.some((text) => /nest067s\/proto\/inner: 1 commit on no remote/.test(text)), `the inner submodule is not named: ${JSON.stringify(asked)}`);
    assert.equal(run(scratch(), '--git-dir', store, '--work-tree', store, 'cat-file', '-t', sha).trim(), 'commit', 'the inner commit is gone');
  });

  // The third check of fe4c13d4 (G): a submodule's repository is named by its .gitmodules name, not its path, so
  // the store a checkout was read through is known by where its `.git` points, never by its path.
  it('Delete refuses a worktree whose stale submodule store holds a commit on no remote while the checkout uses another', async () => {
    writeFileSync(join(sub(), 's'), 's\n');
    run(sub(), 'add', 's');
    run(sub(), 'commit', '-q', '-m', 'only in the old store');
    const sha = run(sub(), 'rev-parse', 'HEAD').trim();
    const stale = run(sub(), 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    run(made(), 'submodule', 'deinit', '-q', '-f', '--', 'nest067s/proto');
    run(made(), 'config', '-f', '.gitmodules', '--rename-section', 'submodule.nest067s/proto', 'submodule.proto2');
    run(made(), 'add', '.gitmodules');
    run(made(), 'commit', '-q', '-m', 'the submodule renamed');
    run(made(), 'submodule', 'update', '-q', '--init', '--', 'nest067s/proto');
    const live = run(sub(), 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    assert.notEqual(live, stale, 'the control: the checkout still uses the old store');
    assert.equal(run(scratch(), '--git-dir', stale, '--work-tree', stale, 'cat-file', '-t', sha).trim(), 'commit', 'the control: the old store lost the commit');
    answer('Delete Worktree');
    const row = { path: made(), branch: 'it-067s', head: '', locked: false, prunable: null, root: scratch(), nested: [] };
    await vscode.commands.executeCommand('gongjubao.removeWorktree', row);
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(existsSync(made()), 'the worktree was deleted with the old store\'s commit');
    assert.ok(asked.some((text) => /nest067s\/proto: 1 commit on no remote/.test(text)), `the old store is not named: ${JSON.stringify(asked)}`);
  });

  // E: a record's gitdir file is relative with `--relative-paths` (git 2.48 and later).
  it('Prune takes a live worktree with a relative record as live: neither named unlisted nor its submodule work in the way', async () => {
    const rel = join(away, 'scratch-it-067s-rel');
    extra.push(rel);
    // git sets extensions.relativeWorktrees, so format version 1, in the shared scratch config: put back after
    // (IT-GIT-052 skips on a version 1 repository).
    const version = run(scratch(), 'config', '--local', 'core.repositoryformatversion').trim();
    undo.push(() => {
      try { run(scratch(), 'config', '--local', '--unset', 'extensions.relativeWorktrees'); } catch { /* not set */ }
      run(scratch(), 'config', '--local', 'core.repositoryformatversion', version);
    });
    run(scratch(), 'worktree', 'add', '-q', '--relative-paths', '-b', 'it-067s-rel', rel);
    run(rel, 'submodule', 'update', '-q', '--init', '--', 'nest067s/proto');
    writeFileSync(join(rel, 'nest067s/proto', 'r'), 'r\n');
    run(join(rel, 'nest067s/proto'), 'add', 'r');
    run(join(rel, 'nest067s/proto'), 'commit', '-q', '-m', 'work in a live worktree');
    const record = run(rel, 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    assert.ok(!readFileSync(join(record, 'gitdir'), 'utf8').startsWith('/'), 'the control: the record\'s gitdir is absolute');
    rmSync(made(), { recursive: true, force: true });
    answer('');
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(asked.some((text) => text.startsWith('Remove git\'s records for 1 worktree')), `Prune did not offer the gone record: ${JSON.stringify(asked)}`);
    assert.ok(!asked.some((text) => text.includes(record) || text.includes('scratch-it-067s-rel')), `the live worktree is named: ${JSON.stringify(asked)}`);
  });

  // D: git keeps a locked record, its gitdir file missing or not.
  it('Prune does not name a locked record without its gitdir file as one it deletes', async () => {
    const record = run(made(), 'rev-parse', '--path-format=absolute', '--git-dir').trim();
    records.push(record);
    run(scratch(), 'worktree', 'lock', made());
    rmSync(made(), { recursive: true, force: true });
    rmSync(join(record, 'gitdir'));
    const other = join(away, 'scratch-it-067s-other');
    run(scratch(), 'worktree', 'add', '-q', '--detach', other, 'HEAD');
    rmSync(other, { recursive: true, force: true });
    // git says what prune would delete on stderr.
    const dry = spawnSync('git', ['worktree', 'prune', '--dry-run', '--verbose'], { cwd: scratch(), encoding: 'utf8', env }).stderr;
    assert.match(dry, /Removing worktrees\//, `the control: the probe read nothing: ${dry}`);
    assert.ok(!dry.includes(`worktrees/${record.split('/').pop()}:`), `the control: git would prune the locked record: ${dry}`);
    answer('');
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    console.log(`IT-BRN-067 asked: ${JSON.stringify(asked)}`);
    assert.ok(asked.some((text) => text.startsWith('Remove git\'s records for 1 worktree')), `Prune did not offer the gone record: ${JSON.stringify(asked)}`);
    assert.ok(!asked.some((text) => text.includes(record)), `the locked record is named: ${JSON.stringify(asked)}`);
  });
});

/**
 * IT-BRN-069 — Change Sparse Folders…, through what the page runs: the worktree's
 * state read back, Apply's commands run, and the guard on files with work in them.
 *
 * @covers REQ-BRN-069
 */
describe('IT-BRN-069 — Change Sparse Folders: add, remove, make sparse, add a nested repository, and refuse to delete work', function () {
  this.timeout(60_000);
  before(hideBranches);
  beforeEach(fixture);
  afterEach(cleanUp);

  type Change = { sparseState(path: string): Promise<{ sparse: boolean; listed: string[] }>; changeSparse(form: unknown): Promise<Outcome[] | { refused: string[] }> };
  const extension = async () => (await api()) as unknown as Change;
  const nested = (keep: { proto: boolean; sdk: boolean }) => [
    { path: 'lib/proto', kind: 'submodule', root: join(src, 'lib/proto'), keep: keep.proto },
    { path: 'vendor/sdk', kind: 'plain', root: join(src, 'vendor/sdk'), keep: keep.sdk },
  ];
  const ok = (outcome: Outcome[] | { refused: string[] }): Outcome[] => {
    assert.ok(Array.isArray(outcome), `refused: ${JSON.stringify(outcome)}`);
    assert.ok(outcome.every((each) => each.ok), JSON.stringify(outcome));
    return outcome;
  };

  it('the command on the main checkout\'s row says it stays full and opens no page', async () => {
    // The command finds the row's repository among those discovered: first in a run, discovery may not have ended.
    await ((await api()) as unknown as { repositories: { rescan(): Promise<void> } }).repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInformationMessage;
    const said: string[] = [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.changeSparseFolders', { root: root(), path: root(), branch: 'main' });
    } finally {
      window.showInformationMessage = saved;
    }
    assert.deepEqual(said, ['The main checkout stays full: Change Sparse Folders… is for a linked worktree.']);
  });

  it('a full worktree made sparse: only docs and the top-level files stay, its nested worktree and submodule kept, the main checkout full', async () => {
    const target = form('feature/x');
    assert.ok((await create(target)).every((each) => each.ok));
    const change = await extension();
    assert.deepEqual(await change.sparseState(target.path), { sparse: false, listed: [] });
    writeFileSync(join(target.path, 'vendor/sdk/dirty'), 'kept\n');
    ok(await change.changeSparse({ root: src, path: target.path, branch: 'feature/x', sparse: false, before: [], folders: ['docs'],
      nested: nested({ proto: true, sdk: true }), present: ['lib/proto', 'vendor/sdk'] }));
    assert.deepEqual(await change.sparseState(target.path), { sparse: true, listed: ['docs', 'vendor/sdk'] });
    assert.ok(existsSync(join(target.path, 'docs/d')) && existsSync(join(target.path, 'README')));
    assert.ok(!existsSync(join(target.path, 'app')), 'app is still on the disk');
    assert.equal(readFileSync(join(target.path, 'vendor/sdk/dirty'), 'utf8'), 'kept\n', 'the nested worktree lost its work');
    assert.ok(existsSync(join(target.path, 'lib/proto/p.proto')), 'the submodule left');
    assert.throws(() => run(src, 'sparse-checkout', 'list'), /not sparse/, 'the main checkout became sparse');
    assert.ok(existsSync(join(src, 'app/core/a')));
  });

  it('a sparse worktree: a folder added, then one removed, and a nested repository added on the worktree\'s branch', async () => {
    const target = form('feature/x', { folders: ['docs'], nested: nested({ proto: false, sdk: false }) });
    assert.ok((await create(target)).every((each) => each.ok));
    const change = await extension();
    assert.deepEqual(await change.sparseState(target.path), { sparse: true, listed: ['docs'] });
    const base = { root: src, path: target.path, branch: 'feature/x', sparse: true, present: [] as string[] };
    const added = ok(await change.changeSparse({ ...base, before: ['docs'], folders: ['app/core', 'docs'], nested: nested({ proto: false, sdk: false }) }));
    assert.deepEqual(added.map((each) => each.args.slice(0, 2)), [['sparse-checkout', 'add']]);
    assert.ok(existsSync(join(target.path, 'app/core/a')) && !existsSync(join(target.path, 'app/ui')));
    ok(await change.changeSparse({ ...base, before: ['app/core', 'docs'], folders: ['app/core'], nested: nested({ proto: false, sdk: true }) }));
    assert.ok(!existsSync(join(target.path, 'docs')), 'docs is still on the disk');
    assert.equal(run(join(target.path, 'vendor/sdk'), 'branch', '--show-current').trim(), 'feature/x');
    assert.deepEqual((await change.sparseState(target.path)).listed, ['app/core', 'vendor/sdk']);
  });

  it('refuses to make a full worktree sparse while a skip-worktree file with local edits would leave, and keeps it', async () => {
    // gifix: git status does not show a skip-worktree file, and `sparse-checkout set`
    // deleted it with its edits when the worktree was made sparse (measured on git 2.56).
    const target = form('feature/x');
    assert.ok((await create(target)).every((each) => each.ok));
    writeFileSync(join(target.path, 'app/core/a'), 'my edits\n');
    run(target.path, 'update-index', '--skip-worktree', 'app/core/a');
    assert.equal(run(target.path, 'status', '--porcelain').trim(), '', 'the control: git status does not show it');
    const change = await extension();
    const form_ = { root: src, path: target.path, branch: 'feature/x', sparse: false, before: [], folders: ['docs'], nested: nested({ proto: false, sdk: true }), present: ['lib/proto', 'vendor/sdk'] };
    assert.deepEqual(await change.changeSparse(form_), { refused: ['app/core/a'] });
    assert.equal(readFileSync(join(target.path, 'app/core/a'), 'utf8'), 'my edits\n', 'the edits were deleted');
    assert.deepEqual(await change.sparseState(target.path), { sparse: false, listed: [] }, 'the worktree was made sparse');
    // The control: the bit cleared and the edit undone, the same Apply runs.
    run(target.path, 'update-index', '--no-skip-worktree', 'app/core/a');
    run(target.path, 'checkout', '--', 'app/core/a');
    ok(await change.changeSparse(form_));
    assert.ok(!existsSync(join(target.path, 'app')));
  });

  it('refuses a worktree with non-cone sparse patterns, saying why, and changes nothing', async () => {
    const target = form('feature/x');
    assert.ok((await create(target)).every((each) => each.ok));
    run(target.path, 'sparse-checkout', 'set', '--no-cone', '/*', '!/app/');
    const change = await extension();
    // As the page would carry them: the patterns git lists, the nested repositories there kept.
    const form_ = { root: src, path: target.path, branch: 'feature/x', sparse: true, before: ['/*', '!/app/'], folders: ['/*', '!/app/', 'docs'], nested: nested({ proto: true, sdk: true }), present: ['lib/proto', 'vendor/sdk'] };
    assert.deepEqual(await change.changeSparse(form_), { refused: ['(the worktree has non-cone sparse patterns)'] });
    assert.equal(run(target.path, 'config', '--get', 'core.sparseCheckoutCone').trim(), 'false', 'Apply turned the worktree to cone mode');
    assert.deepEqual(run(target.path, 'sparse-checkout', 'list').trim().split('\n'), ['/*', '!/app/']);
    // The command itself says so and opens no page.
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInformationMessage;
    const said: string[] = [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.changeSparseFolders', { root: root(), path: target.path, branch: 'feature/x' });
    } finally {
      window.showInformationMessage = saved;
    }
    assert.deepEqual(said, ['This worktree\'s sparse patterns are not in cone mode: Change Sparse Folders… changes cone-mode folders only. Use git sparse-checkout to change them.']);
    // Left half-flipped (cone mode on, the patterns still non-cone), as the failed `set --cone` used to leave it.
    run(target.path, 'config', '--worktree', 'core.sparseCheckoutCone', 'true');
    assert.deepEqual(await change.changeSparse(form_), { refused: ['(the worktree has non-cone sparse patterns)'] });
    assert.deepEqual(run(target.path, 'sparse-checkout', 'list').trim().split('\n'), ['/*', '!/app/'], 'the patterns changed');
  });

  it('refuses to take a folder with a modified, an untracked or an ignored file off the disk, naming them, and runs nothing', async () => {
    const target = form('feature/x', { folders: ['app', 'docs'], nested: nested({ proto: false, sdk: false }) });
    assert.ok((await create(target)).every((each) => each.ok));
    writeFileSync(join(target.path, 'app/core/a'), 'changed\n');
    writeFileSync(join(target.path, 'app/ui/new'), 'new\n');
    writeFileSync(join(target.path, '.gitignore'), 'vendor/sdk/\n*.log\n');
    writeFileSync(join(target.path, 'app/ui/build.log'), 'log\n');
    const change = await extension();
    const form_ = { root: src, path: target.path, branch: 'feature/x', sparse: true, before: ['app', 'docs'], folders: ['docs'], nested: nested({ proto: false, sdk: false }), present: [] };
    assert.deepEqual(await change.changeSparse(form_), { refused: ['app/core/a', 'app/ui/build.log', 'app/ui/new'] });
    assert.deepEqual((await change.sparseState(target.path)).listed, ['app', 'docs'], 'the set changed');
    assert.ok(existsSync(join(target.path, 'app/ui/build.log')), 'the ignored file was deleted');
    // The control: with the work gone, the same Apply runs and app leaves the disk.
    run(target.path, 'checkout', '--', 'app/core/a');
    rmSync(join(target.path, 'app/ui/new'));
    rmSync(join(target.path, 'app/ui/build.log'));
    ok(await change.changeSparse(form_));
    assert.ok(!existsSync(join(target.path, 'app')));
  });
});
