/**
 * E2E-LOG-114 — the graph is a column with a bottom, and it scrolls.
 *
 * @covers REQ-LOG-114
 *
 * The arithmetic is `UT-LOG-114`'s. What only a rendered window can answer is whether the
 * arithmetic reached the DOM: that a row's padding follows the column rather than the lanes,
 * that the scrollbar exists at all, and — the half a stylesheet gets wrong — that scrolling it
 * moves the lanes and leaves the subjects exactly where they were.
 *
 * **The wide history is built here rather than in the scratch workspace**, and removed again.
 * The unfiltered log runs `git log --all` (see `filterArgs`), so unmerged branches are enough
 * to widen it — no merge topology needed. Leaving them in the shared fixture would put thirty
 * commits and a wide graph in front of every other tier-3 suite, several of which count rows.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openGitPanel, openLogWebview, leaveWebview } = require('./support/chrome');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
/**
 * Lanes enough to overflow the pane, **measured rather than guessed**.
 *
 * Two fixed counts were tried and both were wrong on some window. 30 lanes is 434 px and the
 * Log pane measured 855 px, so the graph fitted and the scrollbar correctly did not appear — a
 * working implementation failing a test that assumed a narrow pane. 90 lanes is 1 288 px,
 * which was wide enough there and not on a maximised window, where the pane measured
 * **3 041 px**: the guard below then refused to test anything, which is right and still not a
 * suite anyone can run. The count is computed from the pane the window actually gives.
 */
const LANE_WIDTH = 14;
/** Lanes past the pane's width, so the overflow is unambiguous rather than marginal. */
const SLACK = 20;
const PREFIX = 'wide/lane-';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

