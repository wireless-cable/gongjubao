/**
 * E2E-A11Y-012 — the Log's selected row is shown in every theme, with the focus and without.
 *
 * @covers REQ-A11Y-005, REQ-LOG-003
 *
 * The only selection rule painted `list.activeSelectionBackground`, which VS Code leaves undefined in
 * both high-contrast themes, so there the selected row looked like every other row; and `.row.on-head`
 * came after it with the same specificity, so a selected HEAD row showed the head background instead.
 * What is read here is the computed style of the selected HEAD row, compared with what the theme's own
 * tokens resolve to in the same page: a background in Dark Modern (active with the focus in the grid,
 * inactive with it in the filter field), an inset 1 px outline in the high-contrast themes (solid
 * `list.focusOutline`, dotted `contrastActiveBorder`). The theme is set in the window's user settings
 * file, which VS Code applies without a reload, and put back afterwards. With `E2E_SHOTS` naming a
 * folder, each state is also saved as a screenshot.
 */

const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview } = require('./support/chrome');

const THEMES = [
  ['dark', 'Default Dark Modern', 'vscode-dark'],
  ['hc', 'Default High Contrast', 'vscode-high-contrast'],
  ['hclight', 'Default High Contrast Light', 'vscode-high-contrast-light'],
];

/** The selected HEAD row's look and the tokens it should match, as computed colours; `arguments[0]` is where the focus goes. */
const READ = `
  const where = arguments[0];
  const row = document.querySelector('.row.on-head');
  if (!row) return { missing: true };
  if (row.getAttribute('aria-selected') !== 'true') row.click();
  (where === 'grid' ? row : document.querySelector('#toolbar input')).focus();
  const probe = document.createElement('div');
  document.body.append(probe);
  const token = (name) => {
    probe.style.color = '';
    probe.style.color = 'var(--vscode-' + name + ')';
    return getComputedStyle(document.body).getPropertyValue('--vscode-' + name).trim() ? getComputedStyle(probe).color : null;
  };
  const tokens = Object.fromEntries(['list-activeSelectionBackground', 'list-inactiveSelectionBackground', 'list-focusOutline',
    'contrastActiveBorder', 'editor-lineHighlightBackground'].map((name) => [name, token(name)]));
  probe.remove();
  const style = getComputedStyle(row);
  return {
    kind: document.body.dataset.vscodeThemeKind,
    selected: row.getAttribute('aria-selected'),
    focusInGrid: document.getElementById('scroller').matches(':focus-within'),
    background: style.backgroundColor,
    outline: [style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset].join(' '),
    height: row.getBoundingClientRect().height,
    tokens,
  };`;

describe('E2E-A11Y-012 — the Log shows its selected row in every theme', function () {
  this.timeout(300_000);

  const driver = () => VSBrowser.instance.driver;
  const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
  let original;
  const seen = {};

  before(async () => {
    await ready();
    original = readFileSync(settings, 'utf8');
    const shots = process.env.E2E_SHOTS;
    if (shots) mkdirSync(shots, { recursive: true });
    try {
      for (const [label, theme, kind] of THEMES) {
        await leaveWebview();
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await openLogWebview();
        await driver().wait(async () => (await driver().executeScript('return document.body.dataset.vscodeThemeKind;')) === kind,
          30_000, `the Log never took the theme ${theme}`);
        await driver().sleep(500);
        for (const where of ['grid', 'filter']) {
          seen[`${label}-${where}`] = await driver().executeScript(READ, where);
          if (shots) {
            await leaveWebview();
            writeFileSync(join(shots, `E2E-A11Y-012-${label}-${where}.png`), await driver().takeScreenshot(), 'base64');
            await openLogWebview();
          }
        }
      }
    } finally {
      await leaveWebview();
      writeFileSync(settings, original);
      await driver().sleep(1500);
    }
  });

  it('reads a selected HEAD row in each state, the focus where it was put', () => {
    for (const [key, state] of Object.entries(seen)) {
      assert.ok(!state.missing, `${key}: no row of the current branch in the Log`);
      assert.equal(state.selected, 'true', `${key}: the row is not selected`);
      assert.equal(state.focusInGrid, key.endsWith('-grid'), `${key}: the focus is not where the test put it: ${JSON.stringify(state)}`);
    }
  });

  it('in Dark Modern, the active selection background with the focus and the inactive one without, over the head background', () => {
    const grid = seen['dark-grid'];
    const filter = seen['dark-filter'];
    assert.equal(grid.background, grid.tokens['list-activeSelectionBackground'], `with the focus: ${JSON.stringify(grid)}`);
    assert.equal(filter.background, filter.tokens['list-inactiveSelectionBackground'], `without the focus: ${JSON.stringify(filter)}`);
    assert.notEqual(filter.background, filter.tokens['editor-lineHighlightBackground'], 'the head background covers the selection');
    // The focused row is outlined as VS Code's lists outline it, not by Chromium's `auto` focus ring (design review nit).
    assert.equal(grid.outline, `solid 1px ${grid.tokens['list-focusOutline']} -1px`, `the focused row's outline: ${JSON.stringify(grid)}`);
    assert.ok(!filter.outline.startsWith('solid') && !filter.outline.startsWith('auto'), `the unfocused row has no outline: ${filter.outline}`);
  });

  for (const label of ['hc', 'hclight']) {
    it(`in ${label === 'hc' ? 'Dark High Contrast' : 'Light High Contrast'}, an inset 1 px outline: solid focusOutline with the focus, dotted contrastActiveBorder without`, () => {
      const grid = seen[`${label}-grid`];
      const filter = seen[`${label}-filter`];
      assert.ok(grid.tokens['list-focusOutline'] && filter.tokens.contrastActiveBorder, `the theme defines the tokens: ${JSON.stringify(grid.tokens)}`);
      assert.equal(grid.outline, `solid 1px ${grid.tokens['list-focusOutline']} -1px`, `with the focus: ${JSON.stringify(grid)}`);
      assert.equal(filter.outline, `dotted 1px ${filter.tokens.contrastActiveBorder} -1px`, `without the focus: ${JSON.stringify(filter)}`);
      assert.equal(grid.height, seen['dark-grid'].height, 'the outline changed the row height');
    });
  }
});
