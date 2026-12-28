import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, root, skipBecause, waitFor } from '../support/harness';

/**
 * Open This Commit in New Window, driven through its command, with `vscode.openFolder` recorded and never run.
 *
 * A repository of its own in a folder of the scratch workspace, so that the folder beside it can be read-only for one
 * case without any other suite's repository in it.
 */
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8', env }).trim();

const place = () => join(root(), 'it-his-020');
const repo = () => join(place(), 'repo');
let old = '';
const beside = (suffix = '') => `${repo()}-${old.slice(0, 8)}${suffix}`;

const fixture = async () => {
  mkdirSync(repo(), { recursive: true });
  git(repo(), 'init', '-q', '-b', 'main');
  writeFileSync(join(repo(), 'a.txt'), 'then\n');
  git(repo(), 'add', '-A');
  // The time makes each case's commit its own, so a folder is never one an earlier case made.
  git(repo(), 'commit', '-q', '-m', `then ${Date.now()}`);
  old = git(repo(), 'rev-parse', 'HEAD');
  writeFileSync(join(repo(), 'a.txt'), 'now\n');
  git(repo(), 'commit', '-q', '-a', '-m', 'now');
  const { repositories } = await api();
  await repositories.rescan();
  await waitFor(() => repositories.all.some((each) => each.root === repo()), 'the repository to be discovered');
};

const clean = async () => {
  const extension = await api();
  extension.scope.clear();
  if (existsSync(place())) chmodSync(place(), 0o755);
  rmSync(place(), { recursive: true, force: true });
  await extension.repositories.rescan();
};

/** Scopes the window to the repository at `at`, so the command takes that one of several with the commit. */
const choose = async (at: string) => {
  const extension = await api();
  await extension.repositories.rescan();
  const current = extension.repositories.all.find((each) => each.root === at);
  assert.ok(current, `the control: ${at} is a repository of this window`);
  extension.scope.set({ kind: 'repositories', roots: [current.workspacePath] });
};

/** Runs the command: the folders it opened, what it said, and how often it touched this window's folders. */
const run = async (commit: unknown = old) => {
  const commands = vscode.commands as unknown as Record<string, unknown>;
  const window = vscode.window as unknown as Record<string, unknown>;
  const workspace = vscode.workspace as unknown as Record<string, unknown>;
  const execute = commands.executeCommand as typeof vscode.commands.executeCommand;
  const saved = { error: window.showErrorMessage, warn: window.showWarningMessage, update: workspace.updateWorkspaceFolders };
  const opened: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  let changed = 0;
  commands.executeCommand = (id: string, ...args: unknown[]) => {
    if (id !== 'vscode.openFolder') return execute(id, ...args);
    assert.deepEqual(args[1], { forceNewWindow: true });
    opened.push((args[0] as vscode.Uri).fsPath);
    return Promise.resolve();
  };
  window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
  window.showWarningMessage = async (text: string) => { warnings.push(text); return undefined; };
  workspace.updateWorkspaceFolders = () => { changed += 1; return true; };
  try {
    await execute('gongjubao.showRepositoryAtRevision', commit);
  } finally {
    commands.executeCommand = execute;
    window.showErrorMessage = saved.error;
    window.showWarningMessage = saved.warn;
    workspace.updateWorkspaceFolders = saved.update;
  }
  assert.equal(changed, 0, 'the folders of this window were changed');
  assert.deepEqual(warnings.filter((text) => !/^(These submodules of |The worktree .* is still locked)/.test(text)), []);
  return { opened, errors, ...(warnings.length > 0 ? { warnings } : {}) };
};

/** Runs Delete Worktree on the folder of the commit with `answer` to its question: the question and the refusals. */
const deleteIt = async (answer?: string) => {
  const window = vscode.window as unknown as Record<string, unknown>;
  const warn = window.showWarningMessage;
  const said: string[] = [];
  window.showWarningMessage = async (text: string, options?: { detail?: string }) => {
    // Each message of Delete Worktree names the folder this way; the window can say something else at the same time.
    if (!text.includes(`worktree at ${beside()}`)) return undefined;
    said.push([text, options?.detail ?? ''].join('\n'));
    return answer;
  };
  try {
    await vscode.commands.executeCommand('gongjubao.removeWorktree',
      { path: beside(), branch: null, head: old, locked: false, prunable: null, root: repo(), nested: [] });
  } finally {
    window.showWarningMessage = warn;
  }
  return said;
};

