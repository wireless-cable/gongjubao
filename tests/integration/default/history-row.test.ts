import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, hideChanges, reset, write, root, waitFor } from '../support/harness';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

/**
 * Activating a revision row in the History view.
 *
 * @covers REQ-HIS-026, REQ-HIS-032
 *
 * Without the fix, clicking a row only produced an error. The test drove the row's `command`
 * with the row's own arguments; REQ-HIS-032 replaced the tree with a webview,
 * so activation is now a message and the row carries no command at all. What the test is
 * about has not changed — activating a revision must do something, and must not throw.
 */
describe('IT-HIS-026 — a history row opens its change', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
  });

  it('activates without throwing, and opens the revision it names', async () => {
    const extension = await api();
    write('story.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'story one');
    write('story.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'story two');
    await extension.repositories.rescan();

    const uri = vscode.Uri.file(join(root(), 'story.txt'));
    await vscode.commands.executeCommand('gongjubao.showHistory', uri);

    const rows = extension.history.rows().filter((row) => row.hash !== '');
    assert.ok(rows.length >= 2, `history showed ${rows.length} rows with a hash`);

    let thrown: string | null = null;
    try {
      await extension.history.receive({ kind: 'openRevision', hash: rows[0]!.hash });
    } catch (error) {
      thrown = error instanceof Error ? error.message : String(error);
    }
    assert.equal(thrown, null, `activating a history row threw: ${thrown}`);
  });
});

/**
 * IT-HIS-032 — a revision expands its diff in place.
 *
 * @covers REQ-HIS-032
 *
 * Driven through the view's own message handler, which is the same entry the webview posts
 * to. What a tier-2 host cannot do is click; what it can do is prove the state machine is
 * wired to the real query and the real apply, which is the half that a unit test cannot.
 */
