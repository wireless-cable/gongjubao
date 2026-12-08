/**
 * E2E-CMT-043 — the commit message keeps what a person types.
 *
 * @covers REQ-CMT-043
 *
 * Typing into the commit message must not be formatted away as it is typed: a sentence keeps its
 * spaces. The message is a real editor document that this extension saves as it is
 * typed (`src/commit/message-editor.ts`), and every save runs the user's save participants:
 * trim trailing whitespace, trim final newlines, insert a final newline, format on save. A
 * save landing while the last key typed was a space took that space away under the cursor.
 *
 * So this types the way a person does: one key at a time with pauses, pauses long enough for
 * the save to land on a trailing space and on trailing blank lines, Enter, a paste, focus to
 * another view, another editor, the panel and away from the window, and back, then more
 * typing. Text and caret are read after every step and must be exactly what was typed.
 *
 * Run twice: with VS Code's defaults, and with the save settings a user is likely to have on
 * (written to the workspace's settings, removed afterwards).
 */

const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, runCommandByKeyboard, openInEditor, openGitPanel } = require('./support/chrome');

const REPO = resolve('tests/workspaces/scratch');
const MESSAGE_FILE = join(REPO, '.git', 'gongjubao', 'COMMIT_EDITMSG');
const SETTINGS = join(REPO, '.vscode', 'settings.json');
const PASTE_SOURCE = 'paste-source.txt';
/** Longer than the save's debounce (400 ms) and its maxWait (2 s): a save lands in every pause. */
const PAUSE = 2_600;

const driver = () => VSBrowser.instance.driver;
const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
// A deliberate pause is the point here (a person between keys, a save landing), so it is the driver's.
const sleep = (ms) => driver().sleep(ms);

/** A person's uneven pace between keys, fixed so that a failure replays exactly. */
const GAPS = [70, 55, 110, 60, 90, 50, 105, 65, 80, 95];

/** One key at a time, 50–110 ms apart, Enter as `\n`. */
async function typeLikeAPerson(text) {
  let index = 0;
  for (const char of text) {
    await driver().actions().sendKeys(char === '\n' ? Key.ENTER : char).perform();
    await sleep(GAPS[index++ % GAPS.length]);
  }
}

/**
 * The focused editor's text, from the rendered lines.
 *
 * Not `TextEditor.getText()`: it selects all and copies, which moves the caret and the clipboard
 * this test is about. Lines are sorted by their position, since the DOM order is not the line
 * order; whitespace renders as no-break spaces.
 */
async function editorState() {
  return driver().executeScript(`
    const editor = document.querySelector('.editor-group-container.active .monaco-editor');
    if (!editor) return null;
    const lines = [...editor.querySelectorAll('.view-lines .view-line')]
      .map((line) => ({ top: parseFloat(line.style.top), text: line.textContent.replace(/\\u00a0/g, ' ') }))
      .sort((a, b) => a.top - b.top).map((line) => line.text);
    const caret = document.querySelector('#status\\\\.editor\\\\.selection')?.textContent?.trim() ?? null;
    const tab = document.querySelector('.editor-group-container.active .tab.active')?.getAttribute('aria-label') ?? null;
    return { text: lines.join('\\n'), caret, tab };`);
}

/** Where a typist's caret is after `text`: `Ln l, Col c`, 1-based, as the status bar says it. */
const caretAfter = (text) => {
  const lines = text.split('\n');
  return `Ln ${lines.length}, Col ${lines[lines.length - 1].length + 1}`;
};

async function expectTyped(expected, step) {
  let state;
  // Polled briefly: the status bar's caret is redrawn a moment after the text (measured: a paste
  // read back the caret from before it). A reformat comes with the save, which the pause that
  // follows every step waits for, so this short wait cannot hide one.
  await driver().wait(async () => {
    state = await editorState();
    return state?.tab?.startsWith('COMMIT_EDITMSG') && state.text === expected && state.caret === caretAfter(expected);
  }, 1_500).catch(() => undefined);
  assert.equal(state?.text, expected, `${step}: the text changed under the typist`);
  assert.equal(state?.caret, caretAfter(expected), `${step}: the caret moved`);
}

async function backToMessage() {
  const tab = await driver().findElement(By.css('.tabs-container .tab[aria-label^="COMMIT_EDITMSG"]'));
  await tab.click();
  await sleep(300);
}

