import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { api, git, hideChanges, reset, write, waitFor, fileRows, quiesce, root } from '../support/harness';

/**
 * Choosing a file inside a commit opens that file's history.
 *
 * @covers REQ-HIS-030
 *
 * A file selected in a commit's changed files in the Log also opens that file's history in the
 * History tab. Clicking a file posts `openFileDiff`; without the fix that handler opened the diff
 * and nothing else.
 *
 * Asserted on the History view's **rows**, not on the command returning. A view still
 * showing the previous file is indistinguishable from a working one unless the contents are
 * read, and the second case below is what makes the first mean something: history is pointed
 * at one file, then the log is asked for another, and the rows must follow.
 */
describe('IT-HIS-030 — a file chosen in a commit opens its history', function () {
  this.timeout(60_000);

  /** Two files, each with its own commits, so "the rows followed" is falsifiable. */
  const build = (): { alpha: string; beta: string; head: string } => {
    write('alpha.txt', 'one\n');
    write('beta.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'both files');
    write('alpha.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'alpha again');
    write('beta.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'beta again');
    return { alpha: 'alpha.txt', beta: 'beta.txt', head: git('rev-parse', 'HEAD').trim() };
  };

  // REQ-HIS-032 replaced the tree with a webview, so the rows come from the view's own model
  // rather than from `getChildren` — the same rows, read where they now live.
  const subjects = (history: Awaited<ReturnType<typeof api>>['history']): string[] =>
    history.rows().map((row) => row.subject);

  /**
   * Wait for the History view to be showing a given commit.
   *
   * **The history is no longer awaited by the click that starts it** (REQ-PERF-012): the log
   * opens the diff first and reveals the history behind it, because on a long-lived file in a
   * large repository a 12 ms diff was waiting on a 17 658 ms walk. So these read the rows
   * after they arrive rather than on the next line — which is what a user does too.
   */
  const untilHistoryShows = async (
    history: Awaited<ReturnType<typeof api>>['history'],
    subject: string,
  ): Promise<string[]> => {
    await waitFor(() => subjects(history).some((label) => label.includes(subject)),
      `the History view to show "${subject}"`);
    return subjects(history);
  };

  beforeEach(async () => {
    await reset();
  });

  it('re-targets the History view at the file the log was asked about', async () => {
    const extension = await api();
    const { beta, head } = build();
    await extension.repositories.rescan();

    // Exactly the message the webview posts when a changed file is clicked.
    await extension.graph.receive({ kind: 'openFileDiff', hash: head, path: beta });

    const rows = await untilHistoryShows(extension.history, 'beta again');
    assert.ok(rows.length > 0, 'the History view showed no rows at all');
    assert.ok(!rows.some((label) => label.includes('alpha again')),
      `history is showing alpha.txt's commits as well: ${JSON.stringify(rows)}`);
  });

  it('follows a second selection, rather than keeping the first file', async () => {
    // The control that makes the first test worth anything. Without it, a History view that
    // happened to be showing the right file already would pass.
    const extension = await api();
    const { alpha, beta, head } = build();
    await extension.repositories.rescan();

    await extension.graph.receive({ kind: 'openFileDiff', hash: head, path: beta });
    const first = await untilHistoryShows(extension.history, 'beta again');
    await extension.graph.receive({ kind: 'openFileDiff', hash: head, path: alpha });
    const second = await untilHistoryShows(extension.history, 'alpha again');
    assert.notDeepEqual(first, second, 'the History view did not change when a different file was chosen');
  });
});

/**
 * Reverting from history shows up without touching anything else.
 *
 * @covers REQ-HIS-033
 *
 * Without the fix, Revert This Change from a file's history reverted the file, but nothing showed
 * it until the file was opened from Changes.
 *
 * The write worked. What failed was the report of it — and a version-control tool whose
 * destructive actions appear to do nothing is one people repeat until they do damage.
 */
describe('IT-HIS-033 — a revert from history reaches the Changes tree', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());

  it('shows the reverted file as modified with no further interaction', async () => {
    const extension = await api();
    write('reverted.txt', 'one\n');
    git('add', '-A');
    git('commit', '-m', 'add reverted.txt');
    write('reverted.txt', 'one\ntwo\n');
    git('add', '-A');
    git('commit', '-m', 'the change to revert');
    const target = git('rev-parse', 'HEAD').trim();
    await extension.repositories.rescan();
    await quiesce(extension.repositories);

    // The control: nothing is modified before the revert, so a tree that was already showing
    // this file would not prove anything below.
    assert.deepEqual(fileRows(extension.changes).map((row) => row.entry?.path), []);

    await extension.history.show(vscode.Uri.file(join(root(), 'reverted.txt')));
    await waitFor(() => extension.history.rows().length > 0, 'the history rows');
    // It asks first, as the Log's Revert This File's Changes does; answered Revert, in the popup because the History is hidden.
    await hideChanges();
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Revert');
    try {
      await extension.history.receive({ kind: 'action', action: 'revertChange', hash: target });
    } finally {
      window.showWarningMessage = warn;
    }

    // **No `waitFor`, deliberately.** The requirement is that the refresh happens *before*
    // the action reports success, so the row is there on the next line or the requirement is
    // not met. Polling here would pass against the debounced watcher this replaces, which is
    // exactly the behaviour the reporter experienced as "nothing happened".
    const rows = fileRows(extension.changes).map((row) => row.entry?.path);
    assert.deepEqual(rows, ['reverted.txt'],
      `the Changes tree did not show the revert: ${JSON.stringify(rows)}`);
  });
});
