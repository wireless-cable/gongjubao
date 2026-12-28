import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { api, git, quiesce, remove, reset, root, skipBecause, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * IT-DIF-125 — Compare with Worktree… on a folder lists what differs from the same folder of another worktree.
 *
 * @covers REQ-DIF-125
 *
 * `src/ui` holds same.ts, kept.ts and gone.ts in a committed base; a detached worktree in `other tree` is made from
 * it. There kept.ts is edited and theirs.ts left untracked; here gone.ts is deleted, new.ts left untracked and x.log
 * written (ignored). The quick pick is answered by the worktree's full path; the roots and rows are read from the
 * Compare view's tree source, as IT-DIF-114 reads them.
 */
describe('IT-DIF-125 — a folder compared with the same folder of another worktree', function () {
  this.timeout(60_000);

  type Window = Record<string, unknown>;
  const window = vscode.window as unknown as Window;
  const saved = { pick: window.showQuickPick, info: window.showInformationMessage, error: window.showErrorMessage, warn: window.showWarningMessage };
  const said: string[] = [];
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'cmp-dir-')));
  const other = join(parent, 'other tree');

  before(async () => {
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[] | Thenable<readonly vscode.QuickPickItem[]>) =>
      (await items).find((item) => item.detail === other);
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    window.showErrorMessage = async (text: string) => { said.push(`error: ${text}`); return undefined; };
    window.showWarningMessage = async (text: string) => { said.push(`warning: ${text}`); return undefined; };
    await reset();
    write('.gitignore', '*.log\n');
    for (const name of ['same', 'kept', 'gone']) write(`src/ui/${name}.ts`, `export const ${name} = 1;\n`);
    write('top.ts', 'export const top = 1;\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'cmp worktree folder base');
    git('worktree', 'add', '-q', '--detach', other);
    writeFileSync(join(other, 'src/ui/kept.ts'), 'export const kept = 2;\n');
    writeFileSync(join(other, 'src/ui/theirs.ts'), 'export const theirs = 1;\n');
    remove('src/ui/gone.ts');
    write('src/ui/new.ts', 'export const added = 1;\n');
    write('src/ui/x.log', 'ignored\n');
    write('top.ts', 'export const top = 2;\n');
    await quiesce((await api()).repositories);
  });

  after(async () => {
    window.showQuickPick = saved.pick;
    window.showInformationMessage = saved.info;
    window.showErrorMessage = saved.error;
    window.showWarningMessage = saved.warn;
    rmSync(parent, { recursive: true, force: true });
    git('worktree', 'prune');
    await reset();
  });

  beforeEach(async () => {
    said.length = 0;
    await vscode.commands.executeCommand('gongjubao.compare.closeAll');
  });
  afterEach(async () => { await vscode.commands.executeCommand('workbench.action.closeAllEditors'); });

  const compare = (folder: string) => vscode.commands.executeCommand('gongjubao.compareWithWorktree', vscode.Uri.file(join(root(), folder)));
  const roots = async () => {
    const extension = await api();
    return extension.comparisons.getChildren().map((node) => {
      const item = extension.comparisons.getTreeItem(node);
      return `${String(item.label)} | ${String(item.description)} | ${String(item.contextValue)}`;
    });
  };
  /** The first root's file rows, `path:status`, and each row's node. */
  const files = async () => {
    const extension = await api();
    const rows: { path: string; status: string; node: unknown }[] = [];
    const walk = (nodes: ReturnType<typeof extension.comparisons.getChildren>): void => nodes.forEach((node) => {
      if (node.kind === 'row' && node.node.kind === 'file') rows.push({ path: node.node.path, status: node.node.entry!.status, node });
      else walk(extension.comparisons.getChildren(node));
    });
    walk(extension.comparisons.getChildren().slice(0, 1));
    return rows;
  };
  /** Refs, reflog, staged entries, worktree records and their admin files, and config, read with git from outside. */
  const state = (): string => {
    const admin = resolve(root(), git('rev-parse', '--git-common-dir').trim(), 'worktrees');
    const list = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort().flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? list(path) : [`${path} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`];
    }) : []);
    return [git('for-each-ref', '--format=%(refname) %(objectname)'), git('reflog', '--format=%H %gs'), git('ls-files', '-s'),
      git('worktree', 'list', '--porcelain'), git('config', '--local', '--list'), ...list(admin)].join('\n--\n');
  };

  it('lists the folder\'s added, deleted and modified files from both disks, untracked included, ignored and same left out', async () => {
    const before = state();
    await compare('src/ui');
    assert.deepEqual(said, []);
    assert.deepEqual(await roots(), ['other tree ↔ Local | src/ui · 4 files | compareRoot.worktree.folder']);
    assert.deepEqual((await files()).map((row) => `${row.path}:${row.status}`).sort(),
      ['src/ui/gone.ts:deleted', 'src/ui/kept.ts:modified', 'src/ui/new.ts:added', 'src/ui/theirs.ts:deleted']);
    assert.equal(state(), before, 'the repository changed');
  });

  it('opens a row in the side-by-side view, the other worktree left, an absent side empty', async () => {
    const extension = await api();
    await compare('src/ui');
    const row = async (path: string) => (await files()).find((each) => each.path === path)!.node;
    await withSideBySideStyle(async () => {
      for (const [path, texts] of [
        ['src/ui/kept.ts', ['export const kept = 2;\n', 'export const kept = 1;\n']],
        ['src/ui/gone.ts', ['export const gone = 1;\n', '']],
        ['src/ui/new.ts', ['', 'export const added = 1;\n']],
      ] as const) {
        await vscode.commands.executeCommand('gongjubao.openComparedFile', await row(path));
        await waitFor(() => JSON.stringify(extension.sideBySide.texts) === JSON.stringify(texts), `${path} side by side`);
      }
    });
    assert.deepEqual(said, []);
  });

  it('lists a symbolic link by its target path and opens it so, also one to a folder or to nowhere', async function () {
    if (process.platform === 'win32') skipBecause(this, 'on win32: the checkout makes no symbolic links by default');
    const extension = await api();
    const names = ['same', 'other', 'folder', 'nowhere'].map((name) => `src/ui/l-${name}`);
    for (const name of ['one', 'two']) writeFileSync(join(parent, name), 'behind\n');
    symlinkSync(join(parent, 'one'), join(other, 'src/ui/l-other'));
    symlinkSync(join(parent, 'two'), join(root(), 'src/ui/l-other'));
    for (const at of [other, root()]) symlinkSync(join(parent, 'one'), join(at, 'src/ui/l-same'));
    symlinkSync(parent, join(other, 'src/ui/l-folder'));
    symlinkSync('no/where', join(root(), 'src/ui/l-nowhere'));
    try {
      await compare('src/ui');
      assert.deepEqual((await files()).filter((row) => row.path.startsWith('src/ui/l-')).map((row) => `${row.path}:${row.status}`).sort(),
        ['src/ui/l-folder:deleted', 'src/ui/l-nowhere:added', 'src/ui/l-other:modified']);
      await withSideBySideStyle(async () => {
        for (const [path, texts] of [
          ['src/ui/l-other', [join(parent, 'one'), join(parent, 'two')]], ['src/ui/l-folder', [parent, '']], ['src/ui/l-nowhere', ['', 'no/where']],
        ] as const) {
          await vscode.commands.executeCommand('gongjubao.openComparedFile', (await files()).find((row) => row.path === path)!.node);
          await waitFor(() => JSON.stringify(extension.sideBySide.texts) === JSON.stringify(texts), `${path} side by side: ${JSON.stringify(extension.sideBySide.texts)}`);
        }
      });
      assert.deepEqual(said, []);
    } finally {
      for (const name of names) { rmSync(join(other, name), { force: true }); remove(name); }
    }
  });

  it('compares the whole repository from its root', async () => {
    await compare('');
    assert.deepEqual(await roots(), ['other tree ↔ Local | 5 files | compareRoot.worktree']);
    assert.ok((await files()).some((row) => row.path === 'top.ts' && row.status === 'modified'));
  });

  it('follows an edit on the next refresh', async () => {
    await compare('src/ui');
    write('src/ui/same.ts', 'export const same = 2;\n');
    try {
      await waitFor(async () => (await files()).some((row) => row.path === 'src/ui/same.ts'), 'the edited file to be listed');
    } finally {
      write('src/ui/same.ts', 'export const same = 1;\n');
    }
  });

  /** Run `body` with `gongjubao.git.path` on a git whose side listing fails while `fail()` holds. */
  const withFailingListing = async (body: (fail: (on: boolean) => void) => Promise<void>) => {
    const extension = await api();
    const config = vscode.workspace.getConfiguration('gongjubao');
    const dir = mkdtempSync(join(tmpdir(), 'cmp-dir-git-'));
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const wrapper = join(dir, 'git');
    const flag = join(dir, 'fail');
    // The executor puts its own `-c` options first, so the listing is looked for anywhere in the arguments.
    writeFileSync(wrapper, `#!/bin/sh\ncase " $* " in *" ls-files -c -o --exclude-standard -z "*) [ -e '${flag}' ] && { echo 'fatal: refused' >&2; exit 128; };; esac\nexec '${real}' "$@"\n`);
    chmodSync(wrapper, 0o755);
    const previous = extension.repositories.git.path;
    await config.update('git.path', wrapper, vscode.ConfigurationTarget.Global);
    try {
      await waitFor(() => extension.repositories.git.path === wrapper, 'the executor to use the wrapped git');
      await body((on) => (on ? writeFileSync(flag, '') : rmSync(flag, { force: true })));
    } finally {
      await config.update('git.path', undefined, vscode.ConfigurationTarget.Global);
      await waitFor(() => extension.repositories.git.path === previous, 'the executor back on its git');
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('says that the files could not be listed when git fails, as a git failure', async () => {
    await withFailingListing(async (fail) => {
      fail(true);
      await compare('src/ui');
      assert.equal(said.length, 1, said.join(' / '));
      assert.match(said[0]!, /^error: Could not list the files in (other tree|this working tree)\. fatal: refused$/);
      assert.deepEqual(await roots(), []);
    });
  });

  it('says so when Widen to Repository cannot list, and keeps the root', async () => {
    const extension = await api();
    await withFailingListing(async (fail) => {
      await compare('src/ui');
      const [root] = extension.comparisons.getChildren();
      fail(true);
      await vscode.commands.executeCommand('gongjubao.compare.widen', root);
      assert.equal(said.length, 1, said.join(' / '));
      assert.match(said[0]!, /^error: Could not list the files in (other tree|this working tree)\. fatal: refused$/);
      assert.deepEqual(await roots(), ['other tree ↔ Local | src/ui · 4 files | compareRoot.worktree.folder']);
    });
  });

  it('lists a worktree root again only on a refresh of its repository', async () => {
    const extension = await api();
    await compare('src/ui');
    // An edit in the other worktree, which no watcher of this window sees.
    writeFileSync(join(other, 'src/ui/same.ts'), 'export const same = 3;\n');
    try {
      await extension.comparisons.refresh([join(parent, 'elsewhere')]);
      assert.ok(!(await files()).some((row) => row.path === 'src/ui/same.ts'), 'listed on another repository\'s refresh');
      await extension.comparisons.refresh([root()]);
      assert.ok((await files()).some((row) => row.path === 'src/ui/same.ts' && row.status === 'modified'), 'not listed on its own refresh');
    } finally {
      writeFileSync(join(other, 'src/ui/same.ts'), 'export const same = 1;\n');
    }
  });
});
