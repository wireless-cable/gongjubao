/**
 * E2E-DIF-123 — continuous, rounded blocks in VS Code's diff colours, in a rendered window.
 *
 * @covers REQ-DIF-123
 *
 * UT-DIF-123 holds which class each line and mark gets. What only a rendered window answers: that the painted areas
 * of adjacent changed lines meet (an inline mark paints only its font's height, so a stack of them had a 3.59 px strip
 * of the line colour between each two), that the colours are the theme's `diffEditor.*` values, and that only a
 * block's first and last line are rounded; that changed-character highlights touching from one line to the next are one
 * shape, rounded and (in high contrast) bordered at its outer edges only; and that brackets take the theme's bracket
 * colours by nesting level, as the editor's bracket pair colourization, following its two settings. The case: a changed
 * block of one paired line and three lines in no pair, an added block of three lines, a re-indented block whose marks
 * sit at the same columns on two adjacent lines, and an unchanged line of nested brackets. Dark Modern, Light Modern and
 * Dark High Contrast; the window's default theme and settings are put back afterwards.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { VSBrowser, By, Key } = require('vscode-extension-tester');
const { skipBecause, ready, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, compareWithStaged, closeMergeView, runCommandByKeyboard } = require('../support/chrome');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'diff-blocks.ts';
const TIMEOUT = 30_000;
const BRACKETS = 'console.log({ b: [1, (2)] });';
const OLD = `keep 1\ntotal = 0;\nkeep 3\nkeep 4\n  first();\n  second();\n${BRACKETS}\n`;
const NEW = `keep 1\ntotal = 1;\nalpha beta gamma\ndelta epsilon\nzeta eta theta\nkeep 3\nadded one\nadded two\nadded three\nkeep 4\n    first();\n    second();\n${BRACKETS}\n`;

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');

/**
 * Each line of interest: the area its strong colour or line colour paints (a mark's box when the line has one, else
 * the line's), its colours and its corner radii; and what the theme says, each probed from the same variable.
 */
const MEASURE = `
  const probe = (value, property = 'backgroundColor') => {
    const p = document.createElement('div');
    p.style[property] = value;
    document.body.append(p);
    const out = getComputedStyle(p)[property];
    p.remove();
    return out;
  };
  const columns = [...document.querySelectorAll('#side-by-side .cm-content')];
  const read = (column, text) => {
    const line = [...columns[column].querySelectorAll('.cm-line')].find((l) => l.textContent === text);
    if (!line) return null;
    const mark = line.querySelector('.tw-text-removed, .tw-text-inserted');
    const box = (mark ?? line).getBoundingClientRect();
    const style = getComputedStyle(line);
    const radius = (s) => [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomLeftRadius, s.borderBottomRightRadius].join(' ');
    return { text, top: box.top, bottom: box.bottom, background: style.backgroundColor, radius: radius(style) };
  };
  // Sub-pixel layout can leave a few hundredths of a pixel either way; anything from 0.05 px on is a visible seam.
  const gaps = (lines) => lines.slice(1).map((line, i) => { if (!line || !lines[i]) return null; const gap = line.top - lines[i].bottom; return Math.abs(gap) < 0.05 ? 0 : Math.round(gap * 100) / 100; });
  const changed = ['total = 1;', 'alpha beta gamma', 'delta epsilon', 'zeta eta theta'].map((t) => read(1, t));
  const added = ['added one', 'added two', 'added three'].map((t) => read(1, t));
  const indented = ['    first();', '    second();'].map((t) => read(1, t));
  return {
    changed, added, indented, old: read(0, 'total = 0;'),
    gaps: { changed: gaps(changed), added: gaps(added), indented: gaps(indented) },
    want: {
      removedLine: probe('var(--vscode-diffEditor-removedLineBackground, var(--vscode-diffEditor-removedTextBackground, transparent))'),
      addedLine: probe('var(--vscode-diffEditor-insertedLineBackground, var(--vscode-diffEditor-insertedTextBackground, transparent))'),
      addedText: probe('var(--vscode-diffEditor-insertedTextBackground, transparent)'),
      removedText: probe('var(--vscode-diffEditor-removedTextBackground, transparent)'),
      addedBorder: probe('var(--vscode-diffEditor-insertedTextBorder, transparent)', 'color'),
      removedBorder: probe('var(--vscode-diffEditor-removedTextBorder, transparent)', 'color'),
    },
  };`;

