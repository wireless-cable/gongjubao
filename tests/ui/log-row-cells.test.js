/**
 * E2E-LOG-003 and E2E-LOG-115 — the Log row's ref chips keep to their column, and every hash
 * sits at the same x with the lock after it.
 *
 * @covers REQ-LOG-003, REQ-LOG-115, REQ-LOG-020
 *
 * A branch or tag that would reach into the author column splits into at most two lines, is cut with
 * an ellipsis when still too long, and shows its complete name on hover, not as a tooltip. The hashes
 * are aligned, with the lock after the hash. Measured from the rendered rows' boxes, never from pixels: a narrow pane (the page's body
 * cut to 420 px) and the panel's own width, then again in Dark Modern, Light Modern and High
 * Contrast, with a shot of each. The fixture is two commits on the scratch repository: an unsigned
 * one with a short branch, and a signed one carrying a long branch and a long tag.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { VSBrowser, Key } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, openGitPanel, runCommandByKeyboard } = require('./support/chrome');

const TIMEOUT = 30_000;
const NARROW = 420;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const SETTINGS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
const LONG_BRANCH = 'cells/a-branch-name-long-enough-to-reach-into-the-author-column-of-the-log';
const LONG_TAG = 'cells-tag-2026.11-a-tag-whose-name-needs-two-lines-and-then-still-more-room';
const SHORT = 'cells short';
const SIGNED = 'cells signed';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);

const ROW_OF = (subject) =>
  `[...document.querySelectorAll('.row')].find((row) => row.querySelector('.subject')?.textContent.includes(${JSON.stringify(subject)}))`;

/** The signed row's first named chip, a long one: the tag sorts before the branch. */
const FIRST_CHIP = `return ${ROW_OF(SIGNED)}?.querySelector('.chip[data-name]') ?? null;`;

/**
 * The Log's neighbours in the Git panel, collapsed (`true`) or expanded again (`false`): collapsed, the Log has
 * most of the panel's width, which is the wide case. Clicked by their titles, outside the webview.
 */
/**
 * Collapse the Git panel's views beside the Log, so the Log is wide; `restoreNeighbours` expands again exactly the
 * views this collapsed. A view collapsed beside others in the horizontal panel shows only its chevron, so its title
 * is read as `textContent`, and it is expanded again by its own *Git: Focus on … View* command, which opens a
 * collapsed view. Each change is waited for, so a restore that did not happen fails here, not in a later suite
 * (Gate B: BRN-064 found the Worktrees view collapsed).
 */
const PANE = (title) => `return [...document.querySelectorAll('.part.panel .pane-header')]
  .find((header) => header.querySelector('h3.title')?.textContent.trim() === ${JSON.stringify(title)}) ?? null;`;

async function waitForView(title, expanded) {
  await driver().wait(async () => {
    const header = await driver().executeScript(PANE(title));
    return header && (await header.getAttribute('aria-expanded')) === String(expanded);
  }, TIMEOUT, `the ${title} view did not ${expanded ? 'expand' : 'collapse'}`);
}

async function collapseNeighbours() {
  await leaveWebview();
  const collapsed = [];
  const titles = await driver().executeScript(`return [...document.querySelectorAll('.part.panel .pane-header')]
    .filter((header) => header.getAttribute('aria-expanded') === 'true')
    .map((header) => header.querySelector('h3.title')?.textContent.trim() ?? '').filter((title) => title && !/^log$/i.test(title));`);
  for (const title of titles) {
    await (await driver().executeScript(PANE(title))).findElement({ css: 'h3.title' }).click();
    await waitForView(title, false);
    collapsed.push(title);
  }
  await openLogWebview();
  return collapsed;
}

async function restoreNeighbours(collapsed) {
  await leaveWebview();
  for (const title of collapsed) {
    await runCommandByKeyboard(`Git: Focus on ${title} View`);
    await waitForView(title, true);
  }
  await leaveWebview();
}

/**
 * Start with no commit selected: an earlier suite's selection keeps the details pane open, which hides Author and
 * Date and narrows the rows (REQ-LOG-109). Escape on a focused row clears it (REQ-LOG-110).
 */
async function clearSelection() {
  await evaluate(`document.querySelector('.row')?.focus();`);
  await driver().actions().sendKeys(Key.ESCAPE).perform();
  await driver().wait(async () => evaluate(`return document.body.dataset.details !== 'open';`), TIMEOUT, 'the details pane stays open');
  // The row focused may be any built row, and focusing it scrolls it into view.
  await toTop();
}

/**
 * Run `body` with these user settings, then put the settings back. The Log is handed its settings on a reload, so
 * each change is followed by *Refresh Log*, again until `settled` (a page script returning true) holds: a second
 * write soon after the first can reach VS Code after the refresh.
 */
