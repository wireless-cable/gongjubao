import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { api, git, remove, reset, root, skipBecause, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * IT-DIF-124 — Compare with Worktree… compares a file with its copy on disk in another worktree.
 *
 * @covers REQ-DIF-124
 *
 * The worktree is added detached, in a folder whose name has a space, outside the repository; its file is edited and
 * not committed, so only its working tree has the text compared. The quick pick is answered with the worktree by its
 * full path (`detail`); the messages are read from `showInformationMessage` and `showErrorMessage`. The repository's
 * state is read with git from outside the extension before and after: refs and reflog, the staged entries, the
 * worktree records and their admin files, the local config.
 */
describe('IT-DIF-124 — a file compared with another worktree\'s copy', function () {
  this.timeout(60_000);

  type Window = Record<string, unknown>;
  const window = vscode.window as unknown as Window;
  const saved = { pick: window.showQuickPick, info: window.showInformationMessage, error: window.showErrorMessage };
  let offered: vscode.QuickPickItem[] = [];
  let picking = '';
  const said: string[] = [];
  // git records a worktree by its real path, which the picker shows.
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'cmp-wt-')));
  const other = join(parent, 'other tree');

  before(async () => {
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[] | Thenable<readonly vscode.QuickPickItem[]>) => {
      offered = [...await items];
      return offered.find((item) => item.detail === picking);
    };
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    window.showErrorMessage = async (text: string) => { said.push(`error: ${text}`); return undefined; };
    await reset();
    write('top.ts', 'export const top = 1;\n');
    git('add', 'top.ts');
    git('commit', '-q', '--no-gpg-sign', '-m', 'cmp worktree base');
  });

  after(async () => {
    window.showQuickPick = saved.pick;
    window.showInformationMessage = saved.info;
    window.showErrorMessage = saved.error;
    // The folders first, then their records: `prune` drops a worktree whose folder is gone, added or not.
    rmSync(parent, { recursive: true, force: true });
    git('worktree', 'prune');
    await reset();
  });

  beforeEach(() => { said.length = 0; offered = []; });
  afterEach(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });

  const compare = async (path: string) => {
    picking = other;
    await vscode.commands.executeCommand('gongjubao.compareWithWorktree', vscode.Uri.file(join(root(), path)));
  };

  /** What the command must leave as it was, read by git and from the admin folders, not through the extension. */
  const state = (): string => {
    const admin = resolve(root(), git('rev-parse', '--git-common-dir').trim(), 'worktrees');
    const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort().flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path)
        : [`${path} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`];
    }) : []);
    return [
      git('for-each-ref', '--format=%(refname) %(objectname)'), git('reflog', '--format=%H %gs'), git('ls-files', '-s'),
      git('worktree', 'list', '--porcelain'), git('config', '--local', '--list'), ...files(admin),
    ].join('\n--\n');
  };

  it('says so when the repository has no other worktree', async () => {
    await compare('top.ts');
    assert.deepEqual(said, ['This repository has no other worktree to compare with.']);
    assert.deepEqual(offered, [], 'a picker opened');
  });

  it('opens the other worktree\'s file, uncommitted edit included, against this one, in the side-by-side view', async () => {
    const extension = await api();
    git('worktree', 'add', '-q', '--detach', other);
    writeFileSync(join(other, 'top.ts'), 'export const top = 2;\n');
    write('top.ts', 'export const top = 3;\n');
    const before = state();
    await withSideBySideStyle(async () => {
      await compare('top.ts');
      // Only the other worktree is offered: by its folder name, detached, with its full path.
      assert.deepEqual(offered.map((item) => [item.label, item.detail]), [['other tree', other]]);
      assert.match(String(offered[0]!.description), /detached/);
      await waitFor(() => extension.sideBySide.texts[0] === 'export const top = 2;\n', 'the side-by-side view to show the other worktree\'s file');
      assert.deepEqual(extension.sideBySide.texts, ['export const top = 2;\n', 'export const top = 3;\n']);
      assert.deepEqual(said, []);
    });
    assert.equal(state(), before, 'the repository changed');
  });

  it('opens the other worktree\'s file read-only in VS Code\'s own diff', async () => {
    const config = vscode.workspace.getConfiguration('gongjubao.diff');
    const previous = config.inspect<string>('viewer')?.globalValue;
    await config.update('viewer', 'native', vscode.ConfigurationTarget.Global);
    try {
      await compare('top.ts');
    } finally {
      await config.update('viewer', previous, vscode.ConfigurationTarget.Global);
    }
    const diff = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).map((tab) => tab.input)
      .find((input): input is vscode.TabInputTextDiff => input instanceof vscode.TabInputTextDiff);
    await waitFor(() => diff() !== undefined, 'VS Code\'s diff to open');
    const { original, modified } = diff()!;
    // The left is this extension's read-only scheme, not the other worktree's file, which the editor would save.
    assert.equal(original.scheme, 'gongjubao-git');
    assert.equal((await vscode.workspace.openTextDocument(original)).getText(), 'export const top = 2;\n');
    assert.equal(modified.fsPath, join(root(), 'top.ts'));
  });

  /** Run `body` with `diff.viewer` `native` and `diffEditor.maxFileSize` at `maxMb`, both put back after. */
  const native = async (maxMb: number | undefined, body: () => Promise<void>) => {
    const viewer = vscode.workspace.getConfiguration('gongjubao.diff');
    const editor = vscode.workspace.getConfiguration('diffEditor');
    const previous = { viewer: viewer.inspect<string>('viewer')?.globalValue, max: editor.inspect<number>('maxFileSize')?.globalValue };
    await viewer.update('viewer', 'native', vscode.ConfigurationTarget.Global);
    if (maxMb !== undefined) await editor.update('maxFileSize', maxMb, vscode.ConfigurationTarget.Global);
    try {
      await body();
    } finally {
      await viewer.update('viewer', previous.viewer, vscode.ConfigurationTarget.Global);
      await editor.update('maxFileSize', previous.max, vscode.ConfigurationTarget.Global);
    }
  };
  const nativeDiff = async (): Promise<vscode.TabInputTextDiff> => {
    const diff = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).map((tab) => tab.input)
      .find((input): input is vscode.TabInputTextDiff => input instanceof vscode.TabInputTextDiff);
    await waitFor(() => diff() !== undefined, 'VS Code\'s diff to open');
    return diff()!;
  };
  const nativeLeft = async (): Promise<vscode.Uri> => (await nativeDiff()).original;

  it('hands VS Code the other worktree\'s file itself when it is binary, as the native compare of a binary does', async () => {
    writeFileSync(join(other, 'bin.dat'), Buffer.from([0x50, 0x4b, 0x00, 0x01, 0xff, 0xfe, 0x00]));
    write('bin.dat', 'here\n');
    await native(undefined, () => compare('bin.dat'));
    assert.equal((await nativeLeft()).fsPath, join(other, 'bin.dat'));
  });

  it('hands VS Code the other worktree\'s file itself when it is over diffEditor.maxFileSize, unread', async () => {
    writeFileSync(join(other, 'big.ts'), 'x'.repeat(4096));
    write('big.ts', 'here\n');
    // 0.001 MB is 1 048 bytes: the other side's 4 096 are over it.
    await native(0.001, () => compare('big.ts'));
    assert.equal((await nativeLeft()).fsPath, join(other, 'big.ts'));
  });

  it('says so in its own words when the other worktree\'s file cannot be read', async () => {
    writeFileSync(join(other, 'locked.ts'), 'secret\n');
    chmodSync(join(other, 'locked.ts'), 0o000);
    write('locked.ts', 'here\n');
    try {
      await native(undefined, () => compare('locked.ts'));
      assert.equal(said.length, 1);
      assert.match(said[0]!, /^error: Could not read .*locked\.ts: /);
    } finally {
      chmodSync(join(other, 'locked.ts'), 0o644);
    }
  });

  it('says so when the file is not in the chosen worktree', async () => {
    write('only-here.ts', 'here\n');
    await compare('only-here.ts');
    assert.deepEqual(said, ['The worktree other tree has no file only-here.ts.']);
  });

  it('compares regular files only: a FIFO in the other worktree is no file', async () => {
    write('pipe.ts', 'here\n');
    execFileSync('mkfifo', [join(other, 'pipe.ts')]);
    await compare('pipe.ts');
    assert.deepEqual(said, ['The worktree other tree has no file pipe.ts.']);
  });

  it('shows a symbolic link as its target path on either side, never the file or folder behind it', async function () {
    if (process.platform === 'win32') skipBecause(this, 'on win32: the checkout makes no symbolic links by default');
    const extension = await api();
    writeFileSync(join(parent, 'behind'), 'behind\n');
    const names = ['l-out', 'l-dir', 'l-none', 'l-file'];
    symlinkSync(join(parent, 'behind'), join(other, 'l-out'));
    symlinkSync('../behind', join(root(), 'l-out'));
    symlinkSync(parent, join(other, 'l-dir'));
    symlinkSync('.', join(root(), 'l-dir'));
    symlinkSync('no/where', join(other, 'l-none'));
    symlinkSync('nowhere', join(root(), 'l-none'));
    symlinkSync(join(parent, 'behind'), join(other, 'l-file'));
    write('l-file', 'a file\n');
    try {
      await withSideBySideStyle(async () => {
        for (const [name, texts] of [
          ['l-out', [join(parent, 'behind'), '../behind']], ['l-dir', [parent, '.']],
          ['l-none', ['no/where', 'nowhere']], ['l-file', [join(parent, 'behind'), 'a file\n']],
        ] as const) {
          await compare(name);
          assert.deepEqual(said, [], name);
          assert.deepEqual(extension.sideBySide.texts, texts, name);
          await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        }
      });
      // A link to a folder is one entry against a branch too, not a root of the Compare view.
      const pick = window.showQuickPick;
      await withSideBySideStyle(async () => {
        const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
        window.showQuickPick = async (items: readonly vscode.QuickPickItem[] | Thenable<readonly vscode.QuickPickItem[]>) =>
          (await items).find((item) => item.label.includes(branch));
        try {
          await vscode.commands.executeCommand('gongjubao.compareWithBranch', vscode.Uri.file(join(root(), 'l-dir')));
        } finally {
          window.showQuickPick = pick;
        }
        assert.deepEqual(extension.sideBySide.texts, ['', '.']);
        assert.equal(extension.comparisons.getChildren().length, 0);
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      });
      await native(undefined, () => compare('l-out'));
      const { original, modified } = await nativeDiff();
      assert.deepEqual([original.scheme, modified.scheme], ['gongjubao-git', 'gongjubao-git'], 'read-only documents');
      const texts = await Promise.all([original, modified].map(async (uri) => (await vscode.workspace.openTextDocument(uri)).getText()));
      assert.deepEqual(texts, [join(parent, 'behind'), '../behind']);
    } finally {
      for (const name of names) { rmSync(join(other, name), { force: true }); remove(name); }
    }
  });

  it('follows a file that a link replaces while it is compared: its target path, and no save through it', async function () {
    if (process.platform === 'win32') skipBecause(this, 'on win32: the checkout makes no symbolic links by default');
    const extension = await api();
    writeFileSync(join(parent, 'behind'), 'behind\n');
    write('real.ts', 'real\n');
    for (const at of [other, root()]) writeFileSync(join(at, 'late.ts'), 'text\n');
    try {
      await withSideBySideStyle(async () => {
        await compare('late.ts');
        assert.deepEqual(extension.sideBySide.texts, ['text\n', 'text\n'], 'the control');
        rmSync(join(other, 'late.ts'));
        symlinkSync(join(parent, 'behind'), join(other, 'late.ts'));
        remove('late.ts');
        symlinkSync('real.ts', join(root(), 'late.ts'));
        await extension.sideBySide.refresh();
        assert.deepEqual(extension.sideBySide.texts, [join(parent, 'behind'), 'real.ts']);
        await extension.sideBySide.receive({ kind: 'save', text: 'saved\n' });
        // The switch to VS Code's own diff shows the links too: it was made with the file that each side was before.
        await extension.sideBySide.receive({ kind: 'handover' });
        const { original, modified } = await nativeDiff();
        assert.deepEqual([original.scheme, modified.scheme], ['gongjubao-git', 'gongjubao-git'], 'read-only documents');
      });
      assert.equal(readFileSync(join(root(), 'real.ts'), 'utf8'), 'real\n');
    } finally {
      rmSync(join(other, 'late.ts'), { force: true });
      for (const name of ['late.ts', 'real.ts']) remove(name);
    }
  });

  it('keeps a worktree path with a newline whole: no made-up record is offered', async () => {
    const odd = join(parent, 'nl\nworktree /etc');
    git('worktree', 'add', '-q', '--detach', odd);
    try {
      await compare('top.ts');
      assert.deepEqual(offered.map((item) => item.detail).sort(), [odd, other].sort());
    } finally {
      rmSync(odd, { recursive: true, force: true });
      git('worktree', 'prune');
    }
  });

  it('says that the worktrees could not be listed when git fails, not that there are none', async () => {
    const extension = await api();
    const config = vscode.workspace.getConfiguration('gongjubao');
    const dir = mkdtempSync(join(tmpdir(), 'cmp-wt-git-'));
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const wrapper = join(dir, 'git');
    // The executor puts its own `-c` options first, so the subcommand is looked for anywhere in the arguments.
    writeFileSync(wrapper, `#!/bin/sh\ncase " $* " in *" worktree list "*) echo 'fatal: refused' >&2; exit 128;; esac\nexec '${real}' "$@"\n`);
    chmodSync(wrapper, 0o755);
    const previous = extension.repositories.git.path;
    await config.update('git.path', wrapper, vscode.ConfigurationTarget.Global);
    try {
      await waitFor(() => extension.repositories.git.path === wrapper, 'the executor to use the failing git');
      await compare('top.ts');
      assert.equal(said.length, 1);
      assert.match(said[0]!, /^error: Could not list the worktrees in .*\. fatal: refused$/);
      assert.deepEqual(offered, [], 'a picker opened');
    } finally {
      await config.update('git.path', undefined, vscode.ConfigurationTarget.Global);
      await waitFor(() => extension.repositories.git.path === previous, 'the executor back on its git');
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves out a worktree whose folder is gone, and does not prune its record', async () => {
    rmSync(other, { recursive: true, force: true });
    const before = state();
    await compare('top.ts');
    assert.deepEqual(said, ['This repository has no other worktree to compare with.']);
    assert.match(git('worktree', 'list', '--porcelain'), /prunable/, 'the record was pruned');
    assert.equal(state(), before, 'the repository changed');
  });
});
