import * as assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as vscode from 'vscode';
import { api, git, gitWithEnv, reset, root, statusOf, waitFor, withSideBySideStyle, withWorkspaceSettings, write } from '../support/harness';
import type { BlameColumn } from '../../../src/core/blame/columns';
import { TabBlame, comparisonBlame } from '../../../src/diff/side-by-side-blame';
import type { GitExecutor } from '../../../src/git/executor';

/**
 * IT-BLM-031's view cases — each column blamed from what produced its index stage.
 *
 * @covers REQ-BLM-031, REQ-BLM-030
 *
 * Against the real git, through the views' hosts (their pages' half of the protocol): a plain
 * merge, a cherry-pick and a rebase pick (stage 1 is the picked commit's parent, not the merge
 * base), a revert (stage 3 is the reverted commit's parent), a rebase whose HEAD is the base or
 * older (`git blame X ^X` blames the working tree), a criss-cross merge, a side that renamed the
 * file and a stash pop (no incoming head). A column whose text is not its commit's version says
 * why, never another file's names. Then the side-by-side diff's left column at `<sha>~1`, and the three
 * hosts' `showCommit` with a value that is not a commit id, which must run nothing.
 */

type Panes = Readonly<Record<'ours' | 'theirs' | 'base' | 'merged', BlameColumn>>;
type Host = { receive(message: Record<string, unknown>): Promise<void>; lastBlame?: unknown };

const commit = (subject: string): string => {
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', subject);
  return git('rev-parse', 'HEAD').trim();
};
const conflicted = (run: () => void): void => {
  try { run(); } catch { /* the conflict is the point */ }
};

/** Open the merge view on `path` and ask for its blame, as the page's toggle does. */
async function mergeBlame(path = 'f.txt'): Promise<Panes> {
  // A merge view still open from the case before would be disposed after the new one has its data.
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const extension = await api();
  await extension.repositories.rescan();
  await waitFor(() => statusOf(path).includes('U') || statusOf(path) === 'AA', `${path} to be unmerged`);
  await vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.file(join(root(), path)));
  const editor = extension.mergeEditor as unknown as Host & { lastBlame?: Panes };
  await waitFor(() => extension.mergeEditor.lastData !== undefined, 'the merge view to open');
  await editor.receive({ type: 'blame' });
  assert.ok(editor.lastBlame, 'the merge view posted no blame');
  return editor.lastBlame;
}

/** A file in the scratch repository's git directory. */
const gitDir = (name: string): string => resolve(root(), git('rev-parse', '--git-dir').trim(), name);

/** Each row's commit, by name; '' for a row with none. A `why` column is its reason. */
const names = (column: BlameColumn, named: Record<string, string>): string[] | string =>
  'why' in column ? `why: ${column.why}` : column.rows.map((row) => (row.k ? named[row.k] ?? row.k.slice(0, 8) : ''));

