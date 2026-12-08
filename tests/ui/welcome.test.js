/**
 * E2E-SET-020 — the welcome page's groups and rows stack, one under another.
 *
 * @covers REQ-SET-020
 *
 * Every row of the page was drawn at the same place — the page links the Log's
 * `webview.css`, whose `.row` is `position: absolute` for the Log's virtual rows, and the
 * welcome page used the class name `row` too. Tier 2 cannot see layout; this reads each row's
 * and each group's box in the real webview and requires that no two overlap, with the page laid
 * out at a 1120 px width.
 */

const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, leaveWebview, switchToWebviewWith, closeEditors, runCommandByKeyboard } = require('./support/chrome');

/** Every row and every group of the page, as boxes. */
const READ_BOXES = `
  const box = (element) => { const r = element.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, text: element.textContent.trim().slice(0, 60) }; };
  // A setting is a .s row, a shortcut a .w-row (a row's own boxes, its list items, are inside it).
  const rows = [...document.querySelectorAll('#groups .s, #groups .w-row')].map(box);
  const groups = [...document.querySelectorAll('#groups section')].map(box);
  return { rows, groups, scrollable: document.scrollingElement.scrollHeight >= document.scrollingElement.clientHeight };`;

const overlapping = (boxes) => {
  const found = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const vertical = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const horizontal = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      if (vertical > 1 && horizontal > 1) found.push(`"${a.text}" / "${b.text}"`);
    }
  }
  return found;
};

/** @covers REQ-SET-020 */
describe('E2E-SET-020 — the welcome page stacks its groups and rows', function () {
  this.timeout(120_000);
  const driver = () => VSBrowser.instance.driver;

  before(async () => {
    await ready();
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
  });

  it('draws no row or group over another', async () => {
    await runCommandByKeyboard('GongJuBao: Open Settings');
    // `#groups`, not a w-* class: the control is the page before the fix, which had no w-* class.
    await switchToWebviewWith('#groups');
    // A 1 120 px width, set on the page: Electron's driver cannot size the
    // window ('Browser.getWindowForTarget' is not implemented), and the page lays out the same at
    // that width whatever the panel around it.
    await driver().executeScript("document.documentElement.style.width = '1120px';");
    const boxes = await driver().executeScript(READ_BOXES);
    // The control that the reading found the page: four settings, the conflicts and the two offered keys.
    assert.ok(boxes.rows.length >= 6, `only ${boxes.rows.length} row(s) read`);
    assert.ok(boxes.groups.length >= 3, `only ${boxes.groups.length} group(s) read`);
    assert.deepEqual(overlapping(boxes.groups), [], 'groups drawn over each other');
    assert.deepEqual(overlapping(boxes.rows), [], 'rows drawn over each other');
    // Groups in order, each below the one before.
    for (let index = 1; index < boxes.groups.length; index++) {
      assert.ok(boxes.groups[index].top >= boxes.groups[index - 1].bottom - 1, `group ${index} starts above the end of group ${index - 1}`);
    }
    // For the eye: the page at that width.
    const out = resolve('.vscode-test', 'screenshots');
    mkdirSync(out, { recursive: true });
    await leaveWebview();
    writeFileSync(join(out, 'e2e-set-020-welcome.png'), await driver().takeScreenshot(), 'base64');
  });
});

/** @covers REQ-SET-042 */
describe('E2E-SET-042 — Start here at the top, and the box "Open this page after updates"', function () {
  this.timeout(120_000);
  const driver = () => VSBrowser.instance.driver;
  const READ = `
    const box = document.getElementById('open-on-update');
    const first = document.querySelector('#groups').firstElementChild;
    const setting = document.querySelector('#groups section select, #groups section input');
    return { checked: box?.checked ?? null, label: document.querySelector('label[for=open-on-update]')?.textContent ?? null,
      inBanner: !!box?.closest('.w-banner'), first: first?.querySelector('h2')?.textContent ?? null,
      firstAbove: first && setting ? first.querySelector('h2').getBoundingClientRect().bottom <= setting.getBoundingClientRect().top : false };`;
  const open = async () => {
    await runCommandByKeyboard('GongJuBao: Open Settings');
    await switchToWebviewWith('#open-on-update');
    return driver().executeScript(READ);
  };

  after(async () => {
    await leaveWebview();
    await closeEditors();
  });

  it('heads the settings with Start here, and keeps the box as clicked when the page opens again', async () => {
    let seen = await open();
    console.log(`E2E-SET-042 opened: ${JSON.stringify(seen)}`);
    assert.equal(seen.first, 'Start here', 'Start here is not the first heading of the settings');
    assert.ok(seen.firstAbove, 'Start here is not above the settings');
    assert.equal(seen.label, 'Open this page after updates');
    assert.ok(seen.inBanner, 'the box is not in the banner');
    assert.equal(seen.checked, true, 'the box is not ticked by default');
    await (await driver().findElement({ css: '#open-on-update' })).click();
    await leaveWebview();
    await closeEditors();
    seen = await open();
    assert.equal(seen.checked, false, 'the untick was not kept');
    // Back as found, for the suites after this one.
    await (await driver().findElement({ css: '#open-on-update' })).click();
    await leaveWebview();
    await closeEditors();
    seen = await open();
    assert.equal(seen.checked, true, 'ticked again, the box did not stay ticked');
  });
});
