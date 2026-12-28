import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, write, statusOf, root, waitFor, editorFor } from '../support/harness';
import { DiffProvider } from '../../../src/diff/content';
import { hunkPatchFor } from '../../../src/core/patch/build';
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The log's file actions that were missing from the menu.
 *
 * @covers REQ-LOG-112, REQ-APL-033
 *
 * `FILE_ACTIONS` listed `openAtRevision`, `revertFile` and `copyPath`, and the view filters
 * that list against the commands actually registered — so an entry with no registration is
 * dropped **silently**. All three were missing; a silent filter hides such a gap.
 */
describe('IT-LOG-112 — a file under a commit offers its own revision actions', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
  });

  /** A commit that changes one line of one file, and the hash that made it. */
  const commitAChange = (): string => {
    write('subject.txt', 'before\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'first');
    write('subject.txt', 'after\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'second');
    return git('rev-parse', 'HEAD').trim();
  };

  it('registers every action the menu offers, so none is silently dropped', async () => {
    // The regression pin for the *mechanism*, not for three names: a future action added to
    // FILE_ACTIONS without a registration would vanish from the menu with no error anywhere.
    const { FILE_ACTIONS } = await import('../../../src/core/log/files.js');
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = FILE_ACTIONS
      .map((action) => `gongjubao.${action.id}`)
      .filter((id) => !registered.has(id));
    assert.deepEqual(missing, [], `these file actions have no command: ${JSON.stringify(missing)}`);
  });

  /** Run `work` with warnings recorded and answered with `answer`. */
  async function answering(answer: string | undefined, work: () => Thenable<unknown>): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    const asked: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => { asked.push(text); return rest.find((item) => item === answer); };
    try {
      await work();
    } finally {
      window.showWarningMessage = saved;
    }
    return asked;
  }

  it('asks before reverting a commit\'s change to a file, and does nothing when declined', async () => {
    const extension = await api();
    const hash = commitAChange();
    await extension.repositories.rescan();
    const asked = await answering(undefined, () => vscode.commands.executeCommand('gongjubao.revertFile', hash, 'subject.txt'));
    assert.match(asked.join('\n'), new RegExp(`Revert the changes ${hash.slice(0, 12)} made to subject\\.txt\\?`), JSON.stringify(asked));
    assert.equal(readFileSync(join(root(), 'subject.txt'), 'utf8'), 'after\n', 'declined: the file is unchanged');
  });

  it('refuses while an editor has unsaved changes to the file, and writes nothing', async () => {
    const extension = await api();
    const hash = commitAChange();
    await extension.repositories.rescan();
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(join(root(), 'subject.txt')));
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'unsaved '));
    try {
      const asked = await answering('Revert', () => vscode.commands.executeCommand('gongjubao.revertFile', hash, 'subject.txt'));
      assert.match(asked.join('\n'), /subject\.txt has unsaved changes in an editor/, JSON.stringify(asked));
      assert.equal(readFileSync(join(root(), 'subject.txt'), 'utf8'), 'after\n', 'the file on disk is unchanged');
    } finally {
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  it('reverts that commit\'s change to that file, in the working tree only', async () => {
    const extension = await api();
    const hash = commitAChange();
    await extension.repositories.rescan();

    await answering('Revert', () => vscode.commands.executeCommand('gongjubao.revertFile', hash, 'subject.txt'));

    assert.equal(readFileSync(join(root(), 'subject.txt'), 'utf8'), 'before\n',
      'the revert did not restore the previous content');
    // Working tree only: unstaged, and HEAD has not moved.
    assert.equal(statusOf('subject.txt'), ' M', 'the revert staged or committed the change');
    assert.equal(git('rev-parse', 'HEAD').trim(), hash, 'the revert moved HEAD');
  });

  it('refuses rather than overwriting a local modification', async () => {
    // The requirement's constraint, and the reason this is not a one-liner. `git apply
    // --check -R` is asked first; a file the user has since edited is told about, not lost.
    const extension = await api();
    const hash = commitAChange();
    write('subject.txt', 'my own work\n');
    await extension.repositories.rescan();

    await answering('Revert', () => vscode.commands.executeCommand('gongjubao.revertFile', hash, 'subject.txt'));

    assert.equal(readFileSync(join(root(), 'subject.txt'), 'utf8'), 'my own work\n',
      'the revert discarded a local modification');
  });

  it('opens the file at that revision without touching the working tree', async () => {
    const extension = await api();
    const hash = commitAChange();
    await extension.repositories.rescan();

    await vscode.commands.executeCommand('gongjubao.openAtRevision', hash, 'subject.txt');

    const opened = vscode.window.visibleTextEditors.map((editor) => editor.document.uri.scheme);
    assert.ok(opened.includes('gongjubao-rev'), `opened ${JSON.stringify(opened)}`);
    assert.equal(readFileSync(join(root(), 'subject.txt'), 'utf8'), 'after\n',
      'opening a revision changed the file on disk');
  });
});