describe('IT-BLM-031 — the merge view blames each column from the commit that produced its stage', function () {
  this.timeout(90_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    rmSync(gitDir('shallow'), { force: true });
    for (const args of [['merge', '--abort'], ['cherry-pick', '--abort'], ['revert', '--abort'], ['rebase', '--abort']]) {
      try { git(...args); } catch { /* not in that operation */ }
    }
    git('checkout', '-q', '--force', 'main');
    for (const branch of ['side', 'a', 'b']) { try { git('branch', '-D', branch); } catch { /* none */ } }
    try { git('stash', 'clear'); } catch { /* none */ }
    await reset();
  });

  it('a plain merge: each side its own lines since the base, the base column the base', async () => {
    write('f.txt', 'l1\nl2\nl3\n');
    const base = commit('base');
    git('checkout', '-q', '-b', 'side');
    write('f.txt', 'l1\nTHEIRS\nl3\n');
    const theirs = commit('theirs');
    git('checkout', '-q', 'main');
    write('f.txt', 'l1\nOURS\nl3\n');
    const ours = commit('ours');
    conflicted(() => git('merge', 'side'));
    const panes = await mergeBlame();
    const named = { [base]: 'base', [ours]: 'ours', [theirs]: 'theirs' };
    assert.deepEqual(names(panes.ours, named), ['', 'ours', '']);
    assert.deepEqual(names(panes.theirs, named), ['', 'theirs', '']);
    assert.deepEqual(names(panes.base, named), ['base', 'base', 'base']);
    assert.match(names(panes.merged, named) as string, /^why: /);
  });

  it('dates the side and base columns by committer time when `preferCommitDate` is on, or a leftover `blame.useCommitterTime`', async () => {
    const dated = (subject: string): string => {
      git('add', '-A');
      gitWithEnv({ GIT_AUTHOR_DATE: '2001-01-01T12:00:00Z', GIT_COMMITTER_DATE: '2020-06-15T12:00:00Z' }, 'commit', '-q', '--no-gpg-sign', '-m', subject);
      return git('rev-parse', 'HEAD').trim();
    };
    write('f.txt', 'l1\nl2\nl3\n');
    const base = dated('base');
    git('checkout', '-q', '-b', 'side');
    write('f.txt', 'l1\nTHEIRS\nl3\n');
    const theirs = dated('theirs');
    git('checkout', '-q', 'main');
    write('f.txt', 'l1\nOURS\nl3\n');
    const ours = dated('ours');
    conflicted(() => git('merge', 'side'));
    const year = (column: BlameColumn, commit: string): string | undefined =>
      'why' in column ? column.why : /\b(2001|2020)-/.exec(column.rows.find((row) => row.k === commit)?.h ?? '')?.[1];
    const config = vscode.workspace.getConfiguration('gongjubao');
    // The control: off, every column is dated by author time.
    const authored = await mergeBlame();
    assert.deepEqual([year(authored.ours, ours), year(authored.theirs, theirs), year(authored.base, base)], ['2001', '2001', '2001']);
    await config.update('preferCommitDate', true, vscode.ConfigurationTarget.Global);
    try {
      const committed = await mergeBlame();
      assert.deepEqual([year(committed.ours, ours), year(committed.theirs, theirs), year(committed.base, base)], ['2020', '2020', '2020']);
    } finally {
      await config.update('preferCommitDate', undefined, vscode.ConfigurationTarget.Global);
    }
    // A user's old Blame switch, while the new setting is unset.
    await withWorkspaceSettings({ 'gongjubao.blame.useCommitterTime': true }, async () => {
      const migrated = await mergeBlame();
      assert.deepEqual([year(migrated.ours, ours), year(migrated.theirs, theirs), year(migrated.base, base)], ['2020', '2020', '2020']);
    });
  });

  it('a cherry-pick: the base column is the picked commit\'s parent, as stage 1 is', async () => {
    write('f.txt', 'l1\nl2\nl3\n');
    const base = commit('base');
    git('checkout', '-q', '-b', 'side');
    write('f.txt', 'p1\np2\np3\nl1\nl2\nl3\n');
    const parent = commit('side: three lines on top');
    write('f.txt', 'p1\np2\np3\nl1\nPICKED\nl3\n');
    const picked = commit('side: the picked change');
    git('checkout', '-q', 'main');
    write('f.txt', 'l1\nOURS\nl3\n');
    const ours = commit('ours');
    conflicted(() => git('cherry-pick', picked));
    const panes = await mergeBlame();
    const named = { [base]: 'base', [parent]: 'parent', [picked]: 'picked', [ours]: 'ours' };
    // The control: the old code blamed `merge-base HEAD picked`, three rows of `base`.
    assert.deepEqual(names(panes.base, named), ['parent', 'parent', 'parent', 'base', 'base', 'base']);
    assert.deepEqual(names(panes.theirs, named), ['', '', '', '', 'picked', '']);
    assert.deepEqual(names(panes.ours, named), ['', 'ours', '']);
  });

  it('a cherry-pick of a root commit: no parent to find, the base column says why, the picked side is the root\'s (rootsweep)', async () => {
    // `<root>^` does not resolve; this proves the lookup tolerates it rather than failing the blame.
    write('f.txt', 'l1\nOURS\nl3\n');
    const ours = commit('ours');
    git('checkout', '-q', '--orphan', 'b');
    git('rm', '-rfq', '.');
    write('f.txt', 'l1\nPICKED\nl3\n');
    const picked = commit('a root elsewhere');
    git('checkout', '-q', '--force', 'main');
    conflicted(() => git('cherry-pick', picked));
    const panes = await mergeBlame();
    const named = { [picked]: 'picked', [ours]: 'ours' };
    assert.deepEqual(names(panes.theirs, named), ['picked', 'picked', 'picked']);
    assert.ok('why' in panes.base, `the base column blamed something: ${JSON.stringify(panes.base)}`);
  });

  it('a revert: the incoming side is not the reverted commit\'s text, so it says why', async () => {
    write('f.txt', 'l1\nl2\nl3\n');
    commit('base');
    write('f.txt', 'l1\nX\nl3\n');
    const reverted = commit('X');
    write('f.txt', 'l1\nY\nl3\n');
    const later = commit('Y');
    conflicted(() => git('revert', '--no-edit', reverted));
    const panes = await mergeBlame();
    const named = { [reverted]: 'X', [later]: 'Y' };
    // The control: the old code blamed X's own file since X, which fell back to the working tree
    // and named Y, an ours commit, on the incoming side.
    assert.match(names(panes.theirs, named) as string, /^why: .*not its commit/);
    assert.deepEqual(names(panes.ours, named), ['', 'Y', '']);
    assert.deepEqual((names(panes.base, named) as string[])[1], 'X');
  });

  it('a rebase pick onto the base or older: that side changed nothing, and no row is the working tree\'s', async () => {
    write('f.txt', 'l1\nl2\nl3\n');
    commit('A');
    write('f.txt', 'l1\nB\nl3\n');
    const b = commit('B');
    write('f.txt', 'l1\nC\nl3\n');
    const c = commit('C');
    // Reorder: C first, onto A, where its parent B is the base and HEAD (A) is older.
    conflicted(() => gitWithEnv({ GIT_SEQUENCE_EDITOR: "sed -i '1{h;d};2{G}'" }, 'rebase', '-i', 'HEAD~2'));
    const panes = await mergeBlame();
    const named = { [b]: 'B', [c]: 'C' };
    const ours = names(panes.ours, named);
    assert.ok(Array.isArray(ours) && ours.every((row) => row === ''), `ours has rows: ${JSON.stringify(ours)}`);
    assert.deepEqual(names(panes.theirs, named), ['', 'C', '']);
    assert.deepEqual((names(panes.base, named) as string[])[1], 'B');
  });

  it('a criss-cross merge: no line is named after a commit older than the merge bases', async () => {
    write('f.txt', 'l1\nl2\nl3\n');
    const r = commit('root');
    git('checkout', '-q', '-b', 'a');
    write('f.txt', 'A1\nl2\nl3\n');
    const a1 = commit('a1');
    git('checkout', '-q', '-b', 'b', r);
    write('f.txt', 'l1\nl2\nB1\n');
    const b1 = commit('b1');
    git('merge', '-q', '--no-edit', 'a');
    git('checkout', '-q', 'a');
    git('merge', '-q', '--no-edit', b1);
    write('f.txt', 'A1\nA3\nB1\n');
    const a3 = commit('a3');
    git('checkout', '-q', 'b');
    write('f.txt', 'A1\nB3\nB1\n');
    const b3 = commit('b3');
    git('checkout', '-q', 'a');
    conflicted(() => git('merge', 'b'));
    assert.equal(git('merge-base', '--all', 'HEAD', 'b').trim().split('\n').length, 2, 'not a criss-cross');
    const panes = await mergeBlame();
    const named = { [r]: 'root', [a1]: 'a1', [b1]: 'b1', [a3]: 'a3', [b3]: 'b3' };
    assert.deepEqual(names(panes.ours, named), ['', 'a3', '']);
    assert.deepEqual(names(panes.theirs, named), ['', 'b3', '']);
    // Stage 1 is git's merge of the two bases; a commit holding that text is blamed, else the column says why.
    const base = names(panes.base, named);
    if (Array.isArray(base)) assert.equal(base[0], 'a1', `the base names ${base[0]} on line 1, which a1 wrote`);
  });

  it('a shallow clone where the two sides have no merge base: both say why, none is named after the shallow tip', async () => {
    write('f.txt', 'l1\nl2\nl3\n');
    commit('base');
    git('checkout', '-q', '-b', 'side');
    write('f.txt', 'l1\nTHEIRS\nl3\n');
    const theirs = commit('theirs');
    git('checkout', '-q', 'main');
    write('f.txt', 'l1\nOURS\nl3\n');
    const ours = commit('ours');
    // What `clone --depth 1` of both branches leaves: each tip recorded as having no parents.
    writeFileSync(gitDir('shallow'), `${ours}\n${theirs}\n`);
    assert.equal(git('rev-parse', '--is-shallow-repository').trim(), 'true');
    conflicted(() => git('merge', '--allow-unrelated-histories', 'side'));
    const panes = await mergeBlame();
    // The control: 3749a0f5 blamed each side plainly, every line named after its shallow tip.
    assert.match(names(panes.ours, { [ours]: 'ours' }) as string, /^why: This clone is shallow/);
    assert.match(names(panes.theirs, { [theirs]: 'theirs' }) as string, /^why: This clone is shallow/);
  });

  it('a side that renamed the file, and a stash pop with no incoming head, say why; ours is still blamed', async () => {
    // Twenty lines, so git detects the rename and records the conflict under the new path.
    const twenty = (changed: string) => Array.from({ length: 20 }, (_, i) => (i === 9 ? changed : `line ${i + 1}`)).join('\n') + '\n';
    write('f.txt', twenty('line 10'));
    commit('base');
    git('checkout', '-q', '-b', 'side');
    git('mv', 'f.txt', 'g.txt');
    write('g.txt', twenty('THEIRS'));
    commit('theirs renames');
    git('checkout', '-q', 'main');
    write('f.txt', twenty('OURS'));
    const ours = commit('ours');
    conflicted(() => git('merge', 'side'));
    // git records the conflict under the renamed path; the side that kept the old name has no file there.
    const path = git('diff', '--name-only', '--diff-filter=U').trim();
    const renamed = await mergeBlame(path);
    const sides = [names(renamed.ours, { [ours]: 'ours' }), names(renamed.theirs, {})];
    assert.equal(sides.filter((side) => typeof side === 'string' && /renamed/.test(side)).length, 1, `not one side says renamed: ${JSON.stringify(sides)}`);
    assert.equal(sides.filter(Array.isArray).length, 1, `the other side is not blamed: ${JSON.stringify(sides)}`);

    git('merge', '--abort');
    git('checkout', '-q', '--force', 'main');
    write('f.txt', 'l1\nSTASHED\nl3\n');
    git('stash', 'push', '-q');
    write('f.txt', 'l1\nNOW\nl3\n');
    const now = commit('now');
    conflicted(() => git('stash', 'pop'));
    const popped = await mergeBlame();
    assert.match(names(popped.theirs, {}) as string, /^why: No incoming commit/);
    assert.match(names(popped.base, {}) as string, /^why: No commit is known to hold this base/, 'the stash base gives the renamed reason');
    assert.ok((names(popped.ours, { [now]: 'now' }) as string[]).includes('now'), 'ours is not blamed');
  });
});