async function withSettings(values, settled, restored, body) {
  const original = readFileSync(SETTINGS, 'utf8');
  const apply = async (text, check) => {
    await setWidth(null).catch(() => undefined);
    await leaveWebview();
    writeFileSync(SETTINGS, text);
    await driver().sleep(2_500);
    for (let attempt = 0; ; attempt += 1) {
      await runCommandByKeyboard('GongJuBao: Refresh Log');
      await openLogWebview();
      if (await driver().wait(async () => evaluate(check), 5_000).then(() => true, () => false)) break;
      if (attempt === 4) throw new Error(`the Log never took the settings ${text.slice(0, 200)}`);
      await leaveWebview();
    }
    await clearSelection();
  };
  try {
    await apply(JSON.stringify({ ...JSON.parse(original), ...values }, null, 2), settled);
    await body();
  } finally {
    await apply(original, restored);
  }
}

/** The narrow case: the page cut to `width` px. `null`: the page's own width (the wide case once the neighbours are collapsed). */
const setWidth = (width) => evaluate(`
  document.body.style.width = ${width === null ? "''" : `'${width}px'`};
  window.dispatchEvent(new Event('resize'));
  return document.body.getBoundingClientRect().width;`);

/**
 * The chips of the signed row against the cells beside them. `full` is the visible element that
 * shows the long branch's whole name unclipped, if any: what a hover or a focus must produce.
 */
const CHIPS = `
  const row = ${ROW_OF(SIGNED)};
  if (!row) return null;
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const first = row.querySelector('.chip');
  if (!first) return { error: 'no chip', html: row.outerHTML.slice(0, 400) };
  const cell = first.closest('[role="gridcell"]');
  const cellBox = box(cell);
  const after = ['author', 'date', 'hash'].map((name) => row.querySelector('.' + name))
    .filter((el) => el && el.getClientRects().length > 0 && el.getBoundingClientRect().left >= cellBox.left);
  const limit = Math.min(box(row).right, ...after.map((el) => el.getBoundingClientRect().left));
  const chips = [...row.querySelectorAll('.chip')].map((chip) => {
    // The element holding the text: the chip, or a span inside it.
    const text = chip.querySelector('.chip-text') ?? chip;
    const textStyle = getComputedStyle(text);
    // The visible lines: the text's own line boxes that lie inside the chip.
    const own = chip.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(chip);
    // A glyph from a fallback font has its own box on the same line, so lines are told apart by their centres,
    // which are a line height (10 px) apart.
    const centres = [...range.getClientRects()].filter((r) => r.width > 0 && r.top >= own.top - 3 && r.bottom <= own.bottom + 3)
      .map((r) => (r.top + r.bottom) / 2).sort((a, b) => a - b);
    const tops = centres.filter((centre, at) => at === 0 || centre - centres[at - 1] > 5);
    return { name: chip.dataset.name, box: box(chip), lines: tops.length, title: chip.title,
      clipped: text.scrollWidth > text.clientWidth + 1 || text.scrollHeight > text.clientHeight + 1,
      ellipsis: textStyle.textOverflow === 'ellipsis' || textStyle.webkitLineClamp === '2' };
  });
  const target = first.dataset.name;
  const titled = [...row.querySelectorAll('[title]')].filter((el) => el.title.includes(${JSON.stringify(LONG_BRANCH)}) || el.title.includes(${JSON.stringify(LONG_TAG)})).length;
  // Every visible element showing the whole name unclipped; the one drawn on top is what the user sees.
  const candidates = [...row.querySelectorAll('*')].filter((el) => el.children.length === 0 && el.textContent.includes(target)
    && el.getClientRects().length > 0 && el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
    && getComputedStyle(el).visibility !== 'hidden');
  const measure = (full) => {
    const r = box(full);
    const y = r.top + r.height / 2;
    const hit = (x) => { const at = document.elementFromPoint(x, y); return Boolean(at && (at === full || full.contains(at) || at.contains(full))); };
    return { box: r, startOnTop: hit(r.left + 3), endOnTop: hit(r.right - 3), insideRow: r.right <= box(row).right + 0.5 && r.left >= box(row).left - 0.5 };
  };
  const all = candidates.map(measure);
  const shown = all.find((each) => each.startOnTop && each.endOnTop) ?? all[0] ?? null;
  return { row: box(row), cell: cellBox, limit, chips, titled, shown, target,
    cells: Object.fromEntries(['author', 'date', 'hash'].map((name) => [name, row.querySelector('.' + name) ? box(row.querySelector('.' + name)) : null])) };`;

/**
 * Every row's hash text and its lock, by the text node's own box: a hash pushed right by a badge
 * before it, or by a row that overflows, has a different left.
 */
