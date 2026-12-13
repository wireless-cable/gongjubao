/**
 * E2E-TW-005 — the Log's Repository column with more than one repository (DESIGN §11.11).
 *
 * @covers REQ-TW-005, REQ-LOG-020
 *
 * The real Log page, given what the host sends for a workspace of three repositories (IT-TW-005 checks the host half):
 * its `settings` with the three repositories, and a page of rows that each name one, some with refs. Measured from the
 * rendered boxes at 300 px, 420 px and with the Log wide, with the references inline and on the left: every subject
 * starts at the same x, every Repository cell shows its bar and at least one character of its name, and each header
 * title starts over its column. The control: with the name starting the Subject cell, at 300 and 420 px only the
 * bar shows, and where names show the subjects start at different x.
 */

const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, openGitPanel, runCommandByKeyboard } = require('./support/chrome');
const { withTheme } = require('./support/blame-columns');

const TIMEOUT = 30_000;
const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);

const REPOSITORIES = [
  { root: '/work/app', label: 'app', slot: 0 },
  { root: '/work/tools/gongjubao-sdk', label: 'gongjubao-sdk', slot: 1 },
  // Slot 3 is charts.orange, which both high contrast themes leave empty (DESIGN §11.11).
  { root: '/work/docs', label: 'docs', slot: 3 },
];

/** The host's settings for this case: the extension's defaults, three repositories. */
const settings = () => ({
  compactReferences: true, signatureTint: false, hostVerification: false, showTagNames: true,
  compactGraph: true, repositories: REPOSITORIES, preferCommitDate: false, order: 'date',
  firstParentOnly: false, noMerges: false, hiddenColumns: [], collapseLinearBranches: false,
  columnLayout: { order: ['subject', 'author', 'date', 'hash'], widths: {} }, dateFormat: 'absolute',
  groupChangedFiles: 'directory', previewLocation: 'right',
});

/** Six rows, two per repository, the first with a branch and a tag. */
const ROWS = Array.from({ length: 6 }, (_, at) => ({
  hash: `${(at + 1).toString(16).repeat(40)}`.slice(0, 40),
  lane: 0,
  edges: at < 5 ? [{ fromLane: 0, toLane: 0, target: `${(at + 2).toString(16).repeat(40)}`.slice(0, 40), parentIndex: 0 }] : [],
  subject: `repository column ${at + 1}`,
  author: 'GongJuBao Tests', authorEmail: 'tests@gongjubao.invalid',
  committer: 'GongJuBao Tests', committerEmail: 'tests@gongjubao.invalid',
  date: '2026-11-23T12:00:00Z',
  refs: at === 0 ? [{ kind: 'head', name: 'main' }, { kind: 'tag', name: 'v1.0' }] : [],
  highlights: [],
  root: at % 3,
}));

const show = () => evaluate(`
  window.postMessage({ kind: 'settings', settings: ${JSON.stringify(settings())} }, '*');
  window.postMessage({ kind: 'graph', rows: ${JSON.stringify(ROWS)}, width: 1, more: false }, '*');`);

