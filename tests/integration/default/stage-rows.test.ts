import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, rowsFor, waitFor, statusOf, git } from '../support/harness';

/**
 * IT-CMT-021 — Stage and Unstage act on files, folders and whole sections.
 *
 * @covers REQ-CMT-021
 *
 * 78 new files under a new `docs/` folder are staged from the Changes view. The command
 * collects every file under a folder or section row, and the menu must offer Stage on those
 * rows too, not only on rows whose context value starts with `file`, or a folder row and the
 * Unversioned section have no Stage at all.
 */
describe('IT-CMT-021 — Stage and Unstage on file, folder and section rows', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  type Node = { kind: string; path: string; section?: string; children?: Node[] };
  const find = (nodes: readonly Node[], match: (node: Node) => boolean): Node | undefined => {
    for (const node of nodes) {
      if (match(node)) return node;
      const inner = find(node.children ?? [], match);
      if (inner) return inner;
    }
    return undefined;
  };

  it('offers Stage and Unstage on folder and section rows in the manifest', () => {
    const manifest = vscode.extensions.all.find((extension) => extension.id.endsWith('.gongjubao'))?.packageJSON;
    // The Changes view is a webview page since: its row menu is `webview/context`.
    const items = manifest.contributes.menus['webview/context'] as { command: string; when: string }[];
    const offered = (command: string, contextValue: string): boolean => {
      const when = items.find((item) => item.command === command)?.when ?? '';
      return new RegExp((when.match(/viewItem =~ \/(.+)\//) ?? [])[1] ?? '^$').test(contextValue);
    };
    for (const row of ['file.unversioned', 'file.modified', 'directory.unversioned', 'directory.unstaged',
      'section.unversioned', 'section.unstaged']) {
      assert.ok(offered('gongjubao.stage', row), `Stage should be offered on a "${row}" row`);
    }
    for (const row of ['file.added.staged', 'file.modified.staged', 'directory.staged', 'section.staged']) {
      assert.ok(offered('gongjubao.unstage', row), `Unstage should be offered on a "${row}" row`);
    }
    // Nothing to stage in Staged or Ignored, nothing to unstage outside Staged (DESIGN.md I40: a
    // staged file row offered Stage, and an unstaged one Unstage, because both read `file.<status>`).
    for (const row of ['file.modified.staged', 'file.added.staged', 'directory.staged', 'section.staged', 'section.ignored']) {
      assert.ok(!offered('gongjubao.stage', row), `Stage should not be offered on a "${row}" row`);
    }
    for (const row of ['file.modified', 'file.unversioned', 'directory.unversioned', 'section.unversioned', 'section.unstaged']) {
      assert.ok(!offered('gongjubao.unstage', row), `Unstage should not be offered on a "${row}" row`);
    }
  });

  it('marks a file row staged, unstaged or partly staged in its context value, so the menu offers what applies', async () => {
    const { changes } = await api();
    write('README.md', 'staged\n');
    git('add', 'README.md');
    const value = () => rowsFor(changes, 'README.md').map((row) => ({ section: row.section, value: (changes.getTreeItem(row) as vscode.TreeItem).contextValue }));
    await waitFor(() => JSON.stringify(value()) === JSON.stringify([{ section: 'staged', value: 'file.modified.staged' }]), `README.md staged: ${JSON.stringify(value())}`);
    write('README.md', 'staged, then changed again\n');
    // A partly staged file is one row, under Staged, offering both Stage and Unstage (REQ-CMT-092).
    await waitFor(() => JSON.stringify(value()) === JSON.stringify([{ section: 'staged', value: 'file.modified.partial' }]), `README.md partly staged: ${JSON.stringify(value())}`);
  });

  it('stages every file under a new folder from the folder row', async () => {
    const { changes } = await api();
    const paths = ['generated/functions/a.md', 'generated/functions/tests/b.md', 'generated/functions/tests/c.md'];
    for (const path of paths) write(path, `# ${path}\n`);
    await waitFor(() => paths.every((path) => rowsFor(changes, path).length > 0), 'the new files to be listed');

    const folder = find(changes.getChildren() as Node[], (node) =>
      node.kind === 'directory' && node.section === 'unversioned' && node.path.startsWith('generated'));
    assert.ok(folder, 'the Unversioned section should show the new folder as a row');

    await vscode.commands.executeCommand('gongjubao.stage', folder);
    for (const path of paths) assert.equal(statusOf(path), 'A ', `${path} should be staged`);

    const stagedFolder = (): Node | undefined => find(changes.getChildren() as Node[], (node) =>
      node.kind === 'directory' && node.section === 'staged' && node.path.startsWith('generated'));
    await waitFor(() => !!stagedFolder(), 'the folder to move to Staged');
    await vscode.commands.executeCommand('gongjubao.unstage', stagedFolder());
    for (const path of paths) assert.equal(statusOf(path), '??', `${path} should be unstaged again`);
  });

  it('stages and unstages 2000 files and odd names exactly, past the pathspec-file threshold', async function () {
    this.timeout(180_000);
    // Above ~30 kB of paths they go to git through --pathspec-from-file=- on stdin, NUL-joined;
    // without --pathspec-file-nul git read that as one line and acted on the first path only,
    // exit 0. Asserted from outside, by git: what is in the index, by exact name.
    const { changes } = await api();
    const big = Array.from({ length: 2000 }, (_, i) => `big/file-${String(i).padStart(4, '0')}-with-a-name-long-enough.txt`);
    const odd = ['odd/new\nline.txt', 'odd/with space.txt', 'odd/quo"te\'s.txt', 'odd/-dash.txt', 'odd/a*.txt'];
    const decoy = 'odd/ab.txt'; // a glob `a*.txt` would take it too; a literal path does not
    for (const path of [...big, ...odd, decoy]) write(path, `${path}\n`);
    const chosen = [...big, ...odd];
    await waitFor(() => chosen.every((path) => rowsFor(changes, path).length > 0), 'every new file to be listed', 60_000);
    const rows = chosen.map((path) => rowsFor(changes, path)[0]!);
    const staged = (): string[] => git('diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean).sort();

    await vscode.commands.executeCommand('gongjubao.stage', rows[0], rows);
    const afterStage = staged();
    assert.equal(afterStage.length, chosen.length, `staged ${afterStage.length} of ${chosen.length}: ${JSON.stringify(afterStage.slice(0, 3))}`);
    assert.ok(afterStage.every((path, index) => path === [...chosen].sort()[index]), 'exactly the chosen files are staged, by literal name');
    assert.equal(statusOf(decoy), '??', 'the decoy a glob would match stays untracked');

    // Unstage all but one: the next commit must not carry what the user unstaged.
    const keep = 'odd/with space.txt';
    await waitFor(() => chosen.every((path) => rowsFor(changes, path).some((row) => row.section === 'staged')),
      'every chosen file to show as staged', 60_000);
    const stagedRows = chosen.filter((path) => path !== keep)
      .map((path) => rowsFor(changes, path).find((row) => row.section === 'staged')!);
    await vscode.commands.executeCommand('gongjubao.unstage', stagedRows[0], stagedRows);
    const afterUnstage = staged();
    assert.deepEqual(afterUnstage.slice(0, 3), [keep], `only the one file left staged is in the index: ${afterUnstage.length} staged`);
    assert.equal(git('status', '--porcelain', '-z', '--untracked-files=all', '--', 'big').split('\0').filter((entry) => entry.startsWith('??')).length, 2000,
      'the 2000 unstaged files are untracked again');
  });

  it('stages the whole Unversioned section from its row', async () => {
    const { changes } = await api();
    write('one.txt', '1\n');
    write('two/three.txt', '3\n');
    await waitFor(() => rowsFor(changes, 'two/three.txt').length > 0, 'the new files to be listed');

    const section = find(changes.getChildren() as Node[], (node) =>
      node.kind === 'section' && node.section === 'unversioned');
    assert.ok(section, 'the Unversioned section should exist');

    await vscode.commands.executeCommand('gongjubao.stage', section);
    assert.equal(statusOf('one.txt'), 'A ');
    assert.equal(statusOf('two/three.txt'), 'A ');
  });
});

/**
 * IT-CMT-099 — Stage on a staged folder stages its partly staged files fully.
 *
 * @covers REQ-CMT-099
 *
 * A folder under Staged holds a partly staged file, a fully staged file and a staged deletion. Its row is
 * `directory.staged.partial`, and Stage on it (its +) runs `git add` on the partly staged file only: the fully staged
 * file stays as it is, and the staged deletion, which `git add` refuses (`pathspec did not match`), stays deleted.
 * The Staged section's row does the same. A folder with only fully staged files is `directory.staged`, as before.
 */
describe('IT-CMT-099 — Stage on a staged folder that holds a partly staged file', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  type Node = { kind: string; path: string; section?: string; children?: Node[] };
  const find = (nodes: readonly Node[], match: (node: Node) => boolean): Node | undefined => {
    for (const node of nodes) {
      if (match(node)) return node;
      const inner = find(node.children ?? [], match);
      if (inner) return inner;
    }
    return undefined;
  };

  async function partlyStagedFolder(): Promise<void> {
    write('deep/one/a.txt', 'a\n');
    write('deep/one/b.txt', 'b\n');
    write('deep/gone.txt', 'gone\n');
    git('add', 'deep');
    git('commit', '-q', '-m', 'deep');
    write('deep/one/a.txt', 'a staged\n');
    write('deep/one/b.txt', 'b staged\n');
    git('add', 'deep/one/a.txt', 'deep/one/b.txt');
    git('rm', '-q', 'deep/gone.txt');
    write('deep/one/a.txt', 'a staged, then changed again\n');
  }

  it('marks the folder and the section partly staged, and Stage on the folder stages the rest of its files only', async () => {
    const { changes } = await api();
    await partlyStagedFolder();
    const folder = (): Node | undefined => find(changes.getChildren() as Node[], (node) =>
      node.kind === 'directory' && node.section === 'staged' && node.path.startsWith('deep'));
    const value = (node: Node | undefined) => node && (changes.getTreeItem(node as never) as vscode.TreeItem).contextValue;
    await waitFor(() => statusOf('deep/one/a.txt') === 'MM' && value(folder()) === 'directory.staged.partial',
      () => `the folder to be partly staged: ${value(folder())} in ${JSON.stringify(changes.getChildren(), (key, v) => (key === 'entry' ? undefined : v)).slice(0, 1500)}`);
    const section = find(changes.getChildren() as Node[], (node) => node.kind === 'section' && node.section === 'staged');
    assert.equal(value(section), 'section.staged.partial');

    await vscode.commands.executeCommand('gongjubao.stage', folder());
    assert.equal(statusOf('deep/one/a.txt'), 'M ', 'the partly staged file is fully staged');
    assert.equal(statusOf('deep/one/b.txt'), 'M ', 'the fully staged file stays staged');
    assert.equal(statusOf('deep/gone.txt'), 'D ', 'the staged deletion stays staged');
    await waitFor(() => value(folder()) === 'directory.staged', `the folder to be fully staged: ${value(folder())}`);
  });

  it('stages the rest from the Staged section row too', async () => {
    const { changes } = await api();
    await partlyStagedFolder();
    write('top.txt', 'top\n');
    git('add', 'top.txt');
    const section = (): Node | undefined => find(changes.getChildren() as Node[], (node) => node.kind === 'section' && node.section === 'staged');
    await waitFor(() => (changes.getTreeItem(section() as never) as vscode.TreeItem | undefined)?.contextValue === 'section.staged.partial',
      'the Staged section to be partly staged');
    await vscode.commands.executeCommand('gongjubao.stage', section());
    assert.deepEqual(['deep/one/a.txt', 'deep/one/b.txt', 'deep/gone.txt', 'top.txt'].map(statusOf), ['M ', 'M ', 'D ', 'A ']);
  });
});
