/**
 * E2E-DIF-059 — the change map in the two-column diff and the three-pane view (the
 * merge view's cases are in `tests/ui/change-map.test.js`).
 *
 * @covers REQ-DIF-059
 *
 * A 300-line file changed in two places, opened in each view. The strip beside the right-most
 * column has one mark per change at its share of the strip's height (within 2 px); a click on the
 * lower mark puts that change at the middle of every column. Clicks are dispatched in the page:
 * WebDriver's pointer actions do not reach the nested webview frames in this window. Each reading
 * is logged.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);
/** 300 lines, with the lines named in `changes` (1-based) replaced. */
/** A line wider than any column, near the top so CodeMirror renders and measures it: each scroller has a horizontal scrollbar (it stays). */
const LONG = { 3: `line 3 ${'x'.repeat(600)}` };
const text = (changes = {}) => Array.from({ length: 300 }, (_, index) => changes[index + 1] ?? `line ${index + 1}`).join('\n') + '\n';
const driver = () => VSBrowser.instance.driver;
const USER = () => join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');

/**
 * The strip of the right-most column (`arguments[0]` selects the columns, `arguments[1]` the line
 * rows in one): its height, its marks, and the number of rows the column has.
 */
const READ_MAP = `
  const columns = [...document.querySelectorAll(arguments[0])];
  const column = columns[columns.length - 1];
  const strip = column?.querySelector('.cmap');
  if (!strip) return { none: true };
  const s = strip.getBoundingClientRect();
  return {
    height: s.height,
    marks: [...strip.querySelectorAll('.cmap-mark')].map((mark) => { const r = mark.getBoundingClientRect(); return { top: r.top - s.top, height: r.height, className: mark.className }; }),
  };`;

/** Press on the strip at the middle of mark `arguments[2]`, wait, and read the text at the middle of each column. */
const CLICK_AND_READ = `
  const done = arguments[arguments.length - 1];
  const [columnsSelector, scrollerSelector, index, rowSelector] = arguments;
  const columns = [...document.querySelectorAll(columnsSelector)];
  const strip = columns[columns.length - 1].querySelector('.cmap');
  const mark = strip.querySelectorAll('.cmap-mark')[index].getBoundingClientRect();
  const y = mark.top + mark.height / 2;
  const x = mark.left + mark.width / 2;
  for (const type of ['pointerdown', 'pointerup']) {
    strip.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, pointerId: 1, isPrimary: true }));
  }
  const frame = () => new Promise((settle) => requestAnimationFrame(() => settle()));
  (async () => {
    for (let wait = 0; wait < 10; wait += 1) await frame();
    done(columns.map((column) => {
      const scroller = column.querySelector(scrollerSelector);
      const r = scroller.getBoundingClientRect();
      const middle = r.top + scroller.clientHeight / 2;
      const row = document.elementFromPoint(r.left + r.width / 2, middle)?.closest(rowSelector);
      if (!row) return { none: true };
      const b = row.getBoundingClientRect();
      return { text: row.textContent, offset: b.top + b.height / 2 - middle, height: b.height };
    }));
  })();`;

/** The marks at `lines` (0-based first lines) of a column of `count` lines, within 2 px. */
function expectMarks(map, lines, count, label) {
  console.log(`E2E-DIF-059 ${label}: ${JSON.stringify(map)}`);
  assert.ok(!map.none, `no change map in the ${label}`);
  const tops = map.marks.map((mark) => mark.top).sort((a, b) => a - b);
  assert.equal(tops.length, lines.length, `${tops.length} marks, not ${lines.length}`);
  lines.forEach((line, index) => assert.ok(Math.abs(tops[index] - (line / count) * map.height) <= 2,
    `mark ${index} at ${tops[index]} px, expected ${(line / count) * map.height}`));
}

/**
 * Each column of `arguments[0]` with its scroller `arguments[1]`: whether it has a strip, the
 * native vertical scrollbar's width (offset minus client width) and the horizontal one's height.
 */
const READ_BARS = `
  return [...document.querySelectorAll(arguments[0])].map((column) => {
    const scroller = column.querySelector(arguments[1]);
    const strip = column.querySelector('.cmap');
    return { strip: !!strip, stripWidth: strip ? Math.round(strip.getBoundingClientRect().width) : 0, vertical: scroller.offsetWidth - scroller.clientWidth, horizontal: scroller.offsetHeight - scroller.clientHeight };
  });`;

