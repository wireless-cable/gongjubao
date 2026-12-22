/**
 * E2E-DIF-070 — a comparison over `diffEditor.maxFileSize` is not loaded until the user asks.
 *
 * @covers REQ-DIF-070
 *
 * The view is bound at VS Code's own setting, and offer "Diff Anyway"
 * as a button in the middle of the view. The fresh window's settings put the bound at 1 MB, so a
 * 1.5 MB file is over it without writing tens of megabytes. Clicks inside the page are
 * dispatched there, as in E2E-DIF-071, because WebDriver's pointer actions do not reach the
 * nested webview frames.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { themedScreenshots } = require('../support/blame-columns');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'side-by-side-too-large.txt';
const TIMEOUT = 30_000;
const BIG = `${'x'.repeat(99)}\n`.repeat(15_000);

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

const evaluate = (script, ...args) => VSBrowser.instance.driver.executeScript(script, ...args);
const driver = () => VSBrowser.instance.driver;

describe('E2E-DIF-070 — too large to compare until Diff Anyway', function () {
  this.timeout(180_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), BIG);
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'sideBySide: a file over the bound');
    writeFileSync(join(SCRATCH, FILE), `${BIG}one more line\n`);
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .side-by-side-too-large');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'sideBySide: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('says why, with the button in the middle of the view, and loads nothing behind it', async () => {
    const shape = await evaluate(`
      const notice = document.querySelector('#side-by-side .side-by-side-too-large');
      const button = notice.querySelector('button');
      const view = document.getElementById('side-by-side').getBoundingClientRect();
      const at = button.getBoundingClientRect();
      return {
        text: notice.textContent,
        label: button.textContent,
        focused: document.activeElement === button,
        dx: Math.abs((at.left + at.width / 2) - (view.left + view.width / 2)) / view.width,
        dy: Math.abs((at.top + at.height / 2) - (view.top + view.height / 2)) / view.height,
        lines: [...document.querySelectorAll('#side-by-side .cm-editor')].map((e) => e.querySelector('.cm-content').textContent.length),
      };`);
    assert.match(shape.text, /1\.4 MB, over diffEditor\.maxFileSize \(1 MB\)/);
    assert.equal(shape.label, 'Diff Anyway');
    assert.ok(shape.focused, 'the button has focus, so Enter does it');
    // "In the middle": the notice holds the button and a line of text above it, so the button
    // sits a little below centre. Within a tenth of the view either way.
    assert.ok(shape.dx < 0.1 && shape.dy < 0.1, `the button is centred: ${JSON.stringify(shape)}`);
    assert.deepEqual(shape.lines, [0, 0], 'neither column was filled');
  });

  it('draws Diff Anyway off at 70 % through colour on the notice, its focus ring full (DESIGN §8.1)', async () => {
    // The off state lasts only until the host replaces the page, so it is put on here by script to be
    // measured and shot; the click below checks that the page puts it on itself.
    const look = await evaluate(`
      const button = document.querySelector('#side-by-side .side-by-side-too-large button');
      button.setAttribute('aria-disabled', 'true');
      button.focus();
      const probe = document.createElement('span');
      document.body.append(probe);
      probe.style.color = 'color-mix(in srgb, var(--vscode-button-foreground) 70%, var(--vscode-editor-background))';
      probe.style.backgroundColor = 'color-mix(in srgb, var(--vscode-button-background) 70%, transparent)';
      const want = [getComputedStyle(probe).color, getComputedStyle(probe).backgroundColor];
      probe.style.color = 'var(--vscode-focusBorder)';
      const focus = getComputedStyle(probe).color;
      probe.remove();
      const style = getComputedStyle(button);
      return { color: style.color === want[0], background: style.backgroundColor === want[1], opacity: style.opacity,
        outline: [style.outlineStyle, style.outlineColor === focus], seen: [style.color, style.backgroundColor, want] };`);
    console.log(`E2E-DIF-070 Diff Anyway off: ${JSON.stringify(look)}`);
    assert.deepEqual({ ...look, seen: undefined }, { color: true, background: true, opacity: '1', outline: ['solid', true], seen: undefined },
      `Diff Anyway off is not held at 70 % through colour with a full focus ring: ${JSON.stringify(look.seen)}`);
    await themedScreenshots(driver(), 'e2e-dif-070-diff-anyway-off-focused');
    await evaluate(`document.querySelector('#side-by-side .side-by-side-too-large button').removeAttribute('aria-disabled');`);
  });

  it('a load that fails stops the wait, gives the button back and says so in the notice', async () => {
    // A side that is not text fails the load (the control: c713fb15 left the wait running and the button off).
    // The NUL near the top: the text check reads the first 8 000 characters (`textProblem`).
    writeFileSync(join(SCRATCH, FILE), `\0${BIG}`);
    // A write to the file redraws the tab (a new frame): find the notice again before clicking.
    const enter = async () => {
      await driver().sleep(2000);
      await leaveWebview();
      await switchToWebviewWith('#side-by-side .side-by-side-too-large');
    };
    try {
      await enter();
      await evaluate(`document.querySelector('#side-by-side .side-by-side-too-large button').click();`);
      const read = () => evaluate(`
        const notice = document.querySelector('#side-by-side .side-by-side-too-large');
        const button = notice.querySelector('button');
        const wait = notice.querySelector('.waiting');
        return { notice: notice.textContent, aria: button.getAttribute('aria-disabled'),
          description: button.getAttribute('aria-description'), title: button.title, waiting: Boolean(wait && !wait.hidden), busy: notice.getAttribute('aria-busy') };`);
      let seen = await read();
      for (let wait = 0; wait < 50 && seen.aria === 'true'; wait += 1) { await driver().sleep(200); seen = await read(); }
      console.log(`E2E-DIF-070 Diff Anyway failed: ${JSON.stringify(seen)}`);
      const failed = 'Loading both sides failed. Diff Anyway tries again.';
      // The notice is role="alert": its new text is what is read out.
      assert.deepEqual({ aria: seen.aria, description: seen.description, waiting: seen.waiting, busy: seen.busy },
        { aria: null, description: null, waiting: false, busy: null });
      assert.ok(seen.notice.startsWith(failed), `the notice does not say it failed: ${seen.notice}`);
      assert.match(seen.title, /^This comparison was not loaded/);
    } finally {
      writeFileSync(join(SCRATCH, FILE), `${BIG}one more line\n`);
      await enter();
    }
  });

  it('loads both sides when Diff Anyway is clicked', async () => {
    // Clicked, it is off while the sides load, aria-disabled with its reason, still focused, never
    // \`disabled\` (the control: 7b08bb1a set \`disabled\`, which drops the focus to the page).
    const clicked = await evaluate(`
      const button = document.querySelector('#side-by-side .side-by-side-too-large button');
      button.click();
      const notice = document.querySelector('#side-by-side .side-by-side-too-large');
      const wait = notice.querySelector('.waiting');
      return { disabled: button.disabled, aria: button.getAttribute('aria-disabled'), description: button.getAttribute('aria-description'),
        title: button.title, focused: document.activeElement === button,
        // The load shows the page's wait indicator, inline on the notice.
        waiting: wait && !wait.hidden ? wait.querySelector('.waiting-label').textContent : null, busy: notice.getAttribute('aria-busy') };`);
    console.log(`E2E-DIF-070 Diff Anyway clicked: ${JSON.stringify(clicked)}`);
    // The control: before the fix no indicator showed while the sides loaded.
    assert.deepEqual(clicked, { disabled: false, aria: 'true', description: 'Loading both sides', title: 'Loading both sides', focused: true,
      waiting: 'Loading both sides…', busy: 'true' });
    // The page is replaced: leave the old frame and find the new one by its editors. The added
    // line is the last of 15 001, and CodeMirror renders only the lines on screen, so the
    // comparison is read from the status rather than looked for among the drawn lines.
    await leaveWebview();
    // The notice page has (empty) editors under its overlay too, hence `:has`.
    await switchToWebviewWith('#side-by-side:not(:has(.side-by-side-too-large)) .cm-editor');
    const shape = await evaluate(`
      return {
        notice: document.querySelectorAll('#side-by-side .side-by-side-too-large').length,
        status: document.querySelector('#side-by-side .tw-status').textContent,
        lines: [...document.querySelectorAll('#side-by-side .cm-content')].map((c) => c.querySelectorAll('.cm-line').length > 0),
      };`);
    assert.equal(shape.notice, 0, 'the notice is gone');
    // The caret is put on the first change (REQ-DIF-128): the status names it and its state.
    assert.equal(shape.status, 'Change 1 of 1 · Not staged', 'the one added line is compared');
    assert.deepEqual(shape.lines, [true, true], 'both columns hold the file');
  });
});
