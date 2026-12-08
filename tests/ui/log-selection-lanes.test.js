/**
 * E2E-LOG-123 — the lanes show through a selected row.
 *
 * @covers REQ-LOG-123
 *
 * The selected rows' highlight must not hide the graph's lines. The
 * canvas is the lanes; what decides whether they show is which of canvas and row is on top at a
 * lane's position inside the selected row. `elementsFromPoint` answers that, and skips
 * `pointer-events: none` — so the canvas takes pointer events for the one reading, and gives
 * them back.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, openGitPanel } = require('./support/chrome');

const TIMEOUT = 30_000;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

describe('E2E-LOG-123 — the lanes show through a selected row', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  let start = '';

  before(async () => {
    // Two commits on the current branch: the second row then has a lane line running through it.
    start = git('rev-parse', 'HEAD').trim();
    for (const n of [1, 2]) {
      git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
        'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', `selection lanes ${n}`);
    }
    await ready();
    await openGitPanel();
    await openLogWebview();
  });

  after(async () => {
    await leaveWebview();
    git('reset', '-q', '--soft', start);
  });

  it('draws the lane above the selected row\'s highlight', async () => {
    await driver().wait(async () => (await evaluate("return document.querySelectorAll('.row').length;")) >= 2,
      TIMEOUT, 'the Log\'s rows');
    await evaluate("document.querySelectorAll('.row')[1].click();");
    await driver().wait(async () => evaluate(
      "return document.querySelectorAll('.row')[1]?.getAttribute('aria-selected') === 'true';"), TIMEOUT, 'the row to be selected');
    const at = await evaluate(`
      const row = document.querySelectorAll('.row')[1];
      const canvas = document.getElementById('lanes');
      const box = row.getBoundingClientRect();
      const x = canvas.getBoundingClientRect().left + Number(row.dataset.lane) * 14 + 7;
      const y = box.top + box.height / 2;
      canvas.style.pointerEvents = 'auto';
      const top = document.elementsFromPoint(x, y)[0];
      canvas.style.pointerEvents = '';
      return {
        top: top ? (top.id || top.className) : null,
        selected: row.getAttribute('aria-selected'),
        background: getComputedStyle(row).backgroundColor,
      };`);
    assert.equal(at.selected, 'true');
    assert.equal(at.top, 'lanes', `the canvas is on top at the lane inside the selected row: ${JSON.stringify(at)}`);
  });
});
