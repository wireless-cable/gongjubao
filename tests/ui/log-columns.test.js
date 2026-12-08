/**
 * E2E-LOG-021 and E2E-LOG-008 — the Log's column header and collapsed runs, in a real window.
 *
 * @covers REQ-LOG-020, REQ-LOG-021, REQ-LOG-008
 *
 * What tier 2 cannot see: that the header lines up with the rows, that a resize handle moves
 * both by the same amount, that the order reaches the rows, and that a collapsed run is drawn
 * as one row saying how many it hides. Reordering is driven with Alt+Left, the keyboard route
 * to the same `moveColumn` a drag calls: WebDriver cannot synthesise HTML5 drag-and-drop in
 * Chromium, so the mouse drag itself is not exercised here.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { VSBrowser, Key } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, rightClickInWebview, runCommandByKeyboard, clickOutsideWebview, switchToWebviewWith } = require('./support/chrome');
const { openMenuLabels, openMenuSeparators, pickFromOpenMenu } = require('./support/native-menu');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const BRANCH = 'collapse/demo';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);

/** The header's columns after Subject, in order, by class. */
const headerOrder = () => evaluate(
  'return [...document.querySelectorAll("#columns button")].map((b) => b.className.replace("col-", ""));');
/** The first row's cells among author/date/hash, in order. */
const rowOrder = () => evaluate(`
  const row = document.querySelector('.row');
  return row ? [...row.children].map((c) => c.className).filter((c) => ['author', 'date', 'hash'].includes(c)) : null;`);

/**
 * The header's right-click menu is VS Code's own. Pick `text` from it, as a keyboard user does, and come
 * back into the Log; returns the menu's labels.
 */
async function chooseFromColumnMenu(text) {
  await rightClickInWebview('#columns');
  await leaveWebview();
  const labels = await pickFromOpenMenu(text, 'the column header');
  await openLogWebview();
  return labels;
}