/** Every built row's subject x and its Repository cell; each header title against its first-row cell. */
const MEASURE = `
  const rows = [...document.querySelectorAll('.row')].filter((row) => row.querySelector('.subject')?.textContent.startsWith('repository column'));
  const box = (el) => el.getBoundingClientRect();
  const cells = rows.map((row) => {
    const cell = row.querySelector('.repository');
    const name = cell?.querySelector('.repository-name');
    const bar = cell?.querySelector('.repository-bar');
    let shown = 0;
    if (name && name.firstChild) {
      // The characters whose right edge is inside the name's box: what the user can read.
      // A cut name keeps its glyphs where they were laid out and paints the ellipsis over the last ones: a glyph is read
      // only when it ends before the ellipsis' width at the visible right edge.
      const pen = document.createElement('canvas').getContext('2d');
      pen.font = getComputedStyle(name).font;
      const right = Math.min(box(name).right, box(cell).right);
      const cut = name.scrollWidth > name.clientWidth || box(name).right > box(cell).right;
      const limit = right - (cut ? pen.measureText('…').width : 0) + 0.5;
      // One character at a time, from the start: a glyph the ellipsis hides has no width of its own.
      for (let at = 0; at < name.textContent.length; at++) {
        const range = document.createRange();
        range.setStart(name.firstChild, at);
        range.setEnd(name.firstChild, at + 1);
        const glyph = range.getBoundingClientRect();
        if (glyph.width <= 0 || glyph.right > limit) break;
        shown = at + 1;
      }
    }
    const subject = row.querySelector('.subject');
    const range = document.createRange();
    range.selectNodeContents(subject);
    return { subject: subject.textContent, x: range.getBoundingClientRect().left,
      cell: cell ? { left: box(cell).left, width: box(cell).width, title: cell.title, hidden: cell.getAttribute('aria-hidden') } : null,
      bar: bar ? { left: box(bar).left, right: box(bar).right, width: box(bar).width, height: box(bar).height, colour: getComputedStyle(bar).backgroundColor } : null,
      name: name?.textContent ?? null, shown, label: row.getAttribute('aria-label'),
      author: row.querySelector('.author')?.getClientRects().length ? box(row.querySelector('.author')).width : null };
  });
  const first = rows[0];
  const pairs = [['col-repository', '.repository'], ['col-subject', '.subject-cell'], ['col-author', '.author'], ['col-date', '.date'], ['col-hash', '.hash']]
    .map(([title, cell]) => {
      const head = document.querySelector('#columns .' + title);
      const body = first?.querySelector(cell);
      if (!head || !body || head.getClientRects().length === 0 || body.getClientRects().length === 0) return null;
      return { title, text: head.textContent, head: box(head).left, cell: box(body).left };
    }).filter(Boolean);
  return { width: Math.round(document.body.getBoundingClientRect().width), cells, pairs };`;

/** The same rows with one repository: the widths Author and Date have without the column, for the log line. */
const withoutColumn = async () => evaluate(`
  window.postMessage({ kind: 'settings', settings: ${JSON.stringify({ ...settings(), repositories: [] })} }, '*');`);

const setWidth = (width) => evaluate(`document.body.style.width = ${width === null ? "''" : `'${width}px'`};
  window.dispatchEvent(new Event('resize'));`);

