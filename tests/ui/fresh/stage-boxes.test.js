/**
 * E2E-DIF-103 — staging blocks and lines by checkbox, in a rendered window.
 *
 * @covers REQ-DIF-103, REQ-A11Y-001
 *
 * UT-DIF-103 holds the arithmetic and IT-DIF-103 the host. What only a rendered window answers:
 * that Show Diff opens HEAD ↔ working tree with one box per block where ← was, that a box changes
 * nothing until the window loses focus and then stages exactly what it says, that a line's box
 * appears under the pointer and turns the block into line boxes, that a reopened diff shows what is
 * staged, and that Ctrl+Space and Space reach the boxes from the keyboard. The example: a
 * five-line block, line 8 staged alone. A staged row's click opens the same view, checked. Every box
 * of a block in one column, the block's one row above it.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { skipBecause, ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { rows, clickRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'stage-boxes.txt';
const TIMEOUT = 30_000;
const HEAD = 'a1\na2\na3\na4\na5\nold 6\nold 7\na8\n';
const WORK = 'a1\na2\na3\na4\na5\nnew 6\nnew 7\nadded 8\nadded 9\nadded 10\na8\n';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const index = () => git('show', `:${FILE}`);
const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);

/** The boxes as drawn: block or line, checked, partly checked, pending, name, and whether Tab reaches them. */
const BOXES = `
  return [...document.querySelectorAll('#side-by-side .side-by-side-box')].map((box) => ({
    kind: box.classList.contains('side-by-side-box-block') ? 'block' : 'line',
    checked: box.checked, mixed: box.indeterminate, pending: box.closest('.side-by-side-box-pending') !== null,
    label: box.getAttribute('aria-label'), tab: box.tabIndex, title: box.title,
  }));`;
const boxes = () => evaluate(BOXES);
/**
 * Where each box is drawn: its top and right against the band, and the top of the
 * working tree's line (and HEAD's, `left`) of each text, against the band too. The line height is 19.6 px here.
 */
const PLACES = `
  // The boxes' layer: the band inside its 1 px rules.
  const band = document.querySelector('#side-by-side .side-by-side-arrows').getBoundingClientRect();
  const tops = (column) => Object.fromEntries([...document.querySelectorAll('#side-by-side .cm-content')[column].querySelectorAll('.cm-line')]
    .map((line) => [line.textContent, line.getBoundingClientRect().top - band.top]));
  return {
    lines: tops(1), left: tops(0),
    boxes: [...document.querySelectorAll('#side-by-side .side-by-side-box')].map((box) => {
      const r = box.getBoundingClientRect();
      return { kind: box.classList.contains('side-by-side-box-block') ? 'block' : 'line', label: box.getAttribute('aria-label'),
        top: r.top - band.top, bottom: r.bottom - band.top, right: band.right - r.right, left: r.left - band.left };
    }),
  };`;
const places = () => evaluate(PLACES);
/** A box sits on a row when it is inside it: the row's top to 20 px below it (the line height of the tests' editor font). */
const onRow = (box, top) => box.top >= top && box.bottom <= top + 20;

/**
 * The first box's look against the theme: each colour is compared with a
 * probe painted from the same variable, and the variable itself must be set, or the probe proves nothing.
 */
const LOOK = `
  const root = getComputedStyle(document.documentElement);
  const probe = (variable) => {
    const p = document.createElement('div');
    p.style.color = 'var(' + variable + ')';
    document.body.append(p);
    const value = getComputedStyle(p).color;
    p.remove();
    return root.getPropertyValue(variable).trim() === '' ? 'unset ' + variable : value;
  };
  const box = document.querySelector('#side-by-side .side-by-side-box');
  const wrap = box.parentElement;
  const dot = getComputedStyle(wrap, '::after');
  const style = getComputedStyle(box);
  // Where the dot is drawn, against the band that shows it (it clips what passes its edges).
  const at = wrap.getBoundingClientRect();
  const band = box.closest('.side-by-side-link').getBoundingClientRect();
  const dotRight = at.right - parseFloat(dot.right), dotTop = at.top + parseFloat(dot.top);
  const inside = dotRight - parseFloat(dot.width) >= band.left && dotRight <= band.right && dotTop >= band.top;
  const focus = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
    .find((rule) => rule.selectorText === '.side-by-side-box:focus-visible')?.style;
  return {
    appearance: style.appearance, size: style.width + ' ' + style.height, radius: style.borderTopLeftRadius,
    background: style.backgroundColor, border: style.borderTopColor,
    mark: [...wrap.querySelectorAll('.side-by-side-box-mark path')].filter((p) => getComputedStyle(p).display !== 'none')
      .map((p) => p.getAttribute('class') + ' ' + getComputedStyle(p).stroke),
    focus: focus ? focus.outline : null,
    checkbox: { background: probe('--vscode-checkbox-background'), border: probe('--vscode-checkbox-border'), foreground: probe('--vscode-checkbox-foreground') },
    shadow: getComputedStyle(box).boxShadow,
    wrap: wrap.tagName + '.' + wrap.className.split(' ')[0],
    dot: dot.content === 'none' ? null : { width: dot.width, height: dot.height, colour: dot.backgroundColor, top: parseFloat(dot.top) <= 0, right: parseFloat(dot.right) <= 0, inside },
    warning: probe('--vscode-editorWarning-foreground'),
  };`;
const look = () => evaluate(LOOK);
/**
 * The toolbar: the badge (text, tooltip, colours against the theme's badge colours) and every
 * button whose label wraps onto a second line (the pending text can wrap them all).
 */
const TOOLBAR = `
  const probe = (property, variable) => {
    const p = document.createElement('div');
    p.style[property] = 'var(' + variable + ')';
    document.body.append(p);
    const value = getComputedStyle(p)[property];
    p.remove();
    return value;
  };
  const lines = (element) => {
    const tops = new Set();
    const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walk.currentNode);
      for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(Math.round(rect.top));
    }
    return tops.size;
  };
  const badge = document.querySelector('#side-by-side .side-by-side-pending');
  const style = getComputedStyle(badge);
  const working = document.querySelectorAll('#side-by-side .tw-title')[1];
  return {
    // In the Working Tree column's heading, right after its title.
    place: badge.parentElement === working ? working.firstChild.textContent : badge.parentElement.className,
    top: document.querySelectorAll('#side-by-side .cm-editor')[1].getBoundingClientRect().top,
    // The mockup's badge is 12 px high; the heading it sits in keeps HEAD's heading's height (one line, not grown).
    badgeHeight: badge.hidden ? null : badge.getBoundingClientRect().height,
    headings: [...document.querySelectorAll('#side-by-side .tw-title')].map((h) => h.getBoundingClientRect().height),
    badge: badge.hidden ? null : { text: badge.textContent, title: badge.title, lines: lines(badge),
      colours: [style.color, style.backgroundColor], want: [probe('color', '--vscode-badge-foreground'), probe('backgroundColor', '--vscode-badge-background')],
      // VS Code's badges carry contrastBorder: in High Contrast the badge's background is the page's.
      edge: [style.borderTopStyle, style.borderTopColor, probe('borderTopColor', '--vscode-contrastBorder, transparent')] },
    wrapped: [...document.querySelectorAll('#side-by-side .tw-toolbar button')].filter((b) => b.offsetParent !== null && lines(b) > 1).map((b) => b.textContent),
    width: document.querySelector('#side-by-side .tw-toolbar').clientWidth,
    parts: [...document.querySelector('#side-by-side .tw-toolbar').children].map((c) => (c.className || c.tagName) + ' ' + Math.round(c.getBoundingClientRect().width) + (c.hidden ? ' hidden' : '')),
    cut: badge.hidden ? null : badge.scrollWidth > badge.clientWidth,
  };`;