/**
 * IT-DIF-040 — a comparison invoked from the log compares that commit.
 *
 * @covers REQ-DIF-040, REQ-DIF-041
 *
 * Read off the **opened tab**, not off a spy. `vscode.diff` is the only thing these commands
 * do, and a `TabInputTextDiff` carries the two URIs it was given — so the left side's revision
 * is observable, and "compared HEAD instead of the commit" is a different value rather than an
 * absence. The reported symptom was that the command did nothing at all, which is the same
 * assertion with no tab.
 */
describe('IT-DIF-040 — comparisons from the log', function () {
  this.timeout(30_000);

  const left = (): vscode.Uri | undefined => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return input instanceof vscode.TabInputTextDiff ? input.original : undefined;
  };

  beforeEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('puts the right-clicked commit on the left, not HEAD', async () => {
    await api();
    // A file with a history: two commits, so "that commit" and HEAD are different answers and
    // the test can tell them apart. This is the control — with one commit it could not.
    writeFileSync(join(root(), 'traced.ts'), 'one\n');
    git('add', 'traced.ts');
    git('commit', '-m', 'first version of traced.ts');
    const older = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(root(), 'traced.ts'), 'two\n');
    git('add', 'traced.ts');
    git('commit', '-m', 'second version of traced.ts');
    const head = git('rev-parse', 'HEAD').trim();
    assert.notEqual(older, head, 'the control: the two revisions differ');

    await vscode.commands.executeCommand('gongjubao.compareWithLocal', older, 'traced.ts');
    await waitFor(() => left() !== undefined, 'a diff to open');

    const query = decodeURIComponent(left()?.query ?? '');
    assert.ok(query.includes(older), `the left side is not the invoking commit: ${query}`);
    assert.ok(!query.includes(head), `the left side is HEAD, which is the reported defect: ${query}`);
  });

  it('reaches the commit before it for Compare Before with Local', async () => {
    await api();
    const head = git('rev-parse', 'HEAD').trim();
    await vscode.commands.executeCommand('gongjubao.compareBeforeWithLocal', head, 'traced.ts');
    await waitFor(() => left() !== undefined, 'a diff to open');
    assert.ok(decodeURIComponent(left()?.query ?? '').includes(`${head}~1`),
      'Compare Before with Local did not reach the commit before the one invoked on');
  });

  it('opens nothing, and says so, when it cannot tell what to act on', async () => {
    // REQ-DIF-041. With no editor, no tree selection and no arguments there is nothing to
    // compare — and the command must not simply return, which is what all three "does
    // nothing" reports were.
    await api();
    await vscode.commands.executeCommand('gongjubao.compareWithLocal');
    assert.equal(left(), undefined, 'a diff opened against something the command invented');
  });

  it('refuses a path that leaves the repository, from the Log webview as from anywhere', async () => {
    // The working side of a diff is `Uri.file(root/path)`, and the Log's changed-files pane
    // posts `(hash, path)` with the path chosen by the sender. Measured on the old code in this
    // host: the message opened `../outside-s21.txt` as the right side of a native diff tab, and
    // as a side-by-side tab titled after it. Asserted after each message and before the control,
    // because a preview diff replaces the previous preview tab.
    const extension = await api();
    const head = git('rev-parse', 'HEAD').trim();
    const outside = join(root(), '..', 'outside-s21.txt');
    writeFileSync(outside, 'not yours\n');
    const shown = (): string[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs).flatMap((tab) => {
      const input = tab.input;
      if (input instanceof vscode.TabInputTextDiff) return [input.original.fsPath, input.modified.fsPath];
      return input instanceof vscode.TabInputText ? [input.uri.fsPath] : [tab.label];
    });
    const refused = (what: string) => assert.ok(!shown().some((path) => path.includes('outside-s21')),
      `${what} opened a file outside the repository: ${shown().join(', ')}`);
    try {
      await extension.graph.receive({ kind: 'fileAction', action: 'showDiff', hash: head, path: '../outside-s21.txt' });
      refused('the Log\'s Show Diff message');
      await extension.graph.receive({ kind: 'fileAction', action: 'compareWithLocal', hash: head, path: '../outside-s21.txt' });
      refused('the Log\'s Compare with Local message');
      await vscode.commands.executeCommand('gongjubao.compareWithLocal', head, '../outside-s21.txt');
      refused('Compare with Local invoked directly');
      // The control: the same message on a contained path opens a diff, so the absences above
      // are refusals and not a route that never reached the command.
      await extension.graph.receive({ kind: 'fileAction', action: 'showDiff', hash: head, path: 'traced.ts' });
      await waitFor(() => shown().some((path) => path.endsWith('traced.ts')), 'the control diff to open');
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('passes a file named like an option after `--` in every file action that reaches git (webfollow)', async () => {
    // A file whose name is an option: read as one, `--output=<file>` makes git write that file.
    const dashed = '--output=dashed-marker';
    const marker = join(root(), 'dashed-marker');
    write(dashed, 'before\n');
    git('add', '--', dashed);
    git('commit', '-q', '--no-gpg-sign', '-m', 'first');
    write(dashed, 'after\n');
    git('add', '--', dashed);
    git('commit', '-q', '--no-gpg-sign', '-m', 'second');
    const head = git('rev-parse', 'HEAD').trim();
    // The control: without `--` git takes the name as the option and writes the marker.
    git('log', '-1', '--format=%h', head, dashed);
    assert.ok(existsSync(marker), 'the control: git read the file name as --output');
    rmSync(marker);

    const extension = await api();
    const executor = extension.repositories.git as unknown as { run: (args: string[], options: unknown) => Promise<unknown> };
    const run = executor.run;
    const seen: string[][] = [];
    executor.run = (args, options) => {
      if (args.includes(dashed) || args.some((arg) => arg.endsWith(`:${dashed}`))) seen.push([...args]);
      return run.call(executor, args, options);
    };
    const window = vscode.window as unknown as Record<string, unknown>;
    const warning = window.showWarningMessage;
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Revert');
    try {
      for (const action of ['showDiff', 'compareWithLocal', 'openAtRevision', 'showHistory', 'annotate', 'revertFile']) {
        if (action === 'revertFile') {
          // Show History opens the panel that the Log is in. The Log hidden, so that Revert asks in the popup.
          await vscode.commands.executeCommand('workbench.action.closePanel');
          await waitFor(() => !(extension.graph as unknown as { questions: { canAsk: boolean } }).questions.canAsk, 'the Log to be hidden');
        }
        await extension.graph.receive({ kind: 'fileAction', action, hash: head, path: dashed } as never);
      }
      await waitFor(() => ['log', 'blame', 'show'].every((sub) => seen.some((args) => args.includes(sub))), `history, blame and the revert's show to reach git: ${JSON.stringify(seen)}`);
      await waitFor(() => readFileSync(join(root(), dashed), 'utf8') === 'before\n', 'the revert to land on the dashed file');
    } finally {
      executor.run = run;
      window.showWarningMessage = warning;
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
    for (const args of seen) {
      const at = args.indexOf(dashed);
      if (at === -1) continue; // `<rev>:<path>` is one argument, never an option
      assert.ok(args.slice(0, at).includes('--'), `the path is not after --: ${JSON.stringify(args)}`);
    }
    assert.ok(seen.some((args) => args.includes(dashed)), 'the control: some call passed the bare path');
    assert.equal(existsSync(marker), false, 'no git call read the file name as an option');
  });

  it('runs no command for any file action on a path that leaves the repository (webharden)', async () => {
    // Show Diff and Compare with Local refused it themselves; the other actions were handed
    // the raw path. The Log now refuses it once, before any action, and passes the contained form.
    const extension = await api();
    const head = git('rev-parse', 'HEAD').trim();
    const commands = vscode.commands as unknown as { executeCommand: (...args: unknown[]) => Thenable<unknown> };
    const original = commands.executeCommand;
    const ran: string[] = [];
    commands.executeCommand = (...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith('gongjubao.')) ran.push(`${args[0]} ${JSON.stringify(args.slice(1).filter((arg) => typeof arg === 'string'))}`);
      // Nothing is run: what the Log asks for is all this case looks at.
      return Promise.resolve(undefined);
    };
    try {
      for (const action of ['openAtRevision', 'copyPath', 'createPatch', 'revertFile', 'applyFileChanges', 'showHistory', 'annotate']) {
        await extension.graph.receive({ kind: 'fileAction', action, hash: head, path: '../outside-webharden.txt' } as never);
      }
      assert.deepEqual(ran, [], 'a file action outside the repository reached a command');
      // The control: a contained path does reach the command, so the empty list above is a refusal.
      await extension.graph.receive({ kind: 'fileAction', action: 'copyPath', hash: head, path: 'README.md' });
      assert.deepEqual(ran, [`gongjubao.copyPath ${JSON.stringify([head, 'README.md'])}`]);
    } finally {
      commands.executeCommand = original;
    }
  });
});

/**
 * IT-DIF-042, IT-DIF-043 — reviewing a whole change, and taking part of it.
 *
 * @covers REQ-DIF-042, REQ-DIF-043
 *
 * The files are listed in a root of the Compare view (REQ-DIF-114, which replaced the Changes pane's Compared
 * section), never a `TabInputTextMultiDiff`: the tabs on screen and the view's
 * rows *are* the requirement. The hunk apply is read back off the working tree with
 * `git diff`, because the only honest evidence that one hunk landed and two did not is the
 * file itself.
 */
describe('IT-DIF-042 — a multi-file change lists its files in the Compare view', function () {
  this.timeout(30_000);

  beforeEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    // One case's roots are not the next one's, whether it passed or not.
    await vscode.commands.executeCommand('gongjubao.compare.closeAll');
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  /** Every file under the Compare view's first root, by name. */
  const comparedNames = async (): Promise<string[]> => {
    const extension = await api();
    const walk = (nodes: ReturnType<typeof extension.comparisons.getChildren>): string[] => nodes.flatMap((node) =>
      node.kind === 'row' && node.node.kind === 'file' ? [node.node.label] : walk(extension.comparisons.getChildren(node)));
    return walk(extension.comparisons.getChildren().slice(0, 1)).sort();
  };

  it('lists every file the commit touched in the Compare view and opens one of them', async () => {
    const extension = await api();
    for (const name of ['one.ts', 'two.ts', 'three.ts', 'four.ts']) {
      writeFileSync(join(root(), name), `export const x = '${name}';\n`);
      git('add', name);
    }
    git('commit', '-m', 'four files at once');
    const hash = git('rev-parse', 'HEAD').trim();

    await vscode.commands.executeCommand('gongjubao.compareWithLocal', hash);
    const diffTabs = (): vscode.TabInputTextDiff[] => vscode.window.tabGroups.all
      .flatMap((group) => group.tabs.map((tab) => tab.input))
      .filter((input): input is vscode.TabInputTextDiff => input instanceof vscode.TabInputTextDiff);
    await waitFor(() => diffTabs().length === 1, 'one diff tab to open');

    // Read structurally, not with `instanceof`: `TabInputTextMultiDiff` is not in the pinned
    // `@types/vscode`. The multi-file editor is what the Compare view replaced.
    const multi = vscode.window.tabGroups.all.flatMap((group) => group.tabs)
      .filter((tab) => Array.isArray((tab.input as { textDiffs?: unknown } | undefined)?.textDiffs));
    assert.equal(multi.length, 0, 'the multi-file editor opened');

    // The commit's own list against the working tree, its hash shortened in the root's label; nothing in Changes.
    const [rootNode] = extension.comparisons.getChildren();
    assert.equal(String(extension.comparisons.getTreeItem(rootNode!).label), `${hash.slice(0, 8)} ↔ Local`);
    assert.deepEqual(await comparedNames(), ['four.ts', 'one.ts', 'three.ts', 'two.ts']);
    assert.ok(extension.changes.getChildren().every((node) => node.section !== 'compared'), 'a Compared section in Changes');
    // The first row in tree order is the one opened.
    assert.ok(diffTabs()[0]!.modified.path.endsWith('/four.ts'), `opened ${diffTabs()[0]!.modified.path}`);

    // A row's click opens that file: the row's own command.
    const two = extension.comparisons.getChildren(rootNode).find((node) => node.kind === 'row' && node.node.label === 'two.ts')!;
    const item = extension.comparisons.getTreeItem(two);
    assert.equal(item.command?.command, 'gongjubao.openComparedFile');
    await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff
      && (vscode.window.tabGroups.activeTabGroup.activeTab.input as vscode.TabInputTextDiff).modified.path.endsWith('/two.ts'),
    'two.ts to open');

    await vscode.commands.executeCommand('gongjubao.compare.closeAll');
    assert.deepEqual(extension.comparisons.getChildren(), [], 'a root stayed after Close All');
  });

  it('lists a root commit\'s files: what it touched against the empty tree (rootsweep)', async () => {
    // Before: the listing was `<root>~1` against the root, which does not exist, so nothing was listed.
    const extension = await api();
    git('checkout', '-q', '--orphan', 'lone');
    git('rm', '-rfq', '.');
    for (const name of ['r1.ts', 'r2.ts']) {
      writeFileSync(join(root(), name), `export const x = '${name}';\n`);
      git('add', name);
    }
    git('commit', '-q', '--no-gpg-sign', '-m', 'root');
    const hash = git('rev-parse', 'HEAD').trim();
    try {
      await vscode.commands.executeCommand('gongjubao.compareWithLocal', hash);
      await waitFor(() => extension.comparisons.getChildren().length === 1, 'the Compare view\'s root');
      assert.deepEqual(await comparedNames(), ['r1.ts', 'r2.ts']);
    } finally {
      await vscode.commands.executeCommand('gongjubao.compare.closeAll');
      git('checkout', '-q', '-f', 'main');
      git('branch', '-D', 'lone');
    }
  });

  it('opens a single-file change as a diff, not a one-row review window', async () => {
    // A review window listing one row is a worse answer than the diff itself.
    await api();
    writeFileSync(join(root(), 'alone.ts'), 'export const alone = 1;\n');
    git('add', 'alone.ts');
    git('commit', '-m', 'one file');
    const hash = git('rev-parse', 'HEAD').trim();

    await vscode.commands.executeCommand('gongjubao.compareWithLocal', hash);
    await waitFor(
      () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff,
      'a plain diff to open',
    );
  });
});