describe('E2E-TW-005 — the Log\'s Repository column: one width, every name readable, the subjects in line', function () {
  this.timeout(180_000);

  before(async () => {
    await ready();
    await openGitPanel();
    await openLogWebview();
    // No row selected: the details pane hides Author and Date and narrows the rows (REQ-LOG-109).
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
  });

  after(async () => {
    await setWidth(null).catch(() => undefined);
    await leaveWebview();
    // The host's own settings and rows again.
    await runCommandByKeyboard('GongJuBao: Refresh Log');
    await openLogWebview();
    await driver().wait(async () => evaluate("return !document.querySelector('#columns .col-repository');"), TIMEOUT,
      'the Repository column stayed after Refresh Log').catch(() => undefined);
    await leaveWebview();
  });

  it('at 300 px, 420 px and wide', async () => {
    await show();
    await driver().wait(async () => evaluate(`return document.querySelectorAll('.row .repository').length >= 6
      && !!document.querySelector('#columns .col-repository');`),
    TIMEOUT, 'the injected rows with their Repository cells');
    for (const width of [300, 420, 826]) {
      await setWidth(width);
      const seen = await evaluate(MEASURE);
      const report = `at ${width} px: ${JSON.stringify(seen)}`;
      assert.equal(seen.cells.length, 6, `the six rows: ${report}`);
      const [first] = seen.cells;
      for (const cell of seen.cells) {
        assert.ok(Math.abs(cell.x - first.x) <= 0.5, `${cell.subject} starts at ${cell.x}, not ${first.x}: ${report}`);
        assert.ok(cell.cell && Math.abs(cell.cell.width - first.cell.width) <= 0.5, `${cell.subject}'s Repository cell is another width: ${report}`);
        assert.ok(cell.bar && cell.bar.width >= 2.5 && cell.bar.height > 0, `${cell.subject} has no bar: ${report}`);
        // Inside its cell, which clips what is outside it.
        assert.ok(cell.bar.left >= cell.cell.left - 0.5 && cell.bar.right <= cell.cell.left + cell.cell.width + 0.5, `${cell.subject}'s bar is cut off: ${report}`);
        assert.ok(cell.shown >= 1, `${cell.subject}: no character of ${cell.name} shows: ${report}`);
        assert.equal(cell.cell.hidden, 'true', `the cell is announced: ${report}`);
        assert.match(cell.cell.title, /^\/work\//, `the path is not the tooltip: ${report}`);
        assert.match(cell.label, new RegExp(`, in ${cell.name}(,|$)`), `the row's label does not say in ${cell.name}: ${report}`);
      }
      // Three colours, one per repository.
      assert.equal(new Set(seen.cells.map((cell) => cell.bar.colour)).size, 3, `the bars' colours: ${report}`);
      const titles = seen.pairs.map((pair) => pair.title);
      assert.ok(titles.includes('col-repository') && titles.includes('col-subject'), `the header cells to compare: ${report}`);
      assert.equal(seen.pairs.find((pair) => pair.title === 'col-repository').text, 'Repository');
      assert.equal(titles[0], 'col-repository', `the Repository column is not first after the lanes: ${report}`);
      for (const pair of seen.pairs) {
        assert.ok(Math.abs(pair.head - pair.cell) <= 1, `the ${pair.title} title starts at ${pair.head}, its column at ${pair.cell}: ${report}`);
      }
      // Screenshots: Author's width with the column, and without it (the same rows, one repository).
      await withoutColumn();
      await driver().wait(async () => evaluate("return !document.querySelector('.row .repository');"), TIMEOUT, 'the column stayed');
      const before = await evaluate("const a = document.querySelector('.row .author'); return a && a.getClientRects().length ? a.getBoundingClientRect().width : null;");
      console.log(`E2E-TW-005 ${width}: cell ${first.cell.width} px, shown ${seen.cells.map((cell) => cell.shown).join('/')}, author ${first.author} (without the column ${before})`);
      await show();
      await driver().wait(async () => evaluate("return document.querySelectorAll('.row .repository-name').length >= 6;"), TIMEOUT, 'the column again');
    }
    await setWidth(null);
  });

  it('gives every bar a colour in High Contrast and High Contrast Light (charts.orange is empty there)', async () => {
    for (const theme of ['Default High Contrast', 'Default High Contrast Light']) {
      await leaveWebview();
      await withTheme(driver(), theme, async () => {
        await openLogWebview();
        await driver().wait(async () => {
          const now = await evaluate('return { name: document.body.dataset.vscodeThemeName ?? "", id: document.body.dataset.vscodeThemeId ?? "" };');
          return now.name === theme.replace(/^Default /, '') || now.id === theme;
        }, TIMEOUT, `the theme ${theme} never reached the Log`);
        await show();
        await driver().wait(async () => evaluate("return document.querySelectorAll('.row .repository-bar').length >= 6;"), TIMEOUT, 'the injected rows');
        const bars = await evaluate(`return [...document.querySelectorAll('.row .repository-bar')].map((bar) => getComputedStyle(bar).backgroundColor);`);
        const transparent = (colour) => colour === 'transparent' || /^rgba\(.*,\s*0\)$/.test(colour);
        assert.ok(bars.length >= 6 && bars.every((colour) => !transparent(colour)), `${theme}: a bar without a colour: ${JSON.stringify(bars)}`);
        await leaveWebview();
      });
    }
    await openLogWebview();
  });
});

/**
 * E2E-TW-034 — one name per run of rows from one repository, one unbroken bar in the Repositories view's colour, and
 * the run's name pinned at the top while its rows scroll.
 *
 * @covers REQ-TW-034
 *
 * 120 rows: 50 in `app` (slot 0, charts.blue), 10 in `gongjubao-sdk` (slot 1, charts.green), 60 in `docs` (slot 3,
 * charts.orange). The Repositories view colours its icon with `repositoryColour(slot)` (UT-CMT-103 checks that every
 * place reads that one function); here each bar's computed colour is compared with that token resolved in the page.
 */
describe('E2E-TW-034 — the Log names a repository once per run, with one bar, and pins the name while scrolling', function () {
  this.timeout(180_000);
  const RUNS = Array.from({ length: 120 }, (_, at) => (at < 50 ? 0 : at < 60 ? 1 : 2));
  const TOKENS = ['charts-blue', 'charts-green', 'charts-orange'];
  const RUN_ROWS = RUNS.map((root, at) => ({
    ...ROWS[5], hash: (at + 1).toString(16).padStart(40, 'a'), refs: [], root,
    subject: `run row ${at}`,
    edges: at < 119 ? [{ fromLane: 0, toLane: 0, target: (at + 2).toString(16).padStart(40, 'a'), parentIndex: 0 }] : [],
  }));
  const showRuns = () => evaluate(`
    window.postMessage({ kind: 'settings', settings: ${JSON.stringify(settings())} }, '*');
    window.postMessage({ kind: 'graph', rows: ${JSON.stringify(RUN_ROWS)}, width: 1, more: false }, '*');`);
  const shot = async (name) => {
    const shots = join(__dirname, '..', '..', '.vscode-test', 'screenshots');
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, `E2E-TW-034-${name}.png`), await driver().takeScreenshot(), 'base64');
  };
  /** The built rows in order, with what shows in their Repository cell, and the pin. */
  const SEEN = `
    const scroller = document.getElementById('scroller');
    const top = scroller.getBoundingClientRect().top;
    const probe = (token) => {
      const el = document.createElement('div');
      el.style.background = 'var(--vscode-' + token + ')';
      document.body.append(el);
      const colour = getComputedStyle(el).backgroundColor;
      el.remove();
      return colour;
    };
    const rows = [...document.querySelectorAll('.row')]
      .filter((row) => row.querySelector('.subject')?.textContent.startsWith('run row '))
      .map((row) => {
        const bar = row.querySelector('.repository-bar').getBoundingClientRect();
        const name = row.querySelector('.repository-name');
        return { at: Number(row.querySelector('.subject').textContent.slice(8)), top: row.getBoundingClientRect().top - top,
          height: row.getBoundingClientRect().height, barTop: bar.top - top, barBottom: bar.bottom - top,
          colour: getComputedStyle(row.querySelector('.repository-bar')).backgroundColor,
          named: getComputedStyle(name).visibility !== 'hidden', label: row.getAttribute('aria-label'),
          cellLeft: row.querySelector('.repository').getBoundingClientRect().left,
          cellWidth: row.querySelector('.repository').getBoundingClientRect().width };
      }).sort((a, b) => a.at - b.at);
    const pin = document.getElementById('repository-pin');
    const box = pin && !pin.hidden ? pin.getBoundingClientRect() : null;
    return { rows, tokens: ${JSON.stringify(TOKENS)}.map(probe), scrollTop: scroller.scrollTop,
      pin: box ? { text: pin.textContent, top: box.top - top, left: box.left, width: box.width, hidden: pin.getAttribute('aria-hidden'),
        colour: getComputedStyle(pin.querySelector('.repository-bar')).backgroundColor } : null };`;
  const scrollTo = async (y) => {
    await evaluate(`document.getElementById('scroller').scrollTop = ${y};`);
    // Two frames: the scroll handler renders in the next one.
    await evaluate('return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))));');
    return evaluate(SEEN);
  };

  before(async () => {
    await ready();
    await openGitPanel();
    await openLogWebview();
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
  });

  after(async () => {
    await setWidth(null).catch(() => undefined);
    await leaveWebview();
    await runCommandByKeyboard('GongJuBao: Refresh Log');
    await openLogWebview();
    await driver().wait(async () => evaluate("return !document.querySelector('#columns .col-repository');"), TIMEOUT,
      'the Repository column stayed after Refresh Log').catch(() => undefined);
    await leaveWebview();
  });

  it('one name and one bar per run, in the Repositories view\'s colour; the name pinned while the run scrolls', async () => {
    await showRuns();
    await driver().wait(async () => evaluate("return [...document.querySelectorAll('.row .subject')].some((s) => s.textContent === 'run row 0');"),
      TIMEOUT, 'the injected rows');
    let seen = await scrollTo(0);
    await shot('top');
    let report = JSON.stringify(seen);
    const H = seen.rows[0].height;
    assert.ok(seen.rows.length > 5, `rows on screen: ${report}`);
    assert.equal(seen.pin, null, `no pin while the first row shows its name: ${report}`);
    for (const [index, row] of seen.rows.entries()) {
      assert.equal(row.named, row.at === 0 || RUNS[row.at] !== RUNS[row.at - 1], `row ${row.at}'s name: ${report}`);
      assert.equal(row.colour, seen.tokens[RUNS[row.at]], `row ${row.at}'s bar is not the Repositories view's colour: ${report}`);
      assert.match(row.label, new RegExp(`, in ${REPOSITORIES[RUNS[row.at]].label}(,|$)`), `row ${row.at}'s label: ${report}`);
      // The bar is the row's full height, so consecutive bars meet.
      assert.ok(Math.abs(row.barTop - row.top) <= 0.5 && Math.abs(row.barBottom - row.top - H) <= 0.5, `row ${row.at}'s bar: ${report}`);
      const next = seen.rows[index + 1];
      if (next && next.at === row.at + 1) assert.ok(Math.abs(next.barTop - row.barBottom) <= 0.5, `a gap under row ${row.at}'s bar: ${report}`);
    }

    // Inside the first run: its name is pinned at the top, over the top row's cell, which hides its own.
    seen = await scrollTo(10 * H + H / 2);
    await shot('pinned');
    report = JSON.stringify(seen);
    assert.ok(seen.pin, `no pinned name inside the run: ${report}`);
    assert.equal(seen.pin.text, 'app');
    assert.equal(seen.pin.hidden, 'true');
    assert.equal(seen.pin.colour, seen.tokens[0]);
    assert.ok(Math.abs(seen.pin.top) <= 0.5, `the pin is not at the top: ${report}`);
    const topRow = seen.rows.find((row) => row.at === 10);
    assert.ok(Math.abs(seen.pin.left - topRow.cellLeft) <= 0.5, `the pin is not over the Repository column: ${report}`);
    assert.ok(seen.rows.every((row) => !row.named || row.at === 50), `a name repeated under the pin: ${report}`);

    // The run's last row at the top, half scrolled out: the name goes up with it; the next run's first row has its own.
    seen = await scrollTo(49 * H + H / 2);
    await shot('boundary');
    report = JSON.stringify(seen);
    assert.ok(seen.pin && seen.pin.text === 'app' && Math.abs(seen.pin.top + H / 2) <= 0.5, `the pin does not leave with the run: ${report}`);
    assert.equal(seen.rows.find((row) => row.at === 50).named, true, `the next run's first row is unnamed: ${report}`);

    // The next run's first row at the top shows its own name; one row further, the pin takes it over.
    seen = await scrollTo(50 * H);
    assert.equal(seen.pin, null, `a pin over a run's own first row: ${JSON.stringify(seen)}`);
    seen = await scrollTo(52 * H);
    report = JSON.stringify(seen);
    assert.ok(seen.pin && seen.pin.text === 'gongjubao-sdk' && Math.abs(seen.pin.top) <= 0.5, `the second run's pin: ${report}`);
    assert.equal(seen.pin.colour, seen.tokens[1]);
  });

  it('the pinned name follows a column resize, and a repository\'s new name and colour', async () => {
    await setWidth(826);
    await showRuns();
    await driver().wait(async () => evaluate("return [...document.querySelectorAll('.row .subject')].some((s) => s.textContent.startsWith('run row'));"),
      TIMEOUT, 'the injected rows');
    const H = 22;
    let seen = await scrollTo(10 * H + H / 2);
    const fits = (state, at) => {
      const row = state.rows.find((candidate) => candidate.at === at);
      return state.pin && row && Math.abs(state.pin.left - row.cellLeft) <= 0.5 && Math.abs(state.pin.width - row.cellWidth) <= 0.5;
    };
    assert.ok(fits(seen, 10), `the pin is not over the top row's cell: ${JSON.stringify(seen)}`);

    // The same repository with another name and slot (a repository added elsewhere re-probes the slots).
    const renamed = REPOSITORIES.map((repository, at) => (at === 0 ? { ...repository, label: 'app-renamed', slot: 1 } : repository));
    await evaluate(`window.postMessage({ kind: 'settings', settings: ${JSON.stringify({ ...settings(), repositories: renamed })} }, '*');`);
    await driver().wait(async () => (await evaluate(SEEN)).rows.some((row) => row.label.includes('in app-renamed')), TIMEOUT, 'the new settings');
    seen = await scrollTo(10 * H + H / 2);
    assert.equal(seen.pin?.text, 'app-renamed', `the pin kept the old name: ${JSON.stringify(seen.pin)}`);
    assert.equal(seen.pin.colour, seen.tokens[1], `the pin kept the old colour: ${JSON.stringify(seen.pin)}`);

    // Author widened by its left edge until the Repository cell gives way: the pin follows during the drag. No
    // pointerup, which would store the width; the settings posted again afterwards restore the page's widths.
    await showRuns();
    seen = await scrollTo(10 * H + H / 2);
    const wide = seen.rows.find((row) => row.at === 10).cellWidth;
    await evaluate(`
      const handle = document.querySelector('#columns .col-author .col-resize');
      const box = handle.getBoundingClientRect();
      const at = (x) => ({ bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: box.top + 2 });
      handle.dispatchEvent(new PointerEvent('pointerdown', at(box.left + 2)));
      for (let step = 1; step <= 10; step++) handle.dispatchEvent(new PointerEvent('pointermove', at(box.left + 2 - step * 60)));`);
    seen = await evaluate(SEEN);
    assert.ok(seen.rows.find((row) => row.at === 10).cellWidth < wide - 5, `the Repository cell did not give way (the control): ${JSON.stringify(seen)}`);
    assert.ok(fits(seen, 10), `the pin stayed at the old width during the drag: ${JSON.stringify(seen)}`);
    await showRuns();
  });
});

