import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { RepositoryManager } from '../../../src/repository/manager';
import { skipBecause, api, git, gitWithEnv, reset, root, waitFor, write } from '../support/harness';

const unset = (key: string) => { try { git('config', '--unset-all', key); } catch { /* not set */ } };


/**
 * IT-GIT-052 — a key git ignores changes nothing, and a repository git refuses says so with git's words.
 *
 * @covers REQ-GIT-052
 *
 * Measured on git 2.56: `extensions.futureThing` is ignored while core.repositoryformatversion is 0,
 * and with version 1 every git refuses the repository, exit 128, "fatal: unknown repository extension
 * found: futurething". The control is main, where the failed `git status` was read as an empty status:
 * the row showed a branchless, clean repository and no reason. The settings-page half of the
 * requirement waits for that page (WP-5.64).
 */
describe('IT-GIT-052 — what the extension does not know is never rejected or corrupted', function () {
  this.timeout(60_000);
  // Through the file: in a repository git refuses, a plain `git config` refuses too (measured).
  const config = (...args: string[]) => git('config', '--file', '.git/config', ...args);
  const repository = async () => (await api()).repositories.all.find((each) => each.root === root());
  let version = '0';
  beforeEach(async () => {
    await reset();
    version = config('--get', 'core.repositoryformatversion').trim();
  });
  afterEach(async () => {
    try { config('--unset-all', 'extensions.futureThing'); } catch { /* not set */ }
    try { config('--remove-section', 'futureSection'); } catch { /* not set */ }
    config('core.repositoryformatversion', version);
    await reset();
  });

  it('opens a repository with keys git ignores, and leaves them as they were', async function () {
    // A sha256 or reftable repository is version 1 already, where git refuses an unknown extension.
    if (version !== '0') skipBecause(this, `repository format version ${version}, not 0 (sha256 or reftable)`);
    config('extensions.futureThing', '1');
    config('futureSection.futureKey', 'x');
    const before = git('config', '--local', '--list');
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(async () => (await repository())?.state.branch === 'main', 'the repository to show its branch');
    assert.equal((await repository())?.stalled, undefined);
    write('README.md', 'scratch\n\nfuture\n');
    git('add', '--', 'README.md');
    await repositories.rescan();
    assert.equal(git('config', '--local', '--list'), before, 'the config is unchanged');
  });

  for (const windows of [false, true]) it(`${windows ? 'with the rule of Windows: ' : ''}says on the row, in git\'s words, when git refuses the repository`, async () => {
    config('extensions.futureThing', '1');
    config('core.repositoryformatversion', '1');
    const { repositories } = await api();
    const { trust } = repositories as unknown as RepositoryManager;
    trust.onlyTrusted = windows;
    try {
      await repositories.rescan();
      await waitFor(async () => (await repository())?.stalled !== undefined, 'the refusal to be said');
      const { stderr } = await repositories.git.run(['status', '--porcelain'], { cwd: root() });
      assert.match(stderr, windows ? /^git did not say where the repository / : /^fatal: /, 'with the rule of Windows no other git starts there');
    } finally {
      trust.onlyTrusted = process.platform === 'win32';
    }
    assert.match((await repository())?.stalled ?? '', /^fatal: unknown repository extension found: futurething$/);
    assert.equal((await repository())?.state.branch, null, 'no state is made up from a failed status');
    const page = (await api()).changesPage as unknown as { draw(): void; emptyState: { text: string } | null };
    page.draw();
    assert.match(page.emptyState?.text ?? '', /could not be read: fatal: unknown repository extension found: futurething$/);
  });
});

/**
 * IT-GIT-054 — the commit message editor strips what git would, with core.commentChar and
 * core.commentString (REQ-GIT-054).
 *
 * @covers REQ-GIT-054
 *
 * Measured on git 2.56 with `git commit -F - --cleanup=strip`: `;` strips only the `;` lines, and
 * `auto` (deprecated, removed in Git 3.0) strips none. The control is main, which stripped `#` lines
 * whatever the config said, so "#123 keep me" was lost from both commits.
 */