describe('IT-DIF-043 — applying part of a reviewed change', function () {
  this.timeout(30_000);

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    reset();
  });

  it('applies the hunk under the cursor and leaves the others alone', async () => {
    await api();
    // Three hunks, far enough apart that git keeps them separate: the whole point is that two
    // of them stay unapplied, which a single-hunk file could not show.
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`);
    writeFileSync(join(root(), 'three.txt'), `${lines.join('\n')}\n`);
    git('add', 'three.txt');
    git('commit', '-m', 'a file with room for three hunks');
    const base = git('rev-parse', 'HEAD').trim();

    const edited = [...lines];
    edited[2] = 'CHANGED near the top';
    edited[20] = 'CHANGED in the middle';
    edited[37] = 'CHANGED near the bottom';
    writeFileSync(join(root(), 'three.txt'), `${edited.join('\n')}\n`);
    git('add', 'three.txt');
    git('commit', '-m', 'three separate changes');
    const changed = git('rev-parse', 'HEAD').trim();

    // Back to the base content in the working tree, so applying a hunk forward has somewhere
    // to land and its effect is visible.
    git('checkout', base, '--', 'three.txt');
    git('reset', 'three.txt');

    const document = await vscode.workspace.openTextDocument(
      DiffProvider.uriFor({ repositoryRoot: root(), path: 'three.txt', revision: { kind: 'commit', rev: changed } }),
    );
    await vscode.commands.executeCommand(
      'vscode.diff',
      DiffProvider.uriFor({ repositoryRoot: root(), path: 'three.txt', revision: { kind: 'commit', rev: base } }),
      document.uri,
      'three.txt',
    );
    const editor = await editorFor(document.uri);
    // The middle change, by line: `selectionFromRanges` is 1-based, the editor is 0-based.
    editor.selection = new vscode.Selection(20, 0, 20, 0);

    await vscode.commands.executeCommand('gongjubao.applyHunk');
    await waitFor(
      () => readFileSync(join(root(), 'three.txt'), 'utf8').includes('CHANGED in the middle'),
      'the middle hunk to land in the working tree',
    );

    const after = readFileSync(join(root(), 'three.txt'), 'utf8');
    assert.ok(!after.includes('CHANGED near the top'), 'the first hunk was applied too');
    assert.ok(!after.includes('CHANGED near the bottom'), 'the third hunk was applied too');
    // REQ-DIF-043's constraint: an unstaged working-tree change, never a commit and never
    // staged. `--name-only` on the index would list it if anything had been staged.
    assert.equal(git('diff', '--cached', '--name-only').trim(), '',
      'the hunk was staged, which the requirement forbids');
    assert.equal(git('rev-parse', 'HEAD').trim(), changed, 'the apply created a commit');
  });

  it('reads the caret in the left pane by the left side\'s numbering', async () => {
    // Without the fix the command took the active pane's caret and
    // always read it as a right-hand line. Here the sides number differently — three lines are
    // added at the top — so old line 21 is new line 24, and the left pane's caret on it named
    // no change at all ("There is no change under the cursor to apply.").
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`);
    writeFileSync(join(root(), 'left.txt'), `${lines.join('\n')}\n`);
    git('add', 'left.txt');
    git('commit', '-m', 'a file whose sides will number differently');
    const base = git('rev-parse', 'HEAD').trim();
    const edited = ['added 1', 'added 2', 'added 3', ...lines];
    edited[23] = 'CHANGED in the middle';
    writeFileSync(join(root(), 'left.txt'), `${edited.join('\n')}\n`);
    git('add', 'left.txt');
    git('commit', '-m', 'three lines on top and one change below');
    const changed = git('rev-parse', 'HEAD').trim();
    git('checkout', base, '--', 'left.txt');
    git('reset', 'left.txt');

    const right = DiffProvider.uriFor({ repositoryRoot: root(), path: 'left.txt', revision: { kind: 'commit', rev: changed } });
    const left = DiffProvider.uriFor({ repositoryRoot: root(), path: 'left.txt', revision: { kind: 'commit', rev: base } });
    await vscode.commands.executeCommand('vscode.diff', left, right, 'left.txt');
    await editorFor(right);
    await vscode.commands.executeCommand('workbench.action.compareEditor.focusOtherSide');
    await waitFor(() => vscode.window.activeTextEditor?.document.uri.toString() === left.toString(),
      'the left pane to have the focus (the control: this is the case under test)');
    const pane = vscode.window.activeTextEditor as vscode.TextEditor;
    pane.selection = new vscode.Selection(20, 0, 20, 0); // old line 21, `line 20`

    await vscode.commands.executeCommand('gongjubao.applyHunk');
    await waitFor(() => readFileSync(join(root(), 'left.txt'), 'utf8').includes('CHANGED in the middle'),
      'the change under the left-pane caret to land in the working tree');
    assert.ok(!readFileSync(join(root(), 'left.txt'), 'utf8').includes('added 1'),
      'the hunk at the top came along');
  });

  it('reverts the hunk under the cursor out of the working tree, and only that one', async () => {
    // The other half of REQ-DIF-043: "apply or revert an individual hunk". The working tree
    // holds all three changes; reverting the middle one takes it back to the base line.
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`);
    writeFileSync(join(root(), 'revert.txt'), `${lines.join('\n')}\n`);
    git('add', 'revert.txt');
    git('commit', '-m', 'a file to revert a hunk of');
    const base = git('rev-parse', 'HEAD').trim();
    const edited = [...lines];
    edited[2] = 'CHANGED near the top';
    edited[20] = 'CHANGED in the middle';
    edited[37] = 'CHANGED near the bottom';
    writeFileSync(join(root(), 'revert.txt'), `${edited.join('\n')}\n`);
    git('add', 'revert.txt');
    git('commit', '-m', 'three changes to revert one of');
    const changed = git('rev-parse', 'HEAD').trim();

    const document = await vscode.workspace.openTextDocument(
      DiffProvider.uriFor({ repositoryRoot: root(), path: 'revert.txt', revision: { kind: 'commit', rev: changed } }),
    );
    await vscode.commands.executeCommand(
      'vscode.diff',
      DiffProvider.uriFor({ repositoryRoot: root(), path: 'revert.txt', revision: { kind: 'commit', rev: base } }),
      document.uri,
      'revert.txt',
    );
    const editor = await editorFor(document.uri);
    const content = () => readFileSync(join(root(), 'revert.txt'), 'utf8');

    // The control: a cursor on an unchanged line has no hunk, so nothing is reverted.
    editor.selection = new vscode.Selection(10, 0, 10, 0);
    await vscode.commands.executeCommand('gongjubao.revertHunk');
    assert.equal(content(), `${edited.join('\n')}\n`);

    editor.selection = new vscode.Selection(20, 0, 20, 0);
    // This failed once in three full runs and never alone. What the command said, and
    // which tab it saw, go into the failure so the next occurrence names its cause.
    const said: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage };
    window.showInformationMessage = async (text: string) => { said.push(`info: ${text}`); return undefined; };
    // Revert asks first; answered Revert here. The question itself is asserted below.
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => { said.push(`warning: ${text}`); return rest.find((item) => item === 'Revert'); };
    let activeTab = '';
    try {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      activeTab = input instanceof vscode.TabInputTextDiff ? `diff ${input.modified.toString()}` : String(input?.constructor?.name);
      // Which pane the command reads the caret from. Left is the candidate cause (10/10 alone,
      // right pane active in 30 of 30 openings, unloaded): its own caret, not the one set here.
      const active = vscode.window.activeTextEditor;
      activeTab += `; active pane: ${active === editor ? 'right, the one with the caret' : active?.document.uri.toString() === document.uri.toString() ? 'right, another editor' : active ? `left or other (${active.document.uri.toString()}, caret line ${active.selection.active.line})` : 'none'}`;
      // The release gate's failure (B, 4d38997): right pane, caret set, still "no change". So the
      // caret line before and after the command, every selection change while it ran, and
      // whether the two revisions' own diff has a hunk at line 21.
      const moves: string[] = [];
      const watching = vscode.window.onDidChangeTextEditorSelection((event) => {
        if (event.textEditor.document.uri.toString() === document.uri.toString()) {
          moves.push(`${event.selections[0]?.active.line} (${event.kind ?? 'api'})`);
        }
      });
      const caretBefore = editor.selection.active.line;
      try {
        await vscode.commands.executeCommand('gongjubao.revertHunk');
      } finally {
        watching.dispose();
      }
      const ownDiff = git('diff', '--no-textconv', base, changed, '--', 'revert.txt');
      activeTab += `; caret line ${caretBefore} before, ${editor.selection.active.line} after, moves during: [${moves.join(', ')}]`
        + `; the revisions' diff ${ownDiff.length} bytes, a hunk at line 21: ${hunkPatchFor(ownDiff, 'revert.txt', [{ start: 21, end: 21 }]) !== null}`;
      // A passing run that saw the race says so: the caret moved and the hunk was still reverted.
      if (moves.length > 0) console.log(`      IT-DIF-043 revert: the caret moved while the command ran: [${moves.join(', ')}]`);
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn });
    }
    await waitFor(() => content().includes('line 20\n'),
      `the middle hunk to be reverted (active tab: ${activeTab}; the command said: ${JSON.stringify(said)})`);
    assert.ok(said.some((text) => text.startsWith('warning: Revert this hunk in revert.txt?')), `Revert asked first: ${JSON.stringify(said)}`);
    assert.ok(content().includes('CHANGED near the top') && content().includes('CHANGED near the bottom'),
      'the other two hunks stay');
    assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'nothing was staged');
    assert.equal(git('rev-parse', 'HEAD').trim(), changed, 'no commit was made');
  });

  it('reverts a hunk of the Staged comparison against the index, never taking unstaged lines', async () => {
    // HEAD | index was read as `git diff HEAD` — HEAD against the working tree — so Revert This
    // Hunk took the unstaged lines next to the staged change with it (12 deleted).
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index}`);
    writeFileSync(join(root(), 'staged.txt'), `${lines.join('\n')}\n`);
    git('add', 'staged.txt');
    git('commit', '-m', 'a file with a staged change');
    const staged = [...lines];
    staged[5] = 'STAGED change';
    writeFileSync(join(root(), 'staged.txt'), `${staged.join('\n')}\n`);
    git('add', 'staged.txt');
    const unstaged = Array.from({ length: 12 }, (_, index) => `UNSTAGED ${index}`);
    const working = [...staged.slice(0, 6), ...unstaged, ...staged.slice(6)];
    writeFileSync(join(root(), 'staged.txt'), `${working.join('\n')}\n`);

    const index = await vscode.workspace.openTextDocument(
      DiffProvider.uriFor({ repositoryRoot: root(), path: 'staged.txt', revision: { kind: 'index' } }));
    await vscode.commands.executeCommand('vscode.diff',
      DiffProvider.uriFor({ repositoryRoot: root(), path: 'staged.txt', revision: { kind: 'commit', rev: 'HEAD' } }),
      index.uri, 'staged.txt (Staged)');
    const editor = await editorFor(index.uri);
    editor.selection = new vscode.Selection(5, 0, 5, 0);
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage };
    const answer = async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Revert');
    window.showInformationMessage = async () => undefined;
    window.showWarningMessage = answer;
    window.showErrorMessage = async () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.revertHunk');
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error });
    }
    const after = readFileSync(join(root(), 'staged.txt'), 'utf8');
    for (const line of unstaged) assert.ok(after.includes(`${line}\n`), `the unstaged "${line}" is still in the file`);
    assert.equal(after, `${working.join('\n')}\n`, 'the file on disk is untouched');
    // Review 2b: the right side is the index, so that is what the revert changes — the pane moves.
    assert.equal(git('show', ':staged.txt'), `${lines.join('\n')}\n`, 'the staged change is reverted in the index');
  });
});

/**
 * REQ-DIF-043 **in the diff REQ-DIF-042 opens from a multi-file comparison**.
 *
 * @covers REQ-DIF-042, REQ-DIF-043, REQ-DIF-045
 *
 * `IT-DIF-043` above opens a plain `vscode.diff` itself; this one reaches the diff the way a
 * user does, through Compare Versions on two commits. That opens the first compared file as one
 * diff, not the multi-file editor, whose sides the hunk actions could not read ("Open a diff and put
 * the cursor in the change you want to apply"), and this
 * proves the hunk actions find its two revisions there.
 */
describe('IT-DIF-043 — applying a hunk from a file of a multi-file comparison', function () {
  this.timeout(60_000);

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  it('applies the hunk under the caret in one row and leaves the others alone', async () => {
    await api();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    // Two files, so the comparison takes REQ-DIF-042's branch (the Compared section) rather
    // than the one-file diff — the branch this exercises. Three hunks in `alpha`,
    // far enough apart that git keeps them separate.
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`);
    write('alpha.txt', `${lines.join('\n')}\n`);
    write('beta.txt', 'untouched by the caret\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two files, room for three hunks');
    const base = git('rev-parse', 'HEAD').trim();

    const edited = [...lines];
    edited[2] = 'CHANGED near the top';
    edited[20] = 'CHANGED in the middle';
    edited[37] = 'CHANGED near the bottom';
    write('alpha.txt', `${edited.join('\n')}\n`);
    write('beta.txt', 'changed as well\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'three changes and a second file');
    const changed = git('rev-parse', 'HEAD').trim();

    // Back to the base content in the working tree, so a forward apply has somewhere to land.
    git('checkout', '-q', base, '--', 'alpha.txt', 'beta.txt');
    git('reset', '-q');

    await vscode.commands.executeCommand('gongjubao.compareVersions', base, changed);

    // REQ-DIF-042: two files list in the Compare view (REQ-DIF-114) and the first in tree
    // order, `alpha.txt`, opens as the one diff tab. The caret must be in alpha's diff, or the
    // assertions below would be measuring the wrong file.
    const alpha = (): vscode.TabInputTextDiff | undefined => {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return input instanceof vscode.TabInputTextDiff && input.modified.path.endsWith('alpha.txt') ? input : undefined;
    };
    await waitFor(() => alpha() !== undefined, 'the Compare view to open alpha.txt');
    await waitFor(() => {
      const caret = vscode.window.activeTextEditor?.document.uri.toString();
      return caret === alpha()?.modified.toString() || caret === alpha()?.original.toString();
    }, 'the alpha.txt diff to take the caret');

    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the control: an editor inside the diff is focused');
    // The middle change, by line: `selectionFromRanges` is 1-based, the editor is 0-based.
    editor.selection = new vscode.Selection(20, 0, 20, 0);

    await vscode.commands.executeCommand('gongjubao.applyHunk');
    await waitFor(
      () => readFileSync(join(root(), 'alpha.txt'), 'utf8').includes('CHANGED in the middle'),
      'the middle hunk to land in the working tree',
    );

    const after = readFileSync(join(root(), 'alpha.txt'), 'utf8');
    assert.ok(!after.includes('CHANGED near the top'), 'the first hunk was applied too');
    assert.ok(!after.includes('CHANGED near the bottom'), 'the third hunk was applied too');
    // The other row is a different file, and nothing about a hunk in this one may touch it.
    assert.equal(readFileSync(join(root(), 'beta.txt'), 'utf8'), 'untouched by the caret\n',
      'the other row of the window was patched as well');
    assert.equal(git('diff', '--cached', '--name-only').trim(), '',
      'the hunk was staged, which REQ-DIF-043 forbids');
    assert.equal(git('rev-parse', 'HEAD').trim(), changed, 'the apply created a commit');
  });
});

