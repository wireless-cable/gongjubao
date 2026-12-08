/**
 * E2E-CMT-081 — a change row shows its status once and offers its actions on hover.
 *
 * @covers REQ-CMT-081
 *
 * As in VS Code's Source Control view, each row carries icons, and shows its revert and (un)stage buttons on
 * hover. The mockup
 * (`docs/design/mockups/commit-rows.html`): on hover an unstaged file offers Rollback, Stash… and Stage, an
 * unversioned one Delete… and Stage, each an icon; Delete… asks before the file goes to the trash; the status
 * letter appears once, at the right end. The rows are the Changes page's (REQ-CMT-090): the
 * actions are read from each row's buttons and shown on keyboard focus, since WebDriver's pointer cannot hover
 * inside a webview (chrome.js, `rightClickInWebview`); the icon theme's icon is REQ-CMT-093's.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { ActivityBar, By, VSBrowser } = require('vscode-extension-tester');
const { skipBecause, ready, closeEditors, dismissModals } = require('./support/chrome');
const { inPage, PAGE } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
const status = (path) => git('status', '--porcelain', '--untracked-files=all', '--', path).trim();

/**
 * The page's row for `label`, focused from the keyboard's side (the tree focused, the row the active
 * descendant): its actions' titles (without the key) and commands, whether they show, its icon, letter and
 * description.
 */
const row = (label) => inPage(`
  const tree = document.querySelector('${PAGE}');
  const row = [...tree.querySelectorAll('.row')].find((each) => each.querySelector('.label')?.textContent === arguments[0]);
  if (!row) return null;
  tree.focus();
  // The row alone selected: Ctrl+click (which opens no diff) adds to the selection, so the rows read before (the
  // screenshot step reads three) are Ctrl+clicked off first; else a later Stage acts on all of them.
  for (const other of tree.querySelectorAll('.row.selected')) {
    if (other !== row) other.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  }
  row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  if (!row.classList.contains('selected')) row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
  const actions = row.querySelector('.actions');
  return {
    actions: [...row.querySelectorAll('.actions .action')].map((each) => [each.getAttribute('aria-label').replace(/ \\([^)]*\\)$/, ''), each.dataset.command]),
    shown: actions ? getComputedStyle(actions).display !== 'none' : false,
    // REQ-CMT-093: the file icon theme's icon (VS Code's Seti in the test window), a font character.
    icon: row.querySelector('.theme-icon') ? [row.querySelector('.theme-icon').className, row.querySelector('.theme-icon').style.fontFamily] : null,
    letters: [...row.querySelectorAll('.status')].map((each) => each.textContent),
    description: row.querySelector('.description')?.textContent ?? '',
  };`, label);

/** Click the row's action that runs `command`. */
const act = (label, command) => inPage(`
  const row = [...document.querySelectorAll('${PAGE} .row')].find((each) => each.querySelector('.label')?.textContent === arguments[0]);
  const button = row?.querySelector('.actions .action[data-command="' + arguments[1] + '"]');
  if (!button) return false;
  button.click();
  return true;`, label, command);

