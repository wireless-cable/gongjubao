/**
 * E2E-BRN-022 — a branch switch shows the busy bar while git is still switching.
 *
 * @covers REQ-LOG-130
 *
 * In a monorepo a branch switch can take seconds. The views' busy bar (DESIGN §8.1,
 * native views) covers the `git switch` itself, not only the refresh after it. A
 * `post-checkout` hook holds the switch for 8 s and marks while it runs; 3 s into the hold (past the
 * 300 ms clock, and past any refresh the file watcher starts), the Repositories view must read busy.
 * Its busy check is E2E-GIT-042's, whose control shows it can read true.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chmodSync, existsSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { InputBox, VSBrowser, Key } = require('vscode-extension-tester');
const { ready, openGitPanel, runCommandByKeyboard, type, dismissModals } = require('./support/chrome');

const driver = () => VSBrowser.instance.driver;
const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const BUSY = `
  const title = arguments[0].toLowerCase();
  const pane = [...document.querySelectorAll('.pane')].find((each) => (each.querySelector('.pane-header')?.getAttribute('aria-label') ?? '').toLowerCase().startsWith(title));
  if (!pane) return null;
  const bar = pane.querySelector('.monaco-progress-container');
  return !!bar && bar.offsetParent !== null && getComputedStyle(bar).display !== 'none' && bar.classList.contains('active');`;
const busy = (title) => driver().executeScript(BUSY, title);
/** The open quick input's rows' labels and which one is active; null while it is hidden. */
const QUICK = `
  const widget = document.querySelector('.quick-input-widget');
  if (!widget || widget.style.display === 'none' || widget.offsetParent === null) return null;
  const rows = [...widget.querySelectorAll('.quick-input-list .monaco-list-row')];
  return { title: widget.querySelector('.quick-input-title')?.textContent ?? '', rows: rows.map((row) => row.querySelector('.label-name')?.textContent ?? ''),
    active: widget.querySelector('.quick-input-list .monaco-list-row.focused .label-name')?.textContent ?? null };`;
const quick = () => driver().executeScript(QUICK);

describe('E2E-BRN-022 — a branch switch shows the busy bar while git is still switching', function () {
  this.timeout(120_000);
  const hook = join(REPO, '.git', 'hooks', 'post-checkout');
  const marker = join(REPO, '.git', 'held-checkout');
  let home;

  before(async () => {
    await ready();
    home = git('branch', '--show-current').trim();
    git('branch', 'held-switch');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nsleep 8\nrm -f '${marker}'\n`);
    chmodSync(hook, 0o755);
  });

  after(async () => {
    await dismissModals('after E2E-BRN-022');
    rmSync(hook, { force: true });
    rmSync(marker, { force: true });
    git('checkout', '-q', home);
    git('branch', '-D', 'held-switch');
  });

  it('reads busy 3 s into a held git switch', async () => {
    await openGitPanel();
    await runCommandByKeyboard('GongJuBao: Switch Branch');
    await InputBox.create(20_000);
    await type('held-switch');
    await driver().wait(async () => { const shown = await quick(); return shown?.active === 'held-switch' && shown.rows.length === 1; },
      10_000, 'the picker did not filter to held-switch');
    await type(Key.ENTER);
    await driver().wait(() => existsSync(marker), 20_000, 'the switch did not reach its post-checkout hook');
    await driver().sleep(3_000);
    const during = await busy('Repositories');
    const held = existsSync(marker);
    assert.ok(held, 'the hook ended before the check: the hold is too short');
    assert.equal(during, true, 'the Repositories view did not read busy while git switch was running');
    await driver().wait(() => !existsSync(marker), 20_000, 'the hook did not end');
    await driver().wait(async () => (await busy('Repositories')) === false, 20_000, 'the busy bar stayed after the switch');
    assert.equal(git('branch', '--show-current').trim(), 'held-switch');
  });
});
