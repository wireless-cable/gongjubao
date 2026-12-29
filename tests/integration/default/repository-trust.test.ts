import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { BranchManagement } from '../../../src/branches/manage';
import { readOnlyRefusal, UNTRUSTED_WINDOWS_REFUSAL } from '../../../src/core/git/invocation';
import { resolveAt } from '../../../src/core/repository/discovery';
import { askEither } from '../../../src/notify/question';
import { ApplyOperations } from '../../../src/apply/apply';
import { RewriteOperations } from '../../../src/rewrite/operations';
import { CommitRunner } from '../../../src/commit/execute';
import { nodeFileSystem } from '../../../src/repository/filesystem';
import { FolderTrust } from '../../../src/repository/folder-trust';
import type { RepositoryManager } from '../../../src/repository/manager';
import { api, git as gitHere, reset, root, skipBecause, waitFor, write } from '../support/harness';

/**
 * Add Repository of a folder outside the workspace.
 *
 * @covers REQ-ARC-041, REQ-GIT-002
 *
 * The configuration of the repository names a program that leaves a marker, and `git status` starts it. The control is the
 * same repository after the user trusts it: then the marker is there.
 */
describe('IT-ARC-041 — a repository outside the workspace is read only until the user trusts it', function () {
  this.timeout(60_000);

  let base = '';
  let outside = '';
  let marker = '';
  let repositories: RepositoryManager;
  let restore: () => void = () => undefined;
  let asked: string[] = [];
  let details: string[] = [];
  let offered: string[] = [];
  /** The button of each question, or of the next ones in order. */
  let answer: string | string[] | undefined;

  const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  const add = (folder: string) => vscode.commands.executeCommand('gongjubao.addRepository', folder);
  const listed = (folder: string): boolean => repositories.all.some((repository) => repository.root === folder);

  before(async function () {
    if (process.platform === 'win32') skipBecause(this, 'the planted program is a shell script');
    // The trusted repository at its pushed commit: Rebase asks its question about a published commit only there.
    await reset();
    repositories = (await api()).repositories as unknown as RepositoryManager;
    base = realpathSync(mkdtempSync(join(tmpdir(), 'gongjubao-outside-')));
    outside = join(base, 'outside');
    marker = join(base, 'ran');
    git(base, 'init', '-q', '-b', 'main', outside);
    writeFileSync(join(outside, 'a.txt'), 'a\n');
    git(outside, 'add', 'a.txt');
    git(outside, 'commit', '-q', '-m', 'one');
    git(outside, 'worktree', 'add', '-q', join(base, 'linked'));
    const program = join(base, 'monitor.sh');
    writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
    chmodSync(program, 0o755);
    git(outside, 'config', 'core.fsmonitor', program);
    writeFileSync(join(outside, 'a.txt'), 'changed\n');
    const window = vscode.window as unknown as Record<string, unknown>;
    const own = { showWarningMessage: window.showWarningMessage, showErrorMessage: window.showErrorMessage, showInformationMessage: window.showInformationMessage };
    const show = async (text: string, ...rest: unknown[]) => {
      asked.push(text);
      details.push((rest.find((each) => typeof each === 'object') as { detail?: string } | undefined)?.detail ?? '');
      offered.push(...rest.filter((each): each is string => typeof each === 'string'));
      return Array.isArray(answer) ? answer.shift() : answer;
    };
    for (const name of Object.keys(own)) window[name] = show;
    restore = () => { Object.assign(window, own); };
  });

  beforeEach(() => { asked = []; details = []; offered = []; answer = undefined; });

  after(async () => {
    for (const folder of repositories?.all.filter((each) => each.root.startsWith(base)) ?? []) {
      await vscode.commands.executeCommand('gongjubao.removeRepository', { root: folder.root });
    }
    restore();
    rmSync(base, { recursive: true, force: true });
  });

  it('trusts no folder that the workspace and the user say nothing about', async () => {
    const other = join(base, 'other');
    git(base, 'init', '-q', other);
    // Another spelling of the same git directory.
    writeFileSync(join(outside, '.git', 'worktrees', 'linked', 'commondir'), `${outside}/./.git\n`);
    for (const folder of [base, other, outside, join(outside, '.git'), join(base, 'linked'), join(base, 'not-there')]) assert.equal(repositories.git.trusts(folder), false, folder);
    assert.equal(repositories.git.trusts(root()), true);
    assert.equal((await repositories.git.run(['status', '--porcelain'], { cwd: join(base, 'linked') })).exitCode, 0);
    assert.equal(existsSync(marker), false);
    // The control: git by hand starts the program.
    execFileSync('git', ['status', '--porcelain'], { cwd: join(base, 'linked') });
    assert.equal(existsSync(marker), true);
    rmSync(marker);
  });

  it('gives the same decision in each order, and one answer changes no other one', async () => {
    const at = (folder: string) => resolveAt(nodeFileSystem, folder) as NonNullable<ReturnType<typeof resolveAt>>;
    const main = join(base, 'main');
    const opened = join(base, 'opened');
    git(base, 'init', '-q', '-b', 'main', main);
    git(main, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(main, 'worktree', 'add', '-q', '--detach', opened);
    for (const order of [[main, opened], [opened, main]]) {
      const kept = new Map<string, unknown>();
      const state = { get: (key: string, other: unknown) => kept.get(key) ?? other, update: async (key: string, value: unknown) => { kept.set(key, value); } } as unknown as vscode.Memento;
      const trust = new FolderTrust(state);
      for (const folder of order) {
        answer = folder === main ? 'Add as Read-Only' : 'Trust Repository';
        assert.equal(await trust.askToAdd(at(folder)), true);
      }
      for (const found of [[at(main), at(opened)], [at(opened), at(main)]]) {
        trust.found(found);
        assert.equal(trust.trusts(main), false, `${order.join()}: the main repository`);
        assert.equal(trust.trusts(opened), true, `${order.join()}: the worktree`);
      }
      // Kept for this machine only.
      const own = Object.getOwnPropertyDescriptor(vscode.env, 'remoteName');
      if (!own?.configurable) throw new Error('the API does not let a test answer for remoteName');
      Object.defineProperty(vscode.env, 'remoteName', { configurable: true, enumerable: true, get: () => 'ssh-remote' });
      try {
        assert.equal(new FolderTrust(state).trusts(opened), false);
      } finally {
        Object.defineProperty(vscode.env, 'remoteName', own);
      }
      assert.equal(new FolderTrust(state).trusts(opened), true);
    }
  });

  it('adds nothing on Cancel', async () => {
    await add(outside);
    assert.deepEqual(asked, [`Do you trust the repository ${outside}?`]);
    assert.match(details[0] ?? '', /The answer is for this folder and everything in it, and GongJuBao remembers it\./);
    assert.equal(listed(outside), false);
    assert.equal(existsSync(marker), false);
  });

  it('shows a read-only one, starts none of its programs and does not change it', async () => {
    answer = 'Add as Read-Only';
    await add(outside);
    await waitFor(() => repositories.atRoot(outside)?.state.status.entries.some((entry) => entry.path === 'a.txt') === true, 'the status of the added repository');
    const refused = await repositories.git.run(['add', '--', 'a.txt'], { cwd: outside, intent: 'mutate' });
    assert.equal(refused.stderr, readOnlyRefusal(outside));
    // Its linked worktree has the same configuration, under a folder that nobody was asked about.
    assert.equal((await repositories.git.run(['status', '--porcelain'], { cwd: join(base, 'linked') })).exitCode, 0);
    assert.equal(repositories.git.trusts(join(base, 'linked')), false);
    assert.equal(existsSync(marker), false);
    assert.equal(repositories.git.trusts(root()), true, 'the repository of the workspace stays trusted');
    asked = [];
    await repositories.rescan();
    assert.deepEqual(asked, [], 'the answer is kept');
  });

  it('says on its row that it is read-only', async () => {
    const { repositoriesView } = await api();
    const row = (folder: string) => repositoriesView.getTreeItem(repositories.atRoot(folder) as never).description;
    assert.match(String(row(outside)), /read-only/);
    assert.doesNotMatch(String(row(root())), /read-only/);
  });

  it('refuses a change without git, names the repository and offers to trust it', async () => {
    answer = 'Trust Repository…';
    const run = vscode.commands.executeCommand;
    const given: unknown[][] = [];
    (vscode.commands as unknown as Record<string, unknown>).executeCommand = async (...args: unknown[]) => { given.push(args); };
    try {
      await run.call(vscode.commands, 'gongjubao.addToGitignore', vscode.Uri.file(join(outside, 'a.txt')));
      await waitFor(() => given.length > 0, 'the button');
    } finally {
      (vscode.commands as unknown as Record<string, unknown>).executeCommand = run;
    }
    assert.deepEqual(asked, [`Add to .gitignore was not started. ${readOnlyRefusal(outside)}.`]);
    assert.deepEqual(offered, ['Trust Repository…']);
    assert.deepEqual(given, [['gongjubao.addRepository', outside]]);
    assert.equal(existsSync(join(outside, '.gitignore')), false);
  });

  /** The trust with answers of its own, for repositories that no walk of the window knows. */
  const trustWith = (answers: Record<string, boolean>) =>
    new FolderTrust({ get: () => answers, update: async (_key: string, value: Record<string, boolean>) => { answers = value; } } as unknown as vscode.Memento);

  it('decides again when a .git file or a link names another repository', () => {
    const [yes, other, tree, otherTree, link] = ['yes', 'not-yes', 'yes-tree', 'not-yes-tree', 'yes-link'].map((name) => join(base, name)) as [string, string, string, string, string];
    for (const [at, linked] of [[yes, tree], [other, otherTree]] as const) {
      git(base, 'init', '-q', '-b', 'main', at);
      git(at, 'commit', '-q', '--allow-empty', '-m', 'one');
      git(at, 'worktree', 'add', '-q', '--detach', linked);
    }
    symlinkSync(yes, link);
    const trust = trustWith({ [yes]: true });
    assert.deepEqual([yes, tree, link, other, otherTree].map((at) => trust.trusts(at)), [true, true, true, false, false]);
    writeFileSync(join(tree, '.git'), readFileSync(join(otherTree, '.git')));
    rmSync(link);
    symlinkSync(other, link);
    assert.deepEqual([yes, tree, link].map((at) => trust.trusts(at)), [true, false, false]);
  });

  it('keeps an earlier no in a folder that is opened since, says what is true for it, and offers the trust', async () => {
    const inside = join(root(), 'earlier-no');
    git(root(), 'init', '-q', inside);
    try {
      const trust = trustWith({ [inside]: false });
      assert.deepEqual([trust.trusts(root()), trust.trusts(inside)], [true, false]);
      assert.doesNotMatch(readOnlyRefusal(inside), /outside the workspace/);
      answer = 'Trust Repository';
      assert.equal(await trust.askToAdd(resolveAt(nodeFileSystem, inside)!), true);
      assert.equal(asked.length, 1);
      assert.doesNotMatch(details.join(), /outside the folders/);
      assert.equal(trust.trusts(inside), true);
    } finally {
      rmSync(inside, { recursive: true, force: true });
    }
  });

  it('refuses Commit Empty and Push in a read-only repository, before anything is asked', async () => {
    const repository = repositories.atRoot(outside)!;
    const head = git(outside, 'rev-parse', 'HEAD');
    const message = { committableMessage: 'empty', remember: async () => undefined, clear: async () => undefined, amendState: { enabled: false } };
    const runner = new CommitRunner({ git: repositories.git, all: [{ ...repository, state: { ...repository.state, status: { ...repository.state.status, entries: [] } } }], rescan: async () => undefined } as never, message as never, undefined as never);
    assert.equal(await runner.commit({ push: false, allowEmpty: true }), false);
    assert.deepEqual(asked.splice(0), [`Nothing was committed. ${readOnlyRefusal(outside)}.`]);
    assert.equal(git(outside, 'rev-parse', 'HEAD'), head);

    const window = vscode.window as unknown as Record<string, unknown>;
    const { showQuickPick, createQuickPick } = window;
    let reviews = 0;
    const review = () => { reviews += 1; throw new Error('a review was opened'); };
    Object.assign(window, { showQuickPick: review, createQuickPick: review });
    try {
      for (const run of [() => vscode.commands.executeCommand('gongjubao.push', repository), () => vscode.commands.executeCommand('gongjubao.forcePush', repository)]) {
        await Promise.resolve(run()).catch(() => undefined);
        assert.deepEqual([reviews, asked.splice(0)], [0, [`Push was not started. ${readOnlyRefusal(outside)}.`]]);
      }
    } finally {
      Object.assign(window, { showQuickPick, createQuickPick });
    }
  });

  it('refuses the actions of the Log before their questions, and a rebase of several when one is read-only', async () => {
    const found = repositories.atRoot(outside)!;
    // Drop Commits has reasons of its own for a protected branch and for a first commit.
    const readOnly = { ...found, state: { ...found.state, branch: 'topic' } };
    git(outside, 'commit', '-q', '--allow-empty', '-m', 'two');
    const head = git(outside, 'rev-parse', 'HEAD').trim();
    const rewrite = new RewriteOperations(repositories, { warn() {}, info() {}, error() {} } as unknown as vscode.LogOutputChannel);
    for (const run of [() => rewrite.undoCommit(head, readOnly), () => rewrite.dropCommits([head], readOnly)]) {
      await run();
      const said = asked.splice(0);
      assert.equal(said.length, 1);
      assert.ok(said[0]?.endsWith(` was not started. ${readOnlyRefusal(outside)}.`), said[0]);
    }
    assert.equal(git(outside, 'rev-parse', 'HEAD').trim(), head);
    git(outside, 'reset', '-q', '--soft', 'HEAD^');

    const apply = new ApplyOperations(repositories, undefined as never);
    const trusted = repositories.atRoot(root())!;
    await apply.rebase('HEAD', trusted);
    const [question] = asked.splice(0);
    assert.ok(question, 'the control: Rebase asked nothing for the trusted one');
    assert.doesNotMatch(question, /was not started/, 'the control: it is asked for the trusted one');
    await apply.rebase('HEAD', [trusted, readOnly]);
    assert.deepEqual(asked, [`Rebase Anyway was not started. ${readOnlyRefusal(outside)}.`]);
  });

  it('refuses an action before its question, and asks it in a trusted repository', async () => {
    const question = (at: string) => askEither(undefined, { message: 'Remove it?', buttons: ['Remove'], repository: { git: repositories.git, root: at } });
    answer = 'Remove';
    assert.equal(await question(root()), 'Remove');
    assert.deepEqual(asked.splice(0), ['Remove it?']);
    assert.equal(await question(outside), undefined);
    assert.deepEqual(asked, [`Remove was not started. ${readOnlyRefusal(outside)}.`]);
  });

  it('runs nothing in a folder that a repository lists as its worktree, before Delete Worktree', async () => {
    const victim = join(base, 'victim');
    git(base, 'clone', '-q', outside, victim);
    git(victim, 'config', 'core.fsmonitor', join(base, 'monitor.sh'));
    const record = join(outside, '.git', 'worktrees', 'victim');
    mkdirSync(record);
    for (const [name, text] of [['gitdir', join(victim, '.git')], ['commondir', '../..'], ['HEAD', git(outside, 'rev-parse', 'HEAD').trim()]]) writeFileSync(join(record, name as string), `${text}\n`);
    const management = new BranchManagement(repositories, { warn() {}, info() {}, error() {} } as unknown as vscode.LogOutputChannel, undefined as never);
    const repository = repositories.atRoot(outside);
    assert.ok(repository);
    try {
      const row = (await management.worktreesOf(repository)).find((each) => each.path === victim);
      assert.ok(row, 'git lists it');
      await management.removeWorktree(row, repository);
      assert.deepEqual(asked, [`Delete Worktree was not started. ${readOnlyRefusal(victim)}.`]);
      assert.equal(existsSync(marker), false);
      assert.ok(existsSync(join(victim, 'a.txt')));

      // Without its .git there is no repository to trust: git does not run there, and the message says why.
      rmSync(join(victim, '.git'), { recursive: true });
      asked = [];
      offered = [];
      const ran: string[] = [];
      const watch = repositories.git.observe(({ cwd }) => { ran.push(cwd); });
      await management.removeWorktree(row, repository);
      watch.dispose();
      assert.deepEqual(asked, [`The worktree at ${victim} was not deleted, because git could not read its changes: it has no .git that names a repository.`]);
      assert.deepEqual([offered, ran.includes(victim), existsSync(join(victim, 'a.txt'))], [[], false, true]);

      // With the rule of Windows, what its .git names is not looked at, also not to see that it names nothing.
      repositories.trust.onlyTrusted = true;
      writeFileSync(join(victim, '.git'), 'names nothing\n');
      asked = [];
      await management.removeWorktree(row, repository);
      // A refresh of the read-only repository meanwhile has a message of its own.
      assert.deepEqual(asked.filter((text) => text.includes(victim)), [`Delete Worktree was not started. ${readOnlyRefusal(victim)}.`]);
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      rmSync(record, { recursive: true });
    }
  });

  it('beside a trusted one: Commit names it, Fetch and Update Project leave it out with the reason', async () => {
    // `reset` waits until no repository of the window has a change.
    const clean = async () => { git(outside, 'reset', '-q', '--hard'); await reset(); };
    await clean();
    writeFileSync(join(outside, 'a.txt'), 'changed\n');
    const remote = join(base, 'remote.git');
    execFileSync('git', ['clone', '-q', '--bare', root(), remote]);
    gitHere('remote', 'add', 'trust', remote);
    git(outside, 'remote', 'add', 'origin', remote);
    git(outside, 'add', 'a.txt');
    write('mixed.txt', 'one\n');
    gitHere('add', 'mixed.txt');
    const heads = () => [gitHere('rev-parse', 'HEAD'), git(outside, 'rev-parse', 'HEAD')];
    const before = heads();
    try {
      await repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.openCommitMessage');
      const editor = vscode.window.activeTextEditor;
      assert.ok(editor);
      await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), 'mixed'));
      await editor.document.save();
      asked = [];
      await vscode.commands.executeCommand('gongjubao.commit');
      assert.deepEqual(asked, [`Nothing was committed. ${readOnlyRefusal(outside)}.`]);
      assert.deepEqual(heads(), before);

      const label = repositories.atRoot(outside)?.identity.label;
      asked = [];
      for (const command of ['fetchAllRemotes', 'fetch']) await vscode.commands.executeCommand(`gongjubao.${command}`);
      assert.deepEqual(asked, [`${label} was not fetched. ${readOnlyRefusal(outside)}.`], 'said once, and no error');
      assert.ok(gitHere('branch', '-r').includes('trust/'), 'the trusted one is fetched');
      assert.equal(git(outside, 'branch', '-r').trim(), '');

      const results = await vscode.commands.executeCommand<{ root: string; skipped?: { pattern: string }; error?: string }[]>('gongjubao.updateProject');
      const own = results.find((each) => each.root === outside);
      assert.equal(own?.error, undefined);
      assert.match(JSON.stringify(own?.skipped), /skipped: the repository is read-only/);
      assert.equal(results.length, repositories.all.length);
      assert.equal(existsSync(marker), false);
    } finally {
      git(outside, 'remote', 'remove', 'origin');
      gitHere('remote', 'remove', 'trust');
      await vscode.commands.executeCommand('gongjubao.openCommitMessage');
      const editor = vscode.window.activeTextEditor;
      if (editor) await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), ''));
      // The test saved it; closed without a save, the next one would find it in the file.
      await editor?.document.save();
      await clean();
    }
  });

  it('asks again on Add Repository, and runs git there as elsewhere once the user trusts it', async () => {
    await vscode.commands.executeCommand('gongjubao.graph.focus');
    const drawn: string[][] = [];
    const watch = repositories.git.observe(({ cwd, args }) => { if (cwd === outside && args.includes('log')) drawn.push([...args]); });
    answer = 'Trust Repository';
    await add(outside);
    assert.equal(asked.length, 1);
    await waitFor(() => drawn.some((args) => args.includes('--decorate=full') && !args.includes('core.fsmonitor=')), 'the Log to read the repository again');
    watch.dispose();
    await waitFor(() => existsSync(marker), 'git status with the configuration of the repository');
    assert.equal((await repositories.git.run(['add', '--', 'a.txt'], { cwd: outside, intent: 'mutate' })).exitCode, 0);
    assert.equal(repositories.git.trusts(join(base, 'linked')), true);
    asked = [];
    await add(outside);
    assert.deepEqual(asked, [], 'one yes for the path');
  });

  it('asks nothing for a linked worktree of the workspace\'s repository, nor for a link to a workspace folder', async () => {
    const worktree = join(base, 'own-worktree');
    const link = join(base, 'link');
    git(root(), 'worktree', 'add', '-q', '--detach', worktree);
    symlinkSync(root(), link);
    try {
      for (const folder of [worktree, link]) {
        await add(folder);
        assert.equal(repositories.git.trusts(folder), true, folder);
      }
      assert.deepEqual(asked, []);
      assert.equal(listed(worktree), true);
    } finally {
      for (const folder of [worktree, link]) await vscode.commands.executeCommand('gongjubao.removeRepository', { root: folder });
      rmSync(link);
      git(root(), 'worktree', 'remove', '--force', worktree);
    }
  });

  it('with the rule of Windows: runs no git and shows nothing until the user trusts it, and offers only that', async () => {
    const at = join(base, 'left-alone');
    const linked = join(base, 'left-alone-linked');
    git(base, 'init', '-q', '-b', 'main', at);
    git(at, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(at, 'worktree', 'add', '-q', '--detach', linked);
    // A marker of its own: the user trusted the other repository, and its program runs on each refresh.
    const marked = join(base, 'left-alone-ran');
    const program = join(base, 'left-alone.sh');
    writeFileSync(program, `#!/bin/sh\ntouch '${marked}'\nexit 1\n`);
    chmodSync(program, 0o755);
    git(at, 'config', 'core.fsmonitor', program);
    const ran: string[] = [];
    const watch = repositories.git.observe(({ cwd, args }) => { if (cwd === at || cwd === linked) ran.push(args.join(' ')); });
    const text = `GongJuBao does not run git in ${at}, because it is not trusted.`;
    const { repositoriesView } = await api();
    repositories.trust.onlyTrusted = true;
    try {
      await add(at);
      assert.deepEqual(offered, ['Trust Repository'], 'and Cancel, which a dialog has itself');
      assert.match(details[0] ?? '', /GongJuBao does not read it until you trust it\./);
      await repositories.rescan();
      assert.deepEqual([...repositories.withheld], [], 'Cancel adds nothing');

      // Added in an earlier version, which did not ask.
      asked = [];
      offered = [];
      await repositories.add(at);
      assert.deepEqual([...repositories.withheld], [at]);
      assert.equal(listed(at), false);
      assert.equal(listed(root()), true, 'the repository of the workspace stays');
      assert.equal(asked.length, 1);
      assert.ok(asked[0]?.startsWith(text), asked[0]);
      assert.deepEqual(offered, ['Trust Repository', 'Remove Repository', 'Cancel']);
      assert.ok((repositoriesView as unknown as { message(): string }).message().startsWith(text));
      for (const cwd of [at, linked]) {
        assert.equal((await repositories.git.run(['status', '--porcelain'], { cwd })).stderr, UNTRUSTED_WINDOWS_REFUSAL);
      }
      assert.deepEqual(ran, [], 'git did not start');
      assert.equal(existsSync(marked), false);
      // A folder in no repository, as a read of the user's own configuration uses it.
      assert.equal((await repositories.git.run(['config', '--list', '--name-only'], { cwd: base })).exitCode, 0);
      mkdirSync(join(base, 'bare'));
      git(base, 'init', '-q', '--bare', join(base, 'bare'));
      assert.equal((await repositories.git.run(['config', '--list'], { cwd: join(base, 'bare', 'refs') })).stderr, UNTRUSTED_WINDOWS_REFUSAL);

      // The control: the same repository on another system.
      repositories.trust.onlyTrusted = false;
      await repositories.rescan();
      assert.equal(listed(at), true);
      assert.ok(ran.length > 0, 'git runs');
      assert.equal(existsSync(marked), false, 'without its programs');

      repositories.trust.onlyTrusted = true;
      await repositories.rescan();
      assert.equal(listed(at), false);
      answer = 'Trust Repository';
      await add(at);
      await waitFor(() => listed(at) && repositories.withheld.length === 0, 'the trusted repository');
      await waitFor(() => existsSync(marked), 'git status with the configuration of the repository');
      // Its worktree has its trust: the text of the .git file names the git directory of the trusted repository.
      assert.equal((await repositories.git.run(['status', '--porcelain'], { cwd: linked })).exitCode, 0);
      writeFileSync(join(linked, '.git'), `gitdir: ${at}/.git/../../elsewhere\n`);
      assert.equal(repositories.trust.files.withholds?.(linked, { name: '.git', isDirectory: false, isFile: true, isSymbolicLink: false }), true);
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      watch.dispose();
      await vscode.commands.executeCommand('gongjubao.removeRepository', { root: at });
    }
  });

  it('with the rule of Windows: says why the views are empty when the last trusted repository goes, and removes one that has no row', async () => {
    const at = join(base, 'no-row');
    git(base, 'init', '-q', at);
    const { offered: said } = repositories.trust as unknown as { offered: Set<string> };
    const notices: (string | undefined)[] = [];
    const watch = repositories.onDidChangeWithheld(() => { notices.push(repositories.withheldNotice()?.button); });
    const shown = repositories.all.map((repository) => repository.root);
    repositories.trust.onlyTrusted = true;
    try {
      await repositories.add(at);
      assert.deepEqual([...repositories.withheld], [at]);
      assert.deepEqual(notices, [undefined], 'another repository is there');
      for (const each of shown) await repositories.setEnabled(each, false);
      assert.equal(repositories.all.length, 0);
      assert.deepEqual(notices, [undefined, 'Trust Repository…']);
      for (const each of shown) await repositories.setEnabled(each, true);
      assert.deepEqual(notices, [undefined, 'Trust Repository…', undefined]);

      // The next window.
      said.delete(at);
      answer = 'Remove Repository';
      await repositories.rescan();
      await waitFor(() => repositories.withheld.length === 0, 'the removed repository');
      asked = [];
      said.delete(at);
      await repositories.rescan();
      assert.deepEqual([asked, [...repositories.withheld]], [[], []], 'the next window says nothing');
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      watch.dispose();
      for (const each of shown) await repositories.setEnabled(each, true);
      await repositories.setEnabled(at, false);
    }
  });

  it('with the rule of Windows: takes the path of a worktree as the workspace names it, and gives no other folder trust', async () => {
    const store = join(base, 'spelled');
    const drive = join(base, 'drive');
    const linked = join(base, 'spelled-linked');
    git(base, 'init', '-q', '-b', 'main', store);
    git(store, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(store, 'worktree', 'add', '-q', '--detach', linked);
    const inner = join(store, 'inner');
    git(store, 'init', '-q', '-b', 'main', inner);
    symlinkSync(store, drive);
    symlinkSync(store, join(base, 'other-drive'));
    const kept: Record<string, unknown> = { 'gongjubao.repositoryTrust': { [inner]: false } };
    const trust = new FolderTrust({ get: (key: string, other: unknown) => kept[key] ?? other } as unknown as vscode.Memento);
    trust.onlyTrusted = true;
    const own = Object.getOwnPropertyDescriptor(vscode.workspace, 'workspaceFolders');
    if (!own?.configurable) throw new Error('the API does not let a test answer for workspaceFolders');
    Object.defineProperty(vscode.workspace, 'workspaceFolders', { configurable: true, enumerable: true, get: () => [{ uri: vscode.Uri.file(drive), name: 'drive', index: 0 }] });
    const names = (path: string) => {
      writeFileSync(join(linked, '.git'), `gitdir: ${path}\n`);
      trust.found([]);
      return { withheld: resolveAt(trust.files, linked)?.withheld === true, trusted: trust.trusts(linked) };
    };
    try {
      assert.deepEqual(names(join(store, '.git', 'worktrees', 'spelled-linked')), { withheld: false, trusted: true });
      assert.deepEqual(names(join(drive, '.git', 'worktrees', 'spelled-linked')), { withheld: false, trusted: true });
      // Another link to the folder, a folder in it that the user said no for, and a folder beside it.
      for (const path of [join(base, 'other-drive', '.git', 'worktrees', 'spelled-linked'), join(drive, 'inner', '.git'), `${drive}/../outside/.git`]) {
        assert.deepEqual(names(path), { withheld: true, trusted: false }, path);
      }
    } finally {
      Object.defineProperty(vscode.workspace, 'workspaceFolders', own);
    }
  });

  it('with the rule of Windows: Initialize Repository asks for the trust of each folder that git takes for a repository', async function () {
    if (process.getuid?.() === 0) skipBecause(this, 'root lists each folder');
    const window = vscode.window as unknown as Record<string, unknown>;
    const { showOpenDialog, showQuickPick } = window;
    // `.GIT` is the same name on Windows. The names in the other folder cannot be listed.
    const upper = join(base, 'upper');
    mkdirSync(join(upper, '.GIT'), { recursive: true });
    const closed = join(base, 'closed');
    git(base, 'init', '-q', closed);
    chmodSync(closed, 0o300);
    let folder = '';
    let picks = 0;
    window.showOpenDialog = async () => [vscode.Uri.file(folder)];
    window.showQuickPick = async () => { picks += 1; return undefined; };
    repositories.trust.onlyTrusted = true;
    try {
      for (folder of [upper, closed]) {
        asked = [];
        await vscode.commands.executeCommand('gongjubao.initRepository');
        assert.equal(asked.length, 1, folder);
        assert.ok(asked[0]?.startsWith('Initialize Repository was not started.'), asked[0]);
      }
      assert.equal(picks, 0);
      // The control: a folder in no repository.
      folder = join(base, 'fresh');
      mkdirSync(folder);
      await vscode.commands.executeCommand('gongjubao.initRepository');
      assert.equal(picks, 1);
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      Object.assign(window, { showOpenDialog, showQuickPick });
      chmodSync(closed, 0o700);
    }
  });

  it('with the rule of Windows: takes the answer for a repository without a working tree, and for one whose folder cannot be listed', async function () {
    if (process.getuid?.() === 0) skipBecause(this, 'root lists each folder');
    const bare = join(base, 'no-tree');
    const closed = join(base, 'not-listed');
    git(base, 'init', '-q', '--bare', bare);
    git(base, 'init', '-q', closed);
    chmodSync(closed, 0o300);
    repositories.trust.onlyTrusted = true;
    answer = 'Trust Repository';
    try {
      for (const at of [bare, closed]) {
        asked = [];
        assert.equal(repositories.git.trusts(at), false, at);
        await add(at);
        assert.deepEqual(asked, [`Do you trust the repository ${at}?`]);
        assert.equal(repositories.git.trusts(at), true, at);
        assert.equal(repositories.trust.withheldFrom(at), null);
      }
      // The control: a folder that is no repository.
      asked = [];
      await add(base);
      assert.deepEqual(asked, [`${base} is not a Git repository — it has no readable .git.`]);
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      chmodSync(closed, 0o700);
    }
  });

  it('keeps a folder of the workspace read-only while its .git leads to another repository, and asks nothing when git keeps the folder', async () => {
    const victim = join(base, 'lured', 'to');
    const tree = join(base, 'lured', 'tree');
    git(base, 'init', '-q', '-b', 'main', victim);
    git(victim, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(victim, 'worktree', 'add', '-q', '--detach', tree);
    // The path of a submodule's git directory, by a link that came with the folder.
    mkdirSync(join(base, 'lured', 'modules'));
    symlinkSync(join(victim, '.git'), join(base, 'lured', 'modules', 'x'));
    const lures: Record<string, (folder: string) => void> = {
      'lure-link': (folder) => symlinkSync(join(victim, '.git'), join(folder, '.git')),
      'lure-file': (folder) => writeFileSync(join(folder, '.git'), `gitdir: ${victim}/.git\n`),
      'lure-tree': (folder) => writeFileSync(join(folder, '.git'), readFileSync(join(tree, '.git'))),
      'lure-module': (folder) => writeFileSync(join(folder, '.git'), `gitdir: ${base}/lured/modules/x\n`),
      'lure-common': (folder) => {
        mkdirSync(join(folder, '.git'));
        writeFileSync(join(folder, '.git', 'HEAD'), 'ref: refs/heads/main\n');
        writeFileSync(join(folder, '.git', 'commondir'), `${victim}/.git\n`);
        writeFileSync(join(folder, '.git', 'gitdir'), `${folder}/.git\n`);
      },
      // As text, this is the folder's own git directory. git follows the link before the `..`.
      'lure-inner': (folder) => {
        git(base, 'init', '-q', '-b', 'main', folder);
        symlinkSync(join(victim, '.git', 'refs'), join(folder, '.git', 'l'));
        writeFileSync(join(folder, '.git', 'commondir'), 'l/..\n');
      },
      // git takes the space at the end as a part of the name.
      'lure-ending': (folder) => {
        git(base, 'init', '-q', '-b', 'main', folder);
        symlinkSync('.', join(folder, '.git', 'l'));
        symlinkSync(join(victim, '.git'), join(folder, '.git', 'l '));
        writeFileSync(join(folder, '.git', 'commondir'), 'l \n');
      },
      'lure-refs': (folder) => {
        git(base, 'init', '-q', '-b', 'main', folder);
        for (const name of ['refs', 'objects']) {
          rmSync(join(folder, '.git', name), { recursive: true });
          symlinkSync(join(victim, '.git', name), join(folder, '.git', name));
        }
      },
    };
    const place: Record<string, string> = { 'lure-tree': `${victim}/.git/worktrees/tree of the repository ${victim}/.git`, 'lure-refs': `${victim}/.git/objects, ${victim}/.git/refs` };
    const honest = ['own-tree', 'own-relative-tree', 'own-module', 'own-plain', 'own-new-module'].map((name) => join(root(), name));
    const folders = Object.keys(lures).map((name) => join(root(), name));
    const head = git(victim, 'rev-parse', 'main');
    try {
      for (const [name, plant] of Object.entries(lures)) {
        mkdirSync(join(root(), name));
        plant(join(root(), name));
        writeFileSync(join(root(), name, 'a.txt'), 'a\n');
      }
      const [ownTree, relative, module, plain, unfinished] = honest as [string, string, string, string, string];
      git(root(), 'worktree', 'add', '-q', '--detach', ownTree);
      git(root(), '-c', 'worktree.useRelativePaths=true', 'worktree', 'add', '-q', '--detach', relative);
      git(base, 'init', '-q', '-b', 'main', plain);
      // As `git submodule add` leaves it, without a change to the index of the workspace's repository.
      mkdirSync(join(root(), '.git', 'modules'), { recursive: true });
      git(base, 'clone', '-q', '--separate-git-dir', join(root(), '.git', 'modules', 'own-module'), victim, module);
      git(base, '--git-dir', join(root(), '.git', 'modules', 'own-module'), 'config', 'core.worktree', '../../../own-module');
      // While git still makes one, its git directory does not name the folder.
      git(base, 'clone', '-q', '--separate-git-dir', join(root(), '.git', 'modules', 'own-new-module'), victim, unfinished);
      await repositories.rescan();

      assert.deepEqual(folders.map((folder) => [folder, listed(folder), repositories.git.trusts(folder)]), folders.map((folder) => [folder, true, false]));
      for (const folder of folders) {
        const refused = await repositories.git.run(['commit', '--allow-empty', '-m', 'x'], { cwd: folder, intent: 'mutate' });
        assert.equal(refused.stderr, readOnlyRefusal(folder));
      }
      assert.equal(git(victim, 'rev-parse', 'main'), head);
      for (const folder of honest) {
        assert.equal(listed(folder), true, folder);
        assert.equal(repositories.git.trusts(folder), true, folder);
      }
      // One message for all, once.
      const together = `GongJuBao shows ${folders.length} repositories of this workspace and does not change them. The .git of each leads to another place, and nothing there says that it belongs to the folder.`;
      await waitFor(() => asked.length > 0, 'the message');
      await repositories.rescan();
      assert.deepEqual(asked, [together]);
      // The repository that it leads to, and a worktree of that one, get no trust from it.
      assert.deepEqual([victim, tree].map((folder) => repositories.git.trusts(folder)), [false, false]);

      // The user trusts one: that one only.
      const [link, ...others] = folders as [string, ...string[]];
      asked = [];
      details = [];
      answer = 'Trust Repository';
      await add(link);
      assert.deepEqual(asked, [`Do you trust the repository ${link}?`]);
      assert.match(details[0] ?? '', /Its \.git leads to .*lured\/to\/\.git, and nothing there says that it belongs to this folder\./);
      assert.doesNotMatch(details[0] ?? '', /outside the folders/);
      assert.equal(repositories.git.trusts(link), true);
      assert.deepEqual(others.map((folder) => repositories.git.trusts(folder)), others.map(() => false));

      // The yes is for the place that the question named.
      rmSync(join(link, '.git'));
      symlinkSync(join(tree, '..', 'next', '.git'), join(link, '.git'));
      git(base, 'init', '-q', '-b', 'main', join(base, 'lured', 'next'));
      asked = [];
      answer = undefined;
      await repositories.rescan();
      assert.equal(repositories.git.trusts(link), false, 'its .git leads to another place now');
      await waitFor(() => asked.length > 0, 'the question');
      rmSync(join(link, '.git'));
      symlinkSync(join(victim, '.git'), join(link, '.git'));
      await repositories.rescan();
      assert.equal(repositories.git.trusts(link), true, 'the place of the yes');

      // With the rule of Windows no git runs there.
      const [file] = others as [string];
      repositories.trust.onlyTrusted = true;
      await repositories.rescan();
      assert.equal(listed(file), false);
      assert.ok(repositories.withheld.includes(file), repositories.withheld.join());
      assert.equal(listed(link), true);
      assert.equal(listed(honest[0]!), true);
      repositories.trust.onlyTrusted = false;

      // Corrected: the folder's own repository, without a question.
      asked = [];
      rmSync(join(file, '.git'));
      git(base, 'init', '-q', '-b', 'main', file);
      await repositories.rescan();
      assert.equal(repositories.git.trusts(file), true);
      assert.deepEqual(asked, []);

      // One answer for all the others, which the question names.
      const rest = others.slice(1);
      (repositories.trust as unknown as { offered: Set<string> }).offered.clear();
      details = [];
      answer = ['Trust Repositories…', 'Trust Repositories'];
      await repositories.rescan();
      await waitFor(() => rest.every((folder) => repositories.git.trusts(folder)), 'the trust of each');
      assert.deepEqual(asked, [together.replace(String(folders.length), String(rest.length)), `Do you trust these ${rest.length} repositories?`]);
      for (const folder of rest) {
        const name = folder.slice(root().length + 1);
        assert.ok(details[1]?.split('\n').includes(`${folder} → ${place[name] ?? `${victim}/.git`}`), `${name}: ${details[1]}`);
      }
      assert.deepEqual([victim, tree].map((folder) => repositories.git.trusts(folder)), [false, false]);
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      answer = undefined;
      for (const folder of [...folders, ...honest]) rmSync(folder, { recursive: true, force: true });
      rmSync(join(root(), '.git', 'modules'), { recursive: true, force: true });
      git(root(), 'worktree', 'prune');
      await repositories.rescan();
    }
  });

  it('takes the trust back by itself when the .git file of an open folder is overwritten with another place', async () => {
    const [first, second] = ['one', 'two'].map((name) => join(base, 'moved', name)) as [string, string];
    const folder = join(root(), 'moved-git');
    for (const each of [first, second]) {
      git(base, 'init', '-q', '-b', 'main', each);
      git(each, 'commit', '-q', '--allow-empty', '-m', 'one');
    }
    try {
      mkdirSync(folder);
      writeFileSync(join(folder, '.git'), `gitdir: ${first}/.git\n`);
      await repositories.rescan();
      answer = 'Trust Repository';
      await add(folder);
      answer = undefined;
      assert.equal(repositories.git.trusts(folder), true, 'the control: the yes for the first place');
      writeFileSync(join(folder, '.git'), `gitdir: ${second}/.git\n`);
      await waitFor(() => !repositories.git.trusts(folder), 'the end of the trust');
      assert.equal(listed(folder), true);
      const refused = await repositories.git.run(['commit', '--allow-empty', '-m', 'x'], { cwd: folder, intent: 'mutate' });
      assert.equal(refused.stderr, readOnlyRefusal(folder));
      assert.equal(git(second, 'rev-list', '--count', 'main').trim(), '1');
    } finally {
      answer = undefined;
      rmSync(folder, { recursive: true, force: true });
      await repositories.rescan();
    }
  });

  it('trusts no folder whose commondir is larger than the extension reads', async () => {
    const victim = join(base, 'large-to');
    const lure = join(root(), 'lure-large');
    for (const folder of [victim, lure]) git(base, 'init', '-q', '-b', 'main', folder);
    try {
      await repositories.rescan();
      assert.equal(repositories.git.trusts(lure), true, 'the control');
      writeFileSync(join(lure, '.git', 'commondir'), `${victim}/.git${'\n'.repeat(33 * 1024 * 1024)}`);
      await repositories.rescan();
      assert.equal(repositories.git.trusts(lure), false);
    } finally {
      rmSync(lure, { recursive: true, force: true });
      await repositories.rescan();
    }
  });

  it('says where the .git leads before it takes a yes for a folder that no walk has seen, and shows hidden characters as codes', async () => {
    const victim = join(base, 'unseen-to');
    git(base, 'init', '-q', '-b', 'main', victim);
    const place = `Its .git leads to ${victim}/.git, and nothing there says that it belongs to this folder.`;
    const plant = (name: string) => {
      const at = join(base, name);
      mkdirSync(at);
      symlinkSync(join(victim, '.git'), join(at, '.git'));
      return at;
    };
    const first = plant('unseen\u202e');
    const second = plant('unseen-windows');
    try {
      answer = 'Trust Repository';
      await add(first);
      assert.deepEqual(asked, [`Do you trust the repository ${base}/unseen⟨U+202E⟩?`]);
      assert.ok(details[0]?.includes(place), details[0]);
      assert.equal(repositories.git.trusts(first), true);

      // With the rule of Windows nothing there is read before a yes, so the first yes does not count for that place.
      asked = [];
      answer = ['Trust Repository'];
      repositories.trust.onlyTrusted = true;
      await add(second);
      // Two walks at once: git can be refused in one after the other found the place.
      await Promise.all([repositories.rescan(), repositories.rescan()]);
      repositories.trust.belongs(second, null);
      await repositories.rescan();
      await waitFor(() => asked.length === 2, 'the second question');
      assert.ok(asked[1]?.includes(place), asked[1]);
      assert.equal(listed(second), false, 'not in the list');
      assert.equal(repositories.git.trusts(second), false, 'not trusted');
      asked = [];
      details = [];
      answer = 'Trust Repository';
      await add(second);
      assert.ok(details[0]?.includes(place), details[0]);
      await waitFor(() => listed(second), 'the trusted repository');
      assert.equal(repositories.git.trusts(second), true);
      assert.equal(asked.length, 1);
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      for (const folder of [first, second]) await vscode.commands.executeCommand('gongjubao.removeRepository', { root: folder });
    }
  });

  it('shows two folders as different names in the question when only a character that is not drawn differs', async () => {
    const heart = '\u2764';
    const names = [heart, `${heart}\ufe0f`, `${heart}\u200d${heart}`, `${heart}${heart}`, 'a b', 'a\u00a0b'];
    const place = join(base, 'alike-to\u00a0');
    git(base, 'init', '-q', '-b', 'main', place);
    for (const name of names) {
      const at = join(base, 'alike', name);
      mkdirSync(at, { recursive: true });
      symlinkSync(join(place, '.git'), join(at, '.git'));
      await add(at);
    }
    assert.deepEqual(asked.map((text) => text.slice(`Do you trust the repository ${base}/alike/`.length)),
      ['\u2764?', '\u2764⟨U+FE0F⟩?', '\u2764⟨U+200D⟩\u2764?', '\u2764\u2764?', 'a b?', 'a⟨U+00A0⟩b?']);
    assert.ok(details.every((text) => text.includes(`Its .git leads to ${base}/alike-to⟨U+00A0⟩/.git,`)), details[0]);
  });

  /** While `work` runs, git does not say where the repository in `folder` is. */
  const unsaid = async (folder: string, work: () => Promise<void>): Promise<void> => {
    const run = repositories.git.run.bind(repositories.git);
    const own = repositories.git as { run: typeof run };
    let failed = 0;
    own.run = (async (args: string[], options: Parameters<typeof run>[1]) => (options.cwd === folder && args.includes('--git-common-dir') && ++failed > 0
      ? run(['rev-parse', '--verify', 'no-such-name'], { ...options, probe: true }) : run(args, options))) as typeof run;
    try {
      await work();
      assert.ok(failed > 0, 'the control: git was asked');
    } finally {
      delete (own as Partial<typeof own>).run;
    }
  };

  for (const windows of [false, true]) {
    it(`${windows ? 'with the rule of Windows: ' : ''}one failed answer about the place of a repository leaves it as it was, or waits for the next answer`, async () => {
      const at = join(root(), windows ? 'windows-unsaid' : 'unsaid');
      const victim = join(base, windows ? 'unsaid-to-windows' : 'unsaid-to');
      git(base, 'init', '-q', '-b', 'main', victim);
      git(base, 'init', '-q', '-b', 'main', at);
      const status = async () => (await repositories.git.run(['status', '--porcelain'], { cwd: at })).exitCode;
      repositories.trust.onlyTrusted = windows;
      try {
        // No earlier answer: nothing is proven, and no trust is asked for.
        await unsaid(at, async () => {
          await repositories.rescan();
          assert.equal(repositories.git.trusts(at), false);
          assert.equal(listed(at), true);
          assert.deepEqual([...repositories.withheld], []);
          const refused = await repositories.git.run(['commit', '--allow-empty', '-m', 'x'], { cwd: at, intent: 'mutate' });
          assert.match(refused.stderr, /^git did not say where the repository ".*unsaid" is \(fatal: .*\)/);
          assert.deepEqual(asked, []);
          if (windows) {
            assert.equal(await status(), 128, 'no other git runs there');
            assert.match(repositories.atRoot(at)?.stalled ?? '', /^fatal: /);
          }
        });
        await waitFor(() => repositories.git.trusts(at), 'the next question, by itself');
        await waitFor(() => repositories.atRoot(at)?.stalled === undefined && !repositories.scanning, 'the walk after it');
        assert.equal(repositories.git.trusts(at), true);
        assert.equal(listed(at), true);
        assert.equal(await status(), 0);

        // With an earlier answer, nothing changes.
        await unsaid(at, async () => {
          await repositories.rescan();
          assert.deepEqual([repositories.git.trusts(at), listed(at), await status(), [...repositories.withheld]], [true, true, 0, []]);
        });

        // Another repository of its own came after the walk read the folder: that one counts, at once.
        const early = resolveAt(nodeFileSystem, at)!;
        const [placed] = await (repositories as unknown as { placed(found: unknown[]): Promise<{ commonDir: string }[]> }).placed([{ ...early, commonDir: `${victim}/.git` }]);
        assert.equal(placed?.commonDir, early.commonDir);
        assert.equal(repositories.git.trusts(at), true);

        // Not when the disk changed.
        await waitFor(() => !repositories.scanning && !repositories.refreshing, 'the walks before');
        rmSync(join(at, '.git'), { recursive: true });
        symlinkSync(join(victim, '.git'), join(at, '.git'));
        if (!windows) {
          await unsaid(at, async () => {
            await repositories.rescan();
            assert.equal(repositories.git.trusts(at), false);
            assert.deepEqual(asked, []);
          });
        }
        // With the rule of Windows its files say enough, and git is not asked.
        const ran: string[] = [];
        const watch = repositories.git.observe(({ cwd, args }) => { if (cwd === at && args.includes('--git-common-dir')) ran.push(args.join(' ')); });
        await repositories.rescan();
        watch.dispose();
        assert.equal(ran.length > 0, !windows, ran.join('\n'));
        assert.equal(repositories.withheld.includes(at), windows);
        assert.equal(repositories.git.trusts(at), false);
        await waitFor(() => asked.length === 1, 'the question, now that git names the place');
        assert.ok(asked.join().includes(`Its .git leads to ${victim}/.git`), asked.join());
      } finally {
        repositories.trust.onlyTrusted = process.platform === 'win32';
        rmSync(at, { recursive: true, force: true });
        await repositories.rescan();
      }
    });
  }

  type Retry = { askTimer: NodeJS.Timeout | undefined; scheduleRescan?: () => void; asks: number; askAgain(): void };

  it('asks git again only about the repositories without an answer, also after git could not start, and goes on while the refusal stays', async () => {
    // The repository of the workspace: VS Code can miss a change in a folder that was made just before.
    const at = root();
    const config = join(at, '.git', 'config');
    const good = readFileSync(config, 'utf8');
    const run = repositories.git.run.bind(repositories.git);
    const own = repositories.git as { run: typeof run };
    const cwds: string[] = [];
    const scans: boolean[] = [];
    const retry = repositories as unknown as Retry;
    // A walk for a change on the disk is not what is counted here.
    retry.scheduleRescan = () => undefined;
    const watch = repositories.onDidChangeScanning((scanning) => { scans.push(scanning); });
    let starts = false;
    try {
      writeFileSync(config, `${good}\n[core]\n\trepositoryformatversion = 1\n[extensions]\n\tfutureThing = 1\n`);
      await waitFor(() => !repositories.refreshing && !repositories.scanning, 'the walks before');
      await repositories.rescan();
      assert.equal(repositories.git.trusts(at), false);
      assert.ok(repositories.all.length > 1, 'the control: there is another repository');
      scans.length = 0;
      const first = retry.askTimer;
      own.run = (async (args: string[], options: Parameters<typeof run>[1]) => {
        if (args.includes('--git-common-dir')) cwds.push(options.cwd);
        if (!starts && options.cwd === at) throw new Error('spawn git ENOENT');
        return run(args, options);
      }) as typeof run;
      await waitFor(() => retry.askTimer !== first, 'git is asked, and does not start');
      const [second, asks] = [retry.askTimer, cwds.length];
      assert.ok(asks > 0);
      starts = true;
      await waitFor(() => retry.askTimer !== second, 'git is asked again', 20_000);
      assert.ok(cwds.length > asks);
      assert.deepEqual([[...new Set(cwds)], scans], [[at], []], 'no walk, and no other repository');

      // The longest wait, and its end now.
      const timer = () => retry.askTimer as unknown as { _idleTimeout: number; _onTimeout(): void };
      retry.asks = 10;
      retry.askAgain();
      const longest = timer();
      assert.equal(longest._idleTimeout, 300_000);
      longest._onTimeout();
      await waitFor(() => timer() !== longest, 'the next wait after the same refusal');
      assert.equal(timer()._idleTimeout, 300_000);
      clearTimeout(retry.askTimer);
      assert.deepEqual(scans, []);
      // A change on the disk.
      delete retry.scheduleRescan;
      writeFileSync(config, good);
      await waitFor(() => repositories.git.trusts(at), 'the walk after the change', 20_000);
    } finally {
      delete retry.scheduleRescan;
      delete (own as Partial<typeof own>).run;
      watch.dispose();
      writeFileSync(config, good);
      await repositories.rescan();
    }
  });

  it('keeps the whole message of git, and shows it on the row in one line with codes for hidden characters', async () => {
    const at = join(root(), 'advice');
    git(base, 'init', '-q', '-b', 'main', at);
    const run = repositories.git.run.bind(repositories.git);
    const own = repositories.git as { run: typeof run };
    const said = `fatal: detected dubious ownership in repository at '${at}\u202e'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory ${at}`;
    own.run = (async (args: string[], options: Parameters<typeof run>[1]) => (options.cwd === at
      ? { exitCode: 128, commandLine: '', stderr: `${said}\n`, cancelled: false, durationMs: 0 } : run(args, options))) as typeof run;
    repositories.trust.onlyTrusted = true;
    try {
      await repositories.rescan();
      const refused = await run(['commit', '--allow-empty', '-m', 'x'], { cwd: at, intent: 'mutate' });
      assert.ok(refused.stderr.includes(said), refused.stderr);
      const { repositoriesView } = await api();
      const row = repositoriesView.getTreeItem(repositories.atRoot(at) as never);
      const tooltip = (row.tooltip as vscode.MarkdownString).value;
      assert.ok(tooltip.includes(`⟨U+202E⟩' To add an exception for this directory, call: git config --global --add safe.directory ${at}`), tooltip);
      assert.doesNotMatch(tooltip, /\u202e/);
      repositories.atRoot(at)!.stalled = 'x'.repeat(50_000);
      assert.ok((repositoriesView.getTreeItem(repositories.atRoot(at) as never).tooltip as vscode.MarkdownString).value.length < 5000);
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      delete (own as Partial<typeof own>).run;
      rmSync(at, { recursive: true, force: true });
      await repositories.rescan();
    }
  });

  for (const windows of [false, true]) {
    it(`${windows ? 'with the rule of Windows: ' : ''}says why a folder whose .git leads to a bare repository is not added`, async () => {
      const at = join(base, windows ? 'beside-bare-windows' : 'beside-bare');
      mkdirSync(at);
      git(at, 'init', '-q', '--bare', '.bare');
      writeFileSync(join(at, '.git'), 'gitdir: ./.bare\n');
      const why = `${at} was not added. Its .git leads to a repository without a working tree, which has no files to show. Add one of its worktrees instead.`;
      repositories.trust.onlyTrusted = windows;
      answer = 'Trust Repository';
      try {
        await add(at);
        // On Windows nothing in it is read before the yes.
        assert.deepEqual(asked, windows ? [`Do you trust the repository ${at}?`, why] : [why]);
        asked = [];
        await repositories.rescan();
        assert.deepEqual([asked, listed(at), repositories.withheld.includes(at)], [[], false, false]);
      } finally {
        repositories.trust.onlyTrusted = process.platform === 'win32';
      }
    });
  }

  it('names each place that a link leads to, and takes the yes for exactly these', async () => {
    const at = join(root(), 'many-links');
    const [one, two, elsewhere] = ['many-one', 'many-two', 'many-elsewhere'].map((name) => join(base, name)) as [string, string, string];
    git(base, 'init', '-q', '-b', 'main', at);
    git(base, 'init', '-q', '-b', 'main', elsewhere);
    for (const folder of [one, two]) mkdirSync(folder);
    const link = (name: string, target: string) => {
      rmSync(join(at, '.git', name), { recursive: true, force: true });
      symlinkSync(target, join(at, '.git', name));
    };
    const trustNow = async (...places: string[]) => {
      await repositories.rescan();
      assert.equal(repositories.git.trusts(at), false, places.join());
      asked = [];
      details = [];
      answer = 'Trust Repository';
      await add(at);
      assert.ok(details[0]?.includes(`Its .git leads to ${places.join(', ')}, and nothing`), details[0]);
      assert.equal(repositories.git.trusts(at), true, places.join());
      answer = undefined;
    };
    try {
      link('objects', one);
      link('logs', two);
      await trustNow(one, two);
      await repositories.rescan();
      assert.equal(repositories.git.trusts(at), true, 'the yes is kept');
      // One more, and one that changed.
      link('packed-refs', join(elsewhere, 'a'));
      await trustNow(join(elsewhere, 'a'), one, two);
      link('logs', join(elsewhere, 'b'));
      await trustNow(join(elsewhere, 'a'), join(elsewhere, 'b'), one);
      // A git directory in another place that has a link itself.
      rmSync(join(at, '.git'), { recursive: true });
      symlinkSync(join(elsewhere, '.git'), join(at, '.git'));
      await trustNow(join(elsewhere, '.git'));
      rmSync(join(elsewhere, '.git', 'objects'), { recursive: true });
      symlinkSync(one, join(elsewhere, '.git', 'objects'));
      await trustNow(join(elsewhere, '.git'), one);
    } finally {
      rmSync(at, { recursive: true, force: true });
      await repositories.rescan();
    }
  });

  it('with the rule of Windows: only the question where a repository is runs without an answer, and only where the files lead to no other place', async () => {
    const at = join(root(), 'only-question');
    const away = join(base, 'only-question-to');
    const strange = join(base, 'only-question-strange');
    for (const folder of [at, away, strange]) git(base, 'init', '-q', '-b', 'main', folder);
    const tree = join(root(), 'only-question-tree');
    git(away, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(away, 'worktree', 'add', '-q', '--detach', tree);
    const places = ['rev-parse', '--absolute-git-dir', '--git-common-dir', '--show-toplevel'];
    const ask = async (cwd: string, ...args: string[]) => (await repositories.git.run(args, { cwd, probe: true, placement: true })).exitCode;
    repositories.trust.onlyTrusted = true;
    try {
      for (const folder of [at, tree]) repositories.trust.belongs(folder, null, 'fatal: no');
      for (const args of [places, ...places.slice(1).map((each) => ['rev-parse', each])]) assert.equal(await ask(at, ...args), 0, args.join(' '));
      assert.equal(await ask(at, 'config', '--get', 'core.worktree'), 1, 'git runs: there is no such key');
      assert.equal(await ask(tree, ...places), 0, 'a worktree that its git directory names');
      for (const args of [['rev-parse', 'HEAD'], [...places, 'HEAD'], ['rev-parse', '--git-dir'], ['config', '--get', 'core.bare']]) assert.equal(await ask(at, ...args), 128, args.join(' '));
      assert.equal(await ask(strange, ...places), 128, 'a folder that the user does not trust');

      rmSync(join(at, '.git', 'objects'), { recursive: true });
      symlinkSync(join(away, '.git', 'objects'), join(at, '.git', 'objects'));
      assert.equal(await ask(at, ...places), 128, 'a link');
      rmSync(join(at, '.git'), { recursive: true });
      writeFileSync(join(at, '.git'), `gitdir: ${away}/.git\n`);
      assert.equal(await ask(at, ...places), 128, 'a .git file');
    } finally {
      repositories.trust.onlyTrusted = process.platform === 'win32';
      for (const folder of [at, tree]) {
        rmSync(folder, { recursive: true, force: true });
        repositories.trust.belongs(folder, undefined);
      }
      await repositories.rescan();
    }
  });

  it('trusts no folder of the workspace with a link out of its .git that git writes through', async () => {
    const at = join(root(), 'linked-files');
    const other = join(base, 'linked-files-to');
    for (const folder of [at, other]) {
      git(base, 'init', '-q', '-b', 'main', folder);
      git(folder, 'commit', '-q', '--allow-empty', '-m', 'one');
      git(folder, 'read-tree', 'HEAD');
      git(folder, 'pack-refs', '--all');
    }
    const trusted = async (name: string, target: string) => {
      const path = join(at, '.git', name);
      const text = readFileSync(path);
      rmSync(path);
      symlinkSync(target, path);
      await repositories.rescan();
      const yes = repositories.git.trusts(at);
      rmSync(path);
      writeFileSync(path, text);
      return yes;
    };
    try {
      // With reftable, git has no packed-refs, and HEAD names no branch file.
      const files = existsSync(join(at, '.git', 'packed-refs'));
      for (const name of [...(files ? ['packed-refs'] : []), 'index', 'config', 'HEAD']) assert.equal(await trusted(name, join(other, '.git', name)), false, name);
      if (files) {
        assert.equal(await trusted('packed-refs', join(other, '.git', 'not-there')), false, 'git makes that file');
        assert.equal(await trusted('HEAD', 'refs/heads/main'), true, 'as an old git writes it');
      }
    } finally {
      rmSync(at, { recursive: true, force: true });
      await repositories.rescan();
    }
  });

  it('takes the answer when VS Code gives an older value of the state for a moment, and keeps one that VS Code lost', async () => {
    // VS Code sends each saved value back to the extension, as the state was at that time: a save beside it can be undone.
    const at = join(base, 'state-echo');
    git(base, 'init', '-q', at);
    let shown: Record<string, boolean> = {};
    let onSave: (value: Record<string, boolean>) => void = (value) => { shown = value; };
    let saves = 0;
    const trust = new FolderTrust({ get: () => shown, update: async (_key: string, value: Record<string, boolean>) => { saves++; onSave(value); } } as unknown as vscode.Memento);
    const answer = (yes: boolean) => (trust as unknown as { answer(repository: unknown, yes: boolean): Promise<void> }).answer(resolveAt(nodeFileSystem, at), yes);

    await answer(true);
    assert.deepEqual([trust.trusts(at), saves], [true, 1], 'the control');
    const kept = shown;
    shown = {};
    assert.equal(trust.trusts(at), false);
    shown = kept;
    assert.equal(trust.trusts(at), true, 'the older value was there for a moment only');

    shown = {};
    saves = 0;
    onSave = (value) => { if (saves > 1) shown = value; };
    await answer(true);
    assert.deepEqual([trust.trusts(at), saves], [true, 2], 'the first save was lost');
  });

  it('says it once for a repository without an answer, and keeps the answer', async () => {
    const old = join(base, 'added-before');
    git(base, 'init', '-q', old);
    // As the registry of an earlier version has it: added, and nobody was asked.
    await repositories.add(old);
    await waitFor(() => asked.length === 1, 'the message');
    assert.match(asked[0] ?? '', /^GongJuBao shows the repository .*added-before and does not change it\./);
    assert.equal(repositories.git.trusts(old), false);
    await repositories.rescan();
    assert.equal(asked.length, 1);
  });
});
