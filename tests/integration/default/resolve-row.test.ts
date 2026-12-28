import * as assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, git, gitWithEnv, root, statusOf, type ChangeRow, dropBackupRefs } from '../support/harness';

/**
 * The Changes tree's first row: Resolve Conflicts, the walk through the conflicted
 * files in the merge view, and Continue once none is left.
 *
 * @covers REQ-CNF-032, REQ-CNF-033
 *
 * The merge view's page is not reachable from tier 2, so Save and Stage is posted to the host as
 * the page posts it (`mergeEditor.receive`), and the tab is counted by the panels created.
 */

type Window = Record<string, unknown>;

// REQ-CNF-035: the operation header is above it, so the row is the first after any header.
const first = async (): Promise<ChangeRow | undefined> => (await api()).changes.getChildren().find((row) => row.kind !== 'operation');
const actionRow = async (): Promise<ChangeRow | undefined> => {
  const row = await first();
  return row?.kind === 'action' ? row : undefined;
};

/** Activate a row as a click does: run its command with its arguments. */
async function activate(row: ChangeRow): Promise<void> {
  const command = (await api()).changes.getTreeItem(row).command;
  assert.ok(command, 'the row has a command');
  await vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
}

/** Count the merge view's panels, so "the same tab" is measured. */
let panels = 0;
const create = vscode.window.createWebviewPanel;
function countPanels(): void {
  panels = 0;
  (vscode.window as unknown as Window).createWebviewPanel = (...args: Parameters<typeof create>) => {
    if (args[0] === 'gongjubao.mergeEditor') panels += 1;
    return create(...args);
  };
}

/** A merge that leaves each of `files` conflicted; a `.bin` file's sides are binary. */
async function mergeConflict(files: readonly string[]): Promise<void> {
  const each = (text: string): void => {
    for (const file of files) write(file, file.endsWith('.bin') ? `${text}\0\n` : `${text}\n`);
  };
  each('base');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'base');
  git('checkout', '-q', '-B', 'incoming');
  each('theirs');
  git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
  git('checkout', '-q', 'main');
  each('ours');
  git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
  try {
    git('merge', 'incoming');
  } catch {
    // The conflict is the point.
  }
  await (await api()).repositories.rescan();
  await waitFor(async () => (await actionRow())?.label === `Resolve Conflicts — ${files.length} ${files.length === 1 ? 'file' : 'files'}`,
    'the Resolve Conflicts row');
}

/** Save and Stage as the page posts it, for the file the page holds (or `path`). */
const saveAndStage = async (text = 'resolved\n', path?: string): Promise<void> => {
  const editor = (await api()).mergeEditor;
  await editor.receive({ type: 'save-stage', path: path ?? editor.lastData?.path, text, remaining: 0 });
};

/** Record the warnings and quick picks shown while `work` runs; each answered with nothing. */
async function recording(work: () => Promise<void>): Promise<string[]> {
  const window = vscode.window as unknown as Window;
  const [warn, pick] = [window.showWarningMessage, window.showQuickPick];
  const shown: string[] = [];
  window.showWarningMessage = async (text: string) => { shown.push(`warning: ${text}`); return undefined; };
  window.showQuickPick = async (items: unknown) => {
    shown.push(`pick: ${(await (items as Promise<{ label: string }[]>)).map((item) => item.label).join(', ')}`);
    return undefined;
  };
  try {
    await work();
  } finally {
    window.showWarningMessage = warn;
    window.showQuickPick = pick;
  }
  return shown;
}