const HASHES = `
  return [...document.querySelectorAll('.row')].filter((row) => row.getBoundingClientRect().bottom <= document.getElementById('scroller').getBoundingClientRect().bottom)
    .map((row) => {
      const cell = row.querySelector('.hash');
      if (!cell) return null;
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && !/^[0-9a-f]{7,}$/.test(node.textContent.trim())) node = walker.nextNode();
      if (!node) return { subject: row.querySelector('.subject')?.textContent, error: 'no hash text' };
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      const lock = cell.querySelector('.signature');
      const host = cell.querySelector('.host-signature');
      const cellBox = cell.getBoundingClientRect();
      const author = row.querySelector('.author');
      return { subject: row.querySelector('.subject')?.textContent.slice(0, 30), left: text.left, right: text.right,
        cellLeft: cellBox.left, cellRight: cellBox.right, rowRight: row.getBoundingClientRect().right,
        cut: cell.scrollWidth > cell.clientWidth + 1, author: author ? author.getBoundingClientRect().width : null,
        lock: lock ? { left: lock.getBoundingClientRect().left, right: lock.getBoundingClientRect().right } : null,
        host: host ? { left: host.getBoundingClientRect().left, right: host.getBoundingClientRect().right } : null };
    }).filter(Boolean);`;

/** Each header title's left and right against its column's cell in the first row: which pairs, and their x. */
const HEADER = `
  const row = document.querySelector('.row');
  if (!row) return { error: 'no row' };
  const pairs = [['col-subject', '.subject-cell'], ['col-author', '.author'], ['col-date', '.date'], ['col-hash', '.hash']];
  return pairs.map(([title, cell]) => {
    const head = document.querySelector('#columns .' + title);
    const body = row.querySelector(cell);
    if (!head || !body || head.getClientRects().length === 0 || body.getClientRects().length === 0) return null;
    const h = head.getBoundingClientRect(); const b = body.getBoundingClientRect();
    return { title, head: h.left, cell: b.left, headRight: h.right, cellRight: b.right };
  }).filter(Boolean);`;

function assertHeaderAligned(pairs, label, expected) {
  const report = `${label}: ${JSON.stringify(pairs)}`;
  assert.ok(!pairs.error && expected.every((title) => pairs.some((pair) => pair.title === title)), `the header cells to compare: ${report}`);
  for (const pair of pairs) {
    assert.ok(Math.abs(pair.head - pair.cell) <= 1, `${label}: the ${pair.title} title starts at ${pair.head}, its column at ${pair.cell}: ${report}`);
  }
}

function assertChipsContained(seen, label) {
  assert.ok(seen && !seen.error, `${label}: the signed row's chips: ${JSON.stringify(seen)}`);
  const report = `${label}: ${JSON.stringify(seen)}`;
  assert.ok(seen.chips.length >= 2, `the long branch and tag are drawn: ${report}`);
  for (const chip of seen.chips) {
    assert.ok(chip.box.right <= seen.limit + 0.5, `${label}: chip ${chip.name} reaches past its column (right ${chip.box.right} > ${seen.limit}): ${report}`);
    assert.ok(chip.box.top >= seen.row.top - 0.5 && chip.box.bottom <= seen.row.bottom + 0.5, `${label}: chip ${chip.name} is taller than its row: ${report}`);
    assert.ok(chip.lines <= 2, `${label}: chip ${chip.name} has ${chip.lines} lines: ${report}`);
    assert.equal(chip.title, '', `${label}: chip ${chip.name} has a tooltip: ${report}`);
    if (chip.clipped) assert.ok(chip.ellipsis, `${label}: chip ${chip.name} is cut without an ellipsis: ${report}`);
  }
  assert.equal(seen.titled, 0, `${label}: the long name is in a tooltip: ${report}`);
}

function assertHashesAligned(rows, label) {
  const report = `${label}: ${JSON.stringify(rows)}`;
  assert.ok(rows.length >= 2 && rows.every((row) => !row.error), `rows with hashes: ${report}`);
  const [first] = rows;
  for (const row of rows) {
    assert.ok(Math.abs(row.left - first.left) < 0.5, `${label}: ${row.subject}'s hash starts at ${row.left}, not ${first.left}: ${report}`);
    assert.ok(Math.abs(row.right - first.right) < 0.5, `${label}: ${row.subject}'s hash ends at ${row.right}, not ${first.right}: ${report}`);
    assert.ok(row.cellRight <= row.rowRight + 0.5, `${label}: ${row.subject}'s hash column ends past its row: ${report}`);
    assert.ok(!row.cut, `${label}: ${row.subject}'s hash column cuts what it holds: ${report}`);
    if (row.lock) {
      assert.ok(row.lock.left >= row.right - 0.5, `${label}: ${row.subject}'s lock is not after its hash: ${report}`);
      assert.ok(row.lock.right <= row.cellRight + 0.5, `${label}: ${row.subject}'s lock is outside the hash column: ${report}`);
    }
    if (row.host) {
      assert.ok(row.host.left >= (row.lock?.right ?? row.right) - 0.5, `${label}: ${row.subject}'s host mark is not after the lock: ${report}`);
      assert.ok(row.host.right <= row.cellRight + 0.5, `${label}: ${row.subject}'s host mark is outside the hash column: ${report}`);
    }
  }
  assert.ok(rows.some((row) => row.lock), `${label}: no row has the lock, so the case did not run: ${report}`);
}