/** Sets a user setting (undefined removes it), outside the webview, and comes back into it. */
async function set(key, value) {
  await leaveWebview();
  const current = JSON.parse(readFileSync(settings, 'utf8'));
  if (value === undefined) delete current[key];
  else current[key] = value;
  writeFileSync(settings, JSON.stringify(current, null, 2));
  await driver().sleep(2500);
  await switchToWebviewWith('#side-by-side .cm-editor');
}
const theme = (name) => set('workbench.colorTheme', name);

/**
 * The bracket line on the newer side: each character's drawn colour; and the theme's bracket colours, the unset and
 * transparent ones left out as the editor leaves them out, and its foreground, each probed from the variable.
 */
const BRACKET_COLOURS = `
  const probe = (value) => { const p = document.createElement('div'); p.style.color = value; document.body.append(p); const out = getComputedStyle(p).color; p.remove(); return out; };
  const line = [...document.querySelectorAll('#side-by-side .cm-content')[1].querySelectorAll('.cm-line')].find((l) => l.textContent === ${JSON.stringify(BRACKETS)});
  if (!line) return null;
  const drawn = [];
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) for (const c of node.textContent) drawn.push(getComputedStyle(node.parentElement).color);
  const transparent = (c) => c === 'rgba(0, 0, 0, 0)';
  const pool = [1, 2, 3, 4, 5, 6].map((n) => probe('var(--vscode-editorBracketHighlight-foreground' + n + ', transparent)')).filter((c) => !transparent(c));
  return { drawn, pool, foreground: probe('var(--vscode-editor-foreground)') };`;
/** The offsets of the bracket line's brackets and their levels: ( { [ ( ) ] } ). */
const BRACKET_AT = [...BRACKETS].flatMap((c, at) => ('([{'.includes(c) || ')]}'.includes(c) ? [at] : []));
const LEVELS = [0, 1, 2, 3, 3, 2, 1, 0];
const LEVELS_APART = [0, 0, 0, 1, 1, 0, 0, 0];

/** Waits until the bracket line is drawn as `want(seen)` gives, and returns what it last saw. */
async function brackets(want) {
  let seen;
  await driver().wait(async () => {
    seen = await driver().executeScript(BRACKET_COLOURS);
    return seen && BRACKET_AT.every((at, i) => seen.drawn[at] === want(seen)[i]);
  }, TIMEOUT).catch(() => {});
  return seen;
}

/**
 * The shapes the highlights of one CodeMirror pane are drawn as (REQ-DIF-123), checked against the highlights' own
 * boxes with the paths' own hit tests: every box lies in a shape; along each box edge, a point where another box
 * continues across is a seam (filled, no border), any other is on the outline (the border, in high contrast dashed,
 * goes there); a corner with nothing beyond it is rounded (a point just inside it is not filled); where a box's edge
 * runs on past a box above or below, the step bends outward (a point just outside both boxes is filled). Points are
 * kept 5 px from a corner along an edge, where the rounding is.
 */
