/**
 * E2E-DIF-059 — the change map beside the merge view's right column.
 *
 * @covers REQ-DIF-059
 *
 * A 300-line README where both sides change lines 41 to 43 (one CONFLICT) and ours alone changes
 * line 200, which the merge takes, so the right (incoming) column differs from the merged text
 * there. The strip is read off the page: a conflict mark and a change mark at their share of the
 * strip's height, the viewport box; a real click on the change mark puts that block at the middle
 * of every column; the conflict mark dims only once its second side is decided; typing a new
 * line in the merged column adds a mark. Each reading is logged.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { By, ActivityBar, Key, VSBrowser } = require('vscode-extension-tester');
const { withTheme } = require('./support/blame-columns');
const { ready, leaveWebview, switchToWebviewWith, closeMergeView, runCommandByKeyboard } = require('./support/chrome');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`);
const readme = (text) => writeFileSync(join(REPO, 'README.md'), `${text.join('\n')}\n`);

/** The right column's strip: its marks and the viewport box, in the strip's pixels. */
const READ_MAP = `
  const right = document.querySelector('.mg-grid > .side-by-side-column:last-child');
  const strip = right?.querySelector('.cmap');
  if (!strip) return { none: true };
  const s = strip.getBoundingClientRect();
  const scroller = right.querySelector('.cm-scroller').getBoundingClientRect();
  const box = (element) => { const r = element.getBoundingClientRect(); return { top: r.top - s.top, height: r.height }; };
  return {
    height: s.height,
    scrollerHeight: right.querySelector('.cm-scroller').clientHeight,
    besideScroller: Math.abs(s.top - scroller.top) < 1 && s.left >= scroller.right - 1,
    lines: right.querySelector('.cm-content').querySelectorAll('.cm-line').length,
    marks: [...strip.querySelectorAll('.cmap-mark')].map((mark) => ({
      className: mark.className, ...box(mark),
      colour: getComputedStyle(mark).backgroundColor, opacity: Number(getComputedStyle(mark).opacity),
    })),
    view: box(strip.querySelector('.cmap-view')),
  };`;

/** The text at the middle of each shown column, and its distance from the middle in pixels. */
const MIDDLES = `
  const done = arguments[arguments.length - 1];
  const frame = () => new Promise((settle) => requestAnimationFrame(() => settle()));
  (async () => {
    for (let wait = 0; wait < 8; wait += 1) await frame();
    const columns = [...document.querySelectorAll('.mg-grid .side-by-side-column[role=region]')]
      .filter((column) => column.getBoundingClientRect().width > 0);
    const at = (column) => {
      const s = column.querySelector('.cm-scroller');
      const r = s.getBoundingClientRect();
      const y = r.top + s.clientHeight / 2;
      const element = document.elementFromPoint(r.left + r.width / 2, y);
      if (element?.closest('.mg-box')) return { box: true };
      const line = element?.closest('.cm-line');
      if (!line) return { none: String(element?.className) };
      const l = line.getBoundingClientRect();
      return { text: line.textContent, offset: l.top + l.height / 2 - y };
    };
    const [left, merged, right] = columns.map(at);
    done({ left, merged, right, lineHeight: columns[0].querySelector('.cm-line').getBoundingClientRect().height });
  })();`;

