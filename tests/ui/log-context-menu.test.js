/**
 * E2E-LOG-090 — the log's context menus, VS Code's own.
 *
 * @covers REQ-TST-030, REQ-TST-031
 *
 * The third of REQ-TST-030's seven flows. The driver right-clicks inside the Log's webview, and VS Code draws the
 * menu from the `webview/context` contributions over the row's `data-vscode-context`: what the platform does with
 * that is the part no unit or tier 2 test can reach.
 *
 * The distinguishing assertion is REQ-LOG-092's: a ref chip lives *inside* a commit row, so
 * the naive implementation lets the commit menu swallow it and the ref's own actions become
 * unreachable. Right-clicking the two targets must produce two different menus, and this is
 * the only tier that can tell.
 */

const assert = require('node:assert/strict');
const { InputBox, VSBrowser } = require('vscode-extension-tester');
const {
  ready, openLogWebview, leaveWebview, rightClickInWebview, dismiss,
} = require('./support/chrome');
const { openMenuLabels, openMenuSeparators, closeOpenMenu, pickFromOpenMenu } = require('./support/native-menu');

/** @covers REQ-LOG-090 */
describe('E2E-LOG-090 — the log context menus', function () {
  this.timeout(120_000);

  const driver = () => VSBrowser.instance.driver;

  /** Right-click `selector` in the Log and read VS Code's menu, out in the workbench. */
  const menuAfterRightClick = async (selector) => {
    await openLogWebview();
    await rightClickInWebview(selector);
    await leaveWebview();
    return openMenuLabels(`\`${selector}\``);
  };

  before(async () => {
    await ready();
    await openLogWebview();
  });

  after(async () => {
    // The right-clicks selected the first row (HEAD), and the page keeps a selection across reloads
    // (`setState`), so the next suite started with it: E2E-LOG-134's side link stayed whole. Escape clears it (REQ-LOG-110).
    await openLogWebview();
    await driver().executeScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
    await driver().wait(async () => driver().executeScript("return !document.querySelector('.row[aria-selected=\"true\"]');"),
      30_000, 'the selection was not cleared');
    await leaveWebview();
  });

  it('offers the commit actions on the row body, in groups', async () => {
    const labels = await menuAfterRightClick('.row .subject');
    try {
      for (const expected of ['Copy Revision Number', 'Revert Commit', 'New Tag…']) {
        assert.ok(labels.includes(expected), `no \`${expected}\` — the menu shows ${JSON.stringify(labels)}`);
      }
      // REQ-LOG-090's grouping: the matrix is drawn in sections, not as one flat list.
      assert.ok(await openMenuSeparators() > 0, 'the commit menu drew no section separators');
      // REQ-LOG-091 (#160 A): what cannot run is absent. One row is selected, so Compare Versions (two) is hidden.
      assert.ok(!labels.includes('Compare Versions'), 'Compare Versions offered on one commit');
      // VS Code's Cut, Copy and Paste are left out of a row's menu.
      assert.ok(!labels.includes('Paste'), `the browser's items are in the menu: ${JSON.stringify(labels)}`);
    } finally {
      await closeOpenMenu();
    }
  });

  it('offers the ref actions on a ref chip instead, not the commit ones', async () => {
    const labels = await menuAfterRightClick('.row .chip[data-kind]');
    try {
      assert.ok(labels.some((label) => label.startsWith('Checkout')), `no Checkout — the menu shows ${JSON.stringify(labels)}`);
      // REQ-LOG-092, stated as the difference rather than as a list: the chip's menu is
      // this ref's, so the commit-only actions must not be in it.
      for (const commitOnly of ['Copy Revision Number', 'Revert Commit', 'New Tag…']) {
        assert.ok(!labels.includes(commitOnly),
          `the chip menu offered \`${commitOnly}\`, which belongs to the commit`);
      }
    } finally {
      await closeOpenMenu();
    }
  });

  /**
   * REQ-LOG-121: a chip row runs its command on the ref it was opened on. `New Branch…` is the row it uses, because
   * the dialog it opens **names the ref** (`Create Branch from main`), so one assertion proves both halves: the click
   * reached a command, and the command was told which ref. It can be cancelled with Escape.
   */
  it('runs a chip row against the ref it was opened on (REQ-LOG-121)', async () => {
    await openLogWebview();
    // `dataset.name`, not `textContent`: REQ-LOG-003 puts a cue glyph in front of the label.
    const name = await driver().executeScript(
      `return document.querySelector('.row .chip[data-kind]').dataset.name;`);
    assert.ok(name, 'the chip has no name to act on');
    await rightClickInWebview('.row .chip[data-kind]');
    await leaveWebview();
    await pickFromOpenMenu('New Branch…', 'the chip');
    try {
      const input = await InputBox.create(20_000);
      const title = await input.getTitle();
      // The ref, in the title. A refused command opens nothing and this times out; one that ran without its ref
      // reads `New Branch`, the picker REQ-LOG-121 forbids.
      assert.ok(title.includes(name), `the dialog says \`${title}\` and the chip was \`${name}\``);
    } finally {
      await dismiss();
    }
  });
});
