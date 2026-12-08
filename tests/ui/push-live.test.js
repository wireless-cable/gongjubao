/**
 * E2E-TW-032 — a push whose hook takes its time is visible while it runs.
 *
 * @covers REQ-TW-032
 *
 * A pre-push hook prints a line, sleeps, prints another and sleeps again. Once the Pushing notification
 * counts a second, it shows Show Git Console, and the Git console, opened then, already has the push's
 * `→ running…` line and the hook's first line. `E2E_SHOTS` names a folder for the notification, the
 * console, and the status bar with the notification hidden, in a dark and a light theme; the status bar item's tooltip text goes there too.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { InputBox, VSBrowser, Key } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, type, dismissModals } = require('./support/chrome');

const driver = () => VSBrowser.instance.driver;
const REPO = resolve('tests/workspaces/scratch');
const REMOTE = `${REPO}-remote.git`;
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
/** The Pushing toast's text, or null while there is none. */
const TOAST = `
  const toast = [...document.querySelectorAll('.notifications-toasts .notification-toast')].find((each) => each.innerText.includes('Pushing'));
  return toast ? toast.innerText : null;`;
/** The panel's text: the Output view, when it shows the Git console; its editor draws spaces as no-break spaces. */
const PANEL = `const panel = document.querySelector('.part.panel'); return panel && panel.offsetParent !== null ? panel.innerText.replace(/\u00a0/g, ' ') : '';`;
const THEMES = [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern']];
/** The workbench's theme kind: `vs-dark` or `vs`. */
const THEME_KIND = `return ['vs-dark', 'hc-black', 'hc-light', 'vs'].find((kind) => document.querySelector('.monaco-workbench')?.classList.contains(kind)) ?? '';`;
/** The status bar items that stand for the hidden notification (it, or the bell), with their tooltips. */
const STATUS = `return [...document.querySelectorAll('.statusbar-item')].filter((each) => /Pushing|Notification/.test(each.getAttribute('aria-label') ?? '') || /Pushing/.test(each.innerText))
  .map((each) => ({ label: each.getAttribute('aria-label'), text: each.innerText, title: each.getAttribute('title') }));`;
/** The hover that is shown, if any. */
const HOVER = `const hover = [...document.querySelectorAll('.monaco-hover, .workbench-hover')].find((each) => each.offsetParent !== null); return hover ? hover.innerText : null;`;

describe('E2E-TW-032 — a push whose hook takes its time is visible while it runs', function () {
  this.timeout(240_000);
  const hook = join(REPO, '.git', 'hooks', 'pre-push');
  let head;
  let main;

  before(async () => {
    await ready();
    head = git('rev-parse', 'HEAD').trim();
    main = git('--git-dir', REMOTE, 'rev-parse', 'main').trim();
    writeFileSync(hook, '#!/bin/sh\necho "pre-push: checking the branch (1/2)" >&2\nsleep 2\n'
      + 'echo "pre-push: running the tests (2/2)" >&2\nsleep 15\nexit 0\n');
    chmodSync(hook, 0o755);
  });

  after(async () => {
    await dismissModals('after E2E-TW-032');
    rmSync(hook, { force: true });
    git('reset', '-q', '--hard', head);
    git('--git-dir', REMOTE, 'update-ref', 'refs/heads/main', main);
    git('update-ref', 'refs/remotes/origin/main', main);
  });

  /** Commit, start Push and take its review's first row (Push), then wait until the notification counts a second. */
  async function push(subject) {
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', subject);
    // The refresh's reads that end while the push runs are written after it, so the push's lines stay in view.
    await runCommandByKeyboard('GongJuBao: Push…');
    await InputBox.create(20_000);
    await type(Key.ENTER);
    await driver().wait(async () => /\b[1-9]\d*s\b/.test((await driver().executeScript(TOAST)) ?? ''), 20_000, 'no Pushing notification that counts a second');
  }

  it('shows the seconds and Show Output on the notification, and the hook\'s line in the console, while the push runs', async function () {
    const shots = process.env.E2E_SHOTS;
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    if (shots) mkdirSync(shots, { recursive: true });
    try {
      for (const [label, theme] of shots ? THEMES : [['current', null]]) {
        if (theme) {
          writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
          await driver().wait(async () => (await driver().executeScript(THEME_KIND)) === (label === 'dark' ? 'vs-dark' : 'vs'), 15_000, `the theme did not change to ${theme}`);
        }
        await runCommandByKeyboard('View: Close Panel').catch(() => undefined);
        await push(`E2E-TW-032 ${label}`);
        const toast = await driver().executeScript(TOAST);
        assert.match(toast ?? '', /Show Git Console/, `no Show Git Console: ${toast}`);
        assert.match(toast ?? '', /\b[1-9]\d*s\b/, `no seconds: ${toast}`);
        if (shots) {
          writeFileSync(join(shots, `E2E-TW-032-notification-${label}.png`), await driver().takeScreenshot(), 'base64');
          // How the notification shows in the status bar once hidden, and its tooltip.
          // Escape hides the toasts (`notifications.hideToasts`), as a person does.
          await type(Key.ESCAPE);
          await driver().wait(async () => (await driver().executeScript(TOAST)) === null, 5_000).catch(() => undefined);
          const items = await driver().executeScript(STATUS);
          let hover = null;
          for (const element of await driver().findElements({ css: '.statusbar-item' })) {
            const name = (await element.getAttribute('aria-label')) ?? '';
            if (!/Pushing|Notification/.test(name) && !/Pushing/.test(await element.getText())) continue;
            await driver().actions().move({ origin: element }).perform();
            await driver().wait(async () => (hover = await driver().executeScript(HOVER)) !== null, 5_000).catch(() => undefined);
            break;
          }
          writeFileSync(join(shots, `E2E-TW-032-statusbar-${label}.png`), await driver().takeScreenshot(), 'base64');
          writeFileSync(join(shots, `E2E-TW-032-statusbar-${label}.json`), JSON.stringify({ items, hover }, null, 2));
        }
        await runCommandByKeyboard('GongJuBao: Show Git Console');
        let seen = '';
        await driver().wait(async () => /pre-push: checking the branch/.test(seen = await driver().executeScript(PANEL)), 10_000)
          .catch(async (error) => {
            if (shots) writeFileSync(join(shots, `E2E-TW-032-failed-${label}.png`), await driver().takeScreenshot(), 'base64');
            throw new Error(`the hook's line is not in the console: ${JSON.stringify(seen.slice(-1500))} (${error.message})`);
          });
        const panel = await driver().executeScript(PANEL);
        assert.notEqual(git('--git-dir', REMOTE, 'rev-parse', 'main').trim(), git('rev-parse', 'HEAD').trim(), 'the control: the push was still running');
        assert.match(panel, /push --progress[\s\S]*?→ running…/, `no start line: ${panel.slice(-800)}`);
        if (shots) writeFileSync(join(shots, `E2E-TW-032-console-${label}.png`), await driver().takeScreenshot(), 'base64');
        await driver().wait(() => git('--git-dir', REMOTE, 'rev-parse', 'main').trim() === git('rev-parse', 'HEAD').trim(), 40_000, 'the push did not finish');
        await driver().wait(async () => (await driver().executeScript(TOAST)) === null, 15_000, 'the Pushing notification stayed');
      }
    } finally {
      writeFileSync(settings, original);
    }
  });
});
