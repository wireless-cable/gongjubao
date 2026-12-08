/**
 * E2E-LOG-132 — a commit's files boxed and coloured by status.
 *
 * @covers REQ-LOG-132
 *
 * One commit that modifies, adds, deletes and renames a file, selected in the Log: each name sits in a
 * box drawn in its git decoration colour, the grey letter after it; the rename reads `[old] → [new] R`
 * with only the new box a link; Tab reaches each box once, and Enter on one opens its diff.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, closeEditors, runCommandByKeyboard } = require('./support/chrome');
const { openMenuLabels, openMenuSeparators, closeOpenMenu } = require('./support/native-menu');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const SUBJECT = 'lgf: one of each status';
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' },
});

/** The pane's file rows as drawn: each box's text, colours, decoration and whether it is a link. */
const READ = `
  const entries = [...document.querySelectorAll('#details .files .file-entry')];
  const style = (el) => { const s = getComputedStyle(el); return { border: s.borderTopColor, borderStyle: s.borderTopStyle, color: s.color, background: s.backgroundColor, line: s.textDecorationLine, cursor: s.cursor }; };
  return {
    rows: entries.map((row) => ({
      text: row.textContent,
      boxes: [...row.querySelectorAll('.fl-box')].map((box) => ({ text: box.textContent, link: box.tagName === 'BUTTON', tab: box.tabIndex, ...style(box) })),
      letter: row.querySelector('.fl-letter') ? { text: row.querySelector('.fl-letter').textContent, color: getComputedStyle(row.querySelector('.fl-letter')).color } : null,
    })),
    ...(() => {
      const probe = (name) => { const span = document.createElement('span'); span.style.color = 'var(--vscode-' + name + ')'; document.body.append(span); const c = getComputedStyle(span).color; span.remove(); return c; };
      return {
        grey: probe('descriptionForeground'),
        tones: Object.fromEntries(['modified', 'added', 'deleted', 'renamed'].map((tone) => [tone, probe('gitDecoration-' + tone + 'ResourceForeground')])),
      };
    })(),
    focusable: [...document.querySelectorAll('#details .files [tabindex="0"], #details .files button')].filter((el) => el.tabIndex >= 0).length,
  };`;