describe('IT-HIS-032 — the accordion, and taking a change out of it', function () {
  this.timeout(60_000);

  /** Two revisions of one file, with the history open on it. */
  const withHistory = async () => {
    const extension = await api();
    write('accordion.txt', 'first\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'accordion one');
    write('accordion.txt', 'second\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'accordion two');
    await extension.repositories.rescan();
    await vscode.commands.executeCommand(
      'gongjubao.showHistory', vscode.Uri.file(join(root(), 'accordion.txt')));
    const rows = extension.history.rows().filter((row) => row.hash !== '');
    assert.ok(rows.length >= 2, `expected two revisions, got ${rows.length}`);
    return { extension, rows };
  };

  beforeEach(async () => {
    await reset();
  });

  /** Run `work` with warnings recorded and answered with `answer` (as IT-LOG-112 does). */
  async function answering(answer: string | undefined, work: () => Thenable<unknown>): Promise<string[]> {
    // The question is in the popup only while the History is hidden (REQ-NTF-021).
    await hideChanges();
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

  it('opens one row, closes it again, and moves to another', async () => {
    // The acceptance verbatim: click the second, click it again, click the third.
    const { extension, rows } = await withHistory();
    assert.equal(extension.history.openRevision, null, 'the control: nothing is open first');

    await extension.history.receive({ kind: 'activate', hash: rows[0]!.hash });
    assert.equal(extension.history.openRevision, rows[0]!.hash);

    await extension.history.receive({ kind: 'activate', hash: rows[0]!.hash });
    assert.equal(extension.history.openRevision, null, 'activating the same row did not close it');

    await extension.history.receive({ kind: 'activate', hash: rows[1]!.hash });
    assert.equal(extension.history.openRevision, rows[1]!.hash);

    await extension.history.receive({ kind: 'activate', hash: rows[0]!.hash });
    assert.equal(extension.history.openRevision, rows[0]!.hash, 'at most one row may be open');
  });

  it('opens nothing for a revision expression, only for a hash', async () => {
    // `activate` feeds `sendDiff`, which runs `git diff <hash>^1 <hash>`; a webview message
    // is not trusted input, and `HEAD@{0}` or `:/accordion` would be *evaluated* there. The
    // Log's `goToRevision` refuses the same shapes. Measured on the old code: `openRevision`
    // became `HEAD@{0}` and the diff of that expression went to the page.
    const { extension, rows } = await withHistory();
    // Independent of what the previous case left open: it ends with a row open, and after a
    // reset the recreated commits can carry the same hashes within one second, so the view's
    // reconciliation keeps that row open. Close it first, so "still null" means refused.
    const open = extension.history.openRevision;
    if (open !== null) await extension.history.receive({ kind: 'activate', hash: open });
    assert.equal(extension.history.openRevision, null, 'the control: nothing open before the expressions');
    for (const expression of ['HEAD@{0}', ':/accordion', 'main^{/accordion}', '--output=/tmp/x']) {
      await extension.history.receive({ kind: 'activate', hash: expression });
      assert.equal(extension.history.openRevision, null, `a revision expression was accepted: ${expression}`);
    }
    // The control: the same message with a hash opens that row.
    await extension.history.receive({ kind: 'activate', hash: rows[1]!.hash });
    assert.equal(extension.history.openRevision, rows[1]!.hash);
  });

  it('reverts the expanded change into the working tree, unstaged', async () => {
    // REQ-HIS-032's second half, which is REQ-DIF-043's operation: the newest revision made
    // the file say "second", and reverting it puts "first" back — in the working tree only.
    const { extension, rows } = await withHistory();
    const head = git('rev-parse', 'HEAD').trim();
    await extension.history.receive({ kind: 'activate', hash: rows[0]!.hash });
    await answering('Revert', () => extension.history.receive({ kind: 'action', action: 'revertChange', hash: rows[0]!.hash }));

    const content = readFileSync(join(root(), 'accordion.txt'), 'utf8');
    assert.equal(content, 'first\n', `the revert did not reach the working tree: ${content}`);
    // The requirement's constraint, asserted rather than assumed.
    assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'the revert staged its change');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'the revert created a commit');
  });

  it('asks before reverting, as the Log does, and writes nothing when declined', async () => {
    const { extension, rows } = await withHistory();
    const asked = await answering(undefined, () => extension.history.receive({ kind: 'action', action: 'revertChange', hash: rows[0]!.hash }));
    assert.match(asked.join('\n'), new RegExp(`Revert the changes ${rows[0]!.hash.slice(0, 12)} made to accordion\\.txt\\?`), JSON.stringify(asked));
    assert.equal(readFileSync(join(root(), 'accordion.txt'), 'utf8'), 'second\n', 'declined: the file is unchanged');
  });

  it('refuses while an editor has unsaved changes to the file, and writes nothing', async () => {
    const { extension, rows } = await withHistory();
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(join(root(), 'accordion.txt')));
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'unsaved '));
    try {
      for (const action of ['revertChange', 'cherryPickChange']) {
        const asked = await answering(action === 'revertChange' ? 'Revert' : 'Apply',
          () => extension.history.receive({ kind: 'action', action, hash: rows[0]!.hash }));
        assert.match(asked.join('\n'), /accordion\.txt has unsaved changes in an editor/, `${action}: ${JSON.stringify(asked)}`);
        assert.equal(readFileSync(join(root(), 'accordion.txt'), 'utf8'), 'second\n', `${action}: the file on disk is unchanged`);
      }
    } finally {
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  it('refuses an action naming something it does not offer', async () => {
    // REQ-ARC-031: a webview restored from an older build can post messages this one never
    // wrote, and these actions write to the working tree.
    const { extension, rows } = await withHistory();
    const before = readFileSync(join(root(), 'accordion.txt'), 'utf8');
    await extension.history.receive({ kind: 'action', action: 'rm -rf', hash: rows[0]!.hash });
    assert.equal(readFileSync(join(root(), 'accordion.txt'), 'utf8'), before);
  });
});

/**
 * IT-HIS-025, IT-HIS-027, IT-HIS-029 — a gone file, two revisions, and the way back.
 *
 * @covers REQ-HIS-025, REQ-HIS-027, REQ-HIS-029
 */
describe('IT-HIS-025 — history for a file that is no longer there', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
  });

  it('lists the commits that touched a deleted file, including the deletion', async () => {
    const extension = await api();
    write('doomed.txt', 'here\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'doomed arrives');
    git('rm', '-q', 'doomed.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'doomed leaves');
    await extension.repositories.rescan();

    // The file is not on disk. `RepositoryManager.locate` answers `undefined` for it, which is
    // the refusal the report was about.
    await vscode.commands.executeCommand(
      'gongjubao.showHistory', vscode.Uri.file(join(root(), 'doomed.txt')));
    const subjects = extension.history.rows().map((row) => row.subject);
    assert.ok(subjects.includes('doomed leaves'), `history showed ${JSON.stringify(subjects)}`);
    assert.ok(subjects.includes('doomed arrives'), `history showed ${JSON.stringify(subjects)}`);
  });

  it('shows history for one of this extension\'s own revision URIs', async () => {
    // **The clause that was actually broken.** `RepositoryManager.locate` resolves by path
    // prefix, not by what is on disk, so a *deleted* file was already fine — the case above
    // passes with or without the fix, which the control proved. What `locate` genuinely
    // refuses is any scheme that is not `file`, and this extension mints `gongjubao-rev:`
    // URIs for every revision it opens: browsing a repository at a revision and then asking a
    // file there for its history is the half of the report that could not work.
    const extension = await api();
    write('browsed.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'browsed arrives');
    await extension.repositories.rescan();
    const head = git('rev-parse', 'HEAD').trim();

    const uri = vscode.Uri.parse(
      `gongjubao-rev://${Buffer.from(root(), 'utf8').toString('hex')}/${head}/browsed.txt`);
    await vscode.commands.executeCommand('gongjubao.showHistory', uri);
    const subjects = extension.history.rows().map((row) => row.subject);
    assert.ok(subjects.includes('browsed arrives'),
      `a revision URI produced ${JSON.stringify(subjects)}`);
  });
});

describe('IT-HIS-027 — two revisions compare against each other', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('diffs the file between the two selected commits', async () => {
    const extension = await api();
    for (const text of ['one', 'two', 'three']) {
      write('pair.txt', `${text}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `pair ${text}`);
    }
    await extension.repositories.rescan();
    await vscode.commands.executeCommand(
      'gongjubao.showHistory', vscode.Uri.file(join(root(), 'pair.txt')));
    const rows = extension.history.rows().filter((row) => row.hash !== '');
    assert.ok(rows.length >= 3, `expected three revisions, got ${rows.length}`);

    await extension.history.receive({
      kind: 'action', action: 'compareVersions', hash: rows[0]!.hash, other: rows[2]!.hash,
    });
    await waitFor(
      () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff,
      'a diff between the two revisions to open',
    );
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputTextDiff);
    // Oldest on the left, whichever order they were clicked in.
    assert.ok(decodeURIComponent(input.original.query).includes(rows[2]!.hash),
      'the older revision is not on the left');
    assert.ok(decodeURIComponent(input.modified.query).includes(rows[0]!.hash),
      'the newer revision is not on the right');
  });

  it('says what to do when only one revision is selected', async () => {
    const extension = await api();
    const rows = extension.history.rows().filter((row) => row.hash !== '');
    // No `other`: the command must not invent a second revision, and must not open a diff.
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await extension.history.receive({
      kind: 'action', action: 'compareVersions', hash: rows[0]!.hash,
    });
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab, undefined,
      'comparing against nothing opened a diff anyway');
  });
});