const toolbar = () => evaluate(TOOLBAR);
const note = () => evaluate(`const n = document.querySelector('#side-by-side .side-by-side-pending'); return n && !n.hidden ? n.textContent : '';`);

/**
 * Focus leaves the comparison for the side bar: the page's window loses focus.
 * Two containers, because `openView` on the one already showing clicks nothing (the first run of
 * this suite: the Explorer was open from `openInEditor`, the focus never moved and nothing staged).
 */
async function leave() {
  await leaveWebview();
  for (const container of ['Commit', 'Explorer']) await (await new ActivityBar().getViewControl(container)).openView();
}

/** Click a line of a column (0 HEAD, 1 working tree), again if CodeMirror redrew it meanwhile. */
async function clickLine(column, text) {
  await driver().wait(async () => {
    try {
      const line = await evaluate(`return [...document.querySelectorAll('#side-by-side .cm-content')[${column}].querySelectorAll('.cm-line')].find((l) => l.textContent === ${JSON.stringify(text)});`);
      if (!line) return false;
      await line.click();
      return true;
    } catch {
      return false;
    }
  }, TIMEOUT, `the line ${text} in column ${column}`);
}

const ctrlSpace = () => driver().actions().keyDown(Key.CONTROL).sendKeys(Key.SPACE).keyUp(Key.CONTROL).perform();

async function open() {
  await openInEditor(FILE, TIMEOUT);
  await runCommandByKeyboard('GongJuBao: Show Diff');
  await switchToWebviewWith('#side-by-side .side-by-side-box');
}

