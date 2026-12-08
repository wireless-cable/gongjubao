const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview } = require('../support/chrome');

/**
 * E2E-PERF-002 — the log's DOM does not grow with history (REQ-PERF-002).
 *
 * @covers REQ-PERF-002
 *
 * `UT-PERF-002` covers the window arithmetic and covers it deliberately: it is a pure
 * function, and a tier-1 test can put 250 000 rows through it in a millisecond. What it
 * cannot say is whether the *renderer* honours the answer, and that is the whole of this
 * requirement — "using virtual rendering so DOM node count stays proportional to the
 * viewport, not to history length". A renderer that computed a window and then appended a
 * row per commit anyway would pass every test but this one.
 *
 * Its own window, on the 250 000-commit reference repository, because the acceptance is a
 * node count at that size and the scratch repository has tens of commits. See
 * `tools/run-ui-tests.mjs` for why that is a second `extest` invocation rather than a
 * second folder.
 */
describe('E2E-PERF-002 — the log renders a viewport, not a history', function () {
  // A full load of 250 000 commits through the real webview, a page at a time.
  this.timeout(900_000);

  /**
   * The workspace's own settings file, written mid-test.
   *
   * `gongjubao.log.initialPageSize` is `scope: window`, so a workspace folder may set it
   * and VS Code applies the change live — no reload, no Settings editor to drive. It is 500
   * for the first reading, which is the number the acceptance names, and raised for the
   * second: at 500 rows a page, loading 250 000 commits is 500 round trips, and `git log
   * --skip=N` is O(N), so that is minutes of git for one node count.
   *
   * It is set in this run's own workspace file, which the runner writes fresh for each run:
   * a file in the shared reference repository was seen by a run beside this one
   * and outlived a run that died, and the next one then started at 25 000 rows.
   */
  const workspace = process.env.GONGJUBAO_LARGE_WORKSPACE ?? '';
  const setPageSize = (size) => {
    const file = JSON.parse(readFileSync(workspace, 'utf8'));
    writeFileSync(workspace, `${JSON.stringify({ ...file, settings: { 'gongjubao.log.initialPageSize': size } }, null, 2)}\n`);
  };

  /** Everything the log has drawn inside its scroller, rows and their contents alike. */
  const nodeCount = () => VSBrowser.instance.driver.executeScript(
    'return document.querySelectorAll("#scroller *").length;');

  /**
   * How many commits the log holds, read from the DOM.
   *
   * `aria-rowcount` is REQ-A11Y-002's — the grid tells a screen reader how long it really
   * is, which is exactly the number this test needs and the only honest source for it.
   * Reading `graph.loaded` instead would be asserting on extension-side state, which
   * REQ-TST-031 forbids and which would also not prove the webview ever received it.
   */
  const rowCount = async () => Number(await VSBrowser.instance.driver.executeScript(
    'return document.querySelector("#scroller").getAttribute("aria-rowcount");'));

  it('draws no more nodes for 250 000 commits than for 500', async function () {
    assert.ok(workspace,
      'the runner must name the large workspace file, or this suite is measuring the wrong one');

    await ready();
    await openLogWebview();

    const driver = VSBrowser.instance.driver;
    await driver.wait(async () => (await rowCount()) === 500, 120_000,
      'the log never loaded its first page of 500');
    const atFiveHundred = await nodeCount();

    // The control for the reading: a
    // webview that drew nothing would report zero nodes and satisfy every ratio below.
    assert.ok(atFiveHundred > 0, 'the log drew no nodes at all, so there is nothing to compare');

    // The page size is raised **without** reopening the log, and that is deliberate rather
    // than convenient: `load` reads `initialPageSize` per page, so the next `requestMore`
    // picks up the new value on its own. Leaving the webview and coming back sends a fresh
    // `graph`, which *replaces* the rows rather than appending to them — and measured, that
    // route ended with the webview holding 249 500 rows against the extension's 250 000, one
    // slice adrift. Not reopening is both simpler and the path a user is on.
    setPageSize(25_000);

    // Scrolling to the bottom is what asks for more — `main.ts` posts `requestMore` from the
    // scroll handler. Repeated until the count stops moving, because the last page is short.
    //
    // **The `scroll` event is dispatched by hand, and that is not belt and braces.** A scroll
    // event is fired in the "update the rendering" step, so a document that is not being
    // painted queues it instead of delivering it — and the window a tier-3 run drives is not
    // reliably painting. Measured here: the first scroll's event arrived, the second's did not,
    // and the one it had queued was delivered the instant the test left the frame, two minutes
    // later. That is what "the log loaded 1 000 rows" was — the extension had answered every
    // page it was asked for, in 1.3 s each, and was never asked again.
    //
    // Setting `scrollTop` is still what moves the viewport; dispatching the event is what makes
    // the handler run now rather than at the next paint. The handler decides paging
    // synchronously (see `requestMoreIfNeeded`), so this drives the same path a wheel does.
    let previous = -1;
    while (previous < await rowCount()) {
      previous = await rowCount();
      await driver.executeScript(
        'const s = document.querySelector("#scroller"); s.scrollTop = s.scrollHeight;'
        + 's.dispatchEvent(new Event("scroll"));');
      await driver.wait(async () => (await rowCount()) > previous, 120_000,
        `the log stopped loading at ${previous} rows`).catch(() => undefined);
    }

    const loaded = await rowCount();
    const atAll = await nodeCount();
    await leaveWebview();

    // The second control. Without it a log that stopped at its first page would compare 500
    // against 500 and pass the requirement it exists to test.
    assert.equal(loaded, 250_000, `the log loaded ${loaded} rows, not the whole history`);

    assert.ok(atAll <= atFiveHundred * 2,
      `the log drew ${atAll} nodes with 250 000 commits loaded against ${atFiveHundred} with `
      + `500 — ${(atAll / atFiveHundred).toFixed(1)}×, of the 2× REQ-PERF-002 allows`);
  });
});