const SHAPES = `
  const [selector, index] = arguments;
  const editor = document.querySelectorAll(selector)[index];
  if (!editor) return { boxes: 0, paths: [], failures: ['no pane ' + selector + ' ' + index], counts: {} };
  const svgs = [...editor.querySelectorAll('svg.tw-shapes')];
  const paths = svgs.flatMap((svg) => [...svg.querySelectorAll('path.tw-shape')]);
  // A line in no pair's highlight is its text's box, without the line's padding.
  const boxes = [...editor.querySelector('.cm-content').querySelectorAll('.tw-text-removed, .tw-text-inserted')].map((e) => {
    const b = e.getBoundingClientRect();
    const s = e.classList.contains('cm-line') ? getComputedStyle(e) : null;
    return { left: b.left + (s ? parseFloat(s.paddingLeft) : 0), right: b.right - (s ? parseFloat(s.paddingRight) : 0), top: b.top, bottom: b.bottom };
  }).filter((b) => b.right > b.left);
  if (svgs.length === 0) return { boxes: boxes.length, paths: [], failures: ['no shape layer'], counts: {} };
  const origin = svgs[0].getBoundingClientRect();
  // The hit test counts the dashes' gaps as outside the stroke: test the outline itself, undashed, then put it back.
  const styled = paths.map((p) => { const s = getComputedStyle(p); return { fill: s.fill, stroke: s.stroke, dash: s.strokeDasharray }; });
  for (const p of paths) p.style.strokeDasharray = 'none';
  const at = (x, y) => new DOMPoint(x - origin.left, y - origin.top);
  const fill = (x, y) => paths.some((p) => p.isPointInFill(at(x, y)));
  const stroke = (x, y) => paths.some((p) => p.isPointInStroke(at(x, y)));
  const inBox = (x, y) => boxes.some((b) => b.left < x && x < b.right && b.top < y && y < b.bottom);
  const failures = [];
  const counts = { edge: 0, seam: 0, convex: 0, concave: 0 };
  const near = (a, b) => Math.abs(a - b) < 0.6;
  for (const b of boxes) {
    if (!fill((b.left + b.right) / 2, (b.top + b.bottom) / 2)) failures.push(['not in a shape', b]);
    const sides = [];
    for (const f of [0.5]) sides.push([b.left, b.top + (b.bottom - b.top) * f, -1, 0], [b.right, b.top + (b.bottom - b.top) * f, 1, 0]);
    // Along the top and bottom, away from a corner of this box or of a box across that line, where the outline bends.
    const bends = (y) => boxes.filter((o) => near(o.top, y) || near(o.bottom, y)).flatMap((o) => [o.left, o.right]);
    for (const [y, dy] of [[b.top, -1], [b.bottom, 1]]) {
      const away = bends(y);
      for (let x = b.left + 5; x <= b.right - 5; x += 3) if (away.every((at) => Math.abs(at - x) >= 5)) sides.push([x, y, 0, dy]);
    }
    // An outer edge is the outline: filled just inside, not just outside, so the border (drawn on the outline) is there.
    // A seam is filled on both sides: no outline runs along it, so no border.
    for (const [x, y, dx, dy] of sides) {
      const [inside, beyond] = [fill(x - dx * 0.5, y - dy * 0.5), fill(x + dx * 0.5, y + dy * 0.5)];
      if (inBox(x + dx, y + dy)) { counts.seam++; if (!inside || !beyond || stroke(x, y)) failures.push(['seam', x, y]); }
      else { counts.edge++; if (!inside || beyond) failures.push(['open edge', x, y]); }
    }
    for (const [x, y, dx, dy] of [[b.left, b.top, -1, -1], [b.right, b.top, 1, -1], [b.left, b.bottom, -1, 1], [b.right, b.bottom, 1, 1]]) {
      // Nothing beyond the corner: not across its side (a step in), not across its top or bottom, not diagonally.
      const outside = !inBox(x + dx * 0.5, y - dy * 1) && !inBox(x - dx * 1, y + dy * 0.5) && !inBox(x + dx * 0.5, y + dy * 0.5);
      if (outside) { counts.convex++; if (fill(x - dx * 0.4, y - dy * 0.4)) failures.push(['square corner', x, y]); }
      // A step: the box's top or bottom edge runs on outside the box across it, which ends at this x.
      const across = boxes.find((o) => o !== b && near(dy < 0 ? o.bottom : o.top, y) && o.left < x + dx * 0.5 && x + dx * 0.5 < o.right);
      if (across && !inBox(x + dx * 0.6, y - dy * 0.6)) { counts.concave++; if (!fill(x + dx * 0.6, y - dy * 0.6)) failures.push(['step not rounded', x, y]); }
    }
  }
  for (const p of paths) p.style.strokeDasharray = '';
  // Every outline is closed.
  for (const p of paths) if (!/Z$/.test(p.getAttribute('d')) || (p.getAttribute('d').match(/M/g) ?? []).length !== (p.getAttribute('d').match(/Z/g) ?? []).length) failures.push(['open path', p.getAttribute('d')]);
  return { boxes: boxes.length, failures, counts, paths: paths.map((p, i) => ({ d: p.getAttribute('d'), ...styled[i] })) };`;

