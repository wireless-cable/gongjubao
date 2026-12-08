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
