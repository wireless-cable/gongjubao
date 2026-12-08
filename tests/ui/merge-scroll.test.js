/**
 * E2E-CNF-045 — the merge view's columns scroll together from the lines as drawn.
 *
 * @covers REQ-DIF-053, REQ-CNF-040
 *
 * When the right column scrolls, the merged and left columns bring the corresponding lines level with
 * its middle. The fixture is the requirement's case, a
 * three-line change on each side opposite a 30-line CONFLICT box (thirty base lines replaced by
 * one box in the merged column). The right column is scrolled until a chosen line is at its
 * middle, and what is at the middle of the left and the merged column is read off the page: the
 * line's text and how far its centre is from the middle, in pixels. Each reading is logged, so a
 * run on the old code gives the measured shear as well as the failure.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { By, ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready, leaveWebview, switchToWebviewWith, closeEditors, runCommandByKeyboard } = require('./support/chrome');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`);
const readme = (text) => writeFileSync(join(REPO, 'README.md'), `${text.join('\n')}\n`);

/**
 * Scroll the right column until the line reading `text` is centred, let the sync run, and read the
 * three middles. Async: `executeAsyncScript`'s callback is the last argument.
 */
const MEASURE = `
  const done = arguments[arguments.length - 1];
  const [source, text, approx] = arguments;
  const columns = [...document.querySelectorAll('.mg-grid .side-by-side-column[role=region]')]
    .filter((column) => column.getBoundingClientRect().width > 0);
  const [left, merged, right] = columns;
  const from = { left, merged, right }[source];
  const scroller = (column) => column.querySelector('.cm-scroller');
  const frame = () => new Promise((settle) => requestAnimationFrame(() => settle()));
  // The middle of the text area: clientHeight, not the box, which includes a horizontal scrollbar.
  const middle = (column) => { const s = scroller(column); return s.getBoundingClientRect().top + s.clientHeight / 2; };
  const lineHeight = right.querySelector('.cm-line')?.getBoundingClientRect().height || 18;
  const at = (column) => {
    const r = scroller(column).getBoundingClientRect();
    const y = middle(column);
    const element = document.elementFromPoint(r.left + r.width / 2, y);
    const box = element?.closest('.mg-box');
    if (box) { const b = box.getBoundingClientRect(); return { box: true, offset: b.top + b.height / 2 - y, height: b.height }; }
    const line = element?.closest('.cm-line');
    if (!line) return { none: String(element?.className) };
    const l = line.getBoundingClientRect();
    return { text: line.textContent, offset: l.top + l.height / 2 - y };
  };
  const target = () => text === 'BOX'
    ? from.querySelector('.mg-box')
    : [...from.querySelectorAll('.cm-line')].find((each) => each.textContent === text);
  (async () => {
    const s = scroller(from);
    // What a user's wheel does first: the column becomes the one that leads the others.
    s.dispatchEvent(new WheelEvent('wheel', { deltaY: 0, bubbles: true }));
    s.scrollTop = approx * lineHeight - s.clientHeight / 2;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await frame();
      const element = target();
      if (!element) continue;
      const r = element.getBoundingClientRect();
      const off = r.top + r.height / 2 - middle(from);
      if (Math.abs(off) < 0.5) break;
      s.scrollTop += off;
    }
    for (let wait = 0; wait < 6; wait += 1) await frame();
    done({ lineHeight, right: at(right), left: at(left), merged: at(merged) });
  })();`;

/** After a real wheel on the merged column: where it is, twice, a second apart, and the middles. */
const AFTER_WHEEL = `
  const done = arguments[arguments.length - 1];
  const columns = [...document.querySelectorAll('.mg-grid .side-by-side-column[role=region]')]
    .filter((column) => column.getBoundingClientRect().width > 0);
  const [left, merged, right] = columns;
  const s = merged.querySelector('.cm-scroller');
  const wait = (ms) => new Promise((settle) => setTimeout(settle, ms));
  (async () => {
    let last = -1;
    for (let tries = 0; tries < 40 && s.scrollTop !== last; tries += 1) { last = s.scrollTop; await wait(100); }
    const settled = s.scrollTop;
    await wait(1000);
    const read = (column) => {
      const scroller = column.querySelector('.cm-scroller');
      const r = scroller.getBoundingClientRect();
      const element = document.elementFromPoint(r.left + r.width / 2, r.top + scroller.clientHeight / 2);
      const box = element?.closest('.mg-box');
      if (box) return { box: true };
      const line = element?.closest('.cm-line');
      return line ? { text: line.textContent } : { none: true };
    };
    done({ settled, after: s.scrollTop, left: read(left), merged: read(merged), right: read(right) });
  })();`;

/** Press the Base or Merged toggle without scrolling anything, and read the middle column's middle line. */
const SHOW = `
  const done = arguments[arguments.length - 1];
  const [label] = arguments;
  const frame = () => new Promise((settle) => requestAnimationFrame(() => settle()));
  (async () => {
    [...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label') === label || each.textContent.trim() === label).click();
    for (let wait = 0; wait < 6; wait += 1) await frame();
    const middle = [...document.querySelectorAll('.mg-grid .side-by-side-column[role=region]')]
      .filter((column) => column.getBoundingClientRect().width > 0)[1];
    const s = middle.querySelector('.cm-scroller');
    const r = s.getBoundingClientRect();
    const y = r.top + s.clientHeight / 2;
    const line = document.elementFromPoint(r.left + r.width / 2, y)?.closest('.cm-line');
    if (!line) return done({ none: true, scrollTop: s.scrollTop });
    const l = line.getBoundingClientRect();
    done({ text: line.textContent, offset: l.top + l.height / 2 - y, scrollTop: s.scrollTop });
  })();`;

