/**
 * E2E-DIF-055 — each comparison view opens at its first change, not at line 1.
 *
 * @covers REQ-DIF-055
 *
 * One file of 400 lines, changed at line 300 only, opened in the two-column view (Show Diff),
 * the three-column view (Compare HEAD, Staged and Local Version) and the merge view (a conflict
 * at line 300, through VS Code's Resolve in Merge Editor). Each time, every column must show its
 * changed line inside its scrolled area without anyone scrolling. Line 300 is far below the
 * first screen, so a view that opens at the top fails (the control: on 5c7bb6d all three did).
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { ActivityBar, By, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);
/** 400 lines; line 300 reads the first argument. */
const text = (at300, at380 = 'line 380') => Array.from({ length: 400 },
  (_, index) => (index === 299 ? at300 : index === 379 ? at380 : `line ${index + 1}`)).join('\n') + '\n';
const driver = () => VSBrowser.instance.driver;

/**
 * Each column's lines matching `pattern` that are drawn inside that column's scrolled area,
 * read in the page. `columns` and `scroller` are selectors relative to the page and a column.
 */
const SHOWN = `
  const [columns, scroller, line, pattern] = arguments;
  return [...document.querySelectorAll(columns)].map((column) => {
    const box = column.querySelector(scroller).getBoundingClientRect();
    return [...column.querySelectorAll(line)]
      .filter((each) => new RegExp(pattern).test(each.textContent))
      .filter((each) => { const r = each.getBoundingClientRect(); return r.top >= box.top && r.bottom <= box.bottom; })
      .map((each) => each.textContent);
  });`;

async function waitShown(columns, scroller, line, pattern, count) {
  let seen = [];
  await driver().wait(async () => {
    seen = await driver().executeScript(SHOWN, columns, scroller, line, pattern);
    return seen.length === count && seen.every((each) => each.length > 0);
  }, TIMEOUT, 'the change at line 300 to be in view in every column').catch((error) => {
    throw new Error(`${error.message}; in view per column: ${JSON.stringify(seen)}`);
  });
  return seen;
}

