/**
 * A question over a page (REQ-NTF-021) as the user sees and answers it, shared by the suites of its questions. The page is
 * that of Changes until `over` names another one.
 */

const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { By, Key, VSBrowser } = require('vscode-extension-tester');
const { leaveWebview, switchToWebviewWith } = require('./chrome');
const changes = require('./changes-tree');

/** The page: its selector, `inPage`, and `rows` when it is a tree. */
let page = changes;
const over = (other = changes) => { page = other; };
const inPage = (...args) => page.inPage(...args);

const driver = () => VSBrowser.instance.driver;
const press = (...keys) => driver().actions().sendKeys(...keys).perform();
const pressWith = async (modifiers, key) => {
  const actions = driver().actions();
  for (const each of modifiers) actions.keyDown(each);
  actions.sendKeys(key);
  for (const each of modifiers) actions.keyUp(each);
  await actions.perform();
};
const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;

/** A page that is not a tree, for `over`. */
const pageOf = (PAGE) => ({
  PAGE,
  async inPage(script, ...args) {
    await switchToWebviewWith(PAGE);
    try {
      return await driver().executeScript(script, ...args);
    } finally {
      await leaveWebview();
    }
  },
});

/** The question as it is drawn, null when none is open; `at` is the control with the keyboard focus. */
const READ = `
  const dialog = document.querySelector('dialog.question[open]');
  if (!dialog) return null;
  const at = document.activeElement;
  const seen = (part) => part && !part.hidden && part.getClientRects().length > 0;
  const inside = (part) => { const box = part.getBoundingClientRect(); return box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth; };
  const list = dialog.querySelector('ul');
  return {
    focus: document.hasFocus(),
    at: !dialog.contains(at) ? null : at.matches('ul') ? 'list' : at.matches('.question-body') ? 'body' : (at.closest('label')?.querySelector('span').firstChild.textContent ?? at.textContent),
    ring: getComputedStyle(at).outlineStyle,
    armed: dialog.querySelector('[aria-disabled]') === null,
    buttons: [...dialog.querySelectorAll('button')].map((each) => each.textContent),
    sign: dialog.querySelector('.question-sign').dataset.sign,
    below: Math.round(dialog.getBoundingClientRect().top - (document.querySelector('.tabs')?.getBoundingClientRect().bottom ?? 0)),
    title: dialog.querySelector('h1').textContent,
    text: document.getElementById('question-text').textContent,
    files: [...list.children].map((line) => line.textContent),
    list: seen(list), scrolled: list.scrollTop, scrolls: list.scrollHeight > list.clientHeight + 1,
    ticked: [...dialog.querySelectorAll('input')].map((each) => each.checked),
    inView: [dialog.querySelector('h1'), ...dialog.querySelectorAll('button')].every(inside),
    size: [innerWidth, innerHeight],
    role: dialog.getAttribute('role') + ' ' + dialog.getAttribute('aria-modal'),
    named: document.getElementById(dialog.getAttribute('aria-labelledby')).textContent,
    described: dialog.getAttribute('aria-describedby').split(' ').every((id) => seen(document.getElementById(id))),
  };`;
const read = () => inPage(READ);
/** What the window shows in place of a question: a modal dialog, an open menu, an input box, the notifications. */
const instead = () => driver().executeScript(`
  const all = (selector) => [...document.querySelectorAll(selector)].filter((each) => each.getClientRects().length > 0).map((each) => each.textContent.trim().slice(0, 200));
  return { dialog: all('.monaco-dialog-box'), menu: all('.context-view .monaco-menu'), input: all('.quick-input-widget'), said: all('.notification-list-item-message'), focus: document.activeElement.className.slice(0, 80) };`);
