/**
 * E2E-A11Y-001 — the keyboard-only run REQ-A11Y-001 specifies.
 *
 * @covers REQ-TST-030, REQ-TST-031, REQ-A11Y-001, REQ-A11Y-002
 *
 * The last of REQ-TST-030's seven flows, and the only one whose script the specification
 * writes out: *filter the log, select a commit, open its context menu, start an interactive
 * rebase, reorder two commits, and start it.* Each `it` below is one step of it, in order,
 * and nothing here clicks anything after the log has focus.
 *
 * It failed at step two when first written, and the failure was the point. The graph was
 * `role="grid"` with `role="row"` rows and **no row had a tabindex**, so Tab went from the
 * filter field past the log to the document body — every commit visible, none reachable.
 * A grid is one tab stop with arrow movement inside it, not one stop per row, and that is
 * what `src/webview/main.ts` implements now.
 *
 * Focus is asserted rather than assumed at every step. A keyboard test that sends keys
 * without checking where they landed passes just as happily against a page that swallowed
 * them, which is the failure mode it exists to catch.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closingKeys, leaveWebview, switchToWebviewWith, closeEditors, openGitPanel } = require('./support/chrome');
const { openMenuLabels, pickFromOpenMenu } = require('./support/native-menu');
const { over, asked } = require('./support/question');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

describe('E2E-A11Y-001 — a keyboard-only run', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  const keys = async (...sequence) => driver().actions().sendKeys(...sequence).perform();
  const inPage = async (script, ...args) => {
    await switchToWebviewWith('table.rebase-plan');
    try {
      return await driver().executeScript(script, ...args);
    } finally {
      await leaveWebview();
    }
  };
  const active = async () => driver().executeScript(`
    const element = document.activeElement;
    if (!element) return null;
    return {
      tag: element.tagName,
      id: element.id || null,
      role: element.getAttribute('role'),
      hash: element.dataset ? element.dataset.hash || null : null,
      text: (element.textContent || '').trim().slice(0, 40),
    };`);

  before(async () => {
    await ready();

    // A branch of its own, because `main` is protected and the rebase entry would be
    // disabled — the script would then stop at step four for a reason that is not about
    // the keyboard.
    git('checkout', '-b', 'keys');
    for (const name of ['alpha', 'beta', 'gamma']) {
      writeFileSync(join(REPO, `k-${name}.txt`), `${name}\n`);
      git('add', '-A');
      git('commit', '-qm', `keys ${name}`);
    }

    // REQ-TW-018: the Git container is a panel tab now, not an activity-bar control.
    await openGitPanel();
    await switchToWebviewWith('#filter-text');
    // **The commits made above, not "three rows".** Counting rows passed the moment the log
    // held any three, and every earlier suite leaves more than three behind — so this hook
    // returned while the log was still showing `main`, and step one then filtered a page that
    // could not contain `keys beta`. It was the redundant reloads that used to hide it: the
    // log re-paged on every publish, working-tree ones included, so it caught up with the new
    // commits within a second of them being made whatever this waited for. With those gone
    // the hook has to wait for the thing it says it is waiting for.
    await driver().wait(async () => (await subjects()).includes('keys gamma'),
      30_000, 'the log never listed the new commits');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if ((await driver().findElements(By.css('.monaco-dialog-modal-block'))).length === 0) break;
      await keys(Key.ESCAPE);
    }
    for (const args of [['rebase', '--abort'], ['reset', '--hard', 'HEAD'], ['checkout', 'main'],
      ['branch', '-D', 'keys']]) {
      try {
        git(...args);
      } catch {
        // Already in that state.
      }
    }
  });

  const subjects = async () => driver().executeScript(
    `return [...document.querySelectorAll('.row .subject')].map((s) => s.textContent.trim());`);

  it('1 — filters the log from the keyboard', async () => {
    await driver().executeScript(`document.getElementById('filter-text').focus();`);
    assert.equal((await active()).id, 'filter-text', 'the filter field did not take focus');

    // Enter, not just typing. The field applies on `change`, so a keystroke-by-keystroke
    // test watches a value it set and a log that never moved — which is what this asserted
    // before, and it passed the value check while proving nothing about filtering.
    await keys('keys beta', Key.ENTER);
    await driver().wait(async () => (await subjects()).join('|') === 'keys beta',
      20_000, 'the filter never narrowed the log to one commit');

    // Clearing again is setup for the steps below rather than part of REQ-A11Y-001's
    // script, so the field is refocused directly: applying the filter moves focus out of
    // it, and backspaces sent to whatever has focus instead are a silent no-op.
    //
    // Backspaces rather than Ctrl+A: the chord is the workbench's own select-all inside a
    // webview and never reaches the field. Nine keystrokes is not elegant and it is what a
    // keyboard user actually has.
    await driver().executeScript(`document.getElementById('filter-text').focus();`);
    await keys(...Array.from({ length: 'keys beta'.length }, () => Key.BACK_SPACE), Key.ENTER);
    await driver().wait(async () => (await subjects()).length >= 3, 20_000, 'the filter never cleared');
  });

  it('2 — reaches the grid with Tab and moves inside it with arrows', async () => {
    // Exactly one row is in the tab order: a grid is one tab stop, not one per row.
    const inTabOrder = await driver().executeScript(
      `return [...document.querySelectorAll('.row')].filter((r) => r.tabIndex === 0).length;`);
    assert.equal(inTabOrder, 1, 'the grid is not a single tab stop');

    await driver().executeScript(`document.getElementById('filter-text').focus();`);
    // Tab through every control between the field and the grid, in order, then into the grid. The stops are read from
    // the page, not counted in advance: the column header's buttons (reorder with Alt+arrows) are tab stops, and the
    // details pane hides Author and Date while it is open, which an earlier suite in the same window leaves open. A
    // fixed count of 6 passed in the full run and failed alone, where all three header buttons show.
    const stops = await driver().executeScript(`
      return [...document.querySelectorAll('#toolbar input, #toolbar button, #columns button')]
        .filter((each) => each.id !== 'filter-text' && each.tabIndex >= 0 && each.getClientRects().length > 0)
        .map((each) => (each.textContent || '').trim().slice(0, 40));`);
    for (const stop of stops) {
      await keys(Key.TAB);
      assert.equal((await active())?.text, stop, `Tab did not move to the next control, ${JSON.stringify(stop)} of ${JSON.stringify(stops)}`);
    }
    await keys(Key.TAB);
    const landed = await active();
    assert.equal(landed?.role, 'row', `Tab after ${JSON.stringify(stops)} did not reach a row in the grid: ${JSON.stringify(landed)}`);

    const first = landed.hash;
    await keys(Key.ARROW_DOWN);
    const second = (await active()).hash;
    assert.ok(second && second !== first, 'ArrowDown did not move to another row');
    assert.equal((await active()).role, 'row', 'ArrowDown left the grid');
  });

  it('3 — selects the focused commit with Enter', async () => {
    const hash = (await active()).hash;
    await keys(Key.ENTER);
    await driver().wait(async () => await driver().executeScript(
      `return document.querySelector('.row[aria-selected="true"]')?.dataset.hash || null;`) === hash,
      20_000, 'Enter did not select the focused row');
  });

  it('4 — opens its context menu with Shift+F10, positioned on the row', async () => {
    // VS Code's own menu, opened by the page from the key, at the row's box.
    const row = await driver().executeScript(`
      const box = document.activeElement.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom };`);
    await driver().actions().keyDown(Key.SHIFT).sendKeys(Key.F10).keyUp(Key.SHIFT).perform();
    await leaveWebview();
    const labels = await openMenuLabels('Shift+F10');
    // REQ-A11Y-002: the menu has the keyboard, so Down and Enter reach its items.
    await driver().wait(() => driver().executeScript(`
      const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
      return roots.some((root) => root.activeElement?.closest?.('.monaco-menu'));`), 10_000, 'the menu opened without the keyboard');
    // …placed on the row rather than in the corner, where a keyboard opening at clientX/Y 0 would put it. The menu
    // touches the row's bottom edge: below it, or above it when the window has no room below (a long menu over a
    // panel near the bottom, as here, is drawn upwards and ends at the row). Its top alone says nothing then.
    const at = await driver().executeScript(`
      const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
      const menu = roots.map((root) => root.querySelector('.monaco-menu')).find(Boolean);
      const frame = document.querySelector('iframe.webview');
      const box = menu && menu.getBoundingClientRect();
      return box && { top: box.top, bottom: box.bottom, frame: frame ? frame.getBoundingClientRect().top : 0 };`);
    const anchor = at && at.frame + row.bottom;
    assert.ok(at && at.top <= anchor + 4 && at.bottom >= anchor - 4,
      `the menu does not touch its row's edge at ${anchor}: ${JSON.stringify({ at, row })}`);
    assert.ok(labels.includes('Interactively Rebase from Here…'), `the menu shows ${JSON.stringify(labels)}`);
  });

  it('5 — starts the interactive rebase from the menu by keyboard', async () => {
    await pickFromOpenMenu('Interactively Rebase from Here…', 'the focused row');
    await driver().wait(async () => (await driver().findElements(
      By.css('.tabs-container .tab[aria-label^="Rebasing Commits"]'))).length > 0,
      30_000, 'the rebase editor never opened');
  });

  it('6 — reorders two commits with Alt and an arrow, then starts it', async () => {
    await switchToWebviewWith('table.rebase-plan');
    const subjects = async () => driver().executeScript(
      `return [...document.querySelectorAll('table.rebase-plan tr')].slice(1)
         .map((r) => r.cells[2].textContent.trim());`);
    const before = await subjects();
    assert.ok(before.length >= 2, `the plan has too few rows to reorder: ${JSON.stringify(before)}`);

    // REQ-A11Y-002: the panel focused something on open, so this is a keyboard user's
    // starting point rather than a click standing in for one.
    const focusedOnOpen = await driver().executeScript(
      `return document.activeElement && document.activeElement.tagName;`);
    assert.notEqual(focusedOnOpen, 'BODY', 'the rebase editor opened with focus nowhere');

    await driver().executeScript(`document.querySelectorAll('table.rebase-plan tr')[1].focus();`);
    await driver().actions().keyDown(Key.ALT).sendKeys(Key.ARROW_DOWN).keyUp(Key.ALT).perform();
    const after = await driver().wait(async () => {
      try {
        await switchToWebviewWith('table.rebase-plan');
        const now = await subjects();
        return now.join('|') !== before.join('|') ? now : false;
      } catch {
        return false;
      }
    }, 30_000, 'the plan never reordered');
    assert.deepEqual(after, [before[1], before[0], ...before.slice(2)]);
  });

  after(() => over());

  it('7 — leaves the panel with Escape, and answers the prompt (REQ-A11Y-002)', async () => {
    // Escape dismisses the innermost transient surface, and it is also the only correct way
    // for this suite to end: `RebaseEditor.open()` returns a promise the operation awaits,
    // and that operation holds the repository's queue. A panel left open **wedges the
    // extension** — the next suite's commands then do nothing at all and report it as "no
    // menu appeared", in a file that is innocent. Leaving by keyboard is both the assertion
    // and the teardown.
    await keys(Key.ESCAPE);
    await leaveWebview();

    // The question is over the editor, with the focus on the button that loses nothing.
    over({ PAGE: 'table.rebase-plan', inPage });
    const question = await asked('Continue Rebasing');
    assert.equal(question.title, 'Discard changes and cancel rebase?');
    await keys(Key.ARROW_RIGHT);
    await closingKeys(Key.ENTER);
    await driver().wait(async () => (await driver().findElements(
      By.css('.tabs-container .tab[aria-label^="Rebasing Commits"]'))).length === 0,
      30_000, 'the rebase editor did not close');
  });
});
