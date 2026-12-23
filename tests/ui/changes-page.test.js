/**
 * E2E-CMT-090 — the Changes view as a webview page, in a real window.
 *
 * @covers REQ-CMT-090, REQ-CMT-091, REQ-CMT-092, REQ-CMT-096, REQ-CMT-097
 *
 * The view is a webview with a tinted band and a thin line, ✓ and – marks, the right-click menu
 * kept (VS Code's own `webview/context` menu, read from each row's `data-vscode-context`), and a partly
 * staged file once under Staged. What the platform does with `webview/context` in a webview *view* is the part
 * no unit or tier 2 test can reach, so it is asserted here first: the menu appears, holds the tree's entries,
 * and its Stage reaches the row.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { skipBecause, ready, closeEditors, dismissModals, switchToWebviewWith, leaveWebview, rightClickRowContaining } = require('./support/chrome');
const { rows, rowIn, toggleStaged, inPage, PAGE } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
const status = (path) => git('status', '--porcelain', '--untracked-files=all', '--', path).replace(/\n$/, '');
const MENU = `
  const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
  return roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-label')])
    .map((label) => (label.getAttribute('aria-label') ?? label.textContent ?? '').trim()).filter(Boolean);`;

describe('E2E-CMT-090 — the Changes page', function () {
  this.timeout(180_000);
  let start;

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 'page'), { recursive: true });
    for (const name of ['one.txt', 'two.txt', 'part.txt']) writeFileSync(join(REPO, 'page', name), `${name}\n`);
    git('add', '--', 'page');
    git('commit', '-qm', 'page base');
    writeFileSync(join(REPO, 'page', 'one.txt'), 'one changed\n');
    writeFileSync(join(REPO, 'page', 'two.txt'), 'two changed\n');
    writeFileSync(join(REPO, 'page', 'part.txt'), 'part staged\n');
    git('add', '--', 'page/part.txt');
    writeFileSync(join(REPO, 'page', 'part.txt'), 'part staged\nand edited again\n');
    assert.equal(status('page/part.txt'), 'MM page/part.txt', 'the fixture: a partly staged file');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rowIn('Unstaged', 'one.txt').catch(() => undefined)) !== undefined, 30_000,
      'the page to draw one.txt under Unstaged');
  });

  after(async () => {
    await driver().actions().sendKeys(Key.ESCAPE).perform().catch(() => undefined);
    await leaveWebview();
    await dismissModals('after E2E-CMT-090');
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'page'), { recursive: true, force: true });
    await closeEditors();
  });

  it('draws Staged on the band with the line under it, and the partly staged file once, under Staged, with –', async () => {
    const all = await rows();
    console.log(`      the page: ${JSON.stringify(all.map((row) => [row.level, row.label, row.checked, row.staged, row.divider]))}`);
    const parts = all.filter((row) => row.label === 'part.txt');
    assert.equal(parts.length, 1, 'once');
    assert.ok(await rowIn('Staged', 'part.txt'), 'under Staged');
    assert.equal(parts[0].checked, 'mixed', 'with –');
    assert.ok(parts[0].staged, 'on the band');
    const unstaged = all.find((row) => row.level === 1 && row.label.startsWith('Unstaged'));
    assert.ok(unstaged?.divider, 'the line above Unstaged');
    assert.equal(all.filter((row) => row.divider).length, 1);
    // The band is drawn: its background is not the side bar's.
    const backgrounds = await inPage(`
      const rows = [...document.querySelectorAll('${PAGE} .row')];
      const band = rows.find((row) => row.classList.contains('staged'));
      const plain = rows.find((row) => !row.classList.contains('staged'));
      return [getComputedStyle(band).backgroundColor, getComputedStyle(plain).backgroundColor, getComputedStyle(rows.find((row) => row.classList.contains('divider'))).boxShadow,
        rows.find((row) => row.classList.contains('divider')).getBoundingClientRect().height];`);
    assert.notEqual(backgrounds[0], backgrounds[1], `the band is tinted: ${backgrounds}`);
    // The line is an inset shadow, so the row stays 22 px like every other.
    assert.match(backgrounds[2], /inset/, `the line: ${backgrounds[2]}`);
    assert.equal(backgrounds[3], 22, 'the divider row is 22 px');
  });

  it('opens VS Code\'s menu on a right-click with the tree\'s entries, and its Stage stages the row', async () => {
    await switchToWebviewWith(PAGE);
    try {
      await rightClickRowContaining('two.txt', `${PAGE} .row`);
    } finally {
      await leaveWebview();
    }
    let menu = [];
    await driver().wait(async () => (menu = await driver().executeScript(MENU)).length > 0, 10_000)
      .catch(() => assert.fail('no menu appeared on a right-click in the Changes page'));
    console.log(`      the menu: ${JSON.stringify(menu)}`);
    for (const entry of ['Stage', 'Rollback', 'Show Local Version', 'Hide from Changes']) {
      assert.ok(menu.some((label) => label.startsWith(entry)), `${entry} in ${JSON.stringify(menu)}`);
    }
    assert.ok(!menu.includes('Unstage'), 'not Unstage on an unstaged row');
    assert.ok(!menu.some((label) => /^(Cut|Copy|Paste)$/.test(label)), 'no default webview entries');
    // Picked as a keyboard user does: Stage is the menu's first entry (group 1_stage).
    assert.equal(menu[0], 'Stage');
    await driver().actions().sendKeys(Key.DOWN).perform();
    await driver().actions().sendKeys(Key.ENTER).perform();
    await driver().wait(() => status('page/two.txt') === 'M  page/two.txt', 20_000,
      `Stage from the menu: git status reads ${status('page/two.txt')}`);
  });

  it('stages the rest of the partly staged file on its +', async () => {
    await toggleStaged('Staged', 'part.txt');
    await driver().wait(() => status('page/part.txt') === 'M  page/part.txt', 20_000,
      `the +: git status reads ${status('page/part.txt')}`);
    await driver().wait(async () => (await rowIn('Staged', 'part.txt'))?.checked === 'true', 20_000, 'the row then reads staged');
  });

  it('moves with the keys of a tree and stages with Space', async () => {
    await switchToWebviewWith(PAGE);
    try {
      await driver().executeScript(`document.querySelector('${PAGE}').focus();`);
      const focused = () => driver().executeScript(`
        const id = document.querySelector('${PAGE}').getAttribute('aria-activedescendant');
        return id ? document.getElementById(id)?.querySelector('.label')?.textContent : null;`);
      await driver().actions().sendKeys(Key.HOME).perform();
      const first = await focused();
      assert.match(first, /^Staged/, 'Home: the first row');
      await driver().actions().sendKeys(Key.END).perform();
      assert.equal(await focused(), 'one.txt', 'End: the last row');
      await driver().actions().sendKeys(' ').perform();
    } finally {
      await leaveWebview();
    }
    await driver().wait(() => status('page/one.txt') === 'M  page/one.txt', 20_000,
      `Space: git status reads ${status('page/one.txt')}`);
  });

  it('is laid out as the native tree: its indents, regular headings, names in their status colour, and no overflow when narrow', async () => {
    const seen = await inPage(`
      const tree = document.querySelector('${PAGE}');
      const rows = [...tree.querySelectorAll('.row')];
      const left = (row) => Math.round(row.querySelector('.label').getBoundingClientRect().left - tree.getBoundingClientRect().left);
      const byLevel = (level) => rows.find((row) => row.getAttribute('aria-level') === String(level));
      // A modified file's row that is not selected: a selected row draws the selection's colour, and the
      // focus and selection pass to the row before when the last unstaged file is staged (E2E-CMT-097).
      const two = rows.find((row) => row.querySelector('.status')?.textContent === 'M' && !row.classList.contains('selected'));
      const probe = document.createElement('span');
      probe.style.color = 'var(--vscode-gitDecoration-modifiedResourceForeground)';
      document.body.append(probe);
      const modified = getComputedStyle(probe).color;
      probe.remove();
      const result = {
        lefts: [1, 2, 3].map((level) => left(byLevel(level))),
        heading: getComputedStyle(byLevel(1).querySelector('.label')).fontWeight,
        heights: [...new Set(rows.map((row) => row.getBoundingClientRect().height))],
        name: getComputedStyle(two.querySelector('.label')).color, modified,
      };
      // 140 px wide, the file row with the most inline actions showing them as on hover or focus: the label gives way
      // with an ellipsis, the letter stays inside, nothing scrolls sideways.
      const busiest = rows.filter((row) => row.querySelector('.status'))
        .sort((a, b) => b.querySelectorAll('.action').length - a.querySelectorAll('.action').length)[0];
      document.body.style.width = '140px';
      busiest.querySelector('.actions').style.display = 'inline-flex';
      const status = busiest.querySelector('.status').getBoundingClientRect();
      const label = busiest.querySelector('.label');
      result.narrow = { scrolls: tree.scrollWidth > tree.clientWidth || rows.some((row) => row.scrollWidth > row.clientWidth), letterInside: status.right <= tree.getBoundingClientRect().right + 0.5,
        clipped: label.scrollWidth > label.clientWidth, ellipsis: getComputedStyle(label).textOverflow };
      document.body.style.width = '';
      busiest.querySelector('.actions').style.display = '';
      return result;`);
    console.log(`      the layout: ${JSON.stringify(seen)}`);
    // REQ-CMT-096: the box is gone, and its 21 px (14 px, its border, its margin and the gaps) with it.
    assert.deepEqual(seen.lefts, [30, 60, 68], 'the labels where the native tree puts them, less the box');
    assert.equal(seen.heading, '400', 'section headings in regular weight');
    assert.deepEqual(seen.heights, [22], 'every row 22 px');
    assert.equal(seen.name, seen.modified, 'a modified file\'s name in the modified colour');
    assert.deepEqual(seen.narrow, { scrolls: false, letterInside: true, clipped: true, ellipsis: 'ellipsis' });
  });

  /**
   * Not a check: with `E2E_CAPTURE_COLOURS` naming a file, each built-in colour theme is applied and the colours
   * the page draws with are read from it (`--vscode-*`, resolved), for UT-CMT-091's contrast check
   * (`tests/fixtures/changes-colours-vscode-<version>.json`). Skipped otherwise.
   */
  it('captures the page\'s theme colours (when E2E_CAPTURE_COLOURS names a file)', async function () {
    const out = process.env.E2E_CAPTURE_COLOURS;
    if (!out) skipBecause(this, 'colour capture off: E2E_CAPTURE_COLOURS not set');
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    const names = ['sideBar.background', 'foreground', 'descriptionForeground', 'list.highlightForeground', 'list.hoverBackground',
      'contrastActiveBorder', 'focusBorder', 'button.background', 'button.foreground', 'tree.indentGuidesStroke',
      ...['added', 'modified', 'deleted', 'renamed', 'untracked', 'ignored', 'conflicting', 'submodule', 'stageModified', 'stageDeleted']
        .map((each) => `gitDecoration.${each}ResourceForeground`)];
    const themes = {};
    let previous = null;
    try {
      for (const theme of ['Dark 2026', 'Light 2026', 'Default Dark Modern', 'Default Light Modern', 'Default Dark+', 'Default Light+',
        'Default High Contrast', 'Default High Contrast Light']) {
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        // The page names the theme by its id, which need not be the setting's label: waited on as a change.
        const seen = await driver().wait(() => inPage(`
          if (document.body.dataset.vscodeThemeId === arguments[0]) return null;
          const style = getComputedStyle(document.documentElement);
          return { id: document.body.dataset.vscodeThemeId, kind: document.body.dataset.vscodeThemeKind,
            colours: Object.fromEntries(arguments[1].map((name) => [name, style.getPropertyValue('--vscode-' + name.replace(/\\./g, '-')).trim()])) };`,
        previous, names), 30_000, `the page did not turn ${theme} (still ${previous})`);
        console.log(`      ${theme}: the page says ${seen.id}, ${seen.kind}`);
        previous = seen.id;
        themes[theme] = { id: seen.id, kind: seen.kind, colours: seen.colours };
      }
    } finally {
      writeFileSync(settings, original);
    }
    const version = await driver().executeScript('return navigator.userAgent.match(/Code\\/([0-9.]+)/)?.[1] ?? null;');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify({ _capturedBy: `E2E-CMT-090's capture case (E2E_CAPTURE_COLOURS), VS Code ${version}: each built-in theme applied, the Changes page's --vscode-* variables read with getComputedStyle. Re-capture, do not hand-edit.`, themes }, null, 1)}\n`);
  });
});

/**
 * E2E-CMT-096 — no box on the Changes page, and a partly staged file on a band of its own with a mark.
 *
 * @covers REQ-CMT-096
 *
 * The + replaces the checkbox; a partly staged file has its own tint, a hover that says *(partly staged)* and a
 * small mark beside it, so the state does not rest on colour alone. In the real page: no row draws a box; the
 * partly staged row lies on Staged's band in the modified colour (`--partial-band`), has the mark beside its letter and
 * its hover says *(partly staged)*; a whole staged row has neither. In Default Dark Modern, Default Light Modern,
 * Default High Contrast and Default High Contrast Light every text the row draws that reads at 4.5:1 on the side bar
 * still does on its band, the mark keeps 3:1 (WCAG 1.4.11) and the band is at least 16 levels off a plain row in its
 * strongest channel (a strength held back by colours the row does not draw is 1 %, invisible); then
 * + stages the rest and band and mark go. A
 * screenshot per theme, `.vscode-test/screenshots/partly-staged-<theme>.png`.
 */
describe('E2E-CMT-096 — no box, and the partly staged row', function () {
  this.timeout(240_000);
  let start;
  const THEMES = [['Default Dark Modern', 'Dark Modern'], ['Default Light Modern', 'Light Modern'],
    ['Default High Contrast', 'Default High Contrast'], ['Default High Contrast Light', 'Default High Contrast Light']];

  /**
   * The partly staged row and a whole staged one as drawn: classes, hover, band, mark and the colours of its texts, each
   * colour as [r, g, b, a] read back from a canvas (a `color-mix` computes to `color(srgb …)`, not `rgba(…)`).
   */
  const READ = `
    const all = [...document.querySelectorAll('${PAGE} .row')];
    const byLabel = (label) => all.find((row) => row.querySelector('.label')?.textContent === label);
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (value) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = value; canvas.fillRect(0, 0, 1, 1); const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
    const probe = (value) => { const span = document.createElement('span'); span.style.color = value; document.body.append(span); const got = getComputedStyle(span).color; span.remove(); return rgba(got); };
    const read = (row) => row && ({ partial: row.classList.contains('partial'), title: row.title, background: rgba(getComputedStyle(row).backgroundColor),
      mark: row.querySelector('.partial-mark svg') ? rgba(getComputedStyle(row.querySelector('.partial-mark')).color) : null,
      texts: [...row.querySelectorAll('.label, .description, .status')].map((each) => rgba(getComputedStyle(each).color)) });
    return { boxes: document.querySelectorAll('${PAGE} .box, ${PAGE} input[type=checkbox], ${PAGE} [role=checkbox]').length,
      theme: document.body.dataset.vscodeThemeId, kind: document.body.dataset.vscodeThemeKind, sideBar: probe('var(--vscode-sideBar-background)'),
      foreground: probe('var(--vscode-foreground)'), description: probe('var(--vscode-descriptionForeground)'),
      modified: probe('var(--vscode-gitDecoration-modifiedResourceForeground)'),
      strength: byLabel('part.txt') && getComputedStyle(byLabel('part.txt')).getPropertyValue('--partial-band').trim(),
      part: read(byLabel('part.txt')), whole: read(byLabel('whole.txt')), plain: read(byLabel('plain.txt')) };`;

  const over = (top, under) => [0, 1, 2].map((at) => top[at] * top[3] + under[at] * (1 - top[3])).concat(1);
  const luminance = (colour) => colour.slice(0, 3).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, at) => sum + value * [0.2126, 0.7152, 0.0722][at], 0);
  const contrast = (text, ground) => {
    const [high, low] = [luminance(over(text, ground)), luminance(ground)].sort((a, b) => b - a);
    return (high + 0.05) / (low + 0.05);
  };

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 'p96'), { recursive: true });
    for (const name of ['part.txt', 'whole.txt', 'plain.txt']) writeFileSync(join(REPO, 'p96', name), `${name}\n`);
    git('add', '--', 'p96');
    git('commit', '-qm', 'p96 base');
    writeFileSync(join(REPO, 'p96', 'part.txt'), 'part staged\n');
    writeFileSync(join(REPO, 'p96', 'whole.txt'), 'whole staged\n');
    git('add', '--', 'p96');
    writeFileSync(join(REPO, 'p96', 'part.txt'), 'part staged\nand changed again\n');
    writeFileSync(join(REPO, 'p96', 'plain.txt'), 'plain changed\n');
    assert.equal(status('p96/part.txt'), 'MM p96/part.txt', 'the fixture: a partly staged file');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rowIn('Staged', 'part.txt').catch(() => undefined))?.partial === true, 30_000,
      'the page to draw part.txt under Staged, partly staged');
  });

  after(async () => {
    await leaveWebview();
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'p96'), { recursive: true, force: true });
    await closeEditors();
  });

  it('draws no box, the partly staged row on its own band with a mark, and its hover says (partly staged)', async () => {
    const seen = await inPage(READ);
    assert.equal(seen.boxes, 0, 'no box on any row');
    assert.ok(seen.part.partial && !seen.whole.partial, 'only the partly staged row is partial');
    assert.match(seen.part.title, /\(partly staged\)/, `its hover: ${seen.part.title}`);
    assert.doesNotMatch(seen.whole.title, /partly staged/, 'the whole staged row\'s hover does not say it');
    assert.deepEqual(seen.part.mark, seen.modified, 'the mark beside the letter, in the modified colour');
    assert.equal(seen.whole.mark, null, 'no mark on a whole staged row');
    assert.match(seen.strength, /^\d+%$/, `--partial-band is written: ${seen.strength}`);
    assert.notDeepEqual(seen.part.background, seen.whole.background, 'its band is not the Staged band');
  });

  it('keeps every text of the row at 4.5:1 on its band, the mark at 3:1 and the band visibly apart from a plain row, in the four default themes', async () => {
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    const out = resolve('.vscode-test', 'screenshots');
    mkdirSync(out, { recursive: true });
    const failing = [];
    try {
      for (const [theme, id] of THEMES) {
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        const seen = await driver().wait(async () => { const now = await inPage(READ); return now.theme === id && now.part ? now : null; }, 30_000,
          `the page did not turn ${theme}`);
        console.log(`      ${theme}: ${JSON.stringify({ kind: seen.kind, strength: seen.strength, sideBar: seen.sideBar, part: seen.part.background, whole: seen.whole.background, mark: seen.part.mark, texts: seen.part.texts })}`);
        writeFileSync(join(out, `partly-staged-${theme.replace(/\s+/g, '-')}.png`), await driver().takeScreenshot(), 'base64');
        const sideBar = over(seen.sideBar, [0, 0, 0, 1]);
        const ground = over(seen.part.background, sideBar);
        assert.ok(seen.part.mark, `${theme}: the mark is drawn`);
        for (const text of [seen.foreground, seen.description, ...seen.part.texts]) {
          if (contrast(text, sideBar) >= 4.5 && contrast(text, ground) < 4.5) failing.push(`${theme} ${text}: ${contrast(text, ground).toFixed(2)}`);
        }
        if (contrast(seen.part.mark, ground) < 3) failing.push(`${theme} the mark: ${contrast(seen.part.mark, ground).toFixed(2)}`);
        // The band is seen: what an M row draws (foreground, description, modified) allows
        // 14 % in all four themes (UT-CMT-096), 28 to 35 levels off the side bar in its strongest channel; 16 levels is
        // a band under 7 %, and an over-strict 1 % is 1 to 3 levels, (247,246,245) on (248,248,248).
        const plain = over(seen.plain.background, sideBar);
        const apart = Math.max(...[0, 1, 2].map((at) => Math.abs(Math.round(ground[at]) - Math.round(plain[at]))));
        console.log(`      ${theme}: the band ${ground.map(Math.round)} against a plain row ${plain.map(Math.round)}, ${apart} levels apart`);
        if (apart < 16) failing.push(`${theme} the band is ${apart} levels off a plain row: ${ground.map(Math.round)} on ${plain.map(Math.round)}`);
      }
    } finally {
      writeFileSync(settings, original);
    }
    assert.deepEqual(failing, []);
  });

  it('stages the rest on the row\'s +, and the band and the mark go', async () => {
    await toggleStaged('Staged', 'part.txt');
    await driver().wait(() => status('p96/part.txt') === 'M  p96/part.txt', 20_000, `the +: git status reads ${status('p96/part.txt')}`);
    await driver().wait(async () => (await rowIn('Staged', 'part.txt'))?.partial === false, 20_000, 'the row no longer partly staged');
  });
});

/**
 * E2E-CMT-091 — Staged's band follows the statuses in it.
 *
 * @covers REQ-CMT-091
 *
 * Held back by every status colour, also those no Staged row draws, Staged's band would be 1 % in
 * Default Light Modern (the added colour at 4.60:1) and Default High Contrast (the deleted colour at 4.58:1),
 * 1 to 3 levels off the side bar. So its strength follows the statuses in Staged. With only a modified
 * file staged the band is 14 % in both themes and at least 16 levels off a plain row in its strongest channel (as
 * E2E-CMT-096 measures the partly staged band); in High Contrast a deleted file staged fades it back to 1 %, and
 * unstaging it gives the band back.
 */
describe('E2E-CMT-091 — Staged\'s band follows the statuses in it', function () {
  this.timeout(240_000);
  let start;
  let settings;
  let original;

  /** The `--band` the page wrote, and the band under mod.txt against a plain row and the side bar, as [r, g, b, a]. */
  const READ = `
    const all = [...document.querySelectorAll('${PAGE} .row')];
    const byLabel = (label) => all.find((row) => row.querySelector('.label')?.textContent === label);
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (value) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = value; canvas.fillRect(0, 0, 1, 1); const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
    const probe = (value) => { const span = document.createElement('span'); span.style.color = value; document.body.append(span); const got = getComputedStyle(span).color; span.remove(); return rgba(got); };
    const background = (label) => byLabel(label) && rgba(getComputedStyle(byLabel(label)).backgroundColor);
    return { theme: document.body.dataset.vscodeThemeId, band: getComputedStyle(document.querySelector('${PAGE}')).getPropertyValue('--band').trim(),
      sideBar: probe('var(--vscode-sideBar-background)'), staged: background('mod.txt'), plain: background('plain.txt'),
      gone: byLabel('gone.txt')?.classList.contains('staged') ?? null };`;
  const over = (top, under) => [0, 1, 2].map((at) => top[at] * top[3] + under[at] * (1 - top[3])).concat(1);
  /** How many levels the Staged row's ground is off a plain row's, in its strongest channel. */
  const apart = (seen) => {
    const sideBar = over(seen.sideBar, [0, 0, 0, 1]);
    const [band, plain] = [over(seen.staged, sideBar), over(seen.plain, sideBar)];
    return Math.max(...[0, 1, 2].map((at) => Math.abs(Math.round(band[at]) - Math.round(plain[at]))));
  };
  const inTheme = async (theme, id, until = () => true) => {
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
    return driver().wait(async () => { const now = await inPage(READ); return now.theme === id && now.staged && until(now) ? now : null; }, 30_000,
      `the page did not turn ${theme}`);
  };

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    original = readFileSync(settings, 'utf8');
    mkdirSync(join(REPO, 's91'), { recursive: true });
    for (const name of ['mod.txt', 'gone.txt', 'plain.txt']) writeFileSync(join(REPO, 's91', name), `${name}\n`);
    git('add', '--', 's91');
    git('commit', '-qm', 's91 base');
    writeFileSync(join(REPO, 's91', 'mod.txt'), 'mod staged\n');
    git('add', '--', 's91/mod.txt');
    writeFileSync(join(REPO, 's91', 'plain.txt'), 'plain changed\n');
    rmSync(join(REPO, 's91', 'gone.txt'));
    assert.equal(git('diff', '--cached', '--name-status').trim(), 'M\ts91/mod.txt', 'the fixture: only a modified file staged');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rowIn('Staged', 'mod.txt').catch(() => undefined)) !== undefined
      && (await rowIn('Unstaged', 'gone.txt').catch(() => undefined)) !== undefined, 30_000, 'the page to draw mod.txt under Staged and gone.txt under Unstaged');
  });

  after(async () => {
    if (original !== undefined) writeFileSync(settings, original);
    await leaveWebview();
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 's91'), { recursive: true, force: true });
    await closeEditors();
  });

  it('is 14 % and seen with only a modified file staged, in Light Modern and High Contrast', async () => {
    const failing = [];
    for (const [theme, id] of [['Default Light Modern', 'Light Modern'], ['Default High Contrast', 'Default High Contrast']]) {
      const seen = await inTheme(theme, id);
      console.log(`      ${theme}: ${JSON.stringify({ ...seen, apart: apart(seen) })}`);
      if (seen.band !== '14%') failing.push(`${theme}: --band ${seen.band}`);
      if (apart(seen) < 16) failing.push(`${theme}: the band is ${apart(seen)} levels off a plain row`);
    }
    assert.deepEqual(failing, []);
  });

  it('fades back in High Contrast once a deleted file is staged, and comes back once it is unstaged', async () => {
    await inTheme('Default High Contrast', 'Default High Contrast');
    await toggleStaged('Unstaged', 'gone.txt');
    const faded = await driver().wait(async () => { const now = await inPage(READ); return now.gone === true ? now : null; }, 20_000, 'gone.txt under Staged');
    console.log(`      deleted staged: ${JSON.stringify({ ...faded, apart: apart(faded) })}`);
    assert.equal(faded.band, '1%', 'the deleted colour holds the band back');
    assert.ok(apart(faded) <= 3, `faint: ${apart(faded)} levels off a plain row`);
    await toggleStaged('Staged', 'gone.txt');
    const back = await driver().wait(async () => { const now = await inPage(READ); return now.gone === false ? now : null; }, 20_000, 'gone.txt back under Unstaged');
    assert.equal(back.band, '14%', 'the band is back');
  });
});

/**
 * E2E-CMT-097 — staging does not move the rows in view.
 *
 * @covers REQ-CMT-097
 *
 * Staging a row, also one whose staged row lands above the view, keeps the list where it is, and so does a later
 * click back into the page. Forty changed files, the page scrolled near its end (five
 * rows left below): + on a row in view, and Space on another, each staging a file whose staged row lands above the view
 * (the first one making the Staged section, three rows, the second adding one). The rows in view above the staged one
 * stay where they were on screen, those below it close the gap by one row, and after Space the focus is on the next
 * unstaged row, in place. Then the sequence: a row clicked, its + clicked, the focus taken to the editor, and a
 * row of the page clicked again: nothing in view moves (the page focused the first row and scrolled to the top).
 */
describe('E2E-CMT-097 — staging keeps the rows in view where they are', function () {
  this.timeout(180_000);
  let start;
  const FILES = Array.from({ length: 40 }, (_, at) => `s97/f${String(at).padStart(2, '0')}.txt`);

  /** The rows in view: label, section and offset from the page's top edge; the page's scroll and its focused row. */
  const VIEW = `
    const tree = document.querySelector('${PAGE}');
    const box = tree.getBoundingClientRect();
    let section = '';
    const seen = [];
    for (const row of tree.querySelectorAll('.row')) {
      const label = row.querySelector('.label')?.textContent ?? '';
      if (row.getAttribute('aria-level') === '1') section = label.split(' ')[0];
      const top = Math.round(row.getBoundingClientRect().top - box.top);
      if (top >= 0 && top + 22 <= box.height) seen.push({ label, section, top });
    }
    const focused = tree.getAttribute('aria-activedescendant');
    return { rows: seen, scrollTop: tree.scrollTop, height: box.height, scrollHeight: tree.scrollHeight,
      focus: focused ? document.getElementById(focused)?.querySelector('.label')?.textContent ?? null : null };`;
  const view = () => inPage(VIEW);
  const at = (seen, label) => seen.rows.find((row) => row.label === label && row.section === 'Unstaged');

  /** A click on the row labelled `label`, in the page. */
  const clickRow = async (label) => {
    await switchToWebviewWith(PAGE);
    try {
      const rows = await driver().findElements(By.css(`${PAGE} .row`));
      for (const row of rows) {
        if ((await row.findElements(By.css('.label'))).length && await (await row.findElement(By.css('.label'))).getText() === label) {
          await row.click();
          return;
        }
      }
      throw new Error(`no row ${label} to click`);
    } finally {
      await leaveWebview();
    }
  };
  const selectedLabels = () => inPage(`return [...document.querySelectorAll('${PAGE} .row.selected .label')].map((label) => label.textContent);`);

  /** After a stage of `label`: every row in view before it is where it was, every one after it a row higher. */
  function assertKept(before, after, label) {
    const acted = at(before, label).top;
    const moved = [];
    for (const row of before.rows.filter((each) => each.section === 'Unstaged' && each.label !== label)) {
      const now = at(after, row.label);
      const want = row.top < acted ? row.top : row.top - 22;
      if (now && now.top !== want) moved.push(`${row.label} ${row.top} -> ${now.top} (want ${want})`);
    }
    assert.deepEqual(moved, [], `rows in view moved after staging ${label}: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`);
    assert.ok(after.rows.filter((row) => row.section === 'Unstaged').length >= before.rows.filter((row) => row.section === 'Unstaged').length - 1,
      'the view still shows the rows it showed');
  }

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 's97'), { recursive: true });
    for (const file of FILES) writeFileSync(join(REPO, file), 'base\n');
    git('add', '--', 's97');
    git('commit', '-qm', 's97 base');
    for (const file of FILES) writeFileSync(join(REPO, file), 'changed\n');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rowIn('Unstaged', 'f39.txt').catch(() => undefined)) !== undefined, 30_000, 'the forty rows');
    const seen = await view();
    assert.ok(seen.scrollHeight > seen.height * 2, `the control: the list is longer than the view (${seen.scrollHeight} in ${seen.height})`);
    await nearTheEnd();
  });

  /** The page scrolled to five rows above its end, as each case starts, so a case does not stand on the one before. */
  async function nearTheEnd() {
    await inPage(`const tree = document.querySelector('${PAGE}'); tree.scrollTop = tree.scrollHeight - tree.clientHeight - 5 * 22;`);
    await driver().wait(async () => { const seen = await view(); return seen.scrollTop > 0 && seen.rows.filter((row) => row.section === 'Unstaged').length >= 6; },
      10_000, 'scrolled to five rows above the end');
  }

  after(async () => {
    await leaveWebview();
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 's97'), { recursive: true, force: true });
    rmSync(join(REPO, 't97'), { recursive: true, force: true });
    await closeEditors();
  });

  it('keeps the rows in view in place when + stages one of them into a Staged section made above', async () => {
    const before = await view();
    const target = before.rows.filter((row) => row.section === 'Unstaged' && /^f\d\d\.txt$/.test(row.label)).at(-4).label;
    await toggleStaged('Unstaged', target);
    await driver().wait(() => status(`s97/${target}`) === `M  s97/${target}`, 20_000, `the +: git status reads ${status(`s97/${target}`)}`);
    await driver().wait(async () => (await rowIn('Staged', target)) !== undefined, 20_000, `${target} drawn under Staged`);
    const after = await view();
    assertKept(before, after, target);
  });

  it('keeps them in place when Space stages one, and the focus goes to the next unstaged row', async () => {
    await nearTheEnd();
    const before = await view();
    const files = before.rows.filter((row) => row.section === 'Unstaged' && /^f\d\d\.txt$/.test(row.label));
    const target = files[3].label;
    const next = files[4].label;
    await switchToWebviewWith(PAGE);
    try {
      // Focused from nothing, the page takes the first row in view; Down three times is the fourth.
      await driver().executeScript(`document.querySelector('${PAGE}').focus();`);
      for (let step = 0; step < 3; step++) await driver().actions().sendKeys(Key.DOWN).perform();
    } finally {
      await leaveWebview();
    }
    const focused = await view();
    assert.equal(focused.focus, target, `the focus on ${target}, the fourth row in view: ${JSON.stringify({ before, focused })}`);
    await switchToWebviewWith(PAGE);
    try {
      await driver().actions().sendKeys(' ').perform();
    } finally {
      await leaveWebview();
    }
    await driver().wait(() => status(`s97/${target}`) === `M  s97/${target}`, 20_000, `Space: git status reads ${status(`s97/${target}`)}`);
    await driver().wait(async () => (await rowIn('Staged', target)) !== undefined, 20_000, `${target} drawn under Staged`);
    const after = await view();
    assertKept(focused, after, target);
    assert.equal(after.focus, next, 'the focus on the next unstaged row, in place');
  });

  it('does not jump when the page is clicked again after a row was clicked and staged with its +', async () => {
    // Out of the page first (the case before left the focus on a row), so the click is a click into it again.
    await driver().actions().keyDown(Key.CONTROL).sendKeys('1').keyUp(Key.CONTROL).perform();
    await nearTheEnd();
    const files = (await view()).rows.filter((row) => row.section === 'Unstaged' && /^f\d\d\.txt$/.test(row.label));
    const target = files[2].label;
    const other = files[5].label;
    // The row clicked (its diff opens, the row focused and selected), then its +.
    await clickRow(target);
    await toggleStaged('Unstaged', target);
    await driver().wait(() => status(`s97/${target}`) === `M  s97/${target}`, 20_000, `the +: git status reads ${status(`s97/${target}`)}`);
    await driver().wait(async () => (await rowIn('Staged', target)) !== undefined, 20_000, `${target} drawn under Staged`);
    const staged = await view();
    // Away to the editor, then back into the page on another row in view.
    await driver().actions().keyDown(Key.CONTROL).sendKeys('1').keyUp(Key.CONTROL).perform();
    await driver().sleep(300);
    await clickRow(other);
    await driver().sleep(500);
    const after = await view();
    const moved = staged.rows.filter((row) => row.section === 'Unstaged')
      .flatMap((row) => { const now = at(after, row.label); return now && now.top === row.top ? [] : [`${row.label} ${row.top} -> ${now?.top}`]; });
    assert.deepEqual(moved, [], 'the rows in view did not move when the page was clicked again');
    assert.equal(after.scrollTop, staged.scrollTop, 'nor did the page scroll');
    assert.equal(after.focus, other, 'the clicked row is focused');
  });

  it('leaves the selection alone when the selected row goes in a redraw the user did not ask for', async () => {
    // The move to the next row is for a row the user staged or unstaged; a row that goes
    // because its file changed outside (here: back to its committed content) must not take the selection to its neighbour.
    await driver().actions().keyDown(Key.CONTROL).sendKeys('1').keyUp(Key.CONTROL).perform();
    await nearTheEnd();
    const files = (await view()).rows.filter((row) => row.section === 'Unstaged' && /^f\d\d\.txt$/.test(row.label));
    // A row from the middle: the first rows in view lie under the pinned section and repository rows.
    const target = files[Math.floor(files.length / 2)].label;
    await clickRow(target);
    await driver().wait(async () => (await selectedLabels()).join() === target, 10_000, `${target} selected`);
    writeFileSync(join(REPO, 's97', target), 'base\n');
    // The control: the row really went, in a redraw of the page's own.
    await driver().wait(async () => (await rowIn('Unstaged', target)) === undefined, 20_000, `${target} gone from Unstaged`);
    await driver().sleep(500);
    assert.deepEqual(await selectedLabels(), [], 'the selection moved to another row');
  });

  it('keeps the rows in view in place when a folder is closed, opened, or the rows redrawn, the selected row out of view', async () => {
    // A second folder after s97, its last file selected; then s97's folder row near the top of the view.
    const T97 = Array.from({ length: 25 }, (_, at) => `t97/g${String(at).padStart(2, '0')}.txt`);
    mkdirSync(join(REPO, 't97'), { recursive: true });
    for (const file of T97) writeFileSync(join(REPO, file), 'base\n');
    git('add', '--', 't97');
    git('commit', '-qm', 't97 base', '--', 't97');
    for (const file of T97) writeFileSync(join(REPO, file), 'changed\n');
    await driver().wait(async () => (await rowIn('Unstaged', 'g24.txt').catch(() => undefined)) !== undefined, 30_000, 'the t97 rows');
    await driver().actions().keyDown(Key.CONTROL).sendKeys('1').keyUp(Key.CONTROL).perform();
    await nearTheEnd();
    await clickRow('g24.txt');
    await driver().wait(async () => (await selectedLabels()).join() === 'g24.txt', 10_000, 'g24.txt selected');
    // Unstaged's s97 (Staged has one too, above it).
    const FOLDER = `[...document.querySelectorAll('${PAGE} .row')].filter((row) => row.querySelector('.label')?.textContent === 's97' && row.hasAttribute('aria-expanded')).at(-1)`;
    const place = () => inPage(`
      const tree = document.querySelector('${PAGE}');
      const box = tree.getBoundingClientRect();
      const folder = ${FOLDER};
      const selected = tree.querySelector('.row.selected');
      return { scrollTop: tree.scrollTop, height: Math.round(box.height), open: folder?.getAttribute('aria-expanded') ?? null,
        folder: folder ? Math.round(folder.getBoundingClientRect().top - box.top) : null,
        selected: selected ? Math.round(selected.getBoundingClientRect().top - box.top) : null };`);
    await inPage(`
      const tree = document.querySelector('${PAGE}');
      tree.scrollTop = Math.max(0, ([...tree.querySelectorAll('.row')].indexOf(${FOLDER}) - 4) * 22);
      return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));`);
    const before = await place();
    assert.equal(before.open, 'true', `the control: s97 is open (${JSON.stringify(before)})`);
    assert.ok(before.selected === null || before.selected >= before.height, `the control: the selected row is out of view below (${JSON.stringify(before)})`);
    const twistie = () => inPage(`${FOLDER}.querySelector('.twistie').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));`);

    await twistie();
    await driver().wait(async () => (await place()).open === 'false', 10_000, 's97 closed');
    const closed = await place();
    assert.deepEqual({ folder: closed.folder, scrollTop: closed.scrollTop }, { folder: before.folder, scrollTop: before.scrollTop },
      `closing s97 moved the view: before ${JSON.stringify(before)}, after ${JSON.stringify(closed)}`);

    await twistie();
    await driver().wait(async () => (await place()).open === 'true', 10_000, 's97 open again');
    const opened = await place();
    assert.deepEqual({ folder: opened.folder, scrollTop: opened.scrollTop }, { folder: before.folder, scrollTop: before.scrollTop },
      `opening s97 moved the view: before ${JSON.stringify(before)}, after ${JSON.stringify(opened)}`);

    // A redraw nobody asked for, below the view: g00 back to its committed content.
    writeFileSync(join(REPO, 't97', 'g00.txt'), 'base\n');
    await driver().wait(async () => (await rowIn('Unstaged', 'g00.txt')) === undefined, 20_000, 'g00.txt gone from Unstaged');
    const redrawn = await place();
    assert.deepEqual({ folder: redrawn.folder, scrollTop: redrawn.scrollTop }, { folder: before.folder, scrollTop: before.scrollTop },
      `the redraw moved the view: before ${JSON.stringify(before)}, after ${JSON.stringify(redrawn)}`);
    assert.deepEqual(await selectedLabels(), ['g24.txt'], 'g24.txt is still the selection');

    // After the toggles, a key still scrolls to the row it focuses: Up from g24.txt, out of view below.
    await switchToWebviewWith(PAGE);
    try {
      await driver().executeScript(`document.querySelector('${PAGE}').focus();`);
      await driver().actions().sendKeys(Key.UP).perform();
    } finally {
      await leaveWebview();
    }
    await driver().wait(async () => (await selectedLabels()).join() === 'g23.txt', 10_000, 'Up selects g23.txt');
    const keyed = await place();
    assert.ok(keyed.selected !== null && keyed.selected >= 0 && keyed.selected + 22 <= keyed.height,
      `Up did not bring g23.txt into view: ${JSON.stringify(keyed)}`);
  });
});

/**
 * E2E-CMT-090, action rows: Resolve Conflicts and Continue keep the native tree's pattern on the page, a coloured
 * glyph and the whole label in the list's highlight, on a conflicted repository.
 */
describe('E2E-CMT-090 — the Changes page\'s action rows', function () {
  this.timeout(180_000);
  let start;
  let branch;

  /** The first row whose label matches `pattern`: its label's colour and weight, its glyph's colour, and what those should be. */
  const actionRow = (pattern, colour) => inPage(`
    const row = [...document.querySelectorAll('${PAGE} .row')].find((each) => new RegExp(arguments[0]).test(each.querySelector('.label')?.textContent ?? ''));
    if (!row) return null;
    const label = row.querySelector('.label');
    const glyph = row.querySelector('svg.glyph');
    const probe = (value) => { const span = document.createElement('span'); span.style.color = value; document.body.append(span); const got = getComputedStyle(span).color; span.remove(); return got; };
    return { text: label.textContent, highlight: label.classList.contains('highlight'), weight: getComputedStyle(label).fontWeight,
      colour: getComputedStyle(label).color, want: probe('var(--vscode-list-highlightForeground)'),
      glyph: glyph ? getComputedStyle(glyph).color : null, glyphWant: probe('var(--vscode-' + arguments[1] + ')'),
      box: row.querySelector('.box') !== null };`, pattern, colour);

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    writeFileSync(join(REPO, 'clash.txt'), 'base\n');
    git('add', '--', 'clash.txt');
    git('commit', '-qm', 'clash base');
    git('checkout', '-qb', 'e2e-clash');
    writeFileSync(join(REPO, 'clash.txt'), 'theirs\n');
    git('commit', '-qam', 'clash theirs');
    git('checkout', '-q', branch);
    writeFileSync(join(REPO, 'clash.txt'), 'ours\n');
    git('commit', '-qam', 'clash ours');
    assert.throws(() => git('merge', '-q', '--no-edit', 'e2e-clash'), 'the fixture: the merge stops on a conflict');
    assert.equal(status('clash.txt'), 'UU clash.txt', 'the fixture: clash.txt conflicted');
    await (await new ActivityBar().getViewControl('Commit')).openView();
  });

  after(async () => {
    try { git('merge', '--abort'); } catch { /* no merge left */ }
    git('reset', '-q', '--hard', start);
    git('branch', '-qD', 'e2e-clash');
    rmSync(join(REPO, 'clash.txt'), { force: true });
    await closeEditors();
  });

  it('draws Resolve Conflicts, then Continue, with a coloured glyph and the label highlighted, no box', async () => {
    const resolve = await driver().wait(() => actionRow('^Resolve Conflicts', 'gitDecoration-conflictingResourceForeground'), 30_000,
      'no Resolve Conflicts row on the page');
    console.log(`      resolve: ${JSON.stringify(resolve)}`);
    assert.ok(resolve.highlight, 'the label highlighted');
    assert.equal(resolve.colour, resolve.want, 'in list.highlightForeground');
    assert.equal(resolve.weight, '700', 'and bold, as the native highlight');
    assert.equal(resolve.glyph, resolve.glyphWant, 'the glyph in the conflict colour');
    assert.ok(!resolve.box, 'no checkbox');

    writeFileSync(join(REPO, 'clash.txt'), 'resolved\n');
    git('add', '--', 'clash.txt');
    const next = await driver().wait(() => actionRow('^Continue', 'gitDecoration-addedResourceForeground'), 30_000,
      'no Continue row once the conflict is staged');
    console.log(`      continue: ${JSON.stringify(next)}`);
    assert.ok(next.highlight && next.colour === next.want, 'the label highlighted');
    assert.equal(next.glyph, next.glyphWant, 'the glyph in the added colour');
    assert.ok(!next.box, 'no checkbox');
  });
});
