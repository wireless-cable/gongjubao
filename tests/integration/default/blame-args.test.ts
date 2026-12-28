import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { api, reset, write, git, root, waitFor } from '../support/harness';
import {
  blameArgs, parseBlame,
} from '../../../src/core/blame/blame';
import { blameOptions } from '../../../src/blame/ignore-revs';
import type { GitExecutor } from '../../../src/git/executor';
import { NO_BLAME_OPTIONS } from '../support/spec-tables';

/**
 * Blame, run against a real repository.
 *
 * @covers REQ-BLM-001, REQ-BLM-005, REQ-BLM-006
 *
 * The tier-1 suite parses fixtures shaped like porcelain output. This parses what git
 * actually produced, and checks the two behaviours that cannot be asserted from a fixture:
 * that `--ignore-revs-file` really does reattribute, and that the argument lists are ones
 * git accepts.
 */
describe('IT-BLM-001 — blame against real git', function () {
  this.timeout(60_000);

  let first = '';
  let second = '';

  beforeEach(async () => {
    await reset();
    write('b.txt', 'alpha\nbeta\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'first');
    first = git('rev-parse', 'HEAD').trim();
    write('b.txt', 'alpha\nBETA\ngamma\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'second');
    second = git('rev-parse', 'HEAD').trim();
  });

  it('attributes each line to the commit that last touched it', () => {
    const blame = parseBlame(git(...blameArgs('b.txt', NO_BLAME_OPTIONS)));
    assert.equal(blame.lines.length, 3, 'one entry per line');
    assert.deepEqual(
      blame.lines.map((line) => line.hash),
      [first, second, second],
      'line 1 from the first commit, lines 2 and 3 from the second',
    );
  });

  it('resolves a commit whose metadata git sent only once', () => {
    // Lines 2 and 3 share a commit, so git describes it on line 2 and sends a bare header
    // for line 3. Both must still resolve.
    const blame = parseBlame(git(...blameArgs('b.txt', NO_BLAME_OPTIONS)));
    for (const line of blame.lines) {
      assert.ok(blame.commits.has(line.hash), `line ${line.line} resolves to a described commit`);
    }
    assert.equal(blame.commits.size, 2, 'two commits, each described once');
    assert.equal(blame.commits.get(second)?.summary, 'second');
    // Not asserting `boundary` here: the fixture repository already has history, so this
    // commit is not the root of the walk. An earlier version of this test claimed it was,
    // having assumed a property of a fixture it had not checked.
    assert.equal(blame.commits.get(first)?.boundary, false);
  });

  it('reattributes lines listed in an ignore-revs file', () => {
    // REQ-BLM-006's acceptance: with a reformat commit ignored, its lines fall through to
    // the prior substantive commit. Not the name `.git-blame-ignore-revs`: git 2.98 uses that file
    // without the flag.
    write('reformat-revs', `${second}\n`);
    const blame = parseBlame(git(...blameArgs('b.txt', { ...NO_BLAME_OPTIONS, ignoreRevsFile: 'reformat-revs' })));
    assert.equal(blame.lines[1]?.hash, first, 'line 2 now belongs to the first commit');

    // The control: without the flag, line 2 belongs to the second commit — so the
    // assertion above is testing the flag and not a shape that was always true.
    const plain = parseBlame(git(...blameArgs('b.txt', NO_BLAME_OPTIONS)));
    assert.equal(plain.lines[1]?.hash, second);
  });

  it('uses .git-blame-ignore-revs, and git\'s empty blame.ignoreRevsFile turns it off', async () => {
    write('.git-blame-ignore-revs', `${second}\n`);
    const executor = (await api()).repositories.git as unknown as GitExecutor;
    // The option beside the result: git 2.98 gives the same result without the flag.
    const blamed = async () => {
      const options = await blameOptions(executor, root());
      return [options.ignoreRevsFile, parseBlame(git(...blameArgs('b.txt', options))).lines[1]?.hash];
    };
    assert.deepEqual(await blamed(), ['.git-blame-ignore-revs', first], 'the file is used with no setting');
    git('config', 'blame.ignoreRevsFile', '');
    try {
      assert.deepEqual(await blamed(), [null, second], 'neither the extension nor git itself uses the file');
    } finally {
      git('config', '--unset-all', 'blame.ignoreRevsFile');
    }
  });

  it('is fatal when pointed at a missing ignore-revs file', () => {
    // Why the option takes a resolved path rather than a boolean: auto-detecting
    // `.git-blame-ignore-revs` and passing it unconditionally would break blame in every
    // repository that has not got one.
    assert.throws(
      () => git(...blameArgs('b.txt', { ...NO_BLAME_OPTIONS, ignoreRevsFile: 'nosuch' })),
      /could not open object name list|not open/i,
    );
  });

  it('accepts the movement and whitespace flags', () => {
    for (const options of [
      { ...NO_BLAME_OPTIONS, ignoreWhitespace: true },
      { ...NO_BLAME_OPTIONS, detectMovesWithinFile: true },
      { ...NO_BLAME_OPTIONS, detectMovesAcrossFiles: true },
    ]) {
      const blame = parseBlame(git(...blameArgs('b.txt', options)));
      assert.equal(blame.lines.length, 3);
    }
  });

  it('excludes a session-hidden revision', () => {
    const blame = parseBlame(git(...blameArgs('b.txt', { ...NO_BLAME_OPTIONS, hidden: [second] })));
    assert.equal(blame.lines[1]?.hash, first, 'the hidden commit no longer holds line 2');
  });

  it('blames the file at an earlier revision', () => {
    const blame = parseBlame(git(...blameArgs('b.txt', NO_BLAME_OPTIONS, first)));
    assert.equal(blame.lines.length, 2, 'the file had two lines then');
  });
});

/**
 * Reaching blame, and copying what it identifies.
 *
 * @covers REQ-BLM-020, REQ-BLM-024
 *
 * The right-click menu of the line numbers toggles GongJuBao's blame, and the right-click menu of
 * a line's blame copies the commit's details or its hash.
 */
describe('IT-BLM-020 — the toggle, and what the annotation can copy', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());

  const openReadme = async (): Promise<vscode.TextEditor> => {
    const uri = vscode.Uri.file(join(root(), 'README.md'));
    return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  };

  it('toggles on and off from either command, and reports which state it is in', async () => {
    const extension = await api();
    const editor = await openReadme();
    assert.equal(extension.blame.isAnnotated(editor.document.uri), false, 'the control');

    await extension.blame.annotate(editor);
    assert.equal(extension.blame.isAnnotated(editor.document.uri), true);

    // **`hideAnnotations` is the same handler under a second id**, because a menu entry's
    // title is fixed by the manifest and cannot depend on a context key. Two entries gated on
    // `gongjubao.blameVisible` is how a toggle names the state it moves to.
    await vscode.commands.executeCommand('gongjubao.hideAnnotations');
    assert.equal(extension.blame.isAnnotated(editor.document.uri), false);

    // **Awaited by polling, not by the command.** `gongjubao.annotate` is a
    // `registerTextEditorCommand`, and VS Code resolves one when its (empty) edit applies —
    // not when the handler's promise settles. This file's own header records that for
    // REQ-PERF-007's budget; it bites a correctness test the same way, and the first run of
    // this case failed on exactly it.
    await vscode.commands.executeCommand('gongjubao.annotate');
    await waitFor(() => extension.blame.isAnnotated(editor.document.uri),
      'the annotations to come back');

    // Left off, so the next case starts where this one found things. Blame is keyed by
    // document URI and survives `closeAllEditors`, so `reset()` does not clear it.
    await vscode.commands.executeCommand('gongjubao.hideAnnotations');
    await waitFor(() => !extension.blame.isAnnotated(editor.document.uri), 'the annotations to go');
  });

  it('copies the full identity of the commit on the caret line', async () => {
    const extension = await api();
    const editor = await openReadme();
    await extension.blame.annotate(editor);
    editor.selection = new vscode.Selection(0, 0, 0, 0);

    await vscode.commands.executeCommand('gongjubao.copyCommitDetails');
    const copied = await vscode.env.clipboard.readText();

    // The **full** hash, not the abbreviation the column shows: this is the form somebody
    // pastes into a bug report or a `git show`, which is why it is a separate action from
    // Copy Revision Number rather than a longer version of it.
    const [hash, who, , subject] = copied.split('\n');
    assert.match(hash ?? '', /^(?:[0-9a-f]{64}|[0-9a-f]{40})$/);
    assert.match(who ?? '', /<.+@.+>/);
    assert.ok((subject ?? '').length > 0, `no subject in ${JSON.stringify(copied)}`);
  });

  it('says so rather than copying nothing when there is no annotation', async () => {
    const extension = await api();
    const editor = await openReadme();
    // Explicit, because blame is keyed by document URI and survives `closeAllEditors` — so
    // `reset()` leaves whatever the previous case turned on. The first run of this case read
    // the annotation a sibling test had left behind.
    if (extension.blame.isAnnotated(editor.document.uri)) {
      await vscode.commands.executeCommand('gongjubao.hideAnnotations');
      await waitFor(() => !extension.blame.isAnnotated(editor.document.uri), 'annotations off');
    }
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.env.clipboard.writeText('untouched');
    // With blame off there is no annotation on the line, and the clipboard is the user's —
    // silently replacing it with an empty string would be the worse of the two failures.
    await vscode.commands.executeCommand('gongjubao.copyCommitDetails');
    assert.equal(await vscode.env.clipboard.readText(), 'untouched');
  });
});