/** The checks of `SHAPES`: no failure, and every highlight measured. */
function checkShapes(shapes, label) {
  assert.ok(shapes.boxes > 0, `${label}: no highlight to check`);
  assert.deepEqual(shapes.failures, [], `${label}: ${JSON.stringify(shapes)}`);
}

const ROUND = '4px';
const corners = (top, bottom) => [top, top, bottom, bottom].join(' ');

describe('E2E-DIF-123 — continuous, rounded blocks in VS Code\'s diff colours', function () {
  this.timeout(240_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), OLD);
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'diff blocks: a file to compare');
    writeFileSync(join(SCRATCH, FILE), NEW);
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await compareWithStaged(FILE);
    await switchToWebviewWith('#side-by-side .cm-editor');
  });

  after(async () => {
    await theme(undefined);
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'diff blocks: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  for (const name of ['Default Dark Modern', 'Default Light Modern', 'Default High Contrast']) {
    it(`${name}: no gap between adjacent changed lines, the theme's diff colours, rounded only at a block's ends`, async () => {
      await theme(name);
      const seen = await driver().executeScript(MEASURE);
      console.log(`E2E-DIF-123 ${name}: ${JSON.stringify(seen.gaps)}`);
      const { want } = seen;
      assert.ok([...seen.changed, ...seen.added, ...seen.indented, seen.old].every(Boolean), `every line is shown: ${JSON.stringify(seen)}`);
      // Before: 3.59 px between each two lines of the changed block.
      assert.deepEqual(seen.gaps, { changed: [0, 0, 0], added: [0, 0], indented: [0] }, 'the painted areas of adjacent lines meet');
      assert.equal(seen.old.background, want.removedLine, 'the older side\'s changed line: the removed line colour');
      for (const line of [...seen.changed, ...seen.added, ...seen.indented]) {
        assert.equal(line.background, want.addedLine, `${line.text}: the inserted line colour`);
      }
      assert.deepEqual(seen.changed.map((l) => l.radius), [corners(ROUND, '0px'), corners('0px', '0px'), corners('0px', '0px'), corners('0px', ROUND)]);
      assert.deepEqual(seen.added.map((l) => l.radius), [corners(ROUND, '0px'), corners('0px', '0px'), corners('0px', ROUND)]);
      assert.equal(seen.old.radius, corners(ROUND, ROUND), 'a block of one line: rounded at both ends');
      // The changed characters: the 1 of total = 1; and the three lines in no pair under it are one shape (a narrow
      // mark over whole lines: a staircase), the 0 on the older side stands alone, the two indentations are one shape.
      for (const column of [0, 1]) {
        const shapes = await driver().executeScript(SHAPES, '#side-by-side .cm-editor', column);
        checkShapes(shapes, `${name}, column ${column}`);
        assert.equal(shapes.paths.length, 2, `${name}, column ${column}: the shapes ${JSON.stringify(shapes.paths)}`);
        for (const path of shapes.paths) {
          assert.equal(path.fill, column === 0 ? want.removedText : want.addedText, `${name}: a shape in the theme's text colour`);
          if (want.addedBorder !== 'rgba(0, 0, 0, 0)') assert.deepEqual([path.stroke, path.dash !== 'none'], [column === 0 ? want.removedBorder : want.addedBorder, true], `${name}: the dashed text border`);
        }
      }
      // REQ-DIF-123 (4): brackets by nesting level in the theme's bracket colours; text no rule colours, as . and ;, in
      // the editor's foreground, as the editor draws it.
      const drawn = await brackets(({ pool }) => LEVELS.map((level) => pool[level % pool.length]));
      assert.ok(drawn && drawn.pool.length > 0, `the theme has bracket colours: ${JSON.stringify(drawn)}`);
      assert.deepEqual(BRACKET_AT.map((at) => drawn.drawn[at]), LEVELS.map((level) => drawn.pool[level % drawn.pool.length]), `${name}: the brackets by level: ${JSON.stringify(drawn)}`);
      for (const at of [BRACKETS.indexOf('.'), BRACKETS.indexOf(';')]) assert.equal(drawn.drawn[at], drawn.foreground, `${name}: "${BRACKETS[at]}" in editor.foreground`);
    });
  }

  it('follows editor.bracketPairColorization: a pool per bracket type, and off', async () => {
    try {
      await theme('Default Dark Modern');
      await set('editor.bracketPairColorization.independentColorPoolPerBracketType', true);
      const apart = await brackets(({ pool }) => LEVELS_APART.map((level) => pool[level]));
      assert.deepEqual(BRACKET_AT.map((at) => apart?.drawn[at]), LEVELS_APART.map((level) => apart?.pool[level]), `each bracket type its own levels: ${JSON.stringify(apart)}`);
      await set('editor.bracketPairColorization.enabled', false);
      const off = await brackets(({ foreground }) => LEVELS.map(() => foreground));
      assert.deepEqual(BRACKET_AT.map((at) => off?.drawn[at]), LEVELS.map(() => off?.foreground), `off: the brackets in their token colour: ${JSON.stringify(off)}`);
    } finally {
      await set('editor.bracketPairColorization.enabled', undefined);
      await set('editor.bracketPairColorization.independentColorPoolPerBracketType', undefined);
    }
  });

  it('puts the cursor where a click lands, inside a mark and after it (a mark is an inline block)', async () => {
    // The text node's characters, the mark's box and the line's, in the page's coordinates.
    const GEOMETRY = `
      const line = [...document.querySelectorAll('#side-by-side .cm-content')[1].querySelectorAll('.cm-line')].find((l) => l.textContent === '    first();');
      const mark = line.querySelector('.tw-text-inserted');
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let f = null;
      for (let node = walker.nextNode(); node && !f; node = walker.nextNode()) {
        const at = node.textContent.indexOf('f');
        if (at >= 0 && !mark.contains(node)) { const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 1); f = range.getBoundingClientRect(); }
      }
      const box = line.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      return { line: { left: box.left, width: box.width, top: box.top, height: box.height }, mark: { left: m.left, width: m.width, text: mark.textContent }, f: { left: f.left, width: f.width } };`;
    const CURSOR = `const c = document.querySelectorAll('#side-by-side .cm-editor')[1].querySelector('.cm-cursor'); return c ? c.getBoundingClientRect().left : null;`;
    const at = await driver().executeScript(GEOMETRY);
    assert.equal(at.mark.text, '    ', 'the indentation is the mark');
    const line = (await driver().findElements(By.css('#side-by-side .cm-content')))[1];
    const target = await line.findElement(By.xpath(".//div[contains(@class, 'cm-line') and . = '    first();']"));
    const click = async (x) => {
      await driver().actions().move({ origin: target, x: Math.round(x - (at.line.left + at.line.width / 2)), y: 0 }).click().perform();
      await driver().sleep(300);
      return driver().executeScript(CURSOR);
    };
    // A click on the left half of `f` puts the cursor before it; in the mark, before its third space.
    const beforeF = await click(at.f.left + at.f.width / 4);
    assert.ok(Math.abs(beforeF - at.f.left) < 1.5, `the cursor before "f": ${beforeF} against ${at.f.left}`);
    const space = at.mark.width / 4;
    const inMark = await click(at.mark.left + 2 * space + space / 4);
    assert.ok(Math.abs(inMark - (at.mark.left + 2 * space)) < 1.5, `the cursor before the third space: ${inMark} against ${at.mark.left + 2 * space}`);
    // The mark is as wide as the four spaces it holds: the text after it is where an unmarked line puts it.
    assert.ok(Math.abs(at.f.left - (at.mark.left + at.mark.width)) < 0.5, `"f" right after the mark: ${JSON.stringify(at)}`);
  });

  it('screenshots the diff in Dark Modern, Light Modern and Dark High Contrast (when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(shots, { recursive: true });
    for (const [label, name] of [['dark-modern', 'Default Dark Modern'], ['light-modern', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
      await theme(name);
      await leaveWebview();
      writeFileSync(join(shots, `E2E-DIF-123-${label}.png`), await driver().takeScreenshot(), 'base64');
      await switchToWebviewWith('#side-by-side .cm-editor');
    }
  });
});

