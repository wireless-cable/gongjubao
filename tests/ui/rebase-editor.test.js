/**
 * E2E-RWR-040 — the interactive rebase editor, including reorder.
 *
 * @covers REQ-TST-030, REQ-TST-031
 *
 * The fifth of REQ-TST-030's seven flows, and the second surface this tier found blank: the
 * panel's script carried the same uncompiled TypeScript cast as the merge view, so it had
 * never drawn a row. Everything below is therefore new evidence, not a regression pin.
 *
 * REQ-TST-030 names this flow *including drag reorder*, and REQ-RWR-042 requires the same
 * move by keyboard. Both are driven here, and they are driven differently on purpose:
 *
 * - The keyboard path is real input. `Alt` is held and an arrow sent to the focused row,
 *   which is exactly what a user does and what the page listens for.
 * - The drag path **dispatches the events**. WebDriver cannot perform an HTML5
 *   drag-and-drop — the spec's synthesised mouse input does not produce `dragstart` or a
 *   `DataTransfer`, and Selenium documents this — so a test that "drags" with
 *   `actions().dragAndDrop()` silently does nothing and passes. Constructing the events is
 *   the honest alternative: it exercises the page's handlers and the round trip to the
 *   extension, and it does not pretend to exercise the browser's drag implementation.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, By, EditorView, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, leaveWebview, switchToWebviewWith, closeEditors, rightClickInWebview, openLogWebview, rightClickRowContaining } = require('./support/chrome');
const { pickFromOpenMenu } = require('./support/native-menu');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

/** REQ-RWR-040's todo actions, as the editor offers them. */
const ACTIONS = ['Pick', 'Reword', 'Edit', 'Squash', 'Fixup', 'Drop'];

/** Read the plan table out of the panel. */
const READ_PLAN = `
  const table = document.querySelector('table.rebase-plan');
  if (!table) return null;
  const rows = [...table.querySelectorAll('tr')].slice(1);
  return {
    headers: [...table.querySelectorAll('th')].map((th) => th.textContent.trim()),
    rows: rows.map((row) => ({
      actions: [...row.querySelectorAll('option')].map((option) => option.textContent.trim()),
      hash: row.querySelector('.hash') ? row.querySelector('.hash').textContent.trim() : null,
      subject: row.cells[2] ? row.cells[2].textContent.trim() : null,
      draggable: row.getAttribute('draggable'),
      tabindex: row.getAttribute('tabindex'),
    })),
  };`;

