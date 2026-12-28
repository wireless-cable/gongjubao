/**
 * E2E-CNF-032, E2E-CNF-033 — the Changes tree's Resolve Conflicts row, in the rendered chrome.
 * 
 *
 * @covers REQ-CNF-032, REQ-CNF-033
 *
 * A merge that conflicts in two files. The row is clicked in the Commit window's Changes tree,
 * the merge view opens on the first file, Save and Stage (the page's own button) brings the
 * second into the same tab, and the second Save and Stage makes the merge commit by itself
 * (REQ-CNF-050), checked against git.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { By, ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready, leaveWebview, switchToWebviewWith, closeEditors } = require('./support/chrome');
const { rows: pageRows, clickRow } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    // No optional lock: a `git status` in a wait holds index.lock while it reads, and the extension's git can meet it.
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_OPTIONAL_LOCKS: '0' },
  });
const files = (text) => {
  for (const name of ['one.txt', 'two.txt']) writeFileSync(join(REPO, name), text);
};

describe('E2E-CNF-032 — Resolve Conflicts, the first row of the Changes tree', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  let start = '';

  /**
   * The labels of the Changes page's rows, top first (REQ-CMT-090: a webview page since), without the
   * operation header above them (REQ-CNF-035).
   */
  const rows = async () => (await pageRows()).filter((row) => row.kind !== 'operation').map((row) => row.label);
  const until = (test, what) => driver().wait(async () => test(await rows().catch(() => [])), 30_000)
    .catch(async () => assert.fail(`${what}: the tree shows ${JSON.stringify(await rows().catch(() => []))}`));
  /** The file the merge view's page holds, read from its data. */
  const mergedPath = () => driver().executeScript(
    "const data = document.getElementById('merge-data'); return data ? JSON.parse(data.textContent).path : null;");
  // A write control has its own tooltip only while it is on: off until the write before it, its rescan too, ended (REQ-DIF-118).
  const click = (title) => driver().wait(() => driver().executeScript(`
    const button = [...document.querySelectorAll('button')].find((b) => b.title.startsWith(arguments[0]));
    if (!button) return false;
    button.click();
    return true;`, title), 15_000, `no button titled "${title}…"`);
  /** Take every conflict from the right, then Save and Stage, in the page. */
  const resolveAndStage = async () => {
    await click('More Actions');
    await driver().executeScript(
      "[...document.querySelectorAll('.side-by-side-menu button')].find((b) => b.textContent === 'Accept All Theirs').click();");
    await driver().wait(() => driver().executeScript("return document.querySelectorAll('.mg-box').length === 0"), 15_000,
      'Accept All Theirs left a conflict');
    await click('Write the merged file and stage it');
  };

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    files('base\n');
    git('add', 'one.txt', 'two.txt');
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'other');
    files('theirs\n');
    git('commit', '-aqm', 'theirs');
    git('checkout', '-q', 'main');
    files('ours\n');
    git('commit', '-aqm', 'ours');
    try {
      git('merge', 'other');
    } catch {
      // The conflict is the point; the status below checks it.
    }
    assert.equal(git('status', '--porcelain').trim(), 'UU one.txt\nUU two.txt', 'the fixture is not the two-file conflict');

    await (await new ActivityBar().getViewControl('Commit')).openView();
  });

  after(async () => {
    await leaveWebview();
    for (const args of [['merge', '--abort'], ['checkout', '-qf', 'main'], ['reset', '-q', '--hard', start], ['branch', '-D', 'other']]) {
      try {
        git(...args);
      } catch {
        // Already in that state.
      }
    }
    await closeEditors();
  });

  it('reads "Resolve Conflicts — 2 files" as the first row, and opens the first file in the merge view', async () => {
    await until((labels) => labels[0] === 'Resolve Conflicts — 2 files', 'the row');
    await clickRow((await pageRows()).find((row) => row.label === 'Resolve Conflicts — 2 files').index);
    await switchToWebviewWith('.mg-grid');
    await driver().wait(async () => (await mergedPath()) === 'one.txt', 15_000, 'the merge view did not open one.txt');
  });

  describe('E2E-CNF-033 — Save and Stage opens the next file, then the merge continues by itself', function () {
    it('brings two.txt into the same tab after Save and Stage', async () => {
      await switchToWebviewWith('.mg-grid');
      await resolveAndStage();
      await leaveWebview();
      await driver().wait(() => git('status', '--porcelain', '--', 'one.txt').trim() === 'M  one.txt', 15_000, 'one.txt was not staged');
      await driver().wait(async () => {
        await switchToWebviewWith('.mg-grid');
        return (await mergedPath()) === 'two.txt';
      }, 15_000, 'the merge view did not move on to two.txt');
      await leaveWebview();
      const tabs = await driver().findElements(By.css('.tabs-container .tab[aria-label*="two.txt"]'));
      const stale = await driver().findElements(By.css('.tabs-container .tab[aria-label*="one.txt"]'));
      assert.equal(tabs.length, 1, 'one tab for two.txt');
      assert.equal(stale.length, 0, 'the tab for one.txt was replaced, not left beside it');
    });

    it('makes the merge commit with no click once both are staged', async () => {
      await switchToWebviewWith('.mg-grid');
      await resolveAndStage();
      await leaveWebview();
      await driver().wait(() => !existsSync(join(REPO, '.git', 'MERGE_HEAD')), 15_000, 'the merge was not finished');
      assert.equal(git('rev-list', '--parents', '-1', 'HEAD').trim().split(' ').length, 3, 'HEAD is a merge commit');
      await until((labels) => labels[0] !== 'Continue Merge' && !String(labels[0]).startsWith('Resolve Conflicts'), 'the row to go');
    });
  });
});
