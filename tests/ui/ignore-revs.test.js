/**
 * E2E-BLM-034 — ignore a revision in blame from the Log's row menu.
 *
 * @covers REQ-BLM-034
 *
 * What only a rendered window answers: that the row's menu offers *Ignore in Blame: Add to
 * Ignore-Revs File*, that a click on it reaches the command with that row's commit, and that the
 * row is still listed afterwards with *ignored by blame* drawn before its subject and said in its
 * name. The History row's half is in `history-accordion.test.js`; the write and the re-run
 * annotation are IT-BLM-034's.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, rightClickInWebview } = require('./support/chrome');
const { pickFromOpenMenu } = require('./support/native-menu');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const IGNORE = join(SCRATCH, '.git-blame-ignore-revs');
const TIMEOUT = 30_000;
const ITEM = 'Ignore in Blame: Add to Ignore-Revs File';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', message);

describe('E2E-BLM-034 — Ignore in Blame from a Log row', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script, ...args) => driver().executeScript(script, ...args);
  let hash = '';

  before(async () => {
    await ready();
    rmSync(IGNORE, { force: true });
    commit('ignore revs e2e: a reformat');
    hash = git('rev-parse', 'HEAD').trim();
    await openLogWebview();
  });

  after(async () => {
    await driver().actions().sendKeys(Key.ESCAPE).perform().catch(() => undefined);
    await leaveWebview();
    // The file goes, and a commit after it reloads the Log, so no later suite meets a marked row.
    rmSync(IGNORE, { force: true });
    commit('ignore revs e2e: after');
  });

  /** The row of `hash`: where its subject is among the page's, its mark and its name. */
  const row = () => evaluate(`
    const subjects = [...document.querySelectorAll('.row .subject')];
    const index = subjects.findIndex((each) => each.closest('.row').dataset.hash === arguments[0]);
    if (index < 0) return null;
    const element = subjects[index].closest('.row');
    return { index, mark: element.querySelector('.subject .ignored-mark')?.textContent ?? null,
      first: subjects[index].firstChild?.className ?? null, label: element.getAttribute('aria-label') };`, hash);

  it('runs from the row\'s menu; the commit stays listed, marked before its subject and in its name', async () => {
    await driver().wait(async () => (await row()) !== null, TIMEOUT, 'the new commit\'s row');
    const before = await row();
    assert.equal(before.mark, null, 'the control: not marked before');
    assert.doesNotMatch(before.label, /ignored by blame/);

    // VS Code's own menu, read and picked in the workbench.
    await rightClickInWebview('.row .subject', (await row()).index);
    await leaveWebview();
    const listed = await pickFromOpenMenu(ITEM, 'the row');
    assert.ok(listed.includes('Ignore in Blame for This Session'), `the menu shows ${JSON.stringify(listed)}`);
    await openLogWebview();

    await driver().wait(async () => (await row())?.mark === 'ignored by blame', TIMEOUT, 'the row to be marked');
    const after = await row();
    assert.equal(after.first, 'ignored-mark', 'the mark comes before the subject, where a long one cannot cut it off');
    assert.match(after.label, /, ignored by blame$/);
    assert.ok(existsSync(IGNORE), 'the ignore-revs file was written');
    assert.equal(readFileSync(IGNORE, 'utf8'), `${hash}\n`);
  });
});
