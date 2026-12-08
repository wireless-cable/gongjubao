import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api } from '../support/harness';

type Window = Record<string, unknown>;
interface Item { label: string; format: string; description?: string }

/** Replace `vscode.window` functions for the length of `body`, then put them back. */
async function withStubs<T>(stubs: Record<string, unknown>, body: () => Thenable<T>): Promise<T> {
  const window = vscode.window as unknown as Window;
  const saved = Object.fromEntries(Object.keys(stubs).map((name) => [name, window[name]]));
  Object.assign(window, stubs);
  try {
    return await body();
  } finally {
    Object.assign(window, saved);
  }
}

/** git as the extension runs it in this label (the label's environment, its global config). */
function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

const formatsOf = (dir: string) => gitIn(dir, 'rev-parse', '--show-object-format', '--show-ref-format').trim();

/**
 * IT-GIT-051 — Initialize Repository and Clone offer the object and ref formats (REQ-GIT-051).
 *
 * The repositories are checked with git from outside the extension. The preselected item is what
 * git itself would use here: `GIT_DEFAULT_HASH` in the sha256Reftable label, sha1 otherwise, and
 * never an enclosing repository's local `init.defaultObjectFormat`, which `git init` ignores
 * (measured on git 2.56); the enclosing repository is the control for that.
 *
 * @covers REQ-GIT-051
 */
