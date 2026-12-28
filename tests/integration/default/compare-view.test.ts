import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { api, git, gitWithEnv, quiesce, remove, reset, root, statusOf, waitFor, write } from '../support/harness';

/**
 * IT-DIF-114 — Compare with Branch or Tag… in a Compare view of its own (DESIGN §11.6).
 *
 * @covers REQ-DIF-114
 *
 * The roots and rows are read from the view's tree source and the page it posts to, which is what the page draws;
 * a ref is picked by answering the quick pick Compare with Branch or Tag… and Change Ref… show. Each comparison is
 * against the working tree, so every case shapes the tree after committing `cmp-base`.
 */
describe('IT-DIF-114 — a ref compared with the working tree in the Compare view', function () {
  this.timeout(60_000);

  type Window = Record<string, unknown>;
  const window = vscode.window as unknown as Window;
  const saved = window.showQuickPick;
  /** The ref the next quick pick answers with. */
  let picking = '';

  before(() => {
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[] | Thenable<readonly vscode.QuickPickItem[]>) =>
      (await items).find((item) => item.label === picking);
  });

  after(async () => {
    window.showQuickPick = saved;
    await reset();
    // `reset()` keeps refs: the branches and the tag these cases made would be seen by a later file in the same host
    // (IT-BRN-030 listed `cmp-base` as unmerged). `update-ref -d` is silent for a ref a skipped case never made.
    for (const ref of ['refs/heads/cmp-base', 'refs/heads/cmp-same', 'refs/tags/cmp-tag']) git('update-ref', '-d', ref);
  });

  /**
   * `cmp-base` holds src/ui/{kept,gone,old}.ts and top.ts; then, uncommitted: kept.ts modified, gone.ts deleted,
   * old.ts renamed to new.ts (staged, so git pairs them), top.ts modified, and src/ui/stray.ts untracked.
   */
  beforeEach(async () => {
    await reset();
    for (const name of ['kept', 'gone', 'old']) write(`src/ui/${name}.ts`, `export const ${name} = 'a line long enough for git to pair a rename of it';\n`);
    write('top.ts', 'export const top = 1;\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'cmp base');
    git('branch', '-f', 'cmp-base');
    git('tag', '-f', 'cmp-tag');
    write('src/ui/kept.ts', 'export const kept = 2;\n');
    remove('src/ui/gone.ts');
    git('mv', 'src/ui/old.ts', 'src/ui/new.ts');
    write('top.ts', 'export const top = 2;\n');
    write('src/ui/stray.ts', 'untracked\n');
    await quiesce((await api()).repositories);
  });

  const folderUri = (path: string) => vscode.Uri.file(join(root(), path));
  const compareWith = async (ref: string, target: vscode.Uri) => {
    picking = ref;
    await vscode.commands.executeCommand('gongjubao.compareWithBranch', target);
  };
  /** Each root's label and description, top to bottom, as the page was last sent them. */
  const roots = async () => {
    const extension = await api();
    return extension.comparisons.getChildren().map((node) => {
      const item = extension.comparisons.getTreeItem(node);
      return `${String(item.label)} | ${String(item.description)}`;
    });
  };
  /** A root's files, with their status letter and the rename's old name. */
  const files = async (index: number, flat = false) => {
    const extension = await api();
    const walk = (nodes: ReturnType<typeof extension.comparisons.getChildren>): string[] => nodes.flatMap((node) =>
      node.kind === 'row' && node.node.kind === 'file'
        ? [`${node.node.path}:${node.node.entry!.status}${node.node.entry!.originalPath ? `<${node.node.entry!.originalPath}` : ''}`]
        : walk(extension.comparisons.getChildren(node)));
    const root = extension.comparisons.getChildren()[index];
    assert.ok(root, `no root ${index}`);
    assert.equal(extension.comparisons.flattened, flat);
    return walk([root]).sort();
  };

  it('narrows a root to an Explorer folder: modified, deleted and renamed, no untracked file', async () => {
    const extension = await api();
    await compareWith('cmp-base', folderUri('src/ui'));
    assert.deepEqual(await roots(), ['cmp-base ↔ Local | src/ui · 3 files']);
    assert.deepEqual(await files(0), ['src/ui/gone.ts:deleted', 'src/ui/kept.ts:modified', 'src/ui/new.ts:renamed<src/ui/old.ts']);
    // The view is shown while a comparison is open, with its root selected; no diff opens by itself.
    assert.equal(extension.comparePage.selection[0]?.kind, 'root');
    assert.deepEqual(vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.label)), [], 'a tab opened');
    // The page draws the letter at the right in the status colour, D struck through, and no box.
    const rows = extension.comparePage.posted.at(-1)!.rows;
    const gone = rows.find((row) => row.label === 'gone.ts')!;
    assert.deepEqual(gone.status, { badge: 'D', colour: 'gitDecoration.deletedResourceForeground', label: gone.status!.label, struck: true });
    // A rename's old name from the new file's folder; its tooltip names the root's both sides, folder and count.
    assert.equal(rows.find((row) => row.label === 'new.ts')!.description, '← old.ts');
    assert.equal(rows[0]!.tooltip, 'cmp-base ↔ Local · src/ui · 3 files');
    assert.ok(rows.every((row) => !('mark' in row)), 'a row has a box');
  });

  it('takes the folder of the repository in another spelling as the whole repository', async () => {
    await compareWith('cmp-base', vscode.Uri.file(`${root()}/`));
    assert.deepEqual(await roots(), ['cmp-base ↔ Local | 4 files']);
  });

  it('stacks a second ref above, focuses the first again, changes a ref, widens, and closes', async () => {
    const extension = await api();
    await compareWith('cmp-base', folderUri('src/ui'));
    await compareWith('cmp-tag', folderUri(''));
    assert.deepEqual(await roots(), ['cmp-tag ↔ Local | 4 files', 'cmp-base ↔ Local | src/ui · 3 files']);
    // The comparison pushed is the only root open: the earlier one closed.
    const opened = () => extension.comparePage.posted.at(-1)!.rows.filter((row) => row.level === 1).map((row) => row.expanded);
    assert.deepEqual(opened(), [true, false]);
    // The same ref and folder again: no twin, that root selected.
    await compareWith('cmp-base', folderUri('src/ui'));
    assert.equal((await roots()).length, 2);
    assert.equal(extension.comparePage.selection[0]?.id, extension.comparisons.getChildren()[1]!.id);
    assert.deepEqual(opened(), [false, true]);

    // Change Ref… on the top root, from its row's context as the page's menu hands it.
    const top = extension.comparisons.getChildren()[0]!;
    picking = 'main';
    await vscode.commands.executeCommand('gongjubao.compare.changeRef', { webviewSection: 'row', rowId: top.id, viewItem: 'compareRoot' });
    assert.match((await roots())[0]!, /^main ↔ Local \| \d+ files$/);

    // Widen to Repository on the folder's root: the whole repository, top.ts with it.
    const narrow = extension.comparisons.getChildren()[1]!;
    await vscode.commands.executeCommand('gongjubao.compare.widen', { webviewSection: 'row', rowId: narrow.id, viewItem: 'compareRoot.folder' });
    assert.equal((await roots())[1], 'cmp-base ↔ Local | 4 files');
    assert.ok((await files(1)).includes('top.ts:modified'));

    // Close takes one root; Close All the rest, and the view reads No comparisons after the last.
    await vscode.commands.executeCommand('gongjubao.closeComparison', { webviewSection: 'row', rowId: extension.comparisons.getChildren()[0]!.id, viewItem: 'compareRoot' });
    assert.deepEqual(await roots(), ['cmp-base ↔ Local | 4 files']);
    await vscode.commands.executeCommand('gongjubao.compare.closeAll');
    assert.deepEqual(await roots(), []);
  });

  it('follows an edit on the next refresh, opens a file\'s diff, and has its own tree/list toggle and Collapse All', async () => {
    const extension = await api();
    await compareWith('cmp-base', folderUri(''));
    assert.deepEqual(await roots(), ['cmp-base ↔ Local | 4 files']);
    write('src/ui/gone.ts', `export const gone = 'a line long enough for git to pair a rename of it';\n`);
    await waitFor(async () => (await roots())[0] === 'cmp-base ↔ Local | 3 files', 'the restored file to leave the root');

    // A file row's click: the side-by-side diff of the ref against the working tree.
    const all = (nodes: ReturnType<typeof extension.comparisons.getChildren>): typeof nodes =>
      nodes.flatMap((node) => [node, ...all(extension.comparisons.getChildren(node))]);
    const kept = all(extension.comparisons.getChildren()).find((node) => node.kind === 'row' && node.node.path === 'src/ui/kept.ts')!;
    const item = extension.comparisons.getTreeItem(kept);
    assert.equal(item.command?.command, 'gongjubao.openComparedFile');
    await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
    await waitFor(() => vscode.window.tabGroups.all.flatMap((group) => group.tabs).some((tab) => tab.label.includes('kept.ts')), 'kept.ts to open');

    await vscode.commands.executeCommand('gongjubao.compare.viewAsList');
    assert.deepEqual(await files(0, true), ['src/ui/kept.ts:modified', 'src/ui/new.ts:renamed<src/ui/old.ts', 'top.ts:modified']);
    // In a list the label is the whole path, as the Changes page's list has it, and so is a rename's old name.
    await waitFor(() => extension.comparePage.posted.at(-1)!.rows.some((row) => row.label === 'src/ui/new.ts'), 'the list drawn');
    assert.equal(extension.comparePage.posted.at(-1)!.rows.find((row) => row.label === 'src/ui/new.ts')!.description, '← src/ui/old.ts');
    assert.ok(extension.comparisons.getChildren(extension.comparisons.getChildren()[0]).every((node) => node.kind === 'row' && node.node.kind === 'file'));
    await vscode.commands.executeCommand('gongjubao.compare.viewAsTree');
    assert.equal(extension.comparisons.flattened, false);

    await vscode.commands.executeCommand('gongjubao.compare.collapseAll');
    await waitFor(() => extension.comparePage.posted.at(-1)!.rows.length === 1, 'only the root to stay drawn');
  });

  // The Compare view listed again only when the repository's state
  // changed, so an edit that left every status letter as it was (a modified file edited again) never reached it.
  it('lists again on an edit that leaves the status letters as they were', async () => {
    const extension = await api();
    // cmp-same: HEAD with top.ts as the working tree has it, so top.ts is not listed against it until it is edited.
    const index = join(root(), '.git', 'cmp-same-index');
    try {
      gitWithEnv({ GIT_INDEX_FILE: index }, 'read-tree', 'HEAD');
      const blob = git('hash-object', '-w', 'top.ts').trim();
      gitWithEnv({ GIT_INDEX_FILE: index }, 'update-index', '--cacheinfo', `100644,${blob},top.ts`);
      const tree = gitWithEnv({ GIT_INDEX_FILE: index }, 'write-tree').trim();
      git('branch', '-f', 'cmp-same', git('commit-tree', tree, '-p', 'HEAD', '-m', 'cmp same').trim());
    } finally {
      rmSync(index, { force: true });
    }
    await compareWith('cmp-same', folderUri(''));
    await waitFor(async () => (await roots()).length === 1, 'the comparison');
    assert.ok(!(await files(0)).includes('top.ts:modified'), `top.ts listed before the edit: ${JSON.stringify(await files(0))}`);
    const letters = statusOf('top.ts');
    write('top.ts', 'export const top = 3;\n');
    await quiesce(extension.repositories);
    // The control: the edit left top.ts's status letters as they were, so the repository's state did not change.
    assert.equal(statusOf('top.ts'), letters);
    await waitFor(async () => (await files(0)).includes('top.ts:modified'), `top.ts listed after the edit: ${JSON.stringify(await files(0))}`);
    await waitFor(() => extension.comparePage.posted.at(-1)!.rows.some((row) => row.label === 'top.ts'), 'top.ts drawn');
  });

  it('keeps opening one diff on a single file, with no root', async () => {
    const extension = await api();
    await compareWith('cmp-base', folderUri('top.ts'));
    await waitFor(() => vscode.window.tabGroups.all.flatMap((group) => group.tabs).some((tab) => tab.label.includes('top.ts')), 'top.ts to open');
    assert.deepEqual(extension.comparisons.getChildren(), []);
  });
});