describe('E2E-DIF-055 — every view opens at its first change', function () {
  this.timeout(180_000);

  describe('the two-column view', function () {
    const FILE = 'first-change-side-by-side.txt';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text('line 300'));
      git('add', FILE);
      commit('first change: two columns');
      writeFileSync(join(SCRATCH, FILE), text('CHANGED 300'));
      await ready();
      await closeEditors();
      await openInEditor(FILE, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .cm-editor');
    });
    after(async () => {
      await leaveWebview();
      await closeEditors();
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('first change: two columns done'); } catch { /* nothing */ }
    });

    it('shows line 300 in both columns, with the caret on it', async () => {
      const seen = await waitShown('#side-by-side .side-by-side-column', '.cm-scroller', '.cm-line', '^(line|CHANGED) 300$', 2);
      assert.deepEqual(seen, [['line 300'], ['CHANGED 300']]);
      const caret = await driver().executeScript(
        "return document.querySelectorAll('#side-by-side .side-by-side-column')[1].querySelector('.cm-activeLine')?.textContent ?? null;");
      assert.equal(caret, 'CHANGED 300', 'the caret is on the first change');
    });
  });

  describe('the three-column view', function () {
    const FILE = 'first-change-three.txt';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text('line 300'));
      git('add', FILE);
      commit('first change: three columns');
      writeFileSync(join(SCRATCH, FILE), text('STAGED 300'));
      git('add', FILE);
      writeFileSync(join(SCRATCH, FILE), text('LOCAL 300'));
      await ready();
      await closeEditors();
      await fromChangesRow(FILE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
      await switchToWebviewWith('#three-way .tw-pane');
    });
    after(async () => {
      await leaveWebview();
      await closeEditors();
      try { git('reset', '-q', '--', FILE); } catch { /* not staged */ }
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('first change: three columns done'); } catch { /* nothing */ }
    });

    it('shows line 300 in all three columns', async () => {
      const seen = await waitShown('#three-way .tw-pane', '.tw-scroll', '.tw-line', '(line|STAGED|LOCAL) 300$', 3);
      assert.deepEqual(seen.map((each) => each.length), [1, 1, 1], JSON.stringify(seen));
    });
  });

  describe('the merge view', function () {
    const FILE = 'first-change-merge.txt';
    const BRANCH = 'first-change-theirs';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text('line 300'));
      git('add', FILE);
      commit('first change: base');
      git('checkout', '-q', '-B', BRANCH);
      writeFileSync(join(SCRATCH, FILE), text('THEIRS 300', 'THEIRS 380'));
      commit('first change: theirs');
      git('checkout', '-q', '-');
      writeFileSync(join(SCRATCH, FILE), text('OURS 300', 'OURS 380'));
      commit('first change: ours');
      try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
      assert.match(git('status', '--porcelain', '--', FILE), /^UU /, 'the control: the file is conflicted');
      await ready();
      await closeEditors();
      await openInEditor(FILE, TIMEOUT);
      const resolve = By.xpath("//*[normalize-space(text())='Resolve in Merge Editor']");
      await driver().wait(() => driver().findElement(resolve).then((button) => button.click()).then(() => true, () => false), TIMEOUT,
        'Resolve in Merge Editor to take a click');
      await switchToWebviewWith('#merge .mg-box');
    });
    after(async () => {
      await leaveWebview();
      // Closing the merge view unsaved asks REQ-CNF-017's question; Exit is the answer here.
      await closeEditors().catch(() => undefined);
      for (const button of await driver().findElements(By.xpath("//div[contains(@class,'monaco-dialog-box')]//a[normalize-space()='Exit']"))) {
        await button.click().catch(() => undefined);
      }
      try { git('merge', '--abort'); } catch { /* none */ }
      try { git('branch', '-D', BRANCH); } catch { /* none */ }
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('first change: merge done'); } catch { /* nothing */ }
    });

    it('shows the first conflict in every column: its CONFLICT box between the two sides', async () => {
      const seen = await waitShown('#merge .side-by-side-column[role=region]:not(.mg-hidden)', '.cm-scroller', '.cm-line, .mg-box',
        '^(OURS 300|THEIRS 300|CONFLICT)', 3);
      // The current branch (ours) on the left, incoming on the right (REQ-CNF-040); the box in the middle.
      assert.deepEqual(seen[0], ['OURS 300'], JSON.stringify(seen));
      assert.deepEqual(seen[2], ['THEIRS 300'], JSON.stringify(seen));
      assert.match(seen[1][0] ?? '', /^CONFLICT/, JSON.stringify(seen));
    });

    it('keeps where the user scrolled when a conflict is decided', async () => {
      // REQ-DIF-055's acceptance (D, 6d78441): scrolling away, then acting on a block, does not
      // send the view back.
      const SCROLLS = "return [...document.querySelectorAll('#merge .side-by-side-column:not(.mg-hidden) .cm-scroller')].map((each) => Math.round(each.scrollTop));";
      await driver().executeScript(
        // A little: a take arrow is drawn only for a conflict in view, and the window is small.
        "document.querySelector('#merge .side-by-side-column:nth-child(3) .cm-scroller').scrollTop += 40;");
      let before = [];
      await driver().wait(async () => {
        const now = await driver().executeScript(SCROLLS);
        const settled = JSON.stringify(now) === JSON.stringify(before);
        before = now;
        return settled;
      }, TIMEOUT, 'the columns to settle after the scroll');
      const clicked = await driver().executeScript(`
        const button = [...document.querySelectorAll('.side-by-side-arrow')].find((each) => each.title.startsWith('Accept Yours'));
        if (!button) return false;
        button.click();
        return true;`);
      assert.ok(clicked, 'no take arrow on a conflict in view');
      await driver().wait(async () => driver().executeScript(
        "return [...document.querySelectorAll('.mg-box-state')].some((each) => each.textContent.includes('taken'));"),
      TIMEOUT, 'the take to show in its box');
      let after = [];
      await driver().wait(async () => {
        after = await driver().executeScript(SCROLLS);
        return after.length === before.length && after.every((top, index) => Math.abs(top - before[index]) <= 2);
      }, 10_000, 'each pane back where it was scrolled').catch((error) => {
        throw new Error(`${error.message}; scrollTop before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`);
      });
      assert.ok(before.every((top) => top > 240), `the control: the columns were scrolled well away from the top: ${JSON.stringify(before)}`);
    });
  });
});
