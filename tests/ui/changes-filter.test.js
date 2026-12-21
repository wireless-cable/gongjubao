/**
 * E2E-CMT-106 — the Changes view's file filter: its icon, Ctrl+F, Escape and the focus.
 *
 * @covers REQ-CMT-106
 *
 * In the real window, with the keyboard: Ctrl+F with the focus on the rows opens the field, what is typed filters the
 * rows, Down goes to them, and Escape shows every file again with the focus on the list. The shots, in Dark, Light and
 * High Contrast, go to `.vscode-test/screenshots/`.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, runCommandByKeyboard } = require('./support/chrome');
const { inPage, rows, PAGE } = require('./support/changes-tree');
const { themedScreenshots } = require('./support/blame-columns');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const TIMEOUT = 20_000;

/** The filter as drawn: whether the field shows, its text, what has the focus, the strip's words, the files listed. */
const state = () => inPage(`
  const field = document.querySelector('.filter-field');
  const strip = document.querySelector('.filtered');
  const active = document.activeElement;
  return {
    open: Boolean(field) && !field.hidden,
    text: field?.querySelector('input').value ?? null,
    focus: active === field?.querySelector('input') ? 'field' : active?.matches('${PAGE}') ? 'list' : active?.tagName ?? null,
    strip: strip && !strip.hidden ? strip.textContent : null,
    files: [...document.querySelectorAll('${PAGE} .row[data-kind="file"] .label')].map((label) => label.textContent).filter((name) => name.startsWith('flt-')).sort(),
  };`);
const until = async (test, what) => {
  let seen;
  await driver().wait(async () => test(seen = await state()), TIMEOUT, what).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
  });
  return seen;
};
const keys = (...each) => driver().actions().sendKeys(...each).perform();
const ctrlF = () => driver().actions().keyDown(Key.CONTROL).sendKeys('f').keyUp(Key.CONTROL).perform();
/** The view has VS Code's focus, by its own command (a script's focus alone is not told to the workbench), and the rows the page's. */
const focusList = async () => {
  await runCommandByKeyboard('Focus on Changes View');
  await inPage(`document.querySelector('${PAGE}').focus();`);
  await until((seen) => seen.focus === 'list', 'the list has the focus');
};
const ALL = ['flt-a.java', 'flt-a.lst', 'flt-b.java', 'flt-b.lst'];

describe('E2E-CMT-106 — the Changes file filter', function () {
  this.timeout(240_000);

  before(async () => {
    await ready();
    mkdirSync(join(REPO, 'flt', 'deep'), { recursive: true });
    for (const name of ['flt-a.lst', 'flt-a.java', 'deep/flt-b.lst', 'deep/flt-b.java']) writeFileSync(join(REPO, 'flt', name), 'new\n');
    git('add', '--', 'flt/flt-a.lst', 'flt/flt-a.java');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rows().catch(() => [])).filter((row) => row.label.startsWith('flt-')).length === 4, TIMEOUT, 'the four changes');
  });
  after(async () => {
    await dismissModals('after E2E-CMT-106');
    git('reset', '-q', '--', 'flt');
    rmSync(join(REPO, 'flt'), { recursive: true, force: true });
    await closeEditors();
  });

  it('opens with Ctrl+F on the rows, filters what is typed, and Escape gives every file and the list back', async () => {
    const before = await state();
    assert.deepEqual([before.open, before.strip, before.files], [false, null, ALL], 'the control: no field, every file');
    await focusList();
    await ctrlF();
    await until((seen) => seen.open && seen.focus === 'field', 'Ctrl+F did not open the field with the focus');
    await keys('*.lst');
    const on = await until((seen) => seen.files.length === 2, 'the rows were not filtered');
    assert.deepEqual([on.text, on.focus, on.files], ['*.lst', 'field', ['flt-a.lst', 'flt-b.lst']]);
    assert.match(on.strip, /^Filtered: 2 of \d+ files, 1 staged file hidden$/);
    // Field, strip and rows one under the other in the page's height, and the strip's words not cut off.
    const layout = await inPage(`
      const box = (selector) => { const { top, bottom } = document.querySelector(selector).getBoundingClientRect(); return [Math.round(top), Math.round(bottom)]; };
      const strip = document.querySelector('.filtered');
      return { field: box('.filter-field'), strip: box('.filtered'), rows: box('${PAGE}'), page: innerHeight, cut: strip.scrollWidth - strip.clientWidth, width: innerWidth };`);
    console.log(`      the layout: ${JSON.stringify(layout)}`);
    assert.ok(layout.field[1] <= layout.strip[0] && layout.strip[1] === layout.rows[0] && layout.rows[1] === layout.page, JSON.stringify(layout));
    assert.equal(layout.cut, 0, 'the strip is cut off');
    await themedScreenshots(driver(), 'cmt106-filter');

    await focusList();
    await ctrlF();
    await until((seen) => seen.focus === 'field' && seen.text === '*.lst', 'Ctrl+F again did not go back to the field');
    await keys(Key.ARROW_DOWN);
    await until((seen) => seen.focus === 'list' && seen.open, 'Down did not go to the rows');
    await keys(Key.ESCAPE);
    const off = await until((seen) => !seen.open && seen.files.length === 4, 'Escape on the rows did not clear the filter');
    assert.deepEqual([off.strip, off.focus, off.text], [null, 'list', '']);
  });

  it('opens from its icon in the title bar, and Escape in the field closes it', async () => {
    const icon = await driver().wait(() => driver().executeScript(`
      return [...document.querySelectorAll('.part.sidebar .pane-header .action-label')].find((each) => /^Filter Files…/.test(each.getAttribute('aria-label') ?? '')) ?? false;`),
    TIMEOUT, 'no Filter Files… icon in the title bar of Changes');
    await driver().executeScript('arguments[0].click();', icon);
    await until((seen) => seen.open && seen.focus === 'field', 'the icon did not open the field with the focus');
    await keys('zz-none');
    await until((seen) => seen.files.length === 0 && seen.strip !== null, 'the filter that matches nothing');
    const empty = await inPage(`const empty = document.getElementById('empty');
      return empty.hidden ? null : [empty.querySelector('p').textContent, empty.querySelector('button').textContent];`);
    assert.match(empty?.[0] ?? '', /^No files match the filter\. It hides \d+ changed files\.$/);
    assert.equal(empty[1], 'Clear Filter');
    await themedScreenshots(driver(), 'cmt106-empty');
    // The shots change the theme, which leaves the focus where it was.
    await ctrlF();
    await until((seen) => seen.focus === 'field', 'the field has the focus');
    await keys(Key.ESCAPE);
    const off = await until((seen) => !seen.open && seen.files.length === 4, 'Escape in the field did not clear the filter');
    assert.deepEqual([off.strip, off.focus], [null, 'list']);
  });
});