describe('IT-GIT-054 — the message editor honours git\'s comment marker', function () {
  this.timeout(60_000);
  afterEach(async () => {
    unset('core.commentChar');
    unset('core.commentString');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  const commitWith = async (text: string): Promise<string> => {
    const before = git('rev-parse', 'HEAD').trim();
    write('README.md', `scratch\n\n${text.length}\n`);
    git('add', '--', 'README.md');
    const { repositories } = await api();
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the message editor opened');
    await editor.edit((builder) => builder.replace(
      new vscode.Range(new vscode.Position(0, 0), editor.document.positionAt(editor.document.getText().length)), text));
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit');
    return git('log', '-1', '--format=%B').trim();
  };

  const message = 'subject\n#123 keep me\n; semi\n// slash\n';

  it('strips the core.commentChar lines and keeps the # ones', async () => {
    await reset();
    git('config', 'core.commentChar', ';');
    assert.equal(await commitWith(message), 'subject\n#123 keep me\n// slash');
  });

  it('strips nothing with core.commentString=auto, as git does', async function () {
    await reset();
    try { git('config', 'core.commentString', 'auto'); } catch { skipBecause(this, 'git lacks core.commentString=auto'); }
    try { git('rev-parse', 'HEAD'); } catch (error) {
      assert.match(String((error as { stderr?: unknown }).stderr), /core\.commentString=auto' has been removed/);
      skipBecause(this, 'Git 3.0 refuses each command in a repository with core.commentString=auto');
    }
    assert.equal(await commitWith(message), 'subject\n#123 keep me\n; semi\n// slash');
  });
});

/**
 * IT-GIT-054 — a comment marker a todo verb begins with refuses the rebase.
 *
 * Measured by the review on git 2.56: with core.commentChar=f the written `fixup <id>` row is a
 * comment, and git drops that commit with exit 0. The first case shows that at the git level, as the
 * control of what the refusal prevents; the others run the extension and check the repository on disk.
 */
describe('IT-GIT-054 — a comment marker that swallows a rebase verb refuses the rewrite', function () {
  this.timeout(60_000);
  const files = () => git('ls-tree', '--name-only', 'HEAD').trim().split('\n').filter((name) => name.startsWith('f'));
  let errors: string[] = [];
  const saved = vscode.window.showErrorMessage;
  beforeEach(async () => {
    await reset();
    git('checkout', '-q', '-b', 'work');
    for (const name of ['f1', 'f2', 'f3']) {
      write(name, `${name}\n`);
      git('add', '--', name);
      git('commit', '-q', '--no-gpg-sign', '-m', name);
    }
    errors = [];
    (vscode.window as unknown as Record<string, unknown>).showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
  });
  afterEach(async () => {
    (vscode.window as unknown as Record<string, unknown>).showErrorMessage = saved;
    unset('core.commentChar');
    for (const args of [['rebase', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'work']]) {
      try { git(...args); } catch { /* already so */ }
    }
    await reset();
  });

  it('the control: git itself drops the commit of a fixup row under core.commentChar=f', () => {
    const todo = `pick ${git('rev-parse', '--short', 'HEAD~1').trim()} f2\nfixup ${git('rev-parse', '--short', 'HEAD').trim()} f3\n`;
    gitWithEnv({ GIT_SEQUENCE_EDITOR: `printf '${todo.replace(/\n/g, '\\n')}' >` }, '-c', 'core.commentChar=f', 'rebase', '-q', '-i', 'HEAD~2');
    assert.deepEqual(files(), ['f1', 'f2'], 'f3 was not dropped: the danger the refusal guards against is not reproduced');
  });

  it('refuses the interactive rebase and Squash Commits, the repository unchanged', async () => {
    git('config', 'core.commentChar', 'f');
    const head = git('rev-parse', 'HEAD').trim();
    const extension = await api();
    await extension.repositories.rescan();
    await extension.graph.receive({ kind: 'select', hashes: [git('rev-parse', 'HEAD~1').trim()] });
    await vscode.commands.executeCommand('gongjubao.interactiveRebase');
    // Squash Commits takes the Log menu's hashes as its arguments.
    await vscode.commands.executeCommand('gongjubao.squashCommits', head, git('rev-parse', 'HEAD~1').trim());
    assert.equal(errors.filter((text) => /comment marker "f".*"fixup"/.test(text)).length, 2, `said: ${JSON.stringify(errors)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'HEAD moved');
    assert.deepEqual(files(), ['f1', 'f2', 'f3']);
    assert.equal(git('status', '--porcelain').trim(), '');
  });

  it('refuses a marker that extends a verb, "fixup " and "reword ", the branch unchanged', async () => {
    const extension = await api();
    for (const marker of ['fixup ', 'reword ']) {
      git('config', 'core.commentString', marker);
      const ref = git('rev-parse', 'refs/heads/work').trim();
      errors = [];
      await extension.repositories.rescan();
      await extension.graph.receive({ kind: 'select', hashes: [git('rev-parse', 'HEAD~1').trim()] });
      await vscode.commands.executeCommand('gongjubao.interactiveRebase');
      await vscode.commands.executeCommand('gongjubao.squashCommits', ref, git('rev-parse', 'HEAD~1').trim());
      assert.equal(errors.filter((text) => text.includes(`comment marker "${marker}"`)).length, 2, `${marker}: ${JSON.stringify(errors)}`);
      assert.equal(git('rev-parse', 'refs/heads/work').trim(), ref, `${marker}: the branch moved`);
      assert.deepEqual(files(), ['f1', 'f2', 'f3']);
      unset('core.commentString');
    }
  });

  it('refuses when git --version does not parse and the marker depends on it (the objformat review\'s nit)', async () => {
    // core.commentString "fixup " counts from git 2.45 and not before; a version with no number left
    // the old code on commentChar alone, "#", so the rewrite ran and git 2.56 dropped the fixup row.
    const extension = await api();
    const config = vscode.workspace.getConfiguration('gongjubao');
    const before = extension.repositories.git.path;
    const dir = mkdtempSync(join(tmpdir(), 'it-git-054-version-'));
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const wrapper = join(dir, 'git');
    writeFileSync(wrapper, `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = "--version" ] && { echo "git version unknown"; exit 0; }; done\nexec '${real}' "$@"\n`);
    chmodSync(wrapper, 0o755);
    git('config', 'core.commentString', 'fixup ');
    const ref = git('rev-parse', 'refs/heads/work').trim();
    try {
      await config.update('git.path', wrapper, vscode.ConfigurationTarget.Global);
      await waitFor(() => extension.repositories.git.path === wrapper, 'the executor to use the wrapper');
      await extension.repositories.rescan();
      await extension.graph.receive({ kind: 'select', hashes: [git('rev-parse', 'HEAD~1').trim()] });
      await vscode.commands.executeCommand('gongjubao.interactiveRebase');
      await vscode.commands.executeCommand('gongjubao.squashCommits', ref, git('rev-parse', 'HEAD~1').trim());
    } finally {
      await config.update('git.path', undefined, vscode.ConfigurationTarget.Global);
      await waitFor(() => extension.repositories.git.path === before, 'the executor back on the git it had');
      unset('core.commentString');
      rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(errors.filter((text) => text.includes('version could not be read')).length, 2, JSON.stringify(errors));
    assert.equal(git('rev-parse', 'refs/heads/work').trim(), ref, 'the branch moved');
    assert.deepEqual(files(), ['f1', 'f2', 'f3']);
  });
});