/**
 * The fixture's commits are the Log's first rows, and only rows near the view are built (eight either side). An
 * earlier suite can leave the Log scrolled down, and a quiet reload keeps that place when new commits arrive above
 * it (REQ-LOG-130), so the newest row would never be built. Gate B: left at `scrollTop` 206, the first row built
 * was the second. So the Log starts at its top, as a user who wants the newest commits would scroll it.
 */
const toTop = () => evaluate(`const scroller = document.getElementById('scroller'); scroller.scrollTop = 0; return scroller.scrollTop;`);

/** What the Log holds when a fixture wait times out: its rows, its scroll position, and the repository's head. */
async function describeLog(label) {
  const page = await evaluate(`const scroller = document.getElementById('scroller');
    return { scrollTop: scroller?.scrollTop, rowcount: scroller?.getAttribute('aria-rowcount'), busy: document.body.dataset.busy,
      rows: [...document.querySelectorAll('.row')].slice(0, 6).map((row) => row.getAttribute('aria-label')?.slice(0, 120)) };`).catch((error) => String(error));
  console.log(`${label}: the Log ${JSON.stringify(page)}; git ${git('log', '--oneline', '-3', '--decorate').trim().replace(/\n/g, ' | ')}; panes ${JSON.stringify(
    await (async () => { await leaveWebview(); const seen = await driver().executeScript(`return [...document.querySelectorAll('.part.panel .pane-header')]
      .map((h) => (h.querySelector('h3.title')?.textContent.trim() ?? '?') + ':' + h.getAttribute('aria-expanded'));`); await openLogWebview(); return seen; })())}`);
}

async function waitForFixture() {
  await driver().wait(async () => evaluate(`const row = ${ROW_OF(SIGNED)};
    return Boolean(row?.querySelector('.signature') && row.querySelectorAll('.chip').length >= 2 && ${ROW_OF(SHORT)});`),
  TIMEOUT, 'the signed row with its lock and its two chips').catch(async (error) => { await describeLog('E2E-LOG-003 before'); throw error; });
}

