/**
 * Review mode's page in a real window, keyboard only: the page
 * title has focus first, Escape is Cancel, Ctrl+Enter is Continue — and what the page shows of a
 * one-command plan. Screenshots in the three themes (not committed).
 *
 * @covers REQ-RVW-006
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { closingKeys, ready, leaveWebview, switchToWebviewWith, closeEditors, runCommandByKeyboard } = require('./support/chrome');
const { themedScreenshots } = require('./support/blame-columns');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});

/** What the page shows, read inside it. */
const READ = `
  const words = (pre) => [...pre.querySelectorAll('.rv-word')].map((w) => ({ text: w.textContent, dir: w.dir, bidi: getComputedStyle(w).unicodeBidi }));
  return {
    focused: document.activeElement?.tagName + ':' + (document.activeElement?.textContent ?? ''),
    title: document.querySelector('.rv-title')?.textContent,
    // What is drawn, not the attribute: a hidden Dry Run once stayed on screen (CSS display beat [hidden]).
    buttons: [...document.querySelectorAll('.rv-toolbar button')].filter((b) => b.getClientRects().length > 0).map((b) => b.textContent.trim()),
    words: words(document.querySelector('.rv-code pre')),
    status: document.querySelector('.rv-status')?.textContent,
    // DESIGN §8.1: one live region a page.
    live: [...document.querySelectorAll('[aria-live], [role="status"]')].map((each) => each.className),
  };`;

describe('E2E-RVW-006 — the review page, by keyboard', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
  let original = '';

  before(async () => {
    await ready();
    original = readFileSync(settings, 'utf8');
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'gongjubao.reviewMode': 'some' }, null, 2));
    await driver().sleep(1500);
  });
  after(async () => {
    await leaveWebview().catch(() => undefined);
    writeFileSync(settings, original);
    await closeEditors();
  });

  /** Update Project runs `git pull`, which is reviewed at `some`; the page opens and the driver is inside it. */
  async function openPage() {
    await runCommandByKeyboard('Update Project');
    await switchToWebviewWith('.rv-page');
    return driver().wait(async () => {
      const seen = await driver().executeScript(READ);
      return seen.focused.startsWith('H1:') ? seen : false;
    }, TIMEOUT, 'the page title to have focus');
  }

  async function pageGone() {
    await leaveWebview();
    await driver().wait(async () => (await driver().findElements({ css: '.tabs-container .tab[aria-label^="Review: "]' })).length === 0,
      TIMEOUT, 'the review page to close');
  }

  it('opens on the title, shows the command word by word, and Escape cancels it', async () => {
    const fetched = () => { try { return statSync(join(SCRATCH, '.git', 'FETCH_HEAD')).mtimeMs; } catch { return 0; } };
    const before = fetched();
    const seen = await openPage();
    assert.equal(seen.title, 'Pull');
    assert.deepEqual(seen.buttons, ['Cancel', 'Continue'], 'Dry Run is hidden: the sandbox is not built, and a pull reaches the remote');
    assert.equal(seen.words[0]?.text, 'git');
    assert.equal(seen.words[1]?.text, 'pull');
    assert.ok(seen.words.every((word) => word.dir === 'ltr' && word.bidi === 'isolate'), JSON.stringify(seen.words));
    assert.match(seen.status ?? '', /^1 step · /);
    // The control: on main the toolbar's status was a second live region beside the page's.
    assert.deepEqual(seen.live, ['waiting-status'], 'not one live region');
    // From the focused title, neither Shift+Tab nor Tab reaches Continue, so a
    // stray Shift+Tab then Enter approves nothing. Tab is pressed; Shift+Tab is read from the
    // document order (pressed, it can leave the page's frame, and Escape below would miss the page).
    const around = await driver().executeScript(`
      const title = document.querySelector('.rv-title');
      const focusable = [...document.querySelectorAll('button, a[href], summary, [tabindex]:not([tabindex="-1"])')]
        .filter((each) => each.getClientRects().length > 0);
      const before = focusable.filter((each) => each.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING);
      return { previous: before.at(-1)?.textContent.trim() ?? null };`);
    assert.notEqual(around.previous, 'Continue', 'Shift+Tab from the title would reach Continue');
    await driver().actions().sendKeys(Key.TAB).perform();
    assert.equal(await driver().executeScript("return document.activeElement?.classList.contains('rv-primary') ?? false;"), false,
      'Tab from the title reached Continue');
    await driver().executeScript("document.querySelector('.rv-title').focus();");
    await leaveWebview();
    await themedScreenshots(driver(), 'rvw-single');
    await switchToWebviewWith('.rv-page');
    await closingKeys(Key.ESCAPE);
    await pageGone();
    assert.equal(fetched(), before, 'Escape ran nothing');
  });

  it('runs on Ctrl+Enter, after the page was hidden and reloaded (a fresh nonce)', async () => {
    const fetched = () => { try { return statSync(join(SCRATCH, '.git', 'FETCH_HEAD')).mtimeMs; } catch { return 0; } };
    const before = fetched();
    const head = git('rev-parse', 'HEAD').trim();
    await openPage();
    // Hidden behind another editor, VS Code drops the page's document and loads it again when it
    // is shown: the host then posts the view with a new decision nonce, and Continue must still
    // work. The marker shows the document really was reloaded (the control).
    await driver().executeScript('window.rvwFirstLoad = true;');
    await leaveWebview();
    await runCommandByKeyboard('New Untitled Text File');
    await runCommandByKeyboard('Close Editor');
    await switchToWebviewWith('.rv-page');
    await driver().wait(async () => (await driver().executeScript(`return window.rvwFirstLoad !== true
      && document.activeElement?.tagName === 'H1';`)), TIMEOUT, 'the page to load again, its title focused');
    const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
    await closingKeys(ctrl, Key.ENTER);
    await pageGone();
    await driver().wait(() => fetched() > before, TIMEOUT, 'the pull to run (FETCH_HEAD written)');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'an up-to-date pull leaves HEAD where it was');
  });
});
