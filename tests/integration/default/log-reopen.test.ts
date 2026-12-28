import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, giveBackViews, showStub } from '../support/harness';

/**
 * Reopening the log paints what it last drew (REQ-LOG-120).
 *
 * @covers REQ-LOG-120
 *
 * Without the fix the Log recreated the graph from scratch each time it was opened. The last
 * graph shows at once, with an indicator while it updates.
 *
 * REQ-ARC-033 does not set `retainContextWhenHidden` — that holds the whole DOM of a long
 * history for a view nobody is looking at — so the webview is torn down on every hide and its
 * script starts again with nothing, then waits on `git log`. The rows are still in the
 * extension, and nothing about that requirement says the *extension host* must forget them.
 *
 * **What is asserted is the order of the messages, which is the whole of the feature.** A
 * `graph` carrying rows must be posted *before* the reload's own page, and it must be
 * accompanied by `busy`. A test that only checked the rows arrive eventually would pass
 * against the defect.
 */
describe('IT-LOG-120 — the log reopens on the page it last drew', function () {
  after(giveBackViews);
  this.timeout(120_000);

  /** A webview that records what the extension posts to it, and when. */
  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    const visibility = new vscode.EventEmitter<void>();
    const view = {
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
      onDidChangeVisibility: visibility.event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    };
    return { view, posted };
  };

  const graphs = (posted: Record<string, unknown>[]) =>
    posted.filter((message) => message.kind === 'graph');

  before(async () => {
    await reset();
    for (const step of ['one', 'two', 'three']) {
      write(`reopen-${step}.txt`, `${step}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `reopen fixture ${step}`);
    }
    await (await api()).repositories.rescan();
  });

  it('posts the cached page, marked busy, before git has answered', async () => {
    const extension = await api();

    // One open to establish a drawn page. Which state the shared extension was left in by an
    // earlier suite does not matter: what this needs is that *a* page has been drawn.
    const first = stubView();
    showStub(extension.graph, first.view);
    await extension.graph.receive({ kind: 'ready' });
    const drawn = graphs(first.posted).at(-1)?.rows as unknown[] | undefined;
    assert.ok(drawn && drawn.length > 0, 'nothing was drawn, so there is nothing to cache');

    // Reopening. A fresh stub is exactly what a torn-down webview is: a new page, no rows.
    const warm = stubView();
    showStub(extension.graph, warm.view);
    await extension.graph.receive({ kind: 'ready' });

    /**
     * **The order is the feature, and it is also the control.**
     *
     * Without the cache the first thing a reopen posts is `load`'s own `busy: true`, and the
     * first `graph` arrives a page of `git log` later — 1.2–1.4 s on the reference repository,
     * which is the second and a half of empty view the report is about. With it, rows come
     * first and `busy` says they are being refreshed. Asserting only that rows arrive
     * *eventually* would pass against the defect.
     */
    const order = warm.posted.map((message) => message.kind);
    const firstGraph = order.indexOf('graph');
    const firstBusy = order.indexOf('busy');
    assert.ok(firstGraph >= 0, 'reopening posted no graph at all');
    assert.ok(firstBusy >= 0, 'reopening never said it was busy');
    assert.ok(firstGraph < firstBusy,
      `the reopen posted busy at ${firstBusy} and its first rows only at ${firstGraph}`);

    const cached = warm.posted[firstGraph];
    const cachedRows = cached?.rows as unknown[] | undefined;
    assert.ok(cachedRows && cachedRows.length > 0, 'the first graph posted on reopen was empty');
    assert.equal(cachedRows.length, drawn.length, 'the cached page is not the page that was drawn');

    // **And it does not invite paging.** The cursor is back at zero; a `more: true` here is a
    // request for the next page against a position the view is not at, which is REQ-LOG-100.
    assert.equal(cached?.more, false, 'the cached page claimed there was more to fetch');
  });
});

/**
 * Showing a view again draws it once.
 *
 * @covers REQ-LOG-120, REQ-ARC-033
 *
 * **Reported from a WSL window (0.11.14):** the remote extension host connection broke right after the Git view was
 * shown again. Measured on `large` while chasing it: every show of the Git container ran the Log's `git log` twice
 * and posted its page three times — the visibility event reloaded, and so did the `ready` of the page the show
 * creates (REQ-ARC-033 keeps no page while hidden) — and a tree page with a change made while it was hidden posted
 * all its rows twice, 2 MB each for 5 000 branches. The `ready` alone is enough: it paints the cached page and
 * reloads (REQ-LOG-120), and a tree page's `ready` draws.
 *
 * The stub webview stands for the page a show creates: hidden, shown, then its `ready`, in the order VS Code
 * delivers them (measured: the visibility event about 250 ms before the page's `ready`).
 */
describe('IT-PERF-116 — showing a view again draws it once', function () {
  after(giveBackViews);
  this.timeout(120_000);

  // A stub that stays would be on show in each later suite: it is hidden, and the page of VS Code comes back.
  const back: (() => void)[] = [];
  afterEach(() => { for (const each of back.splice(0)) each(); });

  const stubView = (owner: object) => {
    const posted: Record<string, unknown>[] = [];
    const visibility = new vscode.EventEmitter<void>();
    const view = {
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
      onDidChangeVisibility: visibility.event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
      description: '',
    };
    const toggle = (visible: boolean) => {
      view.visible = visible;
      visibility.fire();
    };
    const held = owner as { view: vscode.WebviewView | undefined };
    const before = held.view;
    back.push(() => {
      toggle(false);
      held.view = before;
    });
    return { view, posted, toggle };
  };

  it('the Log: one reload and two pages (the cached one and git\'s) per show', async () => {
    const extension = await api();
    const { view, posted, toggle } = stubView(extension.graph);
    showStub(extension.graph, view as unknown as vscode.WebviewView);
    await extension.graph.receive({ kind: 'ready' });
    // The control: the first open drew a page, so the show below has a cached one to paint.
    assert.ok(posted.some((message) => message.kind === 'graph' && (message.rows as unknown[]).length > 0), 'the first open drew nothing');

    toggle(false);
    posted.length = 0;
    const reload = extension.graph.reload.bind(extension.graph);
    let reloads = 0;
    // The view calls `this.reload({ quiet })`, so the arguments are passed on.
    extension.graph.reload = (...args: unknown[]) => {
      reloads += 1;
      return (reload as (...each: unknown[]) => Promise<void>)(...args);
    };
    try {
      toggle(true);
      // `ready` awaits its reload, which the old code queued behind the visibility event's: both are done here.
      await extension.graph.receive({ kind: 'ready' });
    } finally {
      extension.graph.reload = reload;
    }
    const graphs = posted.filter((message) => message.kind === 'graph');
    // The old code reloaded on the visibility event too.
    assert.equal(reloads, 1, `one show reloaded the Log ${reloads} times`);
    assert.equal(graphs.length, 2, `one show posted ${graphs.length} pages: ${posted.map((message) => message.kind).join(', ')}`);
    assert.ok((graphs[1]!.rows as unknown[]).length > 0, 'the reload drew no rows');
  });

  it('a tree page (Branches): its rows once per show, after a change made while hidden', async () => {
    const extension = await api();
    const page = extension.branchListTree;
    const { view, posted, toggle } = stubView(page);
    page.resolveWebviewView(view as unknown as vscode.WebviewView);
    await page.receive({ type: 'ready' });
    toggle(false);
    // A change while hidden leaves the page stale: drawn when it shows.
    await extension.branchList.refresh();
    posted.length = 0;
    toggle(true);
    await page.receive({ type: 'ready' });
    const rows = posted.filter((message) => message.type === 'rows');
    assert.equal(rows.length, 1, `one show posted the rows ${rows.length} times`);
    assert.ok((rows[0]!.rows as unknown[]).length > 0, 'the page drew no rows');
  });
});