describe('E2E-CMT-081 — a change row\'s status once, and its actions on hover', function () {
  this.timeout(180_000);
  let start;

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 'rows'), { recursive: true });
    writeFileSync(join(REPO, 'rows', 'shown.ts'), 'export const a = 1;\n');
    writeFileSync(join(REPO, 'rows', 'kept.md'), 'kept\n');
    git('add', '--', 'rows');
    git('commit', '-qm', 'rows base');
    writeFileSync(join(REPO, 'rows', 'shown.ts'), 'export const a = 2;\n');
    // A staged change too, so the shots show all three kinds of row.
    writeFileSync(join(REPO, 'rows', 'kept.md'), 'kept, staged\n');
    git('add', '--', 'rows/kept.md');
    writeFileSync(join(REPO, 'rows', 'loose.txt'), 'new\n');
    await (await new ActivityBar().getViewControl('Commit')).openView();
  });

  after(async () => {
    await dismissModals('after E2E-CMT-081');
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'rows'), { recursive: true, force: true });
    await closeEditors();
  });

  it('shows an unstaged file\'s Rollback, Stash… and Stage as icons on focus, its icon theme icon, and its letter once', async () => {
    let seen;
    // The letter is our own status's (the page's), which reads the files after the add, commit and edit above.
    await driver().wait(async () => (seen = await row('shown.ts')) !== null && seen.letters.join() === 'M', 20_000,
      'no shown.ts row in Changes with the letter M');
    console.log(`      the row as drawn: ${JSON.stringify(seen)}`);
    // The tooltips name each action's key after it, as \`Rollback (Ctrl+Alt+Z)\`; compared without it.
    // REQ-CMT-098: Show Local Version first, as VS Code's Source Control puts Open File.
    assert.deepEqual(seen.actions, [['Open File', 'gongjubao.showLocalVersion'], ['Rollback', 'gongjubao.rollback'], ['Stash…', 'gongjubao.stashRow'], ['Stage', 'gongjubao.stage']]);
    assert.ok(seen.shown, 'the actions show on the focused row');
    assert.ok(seen.icon, 'the icon theme\'s icon before the name');
    assert.deepEqual(seen.letters, ['M'], 'the status letter once, at the right end');
    assert.doesNotMatch(seen.description, /\bM\b/, 'not again in the description');
  });

  it('screenshots the rows in three themes (when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(shots, { recursive: true });
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    const shoot = async (name) => writeFileSync(join(shots, `E2E-CMT-081-${name}.png`), await driver().takeScreenshot(), 'base64');
    try {
      for (const [label, theme] of [['dark-2026', undefined], ['light-2026', 'Light 2026'], ['hc', 'Default High Contrast']]) {
        const current = JSON.parse(original);
        if (theme) current['workbench.colorTheme'] = theme;
        writeFileSync(settings, JSON.stringify(current, null, 2));
        await driver().sleep(2500);
        for (const [file, name] of [['shown.ts', '1-focus-unstaged'], ['kept.md', '2-focus-staged'], ['loose.txt', '3-focus-unversioned']]) {
          await row(file);
          await shoot(`${label}-${name}`);
        }
      }
    } finally {
      writeFileSync(settings, original);
      await driver().sleep(1500);
    }
  });

  it('stages it from its inline Stage', async () => {
    assert.ok(await act('shown.ts', 'gongjubao.stage'), 'no Stage on shown.ts');
    await driver().wait(() => status('rows/shown.ts') === 'M  rows/shown.ts', 20_000, `staged: ${status('rows/shown.ts')}`);
    await driver().wait(async () => (await row('shown.ts'))?.actions.length === 3, 20_000, 'the staged row');
    assert.deepEqual((await row('shown.ts')).actions, [['Open File', 'gongjubao.showLocalVersion'], ['Rollback', 'gongjubao.rollback'], ['Unstage', 'gongjubao.unstage']]);
  });

  it('offers Delete… and Stage on an unversioned file, and Delete… asks before the file goes', async () => {
    // The trash is the test environment's (XDG_DATA_HOME, tools/test-env.mjs), never that of whoever runs this:
    // checked before anything is deleted.
    const data = process.env.XDG_DATA_HOME ?? '';
    assert.match(data, /[/\\]\.vscode-test[/\\]/, `XDG_DATA_HOME is not the test environment's: "${data}"`);
    const trashed = join(data, 'Trash', 'files', 'loose.txt');
    rmSync(trashed, { force: true });
    rmSync(join(data, 'Trash', 'info', 'loose.txt.trashinfo'), { force: true });
    assert.deepEqual((await row('loose.txt')).actions, [['Open File', 'gongjubao.showLocalVersion'], ['Delete…', 'gongjubao.deleteUntracked'], ['Stage', 'gongjubao.stage']]);
    assert.ok(await act('loose.txt', 'gongjubao.deleteUntracked'), 'no Delete… on loose.txt');
    const dialog = await driver().wait(async () => (await driver().findElements(By.css('.monaco-dialog-box')))[0], 10_000, 'Delete… asked nothing');
    assert.match(await dialog.getText(), /loose\.txt/);
    assert.ok(existsSync(join(REPO, 'rows', 'loose.txt')), 'nothing deleted before the answer');
    const buttons = await dialog.findElements(By.css('.monaco-button'));
    const names = await Promise.all(buttons.map((button) => button.getText()));
    await buttons[names.findIndex((name) => /Move to Trash/.test(name))].click();
    await driver().wait(() => !existsSync(join(REPO, 'rows', 'loose.txt')), 10_000, 'the file is still there');
    assert.ok(existsSync(trashed), `the file is not in the test environment's trash, ${trashed}`);
  });
});
