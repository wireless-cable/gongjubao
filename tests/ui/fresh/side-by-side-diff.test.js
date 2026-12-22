/**
 * E2E-DIF-071, E2E-DIF-072 — the side-by-side comparison in a real window.
 *
 * @covers REQ-DIF-071, REQ-DIF-072, REQ-DIF-073
 *
 * In the fresh window, whose settings leave `diff.viewer` at its default — the main tier-3 window
 * sets `native` for the suites written against VS Code's own diff editor. Clicks inside the page
 * are dispatched there, because WebDriver's pointer actions do not reach the nested webview
 * frames; keystrokes go through WebDriver to whatever has focus, which is the editor.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { VSBrowser, Key } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, compareWithStaged } = require('../support/chrome');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'side-by-side-e2e.txt';
const TIMEOUT = 30_000;

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);
const disk = () => readFileSync(join(SCRATCH, FILE), 'utf8');

describe('E2E-DIF-071 — two columns, as the side-by-side view draws them', function () {
  this.timeout(180_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), 'one\ntwo\nthree\nfour\n');
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'sideBySide: a file to compare');
    writeFileSync(join(SCRATCH, FILE), 'one\nTWO\nthree\nfour\n');
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    // REQ-DIF-103: Show Diff is HEAD ↔ working tree now; this suite is about Index ↔ Local.
    await compareWithStaged(FILE);
    await switchToWebviewWith('#side-by-side .cm-editor');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('reset', '-q', '--', FILE); } catch { /* not staged */ }
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'sideBySide: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('shows the index and the working tree side by side, the changed line marked and linked', async () => {
    const shape = await evaluate(`
      return {
        editors: document.querySelectorAll('#side-by-side .cm-editor').length,
        headings: [...document.querySelectorAll('#side-by-side .tw-title')].map((h) => h.textContent),
        // REQ-DIF-116: both take the focus (contenteditable); the index column says it is read-only.
        leftEditable: document.querySelectorAll('#side-by-side .cm-content')[0].getAttribute('aria-readonly') === 'true' ? 'false' : 'true',
        rightEditable: document.querySelectorAll('#side-by-side .cm-content')[1].getAttribute('aria-readonly') === 'true' ? 'false' : 'true',
        marked: [...document.querySelectorAll('#side-by-side .cm-line.tw-replace')].map((l) => l.textContent),
        bands: document.querySelectorAll('#side-by-side .tw-link path').length,
        arrows: document.querySelectorAll('#side-by-side .side-by-side-arrow').length,
      };`);
    assert.equal(shape.editors, 2);
    assert.match(shape.headings[0], /side-by-side-e2e\.txt — Staged/);
    assert.match(shape.headings[1], /side-by-side-e2e\.txt — Local/);
    assert.equal(shape.leftEditable, 'false', 'the index column is read-only; it changes through the arrows');
    assert.equal(shape.rightEditable, 'true', 'the working tree column is an editor');
    assert.deepEqual(shape.marked.sort(), ['TWO', 'two']);
    assert.equal(shape.bands, 1, 'one link band for the one changed block');
    assert.ok(shape.arrows >= 1, 'an arrow on the block');
  });

  it('draws the band and the arrow level with the changed lines, not a line above them', async () => {
    // Both must not sit about a line too high, by the column title and
    // the editor's padding. Measured on screen, against the marked line on each side.
    const at = await evaluate(`
      const top = (element) => element.getBoundingClientRect().top;
      const marked = [...document.querySelectorAll('#side-by-side .cm-editor')].map((editor) => editor.querySelector('.cm-line.tw-replace'));
      return {
        left: top(marked[0]), right: top(marked[1]),
        band: top(document.querySelector('#side-by-side .tw-link path')),
        arrow: top(document.querySelector('#side-by-side .side-by-side-from-b')),
        // What the right editor rendered, for a failure to explain itself.
        content: top(document.querySelectorAll('#side-by-side .cm-content')[1]),
        lines: [...document.querySelectorAll('#side-by-side .cm-editor')[1].querySelectorAll('.cm-line')].map((l) => [Math.round(l.getBoundingClientRect().top * 10) / 10, Math.round(l.getBoundingClientRect().height * 10) / 10]),
        link: top(document.querySelector('#side-by-side .tw-link')),
      };`);
    assert.ok(Math.abs(at.band - Math.min(at.left, at.right)) <= 2, `band level with the lines: ${JSON.stringify(at)}`);
    assert.ok(Math.abs(at.arrow - at.right) <= 2, `arrow level with its line: ${JSON.stringify(at)}`);
  });

  /**
   * E2E-DIF-072 — inside E2E-DIF-071, which opened the comparison and closes it afterwards.
   *
   * @covers REQ-DIF-072, REQ-DIF-073
   */
  describe('E2E-DIF-072 — the working tree column is an editor, and Ctrl+S writes the file', function () {

    it('re-compares as it is typed into, and saves to disk', async () => {
      await evaluate(`document.querySelectorAll('#side-by-side .cm-content')[1].focus();`);
      await driver().actions()
        .keyDown(Key.CONTROL).sendKeys(Key.END).keyUp(Key.CONTROL)
        .sendKeys('five')
        .perform();
      await driver().wait(async () => (await evaluate(
        `return document.querySelector('#side-by-side .tw-status').textContent;`)) === 'Change 2 of 2',
      TIMEOUT, 'the typed line to be compared as a second change');
      assert.equal(disk(), 'one\nTWO\nthree\nfour\n', 'nothing written before Save');
      await driver().actions().keyDown(Key.CONTROL).sendKeys('s').keyUp(Key.CONTROL).perform();
      await driver().wait(async () => disk() === 'one\nTWO\nthree\nfour\nfive\n', TIMEOUT,
        `Ctrl+S to write the file: ${JSON.stringify(disk())}`);
    });

    it('takes a block into the index through its arrow (REQ-DIF-073)', async () => {
      // A press while the save of the case before still runs is dropped (REQ-DIF-118).
      await driver().wait(async () => (await evaluate(`return document.body.dataset.writeBusy;`)) !== 'own', TIMEOUT, 'the save to end');
      const clicked = await evaluate(`
        const arrow = document.querySelector('#side-by-side .side-by-side-from-b');
        if (!arrow) return false;
        arrow.click();
        return true;`);
      assert.ok(clicked, 'no right-to-left arrow on the block');
      await driver().wait(async () => git('show', `:${FILE}`).includes('TWO'), TIMEOUT, 'the block to reach the index');
      assert.equal(disk(), 'one\nTWO\nthree\nfour\nfive\n', 'the working tree is untouched by staging');
    });
  });
});
