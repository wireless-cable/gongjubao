/**
 * E2E-CMT-095 — a reviewed commit's hooks on Resume, in a rendered window, in dark, light and high
 * contrast: the page says the hooks will run, Resume is a green disc and Continue is held until they ran; after a pass
 * Continue is live, after a failure it stays held, saying why, and a click on it does nothing.
 *
 * @covers REQ-CMT-095
 *
 * IT-CMT-095 holds the hooks' order, the message, the wrappers and what Continue commits; this holds what only a
 * rendered page answers: the buttons as drawn and clicked.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chmodSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closingKeys, leaveWebview, switchToWebviewWith } = require('./support/chrome');
const { rowIn } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const TIMEOUT = 30_000;
const FIELD = '.msg textarea';
const SETTINGS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
const THEMES = [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']];
const HOOK = join(REPO, '.git', 'hooks', 'pre-commit');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const evaluate = (script) => driver().executeScript(script);

/** The toolbar's shown buttons, the gate's banner and whether the page is busy, as computed. */
const READ = `
  const fill = (button) => { const svg = button.querySelector('svg'); return svg ? getComputedStyle(svg).backgroundColor : null; };
  const buttons = Object.fromEntries([...document.querySelectorAll('.rv-toolbar button')].filter((b) => b.getClientRects().length > 0)
    .map((b) => [b.textContent.trim(), { fill: fill(b), held: b.getAttribute('aria-disabled') === 'true', title: b.title, primary: b.classList.contains('rv-primary') }]));
  const banner = document.querySelector('.rv-gate-passed, .rv-gate-failed, .rv-gate-pending');
  return {
    buttons, busy: document.querySelector('.rv-page')?.getAttribute('aria-busy') === 'true',
    gate: banner ? { kind: banner.className, text: banner.textContent, edge: getComputedStyle(banner).borderLeftColor } : null,
    hooks: [...document.querySelectorAll('.rv-gate .rv-step')].map((li) => li.className),
  };`;