/** @covers REQ-RWR-040 */
describe('E2E-RWR-040 — the interactive rebase editor', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  const subjects = async () => {
    const plan = await driver().executeScript(READ_PLAN);
    return plan ? plan.rows.map((row) => row.subject) : null;
  };

  /**
   * Apply `change` and wait for the plan to come back different.
   *
   * Both halves of the wait are needed. A reorder is not applied in the page: it posts to
   * the extension, which re-renders `webview.html` — so the document is *replaced*, the
   * frame reference goes stale, and the poll has to re-enter the webview each time rather
   * than read a document that no longer exists. Until this, the reorder tests failed with
   * `Cannot read properties of null`, which reads like the panel never rendered when in
   * fact it had rendered twice.
   */
  const planAfter = async (change) => {
    const before = await subjects();
    assert.ok(before, 'the plan was not on screen before the change');
    await change();
    return driver().wait(async () => {
      try {
        await switchToWebviewWith('table.rebase-plan');
        const now = await subjects();
        return now && now.join('|') !== before.join('|') ? now : false;
      } catch {
        return false;
      }
    }, 30_000, 'the plan never changed');
  };

  before(async () => {
    await ready();

    // A branch of its own: `main` is protected, so the menu item would be disabled and the
    // suite would be asserting against a menu it cannot use.
    git('checkout', '-b', 'work');
    for (const name of ['one', 'two', 'three']) {
      writeFileSync(join(REPO, `f-${name}.txt`), `${name}\n`);
      git('add', '-A');
      git('commit', '-qm', `work ${name}`);
    }

    // Into the log webview, and open the menu on the second-newest commit so the plan has
    // more than one row to reorder.
    // REQ-TW-018: the Git container is a panel tab now, not an activity-bar control.
    // By content (`openLogWebview`), not the first webview: Branches and Worktrees are webviews in
    // the same panel, listed before the Log, and the first frame was the Branches page.
    await openLogWebview();
    // Found and right-clicked inside one retry, not two steps. Three commits were just
    // written, so the repository watcher re-renders the log underneath us; an element
    // located in one call and clicked in the next goes stale in between, and the failure
    // surfaces as `StaleElementReferenceError` in a hook that looks like it is only reading.
    await driver().wait(async () => (await driver().findElements(By.css('.row'))).length >= 3,
      30_000, 'the log never listed the new commits');
    // The second-newest commit **by name**, so the plan has more than one row to reorder.
    // This used to be `rightClickInWebview('.row .subject', 1)` — the second row in the DOM
    // — which meant the right commit only while the log was a full-height side bar.
    // REQ-TW-018 put it in a panel column and the index stopped agreeing with the subject:
    // the editor opened with one row where two were expected. Dispatched rather than
    // actioned — `support/chrome.js` records why a `contextClick` here delivers nothing.
    await rightClickRowContaining('work two');
    await leaveWebview();
    // VS Code's own menu, which offers the entry only where it can run.
    await pickFromOpenMenu('Interactively Rebase from Here…', 'the `work two` row');

    // Waited on the tab's own label rather than through the editor page object, which
    // reports the panel open only some of the time while a webview is still loading.
    await driver().wait(
      async () => (await driver().findElements(
        By.css('.tabs-container .tab[aria-label^="Rebasing Commits"]'))).length > 0,
      30_000, 'the rebase editor never opened');
    await switchToWebviewWith('table.rebase-plan');
    assert.ok(await driver().executeScript(READ_PLAN),
      'the rebase editor rendered no plan — its script did not run');
    await leaveWebview();
  });

  // Re-entered per test rather than once in `before`. The panel's frame reference does not
  // survive the extension re-rendering `webview.html`, which is what every reorder causes —
  // the symptom is `READ_PLAN` returning null in the *next* test, with nothing in that test
  // at fault.
  beforeEach(async () => {
    await switchToWebviewWith('table.rebase-plan');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    // REQ-RWR-045: closing the panel with an edited plan asks, which is so here only when a case failed between the two
    // moves. A VS Code modal covers the workbench, so an unanswered one fails every later suite with `element click
    // intercepted`. Enter is Discard; Escape is Continue Rebasing, which opens the editor again.
    const dialogs = async () => (await driver().findElements(By.css('.monaco-dialog-box'))).length;
    if (await driver().wait(async () => (await dialogs()) > 0, 2_000).catch(() => false)) {
      await driver().actions().sendKeys(Key.ENTER).perform();
      await driver().wait(async () => (await dialogs()) === 0, 10_000, 'the question to close');
    }
    for (const args of [['rebase', '--abort'], ['reset', '--hard', 'HEAD'], ['checkout', 'main'],
      ['branch', '-D', 'work']]) {
      try {
        git(...args);
      } catch {
        // Already in that state — `rebase --abort` in particular says "no rebase in
        // progress" whenever the plan was never confirmed, which is the normal path here.
      }
    }
  });

  it('draws git\'s todo, one row per commit above the base', async () => {
    const plan = await driver().executeScript(READ_PLAN);
    assert.deepEqual(plan.headers, ['Action', 'Hash', 'Subject']);
    // REQ-RWR-040: "every commit above the selected one", so the menu was opened on the
    // second-newest of three and two rows are expected.
    assert.deepEqual(plan.rows.map((row) => row.subject), ['work two', 'work three']);
    for (const row of plan.rows) {
      assert.deepEqual(row.actions, ACTIONS, `row \`${row.subject}\` offers ${JSON.stringify(row.actions)}`);
      assert.match(row.hash, /^[0-9a-f]{7,}$/);
    }
  });

  it('makes every row both draggable and focusable', async () => {
    const plan = await driver().executeScript(READ_PLAN);
    for (const row of plan.rows) {
      assert.equal(row.draggable, 'true', `\`${row.subject}\` is not draggable`);
      assert.equal(row.tabindex, '0', `\`${row.subject}\` cannot be focused`);
    }
  });

  it('reorders by keyboard, with Alt held (REQ-RWR-042)', async () => {
    const after = await planAfter(async () => {
      await driver().executeScript(
        `document.querySelectorAll('table.rebase-plan tr')[1].focus();`);
      await driver().actions()
        .keyDown(Key.ALT).sendKeys(Key.ARROW_DOWN).keyUp(Key.ALT)
        .perform();
    });
    assert.deepEqual(after, ['work three', 'work two']);
  });

  it('reorders by drag, moving the row back (REQ-RWR-040)', async () => {
    const after = await planAfter(async () => {
      // The events, not an OS drag — see the header for why. `from` is read out of the
      // DataTransfer by the page, exactly as it would be from a real drag.
      await driver().executeScript(`
        const rows = [...document.querySelectorAll('table.rebase-plan tr')].slice(1);
        const transfer = new DataTransfer();
        rows[1].dispatchEvent(new DragEvent('dragstart', { dataTransfer: transfer, bubbles: true }));
        rows[0].dispatchEvent(new DragEvent('dragover', { dataTransfer: transfer, bubbles: true }));
        rows[0].dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true }));`);
    });
    assert.deepEqual(after, ['work two', 'work three']);
  });
});
