/**
 * E2E-LOG-122 — an incoming commit is drawn as an empty circle and named as incoming.
 *
 * @covers REQ-LOG-122
 *
 * The canvas is read where the commit's dot is: an incoming commit's centre is the background
 * (the circle is empty) while an ordinary commit's centre is the lane's colour. The row's
 * accessible name says it too, which is the half that does not depend on seeing it.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, openGitPanel } = require('./support/chrome');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const BRANCH = 'incoming-e2e';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', message);

describe('E2E-LOG-122 — incoming commits are hollow', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script, ...args) => driver().executeScript(script, ...args);
  let ahead = '';
  let base = '';

  before(async () => {
    await ready();
    git('checkout', '-q', '-b', BRANCH);
    commit('incoming e2e base');
    commit('incoming e2e ahead');
    git('push', '-q', '-u', 'origin', BRANCH);
    ahead = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    git('branch', '-f', BRANCH, `${BRANCH}~1`);
    base = git('rev-parse', BRANCH).trim();
    await openGitPanel();
    await openLogWebview();
  });

  after(async () => {
    await leaveWebview();
    for (const args of [['branch', '-D', BRANCH], ['push', '-q', 'origin', '--delete', BRANCH]]) {
      try { git(...args); } catch { /* already gone */ }
    }
  });

  /** The row's name, and the canvas at its dot's centre and on its rim. */
  const probe = (hash) => evaluate(`
    const row = document.querySelector('.row[data-hash="' + arguments[0] + '"]');
    if (!row) return null;
    const canvas = document.getElementById('lanes');
    const ratio = canvas.width / canvas.getBoundingClientRect().width;
    const box = row.getBoundingClientRect();
    const x = Math.round((Number(row.dataset.lane) * 14 + 7) * ratio);
    const y = Math.round((box.top - canvas.getBoundingClientRect().top + box.height / 2) * ratio);
    const pixel = (dx) => [...canvas.getContext('2d').getImageData(x + dx, y, 1, 1).data];
    return {
      label: row.getAttribute('aria-label'),
      incoming: row.classList.contains('incoming'),
      centre: pixel(0),
      // Radius 3: inside a filled dot (radius 3.5) and on a hollow dot's rim (radius 3.5, 1.5 wide,
      // so 2.75 to 4.25). Radius 3.5 itself was the filled dot's antialiased edge, read as clear.
      rim: pixel(Math.round(3 * ratio)),
    };`, hash);

  it('names the upstream-only commit as incoming and draws it empty, unlike the branch\'s own', async () => {
    await driver().wait(async () => (await probe(ahead))?.incoming === true, TIMEOUT, 'the incoming row');
    const incoming = await probe(ahead);
    const ordinary = await probe(base);
    assert.match(incoming.label, new RegExp(`incoming from origin/${BRANCH}`));
    assert.ok(ordinary, 'the branch\'s own commit is a row');
    // `incoming from`, not `incoming`: the commit's own subject is 'incoming e2e base'.
    assert.doesNotMatch(ordinary.label, /incoming from/);
    // Filled: centre and rim are the lane's colour (the control), the rim antialiased, so its
    // colour is compared and not its alpha. Empty: the centre is the background, not the rim's.
    const near = (a, b) => a.slice(0, 3).every((value, index) => Math.abs(value - b[index]) <= 12);
    assert.ok(near(ordinary.centre, ordinary.rim), `the branch's own commit is filled: ${JSON.stringify(ordinary)}`);
    assert.ok(!near(incoming.centre, incoming.rim), `the incoming commit is empty: ${JSON.stringify(incoming)}`);
  });
});
