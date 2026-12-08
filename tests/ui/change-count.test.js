/**
 * E2E-CMT-100 — the activity bar's Commit icon counts the changes, as Source Control's does.
 *
 * @covers REQ-CMT-100
 *
 * The rendered activity bar, with the Commit container closed (Explorer shown): an untracked file in the scratch
 * repository raises the number on the Commit icon by one, and deleting it takes it back. Read from the badge VS Code
 * draws (`.badge-content`), which is what the user sees.
 */

const assert = require('node:assert/strict');
const { rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready } = require('./support/chrome');

const REPO = resolve('tests/workspaces/scratch');
const FILE = join(REPO, 'count-215.txt');
const driver = () => VSBrowser.instance.driver;
const TIMEOUT = 20_000;

/** The number on the Commit icon, 0 when it shows none. */
const badge = () => driver().executeScript(`
  const item = [...document.querySelectorAll('.activitybar .action-item')]
    .find((each) => (each.querySelector('.action-label')?.getAttribute('aria-label') ?? '').startsWith('Commit'));
  const content = item?.querySelector('.badge .badge-content');
  return content && content.offsetParent !== null ? Number(content.textContent.trim()) || 0 : 0;`);

describe('E2E-CMT-100 — the Commit icon counts the changes', function () {
  this.timeout(120_000);

  before(async () => {
    await ready();
    rmSync(FILE, { force: true });
    await (await new ActivityBar().getViewControl('Explorer')).openView();
  });
  after(() => rmSync(FILE, { force: true }));

  it('adds one for an untracked file while the Commit container is closed, and takes it back', async () => {
    let before = -1;
    // Settled: the same number twice, a second apart.
    await driver().wait(async () => {
      const first = await badge();
      await driver().sleep(1_000);
      const again = await badge();
      before = again;
      return first === again;
    }, TIMEOUT, 'the badge to settle');
    writeFileSync(FILE, 'untracked\n');
    await driver().wait(async () => (await badge()) === before + 1, TIMEOUT, `the badge to go from ${before} to ${before + 1}`);
    if (process.env.E2E_SHOTS) {
      writeFileSync(join(process.env.E2E_SHOTS, 'change-count.png'), await driver().takeScreenshot(), 'base64');
    }
    rmSync(FILE, { force: true });
    await driver().wait(async () => (await badge()) === before, TIMEOUT, `the badge to go back to ${before}`);
    assert.ok(true);
  });
});
