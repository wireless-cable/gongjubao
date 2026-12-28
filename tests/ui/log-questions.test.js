/**
 * E2E-NTF-024 — the questions over the Log, the History, the rebase editor, and Force Push over the Branches view, by their keys, in
 * a real window.
 *
 * @covers REQ-NTF-021, REQ-RWR-004, REQ-RWR-010, REQ-RWR-045, REQ-SYN-035, REQ-HIS-021
 *
 * For each page: where the focus is at the start, what Escape, a key and one real click do, read from git and the disk. With
 * `E2E_SHOTS` naming a folder, screenshots per theme go there.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, EditorView, InputBox, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, closingKeys, dismissModals, leaveWebview, openGitPanel, openInEditor, rightClickRowContaining, runCommandByKeyboard, skipBecause, switchToWebviewWith, type } = require('./support/chrome');
const { pickFromOpenMenu } = require('./support/native-menu');
const { treePage } = require('./support/tree-page');
const { over, press, pressWith, read, asked, closed, walk, inWindow, shoot, inThemes } = require('./support/question');

const REPO = resolve('tests/workspaces/scratch');
const FILE = 'ask.txt';
const TIMEOUT = 30_000;
const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args], {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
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
const log = pageOf('#scroller[role="grid"]');
const history = pageOf('#rows[role="listbox"]');
const editor = pageOf('table.rebase-plan');
const branches = treePage('branches');
const head = () => git('rev-parse', 'HEAD').trim();
const clickOn = async (selector) => driver().actions().move({ ...await inWindow(selector), duration: 0 }).press().release().perform();

describe('E2E-NTF-024 — the questions over the Log, the History and the rebase editor', function () {
  this.timeout(300_000);
  const tall = async (on) => {
    await leaveWebview();
    const height = () => driver().executeScript(`return document.querySelector('.part.panel').getBoundingClientRect().height > innerHeight * 0.7;`);
    if ((await height()) !== on) await runCommandByKeyboard('View: Toggle Maximized Panel');
    await driver().wait(async () => (await height()) === on, 10_000, 'the height of the panel');
  };
  const pick = async (page, row, entry) => {
    over(page);
    await driver().wait(() => page.inPage(`return [...document.querySelectorAll('.row')].some((row) => row.textContent.includes(arguments[0]));`, row).catch(() => false), TIMEOUT, `the row ${row}`);
    await switchToWebviewWith(page.PAGE);
    await rightClickRowContaining(row);
    await leaveWebview();
    await pickFromOpenMenu(entry, `the row ${row}`);
  };
  const forcePush = async () => {
    over(branches);
    await runCommandByKeyboard('GongJuBao: Force Push…');
    await InputBox.create(TIMEOUT);
    await type(Key.ENTER);
  };
  const make = () => {
    git('checkout', '-q', '-B', 'e2e-ask-log', 'main');
    for (const name of ['one', 'two', 'three']) {
      writeFileSync(join(REPO, FILE), `${name}\n`);
      git('add', FILE);
      git('commit', '-q', '--no-gpg-sign', '-m', `ask ${name}`);
    }
  };
  const openEditor = async (from = 'ask two') => {
    await pick(log, from, 'Interactively Rebase from Here…');
    over(editor);
    await driver().wait(() => editor.inPage(`return document.hasFocus() && document.activeElement.matches('tr');`).catch(() => false), TIMEOUT, 'the rebase editor to have the focus');
  };
  const subjects = () => editor.inPage(`return [...document.querySelectorAll('table.rebase-plan tr')].slice(1).map((row) => row.cells[2].textContent);`).catch(() => []);

  before(async () => {
    make();
    await ready();
    await openGitPanel();
    await tall(true);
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
    await dismissModals('after E2E-NTF-024');
    await tall(false);
    await closeEditors();
    git('checkout', '-q', '--force', 'main');
    git('branch', '-q', '-D', 'e2e-ask-log');
    if (git('ls-remote', 'origin', 'refs/heads/e2e-ask-log').trim()) git('push', '-q', 'origin', '--delete', 'e2e-ask-log');
  });

  it('Drop Commits over the Log: the focus is on Cancel; Escape keeps the commit, Right and Enter drop it', async () => {
    const before = head();
    await pick(log, 'ask three', 'Drop Commits');
    const seen = await asked();
    assert.deepEqual([seen.title, seen.buttons, seen.ring, seen.sign], ['Do you want to drop 1 commit from the e2e-ask-log branch?', ['Cancel', 'Drop Commits'], 'solid', 'warning']);
    assert.deepEqual(await walk(Key.ARROW_RIGHT, Key.TAB, Key.TAB), ['Drop Commits', 'Cancel', 'Drop Commits']);
    await press(Key.ESCAPE);
    await closed();
    assert.equal(head(), before);
    await pick(log, 'ask three', 'Drop Commits');
    await asked();
    await press(Key.ARROW_RIGHT, Key.ENTER);
    await closed();
    await driver().wait(() => git('log', '-1', '--format=%s').trim() === 'ask two', TIMEOUT, 'the commit to go');
    make();
  });

  it('in a low panel a long branch name leaves the text and the buttons in view, and a panel without room for them asks in the popup', async () => {
    const name = `e2e-ask-${'long-name-'.repeat(20)}end`;
    const panel = () => driver().executeScript(`return document.querySelector('.part.panel').getBoundingClientRect().height;`);
    /** Drags the edge of the panel until it has this height. */
    const low = async (height) => {
      await leaveWebview();
      const edge = await driver().executeScript(`
        const top = document.querySelector('.part.panel').getBoundingClientRect().top;
        return [...document.querySelectorAll('.monaco-sash.horizontal')].find((each) => { const box = each.getBoundingClientRect(); return Math.abs((box.top + box.bottom) / 2 - top) <= 4 && box.width > 300; });`);
      const by = Math.round(await panel()) - height;
      await driver().actions().move({ origin: edge }).press().move({ origin: 'pointer', x: 0, y: Math.round(by / 2) }).move({ origin: 'pointer', x: 0, y: by - Math.round(by / 2) }).release().perform();
      await driver().wait(async () => Math.abs((await panel()) - height) <= 3, 10_000, `the panel to be ${height} high`);
    };
    const popup = () => driver().executeScript(`return document.querySelector('.monaco-dialog-box')?.textContent ?? null;`);
    git('checkout', '-q', '-b', name);
    await tall(false);
    const start = Math.round(await panel());
    try {
      for (const height of [240, 180, 100]) {
        await low(height);
        await forcePush();
        if (height === 100) {
          await driver().wait(async () => (await popup()) !== null, TIMEOUT, 'the popup');
          const said = await popup();
          assert.ok(said.includes(name) && said.includes('It may overwrite commits at the remote.') && said.includes('Force Push'), said);
        } else {
          const { title, size, buttons, inView } = await asked();
          const text = await branches.inPage(`
            const [text, body] = ['#question-text', '.question-body'].map((each) => document.querySelector(each).getBoundingClientRect());
            return { line: parseFloat(getComputedStyle(document.querySelector('#question-text')).fontSize), seen: Math.min(text.bottom, body.bottom, innerHeight) - Math.max(text.top, body.top, 0), fromTop: text.top - body.top };`);
          console.log(`      ${height}: ${JSON.stringify({ size, text })}`);
          assert.ok(title.includes(name));
          assert.deepEqual([buttons, inView], [['Cancel', 'Force Push'], true], `the buttons and the title at ${height}`);
          assert.ok(text.seen >= text.line && text.fromTop >= 0, `the first line of the text at ${height}: ${JSON.stringify(text)}`);
        }
        if (process.env.E2E_SHOTS) {
          await leaveWebview();
          mkdirSync(process.env.E2E_SHOTS, { recursive: true });
          writeFileSync(join(process.env.E2E_SHOTS, `low-${height}-window.png`), await driver().takeScreenshot(), 'base64');
        }
        await press(Key.ESCAPE);
        if (height === 100) await driver().wait(async () => (await popup()) === null, TIMEOUT, 'the popup to close');
        else await closed();
      }
    } finally {
      await low(start);
      await tall(true);
      git('checkout', '-q', 'e2e-ask-log');
      git('branch', '-q', '-D', name);
    }
  });

  it('the rebase editor: Escape on a changed plan asks over it, Escape again goes back to the plan, and one real click discards it', async () => {
    await openEditor();
    await pressWith([Key.ALT], Key.ARROW_DOWN);
    await driver().wait(async () => (await subjects()).join() === 'ask three,ask two', TIMEOUT, 'the row to move');
    await driver().wait(() => editor.inPage(`return document.hasFocus() && document.activeElement.matches('tr');`).catch(() => false), TIMEOUT, 'the plan to have the focus');
    await press(Key.ESCAPE);
    const seen = await asked('Continue Rebasing');
    assert.deepEqual([seen.title, seen.buttons], ['Discard changes and cancel rebase?', ['Continue Rebasing', 'Discard']]);
    await press(Key.ESCAPE);
    await closed();
    assert.deepEqual(await subjects(), ['ask three', 'ask two']);
    await press(Key.ESCAPE);
    await asked('Continue Rebasing');
    await clickOn('.question-confirm');
    await driver().wait(async () => (await new EditorView().getOpenEditorTitles()).every((title) => !title.startsWith('Rebasing Commits')), TIMEOUT, 'the editor to close');
    assert.equal(git('log', '--format=%s', 'main..').trim(), 'ask three\nask two\nask one');
  });

  it('Force Push over the Branches view: the focus is on Cancel, and the list has the commits that it drops', async () => {
    git('push', '-q', 'origin', 'e2e-ask-log');
    const there = head();
    git('reset', '-q', '--hard', 'HEAD~1');
    await forcePush();
    const seen = await asked();
    assert.deepEqual([seen.title, seen.buttons, seen.files.map((line) => line.replace(/^\S+\s+/, ''))], ['Force push e2e-ask-log to origin?', ['Cancel', 'Force Push'], ['ask three']]);
    await press(Key.ENTER);
    await closed();
    assert.ok(git('ls-remote', 'origin', 'refs/heads/e2e-ask-log').startsWith(there));
    await forcePush();
    await asked();
    await press(Key.ARROW_RIGHT, Key.ENTER);
    await closed();
    await driver().wait(() => git('ls-remote', 'origin', 'refs/heads/e2e-ask-log').startsWith(head()), TIMEOUT, 'the push');
    make();
  });

  /** The History of the file with the commit `row`. It reads git again only for another editor or for Show History, not for a commit. */
  const openHistory = async (row = 'ask one') => {
    await tall(false);
    await openInEditor(FILE, TIMEOUT);
    await (await new ActivityBar().getViewControl('Commit')).openView();
    over(history);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await driver().wait(() => history.inPage(`return [...document.querySelectorAll('.row')].some((row) => row.textContent.includes(arguments[0]));`, row).catch(() => false), 8_000).catch(() => false)) return;
      await runCommandByKeyboard('GongJuBao: Show History');
    }
    assert.fail(`the History did not list ${row}`);
  };

  it('Get Version over the History: the focus is on Cancel, which Enter presses; one real click writes the file', async () => {
    await openHistory();
    await pick(history, 'ask one', 'Get Version');
    const seen = await asked();
    assert.match(seen.title, /^Overwrite ask\.txt in the working tree with its content at [0-9a-f]{8}\?$/);
    assert.deepEqual([seen.text, seen.buttons], ['Local changes to this file will be lost.', ['Cancel', 'Overwrite']]);
    await press(Key.ENTER);
    await closed();
    assert.equal(readFileSync(join(REPO, FILE), 'utf8'), 'three\n');
    await pick(history, 'ask one', 'Get Version');
    await asked();
    await clickOn('.question-confirm');
    await closed();
    await driver().wait(() => readFileSync(join(REPO, FILE), 'utf8') === 'one\n', TIMEOUT, 'the file');
    git('checkout', '-q', '--', FILE);
  });

  it('a mouse press in a long diff of the History keeps its place, and a drag selects the lines', async () => {
    writeFileSync(join(REPO, FILE), Array.from({ length: 300 }, (_, at) => `line ${at}\n`).join(''));
    git('commit', '-q', '--no-gpg-sign', '-am', 'ask long');
    try {
      await openHistory('ask long');
      await history.inPage(`[...document.querySelectorAll('.row')].find((row) => row.textContent.includes('ask long')).click();`);
      await driver().wait(() => history.inPage(`return document.querySelectorAll('.diff-line').length > 250;`), TIMEOUT, 'the diff');
      const top = () => history.inPage(`return document.querySelector('.diff-line:nth-child(200)').getBoundingClientRect().top;`);
      await history.inPage(`document.querySelector('.diff-line:nth-child(200)').scrollIntoView({ block: 'center' });`);
      const before = await top();
      const [from, to] = [await inWindow('.diff-line:nth-child(200)'), await inWindow('.diff-line:nth-child(202)')];
      await driver().actions().move({ ...from, duration: 0 }).press().move({ ...to, duration: 100 }).release().perform();
      assert.equal(await top(), before);
      assert.match(await history.inPage('return getSelection().toString();'), /line \d+[^]*line \d+/);
    } finally {
      make();
    }
  });

  // Of its own, so it comes after the others: mocha runs the cases of a group before its inner groups.
  describe('in each theme', () => {
    it('is drawn in each theme (when E2E_SHOTS names a folder)', async function () {
      if (!process.env.E2E_SHOTS) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
      mkdirSync(process.env.E2E_SHOTS, { recursive: true });
      make();
      git('push', '-q', '--force', 'origin', 'e2e-ask-log');
      // Two commits that the remote does not have, since Reset and Rebase refuse one that it has; a force push drops its own two.
      git('reset', '-q', '--soft', 'HEAD~2');
      git('commit', '-q', '--no-gpg-sign', '-m', 'ask two again');
      writeFileSync(join(REPO, FILE), 'four\n');
      git('commit', '-q', '--no-gpg-sign', '-am', 'ask three again');
      await closeEditors();
      const shot = async (name, at) => {
        const { size, inView } = await asked(at);
        console.log(`      ${name}: ${JSON.stringify({ size, inView })}`);
        await shoot(name);
        await press(Key.ESCAPE);
        await closed();
      };
      await openHistory();
      await openGitPanel();
      over(log);
      await inThemes(async (theme) => {
        await tall(true);
        await pick(log, 'ask two again', 'Reset Current Branch to Here…');
        await InputBox.create(TIMEOUT);
        await type('Hard');
        await type(Key.ENTER);
        await shot(`${theme}-reset-hard`);
        await forcePush();
        await shot(`${theme}-force-push`);
        await tall(false);
        await pick(history, 'ask one', 'Get Version');
        await shot(`${theme}-get-version`);
        await openEditor('ask two again');
        await pressWith([Key.ALT], Key.ARROW_DOWN);
        await driver().wait(async () => (await subjects())[0] === 'ask three again', TIMEOUT, 'the row to move');
        await driver().wait(() => editor.inPage(`return document.hasFocus() && document.activeElement.matches('tr');`).catch(() => false), TIMEOUT, 'the plan to have the focus');
        await press(Key.ESCAPE);
        await shot(`${theme}-rebase-editor`, 'Continue Rebasing');
        await press(Key.ESCAPE);
        await asked('Continue Rebasing');
        await press(Key.ARROW_RIGHT);
        await closingKeys(Key.ENTER);
        await driver().wait(async () => (await new EditorView().getOpenEditorTitles()).every((title) => !title.startsWith('Rebasing Commits')), TIMEOUT, 'the editor to close');
        over(log);
      });
    });
  });
});