/** Each suite's own afterEach: a root-level hook would run after every test of the label. */
async function cleanup(): Promise<void> {
  (vscode.window as unknown as Window).createWebviewPanel = create;
  const window = vscode.window as unknown as Window;
  const warn = window.showWarningMessage;
  window.showWarningMessage = async () => 'Exit';
  try {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  } finally {
    window.showWarningMessage = warn;
  }
  // `update-ref -d REBASE_HEAD`: git leaves it after a rebase whose last commit conflicted,
  // and `reset()` does not remove it.
  for (const args of [['merge', '--abort'], ['rebase', '--abort'], ['update-ref', '-d', 'REBASE_HEAD'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming'], ['branch', '-D', 'topic'], ['branch', '-D', 'up'], ['branch', '-D', 'work']]) {
    try {
      git(...args);
    } catch {
      // Already in that state.
    }
  }
  // Each Save and Stage keeps the file it replaces under refs/gongjubao/backup/.
  dropBackupRefs();
  await reset();
}

/** @covers REQ-CNF-032 */
describe('IT-CNF-032 — Resolve Conflicts, the first row of the Changes tree', function () {
  this.timeout(90_000);
  beforeEach(async () => reset());
  afterEach(cleanup);

  it('the control: with no conflict there is no row', async () => {
    write('plain.txt', 'changed\n');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await first()) !== undefined, 'a section for the change');
    assert.equal(await actionRow(), undefined);
  });

  it('reads "Resolve Conflicts — 3 files" above every section and opens the first file in the merge view', async () => {
    await mergeConflict(['a.txt', 'b.txt', 'c.txt']);
    const row = await actionRow();
    assert.ok(row);
    const item = (await api()).changes.getTreeItem(row);
    assert.equal(item.checkboxState, undefined, 'an action has no checkbox');
    assert.equal(item.accessibilityInformation?.role, 'button');
    assert.match(item.accessibilityInformation?.label ?? '', /^Resolve Conflicts — 3 files/);
    assert.ok(item.iconPath instanceof vscode.ThemeIcon);

    await activate(row);
    await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'a.txt', 'the merge view on a.txt');
  });
});

