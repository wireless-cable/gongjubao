/**
 * E2E-BLM-030 — blame beside the side-by-side comparison's columns.
 *
 * @covers REQ-BLM-030, REQ-BLM-032
 *
 * A file whose lines come from two commits by two authors, with one line changed on disk: Show
 * Diff puts the index on the left and the working tree on the right. The view opens with Blame
 * off; on, the working-tree column is annotated from working-tree blame — each run once, the
 * changed line blank — and the index column from the blame of its own text; no line
 * moves by more than 1 px; off again removes them. Each reading is logged.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { ActivityBar, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, compareWithStaged } = require('../support/chrome');
const { READ_COLUMNS, READ_STRIP, TOGGLE, BLAME, themedScreenshots } = require('../support/blame-columns');
const { fromChangesRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'side-by-side-blame.txt';
const COLUMNS = '#side-by-side .side-by-side-column';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commitAs = (name, subject) => git('-c', `user.name=${name}`, '-c', `user.email=${name.toLowerCase()}@gongjubao.invalid`,
  'commit', '-q', '--no-gpg-sign', '-m', subject);
const driver = () => VSBrowser.instance.driver;

/** The strip's caret outline, each column's lines, the page's live region and the column with the focus. */
const CARET = `
  const columns = [...document.querySelectorAll('#side-by-side .side-by-side-column')];
  const layer = document.querySelector('#side-by-side .side-by-side-blame').getBoundingClientRect();
  const box = document.querySelector('#side-by-side .side-by-side-blame .blame-caret');
  const rect = box && box.getBoundingClientRect();
  return { box: box ? { side: box.dataset.side, line: box.dataset.line, place: box.dataset.place, outline: getComputedStyle(box).outlineStyle,
      x: Math.round(rect.left - layer.left), width: Math.round(rect.width), top: rect.top } : null,
    width: Math.round(layer.width), lines: columns.map((column) => [...column.querySelectorAll('.cm-line')].map((line) => ({ text: line.textContent, top: line.getBoundingClientRect().top }))),
    live: document.querySelector('.waiting-status')?.textContent ?? null, focused: columns.findIndex((column) => column.contains(document.activeElement)),
    toggle: [...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label')?.startsWith('Blame'))?.title ?? '' };`;
/** Click line `line` (zero-based) of column `column`, which puts the caret there and the focus in its editor. */
const clickLine = async (column, line) => {
  const element = await driver().executeScript("return [...document.querySelectorAll('#side-by-side .side-by-side-column')][arguments[0]].querySelectorAll('.cm-line')[arguments[1]];", column, line);
  await element.click();
  await driver().sleep(300);
};
const caretNow = async (label) => {
  const seen = await driver().executeScript(CARET);
  console.log(`E2E-BLM-030 caret ${label}: ${JSON.stringify({ ...seen, lines: undefined })}`);
  return seen;
};
const altEnter = () => driver().actions().keyDown(Key.ALT).sendKeys(Key.ENTER).keyUp(Key.ALT).perform();
/** The live region once it reads `expected` (a string or a pattern), or what it read after 5 s. */
const liveWhen = async (expected) => {
  const matches = (text) => (typeof expected === 'string' ? text === expected : expected.test(text ?? ''));
  let text = null;
  for (let wait = 0; wait < 25 && !matches(text); wait += 1) {
    text = await driver().executeScript("return document.querySelector('.waiting-status')?.textContent ?? null;");
    if (!matches(text)) await driver().sleep(200);
  }
  return text;
};

