/**
 * E2E-DIF-107 — Add Selection to Chat from the side-by-side diff, in a rendered window.
 *
 * @covers REQ-DIF-106
 *
 * UT-DIF-106 holds the mapping and IT-DIF-106 the command's call with a stubbed chat. What only a rendered window
 * answers: that a selection made with the keys reaches the host as the right lines (the page's `postSelection`), that
 * the key runs VS Code's own chat with the working-tree file at those lines (the chip reads `<file>:a-b`),
 * and that the toolbar button and the right-click entry are there. A shot of each in three themes. The
 * right-click entry is in VS Code's own menu (a `webview/context` item), beside its Cut, Copy and Paste; the page draws
 * no menu of its own.
 * (E2E-DIF-106 is the grammar case, under REQ-DIF-058.)
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, rightClickInWebview } = require('../support/chrome');
const { openMenuLabels, closeOpenMenu, pickFromOpenMenu } = require('../support/native-menu');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'chat-selection.txt';
const TIMEOUT = 30_000;
const HEAD = 'one\ntwo\nthree\nfour\nfive\nsix\n';
// One line more at the top: the working tree's lines 2–5 are "one" to "four".
const WORK = `zero\n${HEAD}`;
const SETTINGS = () => join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
const THEMES = [['dark', 'Dark 2026'], ['light', 'Light 2026'], ['hc', 'Default High Contrast']];

const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;

/** Whether the workbench shows a chip reading `text` (its label may be split over spans: whitespace is ignored). */
const CHIP = `
  const want = arguments[0];
  return [...document.querySelectorAll('body *')].some((each) => each.childElementCount < 6
    && each.textContent.replace(/\\s+/g, '') === want);`;
const chip = (text) => driver().executeScript(CHIP, text);

/** The chat button as drawn: shown, its tooltip, its box. */
const BUTTON = `
  const button = [...document.querySelectorAll('#side-by-side .tw-toolbar button')].find((b) => (b.getAttribute('aria-label') || '') === 'Add Selection to Chat');
  if (!button) return null;
  const box = button.getBoundingClientRect();
  return { shown: button.offsetParent !== null && box.width > 0, title: button.title, width: Math.round(box.width), height: Math.round(box.height) };`;

async function openSideBySide() {
  await closeEditors();
  await openInEditor(FILE, TIMEOUT);
  await runCommandByKeyboard('GongJuBao: Show Diff');
  await switchToWebviewWith('#side-by-side .cm-editor');
}

/** Lines 2–5 of the working-tree column, by the keys: Ctrl+Home, Down, then Shift+Down three times and Shift+End. */
async function selectLines() {
  await driver().executeScript("document.querySelectorAll('#side-by-side .cm-content')[1].focus();");
  await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.HOME).keyUp(Key.CONTROL).sendKeys(Key.DOWN)
    .keyDown(Key.SHIFT).sendKeys(Key.DOWN, Key.DOWN, Key.DOWN, Key.END).keyUp(Key.SHIFT).perform();
}

