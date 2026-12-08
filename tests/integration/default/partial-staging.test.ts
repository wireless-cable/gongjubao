import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { DiffProvider } from '../../../src/diff/content';
import { INDEX } from '../../../src/core/diff/revision';
import { api, reset, write, waitFor, statusOf, git, root } from '../support/harness';

/**
 * Staging one change out of a file that was added and then modified.
 *
 * @covers REQ-CMT-030
 *
 * Without the fix: stage a new file, edit it again, open the diff, and
 * **Stage This Change** answers "Nothing unstaged in this file" — over a diff that is
 * visibly showing the unstaged change. `AM` is the status git reports for that shape.
 */
/**
 * The inline change widget's buttons (REQ-EDT-007).
 *
 * The widget itself cannot be clicked from tier 2, but its contract can be honoured
 * exactly: VS Code invokes a `scm/change/title` command with `(uri, changes, index)` —
 * verified against the built-in Git extension, whose handler is
 * `async stageChange(uri, changes, index)`. What matters is that the command acts on the
 * change at `index` and on no other, which is the half a click would not tell us anyway.
 */
/** @covers REQ-EDT-007 */
describe('IT-EDT-007 — the change widget stages exactly its own change', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  /** Three separate changes in one file, as VS Code's quick diff would describe them. */
  const lineChange = (start: number, end: number) => ({
    originalStartLineNumber: start,
    originalEndLineNumber: end,
    modifiedStartLineNumber: start,
    modifiedEndLineNumber: end,
  });

  async function threeChanges(): Promise<vscode.Uri> {
    const lines = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`);
    write('three.txt', `${lines.join('\n')}\n`);
    git('add', '--', 'three.txt');
    git('commit', '-m', 'three');

    const changed = [...lines];
    changed[1] = 'line 2 CHANGED';
    changed[7] = 'line 8 CHANGED';
    changed[13] = 'line 14 CHANGED';
    write('three.txt', `${changed.join('\n')}\n`);

    const { repositories } = await api();
    await repositories.rescan();
    return vscode.Uri.file(join(root(), 'three.txt'));
  }

  it('stages the middle change and leaves the other two alone', async () => {
    const uri = await threeChanges();
    const changes = [lineChange(2, 2), lineChange(8, 8), lineChange(14, 14)];

    await vscode.commands.executeCommand('gongjubao.stageChange', uri, changes, 1);

    await waitFor(() => git('diff', '--cached', '--', 'three.txt').includes('line 8 CHANGED'),
      'the middle change to reach the index');
    const staged = git('diff', '--cached', '--', 'three.txt');
    assert.ok(!staged.includes('line 2 CHANGED'), 'the first change must stay in the working tree');
    assert.ok(!staged.includes('line 14 CHANGED'), 'the third change must stay in the working tree');

    const unstaged = git('diff', '--', 'three.txt');
    assert.ok(unstaged.includes('line 2 CHANGED') && unstaged.includes('line 14 CHANGED'));
  });

  /** Run `work` with information messages recorded and answered with nothing. */
  async function informing(work: () => Thenable<unknown>): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInformationMessage;
    const said: string[] = [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await work();
    } finally {
      window.showInformationMessage = saved;
    }
    return said;
  }

  /** Two edits four lines apart: separate changes to the widget, one hunk to git. */
  async function twoInOneHunk(name: string): Promise<{ uri: vscode.Uri; lines: string[]; changed: string[] }> {
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
    write(name, `${lines.join('\n')}\n`);
    git('add', '--', name);
    git('commit', '-m', name);
    const changed = [...lines];
    changed[2] = 'line 3 CHANGED';
    changed[6] = 'line 7 CHANGED';
    write(name, `${changed.join('\n')}\n`);
    await (await api()).repositories.rescan();
    return { uri: vscode.Uri.file(join(root(), name)), lines, changed };
  }

  it('rolls back only the change the widget is on, not a neighbour git merged into its hunk', async () => {
    const { uri, lines, changed } = await twoInOneHunk('neighbours.txt');
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const asked: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => { asked.push(text); return rest.find((item) => item === 'Rollback'); };
    try {
      await vscode.commands.executeCommand('gongjubao.rollbackChange', uri, [lineChange(3, 3), lineChange(7, 7)], 0);
    } finally {
      window.showWarningMessage = warn;
    }
    // The question names the line that goes, not "1 change" for the git hunk of both.
    assert.match(asked.join('\n'), /^Roll back line 3 in neighbours\.txt\?/m, JSON.stringify(asked));
    const expected = [...changed];
    expected[2] = lines[2]!;
    assert.equal(readFileSync(join(root(), 'neighbours.txt'), 'utf8'), `${expected.join('\n')}\n`, 'line 3 rolled back, line 7 kept');
    assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'nothing staged');
  });

  it('unstages one change of a hunk and keeps the rest of the index as staged', async () => {
    const { uri, lines, changed } = await twoInOneHunk('unstage-one.txt');
    git('add', '--', 'unstage-one.txt');
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.unstageChange', uri, [lineChange(3, 3), lineChange(7, 7)], 0);
    const expected = [...lines];
    expected[6] = changed[6]!;
    assert.equal(git('show', ':unstage-one.txt'), `${expected.join('\n')}\n`, 'the index holds only line 7\'s change');
    assert.equal(readFileSync(join(root(), 'unstage-one.txt'), 'utf8'), `${changed.join('\n')}\n`, 'the working tree is untouched');
  });

  it('refuses a line with no partner after a last line without a newline, and stages nothing', async () => {
    write('tail.txt', 'a\nlast');
    git('add', '--', 'tail.txt');
    git('commit', '-m', 'no newline at the end');
    write('tail.txt', 'a\nlast\nnew\n');
    await (await api()).repositories.rescan();
    const said = await informing(() => vscode.commands.executeCommand('gongjubao.stageChange', vscode.Uri.file(join(root(), 'tail.txt')), [lineChange(3, 3)], 0));
    assert.equal(git('show', ':tail.txt'), 'a\nlast', 'nothing was staged');
    assert.match(said.join(' '), /select the whole change/, `the refusal says why: ${JSON.stringify(said)}`);
  });

  /** One file, `before` committed and `after` in the working tree; stage, or stage all and unstage, one new-side line. */
  async function partial(name: string, before: string, after: string, line: number, unstage = false): Promise<string> {
    write(name, before);
    git('add', '--', name);
    git('commit', '-m', name);
    write(name, after);
    if (unstage) git('add', '--', name);
    await (await api()).repositories.rescan();
    await informing(() => vscode.commands.executeCommand(unstage ? 'gongjubao.unstageChange' : 'gongjubao.stageChange',
      vscode.Uri.file(join(root(), name)), [lineChange(line, line)], 0));
    assert.equal(readFileSync(join(root(), name), 'utf8'), after, `${name}: the working tree is untouched`);
    return git('show', `:${name}`);
  }

  it('stages and unstages whole pairs in place, never a line nobody chose', async () => {
    // The fixtures, each with the exact index it must leave.
    assert.equal(await partial('p1.txt', 'a\nb\nc', 'a\nB\nC', 2), 'a\nB\nc', 'abc → aBC, B alone');
    assert.equal(await partial('p2.txt', 'a\nb\nc', 'a\nX\nY\nZ\n', 2), 'a\nX\nc', 'abc → aXYZ, X');
    assert.equal(await partial('p3.txt', 'a\nb\nc', 'a\nX\nY\nZ\n', 4), 'a\nb\nc', 'abc → aXYZ, Z has no partner: refused');
    assert.equal(await partial('p4.txt', 'a\nb\nc\nd', 'a\nX\nY', 2), 'a\nX\nc\nd', 'abcd → aXY, X');
    assert.equal(await partial('p5.txt', 'a\nb\nc\nd\n', 'a\nB\nC\nd\n', 2), 'a\nB\nc\nd\n', 'abcd → aBCd, B in place');
    assert.equal(await partial('p6.txt', 'a\nb\nc\nd\n', 'a\nB\nC\nd\n', 3), 'a\nb\nC\nd\n', 'abcd → aBCd, C in place');
    assert.equal(await partial('p7.txt', 'a\nb\nc\nd\n', 'a\nB\nC\nd\n', 2, true), 'a\nb\nC\nd\n', 'unstage B of aBCd');
    assert.equal(await partial('p8.txt', 'a\nb\nc', 'a\nB\nC', 2, true), 'a\nb\nC', 'unstage B of aBC');
  });

  it('stages C alone when b c became B C without a final newline, never B', async () => {
    write('bc.txt', 'a\nb\nc');
    git('add', '--', 'bc.txt');
    git('commit', '-m', 'a b c, no final newline');
    write('bc.txt', 'a\nB\nC');
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.stageChange', vscode.Uri.file(join(root(), 'bc.txt')), [lineChange(3, 3)], 0);
    assert.equal(git('show', ':bc.txt'), 'a\nb\nC', 'only c became C in the index; b stays b');
    assert.equal(readFileSync(join(root(), 'bc.txt'), 'utf8'), 'a\nB\nC', 'the working tree is untouched');
  });

  it('stages under a user\'s diff.external and color.ui=always', async () => {
    const lines = Array.from({ length: 6 }, (_, i) => `line ${i + 1}`);
    write('ext.txt', `${lines.join('\n')}\n`);
    git('add', '--', 'ext.txt');
    git('commit', '-m', 'ext');
    const changed = [...lines];
    changed[2] = 'line 3 CHANGED';
    write('ext.txt', `${changed.join('\n')}\n`);
    git('config', 'diff.external', 'false');
    git('config', 'color.ui', 'always');
    try {
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.stageChange', vscode.Uri.file(join(root(), 'ext.txt')), [lineChange(3, 3)], 0);
      assert.equal(git('show', ':ext.txt'), `${changed.join('\n')}\n`, 'the change is staged');
    } finally {
      git('config', '--unset', 'diff.external');
      git('config', '--unset', 'color.ui');
    }
  });

  it('stages the right file under a user\'s diff.noprefix=true', async () => {
    // `diff.noprefix` made `diff --git sub/f.txt sub/f.txt`; `apply -p1` then read it as
    // `f.txt` and patched the file of that name at the root. Two files with the same lines.
    const lines = Array.from({ length: 6 }, (_, i) => `line ${i + 1}`);
    write('sub/f.txt', `${lines.join('\n')}\n`);
    write('f.txt', `${lines.join('\n')}\n`);
    git('add', '--', 'sub/f.txt', 'f.txt');
    git('commit', '-m', 'two alike');
    const changed = [...lines];
    changed[2] = 'line 3 CHANGED';
    write('sub/f.txt', `${changed.join('\n')}\n`);
    git('config', 'diff.noprefix', 'true');
    try {
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.stageChange', vscode.Uri.file(join(root(), 'sub/f.txt')), [lineChange(3, 3)], 0);
      await waitFor(() => git('diff', '--cached', '--name-only').trim() !== '', 'something to be staged', 10_000).catch(() => undefined);
      assert.equal(git('diff', '--cached', '--name-only').trim(), 'sub/f.txt', 'the change is staged in sub/f.txt and nowhere else');
      assert.equal(git('show', ':f.txt'), `${lines.join('\n')}\n`, 'the root f.txt in the index is untouched');
      assert.equal(statusOf('f.txt'), '', 'the root f.txt is clean');
    } finally {
      git('config', '--unset', 'diff.noprefix');
    }
  });

  // Rollback from the widget asks first (REQ-CMT-060: never silent), and a modal is
  // exactly what `DialogService` refuses to show under test — "refused to show dialog in
  // tests". So what tier 2 can assert is the half that matters most: **the destructive
  // act does not happen unless it is confirmed.** The confirmed path needs a real dialog
  // and belongs to tier 3.
  /** Run `work` with every message recorded and nothing answered. */
  async function recording(work: () => Thenable<unknown>, answer?: string): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage };
    const said: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => { said.push(text); return rest.find((item) => item === answer); };
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await work();
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info });
    }
    return said;
  }
  const blobOf = (text: string) => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root(), input: text, encoding: 'utf8' }).trim();
  const putIndex = (path: string, text: string) => git('update-index', '--cacheinfo', `100644,${blobOf(text)},${path}`);

  it('stages one line of an intent-to-add file', async () => {
    write('n.txt', 'n1\nn2\nn3\n');
    git('add', '-N', '--', 'n.txt');
    await (await api()).repositories.rescan();
    const said = await recording(() => vscode.commands.executeCommand('gongjubao.stageChange', vscode.Uri.file(join(root(), 'n.txt')), [lineChange(2, 2)], 0));
    assert.equal(git('show', ':n.txt'), 'n2\n', `line 2 staged alone: ${JSON.stringify(said)}`);
    git('rm', '-q', '-f', '--cached', '--', 'n.txt');
  });

  it('refuses an unstage lens built against an index that has moved since', async () => {
    const lines = Array.from({ length: 10 }, (_, i) => `L${i + 1}`);
    write('u.txt', `${lines.join('\n')}\n`);
    git('add', '--', 'u.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'u');
    const staged = [...lines];
    staged[2] = 'W3';
    staged[7] = 'W8';
    putIndex('u.txt', `${staged.join('\n')}\n`);
    const built = git('rev-parse', ':u.txt').trim();
    await (await api()).repositories.rescan();
    // Another program stages five lines on top: the lens's line 8 is now another line.
    const moved = `${['n1', 'n2', 'n3', 'n4', 'n5', ...staged].join('\n')}\n`;
    putIndex('u.txt', moved);
    const uri = vscode.Uri.file(join(root(), 'u.txt'));
    const said = await recording(() => vscode.commands.executeCommand('gongjubao.unstageChange', uri, [lineChange(8, 8)], 0, { indexBlob: built }));
    assert.equal(git('show', ':u.txt'), moved, 'the index is as the other program left it');
    assert.match(said.join('\n'), /staged version of u\.txt changed since this change was read/, JSON.stringify(said));
    // The control: a lens built against the index as it is still unstages its line.
    const current = git('rev-parse', ':u.txt').trim();
    await recording(() => vscode.commands.executeCommand('gongjubao.unstageChange', uri, [lineChange(13, 13)], 0, { indexBlob: current }));
    assert.doesNotMatch(git('show', ':u.txt'), /W8/, 'unstaged against the current index');
    assert.match(git('show', ':u.txt'), /W3/, 'and only that line');
  });

  it('refuses to stage or roll back while the editor has unsaved changes, and writes nothing', async () => {
    const uri = await threeChanges();
    const disk = readFileSync(join(root(), 'three.txt'), 'utf8');
    const index = git('show', ':three.txt');
    const editor = await vscode.window.showTextDocument(uri);
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'unsaved\nlines\n'));
    try {
      const staging = await recording(() => vscode.commands.executeCommand('gongjubao.stageChange', uri, [lineChange(10, 10)], 0));
      const rolling = await recording(() => vscode.commands.executeCommand('gongjubao.rollbackChange', uri, [lineChange(4, 4)], 0), 'Rollback');
      assert.match(staging.join('\n'), /three\.txt has unsaved changes in an editor/, JSON.stringify(staging));
      assert.match(rolling.join('\n'), /three\.txt has unsaved changes in an editor/, JSON.stringify(rolling));
      assert.equal(git('show', ':three.txt'), index, 'the index is unchanged');
      assert.equal(readFileSync(join(root(), 'three.txt'), 'utf8'), disk, 'the file on disk is unchanged');
    } finally {
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  it('stages through another program\'s index.lock by running the whole check again', async () => {
    const uri = await threeChanges();
    const lock = join(root(), '.git', 'index.lock');
    const { repositories } = await api();
    for (const moves of [false, true]) {
      git('reset', '-q', '--', 'three.txt');
      writeFileSync(lock, '');
      // The other program lets go once git has refused our apply; in the control it also moves the index.
      const watching = repositories.git.observe(({ args }) => {
        if (!args.includes('apply')) return;
        try { unlinkSync(lock); } catch { /* gone */ }
        if (moves) putIndex('three.txt', `moved\n${git('show', ':three.txt')}`);
      });
      try {
        const said = await recording(() => vscode.commands.executeCommand('gongjubao.stageChange', uri, [lineChange(8, 8)], 0));
        if (moves) {
          assert.doesNotMatch(git('show', ':three.txt'), /line 8 CHANGED/, 'moved under the lock: not staged');
          assert.match(said.join('\n'), /staged version of three\.txt changed since this change was read/, JSON.stringify(said));
        } else {
          assert.match(git('show', ':three.txt'), /line 8 CHANGED/, `staged after the lock went: ${JSON.stringify(said)}`);
        }
      } finally {
        watching.dispose();
        try { unlinkSync(lock); } catch { /* gone */ }
      }
    }
  });

  it('rolls back a deleted line, and names it', async () => {
    const lines = Array.from({ length: 6 }, (_, i) => `line ${i + 1}`);
    write('del.txt', `${lines.join('\n')}\n`);
    git('add', '--', 'del.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'del');
    write('del.txt', `${lines.filter((_, i) => i !== 2).join('\n')}\n`);
    await (await api()).repositories.rescan();
    // VS Code's deletion: anchored after modified line 2, no modified extent.
    const deletion = { originalStartLineNumber: 3, originalEndLineNumber: 3, modifiedStartLineNumber: 2, modifiedEndLineNumber: 0 };
    const said = await recording(() => vscode.commands.executeCommand('gongjubao.rollbackChange', vscode.Uri.file(join(root(), 'del.txt')), [deletion], 0), 'Rollback');
    assert.match(said.join('\n'), /^Roll back the removed line after line 2 in del\.txt\?/m, JSON.stringify(said));
    assert.equal(readFileSync(join(root(), 'del.txt'), 'utf8'), `${lines.join('\n')}\n`, 'the line is back');
  });

  it('refuses a change the gutter showed against an index that has moved since, and stages nothing', async () => {
    const uri = await threeChanges();
    const original = DiffProvider.uriFor({ repositoryRoot: root(), path: 'three.txt', revision: INDEX });
    const shown = await vscode.workspace.openTextDocument(original);
    const mapping = { modified: { startLineNumber: 8, endLineNumberExclusive: 9 } };
    const invocation = { mapping, originalUri: original, modifiedUri: uri };
    // The control: the shown text is the index as it is, so the change is staged.
    assert.equal(shown.getText(), git('show', ':three.txt'));
    await vscode.commands.executeCommand('gongjubao.stageChange', invocation);
    await waitFor(() => git('diff', '--cached', '--', 'three.txt').includes('line 8 CHANGED'), 'the change shown against the current index');
    git('reset', '-q', '--', 'three.txt');
    // Another program stages line 2 behind the view, which still shows the old index.
    const index = git('show', ':three.txt').replace('line 2\n', 'line 2 CHANGED\n');
    git('update-index', '--cacheinfo', `100644,${execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root(), input: index, encoding: 'utf8' }).trim()},three.txt`);
    const errors: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showErrorMessage;
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.stageChange', invocation);
    } finally {
      window.showErrorMessage = saved;
    }
    assert.equal(git('show', ':three.txt'), index, 'the index is as the other program left it');
    assert.match(errors.join('\n'), /staged version of three\.txt changed since this change was read/, JSON.stringify(errors));
  });

  it('does not roll back until the confirmation is answered', async () => {
    const uri = await threeChanges();
    const changes = [lineChange(2, 2), lineChange(8, 8), lineChange(14, 14)];
    const before = git('diff', '--', 'three.txt');

    // The refused dialog rejects the command; that rejection is the harness's, not the
    // extension's, so it is swallowed. The assertion below is the one that matters, and
    // it would fail just as loudly if the dialog were ever auto-answered.
    await Promise.resolve(
      vscode.commands.executeCommand('gongjubao.rollbackChange', uri, changes, 2),
    ).catch(() => undefined);

    assert.equal(git('diff', '--', 'three.txt'), before, 'nothing may be reverted unasked');
  });

  it('does nothing when the index names no change, rather than acting on the wrong one', async () => {
    const uri = await threeChanges();
    const before = git('diff', '--cached', '--', 'three.txt');
    // An out-of-range index is not a widget invocation, and there is no active editor for
    // this file, so there is nothing to fall back to either.
    await vscode.commands.executeCommand('gongjubao.stageChange', uri, [lineChange(2, 2)], 7);
    assert.equal(git('diff', '--cached', '--', 'three.txt'), before);
  });
});

describe('IT-CMT-030 — Stage This Change on an added-then-modified file', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  /** A file added to the index and then changed again: `git status` reports `AM`. */
  async function makeAddedThenModified(): Promise<void> {
    write('added.txt', 'first line\nsecond line\nthird line\n');
    git('add', '--', 'added.txt');
    write('added.txt', 'first line\nsecond line CHANGED\nthird line\n');
    assert.equal(statusOf('added.txt'), 'AM', 'the fixture itself must be AM');
    const { repositories } = await api();
    await repositories.rescan();
  }

  it('has an unstaged diff to stage', async () => {
    await makeAddedThenModified();
    // The control: git itself reports a working-tree diff, so anything that says there is
    // nothing unstaged is wrong about the file, not about git.
    assert.match(git('diff', '--', 'added.txt'), /CHANGED/);
  });

  it('stages the change from the diff editor the user is looking at', async () => {
    await makeAddedThenModified();

    // The reported route: Show Diff, then act on the change inside the diff editor —
    // not on a plain editor of the file.
    await vscode.commands.executeCommand(
      'gongjubao.showDiff',
      vscode.Uri.file(join(root(), 'added.txt')),
    );
    await waitFor(
      () => vscode.window.activeTextEditor !== undefined,
      'the diff editor to take focus',
    );
    const active = vscode.window.activeTextEditor;
    assert.ok(active);
    active.selection = new vscode.Selection(1, 0, 1, 0);

    await vscode.commands.executeCommand('gongjubao.stageChange');
    await waitFor(
      () => statusOf('added.txt') === 'A ',
      `the change to reach the index from the diff editor (active side: ${active.document.uri.scheme})`,
    );
  });

  // Names git quotes in its diff headers. `git diff` writes `diff --git "a/my file.txt"`
  // for a path with a space, and the parser matches on the unquoted path — so a file whose
  // name needs quoting can produce "Nothing unstaged in this file" over a diff that is
  // plainly there.
  for (const name of ['my file.txt', 'src/deep/nested.txt', 'ünïcode.txt', "quote'd.txt"]) {
    it(`stages a change in ${JSON.stringify(name)}`, async () => {
      write(name, 'first line\nsecond line\nthird line\n');
      git('add', '--', name);
      write(name, 'first line\nsecond line CHANGED\nthird line\n');
      assert.equal(statusOf(name).length, 2);
      const { repositories } = await api();
      await repositories.rescan();

      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(root(), name)));
      const editor = await vscode.window.showTextDocument(document);
      editor.selection = new vscode.Selection(1, 0, 1, 0);

      await vscode.commands.executeCommand('gongjubao.stageChange');
      await waitFor(
        () => git('diff', '--', name).trim() === '',
        `the change in ${name} to reach the index`,
      );
    });
  }

  it('stages the change instead of reporting nothing to stage', async () => {
    await makeAddedThenModified();

    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(root(), 'added.txt')));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(1, 0, 1, 0);

    await vscode.commands.executeCommand('gongjubao.stageChange');
    await waitFor(
      () => statusOf('added.txt') === 'A ',
      'the change to reach the index — "Nothing unstaged in this file" is the defect',
    );
  });
});

/**
 * The change actions on a change that has already been staged.
 *
 * @covers REQ-EDT-006
 *
 * Without the fix, **Rollback This Change** did nothing on a staged change. It
 * could not: the gutter measures against the index (REQ-EDT-001), so a staged change has
 * no marker, and `git diff` — which is the working tree against the index — cannot see it
 * either. Rolling one back has to take it out of the index and the working tree together.
 */
describe('IT-EDT-006 — acting on a staged change', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  async function stagedOnly(): Promise<vscode.Uri> {
    write('README.md', 'scratch\n\nline two STAGED\nline three\nline four\n');
    git('add', '--', 'README.md');
    assert.equal(statusOf('README.md'), 'M ', 'staged, with nothing left unstaged');
    assert.equal(git('diff', '--', 'README.md').trim(), '', 'the unstaged diff is empty by construction');

    const { repositories } = await api();
    await repositories.rescan();
    return vscode.Uri.file(join(root(), 'README.md'));
  }

  it('copies what a staged change replaced, instead of saying the caret is not in one', async () => {
    const uri = await stagedOnly();
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    editor.selection = new vscode.Selection(2, 0, 2, 0);

    // Seeded, so "unchanged" is distinguishable from "written empty".
    await vscode.env.clipboard.writeText('probe');

    // `executeCommand` on a *text editor* command does not wait for the handler's
    // promise — VS Code ignores its return value — so the copy is still in flight when
    // this resolves. Waiting on the outcome rather than on the call is the difference
    // between a test that measures the command and one that measures the event loop.
    await vscode.commands.executeCommand('gongjubao.copyPreviousContent');
    await waitFor(
      async () => (await vscode.env.clipboard.readText()) !== 'probe',
      'the previous content to reach the clipboard',
    );

    const clipboard = await vscode.env.clipboard.readText();
    assert.match(clipboard, /line two$/m, `clipboard held: ${JSON.stringify(clipboard)}`);
    assert.ok(!clipboard.includes('STAGED'), 'not what replaced it');
  });

  it('asks before rolling a staged change back, and says it will unstage it', async () => {
    const uri = await stagedOnly();
    const changes = [{
      originalStartLineNumber: 3, originalEndLineNumber: 3,
      modifiedStartLineNumber: 3, modifiedEndLineNumber: 3,
    }];
    const before = git('diff', '--cached', '--', 'README.md');

    // The modal is refused under test, so what is asserted is that nothing happened
    // without an answer — the same shape as the widget rollback test above.
    const outcome = await Promise.resolve(
      vscode.commands.executeCommand('gongjubao.rollbackChange', uri, changes, 0),
    ).then(() => 'resolved', (error: unknown) => String(error));

    // The refusal proves the change was found and the question was asked. Resolving
    // quietly would mean it found nothing and said "the selection covers no change".
    assert.match(outcome, /refused to show dialog/, `rollback did not ask: ${outcome}`);
    assert.equal(git('diff', '--cached', '--', 'README.md'), before, 'nothing may be reverted unasked');
    assert.notEqual(before.trim(), '', 'the control: there was something staged to revert');
  });
});
