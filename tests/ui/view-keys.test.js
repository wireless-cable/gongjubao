/**
 * E2E-CMD-031 — the keys of the webview views work while the focus is inside their page, in a real window.
 *
 * @covers REQ-CMD-031
 *
 * A view that is a page holds the focus in a nested frame, and VS Code then does not set `focusedView`: the page reports
 * its focus for `gongjubao.focusedPage`, which no unit or tier 2 test can read from a real focus. Each case clicks in
 * the page (WebDriver's element click, a trusted pointer click), proves that the page has the focus, and presses the
 * key. The control is a key without `when` from the same place: it shows that the keys of the page reach VS Code.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { ActivityBar, EditorView, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, openLogWebview, switchToWebviewWith, leaveWebview } = require('./support/chrome');
const { rowIn, PAGE } = require('./support/changes-tree');
const { treePage } = require('./support/tree-page');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
const KEYS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'keybindings.json');

/** The text in VS Code's open quick input, or null. */
const quickInput = async () => {
  await leaveWebview();
  return driver().executeScript(`const input = document.querySelector('.quick-input-box input');
    return input && input.offsetParent !== null ? input.value : null;`);
};
const until = (check, ms = 8_000) => driver().wait(async () => (await check()) || false, ms).then(() => true, () => false);

/** Click `target` in the page that has `page`, and fail unless the page then has the focus. */
async function clickIn(page, target) {
  await switchToWebviewWith(page);
  await driver().findElement({ css: target }).click();
  const has = () => driver().executeScript(`return { page: document.hasFocus(), inside: !!document.activeElement?.closest(arguments[0]) };`, page);
  await driver().wait(async () => { const now = await has(); return now.page && now.inside; }, 10_000,
    `a click on ${target} did not give ${page} the focus: ${JSON.stringify(await has())}`);
}

/** Press the control key (no `when`) and then the scoped key (the page's view) after `focus`; whether each reached its command. */
async function probe(focus) {
  const seen = {};
  for (const [key, text] of [[Key.F7, 'control'], [Key.F8, 'scoped']]) {
    await focus();
    await driver().actions().sendKeys(key).perform();
    seen[text] = await until(async () => (await quickInput()) === text, 5_000);
    if (seen[text]) await driver().actions().sendKeys(Key.ESCAPE).perform();
    await leaveWebview();
  }
  return seen;
}

describe('E2E-CMD-031 — the keys of the webview views, the focus inside the page', function () {
  this.timeout(180_000);
  let start;
  const before_ = existsSync(KEYS) ? readFileSync(KEYS, 'utf8') : null;

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 'keys'), { recursive: true });
    writeFileSync(join(REPO, 'keys', 'one.txt'), 'one\n');
    git('add', '--', 'keys');
    git('commit', '-qm', 'keys base');
    writeFileSync(join(REPO, 'keys', 'one.txt'), 'one changed\n');
    const open = (key, args, when) => ({ key, command: 'workbench.action.quickOpen', args, ...(when && { when }) });
    writeFileSync(KEYS, JSON.stringify([open('f7', 'control'),
      ...['changes', 'graph'].map((view) => open('f8', 'scoped', `gongjubao.focusedPage == gongjubao.${view}`))]));
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rowIn('Unstaged', 'one.txt').catch(() => undefined)) !== undefined, 30_000,
      'the page to draw one.txt under Unstaged');
  });

  after(async () => {
    await leaveWebview();
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    await dismissModals('after E2E-CMD-031');
    if (before_ === null) rmSync(KEYS, { force: true });
    else writeFileSync(KEYS, before_);
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'keys'), { recursive: true, force: true });
    await closeEditors();
  });

  it('Changes: a key scoped to the view runs, and Ctrl+D opens the diff of the row', async () => {
    const seen = await probe(() => clickIn(PAGE, `${PAGE} .row .label`));
    console.log(`      changes: ${JSON.stringify(seen)}`);
    await clickIn(PAGE, `${PAGE} .row .label`);
    // End, not a click on the file: a click opens the diff by itself.
    await driver().actions().sendKeys(Key.END).perform();
    await leaveWebview();
    const tabs = () => new EditorView().getOpenEditorTitles();
    console.log(`      tabs before: ${JSON.stringify(await tabs())}`);
    await driver().actions().keyDown(ctrl).sendKeys('d').keyUp(ctrl).perform();
    const opened = await until(async () => (await tabs()).some((title) => title.includes('one.txt')), 15_000);
    console.log(`      Ctrl+D: ${opened} ${JSON.stringify(await tabs())}`);
    assert.ok(seen.control, 'the control: a key without `when` did not reach VS Code from the page');
    assert.ok(opened, 'Ctrl+D in the Changes page opened no diff');
    assert.ok(seen.scoped, 'the key with `gongjubao.focusedPage == gongjubao.changes` did not run');
  });

  it('Log: a key scoped to the view runs, and Ctrl+L goes to the filter field', async () => {
    const GRID = '#scroller[role="grid"]';
    await openLogWebview();
    await leaveWebview();
    const click = () => clickIn(GRID, `${GRID} .row .subject`);
    const seen = await probe(click);
    console.log(`      log: ${JSON.stringify(seen)}`);
    await click();
    await driver().actions().keyDown(ctrl).sendKeys('l').keyUp(ctrl).perform();
    const moved = await until(() => driver().executeScript(`return document.activeElement?.id === 'filter-text';`));
    await leaveWebview();
    console.log(`      Ctrl+L: ${moved}`);
    assert.ok(seen.control, 'the control: a key without `when` did not reach VS Code from the page');
    assert.ok(moved, 'Ctrl+L in the Log page did not go to the filter field');
    assert.ok(seen.scoped, 'the key with `gongjubao.focusedPage == gongjubao.graph` did not run');
  });

  it('Log: no key of the view runs while the filter field has the focus, and they run again on a row', async () => {
    const GRID = '#scroller[role="grid"]';
    await openLogWebview();
    await leaveWebview();
    const field = await probe(async () => {
      await switchToWebviewWith(GRID);
      await driver().findElement({ css: '#filter-text' }).click();
      await driver().wait(() => driver().executeScript(`return document.hasFocus() && document.activeElement?.id === 'filter-text';`), 10_000,
        'a click on the filter field did not give it the focus');
    });
    const row = await probe(() => clickIn(GRID, `${GRID} .row .subject`));
    console.log(`      field: ${JSON.stringify(field)} row: ${JSON.stringify(row)}`);
    assert.deepEqual(field, { control: true, scoped: false }, 'the filter field');
    assert.deepEqual(row, { control: true, scoped: true }, 'a row after the field');
  });

  it('Branches: the text of the page cannot be selected, so Ctrl+C has only the names to copy', async () => {
    const branches = treePage('branches');
    const selected = await branches.inPage(`
      const label = document.querySelector('${branches.PAGE} .row .label');
      document.execCommand('selectAll');
      const text = getSelection().toString().trim();
      getSelection().removeAllRanges();
      return { drawn: label?.textContent ?? '', text };`);
    assert.ok(selected.drawn, 'the control: the page drew a row');
    assert.equal(selected.text, '', 'the text that Select All selected');
  });
});
