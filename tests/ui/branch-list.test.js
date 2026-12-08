/**
 * E2E-BRN-080 — the Branches view in a real window.
 *
 * @covers REQ-BRN-080, REQ-BRN-083, REQ-BRN-088, REQ-LOG-135
 *
 * The Git panel draws the view as a column beside Repositories; Local holds the checked-out branch first, its
 * accessible name saying so in words, and names sharing a prefix fold under a folder row. A right-click on a
 * local branch opens the menu VS Code draws, read as the user sees it: the popup's actions and Copy Branch
 * Name, and no *Compare with Local*.
 *
 * E2E-BRN-088: the view is a page; a click chooses a branch and shades it, a second unchooses it.
 *
 * E2E-BRN-083: selecting the repository in Repositories, or the workspace in Worktrees while it is on
 * another branch, keeps the Branches view listing that repository, its checked-out branch first.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { ready, openGitPanel } = require('./support/chrome');
const { treePage, closeMenu } = require('./support/tree-page');
const { themedScreenshots, withTheme } = require('./support/blame-columns');
const { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const TIMEOUT = 30_000;
const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const MADE = ['e2e-brn-solo', 'e2e-brn/x', 'e2e-brn/y'];

// Branches and Worktrees are pages; their rows are read and clicked inside them.
const branches = treePage('branches');
const worktrees = treePage('worktrees');

describe('E2E-BRN-080 — the Branches view in a real window', function () {
  this.timeout(120_000);
  let current = '';

  before(async () => {
    current = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    for (const name of MADE) git('branch', name);
    await ready();
    await openGitPanel();
  });
  after(async () => {
    await driver().actions().sendKeys(Key.ESCAPE).perform().catch(() => undefined);
    for (const name of MADE) try { git('branch', '-D', name); } catch { /* gone */ }
  });

  it('draws Local with the checked-out branch first, a prefix folder, and the row menu with Copy Branch Name', async () => {
    let rows = [];
    await driver().wait(async () => {
      rows = await branches.rows().catch(() => []);
      return rows.some((row) => row.label === 'e2e-brn-solo') && rows.some((row) => row.label === 'e2e-brn');
    }, TIMEOUT).catch(() => undefined);
    console.log(`      Branches rows: ${JSON.stringify(rows.map((row) => [row.label, row.description]))}`);
    const local = rows.findIndex((row) => row.label === 'Local');
    assert.ok(local >= 0, `no Local section: ${JSON.stringify(rows)}`);
    assert.equal(rows[local + 1]?.label, current, 'the checked-out branch is first in Local');
    assert.match(rows[local + 1].name, /checked out here/, 'its accessible name says it in words');
    assert.ok(rows.some((row) => row.label === 'e2e-brn'), 'e2e-brn/x and e2e-brn/y fold under a folder row');
    assert.ok(rows.some((row) => row.label === 'x') && rows.some((row) => row.label === 'y'));

    const labels = await branches.menuOf('e2e-brn-solo');
    await closeMenu();
    console.log(`      its menu: ${labels.join(', ')}`);
    for (const wanted of ['Checkout', 'Copy Branch Name', 'Show Diff with Working Tree']) {
      assert.ok(labels.some((label) => label.startsWith(wanted)), `${wanted} is not in the menu: ${labels.join(', ')}`);
    }
    assert.ok(!labels.some((label) => /Compare with Local/.test(label)), `Compare with Local is offered: ${labels.join(', ')}`);
  });

  /** @covers REQ-BRN-088 */
  it('E2E-BRN-088: a click chooses a branch and shades it, a second click unchooses it, Ctrl+click adds, Escape clears', async () => {
    const row = async (label) => (await branches.rows()).find((each) => each.label === label);
    const unchosen = await row('e2e-brn-solo');
    assert.ok(unchosen && !unchosen.chosen, 'the control: not chosen');
    await branches.click('e2e-brn-solo');
    let chosen;
    await driver().wait(async () => (chosen = await row('e2e-brn-solo'))?.chosen, TIMEOUT, 'the click did not choose the row');
    console.log(`      chosen: ${JSON.stringify(chosen)}; not: ${JSON.stringify(unchosen)}`);
    assert.notEqual(chosen.background, unchosen.background, 'the chosen row is shaded');
    assert.match(chosen.bar, /inset/, 'with a bar on its left edge');
    assert.ok(Number(chosen.weight) >= 600, `and a bold label: ${chosen.weight}`);
    await branches.click('e2e-brn-solo');
    await driver().wait(async () => !(await row('e2e-brn-solo')).chosen, TIMEOUT, 'a second click did not unchoose it');
    await branches.click('e2e-brn-solo');
    await branches.click('x', { ctrl: true });
    await driver().wait(async () => (await row('e2e-brn-solo')).chosen && (await row('x')).chosen, TIMEOUT, 'Ctrl+click did not add x');
    await branches.press(Key.ESCAPE);
    await driver().wait(async () => (await branches.rows()).every((each) => !each.chosen), TIMEOUT, 'Escape did not unchoose them');
  });

  // As the native tree spins `loading~spin` while a server is asked, the row's icon spins and the view's progress
  // bar runs, so the view never looks stuck. The server is held by an upload-pack that waits for a file to go, so the asking
  // state lasts exactly as long as the test needs.
  /** @covers REQ-BRN-088 */
  it('E2E-BRN-088: while a server is asked its row\'s icon spins and the view\'s progress bar runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-brn-088-'));
    const hold = join(dir, 'hold');
    const pack = join(dir, 'upload-pack.sh');
    writeFileSync(hold, '');
    writeFileSync(pack, `#!/bin/sh\nwhile [ -e '${hold}' ]; do sleep 0.1; done\nexec git-upload-pack "$@"\n`);
    chmodSync(pack, 0o755);
    git('config', 'remote.origin.uploadpack', pack);
    const progress = () => driver().executeScript(`
      const pane = [...document.querySelectorAll('.pane')].find((each) => each.querySelector('.pane-header')?.getAttribute('aria-label')?.startsWith('Branches'));
      const bar = pane?.querySelector('.monaco-progress-container');
      return !!bar && bar.classList.contains('active') && getComputedStyle(bar).display !== 'none';`);
    try {
      await branches.click('Remote');
      let asking = null;
      await driver().wait(async () => (asking = (await branches.rows()).find((each) => each.level >= 2 && /^Asking/.test(each.label))), TIMEOUT)
        .catch(() => { throw new Error('no Asking row under Remote origin'); });
      console.log(`      asking: ${JSON.stringify(asking)}`);
      assert.ok(asking.glyph && asking.glyph !== 'none', `the asking row's icon does not spin: ${JSON.stringify(asking)}`);
      let shown = false;
      await driver().wait(async () => (shown = await progress()), TIMEOUT).catch(() => undefined);
      assert.ok(shown, 'the Branches view shows no progress bar while the server is asked');
      // The control: once the server answers, the row and the bar go.
      rmSync(hold);
      await driver().wait(async () => !(await branches.rows()).some((each) => /^Asking/.test(each.label)), TIMEOUT, 'the server never answered');
      await driver().wait(async () => !(await progress()), TIMEOUT, 'the progress bar stays after the answer');
    } finally {
      if (existsSync(hold)) rmSync(hold);
      try { git('config', '--unset', 'remote.origin.uploadpack'); } catch { /* unset */ }
      await branches.click('Remote').catch(() => undefined);
    }
  });
});