function typingRun(label, settings) {
  describe(`E2E-CMT-043 — typing into the commit message (${label})`, function () {
    this.timeout(240_000);
    let hadSettings = null;

    before(async () => {
      await ready();
      if (settings) {
        hadSettings = existsSync(SETTINGS) ? readFileSync(SETTINGS, 'utf8') : null;
        mkdirSync(join(REPO, '.vscode'), { recursive: true });
        writeFileSync(SETTINGS, JSON.stringify(settings, null, 2));
        await sleep(1_500);
      }
      writeFileSync(join(REPO, PASTE_SOURCE), 'pasted  with  two spaces \n');
      await closeEditors();
      await runCommandByKeyboard('Open Commit Message');
      await driver().wait(async () => (await editorState())?.tab?.startsWith('COMMIT_EDITMSG'),
        30_000, 'Open Commit Message opened no editor');
      // A message left by an earlier suite or an earlier run is cleared, by keys.
      await driver().actions().keyDown(ctrl).sendKeys('a').keyUp(ctrl).sendKeys(Key.BACK_SPACE).perform();
      await sleep(PAUSE);
      await expectTyped('', 'the control: an empty message to start from');
    });

    after(async () => {
      // Leave no draft behind for the next suite.
      await backToMessage().catch(() => undefined);
      await driver().actions().keyDown(ctrl).sendKeys('a').keyUp(ctrl).sendKeys(Key.BACK_SPACE).perform().catch(() => undefined);
      await sleep(PAUSE);
      await closeEditors();
      rmSync(join(REPO, PASTE_SOURCE), { force: true });
      if (settings) {
        if (hadSettings === null) rmSync(SETTINGS, { force: true }); else writeFileSync(SETTINGS, hadSettings);
      }
    });

    let typed = '';
    const type = async (text, step) => {
      await typeLikeAPerson(text);
      typed += text;
      await expectTyped(typed, `${step}, at once`);
      await sleep(PAUSE);
      await expectTyped(typed, `${step}, after a pause long enough for a save`);
    };

    it('keeps a space typed at the end of a word, through a save', async () => {
      await type('Fix the parser ', 'a trailing space');
    });

    it('keeps two spaces in a row and the words after them', async () => {
      await type('so  two spaces stay', 'two spaces');
    });

    it('keeps Enter and blank lines at the end, through a save', async () => {
      await type('\n\n', 'two Enters');
      await type('Body line one \n\n\n', 'a body line and blank lines');
    });

    it('keeps text and caret when focus goes to another view and back', async () => {
      await (await new ActivityBar().getViewControl('Explorer')).openView();
      await sleep(PAUSE);
      await backToMessage();
      await expectTyped(typed, 'back from the Explorer');
      await type('after the Explorer ', 'typing after the Explorer');
    });

    it('keeps text and caret when focus goes to the panel and back', async () => {
      await openGitPanel();
      await sleep(PAUSE);
      await backToMessage();
      await expectTyped(typed, 'back from the Git panel');
      await type('after the panel ', 'typing after the panel');
    });

    it('keeps text and caret when the window loses focus and gets it back', async () => {
      // No window manager under the off-screen display, so no other application can take the
      // focus: the window's own blur and focus are what VS Code reacts to (auto save on window
      // change, among others), and minimise and restore are tried for what they do there.
      await driver().executeScript("window.dispatchEvent(new Event('blur'))");
      await driver().manage().window().minimize().catch(() => undefined);
      await sleep(PAUSE);
      await driver().manage().window().maximize().catch(() => undefined);
      await driver().executeScript("window.dispatchEvent(new Event('focus'))");
      await backToMessage();
      await expectTyped(typed, 'back from the window losing focus');
      await type('after the window ', 'typing after the window');
    });

    it('keeps a paste as pasted, copied from another editor', async () => {
      await openInEditor(PASTE_SOURCE);
      await sleep(500);
      // The line without its newline: Home, then Shift+End, then copy.
      await driver().actions().sendKeys(Key.HOME).keyDown(Key.SHIFT).sendKeys(Key.END).keyUp(Key.SHIFT).perform();
      await driver().actions().keyDown(ctrl).sendKeys('c').keyUp(ctrl).perform();
      await sleep(PAUSE);
      await backToMessage();
      await expectTyped(typed, 'back from another editor');
      await driver().actions().keyDown(ctrl).sendKeys('v').keyUp(ctrl).perform();
      typed += 'pasted  with  two spaces ';
      await expectTyped(typed, 'a paste, at once');
      await sleep(PAUSE);
      await expectTyped(typed, 'a paste, after a pause');
      await type('\nlast line', 'typing after the paste');
    });

    // Enter right after a word the message already holds: VS Code's word suggestions offered it, and
    // Enter accepted the suggestion instead of starting a line. Measured in the gate's order: the
    // first of two Enters after "stay" replaced "stay" with "stay" (1 run in 5), and "par" here
    // became "parser" every time while git-commit had quick suggestions on.
    it('keeps Enter after a word the message already holds', async () => {
      await type('\nthe par\n', 'Enter after a word the editor could complete');
    });

    it('has saved exactly what was typed', async () => {
      // A condition, not a pause: the save lands when the machine gets to it. The message clean in its tab and its
      // file equal to the editor's text; then the file must be exactly what was typed.
      let seen;
      await driver().wait(async () => {
        const dirty = (await driver().findElements(By.css('.tabs-container .tab.dirty[aria-label^="COMMIT_EDITMSG"]'))).length > 0;
        seen = { dirty, editor: (await editorState())?.text, file: readFileSync(MESSAGE_FILE, 'utf8') };
        return !dirty && seen.file === seen.editor;
      }, 30_000).catch(() => assert.fail(`the message was not saved as the editor holds it: ${JSON.stringify(seen)}`));
      assert.equal(seen.file, typed, 'the message file on disk');
    });
  });
}

typingRun('VS Code defaults', null);
typingRun('with the save settings a user may have on', {
  'files.trimTrailingWhitespace': true,
  'files.trimFinalNewlines': true,
  'files.insertFinalNewline': true,
  'editor.formatOnSave': true,
});
