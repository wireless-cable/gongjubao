/**
 * E2E-DIF-102 — Ctrl+F searches within the diff tabs.
 *
 * @covers REQ-DIF-102
 *
 * A 40-line file where the word `needle` stands on three lines, opened in the two-column diff and in
 * the three-pane view. In the right-most column, a click and Ctrl+F (Cmd+F on macOS) must open a
 * find box in that column with the focus in it; typing `needle` must mark the matches in that
 * column alone and say how many there are; Enter goes to the next one; Esc closes the box and gives
 * the focus back to the text. Each reading is logged.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, openLogWebview } = require('../support/chrome');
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
/** 40 lines, `needle` on lines 5, 20 and 35, with the lines named in `changes` (1-based) replaced. */
const text = (changes = {}) => Array.from({ length: 40 }, (_, index) =>
  changes[index + 1] ?? ([5, 20, 35].includes(index + 1) ? `a needle on line ${index + 1}` : `line ${index + 1}`)).join('\n') + '\n';
const driver = () => VSBrowser.instance.driver;
const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;

/** The find box and the matches in each column (`arguments[0]` selects the columns). */
const READ = `
  const columns = [...document.querySelectorAll(arguments[0])];
  return columns.map((column) => {
    const input = column.querySelector('input[name=search]');
    return {
      box: Boolean(input),
      focused: Boolean(input) && document.activeElement === input,
      matches: column.querySelectorAll('.cm-searchMatch, .find-match').length,
      current: column.querySelectorAll('.cm-searchMatch-selected, .find-match-current').length,
      count: column.querySelector('.find-count')?.textContent ?? null,
      textFocused: column.contains(document.activeElement) && document.activeElement !== input,
      // The look both views share: the count in the UI font, a CodeMirror match in the theme's find colour.
      countFont: column.querySelector('.find-count') ? getComputedStyle(column.querySelector('.find-count')).fontFamily === getComputedStyle(document.body).fontFamily : null,
      // The box floats and takes no row, so a line stays level across the columns.
      // The box inside its pane, and the page never scrolls sideways.
      boxInside: (() => {
        const box = column.querySelector('.fw');
        if (!box) return null;
        // Its contents too: a box capped narrower than its controls lets them spill out.
        // A part not drawn (the replace row, the message, while hidden) has no box to spill.
        const rects = [box, ...box.querySelectorAll('*')].map((each) => each.getBoundingClientRect()).filter((each) => each.width > 0 && each.height > 0);
        const outer = column.getBoundingClientRect();
        return Math.min(...rects.map((each) => each.left)) >= outer.left - 1 && Math.max(...rects.map((each) => each.right)) <= outer.right + 1;
      })(),
      // The three-pane view draws its matches as highlight ranges: count the ones still around a match
      // (a range whose text was redrawn collapses and draws nothing).
      drawn: (() => {
        const all = globalThis.CSS?.highlights;
        if (!all || !column.querySelector('.fw') || column.querySelector('.cm-editor')) return null;
        const live = (name) => [...(all.get(name) ?? [])].filter((range) => column.contains(range.startContainer) && range.toString().toLowerCase() === 'needle').length;
        return { matches: live('find-match'), current: live('find-match-current') };
      })(),
      pageFits: document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth,
      lineTop: (() => {
        const line = [...column.querySelectorAll('.cm-line, .tw-line')].find((each) => (each.textContent ?? '').trim().endsWith('line 25'));
        return line ? Math.round(line.getBoundingClientRect().top) : null;
      })(),
      // The current match outlined in editor.findMatchBorder (focusBorder without one);
      // CodeMirror's selected match, or the three-pane view's positioned box over it.
      // High contrast: the current match has no fill under its text, only its outline, and the
      // other matches carry a dotted mark (an outline in CodeMirror, an underline in the three-pane view).
      hc: document.body.dataset.vscodeThemeKind?.startsWith('vscode-high-contrast') ?? false,
      currentUnfilled: (() => {
        const match = column.querySelector('.cm-searchMatch-selected') ?? (() => {
          const range = globalThis.CSS?.highlights?.get('find-match-current') ? [...CSS.highlights.get('find-match-current')][0] : undefined;
          return range && column.contains(range.startContainer) ? range : undefined;
        })();
        if (!match) return null;
        const r = match.getBoundingClientRect();
        const stack = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const editor = stack.findIndex((each) => each.matches('.cm-editor, .tw-scroll'));
        const filled = stack.slice(0, editor < 0 ? stack.length : editor).filter((each) => { const bg = getComputedStyle(each).backgroundColor; return !(bg === 'transparent' || bg.endsWith(', 0)')); });
        return filled.length === 0;
      })(),
      otherDotted: (() => {
        const other = column.querySelector('.cm-searchMatch:not(.cm-searchMatch-selected)');
        if (other) return getComputedStyle(other).outlineStyle === 'dotted';
        if (!column.querySelector('.fw') || column.querySelector('.cm-editor')) return null;
        return [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).some((rule) => rule.selectorText?.includes('::highlight(find-match)')
          && (rule.style.textDecorationStyle === 'dotted' || rule.style.textDecoration.includes('dotted')) && document.body.matches(rule.selectorText.split('::highlight')[0].trim().replace(/[*]$/, '').trim() || 'body'));
      })(),
      currentOutline: (() => {
        const match = column.querySelector('.cm-searchMatch-selected, .find-current-box');
        if (!match) return null;
        const probe = document.createElement('div');
        probe.style.outline = '1px solid var(--vscode-editor-findMatchBorder, var(--vscode-focusBorder))';
        document.body.append(probe);
        const theme = getComputedStyle(probe).outlineColor;
        probe.remove();
        const style = getComputedStyle(match);
        return style.outlineStyle === 'solid' && style.outlineColor === theme;
      })(),
      // The find field is 230 px, like VS Code 1.143's, unless the pane is too narrow for the whole widget (DESIGN.md 11.1).
      inputWide: (() => {
        const input = column.querySelector('.fw .fi');
        if (!input) return null;
        const box = column.querySelector('.fw').getBoundingClientRect();
        return input.getBoundingClientRect().width >= 229 || box.width >= column.getBoundingClientRect().width - 26;
      })(),
      currentColour: (() => {
        const match = column.querySelector('.cm-searchMatch-selected');
        if (!match) return null;
        const probe = document.createElement('div');
        probe.style.backgroundColor = 'var(--vscode-editor-findMatchBackground)';
        document.body.append(probe);
        const theme = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return getComputedStyle(match).backgroundColor === theme;
      })(),
      matchColour: (() => {
        const match = column.querySelector('.cm-searchMatch:not(.cm-searchMatch-selected)');
        if (!match) return null;
        const probe = document.createElement('div');
        probe.style.backgroundColor = 'var(--vscode-editor-findMatchHighlightBackground)';
        document.body.append(probe);
        const theme = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return getComputedStyle(match).backgroundColor === theme;
      })(),
    };
  });`;