describe('IT-GIT-051 — Init and Clone offer the object format and the ref format', function () {
  this.timeout(60_000);
  let directory = '';
  before(async () => { await api(); });
  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'it-git-051-')); });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('initialises with the formats picked, and preselects git\'s own, not an enclosing repository\'s config', async () => {
    gitIn(directory, 'init', '-q');
    gitIn(directory, 'config', 'init.defaultObjectFormat', process.env.GIT_DEFAULT_HASH === 'sha256' ? 'sha1' : 'sha256');
    const target = join(directory, 'fresh');
    mkdirSync(target);
    const offered: Item[][] = [];
    await withStubs({
      showOpenDialog: async () => [vscode.Uri.file(target)],
      showQuickPick: async (items: Item[]) => {
        offered.push(items);
        return items.find((item) => item.format === 'sha256' || item.format === 'reftable');
      },
      showInformationMessage: async () => undefined,
    }, () => vscode.commands.executeCommand('gongjubao.initRepository'));

    assert.equal(formatsOf(target), 'sha256\nreftable');
    assert.deepEqual(offered.map((items) => items.map((item) => item.format).sort()), [['sha1', 'sha256'], ['files', 'reftable']]);
    const own = process.env.GIT_DEFAULT_HASH || 'sha1';
    assert.equal(offered[0]?.[0]?.format, own, 'the first, preselected object format is git\'s own');
    assert.ok(offered[0]?.[0]?.description, 'the preselected item says it is git\'s default');
    assert.equal(offered[1]?.[0]?.format, process.env.GIT_DEFAULT_REF_FORMAT || 'files');
  });

  it('creates nothing when a picker is dismissed', async () => {
    await withStubs({
      showOpenDialog: async () => [vscode.Uri.file(directory)],
      showQuickPick: async () => undefined,
    }, () => vscode.commands.executeCommand('gongjubao.initRepository'));
    assert.equal(existsSync(join(directory, '.git')), false);
  });

  it('refuses a URL starting with - before any git runs, as Clone with Scalar does', async () => {
    const { repositories } = await api();
    const seen: string[][] = [];
    const watching = repositories.git.observe((record) => { seen.push([...record.args]); });
    let error = '';
    try {
      await withStubs({
        showInputBox: async () => '--upload-pack=touch it-git-051-ran',
        showOpenDialog: async () => [vscode.Uri.file(directory)],
        showQuickPick: async () => undefined,
        showErrorMessage: async (message: string) => { error = message; return undefined; },
      }, () => vscode.commands.executeCommand('gongjubao.cloneRepository'));
    } finally {
      watching.dispose();
    }
    assert.match(error, /cannot start with "-"/);
    assert.deepEqual(seen.filter((args) => args.includes('ls-remote') || args.includes('clone')), []);
  });

  it('reads the remote from a neutral directory, so a hostile enclosing repository runs nothing', async () => {
    // The probe: a parent folder inside a repository whose local config names
    // programs. Before the fix, ls-remote ran there and created both markers.
    const evil = join(directory, 'evil');
    execFileSync('git', ['init', '-q', evil]);
    const markers = join(directory, 'markers');
    mkdirSync(markers);
    gitIn(evil, 'config', 'core.sshCommand', `touch ${join(markers, 'ssh')} #`);
    gitIn(evil, 'config', 'protocol.ext.allow', 'always');
    gitIn(evil, 'config', `url.ext::sh -c touch% ${join(markers, 'ext')}% #.insteadOf`, 'https://example.invalid/');
    const parent = join(evil, 'sub');
    mkdirSync(parent);
    for (const url of ['ssh://example.invalid/x', 'https://example.invalid/x']) {
      await withStubs({
        showInputBox: async () => url,
        showOpenDialog: async () => [vscode.Uri.file(parent)],
        showQuickPick: async (items: Item[]) => items[0],
        showErrorMessage: async () => undefined,
        showInformationMessage: async () => undefined,
      }, () => vscode.commands.executeCommand('gongjubao.cloneRepository'));
    }
    assert.deepEqual(readdirSync(markers), [], 'a program from the enclosing repository\'s config ran');
  });

  it('refuses a URL with leading spaces before the dash, and the fd:: transport', async () => {
    const errors: string[] = [];
    for (const url of ['   --upload-pack=touch it-git-051-ran', 'fd::3']) {
      await withStubs({
        showInputBox: async () => url,
        showOpenDialog: async () => [vscode.Uri.file(directory)],
        showQuickPick: async () => undefined,
        showErrorMessage: async (message: string) => { errors.push(message); return undefined; },
      }, () => vscode.commands.executeCommand('gongjubao.cloneRepository'));
    }
    assert.equal(errors.length, 2, JSON.stringify(errors));
    assert.match(errors[0] ?? '', /cannot start with "-"/);
    assert.match(errors[1] ?? '', /fd::/);
  });

  it('clones with the ref format picked and shows the remote\'s object format, which it does not ask for', async () => {
    const remote = join(directory, 'remote');
    execFileSync('git', ['init', '-q', '--object-format=sha256', remote]);
    gitIn(remote, 'commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'one');
    const parent = join(directory, 'clones');
    mkdirSync(parent);
    const titles: string[] = [];
    let shown = '';
    await withStubs({
      showInputBox: async () => remote,
      showOpenDialog: async () => [vscode.Uri.file(parent)],
      showQuickPick: async (items: Item[], options: { title?: string; placeHolder?: string }) => {
        titles.push(options.title ?? '');
        shown = options.placeHolder ?? '';
        return items.find((item) => item.format === 'reftable');
      },
      showInformationMessage: async () => undefined,
    }, () => vscode.commands.executeCommand('gongjubao.cloneRepository'));

    assert.equal(titles.length, 1, 'only the ref format is asked');
    assert.match(shown, /sha256/);
    assert.equal(formatsOf(join(parent, 'remote')), 'sha256\nreftable');
  });

  it('reads a relative URL where git clone does: .. of a symlinked parent is its target\'s (the objformat review\'s nit)', async () => {
    // The clone goes to fake/link, a link to real/a; "../remote" is real/remote for git clone (sha256),
    // while the lexical path.resolve named the sha1 decoy fake/remote (the control).
    for (const [where, format] of [['real', 'sha256'], ['fake', 'sha1']] as const) {
      execFileSync('git', ['init', '-q', `--object-format=${format}`, join(directory, where, 'remote')]);
      gitIn(join(directory, where, 'remote'), 'commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', where);
    }
    mkdirSync(join(directory, 'real', 'a'));
    const parent = join(directory, 'fake', 'link');
    symlinkSync(join(directory, 'real', 'a'), parent);
    let shown = '';
    await withStubs({
      showInputBox: async () => '../remote',
      showOpenDialog: async () => [vscode.Uri.file(parent)],
      showQuickPick: async (items: Item[], options: { placeHolder?: string }) => { shown = options.placeHolder ?? ''; return items[0]; },
      showInformationMessage: async () => undefined,
    }, () => vscode.commands.executeCommand('gongjubao.cloneRepository'));
    assert.match(shown, /sha256/, `the picker said: ${shown}`);
    assert.equal(gitIn(join(directory, 'real', 'a', 'remote'), 'log', '-1', '--format=%s').trim(), 'real', 'git clone took the physical ../remote');
  });

  it('stops with a message, before any git runs, when TMPDIR does not exist (the objformat review\'s nit)', async () => {
    const { repositories } = await api();
    const seen: string[][] = [];
    const errors: string[] = [];
    const watching = repositories.git.observe((record) => { seen.push([...record.args]); });
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = 'it-git-051-no-such/dir';
    try {
      await withStubs({
        showInputBox: async () => 'https://example.invalid/x',
        showOpenDialog: async () => [vscode.Uri.file(directory)],
        showQuickPick: async (items: Item[]) => items[0],
        showErrorMessage: async (message: string) => { errors.push(message); return undefined; },
      }, async () => {
        await vscode.commands.executeCommand('gongjubao.initRepository');
        await vscode.commands.executeCommand('gongjubao.cloneRepository');
      });
    } finally {
      if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
      watching.dispose();
    }
    assert.equal(errors.filter((text) => text.includes('it-git-051-no-such/dir') && text.includes('TMPDIR')).length, 2, JSON.stringify(errors));
    // Background refreshes of the open repositories may run meanwhile; none of these is theirs.
    assert.deepEqual(seen.filter((args) => args.some((arg) => ['init', 'clone', 'ls-remote'].includes(arg) || arg.startsWith('init.'))), [], 'git ran for Init or Clone');
    assert.equal(existsSync(join(directory, '.git')), false);
  });
});
