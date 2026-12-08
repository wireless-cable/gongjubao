/**
 * E2E-NTF-013 — the Log's details pane waits as DESIGN §8.1 draws it.
 *
 * @covers REQ-NTF-013
 *
 * The host answers a selection in a few milliseconds, too fast to see a wait, so the page is
 * told a wait began and ended with the same `waiting` message the host sends, posted inside the
 * page. What is read is what the indicator then draws, by the clock: the badge at once and
 * nothing dimmed, from 300 ms the content at 50 % and the overlay with its ring, from 10 s the
 * bar in it; an empty pane shows the overlay with its label instead of a badge; all of it gone
 * with the end of the wait. `E2E_SHOTS` names a folder for one screenshot per theme at 600 ms.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { skipBecause, ready, openLogWebview, leaveWebview, openGitPanel } = require('./support/chrome');

const TIMEOUT = 30_000;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const THEMES = [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']];
const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

/**
 * What a region and its indicator look like now; `arguments` are none. The Log draws three
 * indicators, so the layer is the one with the region's label (`data-label`), and `pane` the region.
 */
const look = (label, region) => `
  const pane = ${region};
  const shown = (element) => !!element && !element.hidden && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const layer = document.querySelector('.waiting-layer[data-label="${label}"]');
  const badge = layer && layer.querySelector('.waiting-badge');
  const box = layer && layer.querySelector('.waiting-box');
  const first = pane.firstElementChild;
  const paneBox = pane.getBoundingClientRect();
  const boxRect = box ? box.getBoundingClientRect() : null;
  const live = [...document.querySelectorAll('[role="status"], [aria-live]')];
  return {
    live: live.map((each) => ({ role: each.getAttribute('role'), polite: each.getAttribute('aria-live'), hidden: each.hidden || getComputedStyle(each).display === 'none', text: each.textContent })),
    busy: pane.getAttribute('aria-busy'),
    rows: document.querySelectorAll('#scroller .row').length,
    badge: shown(badge) ? badge.textContent : null,
    box: shown(box),
    ring: shown(layer && layer.querySelector('.waiting-ring')),
    boxLabel: shown(layer && layer.querySelector('.waiting-box .waiting-label')) ? layer.querySelector('.waiting-box .waiting-label').textContent : null,
    bar: shown(layer && layer.querySelector('.waiting-box .waiting-bar')),
    badgeInside: shown(badge) ? (() => { const b = badge.getBoundingClientRect(); const p = paneBox; return b.top >= p.top - 1 && b.right <= p.right + 1 && b.left >= p.left - 1; })() : null,
    dim: first ? getComputedStyle(first).opacity : null,
    paneOpacity: getComputedStyle(pane).opacity,
    hidden: layer ? layer.getAttribute('aria-hidden') : null,
    pointer: layer ? getComputedStyle(layer).pointerEvents : null,
    centred: boxRect && shown(box) ? Math.abs((boxRect.left + boxRect.right) / 2 - (paneBox.left + paneBox.right) / 2) < 2
      && Math.abs((boxRect.top + boxRect.bottom) / 2 - (paneBox.top + paneBox.bottom) / 2) < 2 : null,
  };`;
/** The details pane's fields and message, or the pane itself while it holds nothing. */
const LOOK = look('Loading commit details…', "document.querySelector('#details .details-info') || document.getElementById('details')");
const LOOK_FILES = look('Loading changed files…', "document.querySelector('#details .files')");
const LOOK_ROWS = look('Updating…', "document.getElementById('scroller')");