describe('E2E-CMT-095 — a reviewed commit\'s hooks run on Resume', function () {
  this.timeout(300_000);
  let original = '';
  let head = '';
  const pageOpen = async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label^="Review: "]'))).length > 0;

  /** Commit from the message view with `pre-commit` exiting `code`; the driver ends inside the page, before Resume. */
  async function commit(code) {
    writeFileSync(HOOK, `#!/bin/sh\necho "the hook says ${code}"\nexit ${code}\n`);
    chmodSync(HOOK, 0o755);
    writeFileSync(join(REPO, 'e2e095.txt'), `exit ${code}\n`);
    git('add', 'e2e095.txt');
    // Commit reads what is staged from the view's state: it must have seen the add, or Commit says nothing is staged.
    await driver().wait(async () => (await rowIn('Staged', 'e2e095.txt')) !== undefined, TIMEOUT, 'e2e095.txt under Staged');
    await switchToWebviewWith(FIELD);
    await evaluate(`const f = document.querySelector('${FIELD}'); f.value = 'e2e095 hooks'; f.dispatchEvent(new Event('input'));`);
    await driver().findElement(By.css('.msg .split .main')).click();
    await leaveWebview();
    await driver().wait(pageOpen, TIMEOUT).catch(async () => {
      // What the window held instead: its notifications and tabs, and the repository's HEAD.
      const held = await evaluate(`return { toasts: [...document.querySelectorAll('.notification-list-item')].map((e) => e.textContent),
        tabs: [...document.querySelectorAll('.tabs-container .tab')].map((e) => e.getAttribute('aria-label')) };`);
      assert.fail(`the review page did not open for the commit: ${JSON.stringify({ ...held, head: git('log', '-1', '--format=%h %s') })}`);
    });
    await switchToWebviewWith('.rv-gate-pending');
    return evaluate(READ);
  }
  async function cancel() {
    await closingKeys(Key.ESCAPE);
    await leaveWebview();
    await driver().wait(async () => !(await pageOpen()), TIMEOUT, 'the review page to close');
  }
  const resume = async (outcome) => {
    // The dry run's own Resume is in the toolbar too, hidden.
    const shown = await driver().findElements(By.xpath("//div[contains(@class,'rv-toolbar')]//button[normalize-space(.)='Resume' and not(@hidden)]"));
    assert.equal(shown.length, 1, 'one Resume button');
    await shown[0].click();
    return driver().wait(async () => { const seen = await evaluate(READ); return seen.gate?.kind.includes(outcome) && !seen.busy ? seen : false; }, TIMEOUT, `the hooks to end ${outcome}`);
  };

  before(async () => {
    await ready();
    original = readFileSync(SETTINGS, 'utf8');
    head = git('rev-parse', 'HEAD').trim();
    await (await new ActivityBar().getViewControl('Commit')).openView();
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    if (await pageOpen()) {
      await switchToWebviewWith('.rv-page').catch(() => undefined);
      await cancel().catch(() => undefined);
    }
    writeFileSync(SETTINGS, original);
    rmSync(HOOK, { force: true });
    git('reset', '-q', '--', 'e2e095.txt');
    rmSync(join(REPO, 'e2e095.txt'), { force: true });
    try {
      await switchToWebviewWith(FIELD);
      await evaluate(`const f = document.querySelector('${FIELD}'); f.value = ''; f.dispatchEvent(new Event('input'));`);
    } catch { /* the view is gone */ }
    await leaveWebview();
  });

  it('holds Continue until Resume ran the hooks, then frees it on a pass and keeps it held on a failure, in three themes', async () => {
    for (const [label, theme] of THEMES) {
      writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'gongjubao.reviewMode': 'some', 'workbench.colorTheme': theme }, null, 2));
      // The theme and the setting are read on change; the page drawn below is the proof they were.
      await driver().wait(async () => (await evaluate(`return document.querySelector('.monaco-workbench').classList.contains('${label === 'dark' ? 'vs-dark' : label === 'light' ? 'vs' : 'hc-black'}');`)), TIMEOUT, `${label}: the theme to apply`);

      const pending = await commit(0);
      const { Resume, Continue, Cancel } = pending.buttons;
      assert.ok(Resume && Continue && Cancel, `${label}: ${JSON.stringify(pending.buttons)}`);
      assert.ok(Resume.fill && !/rgba\(0, 0, 0, 0\)|transparent/.test(Resume.fill), `${label}: Resume has no disc (${Resume.fill})`);
      assert.notEqual(Resume.fill, Cancel.fill, `${label}: Resume and Cancel share a colour`);
      assert.ok(Resume.primary && !Resume.held, `${label}: Resume is not the live primary: ${JSON.stringify(Resume)}`);
      assert.deepEqual([Continue.held, Continue.title], [true, 'Resume runs the hooks first'], `${label}: Continue before Resume`);
      assert.match(pending.gate.text, /pre-commit/);

      const passed = await resume('passed');
      assert.ok(!passed.buttons.Resume, `${label}: Resume stays after the hooks ran`);
      assert.ok(!passed.buttons.Continue.held && passed.buttons.Continue.primary, `${label}: Continue after a pass: ${JSON.stringify(passed.buttons.Continue)}`);
      assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(passed.gate.edge), `${label}: the passed banner has no edge`);
      // All three events once pre-commit has a file (hooksfix); the two without one pass with nothing to run.
      assert.deepEqual(passed.hooks.map((name) => name.replace(/.*rv-run-/, '')), ['done', 'done', 'done']);
      await cancel();

      await commit(1);
      const failed = await resume('failed');
      assert.deepEqual([failed.buttons.Continue.held, failed.buttons.Continue.title], [true, 'A hook failed: the commit cannot continue'], `${label}: Continue after a failure`);
      assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(failed.gate.edge), `${label}: the failed banner has no edge`);
      assert.deepEqual(failed.hooks.map((name) => name.replace(/.*rv-run-/, '')), ['failed', 'skipped', 'skipped']);
      // A click on the held Continue is dropped by the toolbar: the page does not start working.
      await driver().findElement(By.xpath("//div[contains(@class,'rv-toolbar')]//button[normalize-space(.)='Continue']")).click();
      assert.equal((await evaluate(READ)).busy, false, `${label}: the held Continue started the page working`);
      await cancel();
      assert.equal(git('rev-parse', 'HEAD').trim(), head, `${label}: something was committed`);
    }
  });
});
