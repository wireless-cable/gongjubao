import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor, fileRows } from '../support/harness';

/**
 * IT-GIT-040 — a workspace folder below its repository's root has git.
 *
 * @covers REQ-GIT-001
 *
 * The workspace folder is `repo/a/b/c/d`; the only `.git` is in `repo`. Discovery descended from
 * the folder and found nothing, so such a project showed no git at all. Now the folder's
 * containing working tree (`git rev-parse --show-toplevel`) is registered, silently. The control
 * is the first assertion: on main the list is empty.
 */
describe('IT-GIT-040 — the repository that contains the workspace folder is registered', function () {
  this.timeout(60_000);

  const folder = (): string => {
    const found = vscode.workspace.workspaceFolders?.[0];
    assert.ok(found, 'one workspace folder should be open');
    return found.uri.fsPath;
  };
  const repo = (): string => resolve(folder(), '..', '..', '..', '..');
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: repo(),
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });

  it('names a file with unsaved changes as VS Code does, relative to the folder, not the repository (dirtyname)', async () => {
    const inRepo = relative(repo(), join(folder(), 'named.txt')).split(sep).join('/');
    writeFileSync(join(folder(), 'named.txt'), 'before\n');
    git('add', '--', inRepo);
    git('commit', '-q', '--no-gpg-sign', '-m', 'named before');
    writeFileSync(join(folder(), 'named.txt'), 'after\n');
    git('add', '--', inRepo);
    git('commit', '-q', '--no-gpg-sign', '-m', 'named after');
    const hash = git('rev-parse', 'HEAD').trim();
    await (await api()).repositories.rescan();
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(join(folder(), 'named.txt')));
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'unsaved '));
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const asked: string[] = [];
    window.showWarningMessage = async (text: string) => { asked.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.revertFile', hash, inRepo);
      // The control: the repository-relative path really is another name here.
      assert.notEqual(inRepo, 'named.txt');
      assert.match(asked.join('\n'), /^named\.txt has unsaved changes in an editor/m, JSON.stringify(asked));
      assert.equal(readFileSync(join(folder(), 'named.txt'), 'utf8'), 'after\n', 'nothing written');
    } finally {
      window.showWarningMessage = warn;
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      git('reset', '-q', '--hard', 'HEAD~2');
      await (await api()).repositories.rescan();
    }
  });

  it('lists the repository four levels up, answering for the folder', async () => {
    const { repositories } = await api();
    await waitFor(() => repositories.all.length === 1, 'the containing repository to be registered');
    assert.equal(repositories.all[0]?.root, repo());
    assert.equal(repositories.all[0]?.workspacePath, '', 'it answers for the folder, the workspace root');
  });

  it('draws its history in the Log', async () => {
    const { graph } = await api();
    await graph.reload();
    await waitFor(() => graph.loaded > 0, 'the Log to list the repository\'s commits');
  });

  it('lists a change above the folder in Changes, and stages it from there', async () => {
    const { repositories, changes } = await api();
    writeFileSync(join(repo(), 'outside.txt'), 'above the folder\n');
    await repositories.rescan();
    // Addressed by its relative path from the folder, which no workspace directory can be named.
    await waitFor(() => fileRows(changes).some((row) => row.path === '../../../../outside.txt'),
      'the change above the folder in Changes');
    const row = fileRows(changes).find((each) => each.path === '../../../../outside.txt');
    await vscode.commands.executeCommand('gongjubao.stage', row);
    await waitFor(() => git('status', '--porcelain', '--', 'outside.txt').trim() === 'A  outside.txt',
      'the file above the folder to be staged in the repository');
    git('rm', '-q', '--cached', '--', 'outside.txt');
    rmSync(join(repo(), 'outside.txt'));
    await repositories.rescan();
  });

  it('shows a change under the folder by its workspace path, and commits it', async () => {
    const { repositories } = await api();
    writeFileSync(join(folder(), 'x.ts'), 'export const x = 2;\n');
    await repositories.rescan();
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(folder(), 'x.ts')));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    // The editor command resolves the file through the folder's offset to `a/b/c/d/x.ts`.
    await vscode.commands.executeCommand('gongjubao.stageChange');
    await waitFor(() => git('status', '--porcelain').trim() === 'M  a/b/c/d/x.ts',
      'the change under the folder to be staged in the repository above it');
    git('-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'from below');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'from below');
    assert.equal(git('show', '--name-only', '--format=', 'HEAD').trim(), 'a/b/c/d/x.ts');
  });

  /**
   * The diff a Changes row opens was empty on both sides. The row's path is the
   * folder's (`x.ts`), and the diff asked git for `:x.ts` at the repository's root, where there
   * is no such file. The row's own click command is run, as the user's click runs it, and the
   * diff's left side is read back. The control is main's code: an empty left side.
   *
   * A file staged and changed again is one row, under Staged, partly staged (REQ-CMT-092); its click is
   * Show Diff, which still opens the index against the working tree. The clean-up is in a `finally`, so a
   * case that times out cannot leave fresh.ts staged (`M a/b/c/d/fresh.ts`) for the next one.
   */
  for (const [label, at] of [['under the folder', 'fresh.ts'], ['above the folder', '../../../../outside.txt']] as const) {
    it(`opens a Changes row's diff with the index content, ${label}`, async () => {
      const { repositories, changes } = await api();
      const file = join(folder(), at);
      writeFileSync(file, 'staged line\n');
      git('add', '--', resolve(file));
      writeFileSync(file, 'staged line\nworking line\n');
      try {
        await repositories.rescan();
        // REQ-CMT-092: one row, under Staged, partly staged.
        const partly = () => fileRows(changes).find((each) => each.path === at && each.section === 'staged' && each.entry?.partial !== undefined);
        await waitFor(() => partly() !== undefined, `the partly staged row for ${at}`);
        assert.equal(fileRows(changes).filter((each) => each.path === at).length, 1, `${at} is listed once`);
        const command = changes.getTreeItem(partly()!).command;
        assert.ok(command, 'the row has a click command');
        // The native diff, whose two documents a test can read; the side-by-side view gets the same path.
        const viewer = vscode.workspace.getConfiguration('gongjubao.diff');
        await viewer.update('viewer', 'native', vscode.ConfigurationTarget.Global);
        let left = '';
        try {
          await vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
          await waitFor(async () => {
            const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
            if (!(input instanceof vscode.TabInputTextDiff)) return false;
            left = (await vscode.workspace.openTextDocument(input.original)).getText();
            return left !== '';
          }, `the diff of ${at} to show its index side`);
        } finally {
          await viewer.update('viewer', undefined, vscode.ConfigurationTarget.Global);
        }
        assert.equal(left, 'staged line\n', `the left side is not ${at}'s index content`);
      } finally {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        git('rm', '-q', '--cached', '-f', '--', resolve(file));
        rmSync(file);
        await repositories.rescan();
      }
    });
  }

  /** The commits these cases need, from outside the extension. */
  const commit = (subject: string, ...more: string[]): void => {
    git('-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', ...more, '-m', subject);
  };
  const row = async (path: string, status?: string): Promise<ReturnType<typeof fileRows>[number]> => {
    const { repositories, changes } = await api();
    await repositories.rescan();
    const find = () => fileRows(changes).find((each) => each.path === path && (!status || each.entry?.status === status));
    await waitFor(() => find() !== undefined, `the row ${path}`);
    return find() as ReturnType<typeof fileRows>[number];
  };
  /** Answer every warning with the button `choose` picks, as `multi-root/all-roots.test.ts` does. */
  const answering = async (choose: (buttons: string[]) => string | undefined, body: () => Promise<unknown>): Promise<void> => {
    const saved = vscode.window.showWarningMessage;
    vscode.window.showWarningMessage = (async (_text: string, ...rest: unknown[]) =>
      choose(rest.filter((each): each is string => typeof each === 'string'))) as typeof saved;
    try { await body(); } finally { vscode.window.showWarningMessage = saved; }
  };

  /**
   * Data loss without the fix: Rollback on a folder row ran at the
   * repository's root with the folder's path, so it reverted, or with "Delete local copies"
   * deleted, the root's file of the same name, and left the selected one as it was.
   */
  it('rolls back the folder\'s file, never the root\'s file of the same name', async () => {
    for (const dir of [repo(), folder()]) writeFileSync(join(dir, 'twin.ts'), 'committed\n');
    git('add', '--', 'twin.ts', 'a/b/c/d/twin.ts');
    commit('twins');
    for (const dir of [repo(), folder()]) {
      writeFileSync(join(dir, 'twin.ts'), `dirty ${dir}\n`);
      writeFileSync(join(dir, 'new.ts'), `untracked ${dir}\n`);
    }
    const index = git('ls-files', '-s');

    await answering((buttons) => buttons.find((each) => each === 'Rollback'),
      async () => vscode.commands.executeCommand('gongjubao.rollback', await row('twin.ts')));
    await answering((buttons) => buttons.find((each) => each.startsWith('Delete local copies')),
      async () => vscode.commands.executeCommand('gongjubao.rollback', await row('new.ts')));

    await waitFor(() => readFileSync(join(folder(), 'twin.ts'), 'utf8') === 'committed\n', 'the folder\'s twin.ts to be rolled back');
    await waitFor(() => !existsSync(join(folder(), 'new.ts')), 'the folder\'s new.ts to be deleted');
    assert.equal(readFileSync(join(repo(), 'twin.ts'), 'utf8'), `dirty ${repo()}\n`, 'the root\'s twin.ts was rolled back');
    assert.ok(existsSync(join(repo(), 'new.ts')), 'the root\'s untracked new.ts was deleted');
    assert.equal(git('ls-files', '-s'), index, 'the index changed');
    git('checkout', '-q', '--', 'twin.ts');
    rmSync(join(repo(), 'new.ts'));
  });

  it('rolls back a staged rename in the folder, with the old path at its offset', async () => {
    // `originalRepositoryPath` was `in.txt`, not `a/b/c/d/in.txt`, so the restore failed closed.
    writeFileSync(join(folder(), 'in.txt'), 'committed\n');
    git('add', '--', 'a/b/c/d/in.txt');
    commit('in.txt');
    git('mv', 'a/b/c/d/in.txt', 'a/b/c/d/out.txt');
    const rename = await row('out.txt', 'renamed');
    await answering((buttons) => buttons.find((each) => each === 'Rollback'),
      async () => vscode.commands.executeCommand('gongjubao.rollback', rename));
    await waitFor(() => existsSync(join(folder(), 'in.txt')), 'in.txt to come back');
    assert.equal(readFileSync(join(folder(), 'in.txt'), 'utf8'), 'committed\n');
    assert.equal(existsSync(join(folder(), 'out.txt')), false, 'out.txt is gone');
    assert.equal(git('status', '--porcelain', '--', 'a/b/c/d').trim(), '', 'nothing of the rename is left');
  });

  /**
   * Accept Yours on a folder row matched the folder's path against git's paths
   * at the root, so it resolved the root's conflicted file of that name and left the selected
   * one conflicted.
   */
  it('accepts a side on the folder\'s conflicted file, not on the root\'s', async () => {
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    for (const dir of [repo(), folder()]) writeFileSync(join(dir, 'clash.ts'), 'base\n');
    git('add', '--', 'clash.ts', 'a/b/c/d/clash.ts');
    commit('clash base');
    git('checkout', '-q', '-b', 'clash-other');
    for (const dir of [repo(), folder()]) writeFileSync(join(dir, 'clash.ts'), 'other\n');
    commit('other', '-a');
    git('checkout', '-q', branch);
    for (const dir of [repo(), folder()]) writeFileSync(join(dir, 'clash.ts'), 'mine\n');
    commit('mine', '-a');
    try { git('-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'merge', '-q', '--no-gpg-sign', 'clash-other'); } catch { /* conflicts, as wanted */ }
    const unmerged = () => git('diff', '--name-only', '--diff-filter=U').trim().split('\n').filter(Boolean).sort();
    assert.deepEqual(unmerged(), ['a/b/c/d/clash.ts', 'clash.ts'], 'the control: both files are conflicted');

    await vscode.commands.executeCommand('gongjubao.acceptYours', await row('clash.ts', 'conflicted'));
    await waitFor(() => !unmerged().includes('a/b/c/d/clash.ts'), 'the folder\'s clash.ts to be resolved');
    assert.equal(readFileSync(join(folder(), 'clash.ts'), 'utf8'), 'mine\n');
    assert.deepEqual(unmerged(), ['clash.ts'], 'the root\'s clash.ts was resolved instead of, or as well as, the folder\'s');
    git('merge', '--abort');
    git('branch', '-q', '-D', 'clash-other');
  });

  /**
   * Stage All kept a nested repository out with `:(exclude)inner`, the folder's
   * path, run at the root where it is `a/b/c/d/inner`; the nested repository was staged as a
   * gitlink (REQ-GIT-032).
   */
  it('keeps a nested repository in the folder out of Stage All', async () => {
    const inner = join(folder(), 'inner');
    mkdirSync(inner);
    execFileSync('git', ['init', '-q'], { cwd: inner });
    writeFileSync(join(inner, 'i.txt'), 'inner\n');
    execFileSync('git', ['add', '.'], { cwd: inner });
    execFileSync('git', ['-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'inner'], { cwd: inner });
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 2, 'the nested repository to be registered');
    writeFileSync(join(folder(), 'staged-too.ts'), 'x\n');

    await vscode.commands.executeCommand('gongjubao.stageAll');
    await waitFor(() => git('ls-files', '-s', '--', 'a/b/c/d/staged-too.ts') !== '', 'Stage All to stage the folder\'s file');
    assert.doesNotMatch(git('ls-files', '-s'), /^160000 /m, 'the nested repository was staged as a gitlink');
    git('reset', '-q');
    rmSync(inner, { recursive: true, force: true });
    rmSync(join(folder(), 'staged-too.ts'));
    await repositories.rescan();
  });

  const gitIn = (cwd: string, ...args: string[]): string => execFileSync('git', args, {
    cwd, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' },
  });

  /**
   * Rollback from the editor built its target path from the repository
   * path (`inner/x.ts`) and resolved it again, so with a nested repository at the folder's `inner`
   * the root's `inner/x.ts` was restored inside that nested repository, losing its work.
   */
  it('rolls back the root file from its editor, not the nested repository named like its directory', async () => {
    mkdirSync(join(repo(), 'inner'), { recursive: true });
    writeFileSync(join(repo(), 'inner', 'x.ts'), 'root committed\n');
    git('add', '--', 'inner/x.ts');
    commit('root inner');
    writeFileSync(join(repo(), 'inner', 'x.ts'), 'root dirty\n');
    const nested = join(folder(), 'inner');
    mkdirSync(join(nested, 'inner'), { recursive: true });
    gitIn(nested, 'init', '-q');
    writeFileSync(join(nested, 'inner', 'x.ts'), 'nested committed\n');
    gitIn(nested, 'add', '-A');
    gitIn(nested, 'commit', '-q', '--no-gpg-sign', '-m', 'nested');
    writeFileSync(join(nested, 'inner', 'x.ts'), 'nested dirty\n');
    const nestedIndex = gitIn(nested, 'ls-files', '-s');
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 2, 'the nested repository to be registered');
    await row('../../../../inner/x.ts');

    await answering((buttons) => buttons.find((each) => each === 'Rollback'),
      () => Promise.resolve(vscode.commands.executeCommand('gongjubao.rollback', vscode.Uri.file(join(repo(), 'inner', 'x.ts')))));
    await waitFor(() => readFileSync(join(repo(), 'inner', 'x.ts'), 'utf8') === 'root committed\n', 'the root file to be rolled back');
    assert.equal(readFileSync(join(nested, 'inner', 'x.ts'), 'utf8'), 'nested dirty\n', 'the nested repository\'s work was lost');
    assert.equal(gitIn(nested, 'ls-files', '-s'), nestedIndex, 'the nested repository\'s index changed');
    rmSync(nested, { recursive: true, force: true });
    await repositories.rescan();
  });

  /**
   * Stage on a submodule pointer row above the folder
   * (`../../../../top/sub`) found no repository for it, because the repository was matched by name, and was dropped
   * in silence.
   */
  it('stages a submodule pointer above the folder in the containing repository', async () => {
    const sub = join(repo(), 'top', 'sub');
    mkdirSync(sub, { recursive: true });
    gitIn(sub, 'init', '-q');
    writeFileSync(join(sub, 's.txt'), 'one\n');
    gitIn(sub, 'add', '-A');
    gitIn(sub, 'commit', '-q', '--no-gpg-sign', '-m', 'one');
    git('add', 'top/sub');
    commit('the gitlink');
    writeFileSync(join(sub, 's.txt'), 'two\n');
    gitIn(sub, 'commit', '-q', '--no-gpg-sign', '-am', 'two');
    const pointer = await row('../../../../top/sub');
    const asked: string[] = [];
    await answering((buttons) => { asked.push(buttons.join()); return undefined; },
      () => Promise.resolve(vscode.commands.executeCommand('gongjubao.stage', pointer)));
    await waitFor(() => git('diff', '--cached', '--name-only').split('\n').includes('top/sub'), 'the pointer to be staged');
    assert.equal(git('ls-files', '-s', '--', 'top/sub').split(' ').slice(0, 2).join(' '), `160000 ${gitIn(sub, 'rev-parse', 'HEAD').trim()}`);
    assert.deepEqual(asked, [], 'a warning was shown');
    git('reset', '-q', '--hard', 'HEAD~1');
    rmSync(join(repo(), 'top'), { recursive: true, force: true });
    await (await api()).repositories.rescan();
  });
});
