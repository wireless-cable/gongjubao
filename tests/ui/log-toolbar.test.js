const assert = require('node:assert/strict');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, switchToWebviewWith, runCommandByKeyboard, closeEditors } = require('./support/chrome');

/**
 * E2E-LOG-113 — the graph never covers a control.
 *
 * @covers REQ-LOG-113
 *
 * The filter input (placeholder `Text or hash`) must be reachable and not painted over by the graph.
 * Without the fix it was in normal flow under a `#scroller` positioned
 * `absolute; inset: 0`, so the log was painted over it — visible, and clickable nowhere.
 *
 * Asserted as a **hit test**, not as pixel geometry. `elementFromPoint` at the control's own
 * centre answers the only question that matters — if the user clicks here, what receives it —
 * and it keeps working when the toolbar wraps, the panel resizes or the font changes, none of
 * which a pinned width survives.
 */
describe('E2E-LOG-113 — no control is under the graph', function () {
  this.timeout(120_000);

  before(async () => {
    await ready();
    await openLogWebview();
  });

  after(async () => {
    await leaveWebview();
  });

  it('lets a click at the filter input reach the filter input', async () => {
    const hit = await VSBrowser.instance.driver.executeScript(`
      const input = document.getElementById('filter-text');
      if (!input) return { found: false };
      const box = input.getBoundingClientRect();
      const at = document.elementFromPoint(
        Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2));
      return {
        found: true,
        size: { width: Math.round(box.width), height: Math.round(box.height) },
        hitId: at ? at.id : null,
        hitTag: at ? at.tagName : null,
        reaches: at === input,
      };`);

    assert.ok(hit.found, 'the log drew no filter input at all');
    // The control on the control: a zero-sized element passes a hit test against nothing.
    assert.ok(hit.size.width > 0 && hit.size.height > 0,
      `the filter input has no area: ${JSON.stringify(hit.size)}`);
    assert.ok(hit.reaches,
      `a click at the filter input's centre lands on <${hit.hitTag} id="${hit.hitId}">`);
  });

  it('leaves every focusable control in the toolbar reachable, not just the input', async () => {
    // The input is the one that was reported; the toggles beside it share its row and its
    // fate, so pinning only the input would leave the same defect one element away.
    const blocked = await VSBrowser.instance.driver.executeScript(`
      const bar = document.getElementById('toolbar');
      if (!bar) return null;
      return [...bar.querySelectorAll('input, button')].filter((el) => {
        const box = el.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return true;
        const at = document.elementFromPoint(
          Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2));
        return at !== el && !el.contains(at);
      }).map((el) => el.id || el.textContent.trim());`);

    assert.notEqual(blocked, null, 'the log drew no toolbar');
    assert.deepEqual(blocked, [], `these toolbar controls cannot be clicked: ${JSON.stringify(blocked)}`);
  });

  it('keeps Ctrl+A in a Log tab\'s filter field: no Select All from VS Code after it, over what was typed', async () => {
    // E2E-DIF-110's race: VS Code ran Select All in an editor tab's page a round trip after an unstopped
    // Ctrl+A. The Log opens as a tab too; the panel's Log is marked so the tab's field is the one found.
    const driver = VSBrowser.instance.driver;
    await driver.executeScript(`document.body.dataset.e2ePanel = '1';`);
    await leaveWebview();
    await runCommandByKeyboard('GongJuBao: Open Another Log Tab');
    const FIELD = 'body:not([data-e2e-panel]) #filter-text';
    try {
      await switchToWebviewWith(FIELD);
      await driver.executeScript(`const run = document.execCommand.bind(document); window.selectAlls = 0;
        document.execCommand = (command, ...rest) => { if (command === 'selectAll') window.selectAlls += 1; return run(command, ...rest); };
        window.answers = -1;
        window.addEventListener('message', () => { if (window.answers >= 0) window.answers += 1; });`);
      await driver.findElement({ css: '#filter-text' }).click();
      const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
      const typed = 'zz-no-commit-says-this';
      await driver.actions().keyDown(ctrl).sendKeys('a').keyUp(ctrl).sendKeys(typed).perform();
      // Enter applies the filter (on `change`) and the host answers: a round trip after the keys, so a Select All sent
      // for the Ctrl+A has arrived by the time the answer has.
      await driver.executeScript('window.answers = 0;');
      await driver.actions().sendKeys(Key.ENTER).perform();
      await driver.wait(() => driver.executeScript('return window.answers > 0;'), 30_000, 'the host never answered the filter');
      assert.equal(await driver.executeScript(`return document.getElementById('filter-text').value;`), typed);
      assert.equal(await driver.executeScript('return window.selectAlls'), 0, 'VS Code ran Select All after Ctrl+A in the filter field');
      await driver.actions().keyDown(ctrl).sendKeys('a').keyUp(ctrl).sendKeys(Key.BACK_SPACE, Key.ENTER).perform();
    } finally {
      await leaveWebview();
      await closeEditors();
      await openLogWebview();
    }
  });
});