/**
 * REQ-DIF-108's case, a staircase: a deleted comment over a re-indented block whose variable was renamed. Its
 * highlights are of different widths on each line; each shape of touching ones has one outline, every outer corner
 * rounded and every step bent, and in high contrast its dashed border has no open edge and none on a seam.
 */
const STAIRS_OLD = ['function total(items) {', '  let sum = 0;', '    // add each price', '    for (const item of items) {',
  '      sum += item.price * (item.count ?? [1][0]);', '    }', '  return { sum, items: [items.length] };', '}', ''].join('\n');
const STAIRS_NEW = ['function total(items) {', '  let sum = 0;', '  for (const entry of items) {', '    sum += entry.price * (entry.count ?? [1][0]);',
  '  }', '  added({ one: [1, (2)] });', '  return { sum, items: [items.length] };', '}', ''].join('\n');

describe('E2E-DIF-123 — a staircase of highlights is one outlined shape, in the two-column diff and the merge view', function () {
  this.timeout(300_000);
  const STAIRS = 'diff-stairs.ts';
  const start = () => git('rev-parse', 'HEAD').trim();
  let head;

  before(async () => {
    head = start();
    await ready();
    await closeEditors();
  });

  after(async () => {
    // The repository first: a later suite commits in it.
    for (const args of [['merge', '--abort'], ['reset', '-q', '--hard', head], ['branch', '-D', 'diff-stairs-other']]) { try { git(...args); } catch { /* so */ } }
    rmSync(join(SCRATCH, STAIRS), { force: true });
    rmSync(join(SCRATCH, 'diff-many.ts'), { force: true });
    const current = JSON.parse(readFileSync(settings, 'utf8'));
    delete current['workbench.colorTheme'];
    writeFileSync(settings, JSON.stringify(current, null, 2));
    await leaveWebview().catch(() => undefined);
    await closeEditors().catch(() => undefined);
  });

  beforeEach(async function () {
    // The selection case goes on in the two-column diff the case before it opened.
    if (this.currentTest.title.startsWith('paints the shapes over a selection')) return;
    await leaveWebview().catch(() => undefined);
    await closeEditors().catch(() => undefined);
  });

  /**
   * In each theme: each pane's shapes checked (a pane with no highlight skipped when `some`, as the merge view's
   * panes without word marks), and with E2E_SHOTS a shot as `E2E-DIF-123-<name>-<theme>.png`.
   */
  async function eachTheme(name, frame, selector, panes, some = false) {
    let checked = 0;
    for (const [label, theme] of [['dark-modern', 'Default Dark Modern'], ['light-modern', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
      await leaveWebview();
      const current = JSON.parse(readFileSync(settings, 'utf8'));
      writeFileSync(settings, JSON.stringify({ ...current, 'workbench.colorTheme': theme }, null, 2));
      await driver().sleep(2500);
      if (process.env.E2E_SHOTS) {
        mkdirSync(process.env.E2E_SHOTS, { recursive: true });
        writeFileSync(join(process.env.E2E_SHOTS, `E2E-DIF-123-${name}-${label}.png`), await driver().takeScreenshot(), 'base64');
      }
      await switchToWebviewWith(frame);
      for (const pane of panes) {
        const shapes = await driver().executeScript(SHAPES, selector, pane);
        console.log(`E2E-DIF-123 ${name} ${label} pane ${pane}: ${JSON.stringify({ boxes: shapes.boxes, counts: shapes.counts, shapes: shapes.paths.length })}`);
        if (some && shapes.boxes === 0) continue;
        checkShapes(shapes, `${name} ${label} pane ${pane}`);
        checked += shapes.counts.concave;
      }
    }
    // The control: the case has steps to bend.
    assert.ok(checked > 0, `${name}: no step in the staircase`);
  }

  it('two-column diff: one closed outline per shape, steps rounded, no open edge', async () => {
    writeFileSync(join(SCRATCH, STAIRS), STAIRS_OLD);
    git('add', STAIRS);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'diff stairs: base');
    writeFileSync(join(SCRATCH, STAIRS), STAIRS_NEW);
    await openInEditor(STAIRS, TIMEOUT);
    await compareWithStaged(STAIRS);
    await switchToWebviewWith('#side-by-side .cm-editor');
    await driver().sleep(1500);
    await eachTheme('stairs-sbs', '#side-by-side .cm-editor', '#side-by-side .cm-editor', [0, 1]);
  });

  it('paints the shapes over a selection, under the text', async () => {
    // A selection over the staircase on the older side: from the comment line down three lines, by keys.
    const column = (await driver().findElements(By.css('#side-by-side .cm-content')))[0];
    const comment = await column.findElement(By.xpath(".//div[contains(@class, 'cm-line') and contains(., '// add each price')]"));
    await driver().actions().move({ origin: comment, x: 0, y: 0 }).click().perform();
    await driver().actions().keyDown(Key.SHIFT).sendKeys(Key.ARROW_DOWN, Key.ARROW_DOWN, Key.ARROW_DOWN).keyUp(Key.SHIFT).perform();
    await driver().sleep(500);
    // The hit test of paint order: only the shapes and the selection take part; the topmost at a point both cover wins.
    const seen = await driver().executeScript(`
      const editor = document.querySelectorAll('#side-by-side .cm-editor')[0];
      const selected = [...editor.querySelectorAll('.cm-selectionBackground')];
      const shapes = [...editor.querySelectorAll('path.tw-shape')];
      if (selected.length === 0 || shapes.length === 0) return { selected: selected.length, shapes: shapes.length };
      const content = editor.querySelector('.cm-content');
      const svgs = [...editor.querySelectorAll('svg.tw-shapes')];
      const origin = svgs[0].getBoundingClientRect();
      const box = selected[0].getBoundingClientRect();
      const points = [];
      for (let x = box.left + 2; x < box.right - 2; x += 4) for (let y = box.top + 2; y < box.bottom - 2; y += 4) {
        if (shapes.some((p) => p.isPointInFill(new DOMPoint(x - origin.left, y - origin.top)))) points.push([x, y]);
      }
      const keep = [content.style.pointerEvents, ...svgs.map((s) => s.style.pointerEvents), ...selected.map((s) => s.style.pointerEvents)];
      content.style.pointerEvents = 'none';
      for (const each of [...svgs, ...selected]) each.style.pointerEvents = 'auto';
      const top = points.map(([x, y]) => document.elementFromPoint(x, y)).map((e) => e?.closest('svg.tw-shapes') ? 'shape' : e?.classList.contains('cm-selectionBackground') ? 'selection' : e?.className?.baseVal ?? e?.className ?? 'none');
      [content, ...svgs, ...selected].forEach((each, i) => { each.style.pointerEvents = keep[i]; });
      const layers = [...editor.querySelector('.cm-scroller').children].map((e) => [e.className.baseVal ?? e.className, getComputedStyle(e).zIndex]);
      return { selected: selected.length, shapes: shapes.length, points: points.length, top: [...new Set(top)], layers };`);
    console.log(`E2E-DIF-123 selection: ${JSON.stringify(seen)}`);
    assert.ok(seen.points > 0, `no point where a shape and the selection meet: ${JSON.stringify(seen)}`);
    assert.deepEqual(seen.top, ['shape'], `the selection is painted over the shapes: ${JSON.stringify(seen)}`);
    if (process.env.E2E_SHOTS) {
      for (const [label, name] of [['dark-modern', 'Default Dark Modern'], ['hc', 'Default High Contrast']]) {
        await leaveWebview();
        const current = JSON.parse(readFileSync(settings, 'utf8'));
        writeFileSync(settings, JSON.stringify({ ...current, 'workbench.colorTheme': name }, null, 2));
        await driver().sleep(2500);
        writeFileSync(join(process.env.E2E_SHOTS, `E2E-DIF-123-stairs-selection-${label}.png`), await driver().takeScreenshot(), 'base64');
      }
      await switchToWebviewWith('#side-by-side .cm-editor');
    }
  });

  it('paints each mark plainly when more than MAX_BOXES highlights are on screen, and draws no shapes', async () => {
    // Each line pairs with its changed line and keeps 150 one-word marks: some 6 000 boxes in the viewport.
    const MANY = 'diff-many.ts';
    const line = (word) => Array.from({ length: 150 }, (_, i) => `k${i % 10} ${word}`).join(' ');
    writeFileSync(join(SCRATCH, MANY), `${Array(60).fill(line('aa')).join('\n')}\n`);
    git('add', MANY);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'diff many: base');
    writeFileSync(join(SCRATCH, MANY), `${Array(60).fill(line('bb')).join('\n')}\n`);
    // A theme that fills the marks (High Contrast, the case before's last, only outlines them).
    const current = JSON.parse(readFileSync(settings, 'utf8'));
    writeFileSync(settings, JSON.stringify({ ...current, 'workbench.colorTheme': 'Default Dark Modern' }, null, 2));
    await driver().sleep(2500);
    await openInEditor(MANY, TIMEOUT);
    await compareWithStaged(MANY);
    await switchToWebviewWith('#side-by-side .cm-editor');
    await driver().sleep(1500);
    const seen = await driver().executeScript(`
      const pane = document.querySelectorAll('#side-by-side .cm-editor')[1];
      const mark = pane.querySelector('.cm-content span.tw-text-inserted');
      return { marks: pane.querySelectorAll('.cm-content .tw-text-inserted').length, plain: pane.querySelectorAll('.tw-plain-marks').length,
        shapes: pane.querySelectorAll('.tw-shapes').length, fill: mark && getComputedStyle(mark).backgroundImage,
        border: mark && \`\${getComputedStyle(mark).outlineStyle} \${getComputedStyle(mark).outlineColor}\`,
        // The mark's own colours, as a shape would paint them.
        want: mark && (() => { const probe = mark.appendChild(document.createElement('i'));
          probe.style.cssText = 'background-color: var(--tw-mark); color: var(--tw-mark-border)';
          const style = getComputedStyle(probe); const out = [style.backgroundColor, style.color]; probe.remove(); return out; })() };`);
    console.log(`E2E-DIF-123 many marks: ${JSON.stringify(seen)}`);
    // The control: the case puts more boxes on screen than MAX_BOXES (5 000).
    assert.ok(seen.marks > 5_000, `only ${seen.marks} marks on screen`);
    assert.deepStrictEqual([seen.plain, seen.shapes], [1, 0]);
    assert.notStrictEqual(seen.want[0], 'rgba(0, 0, 0, 0)');
    assert.strictEqual(seen.fill, `linear-gradient(${seen.want[0]}, ${seen.want[0]})`);
    assert.strictEqual(seen.border, `dashed ${seen.want[1]}`);
  });

  it('merge view: the same on a side against the merged text', async () => {
    const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-am', message);
    git('checkout', '-q', '--', '.');
    writeFileSync(join(SCRATCH, STAIRS), `${STAIRS_OLD}end = 1;\n`);
    git('add', STAIRS); commit('diff stairs: merge base');
    git('checkout', '-q', '-b', 'diff-stairs-other');
    writeFileSync(join(SCRATCH, STAIRS), `${STAIRS_OLD}end = 2;\n`); commit('diff stairs: theirs');
    git('checkout', '-q', '-');
    writeFileSync(join(SCRATCH, STAIRS), `${STAIRS_NEW}end = 3;\n`); commit('diff stairs: ours');
    try { git('merge', 'diff-stairs-other'); } catch { /* the conflict is wanted */ }
    try {
      await openInEditor(STAIRS, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Open in Merge View');
      const frame = '.mg-grid .side-by-side-column[role=region]';
      await switchToWebviewWith(frame);
      await driver().sleep(2000);
      const panes = await driver().executeScript("return document.querySelectorAll('.mg-grid .cm-editor').length;");
      await eachTheme('stairs-merge', frame, '.mg-grid .cm-editor', Array.from({ length: panes }, (_, i) => i), true);
    } finally {
      await leaveWebview();
      await closeMergeView('E2E-DIF-123').catch(() => undefined);
    }
  });
});