describe('IT-BLM-030 — a side-by-side column at any revision spelling, and a page value that is not a commit runs nothing', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => reset());

  it('blames the left column of a commit\'s changes, given as `<sha>~1`', async () => {
    write('f.txt', 'l1\nl2\n');
    const first = commit('first');
    write('f.txt', 'l1\nCHANGED\n');
    const second = commit('second');
    type Last = { show: boolean; panes: readonly BlameColumn[] } | undefined;
    const sideBySide = (await api()).sideBySide as unknown as Host & { blame?: { last?: Last }; lastBlame?: Last; show(comparison: unknown): Promise<boolean> };
    // `lastBlame` was its earlier name, so the control run fails on the column, not on the name.
    const last = (): Last => sideBySide.blame?.last ?? sideBySide.lastBlame;
    await withSideBySideStyle(async () => {
      assert.ok(await sideBySide.show({ repositoryRoot: root(), path: 'f.txt', leftPath: 'f.txt', left: { kind: 'commit', rev: `${second}~1` }, right: { kind: 'commit', rev: second } }));
      await sideBySide.receive({ kind: 'blame', show: true });
    });
    const [left, right] = last()?.panes ?? [];
    assert.deepEqual(names(left as BlameColumn, { [first]: 'first' }), ['first', 'first'], 'the `~1` column has no blame (the control: the old code refused the spelling)');
    assert.deepEqual(names(right as BlameColumn, { [first]: 'first', [second]: 'second' }), ['first', 'second']);
    // A toggle value that is not `true` turns it off, not on.
    await sideBySide.receive({ kind: 'blame', show: 'yes' });
    assert.equal(last()?.show, false);
  });

  it('blames both columns of the unstaged and the staged changes, the Staged column on its own text', async () => {
    write('staged.txt', 'l1\nl2\nl3\n');
    const first = commit('first');
    write('staged.txt', 'l1\nSTAGED\nl3\n');
    git('add', '--', 'staged.txt');
    write('staged.txt', 'l1\nSTAGED\nl3\nLOCAL\n');
    type Last = { show: boolean; panes: readonly BlameColumn[] } | undefined;
    const sideBySide = (await api()).sideBySide as unknown as Host & { blame?: { last?: Last }; lastBlame?: Last; show(comparison: unknown): Promise<boolean> };
    const panes = async (left: unknown, right: unknown): Promise<string[][] | string[]> => {
      await withSideBySideStyle(async () => {
        assert.ok(await sideBySide.show({ repositoryRoot: root(), path: 'staged.txt', leftPath: 'staged.txt', left, right }));
        await sideBySide.receive({ kind: 'blame', show: true });
      });
      return ((sideBySide.blame?.last ?? sideBySide.lastBlame)?.panes ?? []).map((pane) => names(pane, { [first]: 'first' })) as string[][];
    };
    // The control: without the fix the Staged column was `why: The Staged column holds no commit`, on either side.
    assert.deepEqual(await panes({ kind: 'index' }, { kind: 'working' }), [['first', '', 'first'], ['first', '', 'first', '']], 'Show Diff: Staged | Local');
    assert.deepEqual(await panes({ kind: 'commit', rev: 'HEAD' }, { kind: 'index' }), [['first', 'first', 'first'], ['first', '', 'first']], 'staged changes: HEAD | Staged');
  });

  it('blames the Local column on the text it shows, so an unsaved line above shifts no row', async () => {
    // A file no earlier case opened, so the editor's document is read from disk now, not kept from before.
    write('unsaved.txt', 'l1\nl2\n');
    const first = commit('first');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(root(), 'unsaved.txt')));
    assert.equal(document.getText(), 'l1\nl2\n', 'the document is not the file just written');
    const insert = new vscode.WorkspaceEdit();
    insert.insert(document.uri, new vscode.Position(0, 0), 'UNSAVED\n');
    await vscode.workspace.applyEdit(insert);
    type Last = { show: boolean; panes: readonly BlameColumn[] } | undefined;
    const sideBySide = (await api()).sideBySide as unknown as Host & { blame?: { last?: Last }; lastBlame?: Last; show(comparison: unknown): Promise<boolean> };
    try {
      await withSideBySideStyle(async () => {
        assert.ok(await sideBySide.show({ repositoryRoot: root(), path: 'unsaved.txt', leftPath: 'unsaved.txt', left: { kind: 'commit', rev: 'HEAD' }, right: { kind: 'working' } }));
        await sideBySide.receive({ kind: 'blame', show: true });
      });
      const right = (sideBySide.blame?.last ?? sideBySide.lastBlame)?.panes[1] as BlameColumn;
      // The control: 3749a0f5 blamed the file on disk, so row 1 (the unsaved line) was named `first`.
      assert.deepEqual(names(right, { [first]: 'first' }), ['', 'first', 'first']);
    } finally {
      const undo = new vscode.WorkspaceEdit();
      undo.delete(document.uri, new vscode.Range(0, 0, 1, 0));
      await vscode.workspace.applyEdit(undo);
      await document.save();
    }
  });

  it('leaves a shallow clone\'s older lines unannotated and says so, never naming them after the shallow tip', async () => {
    write('f.txt', 'l1\nl2\n');
    commit('first');
    write('f.txt', 'l1\nCHANGED\n');
    const tip = commit('tip');
    // What `clone --depth 1` leaves: the tip recorded as having no parents, so plain blame gives it every line.
    writeFileSync(gitDir('shallow'), `${tip}\n`);
    try {
      assert.equal(git('rev-parse', '--is-shallow-repository').trim(), 'true');
      type Last = { show: boolean; panes: readonly BlameColumn[] } | undefined;
      const sideBySide = (await api()).sideBySide as unknown as Host & { blame?: { last?: Last }; lastBlame?: Last; show(comparison: unknown): Promise<boolean> };
      await withSideBySideStyle(async () => {
        assert.ok(await sideBySide.show({ repositoryRoot: root(), path: 'f.txt', leftPath: 'f.txt', left: { kind: 'commit', rev: 'HEAD' }, right: { kind: 'working' } }));
        await sideBySide.receive({ kind: 'blame', show: true });
      });
      const [left] = (sideBySide.blame?.last ?? sideBySide.lastBlame)?.panes ?? [];
      // The control: 168bf6ab named both lines `tip`, line 1 wrongly (`first` wrote it).
      assert.deepEqual(names(left as BlameColumn, { [tip]: 'tip' }), ['', '']);
      assert.match((left as { note?: string }).note ?? '', /^Shallow clone: lines older than the clone's oldest commit have no blame, because that history was not fetched\. Unshallow Repository fetches it\.$/);
    } finally {
      rmSync(gitDir('shallow'), { force: true });
    }
  });

  it('a redraw with blame on asks git to blame the working tree again, not the revision', async () => {
    write('redraw.txt', 'l1\nl2\n');
    commit('first');
    write('redraw.txt', 'l1\nl2\nl3\n');
    type Last = { show: boolean; panes: readonly BlameColumn[] } | undefined;
    const extension = await api();
    const sideBySide = extension.sideBySide as unknown as Host & { blame?: { last?: Last }; lastBlame?: Last; show(comparison: unknown): Promise<boolean>; refresh(): Promise<void> };
    const executor = extension.repositories.git as unknown as { run(args: readonly string[], ...rest: unknown[]): Promise<unknown> };
    const run = executor.run;
    const blames: string[][] = [];
    executor.run = function (args, ...rest) {
      if (args[0] === 'blame') blames.push([...args]);
      return run.call(this, args, ...rest);
    };
    // The page's `ready` is a redraw of its own (`refresh`), and it can arrive after the one counted
    // here: it is awaited first, so the count is the one redraw's (seen in full runs:
    // `ready` 150 ms after show, its working-tree blame inside the counted window).
    let ready: Promise<void> | undefined;
    const receive = sideBySide.receive;
    sideBySide.receive = function (message) {
      const handled = receive.call(this, message);
      if ((message as { kind?: unknown }).kind === 'ready') ready = handled;
      return handled;
    };
    let redraw: string[][] = [];
    try {
      await withSideBySideStyle(async () => {
        assert.ok(await sideBySide.show({ repositoryRoot: root(), path: 'redraw.txt', leftPath: 'redraw.txt', left: { kind: 'commit', rev: 'HEAD' }, right: { kind: 'working' } }));
        await waitFor(() => ready !== undefined, 'the side-by-side page to say it is ready');
        await ready;
        await sideBySide.receive({ kind: 'blame', show: true });
        blames.length = 0;
        await sideBySide.refresh();
        redraw = [...blames];
      });
    } finally {
      executor.run = run;
      delete (sideBySide as { receive?: unknown }).receive;
    }
    // The control: 168bf6ab blamed both columns on every redraw, the unchanged revision's included.
    assert.deepEqual(redraw.map((args) => args.includes('--contents') ? 'working' : 'revision'), ['working']);
    const [left] = (sideBySide.blame?.last ?? sideBySide.lastBlame)?.panes ?? [];
    assert.ok(left && 'rows' in left && left.rows.length === 2 && left.rows.every((row) => row.k), 'the cached revision column lost its rows');
  });

  it('says an untracked file is not in git yet, not that the clone is shallow', async () => {
    write('new.txt', 'only here\n');
    type Last = { show: boolean; panes: readonly BlameColumn[] } | undefined;
    const sideBySide = (await api()).sideBySide as unknown as Host & { blame?: { last?: Last }; lastBlame?: Last; show(comparison: unknown): Promise<boolean> };
    await withSideBySideStyle(async () => {
      assert.ok(await sideBySide.show({ repositoryRoot: root(), path: 'new.txt', leftPath: 'new.txt', left: { kind: 'commit', rev: 'HEAD' }, right: { kind: 'working' } }));
      await sideBySide.receive({ kind: 'blame', show: true });
    });
    const [left, right] = (sideBySide.blame?.last ?? sideBySide.lastBlame)?.panes ?? [];
    assert.match(names(left as BlameColumn, {}) as string, /^why: This side is empty/);
    // The control: 2c47edb6 gave the shallow-clone reason here.
    assert.match(names(right as BlameColumn, {}) as string, /^why: This file is not in git yet/);
  });

  it('runs nothing for a showCommit that is not an object id, in all three views', async () => {
    write('f.txt', 'l1\n');
    const id = commit('one');
    const extension = await api();
    // The the side-by-side view host acts on its page only while a comparison is shown.
    await withSideBySideStyle(async () => {
      await (extension.sideBySide as unknown as { show(comparison: unknown): Promise<boolean> }).show({ repositoryRoot: root(), path: 'f.txt', leftPath: 'f.txt', left: { kind: 'commit', rev: 'HEAD' }, right: { kind: 'working' } });
    });
    const hosts: [Host, string][] = [
      [extension.sideBySide as unknown as Host, 'kind'],
      [extension.threeWay as unknown as Host, 'type'],
      [extension.mergeEditor as unknown as Host, 'type'],
    ];
    const commands = vscode.commands as unknown as Record<string, unknown>;
    const execute = commands.executeCommand as typeof vscode.commands.executeCommand;
    const ran: unknown[][] = [];
    commands.executeCommand = async (command: string, ...rest: unknown[]) => {
      if (command === 'gongjubao.showCommitDetails') { ran.push(rest); return undefined; }
      return execute(command, ...rest);
    };
    try {
      for (const [host, key] of hosts) {
        for (const value of ['--output=/tmp/gongjubao-s1', 'HEAD', 42, { toString: () => id }]) await host.receive({ [key]: 'showCommit', commit: value });
      }
      assert.deepEqual(ran, [], 'a value that is not an object id ran Show Commit Details');
      // The control: an object id does run it, from each view.
      for (const [host, key] of hosts) await host.receive({ [key]: 'showCommit', commit: id });
    } finally {
      commands.executeCommand = execute;
    }
    assert.equal(ran.length, 3, `an object id did not run it from every view: ${JSON.stringify(ran)}`);
  });
});

