/**
 * E2E-SHV-009 — the Stashes tab of the Changes view in the real window.
 *
 * @covers REQ-SHV-009, REQ-SHV-010, REQ-SHV-011
 *
 * With the keyboard and the mouse: the tabs and their counts, the title bar icons that follow the open tab, a stash
 * opened to its files, two files selected and applied from the bar, and the page without stashes. The shots, in Dark,
 * Light and High Contrast, go to `.vscode-test/screenshots/`.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, EditorView, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, runCommandByKeyboard } = require('./support/chrome');
const { inPage, menu, pickFromMenu, PAGE } = require('./support/changes-tree');
const { themedScreenshots } = require('./support/blame-columns');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args], {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const TIMEOUT = 20_000;

/** The tabs, the rows, the bar and the empty page, as drawn. */
const state = () => inPage(`
  const text = (node) => node?.textContent ?? null;
  const bar = document.querySelector('.apply-bar');
  const empty = document.getElementById('empty');
  return {
    tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => [tab.getAttribute('aria-label'), tab.getAttribute('aria-selected'), tab.tabIndex]),
    focus: document.activeElement?.matches('.tab') ? document.activeElement.dataset.tab : document.activeElement?.matches('${PAGE}') ? 'list' : null,
    rows: [...document.querySelectorAll('${PAGE} .row')].map((row) => [text(row.querySelector('.label')), ...[...row.querySelectorAll('.tag, .status, .age')].map(text)]),
    expanded: [...document.querySelectorAll('${PAGE} .row')].map((row) => row.getAttribute('aria-expanded')),
    bar: bar && !bar.hidden ? [text(bar.querySelector('.apply-count')), text(bar.querySelector('button'))] : null,
    empty: empty.hidden ? null : [...empty.querySelectorAll('p, button')].map(text),
  };`);
const until = async (test, what) => {
  let seen;
  await driver().wait(async () => test(seen = await state()), TIMEOUT, what).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
  });
  return seen;
};
/** A click on the row with this label, with Control held or not. */
const click = (label, ctrlKey = false) => inPage(`
  const row = [...document.querySelectorAll('${PAGE} .row')].find((each) => each.querySelector('.label').textContent === arguments[0]);
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: arguments[1] }));`, label, ctrlKey);
/** Keys with the focus on the element the selector names; the view gets VS Code's own focus first, by its command. */
async function press(selector, ...keys) {
  await runCommandByKeyboard('Focus on Changes View');
  await inPage('document.querySelector(arguments[0]).focus();', selector);
  await driver().actions().sendKeys(...keys).perform();
}
const icons = () => driver().executeScript(`
  const pane = [...document.querySelectorAll('.part.sidebar .pane')].find((each) => /Changes/.test(each.querySelector('.pane-header')?.getAttribute('aria-label') ?? ''));
  return [...pane.querySelectorAll('.pane-header .actions .action-label')].map((each) => each.getAttribute('aria-label')).filter(Boolean);`);