describe('E2E-DIF-103 — staging by checkbox', function () {
  this.timeout(240_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), HEAD);
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: a file to stage');
    writeFileSync(join(SCRATCH, FILE), WORK);
    await ready();
    await closeEditors();
    await open();
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('opens HEAD against the working tree, one box where ← was and → to revert', async () => {
    const shape = await evaluate(`
      return {
        headings: [...document.querySelectorAll('#side-by-side .tw-title')].map((h) => h.textContent),
        from: [...document.querySelectorAll('#side-by-side .side-by-side-arrow')].map((a) => [a.className, a.title]),
      };`);
    assert.match(shape.headings[0], /stage-boxes\.txt @ HEAD/);
    assert.match(shape.headings[1], /stage-boxes\.txt — Local/);
    assert.deepEqual(shape.from, [['side-by-side-arrow side-by-side-from-a', 'Roll back this block']], 'only →, as Roll back this block');
    assert.deepEqual(await boxes(), [{ kind: 'block', checked: false, mixed: false, pending: false, label: 'Stage lines 6–10', tab: 0, title: '' }]);
    // The control for the badge's check: with nothing pending, no label wraps either.
    const bare = await toolbar();
    console.log(`E2E-DIF-103 toolbar without the badge: ${bare.width} px ${JSON.stringify(bare.parts)}`);
    assert.deepEqual([bare.badge, bare.wrapped], [null, []], `labels wrapped at ${bare.width} px with no badge: ${JSON.stringify(bare.parts)}`);
    // With nothing pending the badge is not drawn at all (a hidden element
    // that a display rule still draws showed as a short dash after the heading).
    assert.deepEqual(await evaluate(`const r = document.querySelector('#side-by-side .side-by-side-pending').getBoundingClientRect(); return [r.width, r.height];`),
      [0, 0], 'the badge takes no room while nothing is pending');
    // VS Code's checkbox, drawn (a native one inverts in dark and high contrast themes).
    const unchecked = await look();
    assert.deepEqual(unchecked, { ...unchecked, appearance: 'none', size: '16px 16px', radius: '3px',
      background: unchecked.checkbox.background, border: unchecked.checkbox.border, mark: [],
      focus: '1px solid var(--vscode-focusBorder)' });
  });

  it('stages the whole block when the window loses focus, not before, and HEAD stays', async () => {
    const before = await toolbar();
    await driver().findElement(By.css('#side-by-side .side-by-side-box-block')).click();
    assert.deepEqual((await boxes()).map((b) => [b.checked, b.pending]), [[true, true]]);
    // Pending is a 6 px warning dot at the top right of the box's wrapper, not a shadow on the box.
    const pendingLook = await look();
    assert.deepEqual(pendingLook, { ...pendingLook, shadow: 'none', wrap: 'SPAN.side-by-side-box-wrap',
      dot: { width: '6px', height: '6px', colour: pendingLook.warning, top: true, right: true, inside: true },
      background: pendingLook.checkbox.background, mark: [`tick ${pendingLook.checkbox.foreground}`] });
    // A short badge in the badge colours, its tooltip the whole sentence, and no label wraps.
    const bar = await toolbar();
    assert.deepEqual([bar.place, bar.top, bar.badgeHeight, bar.headings[1]], ['stage-boxes.txt — Local', before.top, 12, bar.headings[0]],
      'the badge, 12 px high, in the Working Tree heading, which stays one line; the editors where they were');
    assert.deepEqual(bar.wrapped, [], `labels wrapped at ${bar.width} px: ${JSON.stringify(bar.parts)}`);
    assert.equal(await note(), 'Not staged yet');
    assert.deepEqual([bar.badge, bar.cut], [{ text: 'Not staged yet', title: 'Staged when you leave this window', lines: 1,
      colours: bar.badge.want, want: bar.badge.want, edge: ['solid', bar.badge.edge[2], bar.badge.edge[2]] }, false], `the badge at ${bar.width} px`);
    assert.equal(index(), HEAD, 'nothing is staged while the window has focus');
    await leave();
    await driver().wait(() => index() === WORK, TIMEOUT, `the block to be staged: ${JSON.stringify(index())}`);
    assert.equal(git('show', `HEAD:${FILE}`), HEAD);
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await driver().wait(async () => (await note()) === '', TIMEOUT, 'the pending line to go once staged');
    assert.deepEqual((await boxes()).map((b) => [b.checked, b.pending]), [[true, false]]);
    assert.equal((await look()).dot, null, 'no dot once staged');
  });

  it('unstages it again by unchecking', async () => {
    await driver().findElement(By.css('#side-by-side .side-by-side-box-block')).click();
    await leave();
    await driver().wait(() => index() === HEAD, TIMEOUT, `the block to be unstaged: ${JSON.stringify(index())}`);
    await switchToWebviewWith('#side-by-side .side-by-side-box');
  });

  // The boxes are on the band, so the pointer over the band at a line shows that line's box too.
  it('shows a line\'s box with the pointer over the box band at that line, not only over the code', async () => {
    const offset = await evaluate(`const line = [...document.querySelectorAll('#side-by-side .cm-line')].find((each) => each.textContent === 'added 8').getBoundingClientRect();
      const band = document.querySelector('#side-by-side .side-by-side-link').getBoundingClientRect();
      return { x: Math.round(band.width / 2 - 4), y: Math.round(line.top + line.height / 2 - (band.top + band.height / 2)) };`);
    await driver().actions().move({ origin: await driver().findElement(By.css('#side-by-side .side-by-side-link')), x: offset.x, y: offset.y }).perform();
    await driver().wait(async () => (await boxes()).some((b) => b.kind === 'line'), TIMEOUT, 'no line box with the pointer over the band');
    assert.deepEqual((await boxes()).filter((b) => b.kind === 'line').map((b) => b.label), ['Stage line 8']);
  });

  // The layout of docs/design/mockups/stage-lines.html.
  it('draws a line\'s box in the block box\'s column, the block\'s box one row above the block', async () => {
    const { lines, boxes: shown } = await places();
    const block = shown.find((b) => b.kind === 'block');
    const line = shown.find((b) => b.kind === 'line');
    assert.deepEqual([block.right, line.right], [4, 4], `both 4 px from the band's right edge: ${JSON.stringify(shown)}`);
    assert.ok(onRow(line, lines['added 8']), `line 8's box on line 8's row: ${JSON.stringify({ line, lines })}`);
    assert.ok(onRow(block, lines['a5']), `the block's box on the row above the block (row a5): ${JSON.stringify({ block, lines })}`);
  });

  it('shows a line\'s box under the pointer, and clicking it stages that line alone', async () => {
    const line = await driver().findElement(By.xpath("//*[contains(@class,'cm-line') and .='added 8']"));
    await driver().actions().move({ origin: line }).perform();
    await driver().wait(async () => (await boxes()).some((b) => b.kind === 'line'), TIMEOUT, 'no line box under the pointer');
    assert.deepEqual((await boxes()).filter((b) => b.kind === 'line').map((b) => b.label), ['Stage line 8']);
    await driver().findElement(By.css('#side-by-side .side-by-side-box-line')).click();
    const lines = (await boxes()).filter((b) => b.kind === 'line');
    assert.deepEqual(lines.map((b) => [b.label, b.checked]),
      [['Stage line 6', false], ['Stage line 7', false], ['Stage line 8', true], ['Stage line 9', false], ['Stage line 10', false]]);
    assert.equal((await boxes()).find((b) => b.kind === 'block').mixed, true, 'the block box reads partly checked');
    const mixed = await look();
    assert.deepEqual(mixed.mark, [`dash ${mixed.checkbox.foreground}`], 'a partly checked box shows the dash');
    // Option A in line mode: one column, the block's box heading its five line boxes, each on its own row.
    const { lines: rowsAt, boxes: column } = await places();
    assert.ok(column.every((b) => b.right === 4), `one column, 4 px from the band's edge: ${JSON.stringify(column)}`);
    assert.deepEqual(column.filter((b) => !onRow(b, rowsAt[b.kind === 'block' ? 'a5' : ['new 6', 'new 7', 'added 8', 'added 9', 'added 10'][Number(b.label.split(' ').pop()) - 6]])), [],
      `every box on its row: ${JSON.stringify({ column, rowsAt })}`);
    await leave();
    await driver().wait(() => index() === 'a1\na2\na3\na4\na5\nold 6\nold 7\nadded 8\na8\n', TIMEOUT,
      `line 8 alone to be staged: ${JSON.stringify(index())}`);
  });

  it('shows it again when reopened: the block partly checked, line 8 checked', async () => {
    await closeEditors();
    await open();
    await driver().wait(async () => (await boxes()).filter((b) => b.kind === 'line').length === 5, TIMEOUT, 'line boxes on reopening');
    const seen = await boxes();
    assert.equal(seen.find((b) => b.kind === 'block').mixed, true);
    assert.deepEqual(seen.filter((b) => b.checked).map((b) => b.label), ['Stage line 8']);
    assert.ok(seen.every((b) => b.label && b.tab === 0), `every box named and reachable by Tab: ${JSON.stringify(seen)}`);
  });

  it('Ctrl+Space in the HEAD column toggles the caret line\'s box, Space its block', async () => {
    // The keys act in the left column only. The caret on "old 7", HEAD's line 7.
    await evaluate(`document.querySelectorAll('#side-by-side .cm-content')[0].focus();`);
    await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.HOME).keyUp(Key.CONTROL).perform();
    for (let i = 0; i < 6; i++) await driver().actions().sendKeys(Key.DOWN).perform();
    await ctrlSpace();
    await driver().wait(async () => (await boxes()).find((b) => b.label === 'Stage line 7')?.checked === true, TIMEOUT, 'Ctrl+Space to check line 7');
    await driver().actions().sendKeys(Key.SPACE).perform();
    await driver().wait(async () => (await boxes()).every((b) => b.checked), TIMEOUT, 'Space to check the whole block');
    await leave();
    await driver().wait(() => index() === WORK, TIMEOUT, `the block to be staged from the keyboard: ${JSON.stringify(index())}`);
    await switchToWebviewWith('#side-by-side .side-by-side-box');
  });

  it('types into the working tree column, Space included, and Ctrl+S writes the file', async () => {
    // The working tree column's "a8" (HEAD's column has one too).
    await clickLine(1, 'a8');
    await driver().actions().sendKeys(Key.END, Key.SPACE, 'z').perform();
    await driver().wait(async () => (await evaluate(`return [...document.querySelectorAll('#side-by-side .cm-content')[1].querySelectorAll('.cm-line')].some((l) => l.textContent === 'a8 z');`)) === true,
      TIMEOUT, 'Space and z typed into the working tree column');
    const after = await boxes();
    // A toggle always leaves a pending box (the edit itself may change what reads as staged).
    assert.deepEqual([after.some((b) => b.pending), await note()], [false, ''],
      `Space in the working tree column toggled a box: ${JSON.stringify(after)}`);
    await driver().actions().keyDown(Key.CONTROL).sendKeys('s').keyUp(Key.CONTROL).perform();
    await driver().wait(() => readFileSync(join(SCRATCH, FILE), 'utf8') === WORK.replace('\na8\n', '\na8 z\n'), TIMEOUT, 'Ctrl+S to write the file');
  });

  it('stages only saved text: a checked block with unsaved edits waits for Save', async () => {
    await clickLine(1, 'added 10');
    await driver().actions().sendKeys(Key.END, 'X').perform();
    // The block now differs from the index; check it to stage what is seen. Clicked in the page:
    // the boxes are drawn again on every redraw, so a found element can go stale before the click.
    // The click and the read of its effect are one script: a redraw between them would look like a click without effect.
    const click = () => evaluate(`document.querySelector('#side-by-side .side-by-side-box-block').click();
      return document.querySelector('#side-by-side .side-by-side-box-block').checked;`);
    // Before the page has compared the edit, the box is that of the staged block: two clicks on it change nothing.
    await driver().wait(async () => (await boxes()).find((b) => b.kind === 'block')?.checked === false, TIMEOUT, 'the box to show the edit');
    if (!(await click())) await click();
    await driver().wait(async () => (await note()) === 'Save to stage your edits', TIMEOUT, `the note: ${await note()}`);
    const held = await toolbar();
    assert.deepEqual([held.badge.title, held.badge.lines, held.wrapped], ['Save to stage your edits', 1, []], `the held badge at ${held.width} px`);
    const staged = index();
    await leave();
    await driver().sleep(1500);
    assert.equal(index(), staged, 'unsaved text was staged');
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await evaluate(`document.querySelectorAll('#side-by-side .cm-content')[1].focus();`);
    await driver().actions().keyDown(Key.CONTROL).sendKeys('s').keyUp(Key.CONTROL).perform();
    await driver().wait(async () => (await note()) === 'Not staged yet', TIMEOUT, `the note after Save: ${await note()}`);
    await leave();
    await driver().wait(() => index().includes('added 10X'), TIMEOUT, `the saved edit to be staged: ${JSON.stringify(index())}`);
  });

  it('says once, in the page\'s live region, that boxes are staged on leaving; not on later toggles, not the staging', async () => {
    // DESIGN §8.1: the page's one region is the shared one (waiting.ts; on main the count's status is
    // drawn only). Every text it holds is recorded.
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await evaluate(`
      const region = document.querySelector('.waiting-status');
      window.__said = [];
      new MutationObserver(() => window.__said.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });`);
    const all = () => evaluate('return window.__said;');
    const SENTENCE = 'Staged when you leave this window';
    await clickLine(0, 'old 6');
    await driver().actions().sendKeys(Key.HOME).perform();
    await ctrlSpace();
    await driver().wait(async () => (await all()).some((text) => text.includes(SENTENCE)), TIMEOUT, 'the first change to be announced');
    const first = (await all()).length;
    // REQ-DIF-128: the toggle's task reads the current change's new state too, after the sentence, so the sentence is
    // still the first words heard.
    assert.match((await all()).at(-1), new RegExp(`^${SENTENCE} · \\d+ of \\d+ lines staged`), 'the sentence and the state, in one read-out');
    await driver().actions().sendKeys(Key.DOWN).perform();
    await ctrlSpace();
    await driver().wait(async () => (await boxes()).filter((b) => b.pending).length >= 2, TIMEOUT, `the second toggle: ${JSON.stringify(await boxes())}`);
    await driver().wait(async () => (await all()).length > first, TIMEOUT, 'the second toggle\'s state to be read');
    const second = (await all()).slice(first);
    assert.ok(second.every((text) => !text.includes(SENTENCE)) && second.some((text) => /lines staged/.test(text)),
      `a later toggle says its state and not the sentence: ${JSON.stringify(second)}`);
    const toggled = (await all()).length;
    const staged = index();
    await leave();
    await driver().wait(() => index() !== staged, TIMEOUT, 'the two lines to be staged');
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    await driver().wait(async () => (await note()) === '', TIMEOUT, 'the badge to go once staged');
    const after = (await all()).slice(toggled);
    assert.deepEqual(after.filter((text) => /stage/i.test(text)), [], `nothing about the staging: ${JSON.stringify(await all())}`);
  });
  it('screenshots three states in three themes (when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(shots, { recursive: true });
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    const shoot = async (name) => {
      await leaveWebview();
      writeFileSync(join(shots, `E2E-DIF-103-${name}.png`), await driver().takeScreenshot(), 'base64');
      await switchToWebviewWith('#side-by-side .side-by-side-box');
    };
    try {
      for (const [label, theme] of [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
        await closeEditors();
        git('reset', '-q', '--', FILE);
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await driver().sleep(2500);
        await open();
        await driver().sleep(500);
        await shoot(`${label}-1-unchecked`);
        await evaluate(`document.querySelector('#side-by-side .side-by-side-box-block').click();`);
        await driver().wait(async () => (await note()) === 'Not staged yet', TIMEOUT, 'the badge');
        await shoot(`${label}-2-checked-pending`);
        await evaluate(`document.querySelector('#side-by-side .side-by-side-box-block').click();`);
        const line = await driver().findElement(By.xpath("//*[contains(@class,'cm-line') and .='added 8']"));
        await driver().actions().move({ origin: line }).perform();
        await driver().wait(async () => (await boxes()).some((b) => b.kind === 'line'), TIMEOUT, 'a line box under the pointer');
        await evaluate(`document.querySelector('#side-by-side .side-by-side-box-line').click();`);
        await driver().wait(async () => (await boxes()).some((b) => b.mixed), TIMEOUT, 'the block partly checked');
        await shoot(`${label}-3-line-partly`);
      }
    } finally {
      await leaveWebview();
      writeFileSync(settings, original);
      await driver().sleep(1500);
    }
  });

  // A block on the file's first line has no row above it for its box; a block of
  // removed lines only has no row of its own on the right, and its box heads the first removed line's box.
  it('keeps a first-line block\'s box whole and off its first line\'s box, and heads a removed block\'s line box', async () => {
    const TOP = 'stage-top.txt';
    await leaveWebview();
    await closeEditors();
    // Committed alone (`-- TOP`): the index holds stage-boxes.txt's staged lines, which must stay out of HEAD.
    writeFileSync(join(SCRATCH, TOP), 'x1\nb2\nb3\nb4\ngone 5\ngone 6\nb7\n');
    git('add', TOP);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: a first-line block', '--', TOP);
    // Two lines added at the top, so the removed block's right-hand row 7, line b7, is below its HEAD rows (5–6).
    writeFileSync(join(SCRATCH, TOP), 'y1\nnew a\nnew b\nb2\nb3\nb4\nb7\n');
    try {
      await openInEditor(TOP, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .side-by-side-box');
      const offset = await evaluate(`const line = [...document.querySelectorAll('#side-by-side .cm-content')[1].querySelectorAll('.cm-line')].find((each) => each.textContent === 'y1').getBoundingClientRect();
        const band = document.querySelector('#side-by-side .side-by-side-link').getBoundingClientRect();
        return { x: Math.round(band.width / 2 - 4), y: Math.round(line.top + line.height / 2 - (band.top + band.height / 2)) };`);
      await driver().actions().move({ origin: await driver().findElement(By.css('#side-by-side .side-by-side-link')), x: offset.x, y: offset.y }).perform();
      await driver().wait(async () => (await boxes()).some((b) => b.kind === 'line'), TIMEOUT, 'no line box with the pointer on line 1');
      const { lines, boxes: shown } = await places();
      const block = shown.find((b) => b.kind === 'block');
      const line = shown.find((b) => b.kind === 'line');
      assert.ok(block.top >= 0, `the block's box whole inside the band: ${JSON.stringify({ block, lines })}`);
      assert.ok(onRow(line, lines['y1']), `line 1's box on its row: ${JSON.stringify({ line, lines })}`);
      assert.ok(block.bottom <= line.top || block.right - line.right >= 16, `the block's box apart from line 1's: ${JSON.stringify({ block, line })}`);
      // The removed block (HEAD's lines 5–6): the pointer on the band at HEAD's "gone 5" shows its line box there.
      const removed = await evaluate(`const line = [...document.querySelectorAll('#side-by-side .cm-content')[0].querySelectorAll('.cm-line')].find((each) => each.textContent === 'gone 5').getBoundingClientRect();
        const band = document.querySelector('#side-by-side .side-by-side-link').getBoundingClientRect();
        return { x: Math.round(band.width / 2 - 4), y: Math.round(line.top + line.height / 2 - (band.top + band.height / 2)) };`);
      await driver().actions().move({ origin: await driver().findElement(By.css('#side-by-side .side-by-side-link')), x: removed.x, y: removed.y }).perform();
      await driver().wait(async () => (await boxes()).some((b) => b.label === 'Stage the removal of line 5'), TIMEOUT, `no removed line's box: ${JSON.stringify(await boxes())}`);
      const after = await places();
      const gone = after.boxes.find((b) => b.label === 'Stage the removal of line 5');
      const head = after.boxes.find((b) => b.kind === 'block' && b.label === 'Stage lines 5–6');
      assert.ok(head, `the removed block's box: ${JSON.stringify(after.boxes)}`);
      assert.deepEqual([head.right, gone.right], [4, 4], `one column: ${JSON.stringify({ head, gone })}`);
      assert.ok(onRow(gone, after.left['gone 5']), `the removed line's box on HEAD's "gone 5" row: ${JSON.stringify({ gone, left: after.left })}`);
      assert.ok(onRow(head, after.left['b4']), `the block's box on the row above, HEAD's "b4" (not the right-hand b4, a row lower): ${JSON.stringify({ head, left: after.left })}`);
    } finally {
      await leaveWebview();
      await closeEditors();
      git('rm', '-q', '-f', '--', TOP);
      git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: first-line block done', '--', TOP);
    }
  });

  /**
   * A block's box sits one row above its first line, in the line boxes' column.
   * Two blocks one unchanged line apart, the pointer on the band at a line of the first block (`column` 0 for
   * HEAD's, 1 for the working tree's): that line's box and the second block's box must not overlap, and a click
   * where the line box is drawn ticks it and no block box. DESIGN 11.7: where the second block's
   * box row is that line's row (`clash`), the line box is at the band's left edge; otherwise in the column. Block
   * boxes stay in the column, and do not move when the pointer arrives.
   */
  const twoBlocks = async (name, head, work, pointer, column, label, clash) => {
    await leaveWebview();
    await closeEditors();
    writeFileSync(join(SCRATCH, name), head);
    git('add', name);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: two blocks a row apart', '--', name);
    writeFileSync(join(SCRATCH, name), work);
    try {
      await openInEditor(name, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .side-by-side-box');
      const still = (await places()).boxes.filter((b) => b.kind === 'block');
      const at = await evaluate(`const line = [...document.querySelectorAll('#side-by-side .cm-content')[${column}].querySelectorAll('.cm-line')].find((each) => each.textContent === '${pointer}').getBoundingClientRect();
        const band = document.querySelector('#side-by-side .side-by-side-link').getBoundingClientRect();
        return { x: Math.round(band.width / 2 - 4), y: Math.round(line.top + line.height / 2 - (band.top + band.height / 2)) };`);
      await driver().actions().move({ origin: await driver().findElement(By.css('#side-by-side .side-by-side-link')), x: at.x, y: at.y }).perform();
      await driver().wait(async () => (await boxes()).some((b) => b.label === label), TIMEOUT, `no box "${label}": ${JSON.stringify(await boxes())}`);
      const { left, lines, boxes: shown } = await places();
      const line = shown.find((b) => b.label === label);
      const blocks = shown.filter((b) => b.kind === 'block').sort((x, y) => x.top - y.top);
      const next = blocks[1];
      console.log(`E2E-DIF-103 ${name} places: ${JSON.stringify({ left, lines, shown })}`);
      assert.equal(blocks.length, 2, `two block boxes: ${JSON.stringify(shown)}`);
      assert.ok(onRow(line, (column === 0 ? left : lines)[pointer]), `the line's box on the "${pointer}" row: ${JSON.stringify({ line, left, lines })}`);
      const apart = next.bottom <= line.top || next.top >= line.bottom || Math.abs(next.right - line.right) >= 16;
      assert.ok(apart, `the next block's box covers the line's box: ${JSON.stringify({ next, line })}`);
      assert.deepEqual(blocks.map((b) => [b.top, b.right]), still.sort((x, y) => x.top - y.top).map((b) => [b.top, b.right]),
        `a block's box moved when the pointer arrived: ${JSON.stringify({ still, blocks })}`);
      assert.ok(blocks.every((b) => b.right === 4), `a block's box left the column: ${JSON.stringify(blocks)}`);
      assert.equal(clash ? line.left : line.right, 4, `the line's box not at the ${clash ? 'left edge' : 'column'}: ${JSON.stringify(line)}`);
      // When E2E_SHOTS names a folder: the case as drawn, hovered, in three themes.
      if (process.env.E2E_SHOTS) {
        const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
        const original = readFileSync(settings, 'utf8');
        mkdirSync(process.env.E2E_SHOTS, { recursive: true });
        try {
          for (const [theme, id] of [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
            await leaveWebview();
            writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': id }, null, 2));
            await driver().sleep(2500);
            writeFileSync(join(process.env.E2E_SHOTS, `E2E-DIF-103-f163-${name.replace('.txt', '')}-${theme}.png`), await driver().takeScreenshot(), 'base64');
          }
        } finally {
          writeFileSync(settings, original);
          await driver().sleep(2500);
          await switchToWebviewWith('#side-by-side .side-by-side-box');
        }
        await driver().actions().move({ origin: await driver().findElement(By.css('#side-by-side .side-by-side-link')), x: at.x, y: at.y }).perform();
        await driver().wait(async () => (await boxes()).some((b) => b.label === label), TIMEOUT, `no box "${label}" after the shots`);
      }
      // A click where the line box is drawn (on whatever is on top there) ticks that line, not a block.
      const element = await driver().findElement(By.css(`#side-by-side .side-by-side-box[aria-label="${label}"]`));
      await driver().actions().move({ origin: element }).click().perform();
      await driver().wait(async () => (await boxes()).find((b) => b.label === label)?.checked === true, TIMEOUT,
        `the click did not tick "${label}": ${JSON.stringify(await boxes())}`);
      const after = (await boxes()).filter((b) => b.kind === 'block');
      assert.deepEqual(after.map((b) => b.checked), [false, false], `a block was ticked instead: ${JSON.stringify(after)}`);
    } finally {
      await leaveWebview();
      await closeEditors();
      git('rm', '-q', '-f', '--', name);
      git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: two blocks done', '--', name);
    }
  };

  // The control: the first block replaces two lines with two, so its last line box is on the working tree's row 2
  // and the second block's box (row 3, one above "new 5" on row 4) is a row lower.
  it('keeps a block\'s box off the previous block\'s last line box when no line is removed (the control)', async () => {
    await twoBlocks('stage-even.txt', 'c1\nold 2\nold 3\nc4\nold 5\nc6\n', 'c1\nnew 2\nnew 3\nc4\nnew 5\nc6\n', 'new 3', 1, 'Stage line 3', false);
  });

  // The first block replaces two lines with one, so its removed line ("old 3") has its box on HEAD's row 2, and the
  // second block's box, one row above "new 5" (the working tree's row 3), is on row 2 too.
  it('keeps a block\'s box off the previous block\'s removed line box, and a click on that line box stages the line', async () => {
    await twoBlocks('stage-next.txt', 'c1\nold 2\nold 3\nc4\nold 5\nc6\n', 'c1\nnew 2\nc4\nnew 5\nc6\n', 'old 3', 0, 'Stage the removal of line 3', true);
  });

  // Variant 2: the first block removes two lines beyond what it adds (HEAD rows 2 and 3, "old 3" and "old 4"); the
  // second block's box, one row above "new 6" (the working tree's row 3), is on row 2, a middle removed line.
  it('keeps a block\'s box off a middle removed line box of the previous block (variant 2)', async () => {
    await twoBlocks('stage-middle.txt', 'c1\nold 2\nold 3\nold 4\nc5\nold 6\nc7\n', 'c1\nnew 2\nc5\nnew 6\nc7\n', 'old 3', 0, 'Stage the removal of line 3', true);
  });

  // The mirror: the first block adds one line more than it removes ("new 2", "added": rows 1–2), and the next block
  // only removes ("gone 4"); its box takes the higher of its rows less one, row 2, the added line's.
  it('keeps a removal-only block\'s box off the previous block\'s added line box (the mirror)', async () => {
    await twoBlocks('stage-mirror.txt', 'c1\nold 2\nc3\ngone 4\nc5\n', 'c1\nnew 2\nadded\nc3\nc5\n', 'added', 1, 'Stage line 3', true);
  });

  // The → row (DESIGN 11.7): the first block only removes ("gone 2", HEAD's row 1), so its removed
  // line's box and its → (Roll back this block) share row 1, and the second block's box (one above "new 4", the working
  // tree's row 2) is on row 1 too. The line box goes between the → and the block boxes' column, at left: 19px.
  it('keeps a removal-only block\'s line box off its own → and the next block\'s box, and each click reaches its own (the → row)', async () => {
    const NAME = 'stage-arrow.txt';
    const LABEL = 'Stage the removal of line 2';
    await leaveWebview();
    await closeEditors();
    writeFileSync(join(SCRATCH, NAME), 'c1\ngone 2\nc3\nold 4\nc5\n');
    git('add', NAME);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: the arrow row', '--', NAME);
    writeFileSync(join(SCRATCH, NAME), 'c1\nc3\nnew 4\nc5\n');
    const working = () => evaluate(`return [...document.querySelectorAll('#side-by-side .cm-content')[1].querySelectorAll('.cm-line')].map((l) => l.textContent);`);
    try {
      await openInEditor(NAME, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .side-by-side-box');
      const at = await evaluate(`const line = [...document.querySelectorAll('#side-by-side .cm-content')[0].querySelectorAll('.cm-line')].find((each) => each.textContent === 'gone 2').getBoundingClientRect();
        const band = document.querySelector('#side-by-side .side-by-side-link').getBoundingClientRect();
        return { x: Math.round(band.width / 2 - 4), y: Math.round(line.top + line.height / 2 - (band.top + band.height / 2)) };`);
      await driver().actions().move({ origin: await driver().findElement(By.css('#side-by-side .side-by-side-link')), x: at.x, y: at.y }).perform();
      await driver().wait(async () => (await boxes()).some((b) => b.label === LABEL), TIMEOUT, `no box "${LABEL}": ${JSON.stringify(await boxes())}`);
      const { left, boxes: shown } = await places();
      const arrows = await evaluate(`const band = document.querySelector('#side-by-side .side-by-side-arrows').getBoundingClientRect();
        return [...document.querySelectorAll('#side-by-side .side-by-side-arrow.side-by-side-from-a')].map((a) => { const r = a.getBoundingClientRect();
          return { top: r.top - band.top, bottom: r.bottom - band.top, left: r.left - band.left, right: r.right - band.left }; });`);
      const line = shown.find((b) => b.label === LABEL);
      const blocks = shown.filter((b) => b.kind === 'block').sort((x, y) => x.top - y.top);
      const next = blocks[1];
      const arrow = arrows.sort((x, y) => Math.abs(x.top - line.top) - Math.abs(y.top - line.top))[0];
      console.log(`E2E-DIF-103 ${NAME} places: ${JSON.stringify({ left, shown, arrows })}`);
      assert.equal(blocks.length, 2, `two block boxes: ${JSON.stringify(shown)}`);
      assert.ok(onRow(line, left['gone 2']), `the removed line's box on HEAD's "gone 2" row: ${JSON.stringify({ line, left })}`);
      assert.ok(onRow(next, left['gone 2']), `the second block's box on that row too (the clash): ${JSON.stringify({ next, left })}`);
      assert.ok(arrow && arrow.bottom > line.top && arrow.top < line.bottom, `the → on that row: ${JSON.stringify({ arrow, line })}`);
      // Side by side on the row: the → (from the band's left), the line box, the block box (at the column).
      const lineLeft = line.left, lineRight = lineLeft + 16, nextLeft = next.left;
      assert.ok(arrow.right <= lineLeft, `the line's box covers the →: ${JSON.stringify({ arrow, line })}`);
      assert.ok(lineRight <= nextLeft, `the line's box covers the second block's: ${JSON.stringify({ line, next })}`);
      assert.equal(lineLeft, 19, `the line's box not at 19 px (the mockup): ${JSON.stringify(line)}`);
      if (process.env.E2E_SHOTS) {
        const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
        const original = readFileSync(settings, 'utf8');
        mkdirSync(process.env.E2E_SHOTS, { recursive: true });
        try {
          for (const [theme, id] of [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
            await leaveWebview();
            writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': id }, null, 2));
            await driver().sleep(2500);
            writeFileSync(join(process.env.E2E_SHOTS, `E2E-DIF-103-f163-stage-arrow-${theme}.png`), await driver().takeScreenshot(), 'base64');
          }
        } finally {
          writeFileSync(settings, original);
          await driver().sleep(2500);
          await switchToWebviewWith('#side-by-side .side-by-side-box');
        }
        await driver().actions().move({ origin: await driver().findElement(By.css('#side-by-side .side-by-side-link')), x: at.x, y: at.y }).perform();
        await driver().wait(async () => (await boxes()).some((b) => b.label === LABEL), TIMEOUT, `no box "${LABEL}" after the shots`);
      }
      const before = await working();
      // Each click where the part is drawn (on whatever is on top there) reaches that part alone.
      await driver().actions().move({ origin: await driver().findElement(By.css(`#side-by-side .side-by-side-box[aria-label="${LABEL}"]`)) }).click().perform();
      await driver().wait(async () => (await boxes()).find((b) => b.label === LABEL)?.checked === true, TIMEOUT, `the click did not tick "${LABEL}": ${JSON.stringify(await boxes())}`);
      // The first block has this one line, so its box follows it; the second block's box stays off.
      const second = next.label;
      assert.deepEqual([(await boxes()).filter((b) => b.kind === 'block').map((b) => [b.label, b.checked]), await working()],
        [[[blocks[0].label, true], [second, false]], before], 'the line box click reached the second block\'s box or the →');
      await driver().actions().move({ origin: await driver().findElement(By.css(`#side-by-side .side-by-side-box[aria-label="${second}"]`)) }).click().perform();
      await driver().wait(async () => (await boxes()).find((b) => b.label === second)?.checked === true, TIMEOUT, `the click did not tick "${second}": ${JSON.stringify(await boxes())}`);
      assert.deepEqual([(await boxes()).find((b) => b.label === LABEL)?.checked, await working()], [true, before], 'the second block\'s click reached the line box or the →');
      const revert = (await driver().findElements(By.css('#side-by-side .side-by-side-arrow.side-by-side-from-a')))[0];
      await driver().actions().move({ origin: revert }).click().perform();
      await driver().wait(async () => (await working()).includes('gone 2'), TIMEOUT, `the → click did not revert the removal: ${JSON.stringify(await working())}`);
    } finally {
      await leaveWebview();
      await closeEditors();
      git('rm', '-q', '-f', '--', NAME);
      git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: the arrow row done', '--', NAME);
    }
  });

  // A staged row's click opens the same staging view, its staged blocks checked.
  it('keeps the first block staged when its file is shown again after another and the second block is ticked', async () => {
    // On the real page: IT-DIF-103 holds the write in a gated git and plays the
    // page; here the page itself redraws from the index once shown again and writes its next choice over it.
    const [e, f] = ['b1-e.txt', 'b1-f.txt'];
    await leaveWebview();
    await closeEditors();
    writeFileSync(join(SCRATCH, e), 'e1\ne2\ne3\ne4\ne5\ne6\ne7\n');
    writeFileSync(join(SCRATCH, f), 'f1\nf2\n');
    git('add', e, f);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: B1', '--', e, f);
    writeFileSync(join(SCRATCH, e), 'e1\nE2\ne3\ne4\ne5\nE6\ne7\n');
    writeFileSync(join(SCRATCH, f), 'f1\nF2\n');
    const show = async (name) => {
      await leaveWebview();
      await openInEditor(name, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .side-by-side-box');
    };
    // Found and clicked in one script (hidden-changes.test.js): the page draws its boxes again as it loads (CodeMirror
    // measures again after the webview is resized, after the host's answer to `ready`), every draw a new element, so a
    // box found by one WebDriver call can be gone by the next (StaleElementReferenceError, 4 of 10 looped runs).
    // Focused first, as a real click leaves it; the page stages on the window's blur, so its document must have focus.
    const tick = async (label) => {
      const clicked = await driver().wait(() => evaluate(`
        const box = document.querySelector('#side-by-side .side-by-side-box[aria-label="' + arguments[0] + '"]');
        if (!box) return false;
        box.focus();
        const focused = document.hasFocus() && document.activeElement === box;
        box.click();
        return { focused, checked: box.checked };`, label),
      TIMEOUT, `no box "${label}": ${JSON.stringify(await boxes())}`);
      assert.deepEqual(clicked, { focused: true, checked: true }, `"${label}" not clicked with the page focused`);
      await driver().wait(async () => (await boxes()).find((b) => b.label === label)?.checked === true, TIMEOUT, `"${label}" not ticked`);
    };
    try {
      await show(e);
      await tick('Stage lines 2–2');
      // f.txt on the tab writes e.txt's boxes; e.txt shown again is drawn from what that write left.
      await show(f);
      await show(e);
      await driver().wait(async () => (await boxes()).find((b) => b.label === 'Stage lines 2–2')?.checked === true, TIMEOUT,
        `the first block not shown staged: ${JSON.stringify(await boxes())}`);
      await tick('Stage lines 6–6');
      await leave();
      await driver().wait(() => git('show', `:${e}`) === 'e1\nE2\ne3\ne4\ne5\nE6\ne7\n', TIMEOUT, `both blocks to be staged: ${JSON.stringify(git('show', `:${e}`))}`);
    } finally {
      await leaveWebview();
      await closeEditors();
      git('rm', '-q', '-f', '--', e, f);
      git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stage boxes: B1 done', '--', e, f);
    }
  });

  it('opens a staged row\'s click as the checkbox view, checked, and unchecking unstages', async () => {
    await leaveWebview();
    await closeEditors();
    // The whole file staged: its only row is the staged one, the working tree equal to the index.
    git('add', FILE);
    const staged = index();
    assert.notEqual(staged, HEAD, 'the control: something is staged');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    // The file was partly staged (MM): a row under Staged and one under Unstaged. The add's refresh
    // (the watcher's 300 ms debounce, then status) redraws the tree, so a row found before it lands is
    // replaced under the click (StaleElementReferenceError, 2 of 3 runs on main 3b3a8526). Waited for:
    // the state the add makes, the file's one row, under Staged.
    let row;
    await driver().wait(async () => {
      const shown = await rows();
      const mine = shown.filter((each) => each.label === FILE);
      const section = shown.filter((each) => each.level === 1 && mine[0] && each.index < mine[0].index).pop();
      // Fully staged (✓): a partly staged file is also one row under Staged, marked –.
      row = mine.length === 1 && section?.label.startsWith('Staged') && mine[0].checked === 'true' ? mine[0] : undefined;
      return row !== undefined;
    }, TIMEOUT, `${FILE} never stood alone under Staged: ${JSON.stringify(await rows())}`);
    await clickRow(row.index, 'label');
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    const headings = await evaluate(`return [...document.querySelectorAll('#side-by-side .tw-title')].map((h) => h.textContent);`);
    assert.match(headings[0], /stage-boxes\.txt @ HEAD/);
    assert.match(headings[1], /stage-boxes\.txt — Local/);
    const shown = await boxes();
    assert.ok(shown.length > 0 && shown.every((b) => b.checked && !b.mixed), `every box checked: ${JSON.stringify(shown)}`);
    for (const box of await driver().findElements(By.css('#side-by-side .side-by-side-box-block'))) await box.click();
    assert.equal(index(), staged, 'nothing is unstaged while the window has focus');
    await leave();
    await driver().wait(() => index() === HEAD, TIMEOUT, `the file to be unstaged: ${JSON.stringify(index())}`);
  });

});

/**
 * E2E-DIF-122 — the staging view's two modes, in a rendered window.
 *
 * @covers REQ-DIF-122
 *
 * IT-DIF-122 holds the host. What only a rendered window answers: the toggle sits right after Blame, starts not
 * pressed on all changes since HEAD with the boxes, and a click shows only the changes not staged yet (Staged ↔
 * Working Tree, both arrows, no boxes) and back, staging nothing. With E2E_SHOTS it saves screenshots of both modes.
 */
describe('E2E-DIF-122 — the staging view\'s two modes', function () {
  this.timeout(240_000);
  const MODE_FILE = 'stage-mode.txt';
  // Lines 6 and 7 staged, 8 to 10 not yet.
  const PARTIAL = 'a1\na2\na3\na4\na5\nnew 6\nnew 7\na8\n';
  const TOGGLE = `[...document.querySelectorAll('#side-by-side .tw-toolbar button')].find((b) => b.getAttribute('aria-label') === 'Unstaged Changes Only')`;
  const toggle = () => evaluate(`
    const all = [...document.querySelectorAll('#side-by-side .tw-toolbar button')];
    const at = all.findIndex((b) => b.getAttribute('aria-label') === 'Unstaged Changes Only');
    const b = all[at];
    return b ? { pressed: b.getAttribute('aria-pressed'), title: b.title, shown: b.offsetParent !== null,
      before: all[at - 1]?.textContent, icon: b.querySelector('svg') !== null } : null;`);
  const headings = () => evaluate(`return [...document.querySelectorAll('#side-by-side .tw-title')].map((h) => h.firstChild.textContent);`);
  const shoot = async (name, selector) => {
    const shots = process.env.E2E_SHOTS;
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await leaveWebview();
    writeFileSync(join(shots, `E2E-DIF-122-${name}.png`), await driver().takeScreenshot(), 'base64');
    await switchToWebviewWith(selector);
  };

  before(async () => {
    writeFileSync(join(SCRATCH, MODE_FILE), HEAD);
    git('add', MODE_FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'stage mode: a file to stage');
    writeFileSync(join(SCRATCH, MODE_FILE), WORK);
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: SCRATCH, input: PARTIAL, encoding: 'utf8' }).trim();
    git('update-index', '--cacheinfo', `100644,${blob},${MODE_FILE}`);
    await ready();
    await closeEditors();
    await openInEditor(MODE_FILE, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .side-by-side-box');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', MODE_FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'stage mode: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, MODE_FILE), { force: true });
  });

  it('opens on all changes since HEAD, the toggle right after Blame and not pressed', async () => {
    assert.deepEqual(await toggle(), { pressed: 'false', title: 'Show only the changes not staged yet (Staged ↔ Local)',
      shown: true, before: 'Blame', icon: true });
    assert.match((await headings())[0], /@ HEAD/);
    assert.ok((await boxes()).length > 0, 'the boxes');
    await shoot('1-all', '#side-by-side .side-by-side-box');
  });

  it('shows only the changes not staged yet on a click, with both arrows and no boxes', async () => {
    await evaluate(`${TOGGLE}.click();`);
    await leaveWebview();
    await switchToWebviewWith('#side-by-side .side-by-side-from-b');
    assert.match((await headings())[0], /— Staged$/);
    assert.deepEqual(await boxes(), [], 'no boxes');
    assert.deepEqual(await toggle(), { pressed: 'true', title: 'Show all changes since HEAD, with the checkboxes (HEAD ↔ Local)',
      shown: true, before: 'Blame', icon: true });
    await shoot('2-unstaged-only', '#side-by-side .side-by-side-from-b');
  });

  it('goes back to all changes with the boxes on a second click, and toggling stages nothing', async () => {
    await evaluate(`${TOGGLE}.click();`);
    await leaveWebview();
    await switchToWebviewWith('#side-by-side .side-by-side-box');
    assert.match((await headings())[0], /@ HEAD/);
    assert.equal((await toggle()).pressed, 'false');
    assert.equal(git('show', `:${MODE_FILE}`), PARTIAL, 'toggling stages nothing');
  });

  it('screenshots both modes in Light Modern and High Contrast (when E2E_SHOTS names a folder)', async function () {
    if (!process.env.E2E_SHOTS) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    try {
      for (const [label, theme] of [['light', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
        await leaveWebview();
        await closeEditors();
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await driver().sleep(2500);
        await openInEditor(MODE_FILE, TIMEOUT);
        await runCommandByKeyboard('GongJuBao: Show Diff');
        await switchToWebviewWith('#side-by-side .side-by-side-box');
        await driver().sleep(500);
        await shoot(`${label}-1-all`, '#side-by-side .side-by-side-box');
        await evaluate(`${TOGGLE}.click();`);
        await leaveWebview();
        await switchToWebviewWith('#side-by-side .side-by-side-from-b');
        await driver().sleep(500);
        await shoot(`${label}-2-unstaged-only`, '#side-by-side .side-by-side-from-b');
        // Back to all changes: the tab keeps the mode until it closes.
        await evaluate(`${TOGGLE}.click();`);
        await leaveWebview();
        await switchToWebviewWith('#side-by-side .side-by-side-box');
      }
    } finally {
      await leaveWebview();
      writeFileSync(settings, original);
      await driver().sleep(1500);
    }
    assert.equal(git('show', `:${MODE_FILE}`), PARTIAL, 'the shots stage nothing');
  });
});
