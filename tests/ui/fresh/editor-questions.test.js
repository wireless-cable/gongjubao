/**
 * E2E-NTF-025 — the questions over the merge view and over the side-by-side comparison, by their keys, with typed text in the
 * page, in a real window.
 *
 * @covers REQ-NTF-021, REQ-CNF-017, REQ-CNF-043, REQ-DIF-072, REQ-DIF-120
 *
 * IT-NTF-025 holds what each answer does on the host. What only a window shows: that the typed text is still there after a
 * Cancel, that the keys of the page do nothing behind the question, where the focus goes, and that closing asks one time. With
 * `E2E_SHOTS` naming a folder, screenshots per theme go there.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { ActivityBar, By, EditorView, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, closingKeys, closeMergeView, dismissModals, leaveWebview, openInEditor, runCommandByKeyboard, skipBecause, switchToWebviewWith } = require('../support/chrome');
const { rows, clickRow } = require('../support/changes-tree');
const { pageOf, over, press, pressWith, ctrl, read, asked, closed, walk, inWindow, shoot, inThemes } = require('../support/question');

const REPO = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const [FILE, ONE, TWO] = ['ask-merge.txt', 'ask-one.txt', 'ask-two.txt'];
const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgSign=false', ...args], {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_OPTIONAL_LOCKS: '0' },
});
const put = (name, text) => writeFileSync(join(REPO, name), text);
const onDisk = (name) => readFileSync(join(REPO, name), 'utf8');
const driver = () => VSBrowser.instance.driver;
const merge = pageOf('#merge .mg-grid');
const comparison = pageOf('#side-by-side .side-by-side-grid');
const titles = () => new EditorView().getOpenEditorTitles();
const popup = () => driver().executeScript(`return document.querySelector('.monaco-dialog-box')?.textContent ?? null;`);
const answerPopup = async (label) => {
  for (const button of await driver().findElements(By.css('.monaco-dialog-box .monaco-button'))) {
    if ((await driver().executeScript('return arguments[0].textContent.trim();', button)) === label) {
      await button.click();
      await driver().wait(async () => (await popup()) === null, TIMEOUT, 'the popup to close');
      return;
    }
  }
  assert.fail(`the popup has no ${label}: ${await popup()}`);
};
/** The text of the column that can be typed in, whether it has the focus, and whether the find widget is open. */
const text = (page) => page.inPage(`
  const column = document.querySelector('.cm-content[aria-readonly=false]');
  return { text: [...column.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\\n'), focus: document.hasFocus() && document.activeElement === column, find: document.querySelector('.fw') !== null };`);
const clickOn = async (selector) => driver().actions().move({ ...await inWindow(selector), duration: 0 }).press().release().perform();
/**
 * The focus out of the page's frame and back in, as VS Code does it when the host reveals the tab. After an answer the page
 * is revealed too, and that ends before or after the page gives the focus back itself; here it ends after.
 */
const reveal = async (page) => {
  await switchToWebviewWith(page.PAGE);
  await driver().executeScript(`window.__back = false; window.addEventListener('focus', () => { window.__back = true; }, { once: true });`);
  await leaveWebview();
  const frame = await driver().executeScript(`const frame = document.activeElement; frame.blur(); frame.contentWindow.focus(); return frame;`);
  await driver().switchTo().frame(frame);
  await driver().executeScript(`document.getElementById('active-frame').contentWindow.focus();`);
  await leaveWebview();
  await driver().wait(() => page.inPage('return window.__back && document.hasFocus();'), 10_000, 'the focus back in the page');
};
/** `line` typed on a new line at the end of the column that can be typed in, by real keys. */
const typeAtEnd = async (page, line) => {
  await switchToWebviewWith(page.PAGE);
  await driver().findElement(By.css('.cm-content[aria-readonly=false]')).click();
  await leaveWebview();
  await pressWith([ctrl], Key.END);
  await press(Key.ENTER, line);
  await driver().wait(async () => (await text(page)).text.endsWith(`\n${line}`), 10_000, `${line} in the column`);
};