describe('E2E-LOG-003 — a long ref chip keeps to its column, two lines at most, whole on hover', function () {
  this.timeout(420_000);

  let start = '';
  let keys = '';
  let collapsed = [];

  // Every case starts with the fixture's rows built (see `toTop`).
  beforeEach(async () => { await toTop(); });

  before(async () => {
    start = git('rev-parse', 'HEAD').trim();
    keys = mkdtempSync(join(tmpdir(), 'gongjubao-cells-'));
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(keys, 'key')]);
    writeFileSync(join(keys, 'allowed'), `tests@gongjubao.invalid ${readFileSync(join(keys, 'key.pub'), 'utf8')}`);
    git('config', 'gpg.ssh.allowedSignersFile', join(keys, 'allowed'));
    const identity = ['-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid'];
    // The signed commit is not HEAD, so with compact references on (the default) its first chip is the long branch.
    git(...identity, '-c', 'gpg.format=ssh', '-c', `user.signingkey=${join(keys, 'key.pub')}`,
      'commit', '-q', '-S', '--allow-empty', '-m', SIGNED);
    git('branch', '-f', LONG_BRANCH);
    git('tag', '-f', LONG_TAG);
    git(...identity, 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', SHORT);
    git('branch', '-f', 'cells/short');
    await ready();
    await openGitPanel();
    await openLogWebview();
    collapsed = await collapseNeighbours();
    await toTop();
    await waitForFixture();
    await clearSelection();
  });

  after(async () => {
    await setWidth(null).catch(() => undefined);
    await driver().actions().sendKeys(Key.ESCAPE).perform().catch(() => undefined);
    await restoreNeighbours(collapsed);
    git('reset', '-q', '--soft', start);
    git('branch', '-D', LONG_BRANCH, 'cells/short');
    git('tag', '-d', LONG_TAG);
    git('config', '--unset', 'gpg.ssh.allowedSignersFile');
    rmSync(keys, { recursive: true, force: true });
  });

  it('keeps every chip inside its column, at most two lines, an ellipsis past that, no tooltip', async () => {
    const original = readFileSync(SETTINGS, 'utf8');
    try {
      for (const compact of [true, false]) {
        if (!compact) {
          await leaveWebview();
          writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'gongjubao.log.compactReferences': false }, null, 2));
          await driver().sleep(2_500);
          // The page is handed its settings on a reload.
          await runCommandByKeyboard('GongJuBao: Refresh Log');
          await openLogWebview();
          await driver().wait(async () => evaluate(`return ${ROW_OF(SIGNED)}?.querySelectorAll('.chip:not(.overflow)').length === 2;`),
            TIMEOUT, 'both long chips, with compact references off');
        }
        for (const width of [NARROW, null]) {
          await setWidth(width);
          await driver().sleep(300);
          const label = `compact ${compact}, width ${width ?? 'wide'}`;
          const seen = await evaluate(CHIPS);
          console.log(`E2E-LOG-003 ${label}: ${JSON.stringify(seen)}`);
          assertChipsContained(seen, label);
          if (width === null) assert.ok(seen.row.width > 700, `${label}: the wide case is not wide: ${JSON.stringify(seen.row)}`);
          if (width === NARROW) {
            const long = seen.chips.find((chip) => chip.name === seen.target);
            assert.equal(long?.lines, 2, `${label}: the long branch uses two lines before it is cut: ${JSON.stringify(seen)}`);
          }
        }
      }
    } finally {
      await setWidth(null).catch(() => undefined);
      await leaveWebview();
      writeFileSync(SETTINGS, original);
      await driver().sleep(2_500);
      await runCommandByKeyboard('GongJuBao: Refresh Log');
      await openLogWebview();
      await waitForFixture();
      await clearSelection();
    }
  });

  it('shows the whole name over the neighbouring columns while the pointer is on the chip, nothing moving', async () => {
    await setWidth(NARROW);
    await driver().sleep(300);
    const before = await evaluate(CHIPS);
    assert.equal(before.shown, null, `the full name shows with no hover: ${JSON.stringify(before)}`);
    const chip = await evaluate(FIRST_CHIP);
    await driver().actions().move({ origin: chip }).perform();
    const hovered = await driver().wait(async () => {
      const now = await evaluate(CHIPS);
      return now?.shown ? now : null;
    }, 5_000, `no whole name on hover: ${JSON.stringify(await evaluate(CHIPS))}`).catch(async (error) => {
      console.log(`E2E-LOG-003 hover: ${JSON.stringify(await evaluate(CHIPS))}`);
      throw error;
    });
    console.log(`E2E-LOG-003 hover: ${JSON.stringify(hovered)}`);
    const report = JSON.stringify(hovered);
    assert.ok(hovered.shown.box.top >= hovered.row.top - 0.5 && hovered.shown.box.bottom <= hovered.row.bottom + 0.5, `inside the row's height: ${report}`);
    assert.ok(hovered.shown.startOnTop && hovered.shown.endOnTop, `the whole name is drawn over the other cells: ${report}`);
    assert.ok(hovered.shown.insideRow, `the whole name is cut by the row: ${report}`);
    assert.ok(hovered.shown.box.right > before.limit, `the name reaches over the next column: ${report}`);
    // The strip starts at the chips, never moved left over the subject.
    const strip = await evaluate(`const row = ${ROW_OF(SIGNED)}; const full = row.querySelector('.refs-full');
      return { strip: full.getBoundingClientRect().left, cell: full.parentElement.getBoundingClientRect().left };`);
    assert.ok(Math.abs(strip.strip - strip.cell) < 0.5, `the strip moved off the chips: ${JSON.stringify(strip)}`);
    assert.equal(hovered.titled, 0, `a tooltip: ${report}`);
    for (const name of ['author', 'date', 'hash']) {
      assert.deepEqual(hovered.cells[name], before.cells[name], `the ${name} cell moved on hover: ${report}`);
    }
    // Off the chip, onto the short row's subject: it folds back.
    // Off the chips onto the header: a move onto a row would scroll it into view (Gate B).
    await driver().actions().move({ origin: await driver().findElement({ css: '#columns' }) }).perform();
    const short = await driver().findElement({ xpath: `//div[contains(@class,'row')]//span[contains(@class,'subject') and contains(., '${SHORT}')]` });
    await driver().actions().move({ origin: short }).perform();
    await driver().wait(async () => (await evaluate(CHIPS))?.shown === null, 5_000, 'the whole name stays after the pointer left');
  });

  it('opens nothing on keyboard focus; the row\'s label has every name, also those behind +N', async () => {
    await setWidth(null);
    await clearSelection();
    const subjectOf = (text) => driver().findElement({ xpath: `//div[contains(@class,'row')]//span[contains(@class,'subject') and contains(., '${text}')]` });
    await (await subjectOf(SHORT)).click();
    await driver().actions().move({ origin: await driver().findElement({ css: '#columns' }) }).perform();
    // Down to the signed row by keyboard: it has the keyboard's focus, and its strip stays hidden.
    try {
      await driver().actions().sendKeys(Key.ARROW_DOWN).perform();
      const seen = await driver().wait(async () => {
        const now = await evaluate(`const row = ${ROW_OF(SIGNED)};
          if (row !== document.activeElement || !row.matches(':focus-visible')) return null;
          return { strip: getComputedStyle(row.querySelector('.refs-full')).visibility, label: row.getAttribute('aria-label'),
            hidden: row.querySelectorAll('.chip[data-name]').length, names: [...row.querySelectorAll('.refs-full .chip-full')].map((chip) => chip.dataset.name) };`);
        return now;
      }, 5_000, 'the signed row never had the keyboard\'s focus');
      console.log(`E2E-LOG-003 keyboard: ${JSON.stringify(seen)}`);
      assert.equal(seen.strip, 'hidden', `the keyboard opened the strip: ${JSON.stringify(seen)}`);
      // Compact references: one chip drawn, the rest behind +N; the control that the label case can fail.
      assert.ok(seen.hidden < seen.names.length, `no name is behind +N, so the case did not run: ${JSON.stringify(seen)}`);
      for (const name of [LONG_BRANCH, LONG_TAG]) {
        assert.ok(seen.names.includes(name), `the fixture's ${name} is not a ref of the row: ${JSON.stringify(seen)}`);
        assert.ok(seen.label.includes(name), `the row's label lacks ${name}: ${seen.label}`);
      }
    } finally {
      // Also after a failure: the details pane this opened would narrow every later case.
      await driver().actions().sendKeys(Key.ESCAPE).perform();
      await clearSelection();
    }
  });

  it('shows every name while the pointer is on +N, also once it is over the strip', async () => {
    await setWidth(null);
    await driver().sleep(300);
    const more = await evaluate(`return ${ROW_OF(SIGNED)}?.querySelector('.chip.overflow') ?? null;`);
    assert.ok(more, 'the signed row has a +N chip (compact references on)');
    await driver().actions().move({ origin: more }).perform();
    // A nudge: the strip now lies under the pointer, and the next move reaches whatever of it is there.
    await driver().actions().move({ origin: more, x: 1, y: 0 }).perform();
    await driver().sleep(400);
    const seen = await evaluate(`const row = ${ROW_OF(SIGNED)};
      return [...row.querySelectorAll('.refs-full .chip-full')].map((chip) => ({ name: chip.dataset.name,
        shown: getComputedStyle(chip).display !== 'none' && getComputedStyle(chip.parentElement).visibility === 'visible' }));`);
    console.log(`E2E-LOG-003 +N: ${JSON.stringify(seen)}`);
    assert.ok(seen.length >= 2 && seen.every((chip) => chip.shown), `not every name shows on +N: ${JSON.stringify(seen)}`);
    await driver().actions().move({ origin: await driver().findElement({ css: '#columns' }) }).perform();
  });

  it('breaks a short name after its glyph, not inside the word', async () => {
    await setWidth(NARROW);
    await driver().sleep(300);
    // The HEAD chip, `main`, on the short row: every character of the name on one line.
    const lines = await evaluate(`const chip = ${ROW_OF(SHORT)}?.querySelector(".chip[data-kind='head']");
      if (!chip) return null;
      const node = [...chip.querySelector('.chip-text').childNodes].find((each) => each.nodeType === 3 && each.textContent.includes('main'));
      const at = node.textContent.indexOf('main');
      const centres = [];
      for (let i = at; i < at + 4; i += 1) {
        const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 1);
        const box = range.getBoundingClientRect(); centres.push(Math.round((box.top + box.bottom) / 2));
      }
      return centres;`);
    console.log(`E2E-LOG-003 HEAD chip: ${JSON.stringify(lines)}`);
    assert.ok(lines && lines.length === 4, `the HEAD chip's name: ${JSON.stringify(lines)}`);
    assert.ok(lines.every((centre) => Math.abs(centre - lines[0]) <= 2), `main is split over two lines: ${JSON.stringify(lines)}`);
  });

  it('holds in Dark Modern, Light Modern and High Contrast, narrow and wide; a shot of each', async () => {
    const original = readFileSync(SETTINGS, 'utf8');
    const shots = resolve('.vscode-test', 'screenshots');
    mkdirSync(shots, { recursive: true });
    const failures = [];
    try {
      for (const [label, theme] of [['darkmodern', 'Default Dark Modern'], ['lightmodern', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
        await leaveWebview();
        writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await driver().sleep(2_500);
        await openLogWebview();
        await driver().wait(async () => {
          const now = await evaluate('return { name: document.body.dataset.vscodeThemeName ?? "", id: document.body.dataset.vscodeThemeId ?? "" };');
          return now.name === theme.replace(/^Default /, '') || now.id === theme;
        }, TIMEOUT, `the theme ${theme} never reached the Log`);
        await waitForFixture();
        for (const width of [NARROW, null]) {
          await setWidth(width);
          await driver().sleep(400);
          const name = `log194-${label}-${width ?? 'wide'}`;
          writeFileSync(join(shots, `${name}.png`), await driver().takeScreenshot(), 'base64');
          const chips = await evaluate(CHIPS);
          const hashes = await evaluate(HASHES);
          await driver().actions().move({ origin: await evaluate(FIRST_CHIP) }).perform();
          await driver().sleep(300);
          writeFileSync(join(shots, `${name}-hover.png`), await driver().takeScreenshot(), 'base64');
          await driver().actions().move({ origin: await driver().findElement({ css: '#columns' }) }).perform();
          for (const check of [() => assertChipsContained(chips, `${label} ${width ?? 'wide'}`),
            () => assertHashesAligned(hashes, `${label} ${width ?? 'wide'}`)]) {
            try { check(); } catch (error) { failures.push(error.message); }
          }
        }
        await setWidth(null);
      }
    } finally {
      await leaveWebview();
      writeFileSync(SETTINGS, original);
      await driver().sleep(1_500);
      await openLogWebview();
    }
    assert.deepEqual(failures, [], failures.join('\n'));
  });
});

