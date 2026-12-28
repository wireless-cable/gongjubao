/**
 * The Changes view as the user sees it: a webview page (REQ-CMT-090), its rows read from the
 * page's DOM and clicked there. Shared by E2E-CMT-012, E2E-CMT-090, E2E-RVW-024 and the staging-view suite.
 *
 * Every helper enters the page's frame and leaves it again before it returns, so a caller is always in the
 * workbench. Clicks are the element-click command, which reaches inside the nested webview frames where pointer
 * actions do not (`rightClickInWebview` in chrome.js has the measurements). The page draws every row up to 200 (past
 * that only the rows in view and 30 either side), so a fixture's list is read whole.
 */

const { ActivityBar, Key, VSBrowser } = require('vscode-extension-tester');
const { switchToWebviewWith, leaveWebview, rightClickRowContaining } = require('./chrome');

const driver = () => VSBrowser.instance.driver;
const PAGE = '#changes[role="tree"]';

/** Run `script` inside the Changes page, and come back out whatever happens. */
async function inPage(script, ...args) {
  await switchToWebviewWith(PAGE);
  try {
    return await driver().executeScript(script, ...args);
  } finally {
    await leaveWebview();
  }
}

/**
 * The Changes page's rows, in order: label, level, index, `aria-checked` (what Space and + / − change; null on a row
 * with neither), and `aria-expanded` (null on a file), as the strings the attributes hold, like the native tree's were.
 */
const rows = () => inPage(`
  return [...document.querySelectorAll('${PAGE} .row')].map((row, index) => ({
    label: row.querySelector('.label')?.textContent ?? '',
    level: Number(row.getAttribute('aria-level')),
    index,
    checked: row.getAttribute('aria-checked'),
    expanded: row.getAttribute('aria-expanded'),
    staged: row.classList.contains('staged'),
    divider: row.classList.contains('divider'),
    kind: row.dataset.kind ?? null,
    partial: row.classList.contains('partial'),
  }));`);

/** In `all`, the row labelled `label` under the section whose label starts with `section`. */
function under(all, section, label) {
  const start = all.findIndex((row) => row.level === 1 && row.label.startsWith(section));
  if (start < 0) return undefined;
  for (const row of all.slice(start + 1)) {
    if (row.level === 1) return undefined;
    if (row.label === label) return row;
  }
  return undefined;
}

/** The row labelled `label` under the section whose label starts with `section`; undefined when there is none. */
async function rowIn(section, label) {
  return under(await rows(), section, label);
}

/**
 * Click a part of the row at `index`: `twistie`, `label`, or `row` itself. Fails when the row or the part
 * is not there, rather than clicking nothing.
 */
async function clickRow(index, part = 'row') {
  const clicked = await inPage(`
    const row = document.querySelectorAll('${PAGE} .row')[arguments[0]];
    const target = arguments[1] === 'row' ? row : row?.querySelector('.' + arguments[1]);
    if (!target) return false;
    target.click();
    return true;`, index, part);
  if (!clicked) throw new Error(`no ${part} on Changes row ${index}`);
}

/**
 * REQ-CMT-096: the row's − under Staged, its + elsewhere and on a partly staged row (–), in the place of a
 * checkbox. The row's own button, which a click reaches without a hover.
 */
async function toggleStaged(section, label) {
  let row;
  await driver().wait(async () => (row = await rowIn(section, label)) !== undefined, 20_000,
    `no "${label}" row under ${section}: ${JSON.stringify(await rows())}`);
  const command = section === 'Staged' && row.checked !== 'mixed' ? 'gongjubao.unstage' : 'gongjubao.stage';
  const clicked = await inPage(`
    const button = document.querySelectorAll('${PAGE} .row')[arguments[0]]?.querySelector('.action[data-command="' + arguments[1] + '"]');
    if (!button) return false;
    button.click();
    return true;`, row.index, command);
  if (!clicked) throw new Error(`no ${command} on Changes row "${label}" under ${section}`);
}

/** The labels of the VS Code menu open now, in order (separators left out, as the keyboard skips them). */
const MENU = `
  const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
  return roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-label')])
    .map((label) => (label.getAttribute('aria-label') ?? label.textContent ?? '').trim()).filter(Boolean);`;
const menu = () => driver().executeScript(MENU);
/** Whether the keyboard is in VS Code's context menu (drawn in a shadow root). */
const MENU_FOCUSED = `
  const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
  return roots.some((root) => root.activeElement?.closest?.('.monaco-menu'));`;

/**
 * Right-click the row labelled `label` and pick `entry` from VS Code's menu (`webview/context`, REQ-CMT-090), as a
 * keyboard user picks it: Down to it, Enter. Returns the menu's labels; fails naming them when `entry` is not one.
 * `page` is another tree page's selector (support/tree-page.js).
 */
async function pickFromMenu(label, entry, page = PAGE) {
  await switchToWebviewWith(page);
  try {
    await rightClickRowContaining(label, `${page} .row`);
  } finally {
    await leaveWebview();
  }
  let labels = [];
  await driver().wait(async () => (labels = await menu()).length > 0, 10_000, `no menu on the ${label} row`);
  const at = labels.indexOf(entry);
  if (at < 0) {
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    throw new Error(`no "${entry}" in the ${label} row's menu: ${JSON.stringify(labels)}`);
  }
  // The menu takes the keyboard a moment after it is drawn. (E2E-CMT-082's menu that stayed open with nothing lit
  // was not this: the keys arrived there with Control held, which `openGitPanel` left down; see chrome.js.)
  await driver().wait(() => driver().executeScript(MENU_FOCUSED), 10_000, `the ${label} row's menu never took the keyboard`);
  for (let i = 0; i <= at; i++) await driver().actions().sendKeys(Key.DOWN).perform();
  await driver().actions().sendKeys(Key.ENTER).perform();
  await driver().wait(async () => (await menu()).length === 0, 10_000, `"${entry}" picked, but the ${label} row's menu is still open`);
  return labels;
}

/**
 * `entry` from the menu of `file`'s row in the Commit view's Changes page, once the page draws the row: how a suite
 * opens a comparison from a changed file, as a user right-clicks it.
 */
async function fromChangesRow(file, entry, timeout = 30_000) {
  await (await new ActivityBar().getViewControl('Commit')).openView();
  await driver().wait(async () => (await rows().catch(() => [])).some((row) => row.label === file), timeout,
    `${file} never appeared in the changes tree`);
  return pickFromMenu(file, entry);
}

module.exports = { rows, rowIn, clickRow, toggleStaged, inPage, menu, pickFromMenu, fromChangesRow, PAGE };
