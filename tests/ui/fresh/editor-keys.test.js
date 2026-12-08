/**
 * E2E-DIF-113 — the user's editor keys in the diff and merge tabs, in a real window.
 *
 * @covers REQ-DIF-113
 *
 * The user's keybindings.json is seeded: Delete Line moved from Ctrl+Shift+K to
 * Ctrl+Y (which VS Code's default gives Redo). Real key presses in the side-by-side diff's working-tree column: the
 * user's Ctrl+Y deletes the line and Ctrl+Shift+K does not; Ctrl+Z takes it back in one step and nothing undoes
 * twice; Ctrl+End and Ctrl+Home go to the last and first line; Ctrl+/ comments the line in a JavaScript file; Ctrl+D
 * adds the next match to the selection; Ctrl+A selects the column, not the page; Alt+Down stays Next Change and moves
 * no line; a binding added to the file while the tab is open works at once. In the three-pane view, Ctrl+End goes to
 * the bottom and Ctrl+D is no longer the side-by-side view's Next Change.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const FILE = 'editor-keys.js';
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const KEYBINDINGS = () => join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'keybindings.json');
const SEEDED = [
  { key: 'ctrl+y', command: 'editor.action.deleteLines' },
  { key: 'ctrl+shift+k', command: '-editor.action.deleteLines' },
];
const lines = (changed) => Array.from({ length: 200 }, (_, index) => (changed.includes(index + 1) ? `const changed${index + 1} = 0;` : `const v${index + 1} = ${index + 1};`));
const text = (changed) => lines(changed).join('\n') + '\n';
const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
/** Each modifier held, then the key, then all let go. */
const press = async (...keys) => {
  const key = keys.pop();
  let actions = driver().actions();
  for (const modifier of keys) actions = actions.keyDown(modifier);
  actions = actions.sendKeys(key);
  for (const modifier of keys.reverse()) actions = actions.keyUp(modifier);
  await actions.perform();
};

/**
 * The working-tree column from its editor's state, not its DOM: CodeMirror draws only the lines in view, so a scroll
 * (Next Change, Ctrl+End) would read as an edit. The view is reached through the content element's \`cmTile\`.
 * ponytail: `cmTile` is CodeMirror's internal link from its DOM to its view, not an API, so a CodeMirror upgrade that
 * renames it breaks this read (READ then fails naming the element's expandos: the first run found `cmTile` where
 * `cmView` had been guessed).
 * The public `EditorView.findFromDOM(element).state` needs the `EditorView` class, which lives inside the page's
 * bundle and is not reachable from a test's script; the replacement is the page handing the test that call (a
 * `window` hook in the page), which would add page API for a test.
 */
const READ = `
  const column = document.querySelectorAll('#side-by-side .cm-editor')[1];
  const content = column?.querySelector('.cm-content');
  const view = content?.cmTile?.view;
  if (!view) return { error: 'no editor view on the column', expandos: content ? Object.keys(content) : null };
  const doc = view.state.doc, selection = view.state.selection;
  const page = document.getSelection();
  const heading = document.querySelectorAll('#side-by-side .tw-title')[1];
  return {
    first: [1, 2, 3].filter((n) => n <= doc.lines).map((n) => doc.line(n).text),
    lines: doc.lines,
    caretLine: doc.lineAt(selection.main.head).number,
    active: doc.lineAt(selection.main.head).text,
    selections: selection.ranges.filter((range) => !range.empty).length,
    pageWide: !!(page && heading && page.rangeCount > 0 && page.containsNode(heading, true)),
  };`;
const read = () => driver().executeScript(READ);
const until = async (test, what, timeout = TIMEOUT) => {
  let seen;
  try {
    await driver().wait(async () => test(seen = await read()), timeout);
  } catch {
    throw new Error(`${what}: ${JSON.stringify(seen)}`);
  }
  return seen;
};
/** A condition that must not come true: watched for `ms`, and false if it never did. */
const never = (test, ms = 1_500) => driver().wait(async () => test(await read()), ms).then(() => true, () => false);

