/**
 * E2E-PERF-015 — the Changes page at 5 000 rows, in a rendered window.
 *
 * @covers REQ-PERF-015
 *
 * IT-PERF-015 holds the host's draw. What only a rendered page answers: what a key costs the page. A key must not
 * put back every row (`replaceChildren` over all of them), nor every row be in the document.
 * Here 5 000 staged files in one folder; each of 20 ArrowDown presses, its handler and the layout it forces, stays
 * under a frame (16 ms), and the page holds a bounded number of elements, not one set per row.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors } = require('../support/chrome');
const { inPage, rows, clickRow, PAGE } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FOLDER = 'scale-rows';
const COUNT = 5_000;
const TIMEOUT = 60_000;
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;

describe('E2E-PERF-015 — the Changes page at 5 000 rows', function () {
  this.timeout(300_000);

  before(async () => {
    mkdirSync(join(SCRATCH, FOLDER), { recursive: true });
    for (let n = 0; n < COUNT; n++) writeFileSync(join(SCRATCH, FOLDER, `f${String(n).padStart(4, '0')}.txt`), `${n}\n`);
    git('add', '--', FOLDER);
    await ready();
    await closeEditors();
    await (await new ActivityBar().getViewControl('Commit')).openView();
  });

  after(async () => {
    try { git('rm', '-r', '-q', '--cached', '--', FOLDER); } catch { /* not staged */ }
    rmSync(join(SCRATCH, FOLDER), { recursive: true, force: true });
  });

  it('answers each of 20 ArrowDown presses within a frame, and holds a bounded page', async () => {
    // The folder starts closed: opened by its twistie, as a user does.
    const folder = await driver().wait(async () => (await rows()).find((row) => row.label === FOLDER), TIMEOUT, `no ${FOLDER} row`);
    if (folder.expanded === 'false') await clickRow(folder.index, 'twistie');
    // The folder's files are drawn: a file row says it is one of 5 000 (aria-setsize, the tree's own count).
    await driver().wait(async () => inPage(`return [...document.querySelectorAll('${PAGE} .row')]
      .some((row) => row.getAttribute('aria-setsize') === '${COUNT}');`), TIMEOUT, `no row of the ${COUNT} files`);
    const measured = await inPage(`
      const tree = document.querySelector('${PAGE}');
      const first = [...tree.querySelectorAll('.row')].find((row) => row.getAttribute('aria-setsize') === '${COUNT}');
      first.click();
      tree.focus();
      const times = [];
      for (let n = 0; n < 20; n++) {
        const start = performance.now();
        tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        // The layout the key forces, as the next frame would.
        tree.querySelector('.row.focused')?.getBoundingClientRect();
        times.push(performance.now() - start);
      }
      const focused = tree.querySelector('.row.focused');
      return { times, elements: tree.getElementsByTagName('*').length, rows: tree.querySelectorAll('.row').length,
        label: focused?.querySelector('.label')?.textContent ?? null, active: tree.getAttribute('aria-activedescendant') === focused?.id };`);
    console.log(`E2E-PERF-015: ArrowDown ${measured.times.map((t) => t.toFixed(1)).join(', ')} ms; ${measured.elements} elements, ${measured.rows} rows`);
    // The control: the keys moved the focus 20 rows down, f0000 to f0020, and the tree names it.
    assert.equal(measured.label, 'f0020.txt', `the focus did not move 20 rows: ${JSON.stringify(measured)}`);
    assert.equal(measured.active, true, 'aria-activedescendant does not name the focused row');
    const slowest = Math.max(...measured.times);
    assert.ok(slowest < 16, `an ArrowDown took ${slowest.toFixed(1)} ms of a 16 ms frame (REQ-PERF-015)`);
    assert.ok(measured.elements < 2_000, `the page holds ${measured.elements} elements for ${COUNT} rows (REQ-PERF-015: under 2 000)`);
  });
});
