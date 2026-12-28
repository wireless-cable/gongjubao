import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import * as vscode from 'vscode';
import { GitExecutor } from '../../../src/git/executor';
import { ignoredGitPaths, offerStart, resolveGitPath } from '../../../src/git/locator';
import { api, root, skipBecause, waitFor, whileUntrusted } from '../support/harness';

/**
 * IT-ARC-022 — a change of the git path setting takes effect without a reload.
 *
 * @covers REQ-ARC-022, REQ-GIT-060
 *
 * Git and Scalar were looked for at activation and when trust was granted, never when
 * `gongjubao.git.path` changed. Here the setting moves to a wrapper that answers `--version`
 * with its own version and logs every other call before handing it to the real git: the
 * extension must use it at once (the control: on main the executor keeps the old git and the
 * wrapper's log stays empty), and look for Scalar beside it.
 */
describe('IT-ARC-022 — a change of the git path setting is used without a reload', function () {
  this.timeout(60_000);
  const config = () => vscode.workspace.getConfiguration('gongjubao');
  let dir = '';

  before(() => { dir = mkdtempSync(join(tmpdir(), 'gongjubao-gitpath-')); });
  after(async () => {
    await config().update('git.path', undefined, vscode.ConfigurationTarget.Global);
    rmSync(dir, { recursive: true, force: true });
  });

  it('offers to reload when the extension did not start and git is found with the trust', async () => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const { showInformationMessage } = window;
    const said: unknown[][] = [];
    window.showInformationMessage = async (...args: unknown[]) => { said.push(args); return undefined; };
    try {
      await offerStart();
    } finally {
      window.showInformationMessage = showInformationMessage;
    }
    assert.equal(said.length, 1);
    assert.match(String(said[0]?.[0]), /^GongJuBao did not start, because git was not found\. Git is found now/);
    assert.ok(said[0]?.includes('Reload Window'));
  });

  it('uses a git the setting names from the next call, with its version, and goes back when cleared', async () => {
    const extension = await api();
    const before = extension.repositories.git.path;
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const wrapper = join(dir, 'git');
    const log = join(dir, 'calls.log');
    // Every call starts with the executor's \`-c key=value\` pairs, so \`--version\` is looked for anywhere.
    writeFileSync(wrapper, `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = "--version" ] && { echo "git version 2.99.0.gitpath"; exit 0; }; done\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(wrapper, 0o755);

    await config().update('git.path', wrapper, vscode.ConfigurationTarget.Global);
    await waitFor(() => extension.repositories.git.path === wrapper, `the executor to use the wrapper (still ${extension.repositories.git.path})`);
    assert.equal((await extension.repositories.git.text(['--version'], { cwd: root() })).trim(), 'git version 2.99.0.gitpath', 'the new git\'s version');
    // The rescan after the change ran through the wrapper, so the views read the new git.
    await waitFor(() => existsSync(log) && readFileSync(log, 'utf8').includes('status'), 'a status through the wrapper');
    assert.equal(extension.scalar.gitPath, wrapper, 'Scalar is looked for beside the new git');

    await config().update('git.path', undefined, vscode.ConfigurationTarget.Global);
    await waitFor(() => extension.repositories.git.path === before, 'the executor back on the git it had');
    assert.notEqual((await extension.repositories.git.text(['--version'], { cwd: root() })).trim(), 'git version 2.99.0.gitpath');
  });
});

/**
 * IT-ARC-022 — the git in use is the one that the user or the system names, from whatever folder VS Code was started.
 *
 * @covers REQ-ARC-022, REQ-ARC-041
 *
 * The folder holds a `git` and a `bin/git` of its own, and is the working folder of this process while a case runs, as it is
 * after `code .` in it. Each program only leaves a marker file.
 */
describe('IT-ARC-022 — the git is never a file of the current folder', function () {
  this.timeout(60_000);
  const config = () => vscode.workspace.getConfiguration('gongjubao');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const saved = { cwd: process.cwd(), path: process.env.PATH ?? '' };
  let dir = '';
  const plant = (file: string, then: string): void => {
    writeFileSync(file, `#!/bin/sh\ntouch '${dir}/ran'\n${then}\n`);
    chmodSync(file, 0o755);
  };

  beforeEach(function () {
    if (process.platform === 'win32') skipBecause(this, 'the planted programs are shell scripts named without an extension');
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'gongjubao-gitcwd-')));
    mkdirSync(join(dir, 'bin'));
    plant(join(dir, 'git'), `exec '${real}' "$@"`);
    plant(join(dir, 'bin', 'git'), `exec '${real}' "$@"`);
    process.chdir(dir);
  });
  afterEach(async () => {
    process.chdir(saved.cwd);
    process.env.PATH = saved.path;
    await config().update('git.path', undefined, vscode.ConfigurationTarget.Global);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const found = (): string | undefined => { const located = resolveGitPath(); return located.found ? located.path : undefined; };

  it('passes over a relative and an empty entry of PATH', () => {
    process.env.PATH = ['.', 'bin', '', saved.path].join(delimiter);
    assert.equal(found(), real);
    process.env.PATH = ['.', 'bin', ''].join(delimiter);
    assert.equal(found(), undefined, 'no git at all, and not the folder\'s own');
  });

  it('looks a name up on PATH, passes over a relative path, and takes an absolute one', async () => {
    for (const [value, expected] of [['git', real], ['./git', real], ['bin/git', real], [join(dir, 'bin', 'git'), join(dir, 'bin', 'git')]] as const) {
      await config().update('git.path', value, vscode.ConfigurationTarget.Global);
      assert.equal(found(), expected, value);
      assert.deepEqual(ignoredGitPaths(), /^(?:git|\/.*)$/.test(value) ? [] : [`Ignored gongjubao.git.path "${value}": it is a relative path.`]);
    }
  });

  it('takes git.path from the user\'s settings and never from the workspace\'s', () => {
    const own = Object.getOwnPropertyDescriptor(vscode.workspace, 'getConfiguration');
    if (!own?.configurable) throw new Error('the API does not let a test answer for getConfiguration');
    const planted = join(dir, 'git');
    // What VS Code answers for a key that no enabled extension declares: the workspace's value counts.
    const answer = (inspected: Record<string, unknown>) => Object.defineProperty(vscode.workspace, 'getConfiguration', {
      configurable: true, enumerable: true,
      value: (section: string) => ({
        get: () => (section === 'git' ? inspected.workspaceValue ?? inspected.globalValue : null),
        inspect: () => (section === 'git' ? inspected : {}),
      }),
    });
    try {
      answer({ workspaceValue: planted });
      assert.equal(found(), real);
      assert.deepEqual(ignoredGitPaths(), [`Ignored git.path "${planted}": the settings of a workspace do not choose the git program.`]);
      answer({ workspaceValue: planted, workspaceFolderValue: planted, globalValue: ['/missing/git', real] });
      assert.deepEqual(resolveGitPath(), { found: true, path: real, source: 'git.path' });
    } finally {
      Object.defineProperty(vscode.workspace, 'getConfiguration', own);
    }
  });

  it('passes over an entry of PATH inside a folder that is not trusted yet', async () => {
    const inside = join(root(), 'tools-of-the-folder');
    mkdirSync(inside);
    try {
      plant(join(inside, 'git'), 'exit 0');
      process.env.PATH = [inside, saved.path].join(delimiter);
      assert.equal(found(), join(inside, 'git'), 'a trusted folder keeps the entry');
      assert.equal(await whileUntrusted(async () => found()), real);
    } finally {
      rmSync(inside, { recursive: true, force: true });
    }
  });

  it('gives git no relative entry of PATH while untrusted, so no helper is a file of the repository', async () => {
    const git = (...args: string[]) => execFileSync(real, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
    rmSync(join(dir, 'git'));
    git('init', '-q');
    writeFileSync(join(dir, 'a.txt'), 'hello\n');
    writeFileSync(join(dir, '.gitattributes'), '*.txt diff=x\n');
    git('add', 'a.txt', '.gitattributes');
    git('commit', '-q', '-m', 'one');
    git('config', 'diff.x.textconv', 'cat');
    // A disarmed textconv is `cat`, which git's shell looks up again, in the repository.
    plant(join(dir, 'bin', 'cat'), `exec /bin/cat "$@"`);
    process.env.PATH = ['bin', saved.path].join(delimiter);
    git('blame', 'a.txt');
    assert.ok(existsSync(join(dir, 'ran')), 'the control: git itself starts the file');
    rmSync(join(dir, 'ran'));
    const result = await new GitExecutor(real, undefined, () => false, undefined, () => false).run(['blame', 'a.txt'], { cwd: dir });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(!existsSync(join(dir, 'ran')));
  });
});