/** The question, once it is open with the keyboard focus on `at` and its button takes a press. */
async function asked(at = 'Cancel') {
  let now;
  await driver().wait(async () => { now = await read(); return now?.focus && now.at === at && now.armed; }, 15_000)
    .catch(async () => assert.fail(`the question does not have the focus on ${at}: ${JSON.stringify(now)}; the window has ${JSON.stringify(await instead())}`));
  return now;
}
const closed = () => driver().wait(async () => (await read()) === null, 10_000, 'the question to close');
/** Where the focus goes with each key. */
async function walk(...keys) {
  const seen = [];
  for (const key of keys) {
    if (Array.isArray(key)) await pressWith([key[0]], key[1]);
    else await press(key);
    seen.push((await read()).at);
  }
  return seen;
}
/** A row's own icon for `command`. */
async function act(label, command) {
  const clicked = await inPage(`
    const row = [...document.querySelectorAll('${page.PAGE} .row')].find((each) => each.querySelector('.label').textContent === arguments[0]);
    const button = row?.querySelector('.action[data-command="' + arguments[1] + '"]');
    button?.click();
    return Boolean(button);`, label, command);
  assert.ok(clicked, `no ${command} on ${label}: ${JSON.stringify((await page.rows()).map((each) => each.label))}`);
}

/**
 * Where the middle of `selector` is in the window. The real mouse takes positions of the window: a position in the page's
 * own frame does not arrive (support/chrome.js).
 */
async function inWindow(selector) {
  await leaveWebview();
  const middle = `const box = arguments[0].getBoundingClientRect(); return { x: box.left, y: box.top };`;
  for (const outer of await driver().findElements(By.css('iframe.webview'))) {
    const base = await driver().executeScript(middle, outer);
    await driver().switchTo().frame(outer);
    const [inner] = await driver().findElements(By.css('#active-frame'));
    if (inner) {
      const nested = await driver().executeScript(middle, inner);
      await driver().switchTo().frame(inner);
      const at = await driver().executeScript(`
        if (!document.querySelector('${page.PAGE}')) return null;
        const box = document.querySelector(arguments[0]).getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };`, selector);
      if (at) {
        await leaveWebview();
        return { x: Math.round(base.x + nested.x + at.x), y: Math.round(base.y + nested.y + at.y) };
      }
    }
    await leaveWebview();
  }
  return assert.fail(`no frame of ${page.PAGE}`);
}

/** Opens or closes the views under Changes, so that it has their height. */
const others = async (open) => {
  await leaveWebview();
  for (const title of ['Compare', 'Message', 'History']) {
    const header = await driver().executeScript(`return [...document.querySelectorAll('.part.sidebar .pane-header')].find((each) => each.textContent.trim().toLowerCase().startsWith(arguments[0]));`, title.toLowerCase());
    if ((await header.getAttribute('aria-expanded')) !== String(open)) await header.click();
  }
  await driver().wait(async () => ((await inPage('return innerHeight;')) > 400) !== open, 10_000, 'the Changes view to take the height');
};
/** The page and the window, into the folder of `E2E_SHOTS`. */
const shoot = async (name) => {
  await switchToWebviewWith(page.PAGE);
  const body = await driver().executeScript('return document.body');
  writeFileSync(join(process.env.E2E_SHOTS, `${name}.png`), await body.takeScreenshot(true), 'base64');
  await leaveWebview();
  writeFileSync(join(process.env.E2E_SHOTS, `${name}-window.png`), await driver().takeScreenshot(), 'base64');
};

/** Runs `each` in the four themes, dark last; its second argument is true then. The settings go back after it. */
async function inThemes(each) {
  const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
  const original = readFileSync(settings, 'utf8');
  const themes = [['light', 'Default Light Modern'], ['hc', 'Default High Contrast'], ['hc-light', 'Default High Contrast Light'], ['dark', 'Default Dark Modern']];
  let id = null;
  try {
    for (const [index, [name, theme]] of themes.entries()) {
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
      id = await driver().wait(() => inPage(`const id = document.body.dataset.vscodeThemeId; return id !== arguments[0] && id;`, id), 30_000, `${theme} to be on`);
      await each(name, index === themes.length - 1);
    }
  } finally {
    writeFileSync(settings, original);
  }
}

module.exports = { pageOf, over, press, pressWith, ctrl, read, asked, closed, walk, act, inWindow, others, shoot, inThemes };