/** The find flow in the right-most column of the view whose columns `columns` selects. */
async function findFlow(columns, text, label) {
  const read = async (step) => {
    const seen = await driver().executeScript(READ, columns);
    console.log(`E2E-DIF-102 ${label} ${step}: ${JSON.stringify(seen)}`);
    return seen;
  };
  const right = (seen) => seen[seen.length - 1];
  const others = (seen) => seen.slice(0, -1);
  await (await driver().findElements(By.css(`${columns} ${text}`))).at(-1).click();
  await read('before Ctrl+F');
  await driver().actions().keyDown(ctrl).sendKeys('f').keyUp(ctrl).perform();
  await driver().sleep(300);
  const opened = await read('after Ctrl+F');
  assert.ok(right(opened).box, `Ctrl+F opened no find box in the ${label}'s right column`);
  assert.ok(right(opened).focused, 'the find box does not have the focus');
  assert.ok(others(opened).every((column) => !column.box), 'a find box opened in another column');
  await driver().actions().sendKeys('needle').perform();
  await driver().sleep(300);
  const typed = await read('after typing');
  assert.equal(right(typed).matches, 3, 'not three matches marked in the right column');
  assert.ok(others(typed).every((column) => column.matches === 0), 'matches marked in another column');
  assert.match(right(typed).count ?? '', /\b3\b/, 'the box does not say how many matches');
  assert.equal(right(typed).countFont, true, 'the count is not in the UI font');
  const tops = typed.map((column) => column.lineTop);
  assert.ok(tops.every((top) => top !== null), `line 25 is not on screen in every column: ${tops}`);
  assert.equal(right(typed).boxInside, true, 'the find box is not inside its pane');
  assert.ok(typed.every((column) => column.pageFits), 'with the box open the page scrolls sideways');
  assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `with the box open line 25 is not level across the columns: ${tops}`);
  assert.notEqual(right(typed).matchColour, false, "a match is not in the theme's find colour");
  // A screenshot: the box with its matches (the window's default theme).
  const out = resolve('.vscode-test', 'screenshots');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `e2e-dif-102-${label.replace(/\W+/g, '-')}.png`), await driver().takeScreenshot(), 'base64');
  await driver().actions().sendKeys(Key.ENTER).perform();
  // Long enough for the syntax colours of the lines scrolled to (which redraw their text) to arrive.
  await driver().sleep(1500);
  const next = await read('after Enter');
  assert.equal(right(next).current, 1, 'Enter selected no match');
  if (right(next).hc) {
    assert.equal(right(next).currentUnfilled, true, 'in high contrast the current match has a fill under its text');
    assert.equal(right(next).otherDotted, true, 'in high contrast the other matches have no dotted mark');
  }
  assert.equal(right(next).currentOutline, true, 'the current match has no outline in editor.findMatchBorder');
  assert.equal(right(next).inputWide, true, 'the query field is narrower than 230 px in a pane wide enough');
  assert.notEqual(right(next).currentColour, false, "the current match is not in the theme's current-match colour");
  if (right(next).drawn) assert.deepEqual(right(next).drawn, { matches: 3, current: 1 }, 'after Enter the matches are no longer drawn');
  assert.equal(right(next).boxInside, true, 'after Enter the find box is not inside its pane');
  assert.ok(next.every((column) => column.pageFits), 'after Enter the page scrolls sideways');
  // The current match's colour, as a screenshot.
  writeFileSync(join(out, `e2e-dif-102-${label.replace(/\W+/g, '-')}-current.png`), await driver().takeScreenshot(), 'base64');
  await driver().actions().sendKeys(Key.ESCAPE).perform();
  await driver().sleep(300);
  const closed = await read('after Esc');
  assert.ok(!right(closed).box, 'Esc did not close the find box');
  assert.ok(right(closed).textFocused, 'the focus did not go back to the text');
}

