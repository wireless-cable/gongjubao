/**
 * E2E-LOG-131 — the log's context menu offers the push on the unpushed tip,
 * in VS Code's own menu.
 *
 * @covers REQ-LOG-131
 *
 * A commit made on HEAD above its upstream: right-clicked, VS Code's menu offers **Push…** and not *Push All up to
 * Here…*, and Escape closes it. Then the remote-tracking branch is moved onto that commit (the tip is pushed): Push…
 * is absent and *Push All up to Here…* is back. The changed-files menu is VS Code's own too (E2E-LOG-132).
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { writeFileSync, rmSync, readFileSync, mkdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const {
  skipBecause,
  ready, openLogWebview, leaveWebview, rightClickRowContaining, focusRowContaining, runCommandByKeyboard,
} = require('./support/chrome');
const { currentMenuLabels, openMenuLabels, closeOpenMenu } = require('./support/native-menu');

/** VS Code's label for the branch's push (`gongjubao.push`). */
const PUSH = 'Push…';

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const SUBJECT = 'log131: the unpushed tip';
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' },
});

describe('E2E-LOG-131 — the log\'s menu is the shared menu, with Push on the unpushed tip', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  let upstream = '';

  /** Run a palette command outside the Log's frame, then come back into it. */
  const outside = async (command) => {
    await leaveWebview();
    await runCommandByKeyboard(command);
    await driver().sleep(800);
    await openLogWebview();
  };

  /**
   * Right-click the row of `subject` and return VS Code's menu once `test` holds of it, retried: the commit made in
   * `before` reaches the Log on its next refresh, and the tips on the next state change. Ends in the workbench.
   */
  async function menuOn(subject, test = () => true) {
    return driver().wait(async () => {
      try {
        await openLogWebview();
        await focusRowContaining(subject);
        await rightClickRowContaining(subject);
      } catch {
        await leaveWebview();
        await driver().sleep(500);
        return false;
      }
      await leaveWebview();
      for (let tries = 0; tries < 10; tries += 1) {
        const labels = await currentMenuLabels();
        if (labels.length > 0 && test(labels)) return labels;
        await driver().sleep(300);
      }
      if ((await currentMenuLabels()).length > 0) await closeOpenMenu();
      return false;
    }, TIMEOUT, `the menu on "${subject}"`);
  }

  before(async () => {
    await ready();
    upstream = git('rev-parse', '--verify', 'refs/remotes/origin/main').trim();
    writeFileSync(join(SCRATCH, 'log131.txt'), 'unpushed\n');
    git('add', '--', 'log131.txt');
    git('commit', '-q', '--no-verify', '-m', SUBJECT);
    await openLogWebview();
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    git('update-ref', 'refs/remotes/origin/main', upstream);
    git('reset', '-q', '--hard', 'HEAD~1');
    rmSync(join(SCRATCH, 'log131.txt'), { force: true });
  });

  it('offers Push… on the unpushed tip, and Escape closes the menu', async () => {
    const labels = await menuOn(SUBJECT, (menu) => menu.includes(PUSH));
    assert.ok(!labels.includes('Push All up to Here…'), `both pushes offered: ${JSON.stringify(labels)}`);
    await closeOpenMenu();
  });

  /**
   * Screenshots (when E2E_SHOTS names a folder): the shared menu in Dark 2026, Light 2026 and High Contrast, with
   * Push focused: the commit menu with the panel maximized and at the panel's own height, and a file's menu in the
   * details pane (all VS Code's own).
   */
  it('screenshots the menus in three themes (when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(shots, { recursive: true });
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    const shoot = async (name) => writeFileSync(join(shots, `E2E-LOG-131-${name}.png`), await driver().takeScreenshot(), 'base64');
    const fileMenu = async () => {
      // The commit menu's right-click selected the commit, so its details show its file.
      // A real right-click: a synthetic one reaches the document after the menu opens, which dismisses it.
      const box = await driver().wait(async () => driver().executeScript(`
        const box = [...document.querySelectorAll('.fl-box:not(.fl-old)')].find((each) => each.textContent === 'log131.txt');
        box?.scrollIntoView({ block: 'nearest' });
        return box ?? false;`), TIMEOUT, 'a file box in the details').catch(async (error) => {
        throw new Error(`${error.message}: ${await driver().executeScript("return JSON.stringify([document.title, document.querySelectorAll('.fl-box').length, [...document.querySelectorAll('.fl-box')].map((b) => b.textContent), document.querySelectorAll('.row.selected, .row[aria-selected=true]').length]);")}`);
      });
      await driver().actions().contextClick(box).perform();
      await leaveWebview();
      await openMenuLabels('the file log131.txt');
    };
    try {
      for (const [label, theme] of [['dark-2026', undefined], ['light-2026', 'Light 2026'], ['hc', 'Default High Contrast']]) {
        const current = JSON.parse(original);
        if (theme) current['workbench.colorTheme'] = theme;
        writeFileSync(settings, JSON.stringify(current, null, 2));
        await driver().sleep(2500);
        await outside('Notifications: Clear All Notifications');
        await outside('View: Toggle Maximized Panel');
        await menuOn(SUBJECT, (menu) => menu.includes(PUSH));
        await shoot(`${label}-1-commit-menu-maximized`);
        await closeOpenMenu();
        await openLogWebview();
        await fileMenu();
        await shoot(`${label}-2-file-menu`);
        await closeOpenMenu();
        await outside('View: Toggle Maximized Panel');
        await menuOn(SUBJECT, (menu) => menu.includes(PUSH));
        await shoot(`${label}-3-commit-menu-panel`);
        await closeOpenMenu();
      }
    } finally {
      writeFileSync(settings, original);
      await driver().sleep(1500);
    }
  });

  it('has no Push… on a pushed tip, and Push All up to Here… again', async () => {
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD').trim());
    const labels = await menuOn(SUBJECT, (menu) => !menu.includes(PUSH));
    assert.ok(labels.includes('Push All up to Here…'), JSON.stringify(labels));
    await closeOpenMenu();
  });
});
