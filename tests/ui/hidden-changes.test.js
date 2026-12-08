/**
 * E2E-CMT-082 — Unhide with the eye button brings the change back into the tree.
 *
 * @covers REQ-CMT-082
 *
 * A change unhidden with the eye button in the Hidden Changes list shows again at once, without a window
 * reload. The real pick and the
 * real tree: a file hidden from its row's menu, unhidden with the eye button, and back in Changes with
 * nothing reloaded or rescanned.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, By, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, runCommandByKeyboard } = require('./support/chrome');
const { rows, pickFromMenu } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
const TIMEOUT = 20_000;
const LIST = () => join(REPO, git('rev-parse', '--git-common-dir').trim(), 'info', 'gongjubao-hidden');

/** Whether the Changes page draws a row labelled `label` (REQ-CMT-090). */
const shown = async (label) => (await rows().catch(() => [])).some((row) => row.label === label);

describe('E2E-CMT-082 — Unhide with the eye button', function () {
  this.timeout(180_000);
  let start;
  const FILE = 'unhide-eye.txt';

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    rmSync(LIST(), { force: true });
    mkdirSync(join(REPO, 'hid'), { recursive: true });
    writeFileSync(join(REPO, 'hid', FILE), 'base\n');
    git('add', '--', 'hid');
    git('-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-qm', 'unhide base', '--no-gpg-sign');
    writeFileSync(join(REPO, 'hid', FILE), 'changed\n');
    await (await new ActivityBar().getViewControl('Commit')).openView();
  });
  after(async () => {
    await dismissModals('after E2E-CMT-082');
    rmSync(LIST(), { force: true });
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'hid'), { recursive: true, force: true });
    await closeEditors();
  });

  it('hides a file from its row, and the eye button in Hidden Changes puts it back in the tree', async () => {
    await driver().wait(() => shown(FILE), TIMEOUT, `the control: no ${FILE} row in Changes`);
    await pickFromMenu(FILE, 'Hide from Changes');
    await driver().wait(async () => !(await shown(FILE)), TIMEOUT, `${FILE} to leave the tree when hidden`);

    await runCommandByKeyboard('GongJuBao: Hidden Changes…');
    // The pick redraws its rows as it fills, and a row found by one call and read by the next
    // can be gone by then (StaleElementReferenceError, about one run in 19).
    const item = await driver().wait(() => driver().executeScript(`
      return [...document.querySelectorAll('.quick-input-list .monaco-list-row')]
        .find((row) => (row.getAttribute('aria-label') ?? '').includes(arguments[0])) ?? false;`, `hid/${FILE}`),
    TIMEOUT, 'the hidden file in the pick');
    await driver().actions().move({ origin: item }).perform();
    const eye = await item.findElement(By.css('.action-label[aria-label="Unhide"], .action-label[title="Unhide"]'));
    await driver().wait(async () => eye.isDisplayed(), 5_000, 'the eye button on hover');
    await eye.click();
    await driver().wait(async () => shown(FILE), TIMEOUT, `${FILE} to come back after the eye button, nothing reloaded`);
  });
});
