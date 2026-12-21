/**
 * E2E-TW-033 — a filtered view says so: its header tinted, the Log's in the filter type's colour.
 *
 * @covers REQ-TW-033
 *
 * In a rendered window. The Log's toolbar and column header take a tint while it is filtered: with one filter type,
 * that type's colour, which its chip has too; with two types, the filtered colour. The toolbar's name says the filters.
 * The Changes page shows Filter by Conflicted File as a tinted strip above its rows, in words. The shots, in Dark, Light
 * and High Contrast, go to `.vscode-test/screenshots/`.
 */

const assert = require('node:assert/strict');
const { rmSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, switchToWebviewWith, runCommandByKeyboard } = require('./support/chrome');
const { inPage, PAGE } = require('./support/changes-tree');
const { themedScreenshots } = require('./support/blame-columns');

const driver = () => VSBrowser.instance.driver;
const TIMEOUT = 30_000;

/** The Log page's header as drawn, after the page is sent `chips` as the host sends them. */
const READ_LOG = `
  const style = (element) => element && getComputedStyle(element);
  const resolve = (name) => { const probe = document.createElement('span'); probe.style.color = 'var(' + name + ')'; document.body.append(probe);
    const colour = getComputedStyle(probe).color; probe.remove(); return colour; };
  const bar = document.getElementById('toolbar');
  const chip = bar?.querySelector('.filter-chip');
  return {
    filtered: document.body.hasAttribute('data-filtered'),
    tint: document.body.style.getPropertyValue('--ij-filter-tint').trim(),
    toolbar: style(bar)?.backgroundImage ?? null,
    columns: style(document.getElementById('columns'))?.backgroundImage ?? null,
    label: bar?.getAttribute('aria-label') ?? null,
    chipBorder: chip ? style(chip).borderTopColor : null,
    user: resolve('--vscode-gongjubao-logFilterUser'),
  };`;

describe('E2E-TW-033 — a filtered view says so', function () {
  this.timeout(300_000);

  before(async () => {
    await ready();
    await openLogWebview();
    await leaveWebview();
  });

  const sendChips = async (chips) => {
    await switchToWebviewWith('#toolbar');
    try {
      await driver().executeScript(`window.postMessage({ kind: 'filters', chips: ${JSON.stringify(chips)}, empty: false }, '*');`);
      await driver().wait(() => driver().executeScript(`return document.querySelectorAll('#toolbar .filter-chip').length === ${chips.length};`), TIMEOUT, 'the chips were not drawn');
      return await driver().executeScript(READ_LOG);
    } finally {
      await leaveWebview();
    }
  };

  it('tints the Log\'s header in the filter type\'s colour, the filtered colour for two types, and says the filters', async () => {
    const plain = await sendChips([]);
    assert.equal(plain.filtered, false);
    assert.equal(plain.toolbar, 'none', 'unfiltered, the toolbar is not tinted');
    assert.equal(plain.label, 'Log filters. Not filtered');

    const user = await sendChips([{ dimension: 'user', label: 'by robert.meier' }]);
    console.log(`      the Log, filtered by user: ${JSON.stringify(user)}`);
    assert.equal(user.filtered, true);
    assert.equal(user.tint, 'var(--vscode-gongjubao-logFilterUser)');
    assert.notEqual(user.toolbar, 'none', 'the toolbar is tinted');
    assert.notEqual(user.columns, 'none', 'the column header is tinted');
    assert.equal(user.chipBorder, user.user, 'the chip has the user filter\'s colour');
    assert.equal(user.label, 'Log filters. Filtered: by robert.meier');
    await themedScreenshots(driver(), 'tw033-log-user');

    const two = await sendChips([{ dimension: 'user', label: 'by robert.meier' }, { dimension: 'branch', label: 'on main' }]);
    assert.equal(two.tint, 'var(--vscode-gongjubao-filteredView)');
    await themedScreenshots(driver(), 'tw033-log-two');
    await sendChips([]);
  });

  const hidden = resolve('tests/workspaces/scratch/tw033-hidden.txt');
  afterEach(() => rmSync(hidden, { force: true }));

  it('shows Filter by Conflicted File on the Changes page as a tinted strip, in words, and drops it after', async () => {
    // A changed file the filter hides: the empty page says so, not "no changes", and its link clears the filter.
    writeFileSync(hidden, 'changed\n');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await inPage(`return document.querySelectorAll('${PAGE} .row').length;`)) > 0, TIMEOUT, 'the change is not listed');
    const strip = () => inPage(`
      const strip = document.querySelector('.filtered');
      return strip && !strip.hidden ? { text: strip.textContent, background: getComputedStyle(strip).backgroundColor,
        label: document.querySelector('${PAGE}').getAttribute('aria-label') } : null;`);
    await runCommandByKeyboard('GongJuBao: Filter by conflicted file');
    try {
      let seen = null;
      await driver().wait(async () => (seen = await strip()) !== null, TIMEOUT, 'no filter strip on the Changes page');
      console.log(`      the Changes strip: ${JSON.stringify(seen)}`);
      assert.equal(seen.text, 'Filtered: conflicted files only');
      assert.equal(seen.label, 'Changes, Filtered: conflicted files only');
      assert.notEqual(seen.background, 'rgba(0, 0, 0, 0)', 'the strip is tinted');
      const empty = () => inPage(`const empty = document.getElementById('empty');
        return empty && !empty.hidden ? { text: empty.querySelector('p')?.textContent, links: [...empty.querySelectorAll('button')].map((b) => b.textContent) } : null;`);
      let shown = null;
      await driver().wait(async () => (shown = await empty()) !== null, TIMEOUT, 'no empty page under the filter');
      assert.deepEqual(shown, { text: 'No conflicted files. The filter hides 1 changed file.', links: ['Show All Changes'] });
      await themedScreenshots(driver(), 'tw033-changes');
      // The link clears the filter.
      await inPage(`document.querySelector('#empty button').click();`);
    } catch (error) {
      await runCommandByKeyboard('GongJuBao: Filter by conflicted file');
      throw error;
    }
    await driver().wait(async () => (await strip()) === null, TIMEOUT, 'the strip stayed after the filter was off');
  });
});
