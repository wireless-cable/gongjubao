const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { EditorView, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor } = require('../support/chrome');

/**
 * E2E-BLM-025 — annotating opens a second editor rather than moving the code.
 *
 * @covers REQ-BLM-025
 *
 * Blame annotates in a pane of its own beside the file, as the 'Just Blame: Toggle git blame'
 * extension does, not inline with the code.
 *
 * This asserts the one thing a running window answers reliably and no lower tier can: that
 * **Blame**, driven from the command palette like a user drives it, puts a second editor
 * beside the file — a group the file's own editor is not in, with a tab of its own, while the
 * file's tab stays exactly where it was.
 *
 * **What it deliberately leaves to tier 2, and why.** The content, the one-annotation-line-per
 * -file-line alignment and the close-on-toggle are `IT-BLM-025`'s, because they can be read
 * from a document in the extension host and need no frame. Two routes to reading them from
 * here were tried and both are unusable in this window: `.view-line` elements are **absent**
 * once the window has stopped compositing — measured, with the editor, the right tab and the
 * right title present and zero rendered lines, while the failure screenshot showed the file
 * plainly on screen — and `TextEditor.getText`, which copies through the clipboard, hung for
 * six minutes. The acceptance's position reading was taken by hand in a window that was
 * painting: **x=418 with blame off, x=676 in the column mode,
 * x=418 with the pane**.
 *
 * The suite still gets a window of its own (`tools/run-ui-tests.mjs`), with
 * `blame.presentation` set to `pane` before it opens rather than written mid-run.
 */
const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'blame-pane.txt';
const TIMEOUT = 30_000;

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

describe('E2E-BLM-025 — blame opens beside the file, not inside it', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  /** Which editor group each open tab is in, so "beside" can be asserted rather than assumed. */
  const groups = async () => driver().executeScript(`
    return [...document.querySelectorAll('.editor-group-container')].map((group) =>
      [...group.querySelectorAll('.tab')].map((tab) => (tab.getAttribute('aria-label') ?? '').split(',')[0].trim()));`);
  // The tab's aria-label, not `.label-name`: on VS Code 1.141 the name element read
  // `blame-pane` for both `blame-pane.txt` and `blame-pane.txt (blame)`, so the
  // wait below could not tell the pane had opened.
  // Read from the page like `groups`, not with `getOpenEditorTitles`, whose errors were
  // swallowed into `[]`: with it, this wait timed out while both tabs were open.
  const tabs = async () => (await groups()).flat();

  before(async () => {
    writeFileSync(join(SCRATCH, FILE),
      `${Array.from({ length: 40 }, (_, at) => `line ${at + 1}`).join('\n')}\n`);
    git('add', FILE);
    git('-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'blame pane: a file to annotate');

    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await new EditorView().openEditor(FILE).catch(() => undefined);
  });

  after(async () => {
    await closeEditors();
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('opens the annotations in a group of their own, leaving the file in its own', async () => {
    const before = await groups();
    assert.equal(before.length, 1, `the file opened into ${before.length} groups, not one`);

    await runCommandByKeyboard('GongJuBao: Blame');

    const title = `${FILE} (blame)`;
    await driver().wait(async () => (await tabs()).includes(title),
      TIMEOUT, 'annotating opened no blame pane').catch(async (error) => {
      throw new Error(`${error.message}; tabs: ${JSON.stringify(await groups())}`);
    });

    // **Beside, not on top.** Two groups, the file in one and the annotations in the other —
    // which is what makes the file's own editor untouched rather than merely unmodified.
    const after = await groups();
    assert.equal(after.length, 2, `the annotations opened into ${after.length} group(s), not two`);
    const codeGroup = after.find((titles) => titles.includes(FILE));
    const paneGroup = after.find((titles) => titles.includes(title));
    assert.ok(codeGroup, 'the file is no longer open in any group');
    assert.ok(paneGroup, 'the blame pane is not open in any group');
    assert.notEqual(codeGroup, paneGroup, 'the annotations opened in the file\'s own group');
  });
});
