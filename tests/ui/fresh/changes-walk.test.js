/**
 * E2E-DIF-127 — the changes of all files as one list, with the keys, in a rendered window.
 *
 * @covers REQ-DIF-127, REQ-DIF-055, REQ-DIF-103, REQ-A11Y-001
 *
 * UT-DIF-127 holds the order and IT-DIF-127 the host. What only a rendered window answers: that Alt+Down, Alt+Up and
 * Space reach the next file in the same tab with the focus in the same column, that no press is lost or goes to the
 * wrong file when they come faster than the files open, and what the toolbar says about a skipped file and the end.
 * The list, under a file filter: `wlk-s.txt` staged; `wlk-a.txt` with two changes (the second, lines added after a
 * last line without a newline, has no line in HEAD for the caret), `wlk-b.bin` not text, `wlk-d.txt`; `wlk-n.txt` new.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, dismissModals, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { rows, clickRow, inPage, PAGE } = require('../support/changes-tree');
const question = require('../support/question');
const { themedScreenshots } = require('../support/blame-columns');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const HEAD = { 's.txt': 's1\ns2\n', 'a.txt': 'a1\na2\na3\nlast', 'b.bin': 'one\0two', 'd.txt': 'd1\nd2\nd3\n' };
const WORK = { 's.txt': 's1\nS2\n', 'a.txt': 'a1\nA2\na3\nlast\nadded 5\nadded 6', 'b.bin': 'one\0TWO', 'd.txt': 'd1\nd2\nD3\n', 'n.txt': 'n1\nn2\n' };

const git = (...args) =>
  execFileSync('git', args, { cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
const path = (name) => `wlk/wlk-${name}`;
/** What the index holds of a file; null for no entry. */
const index = (name) => (git('ls-files', '--', path(name)) === '' ? null : git('show', `:${path(name)}`));
const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);
const press = (...keys) => driver().actions().sendKeys(...keys).perform();
const alt = (key) => driver().actions().keyDown(Key.ALT).sendKeys(key).keyUp(Key.ALT).perform();

/** The page: its file, the column with the focus, the caret's line in it, the status, and each block's box. */
const STATE = `
  const contents = [...document.querySelectorAll('#side-by-side .cm-content')];
  const line = document.getSelection().focusNode;
  const at = (line instanceof Element ? line : line?.parentElement)?.closest('.cm-line');
  const focused = contents.indexOf(document.activeElement);
  return {
    file: document.querySelectorAll('#side-by-side .tw-title')[1]?.firstChild?.textContent.split(' — ')[0].replace(/^.*wlk-/, '') ?? null,
    column: focused,
    name: document.activeElement.getAttribute('aria-label'),
    caret: focused >= 0 && at ? at.textContent : null,
    status: document.querySelector('#side-by-side .tw-status').textContent,
    moving: document.getElementById('side-by-side').dataset.moving === 'true',
    opening: [...document.querySelectorAll('#side-by-side .waiting-inline .waiting-label')].map((label) => label.textContent).find((text) => text.startsWith('Opening')) ?? null,
    said: document.querySelector('.waiting-status').textContent,
    boxes: [...document.querySelectorAll('#side-by-side .side-by-side-box-block')].map((box) => box.checked),
  };`;
const state = () => evaluate(STATE);
async function until(test, what) {
  let seen;
  await driver().wait(async () => test(seen = await state()), TIMEOUT, what).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
  });
  return seen;
}

async function clickLine(column, text) {
  await driver().wait(async () => {
    try {
      const line = await evaluate(`return [...document.querySelectorAll('#side-by-side .cm-content')[arguments[0]].querySelectorAll('.cm-line')].find((l) => l.textContent === arguments[1]);`, column, text);
      if (!line) return false;
      await line.click();
      return true;
    } catch {
      return false;
    }
  }, TIMEOUT, `the line ${text} in column ${column}`);
}

/** The label of the selected row of the Changes view. */
const selectedRow = () => inPage(`return document.querySelector('${PAGE} .row[aria-selected="true"] .label')?.textContent ?? null;`);

/** Focus out of the comparison, so what is pending is written. */
async function leave() {
  await leaveWebview();
  for (const container of ['Explorer', 'Commit']) await (await new ActivityBar().getViewControl(container)).openView();
}