describe('E2E-BRN-083 — the Branches view follows a selection in Repositories or Worktrees', function () {
  this.timeout(120_000);
  let current = '';

  /** The Repositories view's rows (still a native tree): label and index, read from the pane. */
  const REPOSITORIES = `
    const pane = [...document.querySelectorAll('.pane')].find((each) =>
      each.querySelector('.pane-header')?.getAttribute('aria-label')?.startsWith('Repositories'));
    return pane ? [...pane.querySelectorAll('.monaco-list-row')].map((row) => ({ index: row.getAttribute('data-index'), label: row.querySelector('.label-name')?.textContent ?? '' })) : [];`;
  const repositoryRow = (index) => driver().findElement({ xpath:
    `//*[contains(@class,'pane-header') and starts-with(@aria-label,'Repositories')]/ancestor::*[contains(@class,'pane')][1]//*[contains(@class,'monaco-list-row') and @data-index='${index}']` });

  /** Choose the first row of `title`, wait for Branches to list Local with `head` first, then unchoose it again. */
  async function selecting(title, head) {
    let rows = [];
    let picked;
    if (title === 'Repositories') {
      await driver().wait(async () => (await driver().executeScript(REPOSITORIES)).length > 0, TIMEOUT, 'no Repositories rows');
      picked = (await driver().executeScript(REPOSITORIES))[0];
      await (await repositoryRow(picked.index)).click();
    } else {
      await driver().wait(async () => (await worktrees.rows().catch(() => [])).length > 0, TIMEOUT, 'no Worktrees rows');
      picked = (await worktrees.rows())[0];
      await worktrees.click(picked.label);
    }
    try {
      await driver().wait(async () => {
        rows = await branches.rows().catch(() => []);
        const local = rows.findIndex((row) => row.label === 'Local');
        return local >= 0 && rows[local + 1]?.label === head;
      }, TIMEOUT).catch(() => undefined);
      console.log(`      ${title} row ${picked.label} selected; Branches: ${JSON.stringify(rows.map((row) => [row.label, row.description]))}`);
      const local = rows.findIndex((row) => row.label === 'Local');
      assert.ok(local >= 0, `selecting ${picked.label} in ${title} emptied Branches: ${JSON.stringify(rows)}`);
      assert.equal(rows[local + 1]?.label, head, `the checked-out branch, ${head}, first in Local`);
    } finally {
      // Unchosen again: a Ctrl+click in the native tree, a second click on the page.
      if (title === 'Repositories') await driver().actions().keyDown(Key.CONTROL).click(await repositoryRow(picked.index)).keyUp(Key.CONTROL).perform();
      else await worktrees.click(picked.label);
    }
  }

  before(async () => {
    current = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    await ready();
    await openGitPanel();
  });
  after(async () => {
    try { git('checkout', '-q', current); } catch { /* already */ }
    try { git('branch', '-D', 'e2e-151'); } catch { /* gone */ }
  });

  it('lists the repository selected in Repositories', async () => {
    await selecting('Repositories', current);
  });

  it('lists the workspace selected in Worktrees on its own branch, not main', async () => {
    git('checkout', '-qb', 'e2e-151');
    await selecting('Worktrees', 'e2e-151');
  });
});