describe('E2E-DIF-059 — the merge view\'s change map', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  const read = async (label) => {
    const seen = await driver().executeScript(READ_MAP);
    console.log(`E2E-DIF-059 ${label}: ${JSON.stringify(seen)}`);
    return seen;
  };
  const settle = () => driver().sleep(400);
  const click = async (selector) => (await driver().findElement(By.css(selector))).click();

  before(async () => {
    await ready();
    readme(lines(1, 300));
    git('commit', '-aqm', 'base');
    git('checkout', '-b', 'other');
    readme([...lines(1, 40), 'T1', 'T2', 'T3', ...lines(44, 300)]);
    git('commit', '-aqm', 'theirs');
    git('checkout', 'main');
    readme([...lines(1, 40), 'O1', 'O2', 'O3', ...lines(44, 199), 'O200', ...lines(201, 300)]);
    git('commit', '-aqm', 'ours');
    try { git('merge', 'other'); } catch { /* the merge is meant to conflict */ }
    assert.equal(git('status', '--porcelain').trim(), 'UU README.md', 'the fixture is not conflicted');

    const explorer = await (await new ActivityBar().getViewControl('Explorer')).openView();
    const section = await explorer.getContent().getSection('scratch');
    await driver().wait(async () => (await section.getVisibleItems()).length > 0, 30_000, 'the Explorer never listed the workspace');
    const file = await section.findItem('README.md');
    assert.ok(file, 'README.md is not in the Explorer');
    await file.select();
    await driver().wait(async () => (await driver().findElements(
      By.css('.tabs-container .tab[aria-label^="README.md"]'))).length > 0, 30_000, 'README.md never opened');
    await runCommandByKeyboard('GongJuBao: Open in Merge View');
    await driver().wait(async () => (await driver().findElements(
      By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length > 0, 30_000, 'the merge view never opened');
    await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
    await driver().wait(() => driver().executeScript('return document.querySelectorAll(".mg-box").length === 1;'), 15_000, 'no CONFLICT box');
    await settle();
  });

  after(async () => {
    for (const args of [['merge', '--abort'], ['checkout', '-f', 'main'], ['reset', '--hard', 'HEAD~2'], ['branch', '-D', 'other']]) {
      try { git(...args); } catch { /* already so */ }
    }
    // The last case typed into the view, so it asks "exit without applying changes?" once its panel has gone: answered
    // here, not left up for the next suite (REQ-CNF-043).
    await closeMergeView('after E2E-DIF-059');
  });

  it('marks the conflict and the change at their place in the whole file, beside the scrollbar', async () => {
    const map = await read('opened');
    assert.ok(!map.none, 'no change map in the right column');
    assert.ok(map.besideScroller, 'the strip is not beside the right column\'s scroller');
    assert.ok(Math.abs(map.height - map.scrollerHeight) < 1, `the strip is ${map.height} px, the track ${map.scrollerHeight} px`);
    const conflict = map.marks.filter((mark) => mark.className.includes('cmap-conflict'));
    const changes = map.marks.filter((mark) => !mark.className.includes('cmap-conflict'));
    assert.equal(conflict.length, 1, 'not one conflict mark');
    assert.equal(changes.length, 1, `not one change mark: ${JSON.stringify(changes)}`);
    // 301 document lines: README's 300 and the empty one after its last newline.
    assert.ok(Math.abs(conflict[0].top - (40 / 301) * map.height) <= 2, `conflict mark at ${conflict[0].top}`);
    assert.ok(Math.abs(changes[0].top - (199 / 301) * map.height) <= 2, `change mark at ${changes[0].top}`);
    assert.ok(changes[0].height >= 2, 'a one-line change is thinner than 2 px');
    assert.notEqual(conflict[0].colour, changes[0].colour, 'the conflict and the change are one colour');
    assert.ok(!conflict[0].className.includes('cmap-resolved') && conflict[0].opacity === 1, 'an open conflict is dimmed');
    assert.ok(map.view.height > 2 && map.view.top < conflict[0].top + 2, `the viewport box is not over the first conflict: ${JSON.stringify(map.view)}`);
  });

  it('gives every column its own map as its only vertical scrollbar, Base too, each of its own changes', async () => {
    // Each column, in the grid's order (Yours, Merged, Base, Local): its strip, its native vertical bar, its marks.
    const READ_COLUMNS = `
      const done = arguments[arguments.length - 1];
      const frame = () => new Promise((settle) => requestAnimationFrame(() => settle()));
      (async () => {
        [...document.querySelectorAll('button')].find((each) => each.textContent.trim() === arguments[0]).click();
        for (let wait = 0; wait < 6; wait += 1) await frame();
        done([...document.querySelectorAll('.mg-grid > .side-by-side-column')].map((column) => {
          const scroller = column.querySelector('.cm-scroller');
          const strip = column.querySelector('.cmap');
          const s = strip?.getBoundingClientRect();
          return {
            shown: column.getBoundingClientRect().width > 0,
            strip: !!strip,
            vertical: scroller.offsetWidth - scroller.clientWidth,
            lines: column.querySelector('.cm-content').querySelectorAll('.cm-line').length,
            height: s?.height ?? 0,
            marks: strip ? [...strip.querySelectorAll('.cmap-mark')].map((mark) => ({ conflict: mark.className.includes('cmap-conflict'), top: mark.getBoundingClientRect().top - s.top })) : [],
          };
        }));
      })();`;
    // Screenshots, Merged and Base shown (under `.vscode-test/screenshots/`).
    const shots = resolve('.vscode-test/screenshots/cmap163');
    mkdirSync(shots, { recursive: true });
    const merged = await driver().executeAsyncScript(READ_COLUMNS, 'Merged');
    writeFileSync(join(shots, 'merge-merged.png'), await driver().takeScreenshot(), 'base64');
    const based = await driver().executeAsyncScript(READ_COLUMNS, 'Base');
    writeFileSync(join(shots, 'merge-base.png'), await driver().takeScreenshot(), 'base64');
    // Base in light and high contrast too, for its conflict mark.
    for (const [name, theme] of [['light', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
      await withTheme(driver(), theme, async () => writeFileSync(join(shots, `merge-base-${name}.png`), await driver().takeScreenshot(), 'base64'));
    }
    await driver().executeAsyncScript(READ_COLUMNS, 'Merged');
    console.log(`E2E-DIF-059 every column's map, Merged shown: ${JSON.stringify(merged)}; Base shown: ${JSON.stringify(based)}`);
    const [yours, middle, , local] = merged;
    const base = based[2];
    assert.ok(base.shown && !merged[2].shown, 'the control: Base did not take the middle');
    for (const [label, column] of [['Yours', yours], ['Merged', middle], ['Local', local], ['Base', base]]) {
      assert.ok(column.strip, `${label} has no change map`);
      assert.equal(column.vertical, 0, `${label} still has a native vertical scrollbar, ${column.vertical} px`);
    }
    // 301 document lines in each; a mark within 2 px of its line's share of the strip.
    const at = (column, line) => column.marks.filter((mark) => Math.abs(mark.top - (line / 301) * column.height) <= 2);
    // Yours (ours): the merge took its line 200, so only the CONFLICT differs from Merged.
    assert.deepEqual(yours.marks.map((mark) => mark.conflict), [true], `Yours: ${JSON.stringify(yours.marks)}`);
    assert.equal(at(yours, 40).length, 1);
    // Merged: the CONFLICT box and line 200, where it differs from Local (theirs).
    assert.equal(middle.marks.length, 2, `Merged: ${JSON.stringify(middle.marks)}`);
    assert.ok(at(middle, 40).some((mark) => mark.conflict) && at(middle, 199).some((mark) => !mark.conflict), `Merged: ${JSON.stringify(middle.marks)}`);
    // Base: the CONFLICT over its base lines 41 to 43, in the conflict colour as on every other column, and ours at 200.
    assert.equal(base.marks.length, 2, `Base: ${JSON.stringify(base.marks)}`);
    assert.deepEqual(at(base, 40).map((mark) => mark.conflict), [true], `Base at 41: ${JSON.stringify(base.marks)}`);
    assert.deepEqual(at(base, 199).map((mark) => mark.conflict), [false], `Base at 200: ${JSON.stringify(base.marks)}`);
  });

  it('a click on the change mark puts that block at the middle of every column, and the box follows', async () => {
    await click('.mg-grid > .side-by-side-column:last-child .cmap .cmap-mark:not(.cmap-conflict)');
    const seen = await driver().executeAsyncScript(MIDDLES);
    console.log(`E2E-DIF-059 after the click: ${JSON.stringify(seen)}`);
    assert.equal(seen.right.text, 'line 200', `right faces ${JSON.stringify(seen.right)}`);
    assert.equal(seen.merged.text, 'O200', `merged faces ${JSON.stringify(seen.merged)}`);
    assert.equal(seen.left.text, 'O200', `left faces ${JSON.stringify(seen.left)}`);
    for (const side of ['left', 'merged', 'right']) {
      assert.ok(Math.abs(seen[side].offset) <= seen.lineHeight / 2 + 1, `${side} off by ${seen[side].offset} px`);
    }
    const map = await read('after the click');
    const change = map.marks.find((mark) => !mark.className.includes('cmap-conflict'));
    const middle = (box) => box.top + box.height / 2;
    assert.ok(Math.abs(middle(map.view) - middle(change)) <= 3, `the viewport box is centred ${middle(map.view) - middle(change)} px from the mark`);
  });

  it('dims the conflict mark only when its second side is decided', async () => {
    await click('.mg-grid > .side-by-side-column:last-child .cmap .cmap-conflict');
    const seen = await driver().executeAsyncScript(MIDDLES);
    assert.ok(seen.merged.box, `the merged column is not at the CONFLICT: ${JSON.stringify(seen.merged)}`);
    const take = (arrow) => driver().executeScript(
      `[...document.querySelectorAll('.side-by-side-arrows .side-by-side-arrow')].find((each) => each.textContent === arguments[0]).click();`, arrow);
    await take('▶');
    await settle();
    const half = (await read('one side taken')).marks.find((mark) => mark.className.includes('cmap-conflict'));
    assert.ok(!half.className.includes('cmap-resolved') && half.opacity === 1, 'dimmed with one side still open');
    await take('◀');
    await settle();
    const done = (await read('both sides taken')).marks.find((mark) => mark.className.includes('cmap-conflict'));
    assert.ok(done.className.includes('cmap-resolved') && done.opacity < 1, `not dimmed once resolved: ${JSON.stringify(done)}`);
  });

  it('adds a mark for a line typed into the merged column', async () => {
    const before = (await read('before typing')).marks.length;
    const line = await driver().findElement(By.xpath("//div[contains(@class,'mg-grid')]/div[contains(@class,'side-by-side-column')][2]//div[contains(@class,'cm-line') and .='line 50']"));
    await line.click();
    await driver().actions().sendKeys(Key.END, Key.ENTER, 'NEW').perform();
    await settle();
    const after = await read('after typing');
    assert.equal(after.marks.length, before + 1, 'typing a new line added no mark');
  });
});