/** The fixture's files as at the start (`s.txt` alone staged), and the comparison of `name` opened by a click on its row. */
async function start(name) {
  await leaveWebview();
  await closeEditors();
  git('reset', '-q', '--', 'wlk');
  for (const [file, text] of Object.entries(WORK)) writeFileSync(join(SCRATCH, path(file)), text);
  git('add', '--', path('s.txt'));
  await (await new ActivityBar().getViewControl('Commit')).openView();
  const order = ['wlk-s.txt', 'wlk-a.txt', 'wlk-b.bin', 'wlk-d.txt', 'wlk-n.txt'];
  let seen;
  await driver().wait(async () => {
    seen = (await rows().catch(() => [])).filter((row) => row.kind === 'file');
    return JSON.stringify(seen.map((row) => row.label)) === JSON.stringify(order) && seen.filter((row) => row.staged).length === 1;
  }, TIMEOUT, () => `the rows under the filter: ${JSON.stringify(seen)}`);
  await clickRow(seen.find((row) => row.label === `wlk-${name}`).index);
  await switchToWebviewWith('#side-by-side .side-by-side-box');
  await until((now) => now.file === name, `${name} to open`);
}

describe('E2E-DIF-127 — the changes of all files are one list', function () {
  this.timeout(300_000);

  before(async () => {
    mkdirSync(join(SCRATCH, 'wlk'), { recursive: true });
    for (const [file, text] of Object.entries(HEAD)) writeFileSync(join(SCRATCH, path(file)), text);
    git('add', '--', 'wlk');
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'walk: files', '--', 'wlk');
    // Outside the filter: changed, and never opened.
    writeFileSync(join(SCRATCH, 'outside-the-filter.txt'), 'x\n');
    await ready();
    await closeEditors();
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await runCommandByKeyboard('Focus on Changes View');
    await inPage(`document.querySelector('${PAGE}').focus();`);
    await driver().actions().keyDown(Key.CONTROL).sendKeys('f').keyUp(Key.CONTROL).perform();
    await driver().wait(async () => inPage(`return document.activeElement.closest('.filter-field') !== null;`), TIMEOUT, 'the filter field');
    await press('wlk-*');
  });

  after(async () => {
    await leaveWebview();
    await dismissModals('after E2E-DIF-127');
    await closeEditors();
    // The filter goes, or the next suite of this window finds no row.
    await runCommandByKeyboard('Focus on Changes View');
    await inPage(`document.querySelector('${PAGE}').focus();`);
    await press(Key.ESCAPE);
    await driver().wait(async () => inPage(`return document.querySelector('.filter-field').hidden;`), TIMEOUT, 'the filter to go');
    git('rm', '-rqf', '--cached', '--', 'wlk');
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'walk: done');
    rmSync(join(SCRATCH, 'wlk'), { recursive: true, force: true });
    rmSync(join(SCRATCH, 'outside-the-filter.txt'), { force: true });
  });

  it('Space stages change after change and file after file, past the file that is not text, to the end of the list', async () => {
    await start('a.txt');
    assert.match(await evaluate(`return document.querySelector('#side-by-side .tw-title').title;`), /\nSpace stages the change, Ctrl\+Space the line$/, 'the read-only column names its keys');
    await clickLine(0, 'a2');
    await press(Key.SPACE);
    const second = await until((now) => now.boxes[0] === true, 'the first change staged');
    assert.deepEqual([second.file, second.column, second.caret], ['a.txt', 0, 'last'], 'the caret as near to the lines added at the end as it can be');
    await press(Key.SPACE);
    const next = await until((now) => now.file === 'd.txt', 'd.txt after the last change of a.txt');
    assert.deepEqual([next.column, next.caret, next.status, next.boxes], [0, 'd3', 'Change 1 of 1 · Not staged · Skipped wlk/wlk-b.bin (not text).', [false]]);
    assert.match(next.name, /wlk-d\.txt @ HEAD/, 'the focused column is named after the file now shown');
    assert.match(next.said, /wlk-d\.txt — Local, Change 1 of 1 · Not staged · Skipped/, 'and read out');
    await driver().wait(() => index('a.txt') === WORK['a.txt'], TIMEOUT, () => `a.txt staged: ${JSON.stringify(index('a.txt'))}`);
    // The row of the file shown is selected; the focus stays in the comparison.
    await leaveWebview();
    await driver().wait(() => selectedRow().then((row) => row === 'wlk-d.txt'), TIMEOUT, 'the row of wlk-d.txt selected');
    await themedScreenshots(driver(), 'list233-row');
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    assert.equal((await state()).column, 0, 'the focus is still in the read-only column');
    await press(Key.SPACE);
    const added = await until((now) => now.file === 'n.txt', 'the new file');
    assert.deepEqual([added.column, added.status], [0, 'Change 1 of 1 · Not staged'], 'the empty HEAD column of a new file keeps the focus');
    await press(Key.SPACE);
    const end = await until((now) => now.status.includes('nothing left to stage'), 'the end of the list');
    assert.deepEqual([end.file, end.column, end.status, end.boxes], ['n.txt', 0, 'Change 1 of 1 · Staged · There is nothing left to stage below.', [true]]);
    assert.equal(end.said, 'There is nothing left to stage below.');
    await leave();
    await driver().wait(() => index('d.txt') === WORK['d.txt'] && index('n.txt') === WORK['n.txt'], TIMEOUT, 'd.txt and n.txt staged');
    assert.equal(index('b.bin'), HEAD['b.bin']);
  });

  it('Space on a staged change unstages it and stays', async () => {
    await start('a.txt');
    await clickLine(0, 'a2');
    await press(Key.SPACE);
    await until((now) => now.boxes[0] === true, 'staged');
    await alt(Key.UP);
    await until((now) => now.caret === 'a2', 'back on the first change');
    await press(Key.SPACE);
    const seen = await until((now) => now.boxes[0] === false, 'unstaged');
    assert.deepEqual([seen.file, seen.caret], ['a.txt', 'a2']);
  });

  it('Alt+Up and Alt+Down go through every change of every file, the staged ones too, and stop at both ends', async () => {
    await start('d.txt');
    // In the working tree's column: the focus stays there, from file to file.
    await clickLine(1, 'D3');
    const steps = [];
    for (const [file, caret] of [['a.txt', 'added 5'], ['a.txt', 'A2'], ['s.txt', 'S2']]) {
      await alt(Key.UP);
      const seen = await until((now) => now.file === file && now.caret === caret, `${file} at ${caret}`);
      steps.push([seen.column, seen.boxes.length]);
    }
    assert.deepEqual(steps, [[1, 2], [1, 2], [1, 1]]);
    await alt(Key.UP);
    const first = await until((now) => now.status.includes('first change'), 'the start of the list');
    assert.deepEqual([first.file, first.column, first.status], ['s.txt', 1, 'Change 1 of 1 · Staged · This is the first change of the Changes list.']);
    for (const [file, caret] of [['a.txt', 'A2'], ['a.txt', 'added 5'], ['d.txt', 'D3'], ['n.txt', 'n1']]) {
      await alt(Key.DOWN);
      await until((now) => now.file === file && now.caret === caret && now.column === 1, `${file} at ${caret}`);
    }
    await alt(Key.DOWN);
    const last = await until((now) => now.status.includes('last change'), 'the end of the list');
    assert.deepEqual([last.file, last.column, last.status], ['n.txt', 1, 'Change 1 of 1 · Not staged · This is the last change of the Changes list.']);
    // The control: the moves staged nothing, and typing still goes to the file.
    await leave();
    assert.equal(index('a.txt'), HEAD['a.txt']);
  });

  it('loses no press and stages nothing in the wrong file when Space comes faster than the files open', async () => {
    await start('a.txt');
    await clickLine(0, 'a2');
    // a.txt twice, d.txt, n.txt: one burst, the last three before the next file is there.
    await press(Key.SPACE, Key.SPACE, Key.SPACE, Key.SPACE);
    const end = await until((now) => now.status.includes('nothing left to stage'), 'the end of the list');
    assert.deepEqual([end.file, end.boxes], ['n.txt', [true]]);
    await leave();
    for (const name of ['a.txt', 'd.txt', 'n.txt']) {
      await driver().wait(() => index(name) === WORK[name], TIMEOUT, () => `${name}: ${JSON.stringify(index(name))}`);
    }
  });

  it('keeps the file when its last box is ticked with the mouse', async () => {
    await start('d.txt');
    await driver().findElement(By.css('#side-by-side .side-by-side-box-block')).click();
    await until((now) => now.boxes[0] === true, 'the box ticked');
    // A step along the list would have begun with the click: the answer to a step asked for now comes after it.
    await clickLine(1, 'D3');
    await alt(Key.DOWN);
    await until((now) => now.file === 'n.txt', 'one press, one file on');
  });

  it('asks before it leaves an unsaved edit: Cancel stays, and Space stays without a question', async () => {
    await start('d.txt');
    await clickLine(1, 'D3');
    await press(Key.END, ' x');
    await until((now) => now.caret === 'D3 x', 'Space and x typed in the working tree column');
    await clickLine(0, 'd3');
    await press(Key.SPACE);
    const held = await until((now) => now.status.includes('Save your edits first'), 'Space says to save');
    assert.deepEqual([held.file, held.column, held.status], ['d.txt', 0, 'Change 1 of 1 · Staged · Save your edits first: Space stages only what is saved.']);
    await clickLine(1, 'D3 x');
    await alt(Key.UP);
    await until((now) => now.opening === 'Opening the file before…', 'the toolbar says which file opens');
    question.over(question.pageOf('#side-by-side .side-by-side-box'));
    await question.asked();
    await question.press(Key.ENTER);
    await question.closed();
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await until((now) => now.file === 'd.txt' && now.column === 1 && now.caret === 'D3 x', 'the edit and the focus kept');
    await alt(Key.DOWN);
    await question.asked();
    await question.press(Key.ARROW_RIGHT, Key.ENTER);
    question.over();
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await until((now) => now.file === 'n.txt' && now.column === 1, 'the next file, the focus in the same column');
    // Nothing of the file before is left to undo in this one.
    await driver().actions().keyDown(Key.CONTROL).sendKeys('z').keyUp(Key.CONTROL).perform();
    await press('y');
    await until((now) => now.caret === 'yn1', 'typed into the new file as it was');
    await driver().actions().keyDown(Key.CONTROL).sendKeys('z').keyUp(Key.CONTROL).perform();
    await until((now) => now.caret === 'n1', 'and undone');
  });

  it('tells the host the last text typed before it asks for the next file, so one answer is enough', async () => {
    await start('s.txt');
    await clickLine(1, 'S2');
    // The report of an edit after the first one waits 200 ms: the step begins in the same turn that finds it waiting.
    const seen = await evaluate(`
      document.execCommand('insertText', false, 'x');
      return (async () => {
        while (document.body.dataset.reporting !== 'pending') {
          document.execCommand('insertText', false, 'x');
          await new Promise((resolve) => setTimeout(resolve));
        }
        document.querySelector('#side-by-side .tw-toolbar button[aria-label="Next Change"]').click();
        return { reporting: document.body.dataset.reporting ?? null, moving: document.getElementById('side-by-side').dataset.moving };
      })();`);
    assert.deepEqual(seen, { reporting: null, moving: 'true' });
    question.over(question.pageOf('#side-by-side .side-by-side-box'));
    await question.asked();
    await question.press(Key.ARROW_RIGHT, Key.ENTER);
    question.over();
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await until((now) => now.file === 'a.txt' && !now.moving, 'the next file after one answer');
    assert.equal(readFileSync(join(SCRATCH, path('s.txt')), 'utf8'), WORK['s.txt']);
  });

  it('takes no write while the next file opens, and waits for one step of Next Change', async () => {
    await start('s.txt');
    await clickLine(1, 'S2');
    await press(Key.END, ' x');
    await until((now) => now.caret === 'S2 x', 'typed');
    await alt(Key.DOWN);
    await until((now) => now.moving && now.opening === 'Opening the next file…', 'the question of the step');
    // The question is up: the page waits for the next file. What these write would go into it.
    const click = (selector) => evaluate(`document.querySelector(arguments[0]).click();`, selector);
    await click('#side-by-side .tw-toolbar button[aria-label="Copy to Right"]');
    const dropped = await until((now) => now.status.endsWith('Opening: wait for the next file'), 'the copy dropped, and why');
    assert.ok(dropped.file === 's.txt', 'the file is still shown');
    // The question has the focus, so the column is read by its lines.
    assert.deepEqual(await evaluate(`return [...document.querySelectorAll('#side-by-side .cm-content')[1].querySelectorAll('.cm-line')].map((line) => line.textContent);`),
      ['s1', 'S2 x', ''], 'the working tree column is as it was');
    await evaluate(`const content = document.querySelectorAll('#side-by-side .cm-content')[1];
      content.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }));`);
    for (let each = 0; each < 3; each++) await click('#side-by-side .tw-toolbar button[aria-label="Next Change"]');
    question.over(question.pageOf('#side-by-side .side-by-side-box'));
    await question.asked();
    await question.press(Key.ARROW_RIGHT, Key.ENTER);
    question.over();
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    // a.txt at its first change, then one step of the three pressed meanwhile; no step to d.txt after it.
    const settled = await until((now) => now.file === 'a.txt' && !now.moving, 'a.txt with no step left');
    assert.deepEqual([settled.caret, settled.column], ['added 5', 1]);
    assert.equal(readFileSync(join(SCRATCH, path('s.txt')), 'utf8'), WORK['s.txt'], 'Ctrl+S saved nothing');
  });

  it('opens Show Diff of the selected row by Ctrl+D, and goes on along the list from there', async () => {
    await start('s.txt');
    await closeEditors();
    await runCommandByKeyboard('Focus on Changes View');
    await inPage(`document.querySelector('${PAGE}').focus();`);
    assert.equal(await selectedRow(), 'wlk-s.txt');
    await driver().actions().keyDown(Key.CONTROL).sendKeys('d').keyUp(Key.CONTROL).perform();
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await until((now) => now.file === 's.txt', 's.txt');
    await clickLine(1, 'S2');
    await alt(Key.DOWN);
    await until((now) => now.file === 'a.txt', 'the next file of the list');
  });

  it('in Unstaged Changes Only, Space takes only saved text', async () => {
    await start('d.txt');
    await evaluate(`document.querySelector('#side-by-side .tw-toolbar button[aria-label="Unstaged Changes Only"]').click();`);
    await leaveWebview();
    await switchToWebviewWith('#side-by-side:not(:has(.side-by-side-box)) .side-by-side-from-b');
    await clickLine(1, 'D3');
    await press(Key.END, ' x');
    await clickLine(0, 'd3');
    await press(Key.SPACE);
    const held = await until((now) => now.status.includes('Save your edits first'), 'Space says to save');
    assert.deepEqual([held.file, held.caret], ['d.txt', 'd3']);
    assert.equal(index('d.txt'), HEAD['d.txt']);
  });

  it('in Unstaged Changes Only, Space does what the arrow does and goes on in the same way', async () => {
    await start('a.txt');
    await evaluate(`document.querySelector('#side-by-side .tw-toolbar button[aria-label="Unstaged Changes Only"]').click();`);
    await leaveWebview();
    await switchToWebviewWith('#side-by-side:not(:has(.side-by-side-box)) .side-by-side-from-b');
    await clickLine(0, 'a2');
    await press(Key.SPACE, Key.SPACE);
    const next = await until((now) => now.file === 'd.txt', 'd.txt after both changes of a.txt');
    assert.deepEqual([next.column, next.caret, next.status], [0, 'd3', 'Change 1 of 1 · Not staged · Skipped wlk/wlk-b.bin (not text).']);
    assert.equal(index('a.txt'), WORK['a.txt']);
  });

  it('stops at the notice of a file that is too large, and the next press goes on and does not load it', async () => {
    await start('d.txt');
    await leaveWebview();
    // Over the window's 1 MB; it comes to the list while the comparison is open.
    const large = join(SCRATCH, path('l.txt'));
    try {
      writeFileSync(large, `${'x'.repeat(99)}\n`.repeat(15_000));
      await driver().wait(async () => (await rows().catch(() => [])).some((row) => row.label === 'wlk-l.txt'), TIMEOUT, 'the row of wlk-l.txt');
      await switchToWebviewWith('#side-by-side .side-by-side-box');
      await clickLine(0, 'd3');
      await press(Key.SPACE);
      const notice = () => evaluate(`const at = document.querySelector('#side-by-side .side-by-side-too-large'); return at === null ? null : at === document.activeElement;`);
      await driver().wait(async () => (await notice()) === true, TIMEOUT, 'the notice with the focus, not its button');
      await press(Key.SPACE);
      const next = await until((now) => now.file === 'n.txt', 'the file after it');
      assert.deepEqual([next.column, await notice()], [0, null]);
      assert.equal(index('l.txt'), null, 'nothing of the large file is staged');
    } finally {
      rmSync(large, { force: true });
    }
  });

  it('shows the skipped file and the end of the list in three themes (screenshots)', async () => {
    await start('a.txt');
    await clickLine(1, 'added 5');
    await alt(Key.DOWN);
    await until((now) => now.status.includes('Skipped'), 'the skipped file');
    await leaveWebview();
    await themedScreenshots(driver(), 'list233-skipped');
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await clickLine(1, 'D3');
    await alt(Key.DOWN);
    await until((now) => now.file === 'n.txt', 'n.txt');
    await alt(Key.DOWN);
    await until((now) => now.status.includes('last change'), 'the end');
    await leaveWebview();
    await themedScreenshots(driver(), 'list233-end');
  });
});