describe('E2E-BLM-030 — blame beside the comparison\'s columns', function () {
  this.timeout(180_000);
  let annCommit = '';
  let bobCommit = '';
  const read = async (label) => {
    const seen = await driver().executeScript(READ_COLUMNS, COLUMNS);
    console.log(`E2E-BLM-030 ${label}: ${JSON.stringify(seen.map((column) => column.map((row) => [row.line, row.cell?.text ?? null, row.cell?.commit?.slice(0, 8) ?? ''])))}`);
    return seen;
  };

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), 'one\ntwo\nthree\nfour\n');
    git('add', FILE);
    commitAs('Ann', 'blame: four lines');
    annCommit = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(SCRATCH, FILE), 'one\ntwo\nTHREE\nfour\n');
    git('add', FILE);
    commitAs('Bob', 'blame: the third line');
    bobCommit = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(SCRATCH, FILE), 'one\nTWO\nTHREE\nfour\n');
    await ready();
    await closeEditors();
    await openInEditor(FILE, 30_000);
    // REQ-DIF-103: Show Diff is HEAD ↔ working tree now; this suite is about Index ↔ Local.
    await compareWithStaged(FILE);
    await switchToWebviewWith('#side-by-side .cm-editor');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'blame: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  let off = [];
  it('opens with Blame off', async () => {
    off = await read('opened');
    const pressed = await driver().executeScript(`return [...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label')?.startsWith('Blame'))?.getAttribute('aria-pressed') ?? null;`);
    assert.equal(pressed, 'false', 'no Blame toggle, or it is not off');
    assert.ok(off.every((column) => column.every((row) => row.cell === null)), 'annotations before the toggle');
  });

  it('annotates the working tree and the index from their blame, each run once', async () => {
    const toggled = await driver().executeAsyncScript(TOGGLE);
    console.log(`E2E-BLM-030 toggle on: ${JSON.stringify(toggled)}`);
    assert.equal(toggled.pressed, 'true');
    // A shape tells pressed from focused in high contrast (the control: the code before the fix kept the blame icon).
    assert.equal(toggled.glyph, BLAME, 'the pressed Blame toggle keeps its own icon (REQ-DIF-101)');
    assert.match(toggled.look.after, /inset/, `the pressed Blame toggle has no bar under it: ${toggled.look.after}`);
    // The pressed toggle looks pressed (the control: before, both readings were the same).
    assert.notEqual(toggled.look.after, toggled.look.before, `Blame looks the same on and off: ${toggled.look.after}`);
    // The index heading has blame (the control: before the fix, the index heading read "· no blame" and the tooltip said why).
    assert.ok(!toggled.noBlame.some((heading) => /Index/.test(heading)), `the index heading says it has no blame: ${JSON.stringify(toggled.noBlame)}`);
    assert.doesNotMatch(toggled.title, /Staged column holds no commit/, `the tooltip says the index has none: ${toggled.title}`);
    // REQ-BLM-032: one strip between the texts. The index and the working tree share lines 1, 3
    // and 4 with the same commit, level, so each is named once, centred; the uncommitted line 2 is
    // named only on the index side, against its text (the control: before the fix, the names sat in each
    // editor's gutter and there was no strip).
    const strip = await driver().executeScript(READ_STRIP);
    const named = strip.cells.filter((cell) => cell.text.trim());
    console.log(`E2E-BLM-030 strip: ${JSON.stringify(named.map((cell) => [cell.place, cell.line + 1, cell.text.trim(), cell.commit.slice(0, 8)]))}`);
    const key = (place, line, commit) => `${place}${line}:${commit}`;
    assert.deepEqual(named.map((cell) => key(cell.place, cell.line, cell.commit)).sort(),
      [key('l', 1, annCommit), key('r', 1, ''), key('c', 0, annCommit), key('c', 2, bobCommit), key('c', 3, annCommit)].sort(), 'the strip\'s names');
    // REQ-BLM-033: the working tree's changed line reads Not Committed Yet, against the right text (the control: the code before the fix left it blank).
    // A column with room for less than the words reads "Not Committed", whole.
    assert.match(named.find((cell) => cell.place === 'r' && cell.line === 1)?.text ?? '', /^Not Committed( Yet)?$/);
    const byLine = (place, line) => named.find((cell) => cell.place === place && cell.line === line);
    assert.match(byLine('c', 0).text, /Ann/);
    assert.match(byLine('c', 2).text, /Bob/);
    assert.ok(byLine('c', 2).title.includes('the third line'), `the hover lacks the subject: ${byLine('c', 2).title}`);
    assert.match(byLine('l', 1).text, /Ann/, 'the changed line\'s old author is not against the left text');
    // Centred across the whole strip, from its left edge; the left column's name at its left edge.
    assert.equal(byLine('c', 0).x, 0);
    assert.equal(byLine('c', 0).width, strip.width, 'the centred name does not span the strip');
    assert.equal(byLine('l', 1).x, 0);
    assert.ok(byLine('l', 1).width < strip.width - 56, 'the left name is wider than its column');
    // Each name level with its line.
    const [indexLines] = strip.columns;
    for (const cell of named) assert.ok(Math.abs(cell.top - indexLines[cell.line].top) <= 1, `${cell.place} ${cell.line + 1} is not level with its line`);
    const [index, working] = strip.columns;
    // Screenshots: the view with Blame on, in the dark, light and high-contrast themes.
    await themedScreenshots(driver(), 'e2e-blm-030-side-by-side-annotate');
    [index, working].forEach((column, side) => column.forEach((row, line) => {
      // The strip widens the middle; the lines move sideways only.
      const before = off[side]?.[line];
      if (before) assert.ok(Math.abs(row.top - before.top) <= 1, `column ${side} ${row.line} moved ${row.top - before.top} px`);
    }));
  });

  it('outlines the caret line\'s cell while its editor has focus, and the key says why a line not committed opens nothing', async () => {
    // The control: before the fix, the strip drew no outline and the key was not bound.
    await clickLine(1, 1);
    let seen = await caretNow('on the working tree\'s line 2');
    assert.equal(seen.focused, 1, 'the working tree\'s editor has no focus');
    assert.deepEqual({ ...seen.box, x: undefined, width: undefined, top: undefined },
      { side: '1', line: '1', place: 'r', outline: 'solid', x: undefined, width: undefined, top: undefined }, 'no outline on the right column\'s cell');
    assert.ok(Math.abs(seen.box.top - seen.lines[1][1].top) <= 1, 'the outline is not level with the caret\'s line');
    // The right column: from past the band to the strip's right edge.
    assert.ok(seen.box.x >= 56 && seen.box.x + seen.box.width === seen.width, `the outline is not the right column's: ${seen.box.x} + ${seen.box.width} of ${seen.width}`);
    const text = seen.lines[1].map((line) => line.text);
    await altEnter();
    assert.equal(await liveWhen('This line is not in a commit yet'), 'This line is not in a commit yet');
    // The key reaches VS Code, not the editor: no line is added.
    assert.deepEqual((await caretNow('after the key')).lines[1].map((line) => line.text), text);
    // Line 3 belongs to a centred run: the whole strip's row is outlined.
    await clickLine(1, 2);
    seen = await caretNow('on the working tree\'s line 3');
    assert.equal(seen.box?.place, 'c');
    assert.equal(seen.box.x, 0);
    assert.equal(seen.box.width, seen.width, 'the centred row\'s outline does not span the strip');
    assert.ok(Math.abs(seen.box.top - seen.lines[1][2].top) <= 1, 'the outline is not level with the caret\'s line');
    // A caret move writes nothing.
    assert.equal(seen.live, 'This line is not in a commit yet');
    // The toggle's tooltip names the key, from its binding.
    assert.match(seen.toggle, /\nAlt\+Enter: show the commit of the caret's line$/, `the toggle's tooltip: ${seen.toggle}`);
    // Screenshots: the outline on a centred row.
    await themedScreenshots(driver(), 'e2e-blm-032-caret');
    // The focus away from the editors: no outline.
    await driver().executeScript("[...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label')?.startsWith('Blame')).focus();");
    await driver().sleep(300);
    assert.equal((await caretNow('the focus on the toggle')).box, null, 'the outline stays without the focus');
  });

  it('hiding removes the annotations', async () => {
    const toggled = await driver().executeAsyncScript(TOGGLE);
    assert.equal(toggled.pressed, 'false');
    assert.equal(toggled.glyph, BLAME, 'the Blame toggle off draws its own icon');
    assert.notEqual(toggled.look.after, toggled.look.before, 'Blame looks the same off and on');
    await themedScreenshots(driver(), 'e2e-blm-030-side-by-side-annotate-off');
    assert.equal(toggled.cells, 0);
    // With blame off the key says so, and nothing is outlined.
    await clickLine(1, 2);
    assert.equal((await caretNow('blame off')).box, null);
    await altEnter();
    assert.equal(await liveWhen('Blame is off'), 'Blame is off');
  });

  it('the key on a committed line reads "<author>, <date>: <subject>" and shows its commit in the Log', async () => {
    const toggled = await driver().executeAsyncScript(TOGGLE);
    assert.equal(toggled.pressed, 'true');
    await clickLine(1, 2);
    await altEnter();
    const said = await liveWhen(/^Bob, \d{4}-\d\d-\d\d \d\d:\d\d: blame: the third line$/);
    console.log(`E2E-BLM-030 the key on Bob's line: ${said}`);
    assert.match(said ?? '', /^Bob, \d{4}-\d\d-\d\d \d\d:\d\d: blame: the third line$/);
    await leaveWebview();
    // The Log's grid: a chosen Branches row is a `.row[aria-selected="true"]` too.
    await switchToWebviewWith('#scroller[role="grid"] .row[aria-selected="true"]');
    const selected = await driver().executeScript("return document.querySelector('#scroller .row[aria-selected=\"true\"]')?.textContent ?? '';");
    console.log(`E2E-BLM-030 the Log's selected row: ${selected}`);
    assert.match(selected, /blame: the third line/, 'the Log does not show Bob\'s commit');
  });
});

