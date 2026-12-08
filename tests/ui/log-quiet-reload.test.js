/**
 * E2E-LOG-130 — a reload nobody asked for keeps the user's place in the Log.
 *
 * @covers REQ-LOG-130
 *
 * IT-SYN-002 has the host's half (as many rows as were shown, marked `keep`). What only a rendered window answers:
 * scrolled 80 rows down with a row selected, a commit made outside VS Code above them (a new branch: refs moved, a
 * quiet reload) leaves the row at the top of the view where it was on screen, the selected row selected, and no busy
 * layer. The control: the reload happened (the scroll height grew by a row).
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview } = require('./support/chrome');

const TIMEOUT = 30_000;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const COMMITS = 200;
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (...args) => execFileSync('git', args, { cwd: SCRATCH, encoding: 'utf8', env }).trim();
/** A commit on `parent` with `seconds` as its dates, made without touching the working tree or HEAD. */
const commit = (parent, message, seconds) => execFileSync('git', ['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message], {
  cwd: SCRATCH, encoding: 'utf8',
  env: { ...env, GIT_AUTHOR_NAME: 'E2E', GIT_AUTHOR_EMAIL: 'e2e@gongjubao.invalid', GIT_COMMITTER_NAME: 'E2E', GIT_COMMITTER_EMAIL: 'e2e@gongjubao.invalid',
    GIT_AUTHOR_DATE: `${seconds} +0000`, GIT_COMMITTER_DATE: `${seconds} +0000` },
}).trim();

/** The view: its scroll, the row whose top is first in view and where it is, and the selected rows. */
const VIEW = `
  const scroller = document.getElementById('scroller');
  const box = scroller.getBoundingClientRect();
  const rows = [...scroller.querySelectorAll('.row')];
  const top = rows.map((row) => ({ row, at: row.getBoundingClientRect().top })).filter(({ at }) => at >= box.top - 1).sort((a, b) => a.at - b.at)[0];
  return {
    scrollTop: scroller.scrollTop, height: scroller.scrollHeight,
    top: top ? { hash: top.row.dataset.hash, at: Math.round(top.at - box.top) } : null,
    selected: rows.filter((row) => row.getAttribute('aria-selected') === 'true').map((row) => row.dataset.hash),
    busy: document.body.dataset.busy,
  };`;

describe('E2E-LOG-130 — a quiet reload keeps the Log\'s place', function () {
  this.timeout(240_000);
  const driver = () => VSBrowser.instance.driver;
  const view = () => driver().executeScript(VIEW);

  before(async () => {
    // 200 commits on a branch of their own, a second apart, a day back: enough rows to scroll.
    let tip = git('rev-parse', 'HEAD');
    const start = Math.floor(Date.now() / 1000) - 86_400;
    for (let each = 0; each < COMMITS; each += 1) tip = commit(tip, `e2e-log-130 row ${each}`, start + each);
    git('update-ref', 'refs/heads/e2e-log-130-rows', tip);
    await ready();
    await openLogWebview();
  });

  after(async () => {
    await leaveWebview();
    for (const ref of ['refs/heads/e2e-log-130-rows', 'refs/heads/e2e-log-130-new']) {
      try { git('update-ref', '-d', ref); } catch { /* not made */ }
    }
  });

  it('keeps the top row where it was and the selection, with no busy layer', async () => {
    await driver().wait(async () => (await view()).height > 150 * 22, TIMEOUT, 'the 200 rows in the Log');
    await driver().executeScript("document.getElementById('scroller').scrollTop = 80 * 22 + 7;");
    await driver().wait(async () => (await view()).top !== null, TIMEOUT, 'rows drawn after the scroll');
    // Select the fourth row in view, as a click selects it.
    await driver().executeScript(`
      const scroller = document.getElementById('scroller');
      const box = scroller.getBoundingClientRect();
      [...scroller.querySelectorAll('.row')].filter((row) => row.getBoundingClientRect().top >= box.top).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[3].click();`);
    await driver().wait(async () => (await view()).selected.length === 1, TIMEOUT, 'one row selected');
    const before = await view();
    console.log(`E2E-LOG-130 before: ${JSON.stringify(before)}`);

    // A commit newer than every row, on a new branch: the refs move, the Log reloads quietly, one row more above.
    git('update-ref', 'refs/heads/e2e-log-130-new', commit(git('rev-parse', 'HEAD'), 'e2e-log-130 new', Math.floor(Date.now() / 1000)));
    const seen = [];
    await driver().wait(async () => {
      const now = await view();
      seen.push(now.busy);
      return now.height > before.height;
    }, TIMEOUT, 'the quiet reload (the control: one row more)');
    // A frame for the anchor's scroll to land.
    await driver().sleep(300);
    const after = await view();
    console.log(`E2E-LOG-130 after: ${JSON.stringify(after)}`);
    assert.deepEqual(after.top, before.top, 'the row at the top of the view moved');
    assert.deepEqual(after.selected, before.selected, 'the selection changed');
    assert.ok(!seen.includes('true'), `the busy layer showed: ${JSON.stringify(seen)}`);
  });
  it('a reload that drops the rows the view was on shows the last rows, never an empty view', async () => {
    // The before-all of E2E-NTF-013 timed out on "the Log's rows" after this suite: deleting these branches while the
    // view was 80 rows down left `scrollTop` past the end of the shorter list. The canvas, translated to `scrollTop`,
    // kept the scroll area that tall, so the browser never clamped it and no row was in view (main too).
    for (const ref of ['refs/heads/e2e-log-130-rows', 'refs/heads/e2e-log-130-new']) git('update-ref', '-d', ref);
    const ROWS_IN_VIEW = `
      const scroller = document.getElementById('scroller');
      const box = scroller.getBoundingClientRect();
      return { count: Number(scroller.getAttribute('aria-rowcount')), scrollTop: scroller.scrollTop,
        inView: [...scroller.querySelectorAll('.row')].filter((row) => { const r = row.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; }).length };`;
    // The control: the reload happened (the list is down to the scratch repository's own commits).
    await driver().wait(async () => (await driver().executeScript(ROWS_IN_VIEW)).count < COMMITS, TIMEOUT, 'the reload after the drop');
    await driver().sleep(300);
    const after = await driver().executeScript(ROWS_IN_VIEW);
    assert.ok(after.inView > 0, `no row in view after the drop: ${JSON.stringify(after)}`);
  });
});