describe('E2E-NTF-013 — the Log\'s details pane waits as DESIGN §8.1 draws it', function () {
  this.timeout(300_000);
  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);
  /** Post `waiting` (or the page's `busy`) inside the page, then read `reading` after each of `after` milliseconds. */
  const during = (waiting, after, reading = LOOK, kind = 'waiting') => driver().executeAsyncScript(`
    const done = arguments[arguments.length - 1];
    const read = () => { ${reading} };
    window.postMessage(${kind === 'busy' ? '{ kind: \'busy\', busy: ' + waiting + ' }' : '{ kind: \'waiting\', waiting: ' + waiting + ', key: \'e2e-ntf-013\' }'}, '*');
    const seen = [];
    const started = performance.now();
    const next = (index) => {
      if (index === ${JSON.stringify(after)}.length) { done(seen); return; }
      setTimeout(() => { seen.push(read()); next(index + 1); }, Math.max(0, ${JSON.stringify(after)}[index] - (performance.now() - started)));
    };
    next(0);`);
  const select = async (index) => {
    // A row already selected keeps the pane as it is: select the other one first.
    await evaluate(`const rows = document.querySelectorAll('.row');
      if (rows[${index}].getAttribute('aria-selected') === 'true') rows[${1 - index}].click();`);
    await driver().sleep(300);
    await evaluate(`document.querySelectorAll('.row')[${index}].click();`);
    await driver().wait(async () => evaluate(
      "const pane = document.getElementById('details'); return !!pane && document.body.dataset.details === 'open' && pane.childElementCount > 0;"),
    TIMEOUT, 'the details pane to show the commit');
    // The host's own wait and answer for that click land after the pane first fills: a wait
    // posted before they settle is ended by them.
    await driver().sleep(1000);
  };

  let start = '';

  before(async () => {
    start = git('rev-parse', 'HEAD').trim();
    for (const n of [1, 2]) {
      git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
        'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', `waiting ${n}`);
    }
    await ready();
    await openGitPanel();
    await openLogWebview();
    await driver().wait(async () => (await evaluate("return document.querySelectorAll('.row').length;")) >= 2, TIMEOUT, 'the Log\'s rows');
    await select(1);
  });

  after(async () => {
    try { await driver().executeAsyncScript("const done = arguments[0]; window.postMessage({ kind: 'waiting', waiting: false, key: 'e2e-ntf-013' }, '*'); setTimeout(done, 50);"); } catch { /* left the page */ }
    await leaveWebview();
    git('reset', '-q', '--soft', start);
  });

  it('a pane with content: the badge at once, the dim and the ring from 300 ms, the bar from 10 s, all gone with the wait', async () => {
    const [early, later, long] = await during(true, [100, 600, 10_400]);
    assert.deepEqual({ busy: early.busy, badge: early.badge, box: early.box, dim: early.dim }, { busy: 'true', badge: 'Loading commit details…', box: false, dim: '1' },
      `under 300 ms: the badge only, nothing dimmed: ${JSON.stringify(early)}`);
    assert.deepEqual(
      { badge: later.badge, box: later.box, ring: later.ring, boxLabel: later.boxLabel, bar: later.bar, dim: later.dim, paneOpacity: later.paneOpacity, hidden: later.hidden, pointer: later.pointer, centred: later.centred },
      { badge: 'Loading commit details…', box: true, ring: true, boxLabel: null, bar: false, dim: '0.5', paneOpacity: '1', hidden: 'true', pointer: 'none', centred: true },
      `from 300 ms: the content (not the pane) at 50 %, the overlay centred on the pane with its ring: ${JSON.stringify(later)}`);
    assert.equal(long.bar, true, `from 10 s the bar joins the ring: ${JSON.stringify(long)}`);
    // One live region, there before the wait, never hidden; quiet for 300 ms and 600 ms, the label at 10 s.
    for (const [at, seen, text] of [[100, early, ''], [600, later, ''], [10_400, long, 'Loading commit details…']]) {
      assert.deepEqual(seen.live, [{ role: 'status', polite: 'polite', hidden: false, text }], `the page's live region at ${at} ms: ${JSON.stringify(seen.live)}`);
    }
    const [ended] = await during(false, [50]);
    assert.deepEqual({ busy: ended.busy, badge: ended.badge, box: ended.box, dim: ended.dim }, { busy: null, badge: null, box: false, dim: '1' },
      `the end of the wait leaves nothing behind: ${JSON.stringify(ended)}`);
  });

  it('an empty pane: nothing under 300 ms, then the overlay with the label and no badge', async () => {
    await evaluate("document.getElementById('details').replaceChildren();");
    const [early, later] = await during(true, [100, 600]);
    await during(false, [50]);
    await select(0);
    assert.deepEqual({ badge: early.badge, box: early.box }, { badge: null, box: false }, `under 300 ms nothing is drawn: ${JSON.stringify(early)}`);
    assert.deepEqual({ badge: later.badge, box: later.box, ring: later.ring, boxLabel: later.boxLabel },
      { badge: null, box: true, ring: true, boxLabel: 'Loading commit details…' }, `from 300 ms the overlay holds the ring and the label: ${JSON.stringify(later)}`);
  });

  describe('E2E-LOG-130 — the rows, the details and the changed files each wait under their own indicator', () => {
    it('a refresh keeps the rows: Updating… at once, dimmed under the overlay from 300 ms, gone with the wait', async () => {
      const [early, later] = await during(true, [100, 600], LOOK_ROWS, 'busy');
      const [ended] = await during(false, [50], LOOK_ROWS, 'busy');
      assert.ok(early.rows >= 2, `the rows are there: ${JSON.stringify(early)}`);
      assert.deepEqual({ busy: early.busy, badge: early.badge, box: early.box, dim: early.dim, badgeInside: early.badgeInside },
        { busy: 'true', badge: 'Updating…', box: false, dim: '1', badgeInside: true }, `under 300 ms: the badge over the rows only: ${JSON.stringify(early)}`);
      assert.deepEqual({ rows: later.rows, badge: later.badge, box: later.box, ring: later.ring, boxLabel: later.boxLabel, dim: later.dim, paneOpacity: later.paneOpacity },
        { rows: early.rows, badge: 'Updating…', box: true, ring: true, boxLabel: null, dim: '0.5', paneOpacity: '1' },
        `from 300 ms: the same rows at 50 % under the overlay: ${JSON.stringify(later)}`);
      assert.deepEqual({ busy: ended.busy, badge: ended.badge, box: ended.box, dim: ended.dim, rows: ended.rows },
        { busy: null, badge: null, box: false, dim: '1', rows: early.rows }, `the end leaves the rows and nothing else: ${JSON.stringify(ended)}`);
      // No strip any more: the badge is the one Updating… on the page.
      assert.equal(await evaluate("return document.querySelectorAll('.refreshing').length;"), 0);
    });

    it('a 100 ms refresh never dims and never draws the overlay', async () => {
      const [early] = await during(true, [90], LOOK_ROWS, 'busy');
      const after = await during(false, [30, 600], LOOK_ROWS, 'busy');
      assert.deepEqual({ badge: early.badge, box: early.box, dim: early.dim }, { badge: 'Updating…', box: false, dim: '1' }, JSON.stringify(early));
      for (const seen of after) {
        assert.deepEqual({ busy: seen.busy, badge: seen.badge, box: seen.box, dim: seen.dim }, { busy: null, badge: null, box: false, dim: '1' }, JSON.stringify(seen));
      }
    });

    it('a new selection: the details and the changed files each carry their own badge and dim, once', async () => {
      // A commit with files: the oldest row, the scratch repository's seed.
      await evaluate("const rows = document.querySelectorAll('#scroller .row'); rows[rows.length - 1].click();");
      await driver().wait(async () => evaluate("return document.querySelectorAll('#details .files .file-entry').length > 0;"), TIMEOUT, 'the changed files of the seed commit');
      await driver().sleep(1000);
      const both = `return { info: (() => { ${LOOK} })(), files: (() => { ${LOOK_FILES} })() };`;
      const [early, later] = await during(true, [100, 600], both);
      const [ended] = await during(false, [50], both);
      await select(0);
      assert.deepEqual([early.info.badge, early.files.badge, early.info.badgeInside, early.files.badgeInside],
        ['Loading commit details…', 'Loading changed files…', true, true], `a badge in each region at once: ${JSON.stringify(early)}`);
      for (const [name, seen] of Object.entries(later)) {
        assert.deepEqual({ busy: seen.busy, box: seen.box, dim: seen.dim, paneOpacity: seen.paneOpacity },
          { busy: 'true', box: true, dim: '0.5', paneOpacity: '1' }, `${name} from 300 ms: its content at 50 %, once: ${JSON.stringify(seen)}`);
      }
      for (const [name, seen] of Object.entries(ended)) {
        assert.deepEqual({ busy: seen.busy, badge: seen.badge, box: seen.box, dim: seen.dim }, { busy: null, badge: null, box: false, dim: '1' }, `${name}: ${JSON.stringify(seen)}`);
      }
    });
  });

  it('screenshots at 600 ms in three themes (when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(shots, { recursive: true });
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    try {
      for (const [label, theme] of THEMES) {
        await leaveWebview();
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await driver().sleep(2500);
        await openLogWebview();
        await select(1);
        await during(true, [600]);
        await leaveWebview();
        writeFileSync(join(shots, `E2E-NTF-013-${label}.png`), await driver().takeScreenshot(), 'base64');
        await openLogWebview();
        await during(false, [50]);
      }
    } finally {
      await leaveWebview();
      writeFileSync(settings, original);
      await driver().sleep(1500);
      await openLogWebview();
    }
  });
});