describe('E2E-NTF-025 — the questions over the merge view and the comparison', function () {
  this.timeout(300_000);
  let start = '';

  before(async () => {
    start = git('rev-parse', 'HEAD').trim();
    for (const name of [ONE, TWO]) put(name, 'first\nsecond\n');
    put(FILE, 'one\ntwo\nthree\n');
    git('add', FILE, ONE, TWO);
    git('commit', '-q', '-m', 'ask files');
    await ready();
    await closeEditors();
  });
  afterEach(async () => {
    await leaveWebview();
    if (await read().catch(() => null)) {
      await press(Key.ESCAPE);
      await closed();
    }
  });
  after(async () => {
    over();
    await closeMergeView('after E2E-NTF-025');
    await dismissModals('after E2E-NTF-025');
    for (const args of [['merge', '--abort'], ['branch', '-q', '-D', 'e2e-ask-merge'], ['reset', '-q', '--hard', start]]) try { git(...args); } catch { /* not there */ }
  });

  const openMerge = async () => {
    try { git('merge', '--abort'); } catch { /* none */ }
    if (git('branch', '--list', 'e2e-ask-merge').trim() === '') {
      git('checkout', '-q', '-b', 'e2e-ask-merge');
      put(FILE, 'one\nTHEIRS\nthree\n');
      git('commit', '-q', '-m', 'theirs', '--', FILE);
      git('checkout', '-q', '-');
      put(FILE, 'one\nOURS\nthree\n');
      git('commit', '-q', '-m', 'ours', '--', FILE);
    }
    try { git('merge', 'e2e-ask-merge'); } catch { /* the conflict is the point */ }
    over(merge);
    await openInEditor(FILE, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Open in Merge View');
    await driver().wait(() => merge.inPage(`return document.querySelectorAll('.mg-box').length === 1;`).catch(() => false), TIMEOUT, 'the merge view with its conflict');
  };
  const mergeTabs = async () => (await titles()).filter((title) => title.startsWith('Merge ')).length;

  it('the merge view: Escape asks over it, and its own keys do nothing behind the question; Cancel gives the text and the focus back', async () => {
    await openMerge();
    const conflicted = onDisk(FILE);
    await typeAtEnd(merge, 'typed');
    const { text: typed } = await text(merge);
    await press(Key.ESCAPE);
    const seen = await asked();
    assert.deepEqual([seen.title, seen.text, seen.buttons, seen.ring, seen.sign], ['Are you sure you want to exit without applying changes?', 'Cancel File Merge', ['Cancel', 'Exit'], 'solid', 'warning']);
    const bar = await merge.inPage(`return { bar: document.querySelector('.mg-toolbar').getBoundingClientRect().bottom, top: document.querySelector('dialog.question').getBoundingClientRect().top };`);
    assert.ok(Math.abs(bar.bar - bar.top) <= 1, `below the toolbar: ${JSON.stringify(bar)}`);
    assert.deepEqual(await walk(Key.ARROW_RIGHT, Key.TAB, [Key.SHIFT, Key.TAB], Key.ARROW_LEFT), ['Exit', 'Cancel', 'Exit', 'Cancel']);
    // Save, Find, Select All, Next Conflict and Accept Left of the page behind, and a letter.
    for (const key of ['s', 'f', 'h', 'a']) await pressWith([ctrl], key);
    await pressWith([Key.ALT], Key.ARROW_DOWN);
    await press('x');
    assert.equal((await read()).at, 'Cancel');
    assert.deepEqual(await text(merge), { text: typed, focus: false, find: false });
    assert.equal(await merge.inPage(`return document.querySelectorAll('.mg-box').length;`), 1, 'the conflict is open still');
    assert.equal(onDisk(FILE), conflicted, 'nothing was saved');
    await press(Key.ESCAPE);
    await closed();
    await driver().wait(async () => (await text(merge)).focus, 10_000, 'the text to have the focus again');
    await reveal(merge);
    await driver().wait(async () => (await text(merge)).focus, 10_000, 'the text to keep the focus when the tab is revealed');
    await press(' more');
    await driver().wait(async () => (await text(merge)).text === `${typed} more`, 10_000, 'the caret where it was');
  });

  it('the merge view: its Cancel button asks, and one real click on Exit closes it without another question', async () => {
    await clickOn('.mg-toolbar button[title="Close without writing the file"]');
    await asked();
    await clickOn('.question-confirm');
    await driver().wait(async () => (await mergeTabs()) === 0, TIMEOUT, 'the merge view to close');
    await driver().sleep(1_000);
    assert.equal(await popup(), null, 'no question after the closing');
    assert.match(onDisk(FILE), /^<{7} /m);
  });

  it('the merge view closed by the key of VS Code right after typing: the popup, and Cancel brings the typed text back', async () => {
    await openMerge();
    await typeAtEnd(merge, 'typed');
    await press(' last');
    await closingKeys(ctrl, 'w');
    await driver().wait(async () => (await popup()) !== null, TIMEOUT, 'the popup');
    assert.match(await popup(), /exit without applying changes/);
    await answerPopup('Cancel');
    await driver().wait(async () => (await text(merge).catch(() => null))?.text.endsWith('\ntyped last'), TIMEOUT, 'the typed text in the view that is back');
    assert.equal(await merge.inPage(`return document.querySelectorAll('.mg-box').length;`), 1, 'with its open conflict');
    await closeMergeView('at the end of the case');
    assert.equal(await mergeTabs(), 0);
    git('merge', '--abort');
  });

  /** The comparison of `name`, from a click on its row. */
  const compare = async (name) => {
    await leaveWebview();
    let row;
    await driver().wait(async () => (row = (await rows().catch(() => [])).find((each) => each.label === name)) !== undefined, TIMEOUT, `the row ${name}`);
    await clickRow(row.index);
  };
  const openComparison = async () => {
    for (const name of [ONE, TWO]) put(name, 'first\nSECOND\n');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    over(comparison);
    await compare(ONE);
    await driver().wait(async () => (await titles()).some((title) => title.startsWith(ONE)) && (await text(comparison).catch(() => null))?.text === 'first\nSECOND\n', TIMEOUT, 'the comparison of the first file');
  };

  it('the comparison: another file asks over it while it has typed text; Cancel gives the text back, Discard Edits shows the file', async () => {
    await openComparison();
    await typeAtEnd(comparison, 'typed');
    const { text: typed } = await text(comparison);
    await compare(TWO);
    const seen = await asked();
    assert.match(seen.title, /^The comparison has unsaved edits \(ask-one\.txt .*\)\.$/);
    assert.match(seen.text, /^Discard them to show ask-two\.txt .*\?$/);
    assert.deepEqual(seen.buttons, ['Cancel', 'Discard Edits']);
    for (const key of ['s', 'f', 'a']) await pressWith([ctrl], key);
    assert.deepEqual([(await read()).at, onDisk(ONE)], ['Cancel', 'first\nSECOND\n']);
    await press(Key.ENTER);
    await closed();
    const kept = await text(comparison);
    assert.deepEqual([kept.text, kept.find], [typed, false]);
    await reveal(comparison);
    await driver().wait(async () => (await text(comparison)).focus, 10_000, 'the text to keep the focus when the tab is revealed');
    await compare(TWO);
    await asked();
    await press(Key.ARROW_RIGHT, Key.ENTER);
    await driver().wait(async () => (await titles()).some((title) => title.startsWith(TWO)), TIMEOUT, 'the comparison of the second file');
    assert.equal(onDisk(ONE), 'first\nSECOND\n');
  });

  it('the comparison closed by the key of VS Code right after typing: the popup, and Cancel brings the typed text back', async () => {
    await closeEditors();
    await openComparison();
    await typeAtEnd(comparison, 'typed');
    await press(' last');
    await closingKeys(ctrl, 'w');
    await driver().wait(async () => (await popup()) !== null, TIMEOUT, 'the popup');
    assert.match(await popup(), /The comparison has unsaved edits \(ask-one\.txt .*\)\./);
    await answerPopup('Cancel');
    await driver().wait(async () => (await text(comparison).catch(() => null))?.text.endsWith('typed last'), TIMEOUT, 'the typed text in the comparison that is back');
    await leaveWebview();
    await closingKeys(ctrl, 'w');
    await driver().wait(async () => (await popup()) !== null, TIMEOUT, 'the popup again');
    await answerPopup('Discard Edits');
    await driver().wait(async () => !(await titles()).some((title) => title.startsWith(ONE)), TIMEOUT, 'the comparison to close');
    assert.equal(onDisk(ONE), 'first\nSECOND\n');
  });

  it('is drawn in each theme (when E2E_SHOTS names a folder)', async function () {
    if (!process.env.E2E_SHOTS) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(process.env.E2E_SHOTS, { recursive: true });
    const shot = async (name) => {
      const { size, inView } = await asked();
      console.log(`      ${name}: ${JSON.stringify({ size, inView })}`);
      assert.ok(inView);
      await shoot(name);
      await press(Key.ESCAPE);
      await closed();
    };
    await closeEditors();
    await openComparison();
    await typeAtEnd(comparison, 'typed');
    await inThemes(async (theme) => {
      await compare(TWO);
      await shot(`${theme}-comparison`);
    });
    await compare(TWO);
    await asked();
    await press(Key.ARROW_RIGHT, Key.ENTER);
    await closed();
    git('checkout', '-q', '--', ONE, TWO);
    await closeEditors();
    await openMerge();
    await typeAtEnd(merge, 'typed');
    await inThemes(async (theme) => {
      await clickOn('.mg-toolbar button[title="Close without writing the file"]');
      await shot(`${theme}-merge`);
    });
  });
});
