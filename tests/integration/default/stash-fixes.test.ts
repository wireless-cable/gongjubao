import * as assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, waitFor } from '../support/harness';
import { HISTORY_MENU, historyMenuInvocation } from '../../../src/core/history/protocol';
import { COMMIT_MENU } from '../../../src/core/log/commit-menu';
import { invocationFor } from '../../../src/core/log/menu';

/**
 * Stash Changes' options, Show Diff against the local file, and a partial patch.
 *
 * @covers REQ-SHV-001, REQ-SHV-007, REQ-SHV-022
 *
 * Each drives the command through its dialogs, stubbed, because the defects were in the
 * wiring between them: the argument builders were right and their unit tests passed.
 */
type Window = Record<string, unknown>;

/** Replace `vscode.window` functions for the length of `body`, then put them back. */
async function withStubs<T>(stubs: Record<string, unknown>, body: () => Thenable<T>): Promise<T> {
  const window = vscode.window as unknown as Window;
  const saved = Object.fromEntries(Object.keys(stubs).map((name) => [name, window[name]]));
  Object.assign(window, stubs);
  try {
    return await body();
  } finally {
    Object.assign(window, saved);
  }
}

/** A tracked file committed as `base`, so every case starts from a clean tree with one. */
function committed(path: string, content: string): void {
  write(path, content);
  git('add', '--', path);
  git('commit', '-q', '--no-gpg-sign', '-m', `add ${path}`);
}

describe('IT-SHV-025 — Stash Changes asks whether to include untracked files', function () {
  this.timeout(30_000);
  beforeEach(async () => {
    await reset();
    committed('tracked.txt', 'base\n');
  });
  afterEach(async () => {
    git('stash', 'clear');
    git('reset', '-q', '--hard', 'HEAD~1');
  });

  /** Stash with `tracked.txt` changed and `new.txt` untracked, choosing these options. */
  async function stash(options: string[]): Promise<void> {
    write('tracked.txt', 'changed\n');
    write('new.txt', 'untracked\n');
    await (await api()).repositories.rescan();
    await withStubs({
      showInputBox: async () => 'from the test',
      showQuickPick: async (items: Array<{ option: string }>, settings: { canPickMany?: boolean }) => {
        assert.equal(settings.canPickMany, true, 'the options are checkboxes');
        return items.filter((item) => options.includes(item.option));
      },
    }, () => vscode.commands.executeCommand('gongjubao.stashChanges'));
  }

  it('leaves untracked files alone by default, as git stash does', async () => {
    await stash([]);
    assert.equal(readFileSync(join(root(), 'tracked.txt'), 'utf8'), 'base\n');
    assert.ok(existsSync(join(root(), 'new.txt')), 'the untracked file is still there');
    git('clean', '-fdq');
  });

  it('stashes them when asked', async () => {
    await stash(['includeUntracked']);
    // Both halves: it is in the stash, and it is gone from disk. Under the literal pathspecs
    // every git process runs with, the first held and the second did not.
    assert.equal(git('show', 'stash@{0}^3:new.txt'), 'untracked\n');
    assert.ok(!existsSync(join(root(), 'new.txt')), 'the untracked file is gone from the working tree');
    git('stash', 'pop', '-q');
    assert.equal(readFileSync(join(root(), 'new.txt'), 'utf8'), 'untracked\n', 'and comes back on pop');
    git('clean', '-fdq');
  });
});

