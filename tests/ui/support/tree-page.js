/**
 * The Branches and Worktrees views as the user sees them since: pages on the tree page the Changes view
 * uses, their rows read from the page's DOM and clicked there (the Changes view has its own, `changes-tree.js`).
 *
 * Every helper enters the page's frame and leaves it again before it returns, so a caller is always in the
 * workbench. Clicks are the element's own `click()`, which reaches inside the nested webview frames where pointer
 * actions do not (`rightClickInWebview` in chrome.js has the measurements).
 */

const { Key, VSBrowser } = require('vscode-extension-tester');
const { switchToWebviewWith, leaveWebview, rightClickRowContaining } = require('./chrome');

const driver = () => VSBrowser.instance.driver;

/** The page whose tree has the element id `id` (`branches`, `worktrees`). */
function treePage(id) {
  const PAGE = `#${id}[role="tree"]`;

  async function inPage(script, ...args) {
    await switchToWebviewWith(PAGE);
    try {
      return await driver().executeScript(script, ...args);
    } finally {
      await leaveWebview();
    }
  }

  /**
   * The rows in order: label, description, accessible name, level, chosen, focused, the chosen shade and the ring as
   * drawn, and the theme's list.focusOutline resolved to the same notation (\`ring\`).
   */
  const rows = () => inPage(`
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.color = 'var(--vscode-list-focusOutline)';
    const ring = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll('${PAGE} .row')].map((row, index) => {
      const style = getComputedStyle(row);
      return {
        focused: row.classList.contains('focused'),
        glyph: row.querySelector('.glyph') ? getComputedStyle(row.querySelector('.glyph')).animationName : null,
        outline: style.outlineStyle === 'none' || style.outlineWidth === '0px' ? 'none' : \`\${style.outlineStyle} \${style.outlineColor}\`,
        ring,
        index,
        label: row.querySelector('.label')?.textContent ?? '',
        description: row.querySelector('.description')?.textContent ?? '',
        name: row.getAttribute('aria-label') ?? '',
        level: Number(row.getAttribute('aria-level')),
        chosen: row.getAttribute('aria-selected') === 'true',
        background: style.backgroundColor,
        bar: style.boxShadow,
        weight: getComputedStyle(row.querySelector('.label')).fontWeight,
      };
    });`);

  /** Click the first row labelled `label` (with Ctrl when `ctrl`); fails when there is none. */
  async function click(label, { ctrl = false } = {}) {
    const clicked = await inPage(`
      const row = [...document.querySelectorAll('${PAGE} .row')].find((each) => each.querySelector('.label')?.textContent === arguments[0]);
      if (!row) return false;
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: arguments[1] }));
      return true;`, label, ctrl);
    if (!clicked) throw new Error(`no ${id} row labelled ${JSON.stringify(label)}: ${JSON.stringify((await rows()).map((row) => row.label))}`);
  }

  /** Focus the page's tree, as a click into it does, the focus leaving whatever page or view had it. */
  const focusTree = () => inPage(`document.querySelector('${PAGE}').focus();`);

  /** A key on the page's tree, focused first (Escape, Space, Enter). */
  async function press(key) {
    await switchToWebviewWith(PAGE);
    try {
      await driver().executeScript(`document.querySelector('${PAGE}').focus();`);
      await driver().actions().sendKeys(key).perform();
    } finally {
      await leaveWebview();
    }
  }

  /** The labels of VS Code's menu on the row labelled `label`, the menu closed again after. */
  async function menuOf(label) {
    await switchToWebviewWith(PAGE);
    try {
      await rightClickRowContaining(label, `${PAGE} .row`);
    } finally {
      await leaveWebview();
    }
    let labels = [];
    await driver().wait(async () => (labels = await menu()).length > 0, 10_000, `no menu on the ${label} row`);
    return labels;
  }

  return { PAGE, inPage, rows, click, press, menuOf, focusTree };
}

/** The labels of the VS Code menu open now (drawn in a shadow root), separators left out. */
const MENU = `
  const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
  return roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-label')])
    .map((label) => (label.getAttribute('aria-label') ?? label.textContent ?? '').trim()).filter(Boolean);`;
const menu = () => driver().executeScript(MENU);
const closeMenu = () => driver().actions().sendKeys(Key.ESCAPE).perform();

module.exports = { treePage, menu, closeMenu };