describe('E2E-DIF-113 — the user\'s editor keys in the diff and merge tabs', function () {
  this.timeout(300_000);
  let original = null;

  before(async () => {
    original = existsSync(KEYBINDINGS()) ? readFileSync(KEYBINDINGS(), 'utf8') : null;
    writeFileSync(KEYBINDINGS(), JSON.stringify(SEEDED, null, 2));
    writeFileSync(join(SCRATCH, FILE), text([]));
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'editor keys: base');
    writeFileSync(join(SCRATCH, FILE), text([150]));
    git('add', FILE);
    writeFileSync(join(SCRATCH, FILE), text([150, 190]));
    await ready();
    await closeEditors();
  });

  after(async () => {
    await leaveWebview();
    if (original === null) rmSync(KEYBINDINGS(), { force: true }); else writeFileSync(KEYBINDINGS(), original);
    await closeEditors().catch(() => undefined);
    rmSync(join(SCRATCH, FILE), { force: true });
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* not tracked */ }
    try { git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'editor keys: done'); } catch { /* nothing */ }
  });

  describe('the side-by-side diff\'s working-tree column', function () {
    before(async () => {
      await openInEditor(FILE, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .side-by-side-box-block');
      // Drawn, wherever it opened: at its first change (REQ-DIF-055), not at line 1; the first case goes to line 1.
      await until((now) => now.first.length > 0, 'the diff never drew its lines');
      await (await driver().findElements(By.css('#side-by-side .cm-content')))[1].click();
    });

    it('goes to the last and the first line on Ctrl+End and Ctrl+Home', async () => {
      await press(ctrl, Key.END);
      await until((now) => now.caretLine === now.lines, 'Ctrl+End did not reach the last line');
      await press(ctrl, Key.HOME);
      await until((now) => now.caretLine === 1, 'Ctrl+Home did not reach the first line');
    });

    it('deletes the line on the user\'s Ctrl+Y, not on the removed Ctrl+Shift+K, and Ctrl+Z restores it once', async () => {
      await press(ctrl, Key.SHIFT, 'k');
      assert.equal(await never((now) => now.first[0] !== 'const v1 = 1;'), false, 'Ctrl+Shift+K still deleted the line');
      await press(ctrl, 'y');
      await until((now) => now.first[0] === 'const v2 = 2;', 'Ctrl+Y did not delete the line');
      await press(ctrl, 'z');
      await until((now) => now.first[0] === 'const v1 = 1;', 'Ctrl+Z did not bring the line back');
      // The double undo: VS Code's own undo after CodeMirror's, read back as a new edit.
      assert.equal(await never((now) => now.first.join('\n') !== 'const v1 = 1;\nconst v2 = 2;\nconst v3 = 3;'), false,
        'the column changed again after one Ctrl+Z');
    });

    it('comments the line on Ctrl+/ in a JavaScript file', async () => {
      await press(ctrl, '/');
      await until((now) => now.first[0] === '// const v1 = 1;', 'Ctrl+/ did not comment the line');
      await press(ctrl, 'z');
      await until((now) => now.first[0] === 'const v1 = 1;', 'Ctrl+Z did not take the comment back');
    });

    it('adds the next match to the selection on Ctrl+D', async () => {
      await press(ctrl, Key.HOME);
      await press(ctrl, 'd');
      await press(ctrl, 'd');
      await until((now) => now.selections >= 2, 'Ctrl+D twice did not select two matches');
      await press(Key.ESCAPE);
    });

    it('selects the column on Ctrl+A, not the page', async () => {
      await press(ctrl, 'a');
      await until((now) => now.selections >= 1, 'Ctrl+A selected nothing in the column');
      assert.equal(await never((now) => now.pageWide), false, 'Ctrl+A selected the page around the column');
      await press(ctrl, Key.HOME);
    });

    it('keeps Alt+Down as Next Change: no line moves', async () => {
      await press(Key.ALT, Key.ARROW_DOWN);
      assert.equal(await never((now) => now.first.join('\n') !== 'const v1 = 1;\nconst v2 = 2;\nconst v3 = 3;'), false, 'Alt+Down moved a line');
    });

    it('takes a binding added while the tab is open', async () => {
      await press(ctrl, Key.HOME);
      const held = () => driver().executeScript('return Number(document.body.dataset.editorKeys ?? 0);');
      const before = await held();
      assert.ok(before > 0, 'the control: the page never said it holds the user\'s keys');
      writeFileSync(KEYBINDINGS(), JSON.stringify([...SEEDED, { key: 'ctrl+alt+k', command: 'editor.action.deleteLines' }], null, 2));
      // Once the page holds one key more (the host saw the file change), one press.
      await driver().wait(async () => (await held()) === before + 1, TIMEOUT, 'the new binding never reached the page');
      await press(ctrl, Key.ALT, 'k');
      await until((now) => now.first[0] === 'const v2 = 2;', 'Ctrl+Alt+K did not delete the line');
      await press(ctrl, 'z');
      await until((now) => now.first[0] === 'const v1 = 1;', 'Ctrl+Z did not bring the line back');
    });
  });

  describe('the three-pane view', function () {
    it('goes to the bottom on Ctrl+End, and Ctrl+D is no longer Next Change', async () => {
      await leaveWebview();
      // The Changes view is a webview (REQ-CMT-090): its row's menu, through the page.
      await fromChangesRow(FILE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
      await switchToWebviewWith('#three-way .tw-pane');
      const scroll = () => driver().executeScript(`const s = document.querySelectorAll('#three-way .tw-scroll')[1]; return { top: s.scrollTop, max: s.scrollHeight - s.clientHeight };`);
      await driver().wait(async () => (await scroll()).max > 0, TIMEOUT, 'the three-pane view never scrolled');
      await driver().executeScript("document.querySelectorAll('#three-way .tw-scroll')[1].focus();");
      await press(ctrl, Key.END);
      await driver().wait(async () => { const now = await scroll(); return now.top >= now.max - 2; }, TIMEOUT, 'Ctrl+End did not reach the bottom');
      await press(ctrl, Key.HOME);
      await driver().wait(async () => (await scroll()).top === 0, TIMEOUT, 'Ctrl+Home did not reach the top');
      await press(ctrl, 'd');
      const moved = await driver().wait(async () => (await scroll()).top > 0, 1_500).then(() => true, () => false);
      assert.equal(moved, false, 'Ctrl+D still went to the next change');
    });
  });
});