describe('E2E-LOG-021 — the column header', function () {
  this.timeout(180_000);

  before(async () => {
    await ready();
    await openLogWebview();
    await driver().wait(async () => (await evaluate('return document.querySelectorAll(".row").length;')) > 0,
      TIMEOUT, 'the log has rows');
    await driver().wait(async () => (await headerOrder()).includes('hash'), TIMEOUT, 'the header has its columns');
  });

  after(async () => {
    await chooseFromColumnMenu('Reset Column Order and Widths').catch(() => undefined);
    await leaveWebview();
  });

  // A click in the editor area, outside the webview, closes the column menu. The drawn
  // menu is the header cell's drop-down (its click); the right-click opens VS Code's own (below).
  it('closes the column menu on a click in the editor area, outside the webview', async () => {
    // A real click, as a user's: it gives the webview the focus that the click outside then takes away.
    await driver().actions().click(await driver().findElement({ css: '#columns .col-hash' })).perform();
    const opened = () => evaluate('return !!document.querySelector(".column-menu");');
    await driver().wait(opened, TIMEOUT, 'the column menu');
    assert.equal(await evaluate('return document.hasFocus();'), true, 'the control: the webview has the focus before the click outside');
    assert.equal(await evaluate('return document.querySelector(".column-menu").classList.contains("ij-menu");'), true, 'not the shared menu\'s look');
    assert.equal(await evaluate('return document.querySelector(".column-menu").getAttribute("aria-label");'), 'Columns');
    // DESIGN §7.4: the tick is the check glyph in the 26 px check column, not a '✓'
    // in the label; the label is the column's name.
    const ticks = await evaluate(`
      return [...document.querySelectorAll('.column-menu [role="menuitemcheckbox"]')].map((item) => {
        const glyph = item.querySelector('svg.menu-check');
        const box = item.getBoundingClientRect();
        const at = glyph?.getBoundingClientRect();
        return { checked: item.getAttribute('aria-checked'), text: item.textContent,
          glyph: at ? { left: Math.round(at.left - box.left), width: Math.round(at.width) } : null,
          column: parseFloat(getComputedStyle(item).paddingLeft) };
      });`);
    assert.deepEqual(ticks.map(({ checked, text }) => ({ checked, text })),
      [{ checked: 'true', text: 'Author' }, { checked: 'true', text: 'Date' }, { checked: 'true', text: 'Hash' }], JSON.stringify(ticks));
    for (const tick of ticks) {
      assert.ok(tick.glyph && tick.glyph.width === 16 && tick.glyph.left >= 0 && tick.glyph.left + tick.glyph.width <= tick.column,
        `the tick is not in the check column: ${JSON.stringify(tick)}`);
    }
    // Tab closes the menu and gives the header cell the focus back.
    await driver().actions().sendKeys(Key.TAB).perform();
    await driver().sleep(300);
    assert.equal(await opened(), false, 'Tab left the column menu open');
    assert.equal(await evaluate('return document.activeElement === document.querySelector("#columns .col-hash");'), true,
      `Tab gave the focus to ${await evaluate('return document.activeElement?.outerHTML.slice(0, 80) ?? null;')}`);
    await driver().actions().click(await driver().findElement({ css: '#columns .col-hash' })).perform();
    await driver().wait(opened, TIMEOUT, 'the column menu, again');
    await clickOutsideWebview();
    await switchToWebviewWith('#scroller[role="grid"]');
    assert.equal(await evaluate('return document.hasFocus();'), false, 'the control: the click left the focus in the webview');
    await driver().wait(async () => !(await opened()), 5_000).catch(() => assert.fail('the column menu stayed open after a click outside the webview'));
  });

  it('draws one header cell per visible column, in the rows\' order', async () => {
    const header = await headerOrder();
    const cells = await rowOrder();
    assert.deepEqual(header, ['author', 'date', 'hash']);
    // With the details pane open the author and date cells are hidden, not removed.
    assert.deepEqual(cells, ['author', 'date', 'hash']);
  });

  it('moves Hash left with Alt+Left, in the header and in the rows', async () => {
    await evaluate('document.querySelector("#columns .col-hash").focus();');
    await driver().actions().keyDown(Key.ALT).sendKeys(Key.ARROW_LEFT).keyUp(Key.ALT).perform();
    await driver().wait(async () => JSON.stringify(await headerOrder()) === '["author","hash","date"]',
      TIMEOUT, 'the header to reorder');
    await driver().wait(async () => JSON.stringify(await rowOrder()) === '["author","hash","date"]',
      TIMEOUT, `the rows to follow the header: ${JSON.stringify(await rowOrder())}`);
  });

  it('widens Hash by its left edge, header and rows alike', async () => {
    const width = (selector) => evaluate(`return document.querySelector(arguments[0]).getBoundingClientRect().width;`, selector);
    const before = await width('#columns .col-hash');
    // Dispatched rather than driven: WebDriver's pointer actions do not reach into the nested
    // webview frames (measured: not one event arrived), which is why the other helpers here
    // dispatch their events too. The handler's own code runs either way.
    const dragged = await evaluate(`
      const handle = document.querySelector('#columns .col-hash .col-resize');
      if (!handle) return false;
      const box = handle.getBoundingClientRect();
      const at = (x) => ({ bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: box.top + 2 });
      handle.dispatchEvent(new PointerEvent('pointerdown', at(box.left + 2)));
      for (let step = 1; step <= 6; step++) handle.dispatchEvent(new PointerEvent('pointermove', at(box.left + 2 - step * 10)));
      handle.dispatchEvent(new PointerEvent('pointerup', at(box.left - 58)));
      return true;`);
    assert.ok(dragged, 'no resize handle on Hash');
    await driver().wait(async () => (await width('#columns .col-hash')) >= before + 50, TIMEOUT,
      `the header cell to widen from ${before}`);
    const header = await width('#columns .col-hash');
    const row = await width('.row .hash');
    assert.ok(Math.abs(header - row) <= 1, `the row's cell follows: header ${header}, row ${row}`);
  });

  // VS Code's menu, which has no check marks: each column is a Show or a Hide item, whichever applies.
  it('hides Hash from VS Code\'s header menu, and shows it again', async () => {
    const shown = await chooseFromColumnMenu('Hide Hash Column');
    assert.deepEqual(shown, ['Hide Author Column', 'Hide Date Column', 'Hide Hash Column', 'Reset Column Order and Widths']);
    await driver().wait(async () => !(await headerOrder()).includes('hash'), TIMEOUT, 'Hash to leave the header');
    await driver().wait(async () => evaluate('return !document.querySelector(".row .hash");'), TIMEOUT, 'and the rows');
    // No drawn menu opened on the right-click: VS Code's is the one.
    assert.equal(await evaluate('return !!document.querySelector(".column-menu");'), false, 'the page drew its own menu as well');
    await rightClickInWebview('#columns');
    await leaveWebview();
    assert.deepEqual(await openMenuLabels('the column header, Hash hidden'),
      ['Hide Author Column', 'Hide Date Column', 'Show Hash Column', 'Reset Column Order and Widths']);
    assert.equal(await openMenuSeparators(), 1, 'Reset is not set apart');
    await pickFromOpenMenu('Show Hash Column', 'the column header');
    await openLogWebview();
    await driver().wait(async () => (await headerOrder()).includes('hash'), TIMEOUT, 'Hash to come back');
  });
});

