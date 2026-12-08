import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, waitFor } from '../support/harness';

/**
 * A reload that lands in the middle of a page.
 *
 * @covers REQ-LOG-100
 *
 * **The defect this exists for.** `reload` and the webview's `requestMore` both reach `load`,
 * and nothing kept them apart. A rescan — and on a large repository they arrive in bursts —
 * set the paging cursor back to 0 and sent a `graph`, which *replaces* the webview's rows,
 * while the page it interrupted was still in git. That page then appended onto the replaced
 * set and wrote a cursor that no longer described it.
 *
 * Traced on the 250 000-commit reference repository, the webview oscillated 500 → 1 000 →
 * 500 → 1 000 for as long as it was scrolled: every page appended was undone by the reload
 * behind it, and the log could never grow past its second page. `E2E-PERF-002` saw it as
 * *"the log loaded 1 000 rows, not the whole history"* and spent two releases blamed on
 * rendering, which was innocent — the extension answered every page it was asked for, in
 * 1.3 s each, and the rows it sent were thrown away by the reload behind them.
 *
 * What is asserted here is the **seam**, not the symptom: two of the log's own `git log`
 * invocations must never be in flight at the same time. A tier-2 host has no webview to read
 * a row count from, and the overlap is the thing that was wrong.
 */
describe('IT-LOG-100 — a page and a reload never run at the same time', function () {
  this.timeout(120_000);

  const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');

  before(async () => {
    await reset();
    // Enough history for several pages at the size set below. `reset()` leaves the fixture
    // at its seed commit, so without these there is one commit, one page, and nothing to
    // interleave.
    for (const step of ['one', 'two', 'three', 'four', 'five']) {
      write(`paging-${step}.txt`, `${step}\n`);
      git('add', '-A');
      git('commit', '-m', `paging fixture ${step}`);
    }
    await configuration().update('initialPageSize', 2, vscode.ConfigurationTarget.Global);
  });

  after(async () => {
    (await api()).graph.streaming = true;
    await configuration().update('initialPageSize', undefined, vscode.ConfigurationTarget.Global);
  });

  it('serialises a reload against the page it interrupts', async () => {
    const extension = await api();
    // The `--skip` route, where each page is its own process: with M3's stream a reload and a
    // page are one process, and there would be nothing to overlap. The stream has its own cases.
    extension.graph.streaming = false;
    await extension.graph.reload();
    await waitFor(() => extension.graph.loaded > 0, 'the log to load its first page');

    /**
     * When each of the log's own invocations ran.
     *
     * The observer fires on completion and carries the duration, so the interval is
     * `[finished - durationMs, finished]`. `--date-order` is `graphArgs`' own signature —
     * the history view, blame and the commit index all run `git log` too, and only the
     * graph's pages are the thing being kept apart.
     */
    const pages: Array<{ from: number; to: number }> = [];
    const watching = extension.repositories.git.observe((record) => {
      if (record.args.includes('log') && record.args.includes('--date-order')) {
        const to = Date.now();
        pages.push({ from: to - record.durationMs, to });
      }
    });

    try {
      // Both at once, as they arrive in real use: a rescan finishing
      // while the user is scrolling. Neither is awaited before the other starts.
      await Promise.all([
        extension.graph.reload(),
        extension.graph.receive({ kind: 'requestMore', after: null }),
      ]);
    } finally {
      watching.dispose();
    }

    // The control: with nothing to overlap there is nothing to prove. Before the fix this
    // saw two, and they overlapped.
    assert.ok(pages.length >= 2, `the log ran ${pages.length} pages, so there was no race to lose`);

    const ordered = [...pages].sort((a, b) => a.from - b.from);
    for (let index = 1; index < ordered.length; index++) {
      const previous = ordered[index - 1]!;
      const current = ordered[index]!;
      assert.ok(current.from >= previous.to,
        `two of the log's pages overlapped: one ran ${previous.from}–${previous.to} and the `
        + `next started at ${current.from}, so a reload and a page were in git together`);
    }
  });
});