/** @covers REQ-BLM-030 */
describe('IT-BLM-030 — a blame asked for a comparison no longer shown does not drop the shown one\'s', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());

  it('answers the shown comparison, and a stale ask after it gets nothing and changes nothing', async () => {
    // The intermittent IT-BLM-030/033 failures: a refresh of the comparison shown before (read before Show Diff
    // replaced it) asked for its blame after the new one's, so `newestOnly` dropped the new one's answer and then
    // the stale one was dropped too (no longer shown): the page kept the old comparison's columns.
    write('f.txt', 'l1\nl2\n');
    const first = commit('first');
    const extension = await api();
    const tab = new TabBlame();
    tab.show = true;
    const columns = comparisonBlame(root(), { path: 'f.txt', revision: { kind: 'commit', rev: 'HEAD' } }, { path: 'f.txt', revision: { kind: 'commit', rev: 'HEAD' } });
    const texts = ['l1\nl2\n', 'l1\nl2\n'];
    const git_ = extension.repositories.git as unknown as GitExecutor;
    const shown = tab.answer(git_, columns, texts, () => true);
    const stale = tab.answer(git_, columns, texts, () => false);
    const [answer, staleAnswer] = await Promise.all([shown, stale]);
    assert.equal(staleAnswer, undefined, 'the stale ask was answered');
    assert.ok(answer, 'the shown comparison got no blame');
    assert.deepEqual(tab.last?.panes.map((pane) => names(pane, { [first]: 'first' })), [['first', 'first'], ['first', 'first']]);
  });
});

