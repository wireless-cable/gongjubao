/**
 * E2E-GIT-042 — the Git window draws its Log again after every hide mid-reload.
 *
 * @covers REQ-GIT-040
 *
 * IT-GIT-042 and IT-GIT-043 read the extension's side: a Log page the host believes live and loaded.
 * A page that the host thinks is live but that draws nothing would pass them, and the failure to catch
 * is what the window shows ("just stays empty", the repositories "always busy"). This reads the
 * window itself, on the scratch workspace: each cycle opens a file's diff (the user's actions),
 * starts a Log reload (Refresh Log), hides the panel at once and shows it again; the Log must draw
 * rows within 20 s and the Repositories view's progress bar must be off within 10 s. Selecting a
 * worktree is left to IT-LOG-106. `GONGJUBAO_CYCLES` sets the cycles (10).
 *
 * The control comes first: with `git status` held by a `core.fsmonitor` hook that sleeps, Refresh Log (a refresh
 * the user started; a watcher's shows no bar) makes the busy check read true, and false
 * again once the hook is gone. Without it, "never busy" could be a
 * selector that never matches.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { ready, openGitPanel, openLogWebview, leaveWebview, runCommandByKeyboard, openInEditor, closeEditors } = require('./support/chrome');

const driver = () => VSBrowser.instance.driver;
const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const CYCLES = Number(process.env.GONGJUBAO_CYCLES ?? 10);

/** Whether the panel's view whose header starts with `title` shows its progress bar. */
const BUSY = (title) => `
  const pane = [...document.querySelectorAll('.pane')].find((each) =>
    (each.querySelector('.pane-header')?.getAttribute('aria-label') ?? '').toLowerCase().startsWith(${JSON.stringify(title.toLowerCase())}));
  if (!pane) return null;
  const bar = pane.querySelector('.monaco-progress-container');
  return !!bar && bar.offsetParent !== null && getComputedStyle(bar).display !== 'none' && bar.classList.contains('active');`;
const busy = (title) => driver().executeScript(BUSY(title));

async function hideAndShow() {
  await driver().actions().keyDown(Key.CONTROL).sendKeys('j').keyUp(Key.CONTROL).perform();
  await driver().sleep(300);
  await openGitPanel();
}

/** The Log's drawn rows, read inside its webview; the driver is back outside afterwards. */
async function logRows() {
  await openLogWebview();
  try {
    return await driver().executeScript(`return document.querySelectorAll('#scroller[role="grid"] .row').length;`);
  } finally {
    await leaveWebview();
  }
}

describe('E2E-GIT-042 — the Git window draws its Log again after every hide mid-reload', function () {
  this.timeout(CYCLES * 120_000 + 120_000);

  before(async () => {
    await ready();
    await openGitPanel();
  });

  after(async () => {
    try { await leaveWebview(); } catch { /* not inside one */ }
    await closeEditors();
  });

  it('the control: the busy check reads true while git status is held, and false once it is not', async () => {
    const hook = join(REPO, '.git', 'held-fsmonitor.sh');
    const pids = join(REPO, '.git', 'held-fsmonitor.pids');
    writeFileSync(hook, `#!/bin/sh\necho $$ >> '${pids}'\nexec sleep 12\n`);
    chmodSync(hook, 0o755);
    git('config', 'core.fsmonitor', hook);
    let seen = false;
    try {
      // Refresh Log starts the refresh that the hook holds: one the user asked for, so the views show their bars. A
      // working-tree change no longer does: the watcher's refresh is background work and shows none.
      writeFileSync(join(REPO, 'held.txt'), 'held\n');
      await openGitPanel();
      await runCommandByKeyboard('GongJuBao: Refresh Log');
      seen = await driver().wait(async () => (await busy('Repositories')) === true, 10_000).catch(() => false);
    } finally {
      git('config', '--unset', 'core.fsmonitor');
      for (const pid of existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean) : []) {
        try { process.kill(Number(pid)); } catch { /* already gone */ }
      }
      rmSync(pids, { force: true });
      rmSync(hook, { force: true });
      rmSync(join(REPO, 'held.txt'), { force: true });
    }
    assert.ok(seen, 'the Repositories view never read busy while git status was held: the busy check cannot see the bar');
    await driver().wait(async () => (await busy('Repositories')) === false, 20_000, 'the busy bar stayed after the hook was removed');
  });

  it(`draws rows and drops the busy bar in each of ${CYCLES} cycles`, async () => {
    const failures = [];
    for (let cycle = 1; cycle <= CYCLES; cycle++) {
      await openInEditor('README.md');
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await openGitPanel();
      await runCommandByKeyboard('GongJuBao: Refresh Log');
      await hideAndShow();
      const started = Date.now();
      let rows = 0;
      try {
        rows = await driver().wait(async () => (await logRows()) || false, 20_000);
      } catch {
        failures.push(`cycle ${cycle}: the Log drew no rows within 20 s`);
      }
      const rowsMs = Date.now() - started;
      let busyMs = 0;
      try {
        const from = Date.now();
        await driver().wait(async () => (await busy('Repositories')) === false, 10_000);
        busyMs = Date.now() - from;
      } catch {
        failures.push(`cycle ${cycle}: the Repositories view stayed busy 10 s`);
      }
      console.log(`  cycle ${cycle}: ${rows} rows in ${rowsMs} ms; repositories busy ${busyMs} ms`);
      await closeEditors();
    }
    assert.deepEqual(failures, []);
  });
});