/**
 * E2E-BRN-088's screenshots, in Dark, Light and High Contrast: one branch chosen; two chosen
 * with the focus on an unchosen row; a worktree chosen with the Log's header naming it (REQ-LOG-135).
 */
describe('E2E-BRN-088 — the chosen rows and the Log\'s header, in three themes', function () {
  this.timeout(300_000);

  before(async () => {
    for (const name of ['e2e-brn-solo', 'e2e-brn/x', 'e2e-brn/y']) try { git('branch', name); } catch { /* there */ }
    await ready();
    await openGitPanel();
  });
  after(async () => {
    await branches.press(Key.ESCAPE).catch(() => undefined);
    for (const name of ['e2e-brn-solo', 'e2e-brn/x', 'e2e-brn/y']) try { git('branch', '-D', name); } catch { /* gone */ }
  });

  /** The Log pane's header description, as VS Code draws it. */
  const logHeader = () => driver().executeScript(`
    const pane = [...document.querySelectorAll('.pane')].find((each) => each.querySelector('.pane-header')?.getAttribute('aria-label')?.startsWith('Log'));
    return pane?.querySelector('.pane-header .description')?.textContent ?? null;`);

  it('shoots one chosen, two chosen with the focus on an unchosen row, and a chosen worktree named in the Log', async () => {
    await driver().wait(async () => (await branches.rows().catch(() => [])).some((row) => row.label === 'e2e-brn-solo'), TIMEOUT, 'no e2e-brn-solo row');
    await branches.click('e2e-brn-solo');
    await driver().wait(async () => (await branches.rows()).find((row) => row.label === 'e2e-brn-solo')?.chosen, TIMEOUT, 'not chosen');
    await themedScreenshots(driver(), 'brn088-one');
    await branches.click('x', { ctrl: true });
    await branches.press(Key.ARROW_DOWN);
    await driver().wait(async () => (await branches.rows()).filter((row) => row.chosen).length === 2, TIMEOUT, 'not two chosen');
    await themedScreenshots(driver(), 'brn088-several');
    await branches.press(Key.ESCAPE);
    await driver().wait(async () => (await worktrees.rows().catch(() => [])).length > 0, TIMEOUT, 'no Worktrees rows');
    const row = (await worktrees.rows())[0];
    // A user's click moves the focus into the page; the dispatched click does not, so focus it first (else Branches
    // keeps the focus and draws its ring, as the first shots did).
    await worktrees.focusTree();
    await worktrees.click(row.label);
    try {
      let header = null;
      await driver().wait(async () => ((header = await logHeader()) ?? '').includes(row.label), TIMEOUT)
        .catch(() => { throw new Error(`the Log's header does not name ${row.label}: ${JSON.stringify(header)}`); });
      console.log(`      the Log's header: ${JSON.stringify(header)}`);
      await themedScreenshots(driver(), 'brn088-worktree');
    } finally {
      await worktrees.click(row.label);
    }
    await driver().wait(async () => !((await logHeader()) ?? '').includes(row.label), TIMEOUT, 'unchosen, the Log still names the worktree');
  });

  // In High Contrast a row both chosen and focused keeps the focus ring (the chosen edge is a
  // shadow, not an outline); the ring is drawn only while the page's window has the focus, so the Branches ring goes
  // when the focus moves to Worktrees (in the Changes page too).
  it('keeps the focus ring on a chosen row in High Contrast, and drops it when the focus leaves the page', async () => {
    const solo = async () => (await branches.rows()).find((each) => each.label === 'e2e-brn-solo');
    await withTheme(driver(), 'Default High Contrast', async () => {
      await branches.click('e2e-brn-solo');
      await branches.focusTree();
      let row = null;
      await driver().wait(async () => (row = await solo())?.chosen && row.focused && row.outline !== 'none', TIMEOUT)
        .catch(() => undefined);
      assert.ok(row?.chosen && row.focused, `e2e-brn-solo is not chosen and focused: ${JSON.stringify(row)}`);
      assert.equal(row.outline, `solid ${row.ring}`, `the chosen, focused row's outline is not the focus ring: ${JSON.stringify(row)}`);
      const shot = resolve('.vscode-test', 'screenshots', 'brn088-chosen-focused-hc.png');
      writeFileSync(shot, await driver().takeScreenshot(), 'base64');
      console.log(`      brn088-chosen-focused screenshot: ${shot}`);
      await worktrees.focusTree();
      await driver().wait(async () => (row = await solo())?.outline === 'none', 5_000).catch(() => undefined);
      assert.ok(row.focused, `the page forgot its focused row: ${JSON.stringify(row)}`);
      assert.equal(row.outline, 'none', `Branches keeps its ring after the focus moved to Worktrees: ${JSON.stringify(row)}`);
      // And to a native view (Repositories), outside every page.
      await branches.focusTree();
      await driver().wait(async () => (row = await solo())?.outline !== 'none', TIMEOUT).catch(() => undefined);
      assert.notEqual(row.outline, 'none', `the ring did not come back on refocus: ${JSON.stringify(row)}`);
      const moved = await driver().executeScript(`
        const pane = [...document.querySelectorAll('.pane')].find((each) => each.querySelector('.pane-header')?.getAttribute('aria-label')?.startsWith('Repositories'));
        const list = pane?.querySelector('.monaco-list');
        list?.focus();
        return !!list && document.activeElement === list;`);
      assert.ok(moved, 'could not focus the Repositories view');
      await driver().wait(async () => (row = await solo())?.outline === 'none', 5_000).catch(() => undefined);
      assert.equal(row.outline, 'none', `Branches keeps its ring after the focus moved to Repositories: ${JSON.stringify(row)}`);
    });
    await branches.press(Key.ESCAPE);
  });
});