/**
 * IT-BLM-033 — a line not committed yet is marked in the blame the host sends, on both sides
 * (REQ-BLM-033): the page reads it *Not Committed Yet* in the right column only.
 *
 * @covers REQ-BLM-033
 */
describe('IT-BLM-033 — the host marks the lines not committed yet', function () {
  this.timeout(90_000);
  beforeEach(async () => reset());

  it('marks the staged and the unstaged lines, apart from the lines with no blame', async () => {
    write('nc.txt', 'l1\nl2\nl3\n');
    const first = commit('first');
    write('nc.txt', 'l1\nSTAGED\nl3\n');
    git('add', '--', 'nc.txt');
    write('nc.txt', 'l1\nSTAGED\nl3\nLOCAL\n');
    type Last = { show: boolean; panes: readonly BlameColumn[] } | undefined;
    const sideBySide = (await api()).sideBySide as unknown as Host & { blame?: { last?: Last }; lastBlame?: Last; show(comparison: unknown): Promise<boolean> };
    const panes = async (left: unknown, right: unknown): Promise<unknown> => {
      await withSideBySideStyle(async () => {
        assert.ok(await sideBySide.show({ repositoryRoot: root(), path: 'nc.txt', leftPath: 'nc.txt', left, right }));
        await sideBySide.receive({ kind: 'blame', show: true });
      });
      return ((sideBySide.blame?.last ?? sideBySide.lastBlame)?.panes ?? []).map((pane) => ('why' in pane ? pane.why
        : pane.rows.map((row) => ((row as { u?: boolean }).u ? 'not committed' : row.k === first ? 'first' : row.k ? row.k.slice(0, 8) : ''))));
    };
    // The control: without the fix these rows were '' like a line with no blame.
    assert.deepEqual(await panes({ kind: 'index' }, { kind: 'working' }),
      [['first', 'not committed', 'first'], ['first', 'not committed', 'first', 'not committed']], 'Show Diff: Staged | Local');
    assert.deepEqual(await panes({ kind: 'commit', rev: 'HEAD' }, { kind: 'index' }),
      [['first', 'first', 'first'], ['first', 'not committed', 'first']], 'staged changes: HEAD | Staged');
  });
});

