/**
 * E2E-LOG-138 — a filter removed keeps the selected commit selected, in view, with the keyboard on it.
 *
 * @covers REQ-LOG-138
 *
 * IT-LOG-138 has the host's half (the paging and the `selection` it posts). What only a rendered window answers: 200
 * commits, one of them 170 rows down filtered to by its subject and clicked; the filter removed (the text field emptied,
 * then the chip closed) leaves that row selected, inside the scroller's box, the grid's one tab stop, and focused.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview } = require('./support/chrome');

const TIMEOUT = 30_000;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const COMMITS = 200;
const BRANCH = 'refs/heads/e2e-log-138-rows';
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (...args) => execFileSync('git', args, { cwd: SCRATCH, encoding: 'utf8', env }).trim();
/** A commit on `parent` with `seconds` as its dates, made without touching the working tree or HEAD. */
const commit = (parent, message, seconds) => execFileSync('git', ['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message], {
  cwd: SCRATCH, encoding: 'utf8',
  env: { ...env, GIT_AUTHOR_NAME: 'E2E', GIT_AUTHOR_EMAIL: 'e2e@gongjubao.invalid', GIT_COMMITTER_NAME: 'E2E', GIT_COMMITTER_EMAIL: 'e2e@gongjubao.invalid',
    GIT_AUTHOR_DATE: `${seconds} +0000`, GIT_COMMITTER_DATE: `${seconds} +0000` },
}).trim();

/** The rows drawn, the selected ones, and where the target row is against the scroller's box; `arguments[0]` is the target. */
const VIEW = `
  const scroller = document.getElementById('scroller');
  const box = scroller.getBoundingClientRect();
  const row = [...scroller.querySelectorAll('.row')].find((element) => element.dataset.hash === arguments[0]);
  const at = row?.getBoundingClientRect();
  return {
    count: Number(scroller.getAttribute('aria-rowcount')),
    selected: [...scroller.querySelectorAll('.row')].filter((element) => element.getAttribute('aria-selected') === 'true').map((element) => element.dataset.hash),
    drawn: row !== undefined,
    inView: at !== undefined && at.top >= box.top - 1 && at.bottom <= box.bottom + 1,
    tabStop: row?.tabIndex === 0,
    focused: row !== undefined && document.activeElement === row,
    chips: document.querySelectorAll('#toolbar .filter-chip').length,
    active: document.activeElement ? document.activeElement.tagName + '#' + document.activeElement.id + '.' + document.activeElement.className : null,
  };`;

describe('E2E-LOG-138 — a filter removed keeps the selected commit in view', function () {
  this.timeout(240_000);
  const driver = () => VSBrowser.instance.driver;
  let target = '';
  const view = () => driver().executeScript(VIEW, target);

  before(async () => {
    // 200 commits a second apart, a day back; the target is the 30th, about 170 rows below the top.
    let tip = git('rev-parse', 'HEAD');
    const start = Math.floor(Date.now() / 1000) - 86_400;
    for (let each = 0; each < COMMITS; each += 1) {
      tip = commit(tip, each === 30 ? 'e2e-log-138 target' : `e2e-log-138 row ${each}`, start + each);
      if (each === 30) target = tip;
    }
    git('update-ref', BRANCH, tip);
    await ready();
    await openLogWebview();
    await driver().wait(async () => (await view()).count > COMMITS, TIMEOUT, 'the 200 rows in the Log');
  });

  after(async () => {
    try {
      await driver().executeScript("const t = document.getElementById('filter-text'); t.value = ''; t.dispatchEvent(new Event('change'));");
    } catch { /* the page is gone */ }
    await leaveWebview();
    try { git('update-ref', '-d', BRANCH); } catch { /* not made */ }
  });

  /** Filter to the target by its subject and click it. */
  async function filterAndSelect() {
    await driver().executeScript("const t = document.getElementById('filter-text'); t.value = 'e2e-log-138 target'; t.dispatchEvent(new Event('change'));");
    await driver().wait(async () => (await view()).count === 1, TIMEOUT, 'the filter to leave one row');
    // A click on the row that is already the whole selection clears it (REQ-LOG-110), so only an unselected row is clicked.
    if ((await view()).selected.join() !== target) await driver().executeScript("document.querySelector('#scroller .row').click();");
    await driver().wait(async () => (await view()).selected.join() === target, TIMEOUT, 'the target selected');
  }

  /** After the filter went: every row back, the target the one selected, in view, the tab stop and focused. */
  async function assertKept(how) {
    await driver().wait(async () => (await view()).count > COMMITS, TIMEOUT, `every row back after ${how}`);
    await driver().wait(async () => (await view()).inView, TIMEOUT, `the target in view after ${how}`).catch(() => undefined);
    const after = await view();
    console.log(`E2E-LOG-138 after ${how}: ${JSON.stringify(after)}`);
    assert.deepEqual(after.selected, [target], `the selection after ${how}`);
    assert.ok(after.inView, `the target is not in view after ${how}`);
    assert.ok(after.tabStop, `the target is not the grid's tab stop after ${how}`);
    assert.ok(after.focused, `the keyboard focus is not on the target after ${how}`);
  }

  it('keeps the commit when the text field is emptied', async () => {
    await filterAndSelect();
    await driver().executeScript("const t = document.getElementById('filter-text'); t.value = ''; t.dispatchEvent(new Event('change'));");
    await assertKept('emptying the text field');
  });

  it('keeps the commit when the filter\'s chip is closed', async () => {
    await driver().executeScript("document.getElementById('scroller').scrollTop = 0;");
    await filterAndSelect();
    assert.equal((await view()).chips, 1, 'one chip for the text filter');
    await driver().executeScript("document.querySelector('#toolbar .filter-chip').click();");
    await assertKept('closing the chip');
  });
});