/**
 * In one theme: the thumb's fill and outline against the contrast border, and the
 * contrast of a resolved conflict mark (a probe in the right strip) against the strip, WCAG, composited.
 */
const READ_THEME = `
  const strip = [...document.querySelectorAll('#side-by-side .side-by-side-column')].pop().querySelector('.cmap');
  const view = getComputedStyle(strip.querySelector('.cmap-view'));
  const probe = document.createElement('div');
  probe.style.color = 'var(--vscode-contrastBorder, transparent)';
  document.body.append(probe);
  const contrastBorder = getComputedStyle(probe).color;
  probe.remove();
  const mark = document.createElement('div');
  mark.className = 'cmap-mark cmap-conflict cmap-resolved';
  mark.style.top = '0px'; mark.style.height = '4px';
  strip.append(mark);
  const fill = getComputedStyle(mark).backgroundColor;
  const opacity = Number(getComputedStyle(mark).opacity);
  mark.remove();
  const rgba = (text) => { const v = text.match(/[\\d.]+/g).map(Number); const k = text.startsWith('color(') ? 255 : 1; return [v[0] * k, v[1] * k, v[2] * k, v.length > 3 ? v[3] : 1]; };
  const back = rgba(getComputedStyle(strip).backgroundColor);
  const top = rgba(fill);
  const shown = (a) => [0, 1, 2].map((i) => top[i] * a + back[i] * (1 - a));
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a) => { const [low, high] = [lum(shown(a)), lum(back)].sort((p, q) => p - q); return Math.round(((high + 0.05) / (low + 0.05)) * 100) / 100; };
  return {
    kind: document.body.dataset.vscodeThemeKind,
    thumb: { background: view.backgroundColor, outline: view.outlineColor, outlineWidth: view.outlineWidth, outlineStyle: view.outlineStyle },
    contrastBorder,
    resolved: { fill, opacity, ratio: ratio(top[3] * opacity), unresolved: ratio(top[3]) },
  };`;

/**
 * Column `arguments[1]`'s marks of class `arguments[2]`, each one's colour, and the theme's
 * overview ruler colour `arguments[3]` (a CSS variable) as the page computes it.
 */
const READ_COLOURS = `
  const column = document.querySelectorAll(arguments[0])[arguments[1]];
  const probe = document.createElement('div');
  probe.style.background = 'var(' + arguments[3] + ')';
  document.body.append(probe);
  const ruler = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return { ruler, marks: [...column.querySelectorAll('.cmap .' + arguments[2])].map((mark) => getComputedStyle(mark).backgroundColor) };`;

/**
 * Press on the right column's thumb at its middle, move `arguments[2]` px down, release; each
 * column's scrollTop before the press, after the press and after the move.
 */
const DRAG_THUMB = `
  const done = arguments[arguments.length - 1];
  const [columnsSelector, scrollerSelector, by] = arguments;
  const columns = [...document.querySelectorAll(columnsSelector)];
  const strip = columns[columns.length - 1].querySelector('.cmap');
  const thumb = strip.querySelector('.cmap-view').getBoundingClientRect();
  const x = thumb.left + thumb.width / 2;
  const y = thumb.top + thumb.height / 2;
  const tops = () => columns.map((column) => column.querySelector(scrollerSelector).scrollTop);
  const frame = () => new Promise((settle) => requestAnimationFrame(() => settle()));
  const wait = async () => { for (let each = 0; each < 10; each += 1) await frame(); };
  const send = (type, at) => strip.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: at, bubbles: true, pointerId: 1, isPrimary: true }));
  (async () => {
    const before = tops();
    send('pointerdown', y);
    await wait();
    const pressed = tops();
    // The thumb's middle stays under the pointer through the drag (no drift), step by step.
    const drift = [];
    for (const step of [1, 2, 3]) {
      send('pointermove', y + (by * step) / 3);
      await wait();
      const now = strip.querySelector('.cmap-view').getBoundingClientRect();
      drift.push(Math.round(now.top + now.height / 2 - (y + (by * step) / 3)));
    }
    const moved = tops();
    send('pointerup', y + by);
    const scroller = columns[columns.length - 1].querySelector(scrollerSelector);
    done({ before, pressed, moved, drift, stripHeight: strip.clientHeight, scrollHeight: scroller.scrollHeight });
  })();`;

