/**
 * E2E-BLM-032 — the side-by-side diff's blame strip: a shared name centred where level, split where not
 * (REQ-BLM-032).
 *
 * @covers REQ-BLM-032
 *
 * Ann writes 60 lines, Bob rewrites lines 5 to 60, and two lines are inserted on disk after line 2.
 * Compare with Staged Version puts the index on the left and the working tree on the right; with the view at its top,
 * the sides are drawn on one grid, as in the mockup's frame 1: Ann's lines 1–2 are level and named
 * once, centred; Ann's lines 3–4 sit two rows above their pair, level on no row, so each column names
 * Ann against its text; Bob's run is level from row 7 and named once there, centred, its rows above
 * and below banded without a name. Screenshots at the top and scrolled to the middle, where the scroll
 * sync keeps the sides level (REQ-DIF-053), are saved; scrolled into Bob's run, his name
 * is in view, the strip takes at most 30 % of the diff, the same names at 110 %
 * zoom, and with `E2E_SHOTS` ten frames of a scripted scroll.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { By, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, compareWithStaged } = require('../support/chrome');
const { READ_STRIP, TOGGLE, themedScreenshots } = require('../support/blame-columns');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'side-by-side-blame-sides.txt';
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const commitAs = (name, subject) => git('-c', `user.name=${name}`, '-c', `user.email=${name.toLowerCase()}@gongjubao.invalid`,
  'commit', '-q', '--no-gpg-sign', '-m', subject);
const driver = () => VSBrowser.instance.driver;
const text = (lines) => `${lines.join('\n')}\n`;

describe('E2E-BLM-032 — the blame strip: centred where level, split where not', function () {
  this.timeout(180_000);
  let ann = '';
  let bob = '';
  const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
  const bobs = lines.map((line, i) => (i < 4 ? line : `${line} by Bob`));

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), text(lines));
    git('add', FILE);
    commitAs('Ann', 'sides: sixty lines');
    ann = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(SCRATCH, FILE), text(bobs));
    git('add', FILE);
    commitAs('Bob', 'sides: lines 5 to 60');
    bob = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(SCRATCH, FILE), text([...bobs.slice(0, 2), 'inserted 1', 'inserted 2', ...bobs.slice(2)]));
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
    try { git('rm', '-q', '--cached', '--', FILE); git('commit', '-q', '--no-gpg-sign', '-m', 'sides: done'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  const who = (commit) => (commit === ann ? 'ann' : commit === bob ? 'bob' : commit);
  /** The names drawn in the first 12 rows, once Bob's is there: [place, one-based line on that side, commit]. */
  const topNames = async (label) => {
    let strip;
    await driver().wait(async () => {
      strip = await driver().executeScript(READ_STRIP);
      return strip.cells.some((cell) => cell.commit === bob && cell.text.trim());
    }, 10_000, 'Bob\'s name never appeared in the strip');
    const named = strip.cells.filter((cell) => cell.text.trim()).filter((cell) => cell.line < 12);
    console.log(`E2E-BLM-032 ${label}: strip ${strip.width} of ${strip.diff} px, names ${JSON.stringify(named.map((cell) => [cell.place, cell.line + 1, cell.right === null ? null : cell.right + 1, cell.text.trim(), who(cell.commit)]))}`);
    return { strip, named };
  };
  const FRAME_ONE = [
    ['l', 3, 'ann'],
    // REQ-BLM-033: the inserted lines are not committed yet, read so once, in the right column.
    ['r', 3, ''],
    ['r', 5, 'ann'],
    ['c', 1, 'ann'],
    // Bob's run, left 5–60 against right 7–62: first level on row 7 (left 7, right 7).
    ['c', 7, 'bob'],
  ];
  const scrollers = 'return [...document.querySelectorAll(\'#side-by-side .cm-scroller\')].map((each) => Math.round(each.scrollTop));';

  it('names a level shared run once, centred, and one level on no row in each column', async () => {
    // The first change (right line 3) is shown at the top, both sides unscrolled: one grid, as in the mockup.
    assert.deepEqual(await driver().executeScript(scrollers), [0, 0], 'the view did not open at its top');
    const toggled = await driver().executeAsyncScript(TOGGLE);
    assert.equal(toggled.pressed, 'true');
    const { strip, named } = await topNames('names');
    // One-based, as the requirement counts: [place, line on that side, commit].
    assert.deepEqual(named.map((cell) => [cell.place, cell.line + 1, who(cell.commit)]), FRAME_ONE);
    // The strip takes at most 30 % of the diff (the names fit, so the dates went).
    assert.ok(strip.width <= strip.diff * 0.3 + 2, `the strip is ${strip.width} of ${strip.diff} px`);
    assert.ok(!named.some((cell) => /\d{4}-\d\d-\d\d/.test(cell.text)), 'a date is drawn although the strip is at its 30 %');
    assert.ok(named.every((cell) => cell.title.includes('2026') || /\d{4}-\d\d-\d\d/.test(cell.title) || (!cell.commit && /not in a commit/.test(cell.title))), 'the hover lost the date');
    const [left, right] = strip.columns;
    const centredBob = named.find((cell) => cell.place === 'c' && cell.commit === bob);
    assert.equal(centredBob.right + 1, 7, 'Bob\'s centred name is not on the right side\'s line 7');
    assert.ok(Math.abs(centredBob.top - left[6].top) <= 1 && Math.abs(centredBob.top - right[6].top) <= 1, 'Bob\'s centred name is not on a level row');
    // Bob's rows above the level ones carry the band in their own column, without a name.
    const leftFive = strip.cells.find((cell) => cell.place === 'l' && cell.line === 4);
    assert.ok(leftFive && leftFive.text.trim() === '' && leftFive.commit === bob, `left line 5: ${JSON.stringify(leftFive)}`);
    // The inserted, uncommitted lines read Not Committed Yet once, in italics, with no band (REQ-BLM-033;
    // the control: the code before the fix left them blank).
    const inserted = strip.cells.filter((cell) => cell.place === 'r' && (cell.line === 2 || cell.line === 3));
    // A column with room for less than the words reads "Not Committed", whole.
    const words = /^Not Committed( Yet)?$/.test(inserted[0]?.text ?? '') ? inserted[0].text : 'Not Committed Yet';
    assert.deepEqual(inserted.map((cell) => [cell.text, cell.commit, cell.title]),
      [[words, '', 'This line is not in a commit yet'], ['', '', 'This line is not in a commit yet']], 'the inserted lines');
    const look = await driver().executeScript(`const cell = document.querySelector('#side-by-side .side-by-side-blame .blame-nc'); const style = cell && getComputedStyle(cell); return style ? [style.fontStyle, style.backgroundColor] : null;`);
    assert.deepEqual(look, ['italic', 'rgba(0, 0, 0, 0)'], 'Not Committed Yet is not italic, or has a band');
    await themedScreenshots(driver(), 'e2e-blm-032-strip-top');
  });

  it('at 110 % zoom the same names (the half-pixel level tolerance)', async () => {
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    try {
      // VS Code zooms by 1.2 per level: 110 % is level log(1.1) / log(1.2).
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'window.zoomLevel': Math.log(1.1) / Math.log(1.2) }, null, 2));
      await driver().sleep(2500);
      const ratio = await driver().executeScript('return window.devicePixelRatio;');
      const { named } = await topNames(`at zoom ${ratio}`);
      assert.ok(Math.abs(ratio - 1.1) < 0.02, `the zoom did not apply: ${ratio}`);
      assert.deepEqual(await driver().executeScript(scrollers), [0, 0], 'the view moved');
      assert.deepEqual(named.map((cell) => [cell.place, cell.line + 1, who(cell.commit)]), FRAME_ONE);
    } finally {
      writeFileSync(settings, original);
      await driver().sleep(2500);
    }
  });

  it('one wheel step down (the motion frames\' frame 01): no name within 4 px of a copy arrow', async () => {
    const right = (await driver().findElements(By.css('#side-by-side .cm-scroller')))[1];
    await driver().actions({ async: true }).scroll(0, 0, 0, 60, right).perform();
    await driver().sleep(800);
    const near = await driver().executeScript(`
      const arrows = [...document.querySelectorAll('#side-by-side .side-by-side-arrow')].map((arrow) => arrow.getBoundingClientRect());
      return [...document.querySelectorAll('#side-by-side .side-by-side-blame .blame-cell')].filter((cell) => cell.textContent.trim()).flatMap((cell) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        const text = range.getBoundingClientRect();
        return arrows.filter((arrow) => arrow.top < text.bottom && arrow.bottom > text.top).map((arrow) => ({
          place: cell.dataset.place, line: Number(cell.dataset.line) + 1, text: cell.textContent.trim(),
          gap: Math.round(Math.max(arrow.left - text.right, text.left - arrow.right) * 10) / 10 }));
      });`);
    console.log(`E2E-BLM-032 names beside an arrow at ${JSON.stringify(await driver().executeScript(scrollers))}: ${JSON.stringify(near)}`);
    // The position frame 01 showed: a centred name on an arrow's row (else this test proves nothing).
    assert.ok(near.some((each) => each.place === 'c'), 'no centred name shares a row with a copy arrow here');
    for (const each of near) assert.ok(each.gap >= 3.5, `${each.place} ${each.line} "${each.text}" is ${each.gap} px from a copy arrow`);
    if (process.env.E2E_SHOTS) {
      mkdirSync(process.env.E2E_SHOTS, { recursive: true });
      writeFileSync(join(process.env.E2E_SHOTS, 'E2E-BLM-032-arrow-clear.png'), await driver().takeScreenshot(), 'base64');
    }
    await driver().actions({ async: true }).scroll(0, 0, 0, -5_000, right).perform();
    await driver().sleep(800);
  });

  it('scrolled into Bob\'s run: his name stays in view, and the sides are level there', async () => {
    // A wheel on the right column, as the user scrolls: the left one follows through the alignment.
    const right = (await driver().findElements(By.css('#side-by-side .cm-scroller')))[1];
    await driver().actions({ async: true }).scroll(0, 0, 0, 500, right).perform();
    await driver().sleep(1000);
    const tops = await driver().executeScript(`return [...document.querySelectorAll('#side-by-side .cm-scroller')].map((each) => Math.round(each.scrollTop));`);
    console.log(`E2E-BLM-032 scrolled to ${JSON.stringify(tops)}`);
    assert.ok(tops[1] > 0 && tops[0] > 0, `the columns did not scroll together: ${JSON.stringify(tops)}`);
    const strip = await driver().executeScript(READ_STRIP);
    const across = strip.cells.filter((cell) => cell.place === 'c');
    console.log(`E2E-BLM-032 scrolled: ${across.length} rows across the strip, ${strip.cells.filter((cell) => cell.place !== 'c').length} in a column, names ${JSON.stringify(strip.cells.filter((cell) => cell.text.trim()).map((cell) => [cell.place, cell.line + 1]))}`);
    assert.ok(across.length > 10, 'the level shared run is not banded across the strip');
    // Bob's name is drawn on a row in view (the control: the code before the fix kept it on line 7, above the view).
    const area = strip.areas[1];
    const inView = strip.cells.filter((cell) => cell.commit === bob && cell.text.trim() && cell.top >= area.top - 1 && cell.top < area.bottom);
    assert.ok(inView.length === 1, `Bob's name is not in view once: ${JSON.stringify(inView.map((cell) => [cell.place, cell.line + 1, cell.top]))} in ${JSON.stringify(area)}`);
    await themedScreenshots(driver(), 'e2e-blm-032-strip-middle');
  });

  it('a frame sequence of a scripted scroll: a centred name with no arrow on its row stays centred (the frames when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (shots) mkdirSync(shots, { recursive: true });
    const right = (await driver().findElements(By.css('#side-by-side .cm-scroller')))[1];
    // From the top, past the inserted lines, through Bob's run: 10 frames, a wheel step of 60 px every 100 ms.
    await driver().actions({ async: true }).scroll(0, 0, 0, -5_000, right).perform();
    await driver().sleep(800);
    const saved = [];
    const shifted = [];
    for (let frame = 0; frame < 10; frame += 1) {
      // Off centre: a centred name whose row holds no drawn arrow, its text more than 2 px from the strip's middle.
      const off = await driver().executeScript(`
        const arrows = [...document.querySelectorAll('#side-by-side .side-by-side-arrow')].map((arrow) => arrow.getBoundingClientRect());
        return [...document.querySelectorAll('#side-by-side .side-by-side-blame .blame-c')].filter((cell) => cell.textContent.trim()).flatMap((cell) => {
          const box = cell.getBoundingClientRect();
          if (arrows.some((arrow) => arrow.top < box.bottom && arrow.bottom > box.top)) return [];
          const range = document.createRange();
          range.selectNodeContents(cell);
          const text = range.getBoundingClientRect();
          const by = Math.round(((text.left + text.right) / 2 - (box.left + box.right) / 2) * 10) / 10;
          return Math.abs(by) > 2 ? [{ text: cell.textContent.trim(), line: Number(cell.dataset.line) + 1, by }] : [];
        });`);
      shifted.push(...off.map((each) => ({ frame, ...each })));
      if (shots) {
        const file = join(shots, `E2E-BLM-032-frame-${String(frame).padStart(2, '0')}.png`);
        writeFileSync(file, await driver().takeScreenshot(), 'base64');
        saved.push(file);
      }
      await driver().actions({ async: true }).scroll(0, 0, 0, 60, right).perform();
      await driver().sleep(100);
    }
    console.log(`E2E-BLM-032 frames: ${saved.join(' ')}`);
    // The control: before the fix, Bob moved left in frames 02-03, dodging an arrow scrolled out of view.
    assert.deepEqual(shifted, [], 'a centred name off centre with no arrow on its row');
  });
});