describe('E2E-BLM-030 — blame beside the three-pane view\'s columns', function () {
  this.timeout(180_000);
  const THREE = 'three-blame.txt';
  const lines = (changes = {}) => Array.from({ length: 8 }, (_, index) => changes[index + 1] ?? `line ${index + 1}`).join('\n') + '\n';

  before(async () => {
    writeFileSync(join(SCRATCH, THREE), lines());
    git('add', THREE);
    commitAs('Ann', 'three: eight lines');
    writeFileSync(join(SCRATCH, THREE), lines({ 4: 'STAGED 4' }));
    git('add', THREE);
    writeFileSync(join(SCRATCH, THREE), lines({ 4: 'STAGED 4', 7: 'LOCAL 7' }));
    await ready();
    await closeEditors();
    await fromChangesRow(THREE, 'Compare HEAD, Staged and Local Version', 30_000);
    await switchToWebviewWith('#three-way .tw-pane');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('reset', '-q', '--', THREE); } catch { /* not staged */ }
    rmSync(join(SCRATCH, THREE), { force: true });
    try { git('rm', '-q', '--cached', '--', THREE); git('commit', '-q', '--no-gpg-sign', '-m', 'three: done'); } catch { /* nothing */ }
  });

  it('two strips, HEAD | Staged and Staged | Working Tree, by the side-by-side diff\'s rule (REQ-BLM-032)', async () => {
    const toggled = await driver().executeAsyncScript(TOGGLE);
    console.log(`E2E-BLM-030 three-pane toggle on: ${JSON.stringify(toggled)}`);
    assert.equal(toggled.pressed, 'true');
    // A shape tells pressed from focused in high contrast (the control: the code before the fix kept the blame icon).
    assert.equal(toggled.glyph, BLAME, 'the pressed Blame toggle keeps its own icon (REQ-DIF-101)');
    assert.match(toggled.look.after, /inset/, `the pressed Blame toggle has no bar under it: ${toggled.look.after}`);
    assert.notEqual(toggled.look.after, toggled.look.before, 'Blame looks the same on and off');
    // The Staged heading has blame (the control: before the fix, it read "· no blame").
    assert.ok(!toggled.noBlame.some((heading) => /^Staged/.test(heading)), `the Staged heading says it has no blame: ${JSON.stringify(toggled.noBlame)}`);
    await driver().sleep(500);
    const read = await driver().executeScript(`
      const panes = [...document.querySelectorAll('#three-way .tw-pane')];
      const rows = panes.map((pane) => [...pane.querySelectorAll('.tw-line')].map((row) => { const box = row.getBoundingClientRect(); return { top: box.top, height: box.height }; }));
      const strips = [...document.querySelectorAll('#three-way .tw-strip')].map((strip) => ({
        width: strip.getBoundingClientRect().width,
        cells: [...strip.querySelectorAll('.blame-cell')].map((cell) => {
          const box = cell.getBoundingClientRect();
          return { place: cell.dataset.place, line: Number(cell.dataset.line), text: cell.textContent, title: cell.title, top: box.top, height: box.height,
            band: getComputedStyle(cell).backgroundColor, italic: getComputedStyle(cell).fontStyle === 'italic' };
        }),
      }));
      const grid = document.querySelector('#three-way .tw-grid').getBoundingClientRect().width;
      const probe = document.createElement('span');
      probe.textContent = '0'.repeat(100);
      document.querySelector('#three-way .blame-strip').append(probe);
      const charWidth = probe.getBoundingClientRect().width / 100;
      probe.remove();
      const rowCells = document.querySelectorAll('#three-way .tw-line > .blame-cell').length;
      return { rows, strips, grid, rowCells, charWidth };`);
    console.log(`E2E-BLM-030 three-pane strips: ${JSON.stringify(read.strips.map((strip) => ({ width: strip.width, named: strip.cells.filter((cell) => cell.text.trim()).map((cell) => [cell.place, cell.line + 1, cell.text]) })))}`);
    // The control: the code before the fix put a cell before every row of every pane, and drew no strip.
    assert.equal(read.rowCells, 0, 'a row still carries its own blame cell');
    assert.equal(read.strips.length, 2, 'not two strips');
    const named = (strip) => strip.cells.filter((cell) => cell.text.trim()).map((cell) => `${cell.place} ${cell.line + 1} ${cell.text}`).sort();
    // HEAD | Staged: the staged line 4 is Ann's in HEAD and not committed in Staged (the right column). At
    // 15 % a strip has no room for "Not Committed Yet": the column keeps "Not Committed" whole
    // (the control: the code before the fix read "Not Com…").
    assert.deepEqual(named(read.strips[0]), ['c 1 Ann', 'c 5 Ann', 'l 4 Ann', 'r 4 Not Committed'], 'HEAD | Staged');
    // Staged | Working Tree: line 4 is not committed on both sides, read once, on the right; line 7 changed locally.
    assert.deepEqual(named(read.strips[1]), ['c 1 Ann', 'c 5 Ann', 'c 8 Ann', 'l 7 Ann', 'r 4 Not Committed', 'r 7 Not Committed'], 'Staged | Working Tree');
    for (const [index, strip] of read.strips.entries()) {
      // REQ-BLM-032: the two strips at most 30 % of the compare, 15 % each, unless what they
      // hold needs more: "Ann" (3 characters, shorter than the 8 a name is cut to, so its own width; the control:
      // a width cut to 8 is wider) and "Not Committed" (13); 16 px padding a column, the 48 px band, 2 px of edges.
      const floor = 48 + 2 + 2 * 16 + Math.ceil(3 * read.charWidth) + Math.ceil(13 * read.charWidth);
      assert.ok(strip.width <= Math.max(read.grid * 0.15, floor) + 2, `strip ${index} is ${strip.width} of ${read.grid} px (floor ${floor})`);
      for (const cell of strip.cells) {
        const pane = cell.place === 'r' ? index + 1 : index;
        const row = read.rows[pane][cell.line];
        // Level with its line, and the run's band on every line of it (the control, before the fix: 0 px tall cells).
        assert.ok(Math.abs(cell.top - row.top) <= 1 && Math.abs(cell.height - row.height) <= 1, `strip ${index} ${cell.place} ${cell.line + 1} is not on its line`);
        if (/^Not Committed/.test(cell.text)) assert.ok(cell.italic && cell.band === 'rgba(0, 0, 0, 0)', 'Not Committed Yet is not italic, or has a band');
        else if (cell.text.trim()) assert.notEqual(cell.band, 'rgba(0, 0, 0, 0)', 'a run has no band (this window colours by author)');
      }
    }
    // HEAD's every line has its band in the first strip.
    const headLines = new Set(read.strips[0].cells.filter((cell) => cell.place !== 'r').map((cell) => cell.line));
    assert.equal(headLines.size, 8, `HEAD's lines with a band: ${[...headLines]}`);
    await themedScreenshots(driver(), 'e2e-blm-030-three-pane-annotate');
  });
});
