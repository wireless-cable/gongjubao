/**
 * E2E-LOG-139 — the compact graph's bundle in a real Log: at most 5 columns, the rest one grey line with stacked arrows.
 *
 * @covers REQ-LOG-139
 *
 * Twenty-four branches off one commit (the base, HEAD), each one commit newer than the base, all at the top of the
 * Log: the base's row is where every link arrives, more than 5 columns. Read from the page: each row's `data-lane`
 * and the canvas's width; the pixels at the bundle's arrowheads in `descriptionForeground`, in `focusBorder` under
 * the pointer, with the row's tooltip; a click on the stack opens the drawn menu of its commits, whose keys and items
 * work, and *Show N more…* opens VS Code's Quick Pick of all of them. Screenshots of the dense rows in Dark Modern,
 * Light Modern and High Contrast go to `.vscode-test/screenshots/bundle-*.png`.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, openGitPanel, runCommandByKeyboard } = require('./support/chrome');
const { withTheme } = require('./support/blame-columns');

const TIMEOUT = 30_000;
const TIPS = 24;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (...args) => execFileSync('git', args, { cwd: SCRATCH, encoding: 'utf8', env });
/** A commit dated `at` seconds from now plus a day, so the Log's date order is the order written here. */
const dated = (at, ...args) => {
  const date = `@${Math.floor(Date.now() / 1000) + 86_400 + at} +0000`;
  return execFileSync('git', ['-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', ...args], {
    cwd: SCRATCH, encoding: 'utf8', env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).trim();
};

describe('E2E-LOG-139 — the compact graph: at most 5 columns, the rest in one bundle with a menu of its ends', function () {
  this.timeout(300_000);
  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  let start = '';
  let base = '';
  /** The tips, newest first. */
  let tips = [];

  /**
   * The point in the bundle's column of the row above the base, where the collapsed links' upward arrows are drawn:
   * `at` 0.5 its middle, 0.25 the upper half they point into.
   */
  const point = (at) => `
    const row = document.querySelector('.row[data-hash="${tips.at(-1)}"]');
    const scroller = document.getElementById('scroller');
    if (!row) throw new Error('no row above the base: ' + JSON.stringify({ top: scroller.scrollTop, height: scroller.clientHeight,
      rows: [...document.querySelectorAll('.row .subject')].map((each) => each.textContent) }));
    const box = row.getBoundingClientRect();
    const canvas = document.getElementById('lanes').getBoundingClientRect();
    const x = canvas.left + 4 * 14 + 7;
    const y = box.top + box.height * ${at};`;
  /** The pixel 4.5 px above that row's middle in the bundle's column (inside its first arrowhead), and two colours. */
  const pixel = () => `${point(0.5)}
    const lanes = document.getElementById('lanes');
    const dpr = lanes.width / lanes.getBoundingClientRect().width;
    const data = lanes.getContext('2d').getImageData(Math.round((x - canvas.left) * dpr), Math.round((y - 4.5 - canvas.top) * dpr), 1, 1).data;
    const pen = document.createElement('canvas').getContext('2d');
    const rgb = (name) => { pen.fillStyle = '#000'; pen.fillStyle = getComputedStyle(document.body).getPropertyValue(name).trim(); pen.fillRect(0, 0, 1, 1);
      return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const style = getComputedStyle(document.body);
    return { pixel: [...data].slice(0, 3), grey: rgb('--vscode-descriptionForeground'), focus: rgb('--vscode-focusBorder'), title: row.title };`;
  const near = (a, b) => a.every((value, index) => Math.abs(value - b[index]) <= 24);
  const hover = () => evaluate(`${point(0.5)} row.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y })); return true;`);
  const unhover = () => evaluate("document.getElementById('scroller').dispatchEvent(new MouseEvent('mouseleave')); return true;");
  const openMenu = () => evaluate(`${point(0.25)} row.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
    const menu = document.querySelector('.bundle-menu');
    return menu && { label: menu.getAttribute('aria-label'), role: menu.getAttribute('role'), title: menu.querySelector('.bundle-menu-title')?.textContent,
      items: [...menu.querySelectorAll('button')].map((each) => ({ role: each.getAttribute('role'), name: each.getAttribute('aria-label') ?? each.textContent })),
      separators: menu.querySelectorAll('hr').length, focused: document.activeElement === menu.querySelector('button') };`);
  /**
   * The base row on screen, in a Log wide enough for 5 lanes: the test window's pane gives the graph column its
   * 28 px minimum (REQ-LOG-114), so the page's body is made 900 px wide, as E2E-TW-005 does.
   */
  const reveal = async () => {
    await evaluate(`document.body.style.width = '900px'; window.dispatchEvent(new Event('resize'));
      const scroller = document.getElementById('scroller');
      scroller.scrollTop = Math.max(0, ${TIPS} * 22 - scroller.clientHeight / 2);`);
    await driver().wait(async () => evaluate(`return !!document.querySelector('.row[data-hash="${tips.at(-1)}"]')
      && document.getElementById('lanes').getBoundingClientRect().width >= 5 * 14;`), TIMEOUT, 'the base row in a wide graph column');
    // Nothing selected: a selected commit's own links are never collapsed (REQ-LOG-134), and the base is every link's end.
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
    await driver().wait(async () => (await selected()).length === 0, TIMEOUT, 'a row stayed selected after Escape');
  };
  const selected = () => evaluate("return [...document.querySelectorAll('.row[aria-selected=\"true\"]')].map((row) => row.dataset.hash);");

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    dated(0, 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'bundle base');
    base = git('rev-parse', 'HEAD').trim();
    for (let n = 0; n < TIPS; n++) {
      const tip = dated(1000 - n, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', `bundle tip ${n}`);
      git('update-ref', `refs/heads/bundle/t${n}`, tip);
      tips.push(tip);
    }
    await openGitPanel();
    await leaveWebview();
    await runCommandByKeyboard('GongJuBao: Refresh Log');
    await openLogWebview();
    await driver().wait(async () => evaluate(`return ${JSON.stringify([...tips, base])}.every((hash) => document.querySelector('.row[data-hash="' + hash + '"]'));`),
      TIMEOUT, 'the fixture\'s rows');
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
  });

  beforeEach(async () => {
    await openLogWebview();
    await reveal();
  });

  after(async () => {
    await evaluate("document.body.style.width = ''; window.dispatchEvent(new Event('resize'));").catch(() => undefined);
    await leaveWebview();
    git('reset', '-q', '--soft', start);
    for (let n = 0; n < TIPS; n++) {
      try { git('update-ref', '-d', `refs/heads/bundle/t${n}`); } catch { /* already gone */ }
    }
    await runCommandByKeyboard('GongJuBao: Refresh Log').catch(() => undefined);
  });

  it('draws no row past column 4, the graph column at most 5 lanes and its margin', async () => {
    // Every fixture row, scrolled through: the Log draws only the rows on screen.
    const lanes = {};
    for (let top = 0; top <= TIPS * 22; top += 88) {
      await evaluate(`document.getElementById('scroller').scrollTop = ${top};`);
      await driver().sleep(150);
      Object.assign(lanes, await evaluate("return Object.fromEntries([...document.querySelectorAll('.row')].map((row) => [row.dataset.hash, Number(row.dataset.lane)]));"));
    }
    await reveal();
    const seen = await evaluate(`const lanes = ${JSON.stringify(lanes)}; return { lanes: ${JSON.stringify([...tips, base])}.map((hash) => lanes[hash] ?? null),
      canvas: document.getElementById('lanes').getBoundingClientRect().width };`);
    assert.ok(seen.lanes.every((lane) => lane !== null && lane <= 4), JSON.stringify(seen));
    assert.equal(seen.lanes.at(-1), 0, `HEAD's base is not in column 0: ${JSON.stringify(seen)}`);
    // REQ-LOG-114's column: the lanes plus one lane of margin, 6 × 14 px.
    assert.ok(seen.canvas <= 84, JSON.stringify(seen));
  });

  it('draws the bundle\'s arrows in descriptionForeground, and in focusBorder with a tooltip under the pointer', async () => {
    const before = await evaluate(pixel());
    assert.ok(!near(before.grey, before.focus), `the control: the two colours differ in this theme: ${JSON.stringify(before)}`);
    assert.ok(near(before.pixel, before.grey), `not in descriptionForeground: ${JSON.stringify(before)}`);
    await hover();
    const after = await evaluate(pixel());
    assert.ok(near(after.pixel, after.focus), `not in focusBorder under the pointer: ${JSON.stringify(after)}`);
    // Named by the commit every grouped link shares at this end: the base, the row below.
    assert.match(after.title, /^\d+ links to bundle base grouped · click to choose one$/, JSON.stringify(after));
    await unhover();
    assert.ok(near((await evaluate(pixel())).pixel, before.grey), 'the bundle stayed in focusBorder after the pointer left');
  });

  it('a click on the stack opens a menu of its commits: 8, then Show N more…; the keys move and close it', async () => {
    const menu = await openMenu();
    assert.ok(menu, 'no menu');
    const count = Number(/^(\d+) links to bundle base · go to$/.exec(menu.title)?.[1]);
    assert.ok(count > 8, `the stack holds ${count} links: ${JSON.stringify(menu)}`);
    assert.equal(menu.role, 'menu');
    assert.equal(menu.label, 'Links to bundle base');
    assert.deepEqual(menu.items.map((item) => item.role), Array(9).fill('menuitem'));
    for (const item of menu.items.slice(0, 8)) assert.match(item.name, /^Go to bundle tip \d+, [0-9a-f]{8}$/, JSON.stringify(menu));
    assert.equal(menu.items[8].name, `Show ${count - 8} more…`);
    assert.equal(menu.separators, 1);
    assert.ok(menu.focused, 'the first item has not the focus');
    // Up from the first wraps to the last; Escape closes and gives the focus back to the row.
    const keys = await evaluate(`
      const menu = document.querySelector('.bundle-menu');
      const items = [...menu.querySelectorAll('button')];
      const key = (name) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
      key('ArrowUp'); const up = items.indexOf(document.activeElement);
      key('Home'); const home = items.indexOf(document.activeElement);
      key('End'); const end = items.indexOf(document.activeElement);
      key('Escape');
      return { up, home, end, open: !!document.querySelector('.bundle-menu'), row: document.activeElement?.dataset?.hash ?? null };`);
    assert.deepEqual(keys, { up: 8, home: 0, end: 8, open: false, row: tips.at(-1) });
  });

  it('Escape closes the bundle menu and the column menu and keeps the Log\'s selection', async () => {
    const above = tips.at(-1);
    // A row selected by its subject, away from the graph; it is no end of a collapsed link, so the stack stays.
    await evaluate(`document.querySelector('.row[data-hash="${above}"] .subject').click();`);
    await driver().wait(async () => (await selected()).includes(above), TIMEOUT, 'the row was not selected');
    const escape = "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));";
    assert.ok(await openMenu(), 'no bundle menu');
    await evaluate(escape);
    assert.equal(await evaluate("return !!document.querySelector('.bundle-menu');"), false, 'the bundle menu stayed');
    assert.deepEqual(await selected(), [above], 'Escape in the bundle menu cleared the selection');
    await evaluate("document.querySelector('#columns .col-author, #columns .col-date, #columns .col-hash').click();");
    assert.equal(await evaluate("return !!document.querySelector('.column-menu');"), true, 'no column menu');
    await evaluate(escape);
    assert.equal(await evaluate("return !!document.querySelector('.column-menu');"), false, 'the column menu stayed');
    assert.deepEqual(await selected(), [above], 'Escape in the column menu cleared the selection');
  });

  it('a click elsewhere in the row closes the menu, and a second click on the stack leaves one menu', async () => {
    await openMenu();
    await openMenu();
    assert.equal(await evaluate("return document.querySelectorAll('.bundle-menu').length;"), 1);
    await evaluate(`const row = document.querySelector('.row[data-hash="${tips.at(-1)}"] .subject');
      for (const kind of ['pointerdown', 'mousedown', 'click']) row.dispatchEvent(new MouseEvent(kind, { bubbles: true }));`);
    await driver().wait(async () => !(await evaluate("return !!document.querySelector('.bundle-menu');")), TIMEOUT,
      'a click elsewhere in the row left the menu open');
  });

  it('an item selects its commit, as an arrow\'s click does', async () => {
    await openMenu();
    const chosen = await evaluate(`
      const item = document.querySelectorAll('.bundle-menu button')[1];
      const hash = item.querySelector('.bundle-hash').textContent;
      item.click();
      return hash;`);
    await driver().wait(async () => (await selected()).some((hash) => hash.startsWith(chosen)), TIMEOUT, `${chosen} was not selected`);
    assert.ok(tips.some((tip) => tip.startsWith(chosen)), 'the item is not one of the tips');
  });

  it('Show N more… opens a Quick Pick of every commit, and Enter goes to the one chosen', async () => {
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
    await openMenu();
    const first = await evaluate("return document.querySelector('.bundle-menu .bundle-hash').textContent;");
    await evaluate("const items = document.querySelectorAll('.bundle-menu button'); items[items.length - 1].click();");
    await leaveWebview();
    const input = await driver().wait(async () => {
      for (const each of await driver().findElements({ css: '.quick-input-widget' })) if (await each.isDisplayed().catch(() => false)) return each;
      return null;
    }, TIMEOUT, 'no Quick Pick');
    await driver().wait(async () => (await input.getText()).includes(first), TIMEOUT, `the Quick Pick does not list ${first}`);
    await input.findElement({ css: 'input' }).sendKeys('');
    await openLogWebview();
    await driver().wait(async () => (await selected()).some((hash) => hash.startsWith(first)), TIMEOUT, `${first} was not selected`);
  });

  it('screenshots of the dense rows, the bundle under the pointer, in Dark Modern, Light Modern and High Contrast', async () => {
    const out = resolve('.vscode-test', 'screenshots');
    mkdirSync(out, { recursive: true });
    await leaveWebview();
    await runCommandByKeyboard('View: Toggle Maximized Panel');
    for (const [name, theme] of [['dark', null], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
      const shoot = async () => {
        await openLogWebview();
        await reveal();
        await hover();
        writeFileSync(join(out, `bundle-${name}.png`), await driver().takeScreenshot(), 'base64');
        await unhover();
        await leaveWebview();
      };
      if (theme) await withTheme(driver(), theme, shoot);
      else await shoot();
      console.log(`E2E-LOG-139 screenshot: ${join(out, `bundle-${name}.png`)}`);
    }
    await runCommandByKeyboard('View: Toggle Maximized Panel');
    await openLogWebview();
  });
});