/**
 * IT-APL-024 — one file's change from a commit on another branch, applied to the working tree.
 *
 * @covers REQ-APL-024
 *
 * `applySelectedChangesArgs`, unused, would have run `git checkout <commit> -- <path>`: the
 * whole file replaced and staged. This is the commit's patch, forwards, nothing staged.
 */
describe('IT-APL-024 — Apply This File\'s Changes brings one file\'s part of a commit into the working tree', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    git('checkout', '-q', '--force', 'main');
    try {
      git('branch', '-D', 'donor');
    } catch {
      // Not created.
    }
    await reset();
  });

  /** `shared.txt` on main; `donor` changes its first line and adds `other.txt` in one commit. */
  function donor(): string {
    write('shared.txt', 'one\ntwo\nthree\nfour\nfive\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'shared');
    git('checkout', '-q', '-b', 'donor');
    write('shared.txt', 'ONE\ntwo\nthree\nfour\nfive\n');
    write('other.txt', 'not wanted\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'donor change');
    const hash = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    return hash;
  }

  it('applies that file\'s change over a local edit elsewhere in it, staging nothing and leaving the rest', async () => {
    const hash = donor();
    write('shared.txt', 'one\ntwo\nthree\nfour\nFIVE locally\n');
    const head = git('rev-parse', 'HEAD').trim();
    // It asks first; Apply answers.
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const asked: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => { asked.push(text); return rest.find((item) => item === 'Apply'); };
    try {
      await vscode.commands.executeCommand('gongjubao.applyFileChanges', hash, 'shared.txt');
    } finally {
      window.showWarningMessage = warn;
    }
    assert.match(asked.join('\n'), /Apply the changes [0-9a-f]{12} made to shared\.txt to the working tree\?/, JSON.stringify(asked));
    assert.equal(readFileSync(join(root(), 'shared.txt'), 'utf8'), 'ONE\ntwo\nthree\nfour\nFIVE locally\n',
      'the commit\'s line arrived and the local edit stayed — a checkout would have lost it');
    assert.equal(existsSync(join(root(), 'other.txt')), false, 'only the chosen file');
    assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'nothing staged');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'nothing committed');
  });

  it('refuses, naming the file, when the change does not fit, and changes nothing', async () => {
    const hash = donor();
    write('shared.txt', 'uno\ntwo\nthree\nfour\nfive\n');
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showErrorMessage;
    const errors: string[] = [];
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.applyFileChanges', hash, 'shared.txt');
    } finally {
      window.showErrorMessage = saved;
    }
    assert.equal(errors.length, 1);
    assert.match(errors[0] as string, /^Cannot apply shared\.txt: /);
    assert.equal(readFileSync(join(root(), 'shared.txt'), 'utf8'), 'uno\ntwo\nthree\nfour\nfive\n');
  });
});