describe('E2E-DIF-107 — Add Selection to Chat from the side-by-side diff', function () {
  this.timeout(300_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), HEAD);
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'chat selection: a file');
    writeFileSync(join(SCRATCH, FILE), WORK);
    await ready();
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    // The command opened the Chat view in the secondary side bar; left open, it narrowed the editor for every later
    // suite in this window (batch b24: E2E-DIF-102's find box and E2E-BLM-030/032's strips failed on the width).
    await runCommandByKeyboard('View: Hide Secondary Side Bar');
    await driver().wait(async () => driver().executeScript(
      "const bar = document.querySelector('.part.auxiliarybar'); return !bar || bar.offsetParent === null || bar.getBoundingClientRect().width === 0;"),
    TIMEOUT, 'the secondary side bar to close');
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'chat selection: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('attaches the working-tree file at the lines selected with the keys: the chip reads file:2-5', async () => {
    await openSideBySide();
    await driver().wait(async () => (await driver().executeScript(BUTTON))?.shown === true, TIMEOUT, 'the chat button (chat available)');
    await selectLines();
    await leaveWebview();
    // The control: no such chip before the command.
    assert.equal(await chip(`${FILE}:2-5`), false, 'a chip before the command');
    await switchToWebviewWith('#side-by-side .cm-editor');
    await driver().actions().keyDown(Key.CONTROL).keyDown(Key.ALT).keyDown(Key.SHIFT).sendKeys('c')
      .keyUp(Key.SHIFT).keyUp(Key.ALT).keyUp(Key.CONTROL).perform();
    await leaveWebview();
    await driver().wait(() => chip(`${FILE}:2-5`), TIMEOUT, `no chip reading ${FILE}:2-5`);
  });

  // The entry runs from VS Code's menu on the lines selected, as the key does.
  it('attaches the selected lines from VS Code\'s right-click menu: the chip reads file:2-3', async () => {
    await openSideBySide();
    await driver().wait(async () => (await driver().executeScript(BUTTON))?.shown === true, TIMEOUT, 'the chat button (chat available)');
    await driver().executeScript("document.querySelectorAll('#side-by-side .cm-content')[1].focus();");
    await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.HOME).keyUp(Key.CONTROL).sendKeys(Key.DOWN)
      .keyDown(Key.SHIFT).sendKeys(Key.DOWN, Key.END).keyUp(Key.SHIFT).perform();
    await leaveWebview();
    // A new chat, so the first case's chip of this file is not in the way (chat keeps one attachment per file).
    const fresh = await driver().executeScript(`
      const button = [...document.querySelectorAll('.part.auxiliarybar .action-label')].find((each) => (each.getAttribute('aria-label') || '').startsWith('New Chat'));
      if (!button) return false;
      button.click();
      return true;`);
    assert.equal(fresh, true, 'no New Chat button in the chat view');
    await driver().wait(async () => !(await chip(`${FILE}:2-5`)), TIMEOUT, 'the new chat to drop the first case\'s chip');
    assert.equal(await chip(`${FILE}:2-3`), false, 'the control: a chip before the menu');
    await switchToWebviewWith('#side-by-side .cm-editor');
    await rightClickInWebview('#side-by-side .cm-content', 1);
    await leaveWebview();
    await pickFromOpenMenu('Add Selection to Chat', 'the working-tree column');
    await driver().wait(() => chip(`${FILE}:2-3`), TIMEOUT, `no chip reading ${FILE}:2-3`);
  });

  it('shows the toolbar button and the right-click entry; a shot of each in three themes', async () => {
    const original = readFileSync(SETTINGS(), 'utf8');
    const out = resolve('.vscode-test', 'screenshots');
    mkdirSync(out, { recursive: true });
    try {
      for (const [label, theme] of THEMES) {
        writeFileSync(SETTINGS(), JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await openSideBySide();
        const button = await driver().wait(async () => {
          const now = await driver().executeScript(BUTTON);
          return now?.shown ? now : null;
        }, TIMEOUT, `${label}: the chat button`);
        assert.match(button.title, /^Add Selection to Chat \((?=[^)]*Ctrl)(?=[^)]*Alt)(?=[^)]*Shift)[^)]*\+C\)$/, `${label}: the tooltip names the key: ${button.title}`);
        await selectLines();
        await rightClickInWebview('#side-by-side .cm-content', 1);
        assert.equal(await driver().executeScript("return document.querySelector('.side-by-side-menu, .ij-menu');"), null, `${label}: the page drew a menu`);
        await leaveWebview();
        const labels = await openMenuLabels(`${label}: the working-tree column`);
        // The drawn menu only (`openMenuLabels`): VS Code 1.145.3 keeps a second menu in the page that it does not draw.
        assert.equal(labels[0], 'Add Selection to Chat', `${label}: VS Code's menu: ${JSON.stringify(labels)}`);
        assert.deepEqual(labels.slice(-3), ['Cut', 'Copy', 'Paste'], `${label}: VS Code's menu: ${JSON.stringify(labels)}`);
        console.log(`E2E-DIF-107 ${label}: ${JSON.stringify(button)} ${JSON.stringify(labels)}`);
        writeFileSync(join(out, `dif107-chat-${label}.png`), await driver().takeScreenshot(), 'base64');
        await closeOpenMenu();
      }
    } finally {
      await leaveWebview();
      writeFileSync(SETTINGS(), original);
    }
  });
});