describe('E2E-LOG-132 — a commit\'s files boxed and coloured by status', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  const read = () => driver().executeScript(READ);

  before(async () => {
    await ready();
    mkdirSync(join(SCRATCH, 'lgf'), { recursive: true });
    const long = Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n') + '\n';
    for (const name of ['mod.txt', 'gone.txt', 'old-name.txt']) writeFileSync(join(SCRATCH, 'lgf', name), `${name}\n${long}`);
    git('add', '--', 'lgf');
    git('commit', '-q', '--no-verify', '-m', 'lgf: the files');
    writeFileSync(join(SCRATCH, 'lgf', 'mod.txt'), `mod.txt\n${long}changed\n`);
    writeFileSync(join(SCRATCH, 'lgf', 'added.txt'), 'added\n');
    git('rm', '-q', '--', 'lgf/gone.txt');
    git('mv', '--', 'lgf/old-name.txt', 'lgf/new-name.txt');
    git('add', '--', 'lgf');
    git('commit', '-q', '--no-verify', '-m', SUBJECT);
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    git('reset', '-q', '--hard', 'HEAD~2');
    rmSync(join(SCRATCH, 'lgf'), { recursive: true, force: true });
    await closeEditors();
  });

  it('boxes each name in its status colour, the letter after it, a rename as two boxes; Tab and Enter open a file', async () => {
    await openLogWebview();
    // Clicked only while not selected: a click on the one selected row clears the selection (REQ-LOG-110). Clicked on
    // every poll, it was taken off again by the next poll while the pane still showed its files, and the case
    // passed its waits with nothing selected; the pane then emptied under the hover step (2 of 3
    // tier 3 runs; the page's trace: select, clear by the test's own click, select).
    const SELECT = `const row = [...document.querySelectorAll('.row')].find((r) => (r.querySelector('.subject') || {}).textContent?.includes(${JSON.stringify(SUBJECT)}));
      if (row && row.getAttribute('aria-selected') !== 'true') row.click();
      return row?.getAttribute('aria-selected') === 'true';`;
    await driver().wait(async () => (await driver().executeScript(SELECT)) && driver().executeScript(`
      return (document.querySelector('.message')?.textContent ?? '').includes(${JSON.stringify(SUBJECT)})
        && document.querySelectorAll('#details .files .file-entry').length === 4;`), TIMEOUT, 'the commit\'s four files in the details pane');
    // Read until all four rows are drawn with their letters: a refresh after the two commits may redraw the
    // pane (measured: the rows were there for the wait above and gone for the read after it), so the commit
    // is selected again while they are not.
    let last = null;
    const seen = await driver().wait(async () => {
      last = await read();
      // Selected first, so rows read are the selected commit's, not a pane about to empty.
      if (!(await driver().executeScript(SELECT))) return false;
      if (last.rows.length === 4 && last.rows.every((row) => row.letter)) return last;
      return false;
    }, TIMEOUT, 'the four rows with their letters').catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(last)}`); });
    const byLetter = Object.fromEntries(seen.rows.map((row) => [row.letter?.text, row]));
    assert.deepEqual(Object.keys(byLetter).sort(), ['A', 'D', 'M', 'R'], JSON.stringify(seen.rows));

    // Colour: each box in its git decoration colour, as the theme gives it. M, A and D differ; Default Dark Modern
    // gives renamed the same colour as added (measured: both rgb(115, 201, 145)), so R is told by its letter and its
    // two boxes, not by colour.
    for (const [letter, tone] of [['M', 'modified'], ['A', 'added'], ['D', 'deleted'], ['R', 'renamed']]) {
      assert.equal(byLetter[letter].boxes.at(-1).border, seen.tones[tone], `${letter}: not ${tone}ResourceForeground`);
    }
    const borders = ['M', 'A', 'D'].map((letter) => byLetter[letter].boxes.at(-1).border);
    assert.equal(new Set(borders).size, 3, `M, A and D share a colour: ${borders}`);
    for (const row of seen.rows) {
      const box = row.boxes.at(-1);
      assert.equal(box.color, box.border, `${row.text}: the name is not in the box's colour`);
      assert.notEqual(box.background, 'rgba(0, 0, 0, 0)', `${row.text}: no tint`);
      assert.equal(row.letter.color, seen.grey, `${row.text}: the letter is not descriptionForeground`);
      assert.ok(!box.line.includes('line-through'), `${row.text}: struck through`);
      assert.equal(box.cursor, 'pointer');
    }

    // The rename: [old] → [new] R, the old box dashed and not a link.
    const renamed = byLetter.R;
    assert.equal(renamed.text.replace(/\s+/g, ''), 'old-name.txt→new-name.txtR');
    assert.equal(renamed.boxes.length, 2);
    assert.deepEqual([renamed.boxes[0].link, renamed.boxes[0].borderStyle], [false, 'dashed']);
    assert.equal(renamed.boxes[1].link, true);

    // Tab reaches each file once: four links, and nothing else in the files takes focus.
    assert.equal(seen.focusable, 4, 'one tab stop per file');

    // Hover: an underline on the box under the pointer. The pane is short and a notification may cover its
    // lower rows (measured: the box was under one), so the box is scrolled into view and the toasts cleared.
    await leaveWebview();
    await runCommandByKeyboard('Notifications: Clear All Notifications');
    await openLogWebview();
    await driver().executeScript("[...document.querySelectorAll('.fl-box')].find((b) => b.textContent === 'mod.txt').scrollIntoView({ block: 'center' });");
    const mod = await driver().findElement(By.xpath("//*[contains(@class,'fl-box') and text()='mod.txt']"));
    await driver().actions().move({ origin: mod }).perform();
    await driver().wait(async () => (await driver().executeScript(
      "return getComputedStyle([...document.querySelectorAll('.fl-box')].find((b) => b.textContent === 'mod.txt')).textDecorationLine;")).includes('underline'),
    5_000, 'the hovered box to underline');

    // Enter on the focused box opens its diff.
    await driver().executeScript("[...document.querySelectorAll('button.fl-box')].find((b) => b.textContent === 'added.txt').focus();");
    await driver().actions().sendKeys(Key.ENTER).perform();
    await leaveWebview();
    await driver().wait(async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label*="added.txt"]'))).length > 0,
      TIMEOUT, 'the diff of lgf/added.txt to open');
  });

  /** Every item of the drawn file menu, in VS Code's own; what the file makes meaningless is hidden. */
  // The History's row menu's words for the same actions.
  const ALL = ['Show Diff for This Commit', 'Compare with Local', 'Show File at Revision', 'Show History', 'Blame Revision',
    'Copy Path', 'Save Patch for This File…', 'Revert This File\'s Changes', 'Apply This File\'s Changes'];

  /** Open VS Code's menu on the file `name` (a right-click, or Shift+F10 on its focused box) and read it. */
  async function fileMenu(name, how) {
    await openLogWebview();
    const found = await driver().executeScript(`
      const entry = [...document.querySelectorAll('#details .files .file-entry')]
        .find((row) => row.querySelector('button.fl-box')?.textContent === arguments[0]);
      if (!entry) return false;
      entry.scrollIntoView({ block: 'nearest' });
      if (arguments[1] === 'key') { entry.querySelector('button.fl-box').focus(); return true; }
      const box = entry.getBoundingClientRect();
      entry.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 8, clientY: box.top + 4 }));
      return true;`, name, how);
    assert.equal(found, true, `no ${name} in the details pane`);
    if (how === 'key') await driver().actions().keyDown(Key.SHIFT).sendKeys(Key.F10).keyUp(Key.SHIFT).perform();
    await leaveWebview();
    const labels = await openMenuLabels(`the file ${name}`);
    const separators = await openMenuSeparators();
    await closeOpenMenu();
    return { labels, separators };
  }

  it('opens VS Code\'s menu on a file, every item in three groups, and hides what a deleted file cannot do', async () => {
    assert.deepEqual(await fileMenu('mod.txt'), { labels: ALL, separators: 2 });
    // The commit deleted gone.txt: nothing to compare, open, blame or revert in place, as the drawn menu had them off.
    assert.deepEqual((await fileMenu('gone.txt')).labels,
      ['Show Diff for This Commit', 'Show History', 'Copy Path', 'Save Patch for This File…', 'Apply This File\'s Changes']);
    // REQ-A11Y-001: Shift+F10 on the focused box opens the same menu.
    assert.deepEqual((await fileMenu('mod.txt', 'key')).labels, ALL);
    await openLogWebview();
    assert.equal(await driver().executeScript("return document.querySelector('.ij-menu');"), null, 'the page drew a menu as well');
  });
});