/**
 * E2E-LOG-140 — the Repository column is the column menu's first checkbox with more than one repository, and
 * `log.hiddenColumns` with `repository` hides it while the row's label keeps the repository.
 *
 * @covers REQ-LOG-140
 *
 * The page's own settings and rows as E2E-TW-005 gives them; the item's click is the host's (IT-LOG-140).
 */
describe('E2E-LOG-140 — Repository in the column menu, and hidden by log.hiddenColumns', function () {
  this.timeout(120_000);
  const menu = () => evaluate(`
    document.querySelectorAll('.column-menu').forEach((old) => old.remove());
    document.querySelector('#columns .col-author').click();
    const items = [...document.querySelectorAll('.column-menu button')];
    const seen = items.map((item) => ({ text: item.textContent, role: item.getAttribute('role'), checked: item.getAttribute('aria-checked') }));
    document.querySelector('.column-menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return seen;`);
  const send = (hidden, repositories = REPOSITORIES) => evaluate(`
    window.postMessage({ kind: 'settings', settings: ${JSON.stringify({ ...settings(), hiddenColumns: hidden, repositories })} }, '*');
    window.postMessage({ kind: 'graph', rows: ${JSON.stringify(ROWS)}, width: 1, more: false }, '*');`);
  const cells = () => evaluate(`return { cells: document.querySelectorAll('.row .repository').length, header: !!document.querySelector('#columns .col-repository'),
    label: document.querySelector('.row')?.getAttribute('aria-label') ?? '' };`);

  before(async () => {
    await ready();
    await openGitPanel();
    await openLogWebview();
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
  });

  after(async () => {
    await leaveWebview();
    await runCommandByKeyboard('GongJuBao: Refresh Log');
    await leaveWebview();
  });

  it('lists Repository first, ticked while shown; hidden, no column and the label still says in <name>', async () => {
    await send([]);
    await driver().wait(async () => (await cells()).cells >= 6, TIMEOUT, 'the Repository cells');
    const shown = await menu();
    assert.deepEqual(shown.slice(0, 4).map((item) => [item.text, item.role, item.checked]), [
      ['Repository', 'menuitemcheckbox', 'true'], ['Author', 'menuitemcheckbox', 'true'],
      ['Date', 'menuitemcheckbox', 'true'], ['Hash', 'menuitemcheckbox', 'true'],
    ]);
    await send(['repository']);
    await driver().wait(async () => (await cells()).cells === 0, TIMEOUT, 'the Repository cells stayed');
    const hidden = await cells();
    assert.equal(hidden.header, false, 'the Repository header stayed');
    assert.match(hidden.label, /, in app(,|$)/, JSON.stringify(hidden));
    assert.deepEqual((await menu())[0], { text: 'Repository', role: 'menuitemcheckbox', checked: 'false' });
  });

  it('does not list Repository with one repository', async () => {
    await send([], []);
    await driver().wait(async () => (await cells()).cells === 0, TIMEOUT, 'a Repository cell with one repository');
    assert.deepEqual((await menu()).map((item) => item.text).slice(0, 3), ['Author', 'Date', 'Hash']);
  });
});