describe('E2E-LOG-114 — the graph column', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  /**
   * Make the log re-read the repository, without the command palette.
   *
   * `GraphView` refreshes when its view becomes visible, so selecting another panel tab and
   * coming back is a reload. The palette route was tried first and is the wrong tool here:
   * it took 36 s and did not run the command, and a fixture that silently fails to load
   * turns this suite's `before` into a timeout that says nothing about the requirement.
   */
  /** The Log toolbar's Compact toggle pressed or not (REQ-LOG-134), waited for until the page says so. */
  const setCompact = async (on) => {
    await driver().wait(async () => evaluate(`
      const button = document.getElementById('compact-graph');
      if (!button) return false;
      if ((button.getAttribute('aria-pressed') === 'true') !== ${on}) button.click();
      return (button.getAttribute('aria-pressed') === 'true') === ${on};`), TIMEOUT, `the Compact toggle never read ${on}`);
  };

  const reloadLog = async () => {
    await driver().switchTo().defaultContent();
    for (const tab of await driver().findElements({ css: '.part.panel .composite-bar .action-label' })) {
      const label = (await tab.getText().catch(() => '')).trim().toUpperCase();
      if (label === 'TERMINAL') {
        await tab.click();
        break;
      }
    }
    // REQ-TST-023: waited on, not slept through. The Git tab losing its `checked` mark is the
    // event that says the view went away, which is what makes coming back a reload.
    await driver().wait(async () => {
      const chosen = await driver().findElements(
        { css: '.part.panel .composite-bar .action-item.checked .action-label' });
      const label = chosen[0] ? (await chosen[0].getText().catch(() => '')).trim().toUpperCase() : '';
      // Terminal shown, not merely Git unchecked: mid-switch no tab is checked, and Git clicked then was undone by the
      // Terminal's own activation landing after it (E2E-LOG-134's DIAG in the gate of 7c05b1c3: TERMINAL checked, no Log).
      return label === 'TERMINAL';
    }, TIMEOUT, 'the panel never showed the Terminal tab');
    await openGitPanel();
    await driver().wait(async () => {
      const found = await driver().findElements({ css: '.part.panel .pane-header .title' });
      const titles = await Promise.all(found.map((t) => t.getText().catch(() => '')));
      return titles.some((title) => title.trim().toUpperCase() === 'LOG');
    }, TIMEOUT, 'the Git panel never came back');
  };

  /**
   * How many lanes it takes to overflow this window's Log pane.
   *
   * Sized against the **window**, not the pane. The pane is measured before the fixture is
   * built and can be wider by the time it is used — a panel that was 1 848 px when asked came
   * back 3 041 px after the reload, and a fixture cut to the first number then fitted. The
   * window cannot grow past itself, so lanes enough to cross it are enough to cross any pane
   * inside it.
   */
  const branchesFor = async () => {
    await ready();
    // The workbench's own width, read from the DOM. `driver.manage().window().getRect()` is
    // not available here — the Electron driver answers `unknown command:
    // 'Browser.getWindowForTarget'` — and the pane cannot be wider than the workbench.
    const width = await evaluate(
      'return (document.querySelector(".monaco-workbench") || document.body).clientWidth;');
    return Math.ceil(width / LANE_WIDTH) + SLACK;
  };

  before(async () => {
    // The pane is measured *first*, with whatever history the workspace already has, so the
    // fixture is built to overflow this window rather than a remembered one.
    const branches = await branchesFor();
    const head = git('rev-parse', 'HEAD').trim();
    // `commit-tree` rather than a checkout per branch: it reuses `HEAD`'s tree and writes one
    // object, so thirty lanes cost thirty git calls and no working-tree churn. Each branch
    // needs a commit of its own — a second label on `HEAD` is not a lane.
    for (let index = 0; index < branches; index++) {
      const commit = git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
        'commit-tree', `${head}^{tree}`, '-p', head, '-m', `lane ${index}`).trim();
      git('update-ref', `refs/heads/${PREFIX}${index}`, commit);
    }
    await ready();
    await reloadLog();
    await openLogWebview();
    // Rows first. The log is shared with every suite before this one, and one of them can
    // leave it filtered or reloading — an empty log then reads as a fixture that failed to
    // build, which is the wrong thing to report.
    try {
      await driver().wait(
        async () => (await evaluate('return document.querySelectorAll(".row").length;')) > 0,
        TIMEOUT, 'the log never showed a row');
    } catch (error) {
      console.log(`DIAG empty-log=${JSON.stringify(await evaluate(`
        return {
          filter: (document.getElementById('filter-text') || {}).value,
          chips: [...document.querySelectorAll('.chip')].map((c) => c.textContent.trim()),
          body: document.body.className,
          spacer: (document.getElementById('spacer') || {}).style.height,
        };`))}`);
      throw error;
    }

    // REQ-LOG-134: the plain graph is this suite's subject; the compact one (on by default) would draw the thirty
    // lanes as arrows and fit the pane. Off here, back on in `after`.
    await setCompact(false);

    // The control for everything below: a fixture narrower than the pane would let a broken
    // implementation pass, because no scrollbar is the right answer when the graph fits.
    const fixture = await evaluate(`
      return {
        rows: document.querySelectorAll('.row').length,
        lanes: parseFloat(document.getElementById('graph-scroll-spacer').style.width || '0'),
        pane: document.getElementById('scroller').clientWidth,
      };`);
    assert.equal(fixture.rows > 0 && fixture.lanes > fixture.pane, true,
      `the fixture must be wider than the pane to test anything: ${JSON.stringify(fixture)}`);
    await driver().wait(async () =>
      await evaluate('return !document.getElementById("graph-scroll").hidden;'),
      30_000, 'the graph never became wide enough to need a scrollbar');
  });

  after(async () => {
    await openLogWebview().then(() => setCompact(true)).catch(() => undefined);
    await leaveWebview();
    // A generous upper bound rather than the count that was built: a run that failed before
    // `branches` was computed still has to clean up whatever an earlier run left.
    for (let index = 0; index < 400; index++) {
      try { git('branch', '-D', `${PREFIX}${index}`); } catch { /* already gone */ }
    }
    // Reloaded on the way out as well, so the suites after this one see the fixture they
    // expect rather than thirty lanes this one left behind.
    await reloadLog();
  });

  /** Rows in the order they are drawn — the DOM order is insertion order, and rows recycle. */
  const ROWS_IN_ORDER =
    '[...document.querySelectorAll(".row")].sort((a, b) => a.offsetTop - b.offsetTop)';

  it('gives the row text its floor, whatever the graph wants', async () => {
    // The resize is dispatched *inside* the measuring script, and that is the whole trick:
    // listeners run synchronously, so the column is recomputed from the same `clientWidth`
    // the assertion then reads. Doing it in a separate round trip left the two a pixel apart
    // — the pane really does change width between renders, as a vertical scrollbar arrives.
    const measured = await evaluate(`
      window.dispatchEvent(new Event('resize'));
      const scroller = document.getElementById('scroller');
      const rows = ${ROWS_IN_ORDER};
      return {
        pane: scroller.clientWidth,
        padding: parseFloat(getComputedStyle(rows[0]).paddingLeft),
        lanes: document.getElementById('graph-scroll-spacer').getBoundingClientRect().width,
        subjects: rows.slice(0, 5).map((row) => {
          const box = row.querySelector('.subject').getBoundingClientRect();
          return { width: box.width, right: box.right };
        }),
        edge: scroller.getBoundingClientRect().right,
      };`);
    assert.ok(measured.lanes > measured.pane - 260,
      `the fixture is not wide enough to be a test: ${measured.lanes}px of lanes`);
    assert.ok(measured.padding <= measured.pane - 260,
      `the graph took ${measured.padding}px of a ${measured.pane}px pane`);
    for (const subject of measured.subjects) {
      assert.ok(subject.width > 0, 'a subject was squeezed to nothing');
      assert.ok(subject.right <= measured.edge + 1,
        'a subject was pushed past the right edge of the pane');
    }
  });

  it('can be scrolled to the far side of the graph', async () => {
    const reach = await evaluate(`
      const strip = document.getElementById('graph-scroll');
      return { travel: strip.scrollWidth - strip.clientWidth, lanes: document.getElementById('graph-scroll-spacer').getBoundingClientRect().width };`);
    assert.ok(reach.travel > 0, 'the scrollbar has nowhere to go');
    assert.equal(Math.round(reach.travel + (await evaluate(
      'return document.getElementById("graph-scroll").clientWidth;'))), Math.round(reach.lanes),
      'scrolling to the end does not reach the last lane');
  });

  it('moves the lanes and leaves the subjects where they were', async () => {
    // The clause a plain `overflow-x` on the scroller would fail: the text must not travel.
    // Keyed by hash, not by position in the DOM: rows are recycled as the log scrolls, so
    // `querySelectorAll` twice can hand back two different sets of five commits and the
    // comparison would be between unrelated rows.
    const subjectLefts = `
      const wanted = arguments[0];
      const found = {};
      for (const row of document.querySelectorAll('.row')) {
        if (wanted.includes(row.dataset.hash)) {
          found[row.dataset.hash] = Math.round(row.querySelector('.subject').getBoundingClientRect().left);
        }
      }
      return found;`;
    const hashes = await evaluate(
      `return ${ROWS_IN_ORDER}.slice(0, 5).map((r) => r.dataset.hash);`);
    const before = await driver().executeScript(subjectLefts, hashes);
    await evaluate(`
      const strip = document.getElementById('graph-scroll');
      strip.scrollLeft = strip.scrollWidth;
      strip.dispatchEvent(new Event('scroll'));`);
    // The scroll landing is the event to wait for; the repaint it triggers is synchronous
    // with it, so once this is true the canvas has already been redrawn at the new offset.
    await driver().wait(
      async () => await evaluate('return document.getElementById("graph-scroll").scrollLeft > 0;'),
      TIMEOUT, 'the graph never scrolled');
    const after = await driver().executeScript(subjectLefts, hashes);
    assert.ok(Object.keys(before).length >= 3, 'the control: some subjects were measured');
    assert.deepEqual(after, before, 'scrolling the graph moved the subjects with it');
  });
});