describe('E2E-CNF-045 — the merge view scrolls its columns level, across a CONFLICT box', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  const TIGHT = 2;
  const measure = async (text, approx, source = 'right') => {
    const seen = await driver().executeAsyncScript(MEASURE, source, text, approx);
    console.log(`E2E-CNF-045 ${source} ${text}: ${JSON.stringify(seen)}`);
    return seen;
  };

  before(async () => {
    await ready();
    readme(lines(1, 120));
    git('commit', '-aqm', 'base');
    git('checkout', '-b', 'other');
    readme([...lines(1, 40), 'T1', 'T2', 'T3', ...lines(71, 120)]);
    git('commit', '-aqm', 'theirs');
    git('checkout', 'main');
    readme([...lines(1, 40), 'O1', 'O2', 'O3', ...lines(71, 120)]);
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
  });

  after(async () => {
    await leaveWebview();
    for (const args of [['merge', '--abort'], ['checkout', '-f', 'main'], ['reset', '--hard', 'HEAD~2'], ['branch', '-D', 'other']]) {
      try { git(...args); } catch { /* already so */ }
    }
    await closeEditors();
  });

  it('puts the CONFLICT box level with the middle of the right column\'s change', async () => {
    const seen = await measure('T2', 41);
    assert.equal(seen.right.text, 'T2', 'the right column was not scrolled to its change');
    assert.equal(seen.left.text, 'O2', 'the left column faces another line');
    assert.ok(Math.abs(seen.left.offset) <= TIGHT, `left off by ${seen.left.offset} px`);
    assert.ok(seen.merged.box, `the merged column's middle is not on the box: ${JSON.stringify(seen.merged)}`);
    assert.ok(Math.abs(seen.merged.offset) <= TIGHT, `the box's middle is ${seen.merged.offset} px from the middle`);
  });

  it('keeps the lines after the box level in all three columns', async () => {
    const seen = await measure('line 95', 67);
    assert.equal(seen.right.text, 'line 95');
    for (const side of ['left', 'merged']) {
      assert.equal(seen[side].text, 'line 95', `${side} faces ${JSON.stringify(seen[side])}`);
      assert.ok(Math.abs(seen[side].offset) <= TIGHT, `${side} off by ${seen[side].offset} px`);
    }
  });

  it('scrolled from the merged column through the box, puts both sides\' changes level', async () => {
    const seen = await measure('BOX', 55, 'merged');
    assert.ok(seen.merged.box, 'the merged column was not centred on the box');
    assert.equal(seen.left.text, 'O2', `left faces ${JSON.stringify(seen.left)}`);
    assert.equal(seen.right.text, 'T2', `right faces ${JSON.stringify(seen.right)}`);
    for (const side of ['left', 'right']) assert.ok(Math.abs(seen[side].offset) <= TIGHT, `${side} off by ${seen[side].offset} px`);
    const after = await measure('line 100', 75, 'merged');
    for (const side of ['left', 'right']) {
      assert.equal(after[side].text, 'line 100', `${side} faces ${JSON.stringify(after[side])}`);
      assert.ok(Math.abs(after[side].offset) <= TIGHT, `${side} off by ${after[side].offset} px`);
    }
  });

  it('a real wheel on the merged column stays where the wheel put it, and the sides follow', async () => {
    const columns = await driver().findElements(By.css('.mg-grid .side-by-side-column[role=region] .cm-scroller'));
    const visible = [];
    for (const each of columns) if ((await each.getRect()).width > 0) visible.push(each);
    const merged = visible[1];
    assert.ok(merged, 'no merged column');
    for (const delta of [-400, 300, 300]) {
      await driver().actions().scroll(0, 0, 0, delta, merged).perform();
      const seen = await driver().executeAsyncScript(AFTER_WHEEL);
      console.log(`E2E-CNF-045 wheel ${delta}: ${JSON.stringify(seen)}`);
      assert.equal(seen.after, seen.settled, 'the merged column moved after the wheel had settled: something drove it back');
      const number = (side) => Number(/^line (\d+)$/.exec(side.text ?? '')?.[1] ?? NaN);
      if (Number.isFinite(number(seen.merged))) {
        // Within a line: the middle can sit on the boundary between two.
        for (const side of ['left', 'right']) {
          assert.ok(Math.abs(number(seen[side]) - number(seen.merged)) <= 1, `${side} faces ${JSON.stringify(seen[side])}, merged ${seen.merged.text}`);
        }
      }
    }
  });

  it('a column hidden while the others scrolled is level when it is shown (Base, then Merged)', async () => {
    await measure('line 95', 67);
    const base = await driver().executeAsyncScript(SHOW, 'Base');
    console.log(`E2E-CNF-045 show Base: ${JSON.stringify(base)}`);
    assert.equal(base.text, 'line 95', `the base column faces ${JSON.stringify(base)}`);
    assert.ok(Math.abs(base.offset) <= TIGHT, `base off by ${base.offset} px`);
    await measure('line 100', 72);
    const merged = await driver().executeAsyncScript(SHOW, 'Merged');
    console.log(`E2E-CNF-045 show Merged: ${JSON.stringify(merged)}`);
    assert.equal(merged.text, 'line 100', `the merged column faces ${JSON.stringify(merged)}`);
    assert.ok(Math.abs(merged.offset) <= TIGHT, `merged off by ${merged.offset} px`);
  });
});
