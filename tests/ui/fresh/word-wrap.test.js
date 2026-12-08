/**
 * E2E-DIF-108 — word wrap in the diff and merge tabs, in a real window.
 *
 * @covers REQ-DIF-107
 *
 * Without the page's own handling, a plain Alt+Z in any of the three tabs does nothing at all (no wrap in the page,
 * no setting written, the text editor behind it not toggled; the control, Alt+Z in that text editor, wraps it).
 * What this holds, with real key presses: Alt+Z wraps the side-by-side diff, its wrapped line is taller, the bands,
 * the scroll sync and the block box follow the lines as drawn, and the line in the middle stays there; the override
 * holds for a three-pane tab opened after it, whose colours reach the lines in view far down a wrapped file; Alt+Z
 * turns every tab off together; the merge view takes it too; none of it writes `editor.wordWrap`. Then a
 * per-language setting (`[plaintext]`: `wordWrapColumn` at 20) drops the override, wraps the open merge view at 20
 * characters, and leaves a JavaScript file's three-pane tab unwrapped.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);
const driver = () => VSBrowser.instance.driver;
const altZ = () => driver().actions().keyDown(Key.ALT).sendKeys('z').keyUp(Key.ALT).perform();
const USER = () => join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
const FOLDER = join(SCRATCH, '.vscode', 'settings.json');
/** Every `editor.wordWrap…` key in the user's and the folder's settings: Alt+Z must add none. */
const written = () => [USER(), FOLDER].flatMap((file) => (existsSync(file) ? readFileSync(file, 'utf8').match(/"editor\.wordWrap[^"]*"/g) ?? [] : []));

const LONG_A = 'alpha '.repeat(100).trim();
const LONG_B = 'beta '.repeat(120).trim();
const TWENTY = 'abcdefghij'.repeat(2);
const TWENTY_ONE = `${TWENTY}k`;
const numbered = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`);
/** HEAD: a long line 2, then lines 3 to 80. The working tree changes line 3 and adds a long line after line 4. */
const HEAD_TEXT = ['line 1', LONG_A, ...numbered(3, 80)].join('\n') + '\n';
const WORK_TEXT = ['line 1', LONG_A, 'CHANGED 3', 'line 4', LONG_B, ...numbered(5, 80)].join('\n') + '\n';
/** 200 long JavaScript lines, so a wrapped pane is many times taller than its line count says. */
const script = (mark) => Array.from({ length: 200 }, (_, index) =>
  `const value${index} = '${mark}${'word '.repeat(60)}'; // ${index}`).join('\n') + '\n';

/** A CodeMirror page's columns as drawn, against the band layer: arguments[0] the columns, arguments[1] the texts named. */
const CODEMIRROR = `
  const columns = [...document.querySelectorAll(arguments[0])];
  const origin = (document.querySelector('#side-by-side .side-by-side-arrows') ?? document.body).getBoundingClientRect().top;
  const find = (column, text) => [...(columns[column]?.querySelectorAll('.cm-line') ?? [])].find((line) => line.textContent === text);
  const rect = (element) => { if (!element) return null; const r = element.getBoundingClientRect(); return { top: r.top - origin, bottom: r.bottom - origin, height: r.height }; };
  const lines = {};
  for (const [name, text] of Object.entries(arguments[1])) lines[name] = columns.map((_, column) => rect(find(column, text)));
  const scroller = (column) => columns[column]?.querySelector('.cm-scroller');
  return {
    wrapping: columns.map((column) => column.querySelector('.cm-content')?.classList.contains('cm-lineWrapping') ?? false),
    content: columns.map((column) => { const c = column.querySelector('.cm-content'); return c && { width: Math.round(c.getBoundingClientRect().width), flex: getComputedStyle(c).flex, maxWidth: getComputedStyle(c).maxWidth, basis: c.style.flexBasis, scroller: Math.round(column.querySelector('.cm-scroller').clientWidth) }; }),
    lines,
    middle: columns.map((_, column) => { const s = scroller(column); if (!s) return null; const r = s.getBoundingClientRect(); return (r.top + r.bottom) / 2 - origin; }),
    bands: [...document.querySelectorAll('#side-by-side .tw-link path')].map(rect),
    blockBoxes: [...document.querySelectorAll('#side-by-side .side-by-side-box-block')].map(rect),
  };`;

describe('E2E-DIF-108 — word wrap in the diff and merge tabs', function () {
  this.timeout(400_000);
  const TEXT = 'word-wrap.txt';
  const JS = 'word-wrap.js';
  const MERGE = 'word-wrap-merge.txt';
  const BRANCH = 'word-wrap-theirs';
  let original;
  const readSideBySide = (step) => driver().executeScript(CODEMIRROR, '#side-by-side .cm-editor', { one: 'line 1', longA: LONG_A, three: 'line 3', changed: 'CHANGED 3', fifty: 'line 50' })
    .then((seen) => { console.log(`E2E-DIF-108 sideBySide ${step}: ${JSON.stringify(seen)}`); return seen; });
  const untilSideBySide = (step, test, message) => driver().wait(async () => {
    const seen = await driver().executeScript(CODEMIRROR, '#side-by-side .cm-editor', { one: 'line 1', longA: LONG_A, three: 'line 3', changed: 'CHANGED 3', fifty: 'line 50' });
    return test(seen) ? seen : false;
  }, TIMEOUT, message).catch(async (error) => { await readSideBySide(`${step}, given up`); throw error; });
  /** The control for Alt+Z reaching the command and not the text: no line of the page gained a `z` (none of the texts has one). */
  const typed = () => driver().executeScript(`return [...document.querySelectorAll('.cm-line')].map((line) => line.textContent).filter((text) => text.includes('z'));`);
  const near = (a, b, within, what) => assert.ok(a !== null && b !== null && Math.abs(a - b) <= within, `${what}: ${a} against ${b}`);

  before(async () => {
    original = readFileSync(USER(), 'utf8');
    writeFileSync(join(SCRATCH, TEXT), HEAD_TEXT);
    writeFileSync(join(SCRATCH, JS), script('base '));
    git('add', TEXT, JS);
    commit('word wrap: base');
    writeFileSync(join(SCRATCH, TEXT), WORK_TEXT);
    writeFileSync(join(SCRATCH, JS), script('staged '));
    git('add', JS);
    writeFileSync(join(SCRATCH, JS), script('local '));
    await ready();
    await closeEditors();
  });
  afterEach(async () => {
    await leaveWebview();
    await closeEditors().catch(() => undefined);
  });
  after(async () => {
    await leaveWebview();
    writeFileSync(USER(), original);
    await closeEditors().catch(() => undefined);
    try { git('merge', '--abort'); } catch { /* none */ }
    try { git('branch', '-D', BRANCH); } catch { /* none */ }
    for (const file of [TEXT, JS, MERGE]) {
      rmSync(join(SCRATCH, file), { force: true });
      try { git('rm', '-q', '--cached', '--', file); } catch { /* not tracked */ }
    }
    try { commit('word wrap: done'); } catch { /* nothing */ }
  });

  it('Alt+Z wraps the side-by-side diff: taller lines, bands, scroll sync and the block box as drawn, the middle kept', async () => {
    await openInEditor(TEXT, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .side-by-side-box-block');
    let seen = await untilSideBySide('opened', (now) => now.lines.fifty.every(Boolean) || now.lines.one.every(Boolean), 'the diff never drew its lines');
    assert.deepEqual(seen.wrapping, [false, false], 'wrapped before Alt+Z (editor.wordWrap is off)');
    const lineHeight = seen.lines.one[1].height;
    assert.ok(Math.abs(seen.lines.longA[1].height - lineHeight) < 1, `the control: the long line is one row before Alt+Z: ${JSON.stringify(seen.lines.longA)}`);
    // Line 50 of the working tree in the middle, by a real click into the column and a scroll there.
    await (await driver().findElements(By.css('#side-by-side .cm-content')))[1].click();
    // Again until it is there, each scroll awaited: CodeMirror draws line 50 only once it is near the view.
    const SCROLL = `const s = document.querySelectorAll('#side-by-side .cm-scroller')[1];
      const line = [...s.querySelectorAll('.cm-line')].find((l) => l.textContent === 'line 50') ?? null;
      if (line) s.scrollTop += line.getBoundingClientRect().top - (s.getBoundingClientRect().top + s.clientHeight / 2);
      else s.scrollTop = s.scrollHeight / 2;`;
    const centred = (now) => now.lines.fifty[1] && Math.abs(now.lines.fifty[1].top - now.middle[1]) < lineHeight;
    for (let tries = 0; tries < 20 && !centred(seen); tries++) {
      await driver().executeScript(SCROLL);
      await driver().sleep(150);
      seen = await readSideBySide('scrolling');
    }
    seen = await untilSideBySide('scrolled', centred, 'line 50 never reached the middle');
    const before = seen.lines.fifty[1].top;
    await altZ();
    seen = await untilSideBySide('Alt+Z', (now) => now.wrapping.every(Boolean), 'Alt+Z did not wrap both columns');
    // 1. The long line is several rows now, in both columns.
    // The re-placing: line 50 stays in the middle (it moves by the wrapped rows above it otherwise).
    seen = await untilSideBySide('wrapped', (now) => now.lines.fifty[1] && now.lines.fifty[0] && Math.abs(now.lines.fifty[1].top - before) <= lineHeight,
      `line 50 did not stay at ${before} in the working tree after the wrap`);
    assert.deepEqual(written(), [], 'Alt+Z wrote editor.wordWrap');
    assert.deepEqual(await typed(), [], 'Alt+Z typed into the working tree');
    // 2. The scroll sync from the lines as drawn: line 50 level in both columns (only lines above it differ).
    near(seen.lines.fifty[0].top, seen.lines.fifty[1].top, 2, 'line 50 is not level in HEAD and the working tree');
    // Back to the top, for the long line, line 3's band and the block box.
    await driver().executeScript(`document.querySelectorAll('#side-by-side .cm-scroller')[1].scrollTop = 0;`);
    seen = await untilSideBySide('top', (now) => now.lines.longA.every(Boolean) && now.lines.changed[1] && now.lines.three[0], 'the top never came back');
    assert.ok(seen.lines.longA[1].height >= 3 * lineHeight, `the long line is not wrapped: ${JSON.stringify(seen.lines.longA)} at ${lineHeight}`);
    // HEAD's column is wider (the working tree's has the change map beside it): a row more or less there.
    assert.ok(seen.lines.longA[0].height >= 3 * lineHeight, `the long line is not wrapped in HEAD: ${JSON.stringify(seen.lines.longA)}`);
    // 3. Line 3's band runs between line 3 as drawn on each side, below the long line, which wraps to a row less in
    // HEAD's wider column: from HEAD's line 3 to the working tree's.
    const [head, work] = [seen.lines.three[0], seen.lines.changed[1]];
    const band = seen.bands.find((each) => Math.abs(each.top - Math.min(head.top, work.top)) < 2);
    assert.ok(band, `no band from line 3's drawn tops ${head.top} and ${work.top}: ${JSON.stringify(seen.bands)}`);
    near(band.bottom, Math.max(head.bottom, work.bottom), 2, 'line 3\'s band does not end at its lines\' bottoms');
    // 4. The block's box on the row above its block: the wrapped line's last row, not its first.
    const box = seen.blockBoxes.find((each) => each.bottom <= seen.lines.changed[1].top + 1 && each.top >= seen.lines.changed[1].top - lineHeight - 1);
    assert.ok(box, `no block box on the row above CHANGED 3 (${seen.lines.changed[1].top}): ${JSON.stringify(seen.blockBoxes)}`);
    await leaveWebview();
    await closeEditors();
  });

  it('a scroll made before the wrap is placed stays where it was made', async () => {
    // The forced condition: frames come late, as in a loaded or throttled webview, so CodeMirror has not yet
    // placed the middle line when the scroll comes. The gate ran case 1 that way once and the column went back
    // to line 50 from the top; a user scrolling just after Alt+Z would see the same snap back.
    await openInEditor(TEXT, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .cm-editor');
    await altZ();
    let seen = await untilSideBySide('off', (now) => now.wrapping.every((on) => !on), 'Alt+Z did not turn the wrap off');
    await (await driver().findElements(By.css('#side-by-side .cm-content')))[1].click();
    for (let tries = 0; tries < 20 && !(seen.lines.fifty[1]); tries++) {
      await driver().executeScript(`const s = document.querySelectorAll('#side-by-side .cm-scroller')[1]; s.scrollTop = s.scrollHeight / 2;`);
      await driver().sleep(150);
      seen = await readSideBySide('down');
    }
    assert.ok(seen.lines.fifty[1], 'the control: line 50 is not in view before Alt+Z');
    await driver().executeScript(`const raf = window.requestAnimationFrame.bind(window); window.__raf = raf;
      window.requestAnimationFrame = (run) => setTimeout(() => raf(run), 800);`);
    await altZ();
    await driver().executeScript(`document.querySelectorAll('#side-by-side .cm-scroller')[1].scrollTop = 0;`);
    await driver().sleep(3000);
    await driver().executeScript('window.requestAnimationFrame = window.__raf;');
    seen = await untilSideBySide('wrapped, scrolled up', (now) => now.wrapping.every(Boolean), 'Alt+Z did not wrap');
    const top = await driver().executeScript(`return document.querySelectorAll('#side-by-side .cm-scroller')[1].scrollTop;`);
    console.log(`E2E-DIF-108 early scroll: scrollTop ${top}, line 1 ${JSON.stringify(seen.lines.one)}, line 50 ${JSON.stringify(seen.lines.fifty)}`);
    assert.equal(top, 0, 'the working tree did not stay at the top it was scrolled to');
    assert.ok(seen.lines.one[1], 'line 1 is not in view in the working tree');
  });

  it('holds for a three-pane tab opened after it, whose colours reach the lines in view far down; Alt+Z turns it off', async () => {
    await fromChangesRow(JS, 'Compare HEAD, Staged and Local Version', TIMEOUT);
    await switchToWebviewWith('#three-way .tw-pane');
    const READ = `
      const panes = [...document.querySelectorAll('#three-way .tw-scroll')];
      const right = panes[2];
      const box = right.getBoundingClientRect();
      const rows = [...right.querySelectorAll('.tw-line')];
      const inView = rows.filter((row) => { const r = row.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom; });
      return {
        wrap: document.querySelector('[data-wrap]')?.dataset.wrap ?? null,
        rowHeight: rows[0]?.getBoundingClientRect().height ?? 0,
        lineHeight: parseFloat(getComputedStyle(rows[0]).lineHeight),
        inView: inView.map((row) => row.querySelector('.tw-no').textContent),
        uncoloured: inView.filter((row) => row.querySelector('.tw-text').children.length === 0).map((row) => row.querySelector('.tw-no').textContent),
      };`;
    const read = (step) => driver().executeScript(READ).then((seen) => { console.log(`E2E-DIF-108 three ${step}: ${JSON.stringify(seen)}`); return seen; });
    const until = (step, test, message) => driver().wait(async () => { const seen = await driver().executeScript(READ); return test(seen) ? seen : false; }, TIMEOUT, message)
      .catch(async (error) => { await read(`${step}, given up`); throw error; });
    let seen = await until('opened', (now) => now.wrap === 'on' && now.rowHeight >= 2 * now.lineHeight, 'the three-pane tab did not open wrapped after Alt+Z');
    // Three quarters down the right pane: far below what `scrollTop / lineHeight` counted as the lines there.
    await driver().executeScript(`const s = document.querySelectorAll('#three-way .tw-scroll')[2]; s.scrollTop = s.scrollHeight * 0.75;`);
    seen = await until('far down', (now) => now.inView.length > 0 && Number(now.inView[0]) > 100 && now.uncoloured.length === 0,
      'the lines in view far down the wrapped pane were never coloured');
    await read('coloured');
    await altZ();
    seen = await until('Alt+Z', (now) => now.wrap === 'off' && Math.abs(now.rowHeight - now.lineHeight) < 1, 'Alt+Z did not unwrap the three-pane tab');
    assert.deepEqual(written(), [], 'Alt+Z wrote editor.wordWrap');
    await leaveWebview();
    await closeEditors();
  });

  it('turns the merge view on with Alt+Z too; a [plaintext] wordWrapColumn of 20 then drops the override and wraps it at 20', async () => {
    writeFileSync(join(SCRATCH, MERGE), ['base 1', TWENTY, TWENTY_ONE, LONG_A, 'base 5'].join('\n') + '\n');
    git('add', MERGE);
    commit('word wrap: merge base');
    git('checkout', '-q', '-B', BRANCH);
    writeFileSync(join(SCRATCH, MERGE), ['THEIRS 1', TWENTY, TWENTY_ONE, LONG_A, 'base 5'].join('\n') + '\n');
    commit('word wrap: theirs');
    git('checkout', '-q', '-');
    writeFileSync(join(SCRATCH, MERGE), ['OURS 1', TWENTY, TWENTY_ONE, LONG_A, 'base 5'].join('\n') + '\n');
    commit('word wrap: ours');
    try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
    assert.match(git('status', '--porcelain', '--', MERGE), /^UU /, 'the control: the file is conflicted');
    await openInEditor(MERGE, TIMEOUT);
    const resolve = By.xpath("//*[normalize-space(text())='Resolve in Merge Editor']");
    await driver().wait(() => driver().findElement(resolve).then((button) => button.click()).then(() => true, () => false), TIMEOUT,
      'Resolve in Merge Editor to take a click');
    await switchToWebviewWith('#merge .mg-box');
    const COLUMNS = '#merge .side-by-side-column[role=region]:not(.mg-hidden) .cm-editor';
    const TEXTS = { twenty: TWENTY, twentyOne: TWENTY_ONE, long: LONG_A };
    const read = (step) => driver().executeScript(CODEMIRROR, COLUMNS, TEXTS).then((seen) => { console.log(`E2E-DIF-108 merge ${step}: ${JSON.stringify(seen)}`); return seen; });
    const until = (step, test, message) => driver().wait(async () => { const seen = await driver().executeScript(CODEMIRROR, COLUMNS, TEXTS); return test(seen) ? seen : false; }, TIMEOUT, message)
      .catch(async (error) => { await read(`${step}, given up`); throw error; });
    let seen = await until('opened', (now) => now.wrapping.length === 3 && now.lines.twenty.every(Boolean), 'the merge view never drew its columns');
    assert.deepEqual(seen.wrapping, [false, false, false], 'the merge view opened wrapped though Alt+Z turned it off');
    const row = seen.lines.twenty[1].height;
    await (await driver().findElements(By.css('#merge .side-by-side-column[role=region]:not(.mg-hidden) .cm-content')))[1].click();
    // CodeMirror keeps an unwrapped column as wide as the widest line it has measured by an inline
    // flex-basis, written at its next redraw (here a move of the cursor's line) and kept through Alt+Z, where it is
    // harmless; a wordWrapColumn's width must win over it. The click alone can write it, too.
    await driver().wait(async () => {
      await driver().actions().sendKeys(Key.ARROW_UP).sendKeys(Key.ARROW_DOWN).perform();
      const now = await driver().executeScript(CODEMIRROR, COLUMNS, TEXTS);
      return now.content[1]?.basis ? now : false;
    }, TIMEOUT, 'the control: CodeMirror never held Merged at its widest line').catch(async (error) => { await read('held, given up'); throw error; });
    await altZ();
    seen = await until('Alt+Z', (now) => now.wrapping.every(Boolean) && now.lines.long[1].height >= 2 * row, 'Alt+Z did not wrap the merge view');
    assert.deepEqual(written(), [], 'Alt+Z wrote editor.wordWrap');
    assert.deepEqual(await typed(), [], 'Alt+Z typed into Merged');
    // The setting changes: the override goes, and the file's language decides, at 20 characters.
    await leaveWebview();
    writeFileSync(USER(), JSON.stringify({ ...JSON.parse(original), '[plaintext]': { 'editor.wordWrap': 'wordWrapColumn', 'editor.wordWrapColumn': 20 } }, null, 2));
    await switchToWebviewWith('#merge .mg-box');
    seen = await until('[plaintext] 20', (now) => now.lines.twentyOne.every((line) => line && Math.abs(line.height - 2 * row) < 1),
      'the [plaintext] wordWrapColumn of 20 did not wrap the 21-character line onto a second row');
    for (const line of seen.lines.twenty) near(line.height, row, 0.5, 'the 20-character line did not stay on one row at a column of 20');
    await leaveWebview();
    await closeEditors();
    try { git('merge', '--abort'); } catch { /* none */ }
  });

  it('leaves a JavaScript file\'s three-pane tab unwrapped under that [plaintext] setting', async () => {
    // The merge test's commits (`-a`) took the JavaScript file's changes in: staged and local again.
    writeFileSync(join(SCRATCH, JS), script('staged again '));
    git('add', JS);
    writeFileSync(join(SCRATCH, JS), script('local again '));
    await fromChangesRow(JS, 'Compare HEAD, Staged and Local Version', TIMEOUT);
    await switchToWebviewWith('#three-way .tw-pane');
    await driver().sleep(1_500);
    const seen = await driver().executeScript(`const row = document.querySelector('#three-way .tw-line');
      return { wrap: document.querySelector('[data-wrap]')?.dataset.wrap ?? null, height: row.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(row).lineHeight) };`);
    console.log(`E2E-DIF-108 three under [plaintext]: ${JSON.stringify(seen)}`);
    assert.notEqual(seen.wrap, 'wordWrapColumn', 'the [plaintext] setting reached a JavaScript file');
    assert.ok(Math.abs(seen.height - seen.lineHeight) < 1, `a JavaScript line wrapped: ${JSON.stringify(seen)}`);
    await leaveWebview();
    await closeEditors();
  });
});
