/**
 * E2E-CMT-098 and E2E-DIF-121 — Open File on a Changes row and in the side-by-side diff's title bar.
 *
 * @covers REQ-CMT-098, REQ-DIF-121
 *
 * Each file row of the Changes view has an Open File icon, like staging or revert, and a file's diff has a button in
 * its top right corner, next to the switch to VS Code's diff. IT-CMT-098 and IT-DIF-121 hold what the host offers and opens; what only a rendered window answers: the
 * row draws the icon first among its actions, VS Code draws the title button left of the switch button, and a click on
 * each opens the file in a text editor. With `E2E_SHOTS` set, a shot of each goes there.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, openInEditor, runCommandByKeyboard, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { inPage, PAGE } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'open-file.txt';
const TIMEOUT = 30_000;
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const shoot = async (name) => {
  if (!process.env.E2E_SHOTS) return;
  mkdirSync(process.env.E2E_SHOTS, { recursive: true });
  writeFileSync(join(process.env.E2E_SHOTS, `${name}.png`), await driver().takeScreenshot(), 'base64');
};

/** The active tab of the workbench: its label and whether it is a text editor (not a webview or a diff). */
const ACTIVE_TAB = `
  const tab = document.querySelector('.editor-group-container.active .tab.active');
  const editor = document.querySelector('.editor-group-container.active .editor-container .monaco-editor');
  return tab ? { label: tab.getAttribute('aria-label') ?? '', text: editor !== null && !document.querySelector('.editor-group-container.active .monaco-diff-editor') } : null;`;

/** The title-bar actions of the active editor group, in order, as their tooltips name them. */
const TITLE_ACTIONS = `
  return [...document.querySelectorAll('.editor-group-container.active .title .editor-actions .action-label')]
    .map((each) => (each.getAttribute('aria-label') ?? each.title ?? '').trim()).filter(Boolean);`;

/** The page's row for the file, focused: its actions as titles (without the key), commands and drawn sizes. */
const ROW = `
  const tree = document.querySelector('${PAGE}');
  const row = [...tree.querySelectorAll('.row')].find((each) => each.querySelector('.label')?.textContent === arguments[0]);
  if (!row) return null;
  tree.focus();
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  if (!row.classList.contains('selected')) row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  return [...row.querySelectorAll('.actions .action')].map((each) => ({
    title: each.getAttribute('aria-label').replace(/ \\([^)]*\\)$/, ''), command: each.dataset.command,
    drawn: (each.querySelector('path')?.getAttribute('d') ?? '').length > 0, width: Math.round(each.getBoundingClientRect().width),
  }));`;

describe('E2E-CMT-098 — the go-to-source icon on a Changes row', function () {
  this.timeout(180_000);

  before(async () => {
    await ready();
    writeFileSync(join(SCRATCH, FILE), Array.from({ length: 60 }, (_, index) => `line ${index + 1}`).join('\n') + '\n');
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'open file: a file');
    writeFileSync(join(SCRATCH, FILE), 'added\n' + Array.from({ length: 60 }, (_, index) => `line ${index + 1}`).join('\n') + '\n');
    await closeEditors();
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'open file: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('draws Open File first on the file\'s row, and its click opens the file in a text editor', async () => {
    await (await new ActivityBar().getViewControl('Commit')).openView();
    let actions;
    await driver().wait(async () => (actions = await inPage(ROW, FILE)) !== null && actions.length > 0, TIMEOUT, `no ${FILE} row in Changes`);
    console.log(`      the row's actions: ${JSON.stringify(actions)}`);
    assert.equal(actions[0].command, 'gongjubao.showLocalVersion', JSON.stringify(actions));
    assert.equal(actions[0].title, 'Open File');
    assert.ok(actions[0].drawn && actions[0].width > 0, 'the icon is drawn');
    assert.deepEqual(actions.slice(1).map((each) => each.command), ['gongjubao.rollback', 'gongjubao.stashRow', 'gongjubao.stage'], 'then the others, as before');
    await shoot('E2E-CMT-098-row');
    assert.notEqual((await driver().executeScript(ACTIVE_TAB))?.label.startsWith(FILE), true, 'the control: the file is not in front');
    const clicked = await inPage(`
      const row = [...document.querySelectorAll('${PAGE} .row')].find((each) => each.querySelector('.label')?.textContent === arguments[0]);
      const button = row?.querySelector('.actions .action[data-command="gongjubao.showLocalVersion"]');
      if (!button) return false;
      button.click();
      return true;`, FILE);
    assert.equal(clicked, true, 'no Open File button on the row');
    await driver().wait(async () => {
      const tab = await driver().executeScript(ACTIVE_TAB);
      return tab?.label.startsWith(FILE) && tab.text;
    }, TIMEOUT, `${FILE} in a text editor: ${JSON.stringify(await driver().executeScript(ACTIVE_TAB))}`);
  });
});

describe('E2E-DIF-121 — Open File in the side-by-side diff\'s title bar', function () {
  this.timeout(180_000);

  before(async () => {
    await ready();
    writeFileSync(join(SCRATCH, FILE), 'one\ntwo\n');
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'open file: the diff');
    writeFileSync(join(SCRATCH, FILE), 'one\nTWO\n');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'open file: diff done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('draws Open File left of the switch button, and its click opens the file in a text editor', async () => {
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .cm-editor');
    await leaveWebview();
    let actions = [];
    await driver().wait(async () => (actions = await driver().executeScript(TITLE_ACTIONS)).includes('Open File'), TIMEOUT,
      `no Open File in the diff's title bar: ${JSON.stringify(actions)}`);
    console.log(`      the title bar: ${JSON.stringify(actions)}`);
    assert.equal(actions[actions.indexOf('Open File') + 1], 'Switch to VS Code\'s Diff Editor', 'right before the switch button');
    await shoot('E2E-DIF-121-title');
    const button = await driver().executeScript(`
      return [...document.querySelectorAll('.editor-group-container.active .title .editor-actions .action-label')]
        .find((each) => (each.getAttribute('aria-label') ?? '').trim() === 'Open File') ?? null;`);
    await button.click();
    await driver().wait(async () => {
      const tab = await driver().executeScript(ACTIVE_TAB);
      return tab?.label.startsWith(FILE) && tab.text;
    }, TIMEOUT, `${FILE} in a text editor: ${JSON.stringify(await driver().executeScript(ACTIVE_TAB))}`);
  });
});
