import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, waitFor, write, giveBackViews, showStub } from '../support/harness';

/**
 * The highlighters' repository-wide answers are read once per reload, not once per page.
 *
 * @covers REQ-PERF-013
 *
 * **Measured:** with *Current Branch* on, every page
 * of the Log re-ran `git rev-list <branch>` — **1.33 s** and 250 000 hashes on the reference
 * repository — and rebuilt the set from it, though nothing it answers changes between pages:
 * a commit, a checkout or a toggled highlighter all reload, and a reload starts at page one.
 *
 * Asserted as a count, which is REQ-PERF-013's rule: the pages after the first run no `rev-list`; then the
 * branch tip moves and the reload asks again. The highlights are checked against git's own
 * answer on every page, so a set computed once and then lost would fail too.
 */
describe('IT-PERF-113 — the Log reads the Current Branch highlighter once per reload', function () {
  after(giveBackViews);
  this.timeout(120_000);

  const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');

  /** A webview that records what the extension posts to it. */
  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    return {
      posted,
      view: {
        visible: true,
        webview: {
          options: {},
          html: '',
          cspSource: 'self',
          asWebviewUri: (uri: vscode.Uri) => uri,
          onDidReceiveMessage: () => ({ dispose: () => undefined }),
          postMessage: (message: Record<string, unknown>) => {
            posted.push(message);
            return Promise.resolve(true);
          },
        },
        onDidChangeVisibility: new vscode.EventEmitter<void>().event,
        onDidDispose: new vscode.EventEmitter<void>().event,
        show: () => undefined,
      },
    };
  };

  /**
   * The rows the page shows — from the last `graph` (which replaces them) onward. Counting
   * every page ever posted read the rows of a reload that had started before the highlighter was
   * switched on, unhighlighted and already replaced: IT-PERF-113 failed twice in B's full runs,
   * "row …: highlighted false, on main true", never alone.
   */
  const shownRows = (posted: readonly Record<string, unknown>[]) => {
    const drawn = posted.filter((message) => message.kind === 'graph' || message.kind === 'appendGraph');
    let last = 0;
    drawn.forEach((message, index) => { if (message.kind === 'graph') last = index; });
    return drawn.slice(last).flatMap((message) => message.rows as { hash: string; highlights: string[] }[]);
  };

  /** Turn the highlighters on or off through the command's own quick pick. */
  async function highlight(ids: readonly string[]): Promise<void> {
    const original = vscode.window.showQuickPick;
    (vscode.window as { showQuickPick: unknown }).showQuickPick = async (items: readonly { id: string }[]) =>
      items.filter((item) => ids.includes(item.id));
    try {
      await vscode.commands.executeCommand('gongjubao.toggleHighlighter');
    } finally {
      (vscode.window as { showQuickPick: unknown }).showQuickPick = original;
    }
  }

  before(async () => {
    await reset();
    // Commits on `main` and on a side branch, so a page holds rows of both and the highlight
    // has something to tell apart.
    git('checkout', '-q', '-b', 'side');
    for (const step of ['s1', 's2']) {
      write(`side-${step}.txt`, `${step}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `side ${step}`);
    }
    git('checkout', '-q', 'main');
    for (const step of ['m1', 'm2', 'm3']) {
      write(`main-${step}.txt`, `${step}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `main ${step}`);
    }
    await configuration().update('initialPageSize', 2, vscode.ConfigurationTarget.Global);
    await (await api()).repositories.rescan();
  });

  after(async () => {
    await highlight([]);
    // `reset()` keeps branches; a `side` left behind breaks the next suite that makes one.
    git('checkout', '-q', 'main');
    git('branch', '-D', 'side');
    await configuration().update('initialPageSize', undefined, vscode.ConfigurationTarget.Global);
    await reset();
  });

  it('counts the rows the page shows: a later reload replaces an earlier one (the control)', () => {
    const stale = { hash: 'a', highlights: [] as string[] };
    const fresh = { hash: 'a', highlights: ['currentBranch'] };
    const more = { hash: 'b', highlights: ['currentBranch'] };
    const posted = [
      { kind: 'graph', rows: [stale] }, { kind: 'busy' },
      { kind: 'graph', rows: [fresh] }, { kind: 'appendGraph', rows: [more] },
    ];
    assert.deepEqual(shownRows(posted), [fresh, more]);
    // The old count, every posted page, holds the stale row: the shape B's failures had.
    const every = posted.flatMap((message) => (message.rows ?? []) as typeof stale[]);
    assert.ok(every.includes(stale));
  });

  it('runs rev-list once for three pages, highlights every page, and again when the tip moves', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);

    const revLists: string[][] = [];
    const watching = extension.repositories.git.observe((record) => {
      if (record.args.includes('rev-list') && record.args.at(-1) === 'main') revLists.push([...record.args]);
    });
    try {
      // The race, every run: a reload already under way when the highlighter is switched on.
      // Measured: with it, counting every posted row failed 3 of 3; the page shows the later one.
      void extension.graph.reload();
      await new Promise((resolve) => { setImmediate(resolve); });
      await highlight(['currentBranch']);
      // The toggle reloads, which is where the answer is read; what follows are pages.
      assert.ok(revLists.length >= 1, 'turning Current Branch on never asked git for the branch (the control)');
      const firstPage = revLists.length;
      await extension.graph.receive({ kind: 'requestMore', after: null });
      await extension.graph.receive({ kind: 'requestMore', after: null });
      assert.ok(extension.graph.loaded >= 6, `three pages of two should be loaded, got ${extension.graph.loaded}`);

      const onMain = new Set(git('rev-list', 'main').split('\n').filter(Boolean));
      const rows = shownRows(stub.posted);
      // The control: rows of both kinds, on more than one page, or the check below proves nothing.
      assert.ok(rows.some((row) => onMain.has(row.hash)) && rows.some((row) => !onMain.has(row.hash)),
        'the pages hold no side-branch row, so a wrong highlight could not be seen');
      for (const row of rows) {
        assert.equal(row.highlights.includes('currentBranch'), onMain.has(row.hash),
          `row ${row.hash.slice(0, 7)}: highlighted ${row.highlights.includes('currentBranch')}, on main ${onMain.has(row.hash)}`);
      }
      assert.equal(revLists.length, firstPage, `rev-list ran ${revLists.length - firstPage} more times for two more pages`);

      // Whichever reload the moved tip causes — the state event's or this one — asks again.
      const beforeCommit = revLists.length;
      write('main-m4.txt', 'm4\n');
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', 'main m4');
      await extension.repositories.rescan();
      await extension.graph.reload();
      await waitFor(() => revLists.length > beforeCommit, 'rev-list to be asked again after the branch tip moved');
    } finally {
      watching.dispose();
    }
  });
});