describe('E2E-DIF-102 — Ctrl+F searches within the diff tabs', function () {
  this.timeout(180_000);

  describe('the two-column diff', function () {
    const FILE = 'diff-find-side-by-side.txt';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('diff find: two columns');
      writeFileSync(join(SCRATCH, FILE), text({ 10: 'CHANGED 10' }));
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
      try { git('rm', '-q', '--cached', '--', FILE); commit('diff find: two columns done'); } catch { /* nothing */ }
    });

    it('opens a find box in the focused column, counts and marks its matches there, and Esc gives the text back', async () => {
      await findFlow('#side-by-side .side-by-side-column', '.cm-content', 'two-column diff');
    });
  });

  describe('the three-pane view', function () {
    const FILE = 'diff-find-three.txt';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('diff find: three panes');
      writeFileSync(join(SCRATCH, FILE), text({ 10: 'STAGED 10' }));
      git('add', FILE);
      writeFileSync(join(SCRATCH, FILE), text({ 10: 'STAGED 10', 30: 'LOCAL 30' }));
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
      try { git('rm', '-q', '--cached', '--', FILE); commit('diff find: three panes done'); } catch { /* nothing */ }
    });

    it('opens a find box in the focused pane, counts and marks its matches there, and Esc gives the text back', async () => {
      await findFlow('#three-way .tw-pane', '.tw-line', 'three-pane view');
    });
  });

  // The marks change the drawing only: the search, a copy and the saved file have the characters.
  describe('a text with hidden characters', function () {
    const FILE = 'diff-find-hidden.txt';
    const BRANCH = 'diff-find-hidden\u200b-other';
    const HIDDEN = 'needle\u200bword \u202e and \u2066more\u2069';
    const PLAIN = 'שלום עולם مرحبا';
    const body = (first) => `${first}\nsame\n${HIDDEN}\n${PLAIN}\n`;
    const CODES = ['⟨U+200B⟩', '⟨U+202E⟩', '⟨U+2066⟩', '⟨U+2069⟩'];
    const put = (first) => writeFileSync(join(SCRATCH, FILE), body(first));
    /** Per column of the page: the codes drawn, their size, and the text of the line of Hebrew and Arabic. */
    const drawn = (columns, line) => driver().executeScript(`
      // The merge view's base column is there and not shown.
      return [...document.querySelectorAll(arguments[0])].filter((column) => column.getClientRects().length > 0).map((column) => {
        const marks = [...column.querySelectorAll('.hidden-character')];
        const lines = [...column.querySelectorAll(arguments[1])];
        return {
          codes: marks.map((mark) => mark.dataset.code),
          seen: marks.every((mark) => mark.getBoundingClientRect().width > 20
            && getComputedStyle(mark, '::before').content === JSON.stringify(mark.dataset.code)),
          plain: lines.some((each) => each.textContent === ${JSON.stringify(PLAIN)} && !each.querySelector('.hidden-character')),
        };
      });`, columns, line);
    const search = async (columns, target) => {
      await (await driver().findElements(By.css(`${columns} ${target}`))).at(-1).click();
      await driver().actions().keyDown(ctrl).sendKeys('f').keyUp(ctrl).perform();
      await driver().wait(async () => (await driver().executeScript(READ, columns)).at(-1).focused, 10_000, 'the find box');
      await driver().actions().sendKeys('needle\u200bword').perform();
      await driver().wait(async () => (await driver().executeScript(READ, columns)).at(-1).count === '1 result', 10_000, 'one match across the hidden character')
        .catch(async (error) => assert.fail(`${error.message}: ${JSON.stringify(await driver().executeScript(READ, columns))}`));
      await driver().actions().sendKeys(Key.ESCAPE).perform();
    };
    const marked = async (columns, line, count) => {
      await driver().wait(async () => (await drawn(columns, line)).length === count && (await drawn(columns, line)).every((each) => each.plain), TIMEOUT, 'the text in every column')
        .catch(async (error) => assert.fail(`${error.message}: ${JSON.stringify(await drawn(columns, line))}`));
      const want = { codes: CODES, seen: true, plain: true };
      assert.deepEqual(await drawn(columns, line), Array.from({ length: count }, () => want));
    };

    before(async () => {
      put('one');
      git('add', FILE);
      commit('diff find: hidden characters');
      await ready();
      await closeEditors();
    });
    afterEach(async () => {
      await leaveWebview();
      await closeEditors();
    });
    after(async () => {
      try { git('merge', '--abort'); } catch { /* none */ }
      try { git('branch', '-q', '-D', BRANCH); } catch { /* none */ }
      try { git('reset', '-q', '--', FILE); } catch { /* not staged */ }
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('diff find: hidden characters done'); } catch { /* nothing */ }
    });

    it('the two-column diff draws their codes, finds across one, and saves the text with them', async () => {
      put('two');
      await openInEditor(FILE, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .cm-editor');
      await marked('#side-by-side .side-by-side-column', '.cm-line', 2);
      await search('#side-by-side .side-by-side-column', '.cm-content');
      // Typed at the end of the line with them, then saved.
      const lines = await driver().findElements(By.css('#side-by-side .cm-content[aria-readonly=false] .cm-line'));
      await lines[2].click();
      await driver().actions().sendKeys(Key.END, 'X').keyDown(ctrl).sendKeys('s').keyUp(ctrl).perform();
      await driver().wait(() => readFileSync(join(SCRATCH, FILE), 'utf8') !== body('two'), 10_000, 'the save');
      assert.equal(readFileSync(join(SCRATCH, FILE), 'utf8'), body('two').replace(HIDDEN, `${HIDDEN}X`));
    });

    it('the three-pane view draws their codes, finds across one, and a copy has them', async () => {
      put('staged');
      git('add', FILE);
      put('local');
      await fromChangesRow(FILE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
      await switchToWebviewWith('#three-way .tw-pane');
      await marked('#three-way .tw-pane', '.tw-text', 3);
      await search('#three-way .tw-pane', '.tw-line');
      const copied = await driver().executeScript(`
        getSelection().selectAllChildren(document.querySelectorAll('.tw-pane')[2].querySelectorAll('.tw-text')[2]);
        const text = getSelection().toString();
        getSelection().removeAllRanges();
        return text;`);
      assert.equal(copied, HIDDEN);
    });

    it('the merge view draws their codes in its three columns, and finds across one', async () => {
      git('checkout', '-q', '--', FILE);
      git('reset', '-q', '--', FILE);
      git('checkout', '-q', '--', FILE);
      git('checkout', '-q', '-b', BRANCH);
      put('theirs');
      commit('diff find: hidden characters, theirs');
      git('checkout', '-q', '-');
      put('ours');
      commit('diff find: hidden characters, ours');
      try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
      await openInEditor(FILE, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Open in Merge View');
      await switchToWebviewWith('#merge .cm-editor');
      await marked('#merge .side-by-side-column', '.cm-line', 3);
      // The name of the branch in a heading, and in the name of its column.
      const named = await driver().executeScript(`return [...document.querySelectorAll('#merge .side-by-side-column')]
        .map((column) => [column.getAttribute('aria-label'), column.querySelector('.tw-title').textContent]).flat();`);
      assert.equal(named.filter((each) => each.includes('diff-find-hidden⟨U+200B⟩-other')).length, 2, JSON.stringify(named));
      await search('#merge .side-by-side-column', '.cm-content');
    });
  });

  // A file clicked in the Log opens its diff, and Ctrl+F at once, nothing clicked in the diff, finds there.
  describe('a diff opened from the Log', function () {
    const FILE = 'diff-find-log.txt';
    const SUBJECT = 'diff find: from the Log';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('diff find: from the Log, before');
      writeFileSync(join(SCRATCH, FILE), text({ 10: 'CHANGED 10' }));
      commit(SUBJECT);
      await ready();
      await closeEditors();
    });
    after(async () => {
      await leaveWebview();
      await closeEditors();
      git('rm', '-q', '--', FILE);
      commit('diff find: from the Log done');
    });

    it('takes Ctrl+F in the diff, not in the Log, with nothing clicked in the diff', async () => {
      await openLogWebview();
      await driver().wait(async () => driver().executeScript(`
        const row = [...document.querySelectorAll('.row')].find((r) => (r.querySelector('.subject') || {}).textContent === ${JSON.stringify(SUBJECT)});
        if (row) row.click();
        return [...document.querySelectorAll('.fl-box')].some((box) => box.textContent === ${JSON.stringify(FILE)});`), TIMEOUT, 'the commit\'s file in the details');
      // A real click, as a user's: the pane may redraw after the commits (log-files measured it), so it is retried.
      await driver().wait(async () => {
        try {
          await (await driver().findElement(By.xpath(`//*[contains(@class,'fl-box') and text()='${FILE}']`))).click();
          return true;
        } catch {
          await driver().executeScript(`[...document.querySelectorAll('.row')].find((r) => (r.querySelector('.subject') || {}).textContent === ${JSON.stringify(SUBJECT)})?.click();`);
          return false;
        }
      }, TIMEOUT, 'a click on the file in the details');
      await leaveWebview();
      await driver().wait(async () => (await driver().findElements(By.css(`.tabs-container .tab[aria-label*="${FILE}"]`))).length > 0, TIMEOUT, 'the diff to open');
      // Measured before the fix: the workbench's focus on its body, the diff's page without focus, after 1.2 s too.
      // The page takes it once loaded; a key sent before that is lost (1 run in 4 sent it too early, and once more
      // with only the outer frame waited for), so the case waits for the diff's page to have the focus, as a person
      // sees the tab ready before typing.
      await switchToWebviewWith('#side-by-side .cm-editor');
      await driver().wait(async () => driver().executeScript('return document.hasFocus();'), 10_000, 'the diff never took the focus');
      await driver().actions().keyDown(ctrl).sendKeys('f').keyUp(ctrl).perform();
      const seen = await driver().wait(async () => {
        const now = await driver().executeScript(READ, '#side-by-side .side-by-side-column');
        return now.some((column) => column.box) ? now : false;
      }, 10_000, 'Ctrl+F opened no find box in the diff').catch(async (error) => {
        console.log(`E2E-DIF-102 from the Log, in the diff: ${JSON.stringify(await driver().executeScript('return { active: document.activeElement?.className ?? null, hasFocus: document.hasFocus() };'))}`);
        throw error;
      });
      assert.ok(seen.at(-1).box && seen.at(-1).focused, 'the find box is not in the right column with the focus');
      await driver().actions().sendKeys('needle').perform();
      await driver().wait(async () => (await driver().executeScript(READ, '#side-by-side .side-by-side-column')).at(-1).matches === 3, 10_000, 'not three matches');
      await driver().actions().sendKeys(Key.ESCAPE).perform();
    });
  });
});