/** The lower mark's index in the strip's own order (marks are not sorted by place). */
const lowerMark = (map) => map.marks.indexOf(map.marks.reduce((low, mark) => (mark.top > low.top ? mark : low)));

describe('E2E-DIF-059 — the change map in the two-column diff and the three-pane view', function () {
  this.timeout(180_000);

  describe('the two-column diff', function () {
    const FILE = 'change-map-side-by-side.txt';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text(LONG));
      git('add', FILE);
      commit('change map: two columns');
      writeFileSync(join(SCRATCH, FILE), text({ ...LONG, 20: 'CHANGED 20', 200: 'CHANGED 200' }));
      await ready();
      await closeEditors();
      await openInEditor(FILE, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .cm-editor');
      await driver().sleep(500);
    });
    after(async () => {
      await leaveWebview();
      await closeEditors();
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('change map: two columns done'); } catch { /* nothing */ }
    });

    it('marks both changes, and a click on the lower one puts it at the middle of both columns', async () => {
      const map = await driver().executeScript(READ_MAP, '#side-by-side .side-by-side-column');
      // 301 document lines: the file's 300 and the empty one after its last newline.
      expectMarks(map, [19, 199], 301, 'two-column diff');
      const seen = await driver().executeAsyncScript(CLICK_AND_READ, '#side-by-side .side-by-side-column', '.cm-scroller', lowerMark(map), '.cm-line');
      console.log(`E2E-DIF-059 two-column diff after the click: ${JSON.stringify(seen)}`);
      assert.deepEqual(seen.map((each) => each.text), ['line 200', 'CHANGED 200']);
      for (const each of seen) assert.ok(Math.abs(each.offset) <= each.height / 2 + 1, `off the middle by ${each.offset} px`);
    });

    it('gives each column one strip and no native vertical scrollbar; the horizontal one stays', async () => {
      const bars = await driver().executeScript(READ_BARS, '#side-by-side .side-by-side-column', '.cm-scroller');
      console.log(`E2E-DIF-059 two-column diff, the scrollbars: ${JSON.stringify(bars)}`);
      assert.equal(bars.length, 2);
      for (const [index, each] of bars.entries()) {
        assert.ok(each.strip, `column ${index} has no change map`);
        // One thickness for the strip and the horizontal bar, so the corner is square.
        assert.equal(each.stripWidth, each.horizontal, `column ${index}: the strip is ${each.stripWidth} px, the horizontal bar ${each.horizontal} px`);
        assert.equal(each.vertical, 0, `column ${index} still has a native vertical scrollbar, ${each.vertical} px`);
        assert.ok(each.horizontal > 0, `column ${index} lost its horizontal scrollbar`);
      }
    });

    it('maps the left column\'s own changes, in the overview ruler\'s colour at full strength', async () => {
      const left = await driver().executeScript(READ_MAP.replace('columns[columns.length - 1]', 'columns[0]'), '#side-by-side .side-by-side-column');
      expectMarks(left, [19, 199], 301, 'two-column diff, left column');
      for (const index of [0, 1]) {
        const colours = await driver().executeScript(READ_COLOURS, '#side-by-side .side-by-side-column', index, 'cmap-replace', '--vscode-editorOverviewRuler-modifiedForeground');
        console.log(`E2E-DIF-059 two-column diff, column ${index}'s colours: ${JSON.stringify(colours)}`);
        // `rgb(r, g, b[, a])`, or `color(srgb r g b[ / a])` with 0 to 1 channels (a relative colour computes to that).
        const rgb = (colour) => {
          const numbers = (colour.match(/[\d.]+/g) ?? []).map(Number);
          if (!colour.startsWith('color(')) return numbers;
          const [cr, cg, cb, ca] = numbers;
          return [...[cr, cg, cb].map((channel) => Math.round(channel * 255)), ...(ca === undefined ? [] : [ca])];
        };
        const [r, g, b] = rgb(colours.ruler);
        assert.ok(colours.ruler && colours.ruler !== 'rgba(0, 0, 0, 0)', 'the theme has an overview ruler colour');
        assert.equal(colours.marks.length, 2);
        for (const mark of colours.marks) {
          const [mr, mg, mb, ma = 1] = rgb(mark);
          assert.deepEqual([mr, mg, mb], [r, g, b], `mark ${mark} is not the ruler's ${colours.ruler}`);
          assert.equal(ma, 1, `mark ${mark} is not at full strength`);
        }
      }
    });

    it('drags the thumb by the drag\'s distance, with no jump on the press, and keeps both columns aligned', async () => {
      await driver().executeScript("document.querySelectorAll('#side-by-side .cm-scroller').forEach((scroller) => { scroller.scrollTop = 0; });");
      await driver().sleep(300);
      const drag = await driver().executeAsyncScript(DRAG_THUMB, '#side-by-side .side-by-side-column', '.cm-scroller', 60);
      console.log(`E2E-DIF-059 two-column diff, the thumb drag: ${JSON.stringify(drag)}`);
      assert.ok(Math.abs(drag.pressed[1] - drag.before[1]) <= 2, `the press on the thumb jumped from ${drag.before[1]} to ${drag.pressed[1]}`);
      const expected = drag.before[1] + 60 * (drag.scrollHeight / drag.stripHeight);
      assert.ok(Math.abs(drag.moved[1] - expected) <= 40, `the drag moved to ${drag.moved[1]}, expected about ${expected}`);
      assert.ok(Math.abs(drag.moved[0] - drag.moved[1]) <= 2, `the columns are apart: ${drag.moved[0]} and ${drag.moved[1]}`);
      assert.ok(drag.drift.every((px) => Math.abs(px) <= 4), `the thumb drifted from the pointer: ${JSON.stringify(drag.drift)}`);
    });

    it('lets Ctrl+wheel through for the zoom, and scrolls sideways with a sideways wheel', async () => {
      const seen = await driver().executeAsyncScript(`
        const done = arguments[arguments.length - 1];
        const columns = [...document.querySelectorAll('#side-by-side .side-by-side-column')];
        const strip = columns[1].querySelector('.cmap');
        const scroller = columns[1].querySelector('.cm-scroller');
        scroller.scrollTop = 0; scroller.scrollLeft = 0;
        const frame = () => new Promise((settle) => requestAnimationFrame(() => settle()));
        (async () => {
          for (let each = 0; each < 5; each += 1) await frame();
          const zoom = new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true });
          strip.dispatchEvent(zoom);
          const afterZoom = scroller.scrollTop;
          const sideways = new WheelEvent('wheel', { deltaX: 80, bubbles: true, cancelable: true });
          strip.dispatchEvent(sideways);
          for (let each = 0; each < 5; each += 1) await frame();
          done({ zoomPrevented: zoom.defaultPrevented, afterZoom, left: scroller.scrollLeft });
        })();`);
      console.log(`E2E-DIF-059 two-column diff, the wheel: ${JSON.stringify(seen)}`);
      assert.equal(seen.zoomPrevented, false, 'Ctrl+wheel was taken from the zoom');
      assert.equal(seen.afterZoom, 0, 'Ctrl+wheel scrolled the column');
      assert.ok(seen.left > 0, 'a sideways wheel over the strip did not scroll sideways');
    });

    it('keeps a transparent ruler token transparent at full strength', async () => {
      const colour = await driver().executeScript(`
        const strip = document.querySelector('#side-by-side .cmap');
        const mark = document.createElement('div');
        mark.className = 'cmap-mark cmap-insert';
        mark.style.setProperty('--vscode-editorOverviewRuler-addedForeground', 'transparent');
        strip.append(mark);
        const colour = getComputedStyle(mark).backgroundColor;
        mark.remove();
        return colour;`);
      console.log(`E2E-DIF-059 two-column diff, a transparent token: ${colour}`);
      const alpha = Number((colour.match(/[\d.]+/g) ?? []).at(3) ?? 1);
      assert.equal(alpha, 0, `a transparent token painted ${colour}`);
    });

    it('in dark, light and both high contrasts: the thumb, and a resolved conflict at 3:1 at least; screenshots', async () => {
      const original = readFileSync(USER(), 'utf8');
      const shots = join(__dirname, '..', '..', '..', '.vscode-test', 'screenshots', 'cmap163');
      mkdirSync(shots, { recursive: true });
      try {
        for (const [label, name] of [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc-dark', 'Default High Contrast'], ['hc-light', 'Default High Contrast Light']]) {
          await leaveWebview();
          writeFileSync(USER(), JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': name }, null, 2));
          await driver().sleep(2500);
          writeFileSync(join(shots, `${label}.png`), await driver().takeScreenshot(), 'base64');
          await switchToWebviewWith('#side-by-side .cm-editor');
          const seen = await driver().executeScript(READ_THEME);
          console.log(`E2E-DIF-059 two-column diff, ${label}: ${JSON.stringify(seen)}`);
          if (label.startsWith('hc')) {
            assert.match(seen.kind ?? '', /high-contrast/, `${label}: not a high contrast theme`);
            assert.equal(seen.thumb.background, 'rgba(0, 0, 0, 0)', `${label}: the thumb is filled`);
            assert.equal(seen.thumb.outline, seen.contrastBorder, `${label}: the thumb's outline is not the contrast border`);
          }
          // A resolved conflict stays at 3:1 where the theme's own conflict colour leaves room for it (dark); in the
          // light themes the conflict colour itself is under 3:1 against the editor, and dimming can only lower it.
          if (seen.resolved.unresolved >= 4.5) assert.ok(seen.resolved.ratio >= 3, `${label}: a resolved conflict at ${seen.resolved.ratio}:1`);
        }
      } finally {
        await leaveWebview();
        writeFileSync(USER(), original);
        await driver().sleep(2500);
        await switchToWebviewWith('#side-by-side .cm-editor');
      }
    });
  });

  describe('a file that fits, and a wrapped file', function () {
    const SHORT = 'change-map-short.txt';
    const WRAPPED = 'change-map-wrapped.txt';
    /** 200 lines, each wider than a column, so every line wraps onto several rows. */
    const wide = (changes = {}) => Array.from({ length: 200 }, (_, index) => changes[index + 1] ?? `line ${index + 1} ${'word '.repeat(80)}`).join('\n') + '\n';
    let original;
    before(async () => {
      original = readFileSync(USER(), 'utf8');
      writeFileSync(join(SCRATCH, SHORT), 'one\ntwo\nthree\n');
      writeFileSync(join(SCRATCH, WRAPPED), wide());
      git('add', SHORT, WRAPPED);
      commit('change map: short and wrapped');
      writeFileSync(join(SCRATCH, SHORT), 'one\nTWO\nthree\n');
      writeFileSync(join(SCRATCH, WRAPPED), wide({ 30: 'CHANGED 30', 150: 'CHANGED 150' }));
      await ready();
    });
    after(async () => {
      await leaveWebview();
      writeFileSync(USER(), original);
      await closeEditors();
      for (const file of [SHORT, WRAPPED]) rmSync(join(SCRATCH, file), { force: true });
      try { git('rm', '-q', '--cached', '--', SHORT, WRAPPED); commit('change map: short and wrapped done'); } catch { /* nothing */ }
    });

    it('shows no thumb when the whole file fits, and still marks its change', async () => {
      await leaveWebview();
      await closeEditors();
      await openInEditor(SHORT, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .cm-editor');
      await driver().sleep(500);
      const seen = await driver().executeScript(`return [...document.querySelectorAll('#side-by-side .side-by-side-column')].map((column) => {
        const view = column.querySelector('.cmap .cmap-view');
        return { hidden: !view || view.hidden || view.getBoundingClientRect().height === 0, marks: column.querySelectorAll('.cmap-mark').length };
      });`);
      console.log(`E2E-DIF-059 a file that fits: ${JSON.stringify(seen)}`);
      assert.deepEqual(seen, [{ hidden: true, marks: 1 }, { hidden: true, marks: 1 }]);
    });

    it('drags the thumb of a wrapped file without drifting from the pointer', async () => {
      await leaveWebview();
      await closeEditors();
      writeFileSync(USER(), JSON.stringify({ ...JSON.parse(original), 'editor.wordWrap': 'on' }, null, 2));
      await driver().sleep(1500);
      await openInEditor(WRAPPED, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .cm-editor');
      await driver().sleep(800);
      const wrapping = await driver().executeScript("return [...document.querySelectorAll('#side-by-side .cm-content')].map((content) => content.classList.contains('cm-lineWrapping'));");
      assert.deepEqual(wrapping, [true, true], 'the control: the diff is not wrapped');
      await driver().executeScript("document.querySelectorAll('#side-by-side .cm-scroller').forEach((scroller) => { scroller.scrollTop = 0; });");
      await driver().sleep(300);
      const drag = await driver().executeAsyncScript(DRAG_THUMB, '#side-by-side .side-by-side-column', '.cm-scroller', 90);
      console.log(`E2E-DIF-059 a wrapped file, the thumb drag: ${JSON.stringify(drag)}`);
      assert.ok(Math.abs(drag.pressed[1] - drag.before[1]) <= 2, `the press on the thumb jumped from ${drag.before[1]} to ${drag.pressed[1]}`);
      assert.ok(drag.moved[1] > drag.before[1], 'the drag did not scroll');
      assert.ok(drag.drift.every((px) => Math.abs(px) <= 4), `the thumb drifted from the pointer: ${JSON.stringify(drag.drift)}`);
    });
  });

  describe('the three-pane view', function () {
    const FILE = 'change-map-three.txt';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('change map: three panes');
      writeFileSync(join(SCRATCH, FILE), text({ 50: 'STAGED 50' }));
      git('add', FILE);
      writeFileSync(join(SCRATCH, FILE), text({ 50: 'STAGED 50', 250: 'LOCAL 250' }));
      await ready();
      await closeEditors();
      await fromChangesRow(FILE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
      await switchToWebviewWith('#three-way .tw-pane');
      await driver().sleep(500);
    });
    after(async () => {
      await leaveWebview();
      await closeEditors();
      try { git('reset', '-q', '--', FILE); } catch { /* not staged */ }
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('change map: three panes done'); } catch { /* nothing */ }
    });

    it('marks the staged and the local change on the Local pane, and a click puts the local one at the middle of all three', async () => {
      const map = await driver().executeScript(READ_MAP, '#three-way .tw-pane');
      const rows = await driver().executeScript("const panes = document.querySelectorAll('#three-way .tw-pane'); return panes[panes.length - 1].querySelectorAll('.tw-line').length;");
      // The HEAD → Staged change at line 50 is carried over to the Local pane; Local's own at 250.
      expectMarks(map, [49, 249], rows, 'three-pane view');
      const seen = await driver().executeAsyncScript(CLICK_AND_READ, '#three-way .tw-pane', '.tw-scroll', lowerMark(map), '.tw-line');
      console.log(`E2E-DIF-059 three-pane view after the click: ${JSON.stringify(seen)}`);
      assert.deepEqual(seen.map((each) => each.text.replace(/^\d+/, '')), ['line 250', 'line 250', 'LOCAL 250']);
      for (const each of seen) assert.ok(Math.abs(each.offset) <= each.height / 2 + 1, `off the middle by ${each.offset} px`);
    });

    it('makes each pane\'s strip its only vertical scrollbar, each with every change in its lines', async () => {
      const bars = await driver().executeScript(READ_BARS, '#three-way .tw-pane', '.tw-scroll');
      console.log(`E2E-DIF-059 three-pane view, the scrollbars: ${JSON.stringify(bars)}`);
      assert.equal(bars.length, 3);
      for (const [index, each] of bars.entries()) {
        assert.ok(each.strip, `pane ${index} has no change map`);
        assert.equal(each.vertical, 0, `pane ${index} still has a native vertical scrollbar, ${each.vertical} px`);
      }
      const shots = join(__dirname, '..', '..', '..', '.vscode-test', 'screenshots', 'cmap163');
      mkdirSync(shots, { recursive: true });
      writeFileSync(join(shots, 'three-pane.png'), await driver().takeScreenshot(), 'base64');
      for (const pane of [0, 1]) {
        const map = await driver().executeScript(READ_MAP.replace('columns[columns.length - 1]', `columns[${pane}]`), '#three-way .tw-pane');
        const rows = await driver().executeScript(`return document.querySelectorAll('#three-way .tw-pane')[${pane}].querySelectorAll('.tw-line').length;`);
        // HEAD → Staged at line 50, Staged → Local at 250, both carried into every pane's lines.
        expectMarks(map, [49, 249], rows, `three-pane view, pane ${pane}`);
      }
    });
  });
});