describe('IT-SHV-007 — Show Diff and Compare with Local, both in the stash\'s menu', function () {
  this.timeout(30_000);
  beforeEach(async () => {
    await reset();
    committed('s.txt', 'parent\n');
    write('s.txt', 'stashed\n');
    git('stash', 'push', '-q', '-m', 'one');
    write('s.txt', 'local\n');
  });
  afterEach(async () => {
    git('stash', 'clear');
    git('reset', '-q', '--hard', 'HEAD~1');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  /** Pick the only stash, then the menu entry `id`, and return the patch that opened. */
  async function shown(id: 'diff' | 'local'): Promise<string> {
    await withStubs({
      // The stash list has no ids: its first row. The menu: the entry asked for, or nothing.
      showQuickPick: async (items: Array<{ id?: string }>) => (items.some((item) => item.id) ? items.find((item) => item.id === id) : items[0]),
    }, () => vscode.commands.executeCommand('gongjubao.showStash'));
    await waitFor(() => vscode.window.activeTextEditor?.document.languageId === 'diff', `the diff of ${id} to open`);
    return vscode.window.activeTextEditor?.document.getText() ?? '';
  }

  it('Compare with Local compares the stash with the file as it is now', async () => {
    const patch = await shown('local');
    assert.match(patch, /^-stashed$/m);
    assert.match(patch, /^\+local$/m);
    assert.doesNotMatch(patch, /^-parent$/m, 'not the stash against its parent');
  });

  it('Show Diff shows the stash\'s own change, against its parent commit', async () => {
    const patch = await shown('diff');
    assert.match(patch, /^-parent$/m);
    assert.match(patch, /^\+stashed$/m);
  });
});

describe('IT-SHV-023 — a patch that applies in part: skip the failures, then roll back', function () {
  this.timeout(30_000);
  // `good.txt` takes its hunk; `bad.txt` has moved on, so its hunk fails.
  const patch = [
    'diff --git a/good.txt b/good.txt', '--- a/good.txt', '+++ b/good.txt', '@@ -1 +1 @@', '-one', '+ONE',
    'diff --git a/bad.txt b/bad.txt', '--- a/bad.txt', '+++ b/bad.txt', '@@ -1 +1 @@', '-two', '+TWO', '',
  ].join('\n');

  beforeEach(async () => {
    await reset();
    write('good.txt', 'one\n');
    write('bad.txt', 'something else\n');
    git('add', '--', 'good.txt', 'bad.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two files');
    await vscode.env.clipboard.writeText(patch);
  });
  afterEach(async () => {
    git('reset', '-q', '--hard', 'HEAD~1');
  });

  /** Apply from the clipboard, answering the modal with `answer` and the result with `then`. */
  async function apply(answer: string | undefined, then: string | undefined): Promise<string[]> {
    const asked: string[] = [];
    await withStubs({
      showQuickPick: async (items: Array<{ go?: boolean }>) => items.find((item) => item.go),
      showWarningMessage: async (text: string, options: { detail?: string }) => {
        asked.push(`${text} | ${options?.detail ?? ''}`);
        return answer;
      },
      showInformationMessage: async (text: string, options: { detail?: string }) => {
        asked.push(`${text} | ${options?.detail ?? ''}`);
        return then;
      },
    }, () => vscode.commands.executeCommand('gongjubao.applyPatchFromClipboard'));
    return asked;
  }

  it('asks abort-or-skip before anything is written, and abort writes nothing', async () => {
    const asked = await apply(undefined, undefined);
    assert.match(asked[0] ?? '', /bad\.txt/);
    assert.match(asked[0] ?? '', /Abort and Rollback applying patch or Skip this file\?/);
    assert.doesNotMatch(asked[0] ?? '', /have been applied successfully/, 'nothing has been applied yet');
    assert.equal(readFileSync(join(root(), 'good.txt'), 'utf8'), 'one\n');
  });

  it('applies the rest on Skip, and Rollback then undoes exactly that', async () => {
    const asked = await apply('Skip', 'Rollback');
    assert.match(asked[1] ?? '', /have been applied successfully, would you like to rollback them\?/);
    await waitFor(() => readFileSync(join(root(), 'good.txt'), 'utf8') === 'one\n', 'the rollback');
    assert.equal(readFileSync(join(root(), 'bad.txt'), 'utf8'), 'something else\n');
  });

  it('keeps what was applied when Rollback is not chosen', async () => {
    await apply('Skip', undefined);
    assert.equal(readFileSync(join(root(), 'good.txt'), 'utf8'), 'ONE\n');
  });
});

/**
 * IT-SHV-020 — Create Patch, to the clipboard and to a file, through the commands.
 *
 * @covers REQ-SHV-020
 *
 * The patch is compared with what git itself prints for the same source, so a pass means
 * the command chose the right source and direction, not that this test can spell a diff.
 */
describe('IT-SHV-020 — Create Patch writes git\'s own patch', function () {
  this.timeout(60_000);

  let directory: string;
  beforeEach(async () => {
    await reset();
    directory = mkdtempSync(join(tmpdir(), 'gongjubao-shv-020-'));
    committed('p.txt', 'before\n');
    await (await api()).repositories.rescan();
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const direction = (label: 'Normal' | 'Reverse') =>
    async (items: readonly { label: string }[]) => (await items).find((item) => item.label === label);
  const quiet = async () => undefined;

  it('copies the working tree\'s patch against HEAD to the clipboard', async () => {
    write('p.txt', 'after\n');
    await vscode.env.clipboard.writeText('sentinel');
    await withStubs({ showQuickPick: direction('Normal'), showInformationMessage: quiet },
      () => vscode.commands.executeCommand('gongjubao.createPatchToClipboard'));
    assert.equal(await vscode.env.clipboard.readText(), git('diff', 'HEAD', '--binary'));
  });

  it('copies one commit\'s patch when handed its hash', async () => {
    write('p.txt', 'committed change\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'a change');
    const hash = git('rev-parse', 'HEAD').trim();
    await withStubs({ showQuickPick: direction('Normal'), showInformationMessage: quiet },
      () => vscode.commands.executeCommand('gongjubao.createPatchToClipboard', hash));
    assert.equal(await vscode.env.clipboard.readText(), git('diff', `${hash}^`, hash, '--binary'));
  });

  it('copies a root commit\'s patch: its files against the empty tree (rootsweep)', async () => {
    // Before: `git diff <root>^ <root>`, which fails, so the command said there was nothing to put in a patch.
    git('checkout', '-q', '--orphan', 'lone');
    git('rm', '-rfq', '.');
    write('r.txt', 'root\n');
    git('add', '--', 'r.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'root');
    const hash = git('rev-parse', 'HEAD').trim();
    const empty = git('hash-object', '-t', 'tree', '/dev/null').trim();
    try {
      await vscode.env.clipboard.writeText('sentinel');
      const said: string[] = [];
      await withStubs({ showQuickPick: direction('Normal'), showInformationMessage: async (text: string) => { said.push(text); return undefined; } },
        () => vscode.commands.executeCommand('gongjubao.createPatchToClipboard', hash));
      assert.equal(await vscode.env.clipboard.readText(), git('diff', empty, hash, '--binary'), JSON.stringify(said));
      assert.match(await vscode.env.clipboard.readText(), /^\+\+\+ b\/r\.txt$/m);
    } finally {
      git('checkout', '-q', '-f', 'main');
      git('branch', '-D', 'lone');
    }
  });

  it('writes the reversed patch to the file the save dialog names', async () => {
    write('p.txt', 'after\n');
    const destination = vscode.Uri.file(join(directory, 'out.patch'));
    await withStubs({
      showQuickPick: direction('Reverse'), showInformationMessage: quiet, showSaveDialog: async () => destination,
    }, () => vscode.commands.executeCommand('gongjubao.createPatch'));
    assert.equal(readFileSync(destination.fsPath, 'utf8'), git('diff', 'HEAD', '--binary', '-R'));
  });

  it('writes nothing when the save dialog is cancelled, or when there is nothing to patch — the controls', async () => {
    write('p.txt', 'after\n');
    await withStubs({
      showQuickPick: direction('Normal'), showInformationMessage: quiet, showSaveDialog: async () => undefined,
    }, () => vscode.commands.executeCommand('gongjubao.createPatch'));
    assert.deepEqual(readdirSync(directory), []);

    git('checkout', '--', 'p.txt');
    await vscode.env.clipboard.writeText('sentinel');
    const said: string[] = [];
    await withStubs({
      showQuickPick: direction('Normal'),
      showInformationMessage: async (text: string) => { said.push(text); return undefined; },
    }, () => vscode.commands.executeCommand('gongjubao.createPatchToClipboard'));
    assert.equal(await vscode.env.clipboard.readText(), 'sentinel');
    assert.deepEqual(said, ['There is nothing to put in a patch.']);
  });
});

/**
 * IT-SHV-022 — Apply Patch, from a file and from the clipboard, end to end.
 *
 * @covers REQ-SHV-021
 *
 * IT-SHV-021 shows the preview stops a write while unanswered; this answers it. The patch is
 * git's, made and then undone, so the only way the file changes back is the command applying it.
 */
describe('IT-SHV-022 — Apply Patch, answered', function () {
  this.timeout(60_000);

  let directory: string;
  let patch: string;
  beforeEach(async () => {
    await reset();
    directory = mkdtempSync(join(tmpdir(), 'gongjubao-shv-022-'));
    committed('q.txt', 'before\n');
    write('q.txt', 'after\n');
    patch = git('diff', '--', 'q.txt');
    git('checkout', '--', 'q.txt');
    await (await api()).repositories.rescan();
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const answer = (go: boolean) =>
    async (items: readonly { go?: boolean }[]) => (await items).find((item) => item.go === go);
  const content = () => readFileSync(join(root(), 'q.txt'), 'utf8');

  it('applies the file the open dialog names, after the preview is accepted', async () => {
    const file = join(directory, 'q.patch');
    writeFileSync(file, patch, 'utf8');
    await withStubs({
      showOpenDialog: async () => [vscode.Uri.file(file)], showQuickPick: answer(true), showInformationMessage: async () => undefined,
    }, () => vscode.commands.executeCommand('gongjubao.applyPatch'));
    assert.equal(content(), 'after\n');
  });

  it('applies the clipboard\'s patch, after the preview is accepted', async () => {
    await vscode.env.clipboard.writeText(patch);
    await withStubs({ showQuickPick: answer(true), showInformationMessage: async () => undefined },
      () => vscode.commands.executeCommand('gongjubao.applyPatchFromClipboard'));
    assert.equal(content(), 'after\n');
  });

  it('writes nothing when the preview is cancelled — the control', async () => {
    const file = join(directory, 'q.patch');
    writeFileSync(file, patch, 'utf8');
    await withStubs({ showOpenDialog: async () => [vscode.Uri.file(file)], showQuickPick: answer(false) },
      () => vscode.commands.executeCommand('gongjubao.applyPatch'));
    assert.equal(content(), 'before\n');
  });
});

/**
 * IT-SHV-024 — Save Patch… on a commit.
 *
 * @covers REQ-SHV-020
 *
 * From a file's History the History menu runs `gongjubao.saveCommitPatch` with the commit and the
 * file's URI (`historyMenuInvocation`). The saved patch must touch that file only, be in
 * `git format-patch` form, and `git am` of it on the parent must recreate the commit with its
 * author and message. The control is what the History's Create Patch did before: it read the
 * Changes tree's selection, not the History's file, so its patch held both files and had no
 * author to keep.
 */
describe('IT-SHV-024 — Save Patch… on a commit, scoped to the History\'s file, applies with git am', function () {
  this.timeout(30_000);
  let directory = '';
  beforeEach(async () => {
    await reset();
    directory = mkdtempSync(join(tmpdir(), 'it-shv-024-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const normal = async (items: readonly { label: string }[]) => (await items).find((item) => item.label === 'Normal');

  it('writes that file\'s change only, named <short hash>-<slug>.patch, and git am recreates the commit', async () => {
    await api();
    committed('one.txt', 'base\n');
    committed('two.txt', 'base\n');
    write('one.txt', 'changed\n');
    write('two.txt', 'changed\n');
    git('add', '-A');
    git('-c', 'user.name=Ada Author', '-c', 'user.email=ada@example.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'Both files: one and two');
    const hash = git('rev-parse', 'HEAD').trim();
    const file = vscode.Uri.file(join(root(), 'one.txt')).toString();

    let offered: vscode.Uri | undefined;
    const said: string[] = [];
    await withStubs({
      showQuickPick: normal,
      showSaveDialog: async (options: vscode.SaveDialogOptions) => {
        offered = options.defaultUri;
        return vscode.Uri.file(join(directory, 'saved.patch'));
      },
      showInformationMessage: async (text: string) => { said.push(text); return undefined; },
    }, () => vscode.commands.executeCommand('gongjubao.saveCommitPatch', hash, file));

    assert.equal(offered?.path.split('/').at(-1), `${hash.slice(0, 8)}-both-files-one-and-two.patch`);
    const patch = readFileSync(join(directory, 'saved.patch'), 'utf8');
    assert.deepEqual(patch.match(/^diff --git .*$/gm), ['diff --git a/one.txt b/one.txt'], 'the patch is not that file\'s only');
    assert.match(patch, /^From: Ada Author <ada@example\.invalid>$/m, 'not in format-patch form');
    assert.ok(said.some((text) => text.includes('git am')), `the success message names no apply command: ${JSON.stringify(said)}`);

    // git am on the parent recreates the commit, with its author and message.
    git('checkout', '-q', '--detach', `${hash}^`);
    try {
      git('-c', 'user.name=Someone Else', '-c', 'user.email=else@example.invalid', 'am', '-q', join(directory, 'saved.patch'));
      assert.equal(git('log', '-1', '--format=%an|%s').trim(), 'Ada Author|Both files: one and two');
      assert.equal(git('show', '--format=', '--name-only', 'HEAD').trim(), 'one.txt');
    } finally {
      git('checkout', '-q', '-');
    }
  });

  it('saves a root commit\'s reversed patch: applying it removes the root\'s file (rootsweep)', async () => {
    // Before: `git diff -R <root>^ <root>`, which fails: nothing to put in a patch.
    await api();
    git('checkout', '-q', '--orphan', 'lone');
    git('rm', '-rfq', '.');
    write('r.txt', 'root\n');
    git('add', '--', 'r.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'root');
    const hash = git('rev-parse', 'HEAD').trim();
    const empty = git('hash-object', '-t', 'tree', '/dev/null').trim();
    const reverse = async (items: readonly { label: string }[]) => (await items).find((item) => item.label === 'Reverse');
    const said: string[] = [];
    try {
      await withStubs({ showQuickPick: reverse, showSaveDialog: async () => vscode.Uri.file(join(directory, 'back.patch')),
        showInformationMessage: async (text: string) => { said.push(text); return undefined; } },
      () => vscode.commands.executeCommand('gongjubao.saveCommitPatch', hash, vscode.Uri.file(join(root(), 'r.txt')).toString()));
      assert.equal(readFileSync(join(directory, 'back.patch'), 'utf8'), git('diff', '--binary', '-R', empty, hash, '--', 'r.txt'), JSON.stringify(said));
    } finally {
      git('checkout', '-q', '-f', 'main');
      git('branch', '-D', 'lone');
    }
  });

  it('the control: the History\'s old Create Patch held both files and no author', async () => {
    await api();
    committed('one.txt', 'base\n');
    committed('two.txt', 'base\n');
    write('one.txt', 'changed\n');
    write('two.txt', 'changed\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'both');
    const hash = git('rev-parse', 'HEAD').trim();
    const destination = vscode.Uri.file(join(directory, 'old.patch'));
    await withStubs({ showQuickPick: normal, showSaveDialog: async () => destination, showInformationMessage: async () => undefined },
      () => vscode.commands.executeCommand('gongjubao.createPatch', hash));
    const patch = readFileSync(destination.fsPath, 'utf8');
    assert.equal((patch.match(/^diff --git /gm) ?? []).length, 2);
    assert.doesNotMatch(patch, /^From: /m);
  });
});

/**
 * IT-SHV-027 — Copy Diff and Save Patch…, for this file or the whole commit.
 *
 * @covers REQ-SHV-023
 *
 * Each History row is run as the History view runs it (`historyMenuInvocation` with the row's `whole`), and
 * each Log row as the Log does (`invocationFor`, no file). Copy Diff must put on the clipboard exactly what
 * `git format-patch` writes for the same commit and scope; Save Patch… must write that same text. The control
 * is the sentinel: without `gongjubao.copyCommitPatch` the clipboard keeps it.
 */
describe('IT-SHV-027 — Copy Diff and Save Patch… on a commit, for this file or the whole commit', function () {
  this.timeout(30_000);
  let directory = '';
  let hash = '';
  let file = '';
  beforeEach(async () => {
    await reset();
    directory = mkdtempSync(join(tmpdir(), 'it-shv-027-'));
    await api();
    committed('one.txt', 'base\n');
    committed('two.txt', 'base\n');
    write('one.txt', 'changed\n');
    write('two.txt', 'changed\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'Both files');
    hash = git('rev-parse', 'HEAD').trim();
    file = vscode.Uri.file(join(root(), 'one.txt')).toString();
    await vscode.env.clipboard.writeText('sentinel');
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const onlyOne = () => git('format-patch', '-1', '--stdout', '--binary', hash, '--', 'one.txt');
  const whole = () => git('format-patch', '-1', '--stdout', '--binary', hash);
  const history = (title: string) => {
    const row = HISTORY_MENU.find((entry) => entry.title === title);
    assert.ok(row, `History offers no ${title}`);
    const invocation = historyMenuInvocation(row.id, hash, 'one.txt', file, row.whole === true);
    assert.ok(invocation);
    return invocation;
  };
  const log = (title: string) => {
    const row = COMMIT_MENU.find((entry) => entry.title === title);
    assert.ok(row, `the Log offers no ${title}`);
    const invocation = invocationFor({ command: row.id, hash }, [hash]);
    assert.ok(invocation);
    return invocation;
  };

  /** Run a Copy Diff row; the clipboard's text and the status bar's. */
  async function copy(invocation: { command: string; args: readonly unknown[] }): Promise<{ text: string; said: string[] }> {
    const said: string[] = [];
    await withStubs({ setStatusBarMessage: (text: string) => { said.push(text); return { dispose: () => undefined }; } },
      () => vscode.commands.executeCommand(invocation.command, ...invocation.args));
    return { text: await vscode.env.clipboard.readText(), said };
  }

  /** Run a Save Patch… row, answering Normal; the saved file's text. */
  async function save(invocation: { command: string; args: readonly unknown[] }): Promise<string> {
    const destination = vscode.Uri.file(join(directory, 'saved.patch'));
    await withStubs({
      showQuickPick: async (items: readonly { label: string }[]) => (await items).find((item) => item.label === 'Normal'),
      showSaveDialog: async () => destination,
      showInformationMessage: async () => undefined,
    }, () => vscode.commands.executeCommand(invocation.command, ...invocation.args));
    return readFileSync(destination.fsPath, 'utf8');
  }

  it('History, Copy Diff for This File: that file\'s format-patch, and the status bar says how many lines', async () => {
    const { text, said } = await copy(history('Copy Diff for This File'));
    assert.equal(text, onlyOne());
    const lines = onlyOne().split('\n').length - 1;
    // And what takes it, which the menu item's tooltip said before VS Code's menu replaced it.
    assert.ok(said.includes(`Copied the diff of ${hash.slice(0, 8)} (${lines} lines); paste it into git am or git apply`), JSON.stringify(said));
  });

  it('History, Copy Diff for Whole Commit: both files', async () => {
    const { text } = await copy(history('Copy Diff for Whole Commit'));
    assert.equal(text, whole());
    assert.equal((text.match(/^diff --git /gm) ?? []).length, 2);
  });

  it('History, Save Patch for This File…: that file\'s format-patch', async () => {
    assert.equal(await save(history('Save Patch for This File…')), onlyOne());
  });

  it('History, Save Patch for Whole Commit…: both files', async () => {
    assert.equal(await save(history('Save Patch for Whole Commit…')), whole());
  });

  it('Log, Copy Diff: the whole commit', async () => {
    const { text } = await copy(log('Copy Diff'));
    assert.equal(text, whole());
  });

  it('Log, Save Patch…: the whole commit', async () => {
    assert.equal(await save(log('Save Patch…')), whole());
  });
});

/** @covers REQ-SHV-006 */
describe('IT-SHV-026 — an apply or a pop that git stops says why, and that the stash was kept', function () {
  this.timeout(30_000);
  let start = '';
  let commit = '';

  /** A stash that changes f.txt and holds the untracked n.txt. */
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    committed('f.txt', 'base\n');
    write('f.txt', 'stashed\n');
    write('n.txt', 'stashed n\n');
    git('stash', 'push', '-q', '--include-untracked', '-m', 'work');
    commit = git('rev-parse', 'refs/stash').trim();
  });
  afterEach(async () => {
    git('stash', 'clear');
    git('reset', '-q', '--hard', start);
    await reset();
  });

  async function unstash(id: 'apply' | 'pop'): Promise<string[]> {
    await (await api()).repositories.rescan();
    const said: string[] = [];
    await withStubs({
      showQuickPick: async (items: { entry?: unknown; id?: string; index?: boolean }[]) =>
        items.find((item) => item.entry !== undefined) ?? items.find((item) => item.id === id) ?? items.find((item) => item.index === false),
      showWarningMessage: async (text: string) => { said.push(text); return undefined; },
    }, () => vscode.commands.executeCommand('gongjubao.showStash'));
    assert.equal(git('rev-parse', 'refs/stash').trim(), commit, 'the stash is kept');
    return said;
  }

  for (const id of ['apply', 'pop'] as const) {
    it(`${id}: local changes in the way are named, and no conflict is claimed`, async () => {
      write('f.txt', 'MY WORK\n');
      const said = await unstash(id);
      assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'MY WORK\n', 'the local change stays');
      assert.deepEqual(said, [`Could not apply the stash ${commit.slice(0, 12)}: Your local changes to the following files would be overwritten by merge: f.txt. The stash was kept.`]);
    });

    it(`${id}: a conflict is said as one`, async () => {
      committed('f.txt', 'committed\n');
      const said = await unstash(id);
      assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'f.txt', 'the control: git left a conflict');
      assert.deepEqual(said, [`Applying ${commit.slice(0, 12)} conflicted, so the stash was kept. Resolve the conflicts, then drop it when you are done.`]);
    });

    it(`${id}: an untracked file in the way is said as such`, async () => {
      write('n.txt', 'mine\n');
      const said = await unstash(id);
      assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'stashed\n', 'the control: the tracked change is back');
      assert.equal(readFileSync(join(root(), 'n.txt'), 'utf8'), 'mine\n', 'the file in the way stays');
      assert.equal(said.length, 1);
      assert.match(said[0] ?? '', /^Restored your changes, except the untracked files of the stash that already exist here/);
    });
  }
});