/** @covers REQ-CNF-033 */
describe('IT-CNF-033 — after Save and Stage the next conflict, then Continue', function () {
  this.timeout(120_000);
  beforeEach(async () => reset());
  afterEach(cleanup);

  it('walks a merge in one tab, then the last Save and Stage makes the merge commit by itself and the row goes (REQ-CNF-050)', async () => {
    await mergeConflict(['a.txt', 'b.txt']);
    countPanels();
    await activate((await actionRow()) as ChangeRow);
    await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'a.txt', 'a.txt in the merge view');

    await saveAndStage();
    assert.equal((await api()).mergeEditor.lastData?.path, 'b.txt', 'Save and Stage opened the next file');
    assert.equal(statusOf('a.txt'), 'M ', 'a.txt is staged');
    await saveAndStage();
    assert.equal(panels, 1, 'both files in the same tab');
    await waitFor(() => !existsSync(join(root(), '.git', 'MERGE_HEAD')), 'the merge to finish with no click');
    assert.equal(git('rev-list', '--parents', '-1', 'HEAD').trim().split(' ').length, 3, 'HEAD is a merge commit');
    // git's cleanup ran, as `merge --continue` does it; `commit --no-edit` kept the
    // "# Conflicts:" lines in the message.
    assert.doesNotMatch(git('log', '-1', '--format=%B'), /^#/m, 'no comment lines in the merge commit\'s message');
    await waitFor(async () => (await actionRow()) === undefined, 'the row to go');
  });

  it('walks on the same way from a file opened by its own row, not the Resolve Conflicts row', async () => {
    // On main the view closed after Save and Stage when it was opened from the file's row: the walk
    // was only the Resolve Conflicts row's.
    await mergeConflict(['a.txt', 'b.txt']);
    countPanels();
    await vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.file(join(root(), 'a.txt')));
    await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'a.txt', 'a.txt in the merge view');

    await saveAndStage();
    assert.equal(statusOf('a.txt'), 'M ', 'a.txt is staged');
    assert.equal((await api()).mergeEditor.lastData?.path, 'b.txt', 'Save and Stage opened the next file');
    await saveAndStage();
    assert.equal(panels, 1, 'both files in the same tab');
    await waitFor(() => !existsSync(join(root(), '.git', 'MERGE_HEAD')), 'the merge to finish with no click');
  });

  it('drops a second Save and Stage for the first file once the next one is open', async () => {
    await mergeConflict(['a.txt', 'b.txt', 'c.txt']);
    await activate((await actionRow()) as ChangeRow);
    await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'a.txt', 'a.txt in the merge view');
    await saveAndStage('a merged\n', 'a.txt');
    assert.equal((await api()).mergeEditor.lastData?.path, 'b.txt');
    // The double click's second message, from the page that held a.txt, arriving late.
    await saveAndStage('a merged\n', 'a.txt');
    assert.equal(statusOf('b.txt'), 'UU', 'b.txt is still unmerged');
    assert.match(readFileSync(join(root(), 'b.txt'), 'utf8'), /<<<<<<</, 'b.txt still holds its conflict');
    assert.equal((await api()).mergeEditor.lastData?.path, 'b.txt', 'the walk did not move on');
  });

  it('drops a second Save and Stage sent while the first is still being written (the busy flag)', async () => {
    await mergeConflict(['a.txt', 'b.txt']);
    await activate((await actionRow()) as ChangeRow);
    await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'a.txt', 'a.txt in the merge view');
    // The first Save and Stage carries conflict markers, so it stops on its modal question and is
    // still being written while the second click arrives.
    const window = vscode.window as unknown as Window;
    const warn = window.showWarningMessage;
    let answer: (value: undefined) => void = () => undefined;
    let asked = false;
    window.showWarningMessage = () => {
      asked = true;
      return new Promise((resolve) => { answer = resolve; });
    };
    try {
      const first = saveAndStage('<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\n', 'a.txt');
      await waitFor(() => asked, 'the first Save to ask about its markers');
      await saveAndStage('second click\n', 'a.txt');
      answer(undefined);
      await first;
    } finally {
      window.showWarningMessage = warn;
    }
    assert.equal(statusOf('a.txt'), 'UU', 'the second click staged nothing');
    assert.doesNotMatch(readFileSync(join(root(), 'a.txt'), 'utf8'), /second click/, 'nor wrote a.txt');
    assert.equal((await api()).mergeEditor.lastData?.path, 'a.txt', 'the walk did not move on');
  });

  it('passes over a file the merge view refuses, and with only those left opens the conflicts list', async () => {
    await mergeConflict(['a.bin', 'b.txt', 'c.bin']);
    const opened = await recording(async () => {
      await activate((await actionRow()) as ChangeRow);
      await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'b.txt', 'b.txt in the merge view');
    });
    assert.match(opened.join('\n'), /a\.bin is not text/, 'the user is told why a.bin was passed over');
    const after = await recording(async () => {
      await saveAndStage();
      await waitFor(async () => (await api()).mergeEditor.lastData === undefined, 'the merge view to close');
    });
    assert.match(after.join('\n'), /c\.bin is not text/);
    assert.match(after.join('\n'), /pick: .*a\.bin.*c\.bin|pick: .*c\.bin.*a\.bin/, 'the conflicts list offers the refused files');
    assert.equal(statusOf('b.txt'), 'M ');
  });

  it('does nothing for a repository root that names no open repository', async () => {
    await mergeConflict(['a.txt']);
    git('checkout', '--theirs', '--', 'a.txt');
    git('add', 'a.txt');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await actionRow())?.label === 'Continue Merge', 'Continue Merge');
    const shown = await recording(async () => {
      for (const named of ['/etc', '/nowhere/closed', 'relative', '-c', 42, { root: root() }, `${root()}/`]) {
        await vscode.commands.executeCommand('gongjubao.continueOperation', named);
        await vscode.commands.executeCommand('gongjubao.resolveConflicts', named);
      }
    });
    assert.ok(existsSync(join(root(), '.git', 'MERGE_HEAD')), 'the merge was not continued');
    assert.deepEqual(shown, [], 'nothing was asked or offered');
    // The control: named by its own root, Continue runs.
    await vscode.commands.executeCommand('gongjubao.continueOperation', root());
    assert.equal(existsSync(join(root(), '.git', 'MERGE_HEAD')), false, 'named by its root, Continue finished the merge');
  });

  it('Cancel in the second file ends the walk, the first file staged and the row on 1 file', async () => {
    await mergeConflict(['a.txt', 'b.txt']);
    await activate((await actionRow()) as ChangeRow);
    await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'a.txt', 'a.txt in the merge view');
    await saveAndStage();
    assert.equal((await api()).mergeEditor.lastData?.path, 'b.txt');

    await (await api()).mergeEditor.receive({ type: 'cancel', path: 'b.txt' });
    await waitFor(async () => (await api()).mergeEditor.lastData === undefined, 'the merge view to close');
    assert.equal(statusOf('a.txt'), 'M ');
    assert.equal(statusOf('b.txt'), 'UU');
    await waitFor(async () => (await actionRow())?.label === 'Resolve Conflicts — 1 file', 'the row on 1 file');
  });

  it('a rebase: two files, Continue Rebase by itself, and the next commit\'s conflict brings the row back', async () => {
    for (const file of ['a.txt', 'b.txt', 'c.txt']) write(file, 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'up');
    for (const file of ['a.txt', 'b.txt', 'c.txt']) write(file, 'up\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'up');
    git('checkout', '-q', '-B', 'topic', 'HEAD~1');
    write('a.txt', 'topic\n');
    write('b.txt', 'topic\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'topic 1');
    write('c.txt', 'topic\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'topic 2');
    try {
      git('rebase', 'up');
    } catch {
      // Stops on topic 1.
    }
    await (await api()).repositories.rescan();
    await waitFor(async () => (await actionRow())?.label === 'Resolve Conflicts — 2 files', 'the row on 2 files');

    await activate((await actionRow()) as ChangeRow);
    await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'a.txt', 'a.txt in the merge view');
    await saveAndStage();
    assert.equal((await api()).mergeEditor.lastData?.path, 'b.txt');
    // REQ-CNF-050: the last Save and Stage continues the rebase with no click.
    await saveAndStage();
    await waitFor(async () => (await actionRow())?.label === 'Resolve Conflicts — 1 file', 'the row back on the next commit\'s conflict');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'topic 1', 'the first commit is applied');
    assert.equal(statusOf('c.txt'), 'UU');

    // The last commit conflicted: before 2.98 git leaves REBASE_HEAD behind when it ends. The
    // rebase is over all the same, and the row goes.
    await activate((await actionRow()) as ChangeRow);
    await waitFor(async () => (await api()).mergeEditor.lastData?.path === 'c.txt', 'c.txt in the merge view');
    await saveAndStage();
    await waitFor(() => !existsSync(join(root(), '.git', 'rebase-merge')), 'the rebase to end with no click');
    await waitFor(async () => (await actionRow()) === undefined, 'the row to go once the rebase ended');
    // A REBASE_HEAD that stayed, whichever git ended the rebase. Written by git, not as a file: a reftable repository
    // keeps it as a ref.
    git('update-ref', 'REBASE_HEAD', 'HEAD');
    assert.notEqual(git('rev-parse', '--verify', 'REBASE_HEAD').trim(), '', 'the control: REBASE_HEAD is there');
    await (await api()).repositories.rescan();
    assert.equal(await actionRow(), undefined, 'a REBASE_HEAD that stayed is not an open rebase');
  });

  /** base: f "a"; c1: f "b"; c2: f "c"; c3: g. Rebasing c2 and c3 onto base (c1 dropped) conflicts on c2. */
  const reorderable = (): { c1: string; c2: string; c3: string } => {
    git('checkout', '-q', '-B', 'work');
    write('f.txt', 'a\n');
    git('add', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    const commit = (file: string, text: string, subject: string): string => {
      write(file, text);
      git('add', file);
      git('commit', '-q', '--no-gpg-sign', '-m', subject);
      return git('rev-parse', '--short', 'HEAD').trim();
    };
    return { c1: commit('f.txt', 'b\n', 'c1'), c2: commit('f.txt', 'c\n', 'c2'), c3: commit('g.txt', 'x\n', 'c3') };
  };
  const resolveF = async (): Promise<void> => {
    write('f.txt', 'c\n');
    git('add', 'f.txt');
    await (await api()).repositories.rescan();
    await waitFor(async () => (await actionRow())?.label === 'Continue Rebase', 'Continue Rebase');
  };

  it('a rebase planned in the rebase editor keeps its reworded message across a conflict stop', async () => {
    const { c1, c2, c3 } = reorderable();
    const extension = await api();
    const editor = extension.rebaseEditor as { edit: unknown };
    const edit = editor.edit;
    editor.edit = async () => ({ todo: `drop ${c1} c1\npick ${c2} c2\nreword ${c3} c3\n`, messages: [[c3, 'c3 reworded in the plan\n']] });
    try {
      await extension.repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.interactiveRebase', git('rev-parse', c1).trim());
    } finally {
      editor.edit = edit;
    }
    assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), 'the control: the plan stopped on c2\'s conflict');
    await resolveF();
    await activate((await actionRow()) as ChangeRow);
    assert.equal(existsSync(join(root(), '.git', 'rebase-merge')), false, 'the rebase ended');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'c3 reworded in the plan', 'the planned reword was applied');
  });

  it('a plan held for a rebase that was aborted does not answer the next one started at once', async () => {
    const { c1, c2, c3 } = reorderable();
    const extension = await api();
    const editor = extension.rebaseEditor as { edit: unknown };
    const edit = editor.edit;
    editor.edit = async () => ({ todo: `drop ${c1} c1\npick ${c2} c2\nreword ${c3} c3\n`, messages: [[c3, 'OLD PLAN c3\n']] });
    try {
      await extension.repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.interactiveRebase', git('rev-parse', c1).trim());
    } finally {
      editor.edit = edit;
    }
    assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), 'the control: the planned rebase stopped');
    // Aborted and the same rebase started again by hand, with no refresh between: the same onto,
    // head and todo, and a reword the user means to write in a terminal.
    git('rebase', '--abort');
    try {
      gitWithEnv({ GIT_SEQUENCE_EDITOR: "sed -i -e '/ c1$/d' -e 's/^pick \\(.*\\) c3$/reword \\1 c3/'" }, 'rebase', '-i', `${c1}^`);
    } catch {
      // Stops on c2's conflict.
    }
    await resolveF();
    const shown = await recording(async () => activate((await actionRow()) as ChangeRow));
    assert.match(shown.join('\n'), /Continue Rebase was not started: .*reword .* c3/, 'the new rebase\'s reword is not answered by the old plan');
    assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), 'the rebase is still in progress');
    assert.doesNotMatch(git('log', '--format=%s', '-3'), /OLD PLAN/, 'no commit took the old plan\'s message');
  });

  it('a rebase started elsewhere with a reword left is not continued without its editor', async () => {
    const { c1 } = reorderable();
    try {
      gitWithEnv({ GIT_SEQUENCE_EDITOR: "sed -i -e '/ c1$/d' -e 's/^pick \\(.*\\) c3$/reword \\1 c3/'" }, 'rebase', '-i', `${c1}^`);
    } catch {
      // Stops on c2's conflict.
    }
    assert.match(readFileSync(join(root(), '.git', 'rebase-merge', 'git-rebase-todo'), 'utf8'), /^reword .* c3$/m, 'the control: a reword is left');
    await resolveF();
    const shown = await recording(async () => activate((await actionRow()) as ChangeRow));
    assert.match(shown.join('\n'), /Continue Rebase was not started: .*reword .* c3.*git rebase --continue/);
    assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), 'the rebase is still in progress');
    assert.equal(statusOf('f.txt'), 'M ', 'the resolution is kept');
  });
});
