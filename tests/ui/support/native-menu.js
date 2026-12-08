/**
 * VS Code's own context menu, as a webview's `webview/context` contributions draw it (the Log's commit
 * and ref-chip menus). It is the workbench's, drawn in a shadow root, so these run in the default content: leave the
 * webview after the right-click and before calling them.
 */

const { Key, VSBrowser } = require('vscode-extension-tester');

const driver = () => VSBrowser.instance.driver;

// Only a menu that is drawn. VS Code 1.145.3 keeps a menu in the page that has no layout box ("Ask in a Side Chat",
// "Quote", "Copy"; measured in E2E-DIF-107): counted, its labels came first and the menu never read as closed.
const ROOTS = `const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
  const drawn = (menu) => menu.getClientRects().length > 0 && getComputedStyle(menu).visibility !== 'hidden';
  const menus = (root) => [...root.querySelectorAll('.monaco-menu')].filter(drawn);`;
const LABELS = `${ROOTS}
  return roots.flatMap(menus).flatMap((menu) => [...menu.querySelectorAll('.action-label')])
    .filter((label) => !label.classList.contains('separator'))
    .map((label) => (label.getAttribute('aria-label') ?? label.textContent ?? '').trim()).filter(Boolean);`;
const SEPARATORS = `${ROOTS}
  return roots.flatMap(menus).reduce((count, menu) => count + menu.querySelectorAll('.action-label.separator').length, 0);`;
const FOCUSED = `${ROOTS}
  return roots.some((root) => { const menu = root.activeElement?.closest?.('.monaco-menu'); return !!menu && drawn(menu); });`;
/** The entry the keyboard is on: its label, and whether it is disabled or opens a submenu. */
const FOCUSED_ENTRY = `${ROOTS}
  for (const menu of roots.flatMap(menus)) {
    const item = menu.querySelector('.action-item.focused');
    if (!item) continue;
    const label = item.querySelector('.action-label');
    return {
      label: ((label && (label.getAttribute('aria-label') ?? label.textContent)) ?? '').trim(),
      disabled: item.classList.contains('disabled'),
      submenu: !!item.querySelector('.submenu-indicator'),
    };
  }
  return null;`;

/** The open menu's labels, top to bottom, once it is drawn; fails naming `what` when none opens. */
async function openMenuLabels(what) {
  let labels = [];
  await driver().wait(async () => (labels = await driver().executeScript(LABELS)).length > 0, 20_000, `no menu on ${what}`);
  return labels;
}

/** The open menu's labels now, or none. */
async function currentMenuLabels() {
  return driver().executeScript(LABELS);
}

/** How many separators the open menu draws between its groups. */
async function openMenuSeparators() {
  return driver().executeScript(SEPARATORS);
}

/** Escape, and wait for the menu to go. */
async function closeOpenMenu() {
  await driver().actions().sendKeys(Key.ESCAPE).perform();
  await driver().wait(async () => (await driver().executeScript(LABELS)).length === 0, 10_000, 'the menu did not close on Escape');
}

/** Pick `entry` from the open menu as a keyboard user does, Down to it and Enter; returns the labels. */
async function pickFromOpenMenu(entry, what) {
  const labels = await openMenuLabels(what);
  const at = labels.indexOf(entry);
  if (at < 0) {
    await closeOpenMenu();
    throw new Error(`no "${entry}" in the menu on ${what}: ${JSON.stringify(labels)}`);
  }
  // The menu takes the keyboard a moment after it is drawn (as `changes-tree.js` found).
  await driver().wait(() => driver().executeScript(FOCUSED), 10_000, `the menu on ${what} never took the keyboard`);
  // Down until the keyboard is on the entry, read from the menu, not counted: Down skips a disabled entry and the
  // first Down does not always land on the first one, so a count from the labels' order can stop elsewhere.
  const seen = [];
  for (let step = 0; step < 2 * labels.length + 2; step++) {
    await driver().actions().sendKeys(Key.DOWN).perform();
    const on = await driver().executeScript(FOCUSED_ENTRY);
    seen.push(on);
    if (on?.label === entry) break;
  }
  const on = seen[seen.length - 1];
  if (on?.label !== entry) {
    await closeOpenMenu();
    throw new Error(`Down never reached "${entry}" in the menu on ${what}: ${JSON.stringify(seen)}`);
  }
  await driver().actions().sendKeys(Key.ENTER).perform();
  await driver().wait(async () => (await driver().executeScript(LABELS)).length === 0, 10_000,
    `"${entry}" picked (${JSON.stringify(on)}), but the menu is still open: ${JSON.stringify(seen)}`)
    .catch(async (error) => { throw new Error(`${error.message}; now on ${JSON.stringify(await driver().executeScript(FOCUSED_ENTRY))}`); });
  return labels;
}

module.exports = { currentMenuLabels, openMenuLabels, openMenuSeparators, closeOpenMenu, pickFromOpenMenu };
