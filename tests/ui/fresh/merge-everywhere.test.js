const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { By, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, openInEditor } = require('../support/chrome');

/**
 * E2E-DIF-091 — VS Code's merge editor, opened the way a user opens it, gives way to the merge view.
 *
 * @covers REQ-DIF-091
 *
 * In the fresh window, where `merge.everywhere` is on as it is by default. A conflicted file is
 * opened and the built-in Git extension's own **Resolve in Merge Editor** button is pressed —
 * the route IT-DIF-091 can only imitate with `_open.mergeEditor`. GongJuBao's merge view must
 * take the tab, VS Code's merge editor must be gone, the file on disk untouched, and no dialog
 * may have been raised on the way: tier 2 refuses dialogs, so only a real window can show that
 * nothing asked.
 */
const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'merge-e2e.txt';
const BRANCH = 'merge-e2e-other';
const TIMEOUT = 30_000;

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);

const driver = () => VSBrowser.instance.driver;
// Read in the page in one go: the tabs change under a test that watches them change.
const tabs = () => driver().executeScript(
  "return [...document.querySelectorAll('.tabs-container .tab')].map((tab) => tab.getAttribute('aria-label'));");

describe('E2E-DIF-091 — Resolve in Merge Editor opens GongJuBao\'s merge view', function () {
  this.timeout(180_000);
  let conflicted = '';

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), 'base\n');
    git('add', FILE);
    commit('merge e2e: base');
    git('checkout', '-q', '-B', BRANCH);
    writeFileSync(join(SCRATCH, FILE), 'theirs\n');
    commit('merge e2e: theirs');
    git('checkout', '-q', '-');
    writeFileSync(join(SCRATCH, FILE), 'ours\n');
    commit('merge e2e: ours');
    try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
    conflicted = readFileSync(join(SCRATCH, FILE), 'utf8');
    assert.match(conflicted, /<<<<<<</, 'the control: the file is conflicted');
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
  });

  after(async () => {
    // Closing the merge view unsaved asks REQ-CNF-017's question; Exit is the answer here.
    await closeEditors().catch(() => undefined);
    for (const button of await driver().findElements(By.xpath("//div[contains(@class,'monaco-dialog-box')]//a[normalize-space()='Exit']"))) {
      await button.click().catch(() => undefined);
    }
    try { git('merge', '--abort'); } catch { /* none */ }
    try { git('branch', '-D', BRANCH); } catch { /* none */ }
    rmSync(join(SCRATCH, FILE), { force: true });
    try { git('rm', '-q', '--cached', '--', FILE); commit('merge e2e: done'); } catch { /* nothing */ }
  });

  it('takes the tab from VS Code\'s merge editor without asking anything', async () => {
    const resolve = By.xpath("//*[normalize-space(text())='Resolve in Merge Editor']");
    await driver().wait(async () => (await driver().findElements(resolve)).length > 0, TIMEOUT,
      'the built-in Git extension to offer Resolve in Merge Editor on the conflicted file');
    // Found and clicked in one pass, again if VS Code re-rendered the button in between: a
    // click on the element found a moment earlier can fail as stale.
    await driver().wait(() => driver().findElement(resolve).then((button) => button.click()).then(() => true, () => false), TIMEOUT,
      'Resolve in Merge Editor to take a click');

    await driver().wait(async () => (await tabs()).some((label) => /^Merge merge-e2e\.txt/.test(label)), TIMEOUT,
      'the merge view\'s tab').catch(async (error) => {
      throw new Error(`${error.message}; the tabs: ${JSON.stringify(await tabs())}`);
    });
    const labels = await tabs();
    assert.ok(!labels.some((label) => /^Merging:/.test(label)), `VS Code's merge editor is gone: ${JSON.stringify(labels)}`);
    assert.equal((await driver().findElements(By.css('.monaco-dialog-box'))).length, 0, 'no dialog was raised');
    assert.equal(readFileSync(join(SCRATCH, FILE), 'utf8'), conflicted, 'the file on disk is as git left it');
  });
});
