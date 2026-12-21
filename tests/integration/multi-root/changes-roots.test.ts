import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor, EXTENSION_ID, type ChangeRow } from '../support/harness';

/**
 * IT-CMT-101, IT-CMT-102 — repository roots in the Changes view, in a workspace of three repositories.
 *
 * @covers REQ-CMT-101, REQ-CMT-102
 *
 * Two repositories get changes and the third none, so "a root per repository with changes" and "none for the third"
 * are both claims that can fail. The layout is switched by the two commands of the view's `…` menu, which write
 * `gongjubao.changes.layout`; the tree and the page's rows are read after each switch.
 */
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
const settings = () => vscode.workspace.getConfiguration('gongjubao.changes');
type PageRow = { id: string; level: number; label: string; kind: string; name: string; expanded: boolean | null; slot?: number | null; count?: number | null; tracking?: string | null; prefix?: string | null };

describe('IT-CMT-101 / IT-CMT-102 — repository roots in the Changes view', function () {
  this.timeout(90_000);
  let roots: { root: string; workspacePath: string; label: string }[] = [];

  const page = async () => ((await api()).changesPage.posted[0]?.rows ?? []) as unknown as PageRow[];
  const top = async () => (await api()).changes.getChildren();
  const label = (row: ChangeRow) => row.label;

  before(async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    roots = repositories.all.map((repository) => ({ root: repository.root, workspacePath: repository.workspacePath,
      label: (repository as unknown as { identity: { label: string } }).identity.label }));
    const [first, second] = roots;
    writeFileSync(join(first!.root, 'roots-a.txt'), 'a\n');
    writeFileSync(join(second!.root, 'roots-b.txt'), 'b\n');
    git(second!.root, 'add', 'roots-b.txt');
    writeFileSync(join(second!.root, 'roots-c.txt'), 'c\n');
    await repositories.rescan();
    await waitFor(async () => (await top()).length > 0, 'the changes to show');
  });

  after(async () => {
    await settings().update('layout', undefined, vscode.ConfigurationTarget.Global);
    const [first, second] = roots;
    try { git(second!.root, 'rm', '-q', '--cached', 'roots-b.txt'); } catch { /* as it was */ }
    for (const path of [join(first!.root, 'roots-a.txt'), join(second!.root, 'roots-b.txt'), join(second!.root, 'roots-c.txt')]) rmSync(path, { force: true });
    await (await api()).repositories.rescan();
  });

  it('has no groupByRepository, and the layout setting is sections by default', () => {
    const declared = (vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.configuration as { properties: Record<string, unknown> }[])
      .flatMap((group) => Object.keys(group.properties));
    assert.ok(declared.includes('gongjubao.changes.layout'), 'the control: the settings are read');
    assert.ok(!declared.includes('gongjubao.changes.groupByRepository'), 'changes.groupByRepository still exists');
    assert.equal(settings().inspect('groupByRepository')?.defaultValue, undefined);
    assert.equal(settings().inspect('layout')?.defaultValue, 'sections');
  });

  it('IT-CMT-101: sections first (B) puts a root per repository with changes under each section, none for the third', async () => {
    const [first, second, third] = roots;
    await vscode.commands.executeCommand('gongjubao.showSectionsFirst');
    await waitFor(async () => (await top()).every((row) => row.kind === 'section'), 'sections at the top');
    const sections = await top();
    const { changes } = await api();
    const under = Object.fromEntries(sections.map((section) => [section.section, changes.getChildren(section).map((root) => [root.kind, root.label])]));
    assert.deepEqual(under.staged, [['repository', second!.label]]);
    // The Repositories view's order, by label.
    assert.deepEqual(under.unversioned, [first!, second!].map((each) => ['repository', each.label]).sort((a, b) => a[1]!.localeCompare(b[1]!)));
    assert.ok(!sections.flatMap((section) => changes.getChildren(section)).some((root) => root.label === third!.label), 'a root for the repository without changes');
    // B: a section's count is over every repository.
    assert.equal(sections.find((section) => section.section === 'unversioned')?.label, 'Unversioned Files (2)');
  });

  it('IT-CMT-101: the … menu offers the other layout only, on the setting', async () => {
    const menus = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON.contributes.menus['view/title'] as { command: string; when: string }[];
    const when = (command: string) => menus.find((entry) => entry.command === command)?.when;
    assert.equal(when('gongjubao.showRepositoriesFirst'), 'view == gongjubao.changes && gongjubao.changesTab != stashes && config.gongjubao.changes.layout != repositories');
    assert.equal(when('gongjubao.showSectionsFirst'), 'view == gongjubao.changes && gongjubao.changesTab != stashes && config.gongjubao.changes.layout == repositories');
  });

  it('IT-CMT-101: repositories first (A) puts a root per repository at the top with its own sections, kept in the settings', async () => {
    const [first, second] = roots;
    await vscode.commands.executeCommand('gongjubao.showRepositoriesFirst');
    // Kept across a reload: written to the user settings, as the workspace's hold no value for it.
    assert.equal(settings().inspect('layout')?.globalValue, 'repositories');
    await waitFor(async () => (await top()).every((row) => row.kind === 'repository'), 'roots at the top');
    const { changes } = await api();
    const rootOf = async (name: string) => (await top()).find((row) => row.label === name)!;
    assert.deepEqual((await top()).map(label), [first!.label, second!.label].sort((a, b) => a.localeCompare(b)));
    // A: a section's count is the root's repository's.
    assert.deepEqual(changes.getChildren(await rootOf(second!.label)).map(label), ['Staged (1)', 'Unversioned Files (1)']);
    assert.deepEqual(changes.getChildren(await rootOf(first!.label)).map(label), ['Unversioned Files (1)']);
    // The page draws the root with its slot and count, and Stage, Rollback and Stash on it.
    const row = (await page()).find((each) => each.kind === 'repository' && each.label === second!.label);
    assert.equal(row?.count, 2);
    assert.equal(typeof row?.slot, 'number');
  });

  it('IT-CMT-101: Stage on a root in A stages that repository\'s files and no other\'s', async () => {
    const [first, second] = roots;
    const { changes } = await api();
    const root = (await top()).find((row) => row.label === first!.label)!;
    await vscode.commands.executeCommand('gongjubao.stage', root);
    await waitFor(() => git(first!.root, 'status', '--porcelain', '--', 'roots-a.txt').startsWith('A '), () =>
      `roots-a.txt staged: ${git(first!.root, 'status', '--porcelain', '--', 'roots-a.txt')}`);
    assert.equal(git(second!.root, 'status', '--porcelain', '--', 'roots-c.txt').trim(), '?? roots-c.txt', 'the other repository\'s file was staged');
    git(first!.root, 'rm', '-q', '--cached', 'roots-a.txt');
    await (await api()).repositories.rescan();
    await waitFor(() => changes.getChildren().length > 0, 'the tree again');
  });

  it('IT-CMT-102: a root reads its name, branch and count, and no file row names its repository', async () => {
    const [, second] = roots;
    await waitFor(async () => (await page()).some((each) => each.kind === 'repository'), 'the roots drawn');
    const rows = await page();
    const root = rows.find((each) => each.kind === 'repository' && each.label === second!.label)!;
    const branch = git(second!.root, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
    assert.match(root.name, new RegExp(`^${second!.label}, branch ${branch}, (\\d+ (behind|ahead), )*2 changes$`), root.name);
    const files = rows.filter((each) => each.kind === 'file');
    assert.ok(files.length > 0);
    for (const file of files) {
      assert.ok(!roots.some((each) => file.name.split(', ').includes(each.label)), `${file.name} names its repository`);
    }
  });

  it('IT-CMT-102: a folded root stays folded across a refresh', async () => {
    const [, second] = roots;
    const { changesPage, repositories } = await api();
    const id = (await page()).find((each) => each.kind === 'repository' && each.label === second!.label)!.id;
    await changesPage.receive({ type: 'expand', id, open: false });
    await waitFor(async () => (await page()).find((each) => each.id === id)?.expanded === false, 'the root folded');
    writeFileSync(join(second!.root, 'roots-c.txt'), 'c changed\n');
    await repositories.rescan();
    await waitFor(async () => (await page()).length > 0, 'a redraw');
    const rows = await page();
    const at = rows.findIndex((each) => each.id === id);
    assert.equal(rows[at]?.expanded, false, 'the root opened again on a refresh');
    assert.ok(!(rows[at + 1] && rows[at + 1]!.level > rows[at]!.level), 'rows drawn under a folded root');
    await changesPage.receive({ type: 'expand', id, open: true });
  });

  it('IT-CMT-102: in B an operation header starts with its repository\'s name and carries its colour; in A it is under the root', async () => {
    const [, , third] = roots;
    const { changes, repositories } = await api();
    const was = git(third!.root, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
    const commit = (text: string) => { writeFileSync(join(third!.root, 'roots-op.txt'), text); git(third!.root, 'add', 'roots-op.txt'); git(third!.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', text); };
    try {
      git(third!.root, 'switch', '-qc', 'roots-op-a');
      commit('a\n');
      git(third!.root, 'switch', '-qc', 'roots-op-b', was);
      commit('b\n');
      try { git(third!.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', 'roots-op-a'); } catch { /* the conflict */ }
      assert.match(git(third!.root, 'status', '--porcelain'), /^(UU|AA) roots-op.txt/m, 'the control: a merge stopped on a conflict');
      await vscode.commands.executeCommand('gongjubao.showSectionsFirst');
      await repositories.rescan();
      await waitFor(async () => (await page()).some((each) => each.kind === 'operation'), 'the operation header drawn');
      const header = (await page()).find((each) => each.kind === 'operation')!;
      assert.equal(header.prefix, `${third!.label}:`, JSON.stringify(header));
      assert.equal(typeof header.slot, 'number', 'no colour on the header');
      assert.ok(header.name.startsWith(third!.label), header.name);
      await vscode.commands.executeCommand('gongjubao.showRepositoriesFirst');
      await waitFor(async () => (await top()).every((row) => row.kind === 'repository'), 'roots at the top');
      const root = (await top()).find((row) => row.label === third!.label)!;
      assert.equal(changes.getChildren(root)[0]?.kind, 'operation', 'A: the header is the first row under its root');
      await waitFor(async () => (await page()).find((each) => each.kind === 'operation')?.prefix === null, 'A: no name before the header');
    } finally {
      try { git(third!.root, 'merge', '--abort'); } catch { /* no merge */ }
      git(third!.root, 'switch', '-q', was);
      git(third!.root, 'branch', '-qD', 'roots-op-a', 'roots-op-b');
      await repositories.rescan();
    }
  });
});