describe('E2E-LOG-115 — every hash at the same x, the lock after it', function () {
  this.timeout(180_000);

  let start = '';
  let keys = '';
  let collapsed = [];

  // Every case starts with the fixture's rows built (see `toTop`).
  beforeEach(async () => { await toTop(); });

  before(async () => {
    start = git('rev-parse', 'HEAD').trim();
    keys = mkdtempSync(join(tmpdir(), 'gongjubao-hash-'));
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(keys, 'key')]);
    writeFileSync(join(keys, 'allowed'), `tests@gongjubao.invalid ${readFileSync(join(keys, 'key.pub'), 'utf8')}`);
    git('config', 'gpg.ssh.allowedSignersFile', join(keys, 'allowed'));
    const identity = ['-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid'];
    git(...identity, 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', SHORT);
    git(...identity, '-c', 'gpg.format=ssh', '-c', `user.signingkey=${join(keys, 'key.pub')}`,
      'commit', '-q', '-S', '--allow-empty', '-m', SIGNED);
    git('branch', '-f', LONG_BRANCH);
    await ready();
    await openGitPanel();
    await openLogWebview();
    collapsed = await collapseNeighbours();
    await toTop();
    await driver().wait(async () => evaluate(`return Boolean(${ROW_OF(SIGNED)}?.querySelector('.signature'));`),
      TIMEOUT, 'the signed row\'s lock').catch(async (error) => { await describeLog('E2E-LOG-115 before'); throw error; });
    await clearSelection();
  });

  after(async () => {
    await setWidth(null).catch(() => undefined);
    await restoreNeighbours(collapsed);
    git('reset', '-q', '--soft', start);
    git('branch', '-D', LONG_BRANCH);
    git('config', '--unset', 'gpg.ssh.allowedSignersFile');
    rmSync(keys, { recursive: true, force: true });
  });

  it('starts and ends every row\'s hash at the same x, the lock after the hash, narrow and wide', async () => {
    // 260 px: what a details pane leaves of a 420 px Log; the hash column must stay inside the row there too.
    for (const width of [NARROW, 260, null]) {
      await setWidth(width);
      await driver().sleep(300);
      const rows = await evaluate(HASHES);
      console.log(`E2E-LOG-115 ${width ?? 'wide'}: ${JSON.stringify(rows)}`);
      assertHashesAligned(rows, `width ${width ?? 'wide'}`);
    }
  });

  it('puts every column title above its column, narrow and wide', async () => {
    const failures = [];
    for (const width of [NARROW, null]) {
      await setWidth(width);
      await driver().sleep(300);
      const pairs = await evaluate(HEADER);
      console.log(`E2E-LOG-115 header ${width ?? 'wide'}: ${JSON.stringify(pairs)}`);
      try { assertHeaderAligned(pairs, `inline, ${width ?? 'wide'}`, ['col-subject', 'col-author', 'col-date', 'col-hash']); } catch (error) { failures.push(error.message); }
    }
    assert.deepEqual(failures, [], failures.join('\n'));
  });

  it('keeps the titles above their columns when the list has a scrollbar that takes room', async () => {
    // A classic scrollbar, always shown: what a long history gives where scrollbars are not drawn over the content.
    await evaluate(`const style = document.createElement('style'); style.id = 'test-classic-scrollbar';
      style.textContent = '#scroller { overflow-y: scroll !important; } #scroller::-webkit-scrollbar { width: 14px; }';
      document.head.append(style); return true;`);
    const failures = [];
    try {
      for (const width of [NARROW, null]) {
        await setWidth(width);
        await driver().sleep(300);
        const bar = await evaluate(`const scroller = document.getElementById('scroller'); return scroller.getBoundingClientRect().width - scroller.clientWidth;`);
        // The control: without a scrollbar that takes room the case cannot fail.
        assert.ok(bar >= 10, `no scrollbar takes room in the list, so the case did not run: ${bar} px`);
        const pairs = await evaluate(HEADER);
        console.log(`E2E-LOG-115 header, scrollbar ${bar} px, ${width ?? 'wide'}: ${JSON.stringify(pairs)}`);
        try {
          assertHeaderAligned(pairs, `scrollbar, ${width ?? 'wide'}`, ['col-subject', 'col-author', 'col-date', 'col-hash']);
          for (const pair of pairs) {
            if (Math.abs(pair.headRight - pair.cellRight) > 1) failures.push(`scrollbar, ${width ?? 'wide'}: the ${pair.title} title ends at ${pair.headRight}, its column at ${pair.cellRight}`);
          }
        } catch (error) { failures.push(error.message); }
      }
    } finally {
      await evaluate(`document.getElementById('test-classic-scrollbar')?.remove(); window.dispatchEvent(new Event('resize')); return true;`);
    }
    assert.deepEqual(failures, [], failures.join('\n'));
  });

  it('keeps every row\'s cells under their titles when rows draw different lane counts', async () => {
    // Two branches merged: the rows between the fork and the merge draw two lanes, the others one, so their
    // indents differ (REQ-LOG-114) and only `--lane-gap` keeps their cells under the header's titles.
    const before = git('rev-parse', 'HEAD').trim();
    const identity = ['-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid'];
    git('branch', 'cells-side');
    for (const subject of ['lanes main one', 'lanes main two']) git(...identity, 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', subject);
    git('checkout', '-q', 'cells-side');
    for (const subject of ['lanes side one', 'lanes side two']) git(...identity, 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', subject);
    git('checkout', '-q', 'main');
    git(...identity, 'merge', '-q', '--no-ff', '--no-gpg-sign', '-m', 'lanes merge', 'cells-side');
    const ALL = `
      const titles = Object.fromEntries(['author', 'date', 'hash'].map((name) => {
        const head = document.querySelector('#columns .col-' + name);
        return [name, head && head.getClientRects().length ? head.getBoundingClientRect().left : null];
      }));
      const scroller = document.getElementById('scroller').getBoundingClientRect();
      const rows = [...document.querySelectorAll('.row')].filter((row) => row.getBoundingClientRect().bottom <= scroller.bottom);
      return { titles, rows: rows.map((row) => ({ subject: row.querySelector('.subject')?.textContent.slice(0, 20), indent: parseFloat(row.style.paddingLeft),
        cells: Object.fromEntries(['author', 'date', 'hash'].map((name) => { const cell = row.querySelector('.' + name);
          return [name, cell && cell.getClientRects().length ? cell.getBoundingClientRect().left : null]; })) })) };`;
    const check = async (label, failures) => {
      for (const width of [NARROW, null]) {
        await setWidth(width);
        await driver().sleep(300);
        const seen = await evaluate(ALL);
        console.log(`E2E-LOG-115 lanes, ${label}, ${width ?? 'wide'}: ${JSON.stringify(seen)}`);
        const indents = new Set(seen.rows.map((row) => row.indent));
        // The control: without rows of different indents the case cannot fail.
        if (indents.size < 2) failures.push(`${label} ${width ?? 'wide'}: every row has the same indent, so the case did not run: ${JSON.stringify(seen)}`);
        for (const row of seen.rows) {
          for (const name of ['author', 'date', 'hash']) {
            if (seen.titles[name] === null) continue;
            if (row.cells[name] === null || Math.abs(row.cells[name] - seen.titles[name]) > 1) {
              failures.push(`${label} ${width ?? 'wide'}: ${row.subject} (indent ${row.indent})'s ${name} at ${row.cells[name]}, its title at ${seen.titles[name]}`);
            }
          }
        }
      }
    };
    const failures = [];
    const merged = `return Boolean(${ROW_OF('lanes merge')});`;
    try {
      await leaveWebview();
      await runCommandByKeyboard('GongJuBao: Refresh Log');
      await openLogWebview();
      await driver().wait(async () => evaluate(merged), TIMEOUT, 'the merge row');
      await clearSelection();
      await check('inline', failures);
    } finally {
      await setWidth(null).catch(() => undefined);
      git('reset', '-q', '--soft', before);
      git('branch', '-D', 'cells-side');
      await leaveWebview();
      await runCommandByKeyboard('GongJuBao: Refresh Log');
      await openLogWebview();
      await driver().wait(async () => evaluate(`return !${ROW_OF('lanes merge')} && Boolean(${ROW_OF(SIGNED)});`), TIMEOUT, 'the Log without the merge');
      await clearSelection();
    }
    assert.deepEqual(failures, [], failures.join('\n'));
  });

  it('holds the hash, the lock and the host\'s mark with host verification on', async () => {
    const signed = git('rev-parse', 'HEAD').trim();
    const hostOn = `return document.body.dataset.hostVerification === 'true' && Boolean(${ROW_OF(SIGNED)}?.querySelector('.signature'));`;
    const hostOff = `return document.body.dataset.hostVerification === 'false' && Boolean(${ROW_OF(SIGNED)}?.querySelector('.signature'));`;
    await withSettings({ 'gongjubao.log.hostVerification': 'github' }, hostOn, hostOff, async () => {
        // The host is not asked about a scratch repository; its verdict is handed to the page as the host would.
        await evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { kind: 'hostSignatures', entries: [['${signed}', 'verified']] } }));`);
        await driver().wait(async () => evaluate(`return Boolean(${ROW_OF(SIGNED)}?.querySelector('.host-signature'));`), TIMEOUT, 'the host mark');
        for (const width of [NARROW, 260, null]) {
          await setWidth(width);
          await driver().sleep(300);
          const rows = await evaluate(HASHES);
          console.log(`E2E-LOG-115 host ${width ?? 'wide'}: ${JSON.stringify(rows)}`);
          assert.ok(rows.some((row) => row.host), `no host mark drawn: ${JSON.stringify(rows)}`);
          assertHashesAligned(rows, `host, width ${width ?? 'wide'}`);
        }
      });
  });
});