describe('E2E-LOG-008 — a collapsed run is one row that says how many it hides', function () {
  this.timeout(180_000);
  let collapsed = false;

  before(async () => {
    await ready();
    // Four commits on a branch of their own: the tip keeps its row (it carries the branch) and
    // the three below it, with no refs, are the run.
    const base = git('rev-parse', 'HEAD').trim();
    let parent = base;
    for (const n of [1, 2, 3, 4]) {
      parent = git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
        'commit-tree', `${parent}^{tree}`, '-p', parent, '-m', `collapse demo ${n}`).trim();
    }
    git('update-ref', `refs/heads/${BRANCH}`, parent);
    await leaveWebview();
  });

  after(async () => {
    await leaveWebview();
    // Expanded again if the test stopped while collapsed, so later suites count every row.
    if (collapsed) await runCommandByKeyboard('Expand Linear Branches').catch(() => undefined);
    try { git('branch', '-D', BRANCH); } catch { /* already gone */ }
  });

  it('shows the branch tip with "⋯ 3 more" after Collapse, and the hidden commits as rows again after Expand', async () => {
    await runCommandByKeyboard('Collapse Linear Branches');
    collapsed = true;
    await openLogWebview();
    await driver().wait(async () => evaluate(
      `return [...document.querySelectorAll('.row .subject')].some((s) => s.textContent.includes('collapse demo 4') && s.textContent.includes('⋯ 3 more'));`),
    TIMEOUT, 'the tip to say it hides three').catch(async (error) => {
      const rows = await evaluate(`return [...document.querySelectorAll('.row .subject')].slice(0, 8).map((s) => s.textContent);`);
      throw new Error(`${error.message}; the first rows: ${JSON.stringify(rows)}`);
    });
    const hidden = await evaluate(
      `return [...document.querySelectorAll('.row .subject')].filter((s) => /collapse demo [123]$/.test(s.textContent.trim())).length;`);
    assert.equal(hidden, 0, 'the three are not rows');

    await leaveWebview();
    // Collapsed, the palette offers Expand (and no longer Collapse).
    await runCommandByKeyboard('Expand Linear Branches');
    collapsed = false;
    await openLogWebview();
    await driver().wait(async () => evaluate(
      `return [...document.querySelectorAll('.row .subject')].some((s) => s.textContent.trim() === 'collapse demo 2');`),
    TIMEOUT, 'the run to come back');
  });
});