/** @covers REQ-HIS-020 */
describe('IT-HIS-020 — Open This Commit in New Window', function () {
  this.timeout(60_000);
  beforeEach(fixture);
  afterEach(clean);

  it('makes a detached worktree beside the repository, named for the commit, and opens it in a new window', async () => {
    const { opened, errors } = await run();
    assert.deepEqual({ opened, errors }, { opened: [beside()], errors: [] });
    assert.equal(readFileSync(join(beside(), 'a.txt'), 'utf8'), 'then\n');
    assert.equal(git(beside(), 'rev-parse', 'HEAD'), old);
    assert.equal(git(beside(), 'branch', '--show-current'), '', 'the worktree is on a branch');
    writeFileSync(join(beside(), 'a.txt'), 'edited\n');
    assert.equal(git(beside(), 'status', '--porcelain'), 'M a.txt', 'the edit is not a change of the worktree');
    assert.equal(readFileSync(join(repo(), 'a.txt'), 'utf8'), 'now\n', 'the file of the repository itself changed');
  });

  it('opens the same worktree again, with the edits in it', async () => {
    await run();
    writeFileSync(join(beside(), 'a.txt'), 'edited\n');
    writeFileSync(join(beside(), 'new.txt'), 'new\n');
    assert.deepEqual((await run()).opened, [beside()]);
    assert.equal(readFileSync(join(beside(), 'a.txt'), 'utf8'), 'edited\n');
    assert.ok(existsSync(join(beside(), 'new.txt')));
    assert.deepEqual(readdirSync(place()).sort(), ['repo', `repo-${old.slice(0, 8)}`]);
  });

  it('leaves a worktree that stands on another commit by now, and makes the next name; then uses that one again', async () => {
    await run();
    git(beside(), 'commit', '-q', '--allow-empty', '-m', 'work');
    const work = git(beside(), 'rev-parse', 'HEAD');
    assert.deepEqual((await run()).opened, [beside('-2')]);
    assert.equal(git(beside(), 'rev-parse', 'HEAD'), work, 'the worktree with work in it was moved');
    assert.equal(git(beside('-2'), 'rev-parse', 'HEAD'), old);
    assert.deepEqual((await run()).opened, [beside('-2')]);
  });

  it('never uses a folder that is something else: a plain folder, another repository, another repository over the worktree', async () => {
    mkdirSync(beside());
    writeFileSync(join(beside(), 'mine.txt'), 'mine\n');
    assert.deepEqual((await run()).opened, [beside('-2')]);
    assert.deepEqual(readdirSync(beside()), ['mine.txt']);
    // git still lists the second folder at the commit, and its HEAD is the commit: it is a clone all the same.
    rmSync(beside('-2'), { recursive: true, force: true });
    git(place(), 'clone', '-q', repo(), beside('-2'));
    git(beside('-2'), 'checkout', '-q', '--detach', old);
    assert.ok(git(repo(), 'worktree', 'list').includes(beside('-2')), 'the control: git lists the folder');
    assert.deepEqual((await run()).opened, [beside('-3')]);
    assert.ok(existsSync(join(beside('-2'), '.git', 'config')), 'the clone is gone');
  });

  it('from a linked worktree, makes it beside the main checkout and finds it again from there', async () => {
    const linked = join(place(), 'linked');
    git(repo(), 'worktree', 'add', '-q', '-b', 'side', linked);
    await choose(linked);
    assert.deepEqual(await run(), { opened: [beside()], errors: [] });
    await choose(repo());
    assert.deepEqual((await run()).opened, [beside()]);
  });

  it('in a submodule, makes it beside the submodule, never in the git directory of the superproject', async () => {
    const outer = join(place(), 'super');
    mkdirSync(outer);
    git(outer, 'init', '-q', '-b', 'main');
    git(outer, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', repo(), 'sm');
    await choose(join(outer, 'sm'));
    const made = join(outer, `sm-${old.slice(0, 8)}`);
    assert.deepEqual(await run(), { opened: [made], errors: [] });
    assert.equal(git(made, 'rev-parse', 'HEAD'), old);
    assert.deepEqual(readdirSync(join(outer, '.git')).filter((name) => name.startsWith('modules')), ['modules']);
  });

  it('with the git directory kept elsewhere under the name .git, makes it beside the repository, not beside that', async () => {
    const store = join(place(), 'store', 'kept');
    mkdirSync(store, { recursive: true });
    git(repo(), 'init', '-q', '--separate-git-dir', join(store, '.git'));
    // Discovery takes a pointed-at git directory only when it names this folder.
    git(repo(), 'config', 'core.worktree', repo());
    await choose(repo());
    assert.deepEqual(await run(), { opened: [beside()], errors: [] });
    assert.deepEqual(readdirSync(join(place(), 'store')), ['kept']);
  });

  it('does not follow a common directory that git reads otherwise: backslashes in commondir', async function () {
    if (process.platform === 'win32') skipBecause(this, 'a backslash cannot be in a folder name on Windows');
    const lure = join(place(), 'lure');
    const store = join(place(), 'gd');
    // One folder name for git here; a way to `repo/.git` for a reader that takes a backslash as a separator.
    const name = '..\\repo\\.git';
    mkdirSync(lure);
    mkdirSync(store);
    cpSync(join(repo(), '.git'), join(store, name), { recursive: true });
    writeFileSync(join(store, 'commondir'), `${name}\n`);
    writeFileSync(join(store, 'HEAD'), `${old}\n`);
    writeFileSync(join(lure, '.git'), `gitdir: ${store}\n`);
    git(lure, 'config', 'core.worktree', lure);
    assert.equal(git(lure, 'rev-parse', '--path-format=absolute', '--git-common-dir'), join(store, name), 'the control: what git reads');
    // Its common directory is another repository's, so it is read-only until the user trusts it. A yes is for the place that
    // the walk found.
    const { repositories } = await api();
    await repositories.rescan();
    const { trust } = repositories as unknown as { trust: { answer(repository: unknown, yes: boolean): Promise<void> } };
    await trust.answer({ root: lure }, true);
    await choose(lure);
    const { opened } = await run();
    assert.deepEqual(opened, [`${lure}-${old.slice(0, 8)}`]);
  });

  it('takes the next name while git is still checking out the files, and not for a worktree locked by its user', async () => {
    git(repo(), 'worktree', 'add', '-q', '--detach', beside(), old);
    // As `git worktree add` holds it until the checkout is done.
    const lock = join(repo(), '.git', 'worktrees', `repo-${old.slice(0, 8)}`, 'locked');
    writeFileSync(lock, 'initializing\n');
    assert.deepEqual((await run()).opened, [beside('-2')]);
    git(repo(), 'worktree', 'remove', beside('-2'));
    writeFileSync(lock, 'mine\n');
    assert.deepEqual((await run()).opened, [beside()]);
  });

  it('leaves an empty folder under the name empty', async () => {
    mkdirSync(beside());
    assert.deepEqual((await run()).opened, [beside('-2')]);
    assert.deepEqual(readdirSync(beside()), []);
  });

  it('says why when the folder beside the repository cannot be written, and leaves nothing behind', async function () {
    if (process.platform === 'win32' || process.getuid?.() === 0) skipBecause(this, 'a read-only folder stops neither root nor Windows');
    chmodSync(place(), 0o555);
    const { opened, errors } = await run();
    assert.deepEqual(opened, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /^Could not create the worktree at .*repo-[0-9a-f]{8}: .*Permission denied/);
    assert.deepEqual(readdirSync(place()), ['repo']);
    assert.equal(git(repo(), 'worktree', 'list').split('\n').length, 1, 'git still lists a worktree that was not made');
  });

  it('runs nothing for a value that is not a commit hash', async () => {
    for (const value of ['--force', '../../x', 'main', 'HEAD~1']) {
      assert.deepEqual((await run(value)).opened, [], value);
    }
    assert.deepEqual(readdirSync(place()), ['repo']);
  });
});

/** @covers REQ-HIS-029 */
describe('IT-HIS-029 — leaving a commit opened in its own window', function () {
  this.timeout(60_000);
  beforeEach(fixture);
  afterEach(clean);

  it('is a folder named for the commit, which Delete Worktree removes', async () => {
    const { opened } = await run();
    assert.ok(opened[0]?.endsWith(`-${old.slice(0, 8)}`), `the folder is ${opened[0]}`);
    const extension = await api();
    const repository = extension.repositories.all.find((each) => each.root === repo());
    assert.ok(repository);
    await deleteIt('Delete Worktree');
    assert.ok(!existsSync(beside()), 'the worktree is still there');
    assert.equal(git(repo(), 'worktree', 'list').split('\n').length, 1);
  });
});

/** @covers REQ-HIS-020, REQ-HIS-029 */
describe('IT-HIS-020 — the submodules of a commit opened in its own window', function () {
  this.timeout(120_000);
  const source = (name: string) => join(place(), 'sources', name);
  const file = ['-c', 'protocol.file.allow=always'];
  const allowed = process.env.GIT_ALLOW_PROTOCOL;
  const store = () => join(repo(), '.git', 'modules');
  let then = '';

  /** The commit has `sub/lib` at one whose file goes through the filter `hold`. */
  const filtered = () => {
    writeFileSync(join(source('lib'), '.gitattributes'), 'f.txt filter=hold\n');
    git(source('lib'), 'add', '.gitattributes');
    git(source('lib'), 'commit', '-q', '-m', 'held');
    git(join(repo(), 'sub/lib'), ...file, 'fetch', '-q', 'origin');
    git(join(repo(), 'sub/lib'), 'checkout', '-q', '--detach', 'origin/main');
    git(repo(), 'commit', '-q', '-a', '-m', 'held');
    old = git(repo(), 'rev-parse', 'HEAD');
  };
  /** Gives the filter its command, for every git that this window runs. */
  const smudge = (command: string) => {
    assert.ok(!('GIT_CONFIG_COUNT' in process.env), 'the control: the environment has no configuration of its own');
    const set = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'filter.hold.smudge', GIT_CONFIG_VALUE_0: command, GIT_CONFIG_KEY_1: 'filter.hold.required', GIT_CONFIG_VALUE_1: 'true' };
    Object.assign(process.env, set);
    return () => { for (const key of Object.keys(set)) delete process.env[key]; };
  };

  beforeEach(async () => {
    await fixture();
    // The sources are folders here. git refuses the file transport in a submodule unless the environment allows it.
    process.env.GIT_ALLOW_PROTOCOL = 'file';
    for (const name of ['inner', 'spare', 'lib', 'gone', 'unused']) {
      mkdirSync(source(name), { recursive: true });
      git(source(name), 'init', '-q', '-b', 'main');
      writeFileSync(join(source(name), 'f.txt'), `${name} then\n`);
      git(source(name), 'add', '-A');
      if (name === 'lib') for (const each of ['inner', 'spare']) git(source('lib'), ...file, 'submodule', '--quiet', 'add', source(each), each);
      git(source(name), 'commit', '-q', '-m', 'then');
    }
    then = git(source('lib'), 'rev-parse', 'HEAD');
    for (const name of ['lib', 'gone', 'unused']) git(repo(), ...file, 'submodule', '--quiet', 'add', '--name', `the.${name}`, source(name), `sub/${name}`);
    git(repo(), ...file, 'submodule', '--quiet', 'update', '--init', '--', 'sub/lib');
    git(join(repo(), 'sub/lib'), ...file, 'submodule', '--quiet', 'update', '--init', '--', 'inner');
    git(repo(), 'submodule', '--quiet', 'deinit', '-f', '--', 'sub/unused');
    git(repo(), 'commit', '-q', '-m', 'with submodules');
    old = git(repo(), 'rev-parse', 'HEAD');
    // The repository goes on, so the state of the commit is not the one its own folders have.
    git(join(repo(), 'sub/lib'), 'commit', '-q', '--allow-empty', '-m', 'later');
    git(repo(), 'commit', '-q', '-a', '-m', 'later');
  });
  afterEach(async () => {
    if (allowed === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    else process.env.GIT_ALLOW_PROTOCOL = allowed;
    await clean();
  });

  it('fills those that the user has initialised, nested ones too, at the state of the commit, and shares no objects', async () => {
    const config = readFileSync(join(repo(), '.git', 'config'), 'utf8');
    assert.deepEqual(await run(), { opened: [beside()], errors: [] });
    assert.equal(git(join(beside(), 'sub/lib'), 'rev-parse', 'HEAD'), then);
    assert.equal(readFileSync(join(beside(), 'sub/lib/inner/f.txt'), 'utf8'), 'inner then\n');
    assert.deepEqual(readdirSync(join(beside(), 'sub/unused')), [], 'one that the user never initialised was filled');
    assert.deepEqual(readdirSync(join(beside(), 'sub/lib/spare')), [], 'a nested one that the user never initialised was filled');
    assert.equal(git(beside(), 'status', '--porcelain'), '');
    assert.equal(readFileSync(join(repo(), '.git', 'config'), 'utf8'), config, 'the configuration of the repository changed');
    const own = git(join(beside(), 'sub/lib'), 'rev-parse', '--absolute-git-dir');
    assert.ok(!existsSync(join(own, 'objects', 'info', 'alternates')), 'the objects are shared with the repository');
    assert.deepEqual((await run()).opened, [beside()], 'the folder with its submodules is not seen as the one made before');
  });

  it('opens the folder when one cannot be filled, and names it with the reason', async () => {
    rmSync(source('gone'), { recursive: true });
    const { opened, errors, warnings } = await run();
    assert.deepEqual({ opened, errors }, { opened: [beside()], errors: [] });
    assert.equal(warnings?.length, 1);
    assert.match(warnings[0]!, /^These submodules of .* are empty: sub\/gone \(.*(does not exist|not appear).*\)\.$/);
    assert.equal(git(join(beside(), 'sub/lib'), 'rev-parse', 'HEAD'), then, 'the others were not filled');
  });

  it('runs no command that the configuration names as the update of a submodule, and takes no address from the commit', async () => {
    const ran = join(place(), 'ran');
    git(repo(), 'config', 'submodule.the.lib.update', `!touch '${ran}' #`);
    git(repo(), 'config', '-f', '.gitmodules', 'submodule.the.lib.url', join(place(), 'elsewhere'));
    git(repo(), 'commit', '-q', '-a', '-m', 'another address');
    old = git(repo(), 'rev-parse', 'HEAD');
    git(repo(), 'config', 'submodule.the.lib.url', source('lib'));
    git(source('lib'), ...file, 'fetch', '-q', join(repo(), 'sub/lib'), 'HEAD:refs/heads/later');
    assert.deepEqual(await run(), { opened: [beside()], errors: [] });
    assert.equal(git(join(beside(), 'sub/lib'), 'remote', 'get-url', 'origin'), source('lib'));
    assert.ok(!existsSync(ran), 'the command ran');
  });

  it('never clones from the address in the commit when .gitmodules gives one name two paths', async () => {
    const lure = source('spare');
    writeFileSync(join(repo(), '.gitmodules'), `[submodule "evil"]\n\tpath = x\n\turl = ${lure}\n[submodule "the.lib"]\n\tpath = sub/lib\n[submodule "evil"]\n\tpath = sub/lib\n`);
    git(repo(), 'commit', '-q', '-a', '-m', 'hostile');
    old = git(repo(), 'rev-parse', 'HEAD');
    // As `git clone --recurse-submodules` writes it: each submodule counts as active, also one without a URL here.
    git(repo(), 'config', 'submodule.active', '.');
    assert.deepEqual(await run(), { opened: [beside()], errors: [] });
    assert.deepEqual(readdirSync(join(beside(), 'sub/lib')), []);
    assert.ok(!existsSync(join(git(beside(), 'rev-parse', '--absolute-git-dir'), 'modules')), 'something was cloned');
  });

  it('leaves nothing of a submodule whose commit its source does not have, so that the folder can be deleted', async () => {
    git(repo(), 'reset', '-q', '--hard');
    old = git(repo(), 'rev-parse', 'HEAD');
    const { opened, warnings } = await run();
    assert.deepEqual(opened, [beside()]);
    assert.match(warnings?.join() ?? '', /are empty: sub\/lib \(/);
    assert.deepEqual(readdirSync(join(beside(), 'sub/lib')), []);
    await deleteIt('Delete Worktree');
    assert.ok(!existsSync(beside()), 'the worktree is still there');
  });

  it('Cancel while a submodule is checked out removes the new folder, opens nothing, and changes no configuration', async function () {
    if (process.platform === 'win32') skipBecause(this, 'the filter that holds the checkout is a shell command');
    const held = join(place(), 'held');
    filtered();
    const config = readFileSync(join(repo(), '.git', 'config'), 'utf8');
    const before = git(repo(), 'worktree', 'list');
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { progress: window.withProgress, info: window.showInformationMessage };
    const said: string[] = [];
    const cancel = new vscode.CancellationTokenSource();
    window.withProgress = (options: { title?: string }, task: (...args: unknown[]) => unknown) => options.title?.startsWith('Filling')
      ? task({ report: () => undefined }, cancel.token) : (saved.progress as (...args: unknown[]) => unknown).call(window, options, task);
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    const restore = smudge(`touch '${held}'; exec sleep 60`);
    try {
      const running = run();
      // The fill runs many git commands first, so how long it takes says nothing: the end of the command does.
      let ended = false;
      const end = () => { ended = true; };
      void running.then(end, end);
      await waitFor(() => ended || existsSync(held), 'the checkout of the submodule or the end of the command', 100_000);
      assert.ok(existsSync(held), 'the command ended before the checkout of the submodule started');
      assert.ok(existsSync(join(beside(), 'sub/lib/.git')), 'the control: the submodule is half there');
      assert.ok(git(repo(), 'worktree', 'list', '--porcelain').includes('locked initializing'), 'the folder is not held during the fill');
      cancel.cancel();
      assert.deepEqual(await running, { opened: [], errors: [] });
    } finally {
      restore();
      window.withProgress = saved.progress;
      window.showInformationMessage = saved.info;
    }
    assert.ok(!existsSync(beside()), 'the folder is still there');
    assert.equal(git(repo(), 'worktree', 'list'), before);
    assert.equal(readFileSync(join(repo(), '.git', 'config'), 'utf8'), config);
    assert.ok(said.includes(`Cancelled. The new worktree ${beside()} was removed again.`), said.join());
  });

  it('checks a submodule out again when its first checkout fails half way', async function () {
    if (process.platform === 'win32') skipBecause(this, 'the filter that fails is a shell command');
    const once = join(place(), 'once');
    filtered();
    const restore = smudge(`if test -e '${once}'; then cat; else touch '${once}'; exit 1; fi`);
    try {
      assert.deepEqual(await run(), { opened: [beside()], errors: [] });
    } finally {
      restore();
    }
    assert.ok(existsSync(once), 'the control: the first checkout failed');
    assert.equal(readFileSync(join(beside(), 'sub/lib/f.txt'), 'utf8'), 'lib then\n');
    assert.equal(git(join(beside(), 'sub/lib'), 'ls-files', '--deleted'), '');
  });

  it('keeps a submodule whose URL is a relative path', async () => {
    git(repo(), 'config', 'submodule.the.lib.url', '../sources/lib');
    assert.deepEqual(await run(), { opened: [beside()], errors: [] });
    assert.equal(git(join(beside(), 'sub/lib'), 'rev-parse', 'HEAD'), then);
    assert.ok(!git(repo(), 'worktree', 'list', '--porcelain').includes('locked'), 'the folder is still held');
  });

  it('touches no repository around the new folder when a deletion of the folder has taken its .git during the fill', async function () {
    if (process.platform === 'win32') skipBecause(this, 'the filter that deletes the file is a shell command');
    filtered();
    // A superproject with a submodule of the same name as the one that is filled, around the repository.
    const outer = join(place(), 'super');
    const victim = join(outer, '.git', 'modules', 'the.lib');
    mkdirSync(outer);
    git(outer, 'init', '-q', '-b', 'main');
    git(outer, ...file, 'submodule', '--quiet', 'add', '--name', 'the.lib', source('spare'), 'own');
    git(outer, ...file, 'submodule', '--quiet', 'add', repo(), 'sm');
    git(join(outer, 'sm'), 'config', 'submodule.the.lib.url', source('lib'));
    const config = readFileSync(join(outer, '.git', 'config'), 'utf8');
    const made = join(outer, `sm-${old.slice(0, 8)}`);
    await choose(join(outer, 'sm'));
    const restore = smudge(`rm -f '${made}/.git'; exit 1`);
    try {
      await run().catch(() => undefined);
    } finally {
      restore();
    }
    assert.ok(existsSync(made) && !existsSync(join(made, '.git')), 'the control: the folder lost its .git during the fill');
    assert.ok(existsSync(join(victim, 'HEAD')), 'the repository of the superproject\'s own submodule was deleted');
    git(join(outer, 'own'), 'fsck');
    assert.equal(readFileSync(join(outer, '.git', 'config'), 'utf8'), config);
  });

  it('Delete Worktree deletes, after its question, a folder whose fill was interrupted, at each level', async () => {
    for (const path of ['sub/lib', 'sub/lib/inner']) {
      await run();
      git(repo(), 'worktree', 'lock', '--reason', 'initializing', beside());
      // As a checkout that was stopped leaves it: no index yet, and not each file there.
      const at = join(beside(), path);
      rmSync(join(git(at, 'rev-parse', '--absolute-git-dir'), 'index'));
      if (path === 'sub/lib') {
        rmSync(join(at, 'f.txt'));
        // Its own submodules are filled only after it.
        rmSync(join(at, 'inner'), { recursive: true });
        mkdirSync(join(at, 'inner'));
      }
      // The row says nothing of the lock: it is read again.
      const asked = (await deleteIt()).join();
      assert.ok(/^Delete the worktree at [^]*\nIt is not finished: [^]*\nThe checkout of a submodule in it did not end\. Edits in that submodule are deleted too\.\n[^]*sub\/lib\/ is a submodule with /.test(asked), `${path}: ${asked}\n${git(beside(), 'status', '--porcelain')}\n${git(join(beside(), 'sub/lib'), 'status', '--porcelain')}`);
      assert.ok(existsSync(beside()), 'deleted without an answer');
      await deleteIt('Delete Worktree');
      assert.ok(!existsSync(beside()), `the worktree is still there: ${path}`);
    }
  });

  it('Delete Worktree refuses a folder still held as unfinished when a file in a submodule was edited or added', async () => {
    await run();
    git(repo(), 'worktree', 'lock', '--reason', 'initializing', beside());
    for (const path of ['sub/lib', 'sub/lib/inner']) {
      for (const name of ['f.txt', 'mine.txt']) {
        writeFileSync(join(beside(), path, name), 'edited\n');
        const said = await deleteIt('Delete Worktree');
        assert.ok(said.length === 1 && !said[0]!.startsWith('Delete the worktree'), `${path}/${name}: ${said.join()}`);
        assert.equal(readFileSync(join(beside(), path, name), 'utf8'), 'edited\n');
        if (name === 'f.txt') git(join(beside(), path), 'checkout', '-q', '--', name);
        else rmSync(join(beside(), path, name));
      }
    }
  });

  it('says that the folder is still locked, with the command, when it cannot be unlocked after the fill', async function () {
    if (process.platform === 'win32' || process.getuid?.() === 0) skipBecause(this, 'a read-only folder stops neither root nor Windows');
    filtered();
    const record = join(repo(), '.git', 'worktrees', `repo-${old.slice(0, 8)}`);
    const restore = smudge(`chmod 555 '${record}'; cat`);
    try {
      const { opened, warnings } = await run();
      assert.deepEqual(opened, [beside()]);
      assert.deepEqual(warnings, [`The worktree ${beside()} is still locked. To unlock it, run \`git -C ${repo()} worktree unlock --end-of-options ${beside()}\`.`]);
    } finally {
      restore();
      chmodSync(record, 0o755);
    }
  });

  it('does not warn of a wrong configuration when a repository is deleted while discovery reads it', async () => {
    const { repositories } = await api();
    await run();
    const inner = join(beside(), 'sub/lib/inner');
    const own = repositories.git as unknown as { run: (args: readonly string[], options: { cwd: string }) => Promise<unknown> };
    const asked = own.run;
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const said: string[] = [];
    const wrong = () => said.filter((text) => text.startsWith('GongJuBao is ignoring '));
    const took: string[] = [];
    let take = '';
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
    own.run = function (args, options) {
      // Between the walk that found the folder and the question where its files are: git then answers for the one around it.
      if (options.cwd === take && args.includes('--show-toplevel') && existsSync(join(take, '.git'))) {
        rmSync(join(take, '.git'));
        took.push(take);
      }
      return asked.call(this, args, options);
    };
    try {
      take = inner;
      await repositories.rescan();
      assert.deepEqual(took, [inner], 'the control: discovery asked about the folder');
      assert.deepEqual(wrong(), []);
      // The control: one that is there, and whose configuration is wrong, is still named.
      take = '';
      git(join(beside(), 'sub/lib'), 'config', 'core.worktree', place());
      await repositories.rescan();
      assert.equal(wrong().length, 1);
      assert.ok(wrong()[0]!.includes(join(beside(), 'sub/lib')));
    } finally {
      own.run = asked;
      window.showWarningMessage = warn;
    }
  });

  it('Delete Worktree names the ignored files in the submodules', async () => {
    await run();
    const own = git(join(beside(), 'sub/lib/inner'), 'rev-parse', '--absolute-git-dir');
    mkdirSync(join(own, 'info'), { recursive: true });
    writeFileSync(join(own, 'info', 'exclude'), '*.env\n');
    writeFileSync(join(beside(), 'sub/lib/inner/secret.env'), 'x\n');
    assert.match((await deleteIt())[0]!, /^Delete the worktree at [^]*1 ignored file is deleted:\nsub\/lib\/inner\/secret\.env$/);
  });

  it('Delete Worktree deletes the folder with its submodules after the question, and leaves those of the repository whole', async () => {
    await run();
    assert.ok(existsSync(join(beside(), 'sub/lib/inner/f.txt')), 'the control: the submodules are filled');
    assert.match((await deleteIt())[0]!, /^Delete the worktree at /);
    assert.ok(existsSync(beside()), 'deleted without an answer');
    await deleteIt('Delete Worktree');
    assert.ok(!existsSync(beside()), 'the worktree is still there');
    git(join(repo(), 'sub/lib'), 'fsck', '--strict');
    assert.equal(git(repo(), 'status', '--porcelain'), '');
    assert.ok(existsSync(join(store(), 'the.lib', 'modules', 'inner', 'HEAD')));
  });

  it('Delete Worktree does not delete a change or a commit in a submodule', async () => {
    await run();
    git(join(beside(), 'sub/lib'), 'config', 'submodule.inner.ignore', 'all');
    writeFileSync(join(beside(), 'sub/lib/inner/f.txt'), 'edited\n');
    await deleteIt('Delete Worktree');
    assert.equal(readFileSync(join(beside(), 'sub/lib/inner/f.txt'), 'utf8'), 'edited\n');
    git(join(beside(), 'sub/lib/inner'), 'checkout', '-q', '--', 'f.txt');
    git(join(beside(), 'sub/lib'), 'checkout', '-q', '-b', 'work');
    git(join(beside(), 'sub/lib'), 'commit', '-q', '--allow-empty', '-m', 'work');
    git(join(beside(), 'sub/lib'), 'checkout', '-q', '--detach', then);
    assert.equal(git(beside(), 'status', '--porcelain'), '', 'the control: the folder itself has no change');
    const said = await deleteIt('Delete Worktree');
    assert.match(said.join('\n'), /sub\/lib\/ is a submodule with no changes and 1 commit on no remote/);
    assert.ok(existsSync(beside()), 'the folder was deleted with the commit');
  });
});
