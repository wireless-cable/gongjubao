/**
 * A real selection in a CodeMirror column, read as drawn, in four themes.
 *
 * The keys select (focus in the column's content, then Shift+Down twice from its start), and what is
 * read is what a user sees: the selection layer's computed background against the theme's
 * editor.selectionBackground (a probe styled with the same variable), and the selected text's
 * `::selection` colour. The second theme is Dark 2026 with a pale, opaque editor.selectionBackground
 * (#ecdff0) and no selectionForeground, the case the guard is for. A shot of each.
 */

const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { leaveWebview } = require('./chrome');

const SETTINGS = () => join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');

/** [label, theme, kind the webview reports, colour customisations]. */
const SELECTION_THEMES = [
  ['dark', 'Dark 2026', 'vscode-dark', undefined],
  // Pale before light: light's empty guard then shows the guard follows a theme change, not only the load.
  ['pale', 'Dark 2026', 'vscode-dark', { 'editor.selectionBackground': '#ecdff0' }],
  ['light', 'Light 2026', 'vscode-light', undefined],
  ['hc', 'Default High Contrast', 'vscode-high-contrast', undefined],
];

/** arguments[0], arguments[1]: a selector for the page's `.cm-editor`s and which of them. */
const READ_SELECTION = `
  const editor = document.querySelectorAll(arguments[0])[arguments[1]];
  if (!editor) return null;
  const css = (el, pseudo) => getComputedStyle(el, pseudo);
  const root = (name) => css(document.documentElement).getPropertyValue(name).trim();
  const probe = document.createElement('div');
  probe.style.background = 'var(--vscode-editor-selectionBackground)';
  probe.style.color = 'var(--vscode-editor-selectionForeground)';
  document.body.append(probe);
  const want = { background: css(probe).backgroundColor, foreground: css(probe).color, foregroundSet: root('--vscode-editor-selectionForeground') !== '' };
  probe.remove();
  const layer = editor.querySelector('.cm-selectionBackground');
  const line = editor.querySelector('.cm-line');
  return {
    kind: document.body.dataset.vscodeThemeKind ?? '',
    selectionVariable: root('--vscode-editor-selectionBackground'),
    focused: editor.classList.contains('cm-focused'),
    background: layer ? css(layer).backgroundColor : null,
    text: line ? css(line, '::selection').color : null,
    guard: root('--ij-selection-foreground'),
    want,
  };`;

/**
 * For each theme: switch to it, select by keys in the column, read it and shoot it as
 * `.vscode-test/screenshots/<prefix>-<label>.png`. `enter` switches into the page's frame; `editor` is
 * `{ selector, index }`, the column's `.cm-editor`.
 */
async function selectionInThemes({ enter, editor, prefix }) {
  const driver = VSBrowser.instance.driver;
  const original = readFileSync(SETTINGS(), 'utf8');
  const out = resolve('.vscode-test', 'screenshots');
  mkdirSync(out, { recursive: true });
  const seen = {};
  try {
    for (const [label, theme, kind, colours] of SELECTION_THEMES) {
      const next = { ...JSON.parse(original), 'workbench.colorTheme': theme };
      if (colours) next['workbench.colorCustomizations'] = colours;
      writeFileSync(SETTINGS(), JSON.stringify(next, null, 2));
      await leaveWebview();
      await enter();
      await driver.wait(async () => {
        const now = await driver.executeScript(READ_SELECTION, editor.selector, editor.index);
        return now && now.kind === kind && (!colours || now.selectionVariable.toLowerCase() === '#ecdff0');
      }, 30_000, `the page did not turn ${label}`);
      await driver.executeScript("document.querySelectorAll(arguments[0])[arguments[1]].querySelector('.cm-content').focus();", editor.selector, editor.index);
      await driver.actions().keyDown(Key.CONTROL).sendKeys(Key.HOME).keyUp(Key.CONTROL)
        .keyDown(Key.SHIFT).sendKeys(Key.DOWN, Key.DOWN).keyUp(Key.SHIFT).perform();
      seen[label] = await driver.wait(async () => {
        const now = await driver.executeScript(READ_SELECTION, editor.selector, editor.index);
        return now && now.focused && now.background ? now : null;
      }, 10_000, `no drawn selection in ${label}`);
      console.log(`${prefix} ${label}: ${JSON.stringify(seen[label])}`);
      writeFileSync(join(out, `${prefix}-${label}.png`), await driver.takeScreenshot(), 'base64');
    }
  } finally {
    await leaveWebview();
    writeFileSync(SETTINGS(), original);
    await driver.sleep(1_500);
    await enter();
  }
  return seen;
}

/** The assertions both views share, per theme. */
function assertSelection(assert, seen) {
  for (const [label, each] of Object.entries(seen)) {
    assert.notEqual(each.background, 'rgb(215, 212, 240)', `${label}: CodeMirror's light default (#d7d4f0) behind the selection`);
    assert.equal(each.background, each.want.background, `${label}: the selection is not the theme's editor.selectionBackground`);
  }
  assert.ok(seen.hc.want.foregroundSet, 'the control: high contrast sets editor.selectionForeground');
  assert.equal(seen.hc.text, seen.hc.want.foreground, 'high contrast: the selected text is not the theme\'s selectionForeground');
  assert.equal(seen.dark.guard, '', 'Dark 2026: the guard set a selected-text colour where the theme reads');
  assert.equal(seen.pale.guard, '#000000', 'a pale opaque selection: the guard did not choose black');
  assert.equal(seen.pale.text, 'rgb(0, 0, 0)', 'a pale opaque selection: the selected text is not black');
  assert.equal(seen.light.guard, '', 'Light 2026 after the pale theme: the guard kept the pale theme\'s black');
}

module.exports = { selectionInThemes, assertSelection };
