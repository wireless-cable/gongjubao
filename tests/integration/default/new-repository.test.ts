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
 * git itself uses here, read from a repository that git makes with no option: sha256 in the sha256Reftable
 * label and with the breaking changes of Git 3.0, sha1 otherwise, and never an enclosing repository's local `init.defaultObjectFormat`, which `git init` ignores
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
    const [object, ref] = formatsOf(directory).split('\n');
    gitIn(directory, 'config', 'init.defaultObjectFormat', object === 'sha256' ? 'sha1' : 'sha256');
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
    assert.equal(offered[0]?.[0]?.format, object, 'the first, preselected object format is git\'s own');
    assert.ok(offered[0]?.[0]?.description, 'the preselected item says it is git\'s default');
    assert.equal(offered[1]?.[0]?.format, ref);
  });

  it('preselects the ref format that git init itself takes from each name of the variable', async () => {
    const names = ['GIT_DEFAULT_REF_FORMAT', 'GIT_DEFAULT_REF_STORAGE_FORMAT'];
    const saved = names.map((name) => process.env[name]);
    const restore = () => names.forEach((name, at) => { if (saved[at] === undefined) delete process.env[name]; else process.env[name] = saved[at]; });
    const taken: string[] = [];
    // The format that git does not take with no variable, so that each variable that git reads changes the answer.
    let other = '';
    try {
      for (const [at, set] of [[], [names[0]!], [names[1]!], names].entries()) {
        for (const name of names) delete process.env[name];
        for (const [index, name] of set.entries()) process.env[name] = index === 0 ? other : taken[0]!;
        const made = join(directory, `made-${at}`);
        gitIn(directory, 'init', '-q', made);
        const own = formatsOf(made).split('\n')[1]!;
        taken.push(own);
        if (at === 0) other = own === 'files' ? 'reftable' : 'files';
        const offered: Item[][] = [];
        await withStubs({
          showOpenDialog: async () => [vscode.Uri.file(directory)],
          showQuickPick: async (items: Item[]) => { offered.push(items); return offered.length === 1 ? items[0] : undefined; },
        }, () => vscode.commands.executeCommand('gongjubao.initRepository'));
        assert.equal(offered[1]?.[0]?.format, own, `with ${set.join(' and ') || 'no variable'}`);
        assert.ok(offered[1]?.[0]?.description, 'the preselected item says it is git\'s default');
      }
    } finally {
      restore();
    }
    assert.deepEqual(taken[1], other, 'the control: git reads the variable');
  });

  /** The formats that the pickers mark as git's default, for a folder that gets no repository; '' for no mark. */
  const marked = async (): Promise<string[]> => {
    const marks: string[] = [];
    await withStubs({
      showOpenDialog: async () => [vscode.Uri.file(directory)],
      showQuickPick: async (items: Item[]) => {
        marks.push(items.find((item) => item.description)?.format ?? '');
        return marks.length === 1 ? items[0] : undefined;
      },
    }, () => vscode.commands.executeCommand('gongjubao.initRepository'));
    return marks;
  };

  it('preselects the object format of the global init.defaultObjectFormat', async () => {
    const hash = process.env.GIT_DEFAULT_HASH;
    delete process.env.GIT_DEFAULT_HASH;
    try {
      const [own] = await marked();
      const other = own === 'sha1' ? 'sha256' : 'sha1';
      gitIn(directory, 'config', '--global', 'init.defaultObjectFormat', other);
      assert.equal((await marked())[0], other);
    } finally {
      if (hash !== undefined) process.env.GIT_DEFAULT_HASH = hash;
      try { gitIn(directory, 'config', '--global', '--unset', 'init.defaultObjectFormat'); } catch { /* not set */ }
    }
  });

  it('writes nothing in a store that a variable names by its path, and preselects nothing then', async () => {
    const written: string[] = [];
    for (const name of ['GIT_REFERENCE_BACKEND', 'GIT_REF_STORAGE_FORMAT', 'GIT_OBJECT_STORAGE_FORMAT']) {
      const store = join(directory, name);
      const control = join(directory, `${name}-control`);
      for (const folder of [store, control]) mkdirSync(folder);
      try {
        process.env[name] = `files://${control}`;
        try { execFileSync('git', ['init', '-q', join(directory, `${name}-made`)], { stdio: 'ignore' }); } catch { /* this git refuses it */ }
        if (readdirSync(control).length > 0) written.push(name);
        process.env[name] = `files://${store}`;
        const marks = await marked();
        assert.deepEqual(readdirSync(store), [], `${name}: the folder of the user`);
        assert.deepEqual(marks, ['', ''], name);
      } finally {
        delete process.env[name];
      }
    }
    console.log(`IT-GIT-051 git init writes at the path of: ${written.join(', ') || 'none'}`);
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

  it('names the URL in the progress without its password', async () => {
    // Port 1 of this computer refuses the connection.
    const word = 'not-a-real-word';
    const titles: string[] = [];
    await withStubs({
      showInputBox: async () => `http://me:${word}@127.0.0.1:1/r.git`,
      showOpenDialog: async () => [vscode.Uri.file(directory)],
      showQuickPick: async () => undefined,
      showInformationMessage: async () => undefined,
      withProgress: async (options: vscode.ProgressOptions, task: (progress: unknown, token: unknown) => unknown) => {
        titles.push(options.title ?? '');
        return task({ report: () => undefined }, new vscode.CancellationTokenSource().token);
      },
    }, () => vscode.commands.executeCommand('gongjubao.cloneRepository'));
    assert.deepEqual(titles.filter((title) => title.includes('127.0.0.1')), ['Reading http://me:***@127.0.0.1:1/r.git']);
    assert.equal(titles.some((title) => title.includes(word)), false);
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

  it('asks for the folder when the address gives no new folder of a plain name', async () => {
    const parent = join(directory, 'clones');
    const remotes = join(directory, 'remotes');
    for (const each of [parent, remotes, join(parent, 'taken')]) mkdirSync(each);
    const seed = join(directory, 'seed');
    execFileSync('git', ['init', '-q', seed]);
    gitIn(seed, 'commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'one');
    const clone = async (url: string, typed: string | undefined) => {
      const boxes: Array<vscode.InputBoxOptions | undefined> = [];
      await withStubs({
        showInputBox: async (options?: vscode.InputBoxOptions) => { boxes.push(options); return boxes.length === 1 ? url : typed; },
        showOpenDialog: async () => [vscode.Uri.file(parent)],
        showQuickPick: async (items: Item[]) => items[0],
        showInformationMessage: async () => undefined,
        showErrorMessage: async () => undefined,
      }, () => vscode.commands.executeCommand('gongjubao.cloneRepository'));
      return boxes[1];
    };
    for (const name of ['.git', '.vscode', 'taken', '.github']) execFileSync('git', ['clone', '-q', '--bare', seed, join(remotes, `${name}.git`)]);

    for (const name of ['.git', '.vscode', 'taken']) {
      const asked = await clone(join(remotes, `${name}.git`), undefined);
      assert.ok(asked, `${name}: the folder is asked for`);
      assert.deepEqual(readdirSync(parent), ['taken'], `${name}: nothing is cloned without an answer`);
      assert.equal(asked.value, name === 'taken' ? 'taken' : '');
      for (const refused of ['', '.git', '.VSCode', 'taken', '../up', 'a/b']) assert.ok(await asked.validateInput?.(refused), refused);
      assert.equal(await asked.validateInput?.('fresh'), undefined);
    }
    // The command holds the rule too, whatever the box answered.
    await clone(join(remotes, '.git.git'), '.git');
    assert.deepEqual(readdirSync(parent), ['taken']);
    await clone(join(remotes, '.git.git'), 'fresh');
    assert.ok(existsSync(join(parent, 'fresh', '.git')));
    // The folder is looked at again directly before the clone: this one is made during the questions.
    execFileSync('git', ['clone', '-q', '--bare', seed, join(remotes, 'late.git')]);
    let refused = '';
    await withStubs({
      showInputBox: async () => join(remotes, 'late.git'),
      showOpenDialog: async () => [vscode.Uri.file(parent)],
      showQuickPick: async (items: Item[]) => { mkdirSync(join(parent, 'late'), { recursive: true }); return items[0]; },
      showInformationMessage: async () => undefined,
      showErrorMessage: async (text: string) => { refused = text; return undefined; },
    }, () => vscode.commands.executeCommand('gongjubao.cloneRepository'));
    assert.deepEqual(readdirSync(join(parent, 'late')), []);
    assert.match(refused, /^late is in .* already/);
    // A name with a dot in front is offered, and used when the person takes it.
    assert.equal((await clone(join(remotes, '.github.git'), '.github'))?.value, '.github');
    assert.ok(existsSync(join(parent, '.github', '.git')));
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
