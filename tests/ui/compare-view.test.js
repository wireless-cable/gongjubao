/**
 * E2E-DIF-114 — the Compare view in a real window (DESIGN §11.6).
 *
 * @covers REQ-DIF-114
 *
 * Reached as a user reaches it: a folder's right-click menu in the Changes page, Compare with Branch or Tag…, the
 * ref typed into the quick pick. What only a window shows is asserted here: the view appears under Changes, its
 * rows are a tree with the status letter at the right in the status colour and a deletion struck through, Enter on
 * a file opens the side-by-side tab, and the view reads No comparisons again when its last comparison is closed, the
 * Commit container's other views at the sizes they had.
 *
 * In the main window, before E2E-CMT-084: the view was first shown by a `when`, and when it went VS Code shared the
 * container out evenly, the Message view's body 120 px before and 249 px after. E2E-CMT-084's "starts small" after
 * this suite is the second guard.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, EditorView, Key, SideBarView, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, switchToWebviewWith, leaveWebview, rightClickRowContaining, runCommandByKeyboard, type } = require('./support/chrome');
const { rowIn, PAGE } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
const COMPARE = '#compare[role="tree"]';
const COMPARE_EMPTY = 'body:has(#compare) #empty:not([hidden])';
const MENU = `
  const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
  return roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-label')])
    .map((label) => (label.getAttribute('aria-label') ?? label.textContent ?? '').trim()).filter(Boolean);`;
const PANES = `return [...document.querySelectorAll('.part.sidebar .pane')].map((each) =>
  [each.querySelector('.pane-header')?.textContent.trim(), Math.round(each.querySelector('.pane-body')?.getBoundingClientRect().height ?? 0)]);`;
const empty = async () => {
  await switchToWebviewWith(COMPARE_EMPTY);
  try {
    return await driver().executeScript(`return document.querySelector('${COMPARE_EMPTY}').textContent.trim();`);
  } finally {
    await leaveWebview();
  }
};
const sections = async () => Promise.all((await new SideBarView().getContent().getSections()).map((section) => section.getTitle()));

describe('E2E-DIF-114 — the Compare view', function () {
  this.timeout(180_000);
  let start;
  let panes;

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 'cmpe2e'), { recursive: true });
    for (const name of ['kept.txt', 'gone.txt', 'same.txt']) writeFileSync(join(REPO, 'cmpe2e', name), `${name}\n`);
    git('add', '--', 'cmpe2e');
    git('commit', '-qm', 'compare base');
    git('branch', '-f', 'cmp-e2e');
    writeFileSync(join(REPO, 'cmpe2e', 'kept.txt'), 'kept changed\n');
    rmSync(join(REPO, 'cmpe2e', 'gone.txt'));
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rowIn('Unstaged', 'cmpe2e').catch(() => undefined)) !== undefined, 30_000,
      'the Changes page to draw the cmpe2e folder under Unstaged');
  });

  after(async () => {
    await driver().actions().sendKeys(Key.ESCAPE).perform().catch(() => undefined);
    await leaveWebview();
    await dismissModals('after E2E-DIF-114');
    await runCommandByKeyboard('Close All').catch(() => undefined);
    git('reset', '-q', '--hard', start);
    git('branch', '-D', 'cmp-e2e');
    rmSync(join(REPO, 'cmpe2e'), { recursive: true, force: true });
    await closeEditors();
  });

  it('opens from a folder\'s menu, under Changes, with the folder\'s files as a tree', async () => {
    assert.ok((await sections()).includes('Compare'), `no Compare view before a comparison: ${await sections()}`);
    assert.equal(await empty(), 'No comparisons');
    panes = await driver().executeScript(PANES);
    await switchToWebviewWith(PAGE);
    try {
      await rightClickRowContaining('cmpe2e', `${PAGE} .row`);
    } finally {
      await leaveWebview();
    }
    let menu = [];
    await driver().wait(async () => (menu = await driver().executeScript(MENU)).length > 0, 10_000)
      .catch(() => assert.fail('no menu appeared on a right-click in the Changes page'));
    const at = menu.findIndex((label) => label.startsWith('Compare with Branch or Tag'));
    assert.ok(at >= 0, `Compare with Branch or Tag… in ${JSON.stringify(menu)}`);
    for (let step = 0; step <= at; step += 1) await driver().actions().sendKeys(Key.DOWN).perform();
    await driver().actions().sendKeys(Key.ENTER).perform();
    // The ref picker: typed, as a user does, then Enter on the one row it leaves.
    await driver().wait(async () => (await driver().executeScript(`return !!document.querySelector('.quick-input-widget:not([style*="display: none"]) input');`)), 10_000, 'the ref picker');
    await type('cmp-e2e');
    await driver().wait(async () => (await driver().executeScript(`
      return [...document.querySelectorAll('.quick-input-list .monaco-list-row')].map((row) => row.getAttribute('aria-label') ?? '');`))
      .some((label) => label.startsWith('cmp-e2e')), 10_000, 'the picker to offer cmp-e2e');
    await driver().actions().sendKeys(Key.ENTER).perform();

    await driver().wait(async () => (await sections()).includes('Compare'), 20_000, 'the Compare view to appear');
    const titles = await sections();
    assert.equal(titles.indexOf('Compare'), titles.indexOf('Changes') + 1, `under Changes: ${titles}`);

    await switchToWebviewWith(`${COMPARE} .row`);
    try {
      const drawn = await driver().executeScript(`
        return [...document.querySelectorAll('${COMPARE} .row')].map((row) => {
          const label = row.querySelector('.label');
          const status = row.querySelector('.status');
          return {
            role: row.getAttribute('role'), level: Number(row.getAttribute('aria-level')),
            label: label?.textContent ?? '', description: row.querySelector('.description')?.textContent ?? '',
            letter: status?.textContent ?? null, letterColour: status ? getComputedStyle(status).color : null,
            labelColour: getComputedStyle(label).color, struck: getComputedStyle(label).textDecorationLine,
            letterRight: status ? Math.round(row.getBoundingClientRect().right - status.getBoundingClientRect().right) : null,
            box: !!row.querySelector('.box'), height: row.getBoundingClientRect().height,
          };
        });`);
      console.log(`      the page: ${JSON.stringify(drawn.map((row) => [row.level, row.label, row.description, row.letter, row.struck]))}`);
      assert.deepEqual(drawn.map((row) => [row.level, row.label]), [[1, 'cmp-e2e ↔ Local'], [2, 'cmpe2e'], [3, 'gone.txt'], [3, 'kept.txt']]);
      assert.equal(drawn[0].description, 'cmpe2e · 2 files');
      assert.ok(drawn.every((row) => row.role === 'treeitem' && row.height === 22 && !row.box), 'tree items of 22 px, no boxes');
      const [gone, kept] = [drawn[2], drawn[3]];
      assert.equal(gone.letter, 'D');
      assert.equal(kept.letter, 'M');
      assert.match(gone.struck, /line-through/, 'the deletion is struck through');
      assert.doesNotMatch(kept.struck, /line-through/);
      // The name in its status colour, the letter in the same, and the two statuses apart.
      assert.equal(kept.labelColour, kept.letterColour);
      assert.equal(gone.labelColour, gone.letterColour);
      assert.notEqual(kept.letterColour, gone.letterColour);
      assert.ok(kept.letterRight < 12, `the letter at the right end: ${kept.letterRight} px from it`);
    } finally {
      await leaveWebview();
    }
  });

  it('opens a file\'s side-by-side diff on Enter, and reads No comparisons when Close All closes the last one', async () => {
    await switchToWebviewWith(COMPARE);
    try {
      await driver().executeScript(`document.querySelector('${COMPARE}').focus();`);
      await driver().actions().sendKeys(Key.END).perform();
      const focused = await driver().executeScript(`
        const id = document.querySelector('${COMPARE}').getAttribute('aria-activedescendant');
        return id ? document.getElementById(id)?.querySelector('.label')?.textContent : null;`);
      assert.equal(focused, 'kept.txt', 'End: the last row');
      await driver().actions().sendKeys(Key.ENTER).perform();
    } finally {
      await leaveWebview();
    }
    await driver().wait(async () => (await new EditorView().getOpenEditorTitles()).some((title) => title.includes('kept.txt')), 20_000,
      'kept.txt to open');
    await runCommandByKeyboard('Close All');
    assert.equal(await empty(), 'No comparisons');
    // REQ-CMT-084 through REQ-DIF-114: every pane of the Commit container as it was before the comparison.
    assert.deepEqual(await driver().executeScript(PANES), panes, 'the Commit container re-laid out by a comparison');
  });
});
