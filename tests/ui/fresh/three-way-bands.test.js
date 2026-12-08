const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { ActivityBar, By, VSBrowser, until } = require('vscode-extension-tester');
const { ready, closeEditors, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');

/**
 * E2E-DIF-052 — the three-column view's bands join the lines they belong to, and follow a scroll.
 *
 * @covers REQ-DIF-052
 *
 * The three-pane half of the "one line off" check that E2E-DIF-071 makes
 * for the two-column view. Opened as a user opens it: the file's row in the changes
 * tree, then **Compare HEAD, Staged and Local Version** from its context menu. Every band's top is
 * compared on screen with the changed line's top in the panes it joins, before and after the
 * panes scroll.
 */
const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'bands-e2e.txt';
const TIMEOUT = 30_000;

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const lines = (tenth) => Array.from({ length: 120 }, (_, index) => (index === 9 ? tenth : `line ${index + 1}`)).join('\n') + '\n';

const driver = () => VSBrowser.instance.driver;
const evaluate = (script) => driver().executeScript(script);

/** Each band's top against the top of the first changed line in either pane it joins. */
const MEASURE = `
  const top = (element) => element ? element.getBoundingClientRect().top : null;
  const panes = [...document.querySelectorAll('#three-way .tw-pane')];
  const changed = panes.map((pane) => top(pane.querySelector('.tw-line.tw-replace')));
  const bands = [...document.querySelectorAll('#three-way svg.tw-link')].map((svg) => top(svg.querySelector('path')));
  return { changed, bands, scrolled: [...document.querySelectorAll('#three-way .tw-scroll')].map((s) => s.scrollTop) };`;

function level(at, when) {
  assert.equal(at.bands.length, 2, `two link strips, one band each, ${when}: ${JSON.stringify(at)}`);
  at.bands.forEach((band, pair) => {
    const joined = Math.min(at.changed[pair], at.changed[pair + 1]);
    assert.ok(Math.abs(band - joined) <= 2, `band ${pair} level with its lines ${when}: ${JSON.stringify(at)}`);
  });
}

describe('E2E-DIF-052 — the three-column view\'s bands sit on their lines', function () {
  this.timeout(180_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), lines('line 10'));
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'bands: a file in three versions');
    writeFileSync(join(SCRATCH, FILE), lines('TEN staged'));
    git('add', FILE);
    writeFileSync(join(SCRATCH, FILE), lines('TEN local'));
    await ready();
    await closeEditors();

    // Not in the palette (its `when` is false there): the row's context menu is the route.
    await fromChangesRow(FILE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
    await driver().wait(until.elementLocated(By.css(`.tabs-container .tab[aria-label^="Three versions of ${FILE}"]`)), TIMEOUT,
      'the comparison\'s tab');
    await switchToWebviewWith('#three-way .tw-grid');
    await driver().wait(async () => evaluate("return document.querySelectorAll('#three-way svg.tw-link path').length === 2;"), TIMEOUT)
      .catch(async () => {
        throw new Error(`the bands were never drawn: ${JSON.stringify(await evaluate(
          "return { paths: document.querySelectorAll('#three-way svg.tw-link path').length, lines: document.querySelectorAll('.tw-line').length, visibility: document.visibilityState };"))}`);
      });
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('reset', '-q', '--', FILE); } catch { /* not staged */ }
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'bands: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('draws each band level with the changed line it joins', async () => {
    level(await evaluate(MEASURE), 'as opened');
  });

  it('keeps them level when the panes scroll', async () => {
    await evaluate(`
      const middle = document.querySelectorAll('#three-way .tw-scroll')[1];
      middle.scrollTop = 60;
      middle.dispatchEvent(new Event('scroll'));`);
    await driver().wait(async () => (await evaluate(MEASURE)).scrolled.every((top) => top > 0), TIMEOUT, 'the panes to scroll together');
    // The bands are redrawn on the next frame: wait for them, then report what was measured.
    await driver().wait(async () => { try { level(await evaluate(MEASURE), ''); return true; } catch { return false; } }, 5_000)
      .catch(() => undefined);
    level(await evaluate(MEASURE), 'after a 60 px scroll');
  });
});