describe('E2E-SHV-009 — the Stashes tab', function () {
  this.timeout(240_000);
  let start;

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 'src', 'auth'), { recursive: true });
    const put = (name, text) => writeFileSync(join(REPO, 'src', 'auth', name), text);
    for (const name of ['login.ts', 'session.ts', 'legacy.ts']) put(name, 'one\ntwo\nthree\n');
    git('add', '--', 'src');
    git('commit', '-q', '--no-gpg-sign', '-m', 'auth');
    put('login.ts', 'half\n');
    git('stash', 'push', '-q', '-m', 'Half of the parser rewrite, not finished');
    put('login.ts', 'ONE\ntwo\nthree\n');
    git('add', '--', 'src/auth/login.ts');
    put('session.ts', 'one\nTWO\nthree\n');
    put('todo.txt', 'todo\n');
    rmSync(join(REPO, 'src', 'auth', 'legacy.ts'));
    git('stash', 'push', '-q', '--include-untracked', '-m', 'Login form checks');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await until((seen) => seen.tabs.length === 2 && seen.tabs[1][0] === 'Stashes, 2', 'the tabs with two stashes');
  });
  after(async () => {
    await dismissModals('after E2E-SHV-009');
    git('stash', 'clear');
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'src', 'auth'), { recursive: true, force: true });
    await closeEditors();
  });

  it('goes to the tab with the Right key, and the title bar icons follow', async () => {
    const changes = await icons();
    assert.ok(changes.some((label) => label.startsWith('Filter Files')), `the control: ${JSON.stringify(changes)}`);
    await press('.tab[data-tab="changes"]', Key.ARROW_RIGHT);
    const seen = await until((each) => each.tabs[1][1] === 'true' && each.rows.length === 2, 'the Stashes tab');
    assert.deepEqual([seen.tabs.map((tab) => tab[2]), seen.focus], [[-1, 0], 'stashes'], 'one tab stop, and the focus stays on it');
    assert.deepEqual(seen.rows.map((row) => row[0]), ['Login form checks', 'Half of the parser rewrite, not finished']);
    let now;
    await driver().wait(async () => !(now = await icons()).some((label) => label.startsWith('Filter Files')), TIMEOUT, 'the icons did not follow');
    assert.ok(now.some((label) => label.startsWith('Stash All')), JSON.stringify(now));
  });

  it('opens a stash to its files, and a file to the comparison with the local one', async () => {
    await press(PAGE, Key.HOME, Key.ENTER);
    const seen = await until((each) => each.rows.length === 6, 'the files of the stash');
    assert.deepEqual(seen.rows.slice(1, 5), [['legacy.ts', 'D'], ['login.ts', 'staged', 'M'], ['session.ts', 'M'], ['todo.txt', 'unversioned', '?']]);
    await themedScreenshots(driver(), 'shv009-tab');
    await click('session.ts');
    await driver().wait(async () => (await new EditorView().getOpenEditorTitles()).some((title) => /^session\.ts \(Stash “Login form checks” ↔ Local\)/.test(title)), TIMEOUT, 'the comparison');
  });

  it('applies two selected files from the bar, and the stash stays', async () => {
    await click('login.ts');
    await click('session.ts', true);
    const seen = await until((each) => each.bar?.[0] === '2 files selected', 'the bar');
    assert.equal(seen.bar[1], 'Apply Selected Files');
    const drawn = await inPage(`
      const panel = document.querySelector('[role="tabpanel"]');
      const title = (label) => [...document.querySelectorAll('${PAGE} .row')].find((row) => row.querySelector('.label').textContent === label).querySelector('[data-command="gongjubao.applyStashedFiles"]').title;
      return { panel: [panel?.contains(document.querySelector('${PAGE}')), document.getElementById(panel?.getAttribute('aria-labelledby'))?.dataset.tab],
        live: document.querySelector('.apply-count').getAttribute('aria-live'), titles: [title('login.ts'), title('legacy.ts')] };`);
    assert.deepEqual(drawn, { panel: [true, 'stashes'], live: 'polite', titles: ['Apply Selected Files', 'Apply File'] });
    await themedScreenshots(driver(), 'shv011-selected');
    await inPage(`document.querySelector('.apply-bar button').click();`);
    const applied = await until((each) => each.tabs[0][0] === 'Changes, 2', 'two changed files');
    assert.equal(applied.tabs[1][0], 'Stashes, 2');
    assert.equal(readFileSync(join(REPO, 'src/auth/session.ts'), 'utf8'), 'one\nTWO\nthree\n');
    assert.deepEqual(git('status', '--porcelain').split('\n').filter(Boolean), [' M src/auth/login.ts', ' M src/auth/session.ts']);
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await press('.tab[data-tab="stashes"]', Key.HOME);
    await until((each) => each.tabs[0][1] === 'true' && each.rows.length > 0, 'the Changes tab');
    await themedScreenshots(driver(), 'shv009-changes');
    await press('.tab[data-tab="changes"]', Key.ARROW_RIGHT);
    await until((each) => each.tabs[1][1] === 'true' && each.rows.length === 6, 'the Stashes tab again');
    git('checkout', '-q', '--', 'src');
  });

  it('keeps the focused row in view when the bar takes height from the rows', async () => {
    await click('Half of the parser rewrite, not finished');
    await until((each) => each.bar === null && each.rows.length === 7, 'no file selected');
    const at = await inPage(`
      document.body.style.height = '140px';
      const tree = document.querySelector('${PAGE}');
      tree.scrollTop = 0;
      const row = [...tree.querySelectorAll('.row')].filter((each) => each.getBoundingClientRect().bottom <= tree.getBoundingClientRect().bottom).pop();
      const before = tree.clientHeight;
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      const focused = document.getElementById(tree.getAttribute('aria-activedescendant'));
      const seen = { label: focused.querySelector('.label').textContent, shorter: tree.clientHeight < before, below: focused.getBoundingClientRect().bottom - tree.getBoundingClientRect().bottom };
      document.body.style.height = '';
      return seen;`);
    assert.ok(at.shorter, `the control: the bar takes height: ${JSON.stringify(at)}`);
    assert.ok(at.below <= 0, JSON.stringify(at));
    await click('Half of the parser rewrite, not finished');
    await until((each) => each.bar === null && each.rows.length === 6, 'the older stash closed again');
  });

  it('shows the diff of a stash with the key of Show Diff', async () => {
    await closeEditors();
    await press(PAGE, Key.HOME);
    await driver().actions().keyDown(Key.CONTROL).sendKeys('d').keyUp(Key.CONTROL).perform();
    await driver().wait(async () => (await new EditorView().getOpenEditorTitles()).some((title) => /^Untitled/.test(title) || /diff --git/.test(title)), TIMEOUT, 'the diff of the stash');
  });

  it('has the menu of a stash and of a file', async () => {
    const entries = await pickFromMenu('Half of the parser rewrite, not finished', 'Copy Revision Number');
    assert.deepEqual(entries, ['Apply Stash', 'Pop Stash', 'New Branch from Stash…', 'Show Diff', 'Compare with Local', 'Copy Revision Number', 'Drop Stash…', 'Clear All Stashes…']);
    assert.deepEqual(await menu(), []);
    const file = await pickFromMenu('login.ts', 'Show Diff');
    assert.ok(file.includes('Show Stashed Version') && !file.includes('Rollback'), JSON.stringify(file));
  });

  it('names Stash All as filtered on both tabs and in the palette while the file filter is on', async () => {
    const list = resolve(REPO, git('rev-parse', '--git-common-dir').trim(), 'info', 'gongjubao-take-incoming');
    const stashAll = async (title) => {
      let seen;
      await driver().wait(async () => (seen = (await icons()).filter((label) => label.startsWith('Stash All'))).length === 1 && seen[0].startsWith(title), TIMEOUT, title)
        .catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(seen)}`); });
    };
    writeFileSync(join(REPO, 'src', 'auth', 'login.ts'), 'ONE\n');
    writeFileSync(join(REPO, 'src', 'auth', 'session.ts'), 'ONE\n');
    writeFileSync(list, 'src/auth/login.ts\n');
    try {
      await press('.tab[data-tab="stashes"]', Key.HOME);
      await until((each) => each.tabs[0][1] === 'true' && each.rows.some((row) => row[0] === 'session.ts'), 'the two changes');
      await stashAll('Stash All…');
      await press(PAGE, Key.HOME);
      await driver().actions().keyDown(Key.CONTROL).sendKeys('f').keyUp(Key.CONTROL).perform();
      await driver().wait(() => inPage(`return document.activeElement?.matches('.filter-field input') ?? false;`), TIMEOUT, 'the field of the filter');
      await driver().actions().sendKeys('login').perform();
      await until((each) => each.rows.some((row) => row[0] === 'login.ts') && !each.rows.some((row) => row[0] === 'session.ts'), 'the filtered rows');
      await stashAll('Stash All (Filtered)…');
      assert.equal(await inPage(`return document.querySelectorAll('${PAGE} .incoming-mark').length;`), 1, 'the sign of Always Take Incoming');
      await themedScreenshots(driver(), 'shv009-filtered');

      const control = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
      await driver().actions().keyDown(control).keyDown(Key.SHIFT).sendKeys('p').keyUp(Key.SHIFT).keyUp(control).perform();
      await driver().wait(() => driver().executeScript(`return document.activeElement?.matches('.quick-input-box input') ?? false;`), TIMEOUT, 'the palette');
      await driver().actions().sendKeys('GongJuBao: Stash All').perform();
      let entries;
      await driver().wait(async () => (entries = await driver().executeScript(`
        return [...document.querySelectorAll('.quick-input-list .monaco-list-row')].map((row) => row.getAttribute('aria-label')).filter((label) => label.includes('Stash All'));`)).length > 0, TIMEOUT, 'the command in the palette');
      assert.ok(entries.length === 1 && entries[0].includes('Stash All (Filtered)…'), JSON.stringify(entries));
      await themedScreenshots(driver(), 'shv009-filtered-palette');
      await driver().actions().sendKeys(Key.ESCAPE).perform();

      await press('.tab[data-tab="changes"]', Key.ARROW_RIGHT);
      await until((each) => each.tabs[1][1] === 'true', 'the Stashes tab');
      await stashAll('Stash All (Filtered)…');
      await themedScreenshots(driver(), 'shv009-filtered-stashes');
      await press('.tab[data-tab="stashes"]', Key.HOME);
      await until((each) => each.tabs[0][1] === 'true', 'the Changes tab');
      await press(PAGE, Key.ESCAPE);
      await stashAll('Stash All…');
    } finally {
      rmSync(list, { force: true });
      git('checkout', '-q', '--', 'src');
      await press('.tab[data-tab="changes"]', Key.ARROW_RIGHT);
      await until((each) => each.tabs[1][1] === 'true', 'the Stashes tab again');
    }
  });

  it('says that there are no stashes, with Stash All…, and no count on the tab', async () => {
    git('stash', 'clear');
    const seen = await until((each) => each.empty !== null, 'the page without stashes');
    assert.deepEqual(seen.empty, ['There are no stashes.', 'Stash All… sets your changes aside and shows them here.', 'Stash All…']);
    assert.equal(seen.tabs[1][0], 'Stashes');
    await themedScreenshots(driver(), 'shv009-empty');
    await press('.tab[data-tab="stashes"]', Key.HOME);
    await until((each) => each.tabs[0][1] === 'true', 'Home did not go to Changes');
  });
});
