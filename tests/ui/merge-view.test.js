/**
 * E2E-CNF-040…043, E2E-CNF-046 and E2E-CNF-054 — the merge view, in the rendered chrome.
 *
 * @covers REQ-TST-030, REQ-TST-031, REQ-CMD-032, REQ-CMD-033, REQ-CNF-019, REQ-CNF-040, REQ-CNF-041, REQ-CNF-042, REQ-CNF-043, REQ-CNF-047, REQ-CNF-054, REQ-DIF-105
 *
 * Reached the way a user reaches it: a conflicted file opened from the Explorer, its conflict
 * lenses drawn (the run turns the built-in `merge-conflict` lenses off, REQ-CNF-021, see
 * `tests/ui/settings.json`), then the merge command from the palette by keyboard (WebDriver
 * cannot click a code lens). Everything after that is the page: its columns, its orange CONFLICT
 * boxes, the take and deny controls, the keys, and Save and Stage, checked against git.
 *
 * The fixture has two conflicts and one change made on one side only, so "opens already
 * merged" and "a conflict is resolved only when both sides are decided" are both visible.
 */

const assert = require('node:assert/strict');
const { selectionInThemes, assertSelection } = require('./support/selection');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { By, Key, ActivityBar, VSBrowser } = require('vscode-extension-tester');
const {
  skipBecause,
  ready, leaveWebview, switchToWebviewWith, closeMergeView, runCommandByKeyboard, clickOutsideWebview,
} = require('./support/chrome');
const question = require('./support/question');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    // No optional lock: a `git status` in a wait holds index.lock while it reads, and the extension's git can meet it.
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_OPTIONAL_LOCKS: '0' },
  });
const readme = (text) => writeFileSync(join(REPO, 'README.md'), text);

/**
 * Whether VS Code's Ctrl+K chords work while the merge view has focus. They did not while the view
 * bound Ctrl+K to Next Conflict; the view binds neither Ctrl+K nor Ctrl+J, so the chord reaches VS Code.
 */
const CHORD_REACHES_VS_CODE = true;

/** Read the rendered merge view out of the page. */
const READ_VIEW = `
  const columns = [...document.querySelectorAll('.mg-grid .side-by-side-column[role=region]')];
  if (columns.length === 0) return null;
  const visible = (element) => element.getBoundingClientRect().width > 0;
  const merged = columns[1];
  return {
    columns: columns.filter(visible).map((column) => ({
      label: column.getAttribute('aria-label'),
      heading: column.querySelector('.tw-title')?.textContent ?? null,
      // REQ-DIF-116: a read-only column is focusable too (contenteditable), and says it is read-only.
      editable: column.querySelector('.cm-content[aria-readonly=false]') !== null,
      text: [...column.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\\n'),
      left: Math.round(column.getBoundingClientRect().left),
    })),
    boxes: [...merged.querySelectorAll('.mg-box')].map((box) => ({
      title: box.querySelector('.mg-box-title')?.textContent ?? null,
      state: box.querySelector('.mg-box-state')?.textContent ?? null,
      shows: box.querySelector('pre')?.textContent ?? null,
    })),
    status: document.querySelector('.tw-status')?.textContent ?? null,
    // For a failure's message (an undo that did not happen): who had focus.
    focus: { document: document.hasFocus(), active: document.activeElement?.className ?? null },
    live: document.querySelector('.waiting-status')?.getAttribute('aria-live') ?? null,
    // What the page's live region holds now: what a screen reader was last told.
    said: document.querySelector('.waiting-status')?.textContent ?? null,
    arrows: [...document.querySelectorAll('.side-by-side-arrow')].map((button) => ({
      glyph: button.textContent, title: button.title, pressed: button.getAttribute('aria-pressed'),
    })),
    tools: [...document.querySelectorAll('.mg-toolbar button')].map((button) => ({ text: button.textContent, title: button.title })),
  };`;

/**
 * E2E-CNF-046: the merge view's colours, each next to a probe painted from the theme variable that
 * should give it (REQ-DIF-105). `bar(column, text)` is that line's box-shadow, its 3 px bar first.
 */
const COLOURS = `
  const probe = (value) => { const p = document.createElement('div'); p.style.color = value; document.body.appendChild(p);
    const seen = getComputedStyle(p).color; p.remove(); return seen; };
  const root = getComputedStyle(document.documentElement);
  // VS Code keeps the dots of this one colour's id in its variable's name; CSS.escape writes them as CSS needs.
  const CONFLICT = '--vscode-mergeEditor-conflict.unhandledFocused.border';
  const RULER = '--vscode-mergeEditor-conflict.unhandled.minimapOverViewRuler';
  const variables = [CONFLICT, RULER, '--vscode-editorWarning-foreground',
    '--vscode-editorGutter-addedBackground', '--vscode-editorGutter-modifiedBackground'];
  const columns = [...document.querySelectorAll('.mg-grid .side-by-side-column[role=region]')];
  const bar = (column, text) => {
    const line = [...columns[column].querySelectorAll('.cm-line')].find((each) => each.textContent === text);
    return line ? getComputedStyle(line).boxShadow : null;
  };
  const box = document.querySelector('.mg-box');
  return {
    unset: variables.filter((variable) => root.getPropertyValue(variable).trim() === ''),
    // For a failure's message: the merge and conflict variables the page was given.
    given: [...document.documentElement.style].filter((name) => /merge|onflict/i.test(name)),
    conflict: probe('var(' + CSS.escape(CONFLICT) + ')'),
    ruler: probe('var(' + CSS.escape(RULER) + ')'),
    map: [...document.querySelectorAll('.cmap-conflict')].map((mark) => getComputedStyle(mark).backgroundColor),
    warning: probe('var(--vscode-editorWarning-foreground)'),
    added: probe('var(--vscode-editorGutter-addedBackground)'),
    modified: probe('var(--vscode-editorGutter-modifiedBackground)'),
    box: box && getComputedStyle(box).borderTopColor,
    title: box && getComputedStyle(box.querySelector('.mg-box-title')).color,
    band: [...document.querySelectorAll('.tw-band')].map((band) => band.getAttribute('class') + ' ' + getComputedStyle(band).stroke),
    five: bar(0, 'FIVE-O'), three: bar(0, 'three'), one: bar(0, 'ONE-O'),
    // The changed characters marked on the left side's FIVE-O line.
    fiveMarks: [...columns[0].querySelectorAll('.cm-line')].find((each) => each.textContent === 'FIVE-O')
      ?.querySelectorAll('.tw-text-inserted').length ?? null,
  };`;

/**
 * Click the first button whose title starts with `title`, inside the page. A button that can close the view is
 * clicked after the script has returned: the panel disposed while ChromeDriver still waits for the script's
 * answer from its frame never answers, a ScriptTimeoutError (Cancel right after a Save).
 */
const CLOSES = ['Close without writing the file', 'Write the merged file and stage it'];
const CLICK = (title) => `
  const button = [...document.querySelectorAll('button')].find((b) => b.title.startsWith(${JSON.stringify(title)}));
  if (!button) return false;
  ${CLOSES.some((each) => title.startsWith(each)) ? 'setTimeout(() => button.click());' : 'button.click();'}
  return true;`;

describe('E2E-CNF-040 — the merge view: the current branch left, the merged text, incoming right', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  const read = () => driver().executeScript(READ_VIEW);
  /**
   * Whether the page has laid itself out: a deny control on each side for every open conflict, or the Base column in
   * place of Merged (which draws none). t3fix: VS Code loads the page in a 300 × 150 frame and gives it the editor's
   * size about 150 ms later. The opening scroll to the first conflict ran in the small frame, and until the columns
   * were level again (about 235 ms after load, measured) the first conflict's arrows were out of the links' box and not
   * drawn. A click 230 ms after load on the first "Accept Theirs" took the second conflict's (the 0.11.18 release
   * run), and the scroll that levelled the columns closed a "More Actions" menu opened just before it.
   */
  const laidOut = (seen) => seen.columns[1]?.label === 'Base version' || ['Deny Yours', 'Deny Theirs'].every((title) =>
    seen.arrows.filter((arrow) => arrow.title === title).length === seen.boxes.length);
  /**
   * Wait until the page reads as `test` says, laid out, and return that reading.
   *
   * The view loads its page again when VS Code saves the file under merge, in a new frame. ChromeDriver stays in the
   * old one, where each script answers null and no error (measured: null until the timeout). So a null reading looks
   * up the frame that holds the view now.
   */
  const until = async (test, what) => {
    let last = null;
    return driver().wait(async () => {
      last = await read();
      if (last === null) {
        await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
        last = await read();
      }
      return last && laidOut(last) && test(last) ? last : false;
    }, 15_000).catch((error) => assert.fail(`${what}: the view read ${JSON.stringify(last)} (${error.message})`));
  };
  /**
   * Click the button titled `title`, once it has that title. While the view writes, until its rescan ended, a write
   * control is off and its tooltip is the reason in place of its own (REQ-DIF-118). The file on disk is written
   * before that, so a test that read it can be here first. The script clicks in the same turn as it finds the button.
   */
  const click = (title) => driver().wait(() => driver().executeScript(CLICK(title)), 15_000).catch(async (error) =>
    assert.fail(`no button titled "${title}…": the view read ${JSON.stringify(await read().catch(() => null))} (${error.message})`));

  /** Where the suite found main, to go back to. */
  let start = '';
  /** The fixture's `ours` commit, which every case starts from: a case may commit the merge or the pick. */
  let ours = '';
  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    // Two conflicts (lines one and five) and one change made by the incoming side only (three).
    readme('scratch\none\ntwo\nthree\nfour\nfive\n');
    git('commit', '-aqm', 'base');
    git('checkout', '-b', 'other');
    readme('scratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n');
    git('commit', '-aqm', 'theirs');
    git('checkout', 'main');
    readme('scratch\nONE-O\ntwo\nthree\nfour\nFIVE-O\n');
    git('commit', '-aqm', 'ours');
    ours = git('rev-parse', 'HEAD').trim();
    try {
      git('merge', 'other');
    } catch {
      // Expected: the merge is meant to conflict. The assertion is the status below.
    }
    assert.equal(git('status', '--porcelain').trim(), 'UU README.md',
      'the fixture is not in the conflicted state this suite needs');

    await openReadme();
  });

  /** README.md opened from the Explorer, as a user opens it. */
  async function openReadme() {
    const explorer = await (await new ActivityBar().getViewControl('Explorer')).openView();
    const section = await explorer.getContent().getSection('scratch');
    await driver().wait(async () => (await section.getVisibleItems()).length > 0, 30_000,
      'the Explorer never listed the workspace');
    const file = await section.findItem('README.md');
    assert.ok(file, 'README.md is not in the Explorer');
    await file.select();
    await driver().wait(
      async () => (await driver().findElements(
        By.css('.tabs-container .tab[aria-label^="README.md"]'))).length > 0,
      30_000, 'README.md never opened');
  }

  /**
   * Every case after the lenses starts here: the merge redone, README.md open, the merge view
   * opened on it with its two CONFLICT boxes, so that one failure cannot leave its merged text ("X") to the
   * cases after it, as one view shared in order did.
   */
  async function fresh(operation = 'merge') {
    // A view whose text was edited asks "exit without applying changes?" (REQ-CNF-043) after the
    // panel has gone: closeMergeView knows from the page whether it will, and answers Exit.
    await closeMergeView('after closing the merge view');
    for (const args of [['merge', '--abort'], ['cherry-pick', '--abort'], ['reset', '-q', '--hard', ours]]) {
      try { git(...args); } catch { /* not merging */ }
    }
    // A cherry-pick of `other`'s one commit conflicts the same way as the merge.
    try { git(operation, 'other'); } catch { /* the conflict is the point */ }
    assert.equal(git('status', '--porcelain').trim(), 'UU README.md', 'the fixture is not conflicted again');
    await openReadme();
    await runCommandByKeyboard('GongJuBao: Open in Merge View');
    await driver().wait(async () => (await driver().findElements(
      By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length > 0, 30_000, 'the merge view never opened');
    await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
    return until((seen) => seen.columns.length === 3 && seen.boxes.length === 2, 'three columns and two boxes');
  }

  after(async () => {
    await leaveWebview();
    // Git first, editors second: closing an editor on a conflicted file raises a modal save
    // prompt whose block covers the workbench for every later suite.
    // The fixture added two commits on main (base, ours), and E2E-CNF-043 a merge commit on top.
    for (const args of [['merge', '--abort'], ['cherry-pick', '--abort'], ['checkout', '-f', 'main'], ['reset', '--hard', start],
      ['branch', '-D', 'other']]) {
      try {
        git(...args);
      } catch {
        // Already in that state.
      }
    }
    await closeMergeView('after E2E-CNF');
  });

  it('offers this extension\'s conflict lenses, the built-in\'s being off', async () => {
    const titles = await driver().wait(async () => {
      const found = await driver().executeScript(
        `return [...document.querySelectorAll('.codelens-decoration a')].map((a) => a.textContent.trim());`);
      return found.length > 0 ? found : false;
    }, 30_000, 'no code lenses appeared on the conflicted file');
    for (const expected of ['Accept Yours', 'Accept Theirs', 'Accept Both',
      'Open in Merge View']) {
      assert.ok(titles.includes(expected), `no \`${expected}\` lens — the file shows ${JSON.stringify(titles)}`);
    }
    assert.ok(!titles.includes('Compare Changes'),
      'the built-in extension is still drawing its lenses, so REQ-CNF-021 is not what is being tested here');
  });

  it('opens one tab, ours left and incoming right, the merged text between them, already merged', async () => {
    const view = await fresh();

    const [left, middle, right] = view.columns;
    // REQ-CNF-040: headed by role, ref and commit; the current branch (ours) on the left by default.
    assert.match(left.heading, /^Yours · main · [0-9a-f]{7,}$/);
    assert.match(right.heading, /^Theirs · other · [0-9a-f]{7,}$/);
    assert.equal(middle.heading, 'Merged');
    for (const column of view.columns) assert.equal(column.label, column.heading, 'each region named as its heading says');
    assert.match(left.text, /ONE-O/);
    assert.match(right.text, /ONE-T/);
    assert.ok(left.left < middle.left && middle.left < right.left, 'laid out left to right');
    // Both sides read-only; the merged text an editor.
    assert.deepEqual(view.columns.map((column) => column.editable), [false, true, false]);
    // Already merged: the one-sided change is in, each conflict is a red CONFLICT box, no markers.
    assert.match(middle.text, /THREE-T/);
    assert.doesNotMatch(middle.text, /<<<<<<<|>>>>>>>|=======/);
    assert.deepEqual(view.boxes.map((box) => box.title), ['CONFLICT', 'CONFLICT']);
    assert.equal(view.status, '2 conflicts left');
    assert.equal(view.live, 'polite');
  });

  it('shows the base in the middle with the toggle, and the merged text back', async () => {
    await fresh();
    await click('Show the merge base');
    const base = await until((seen) => seen.columns[1]?.label === 'Base version', 'the base column');
    assert.match(base.columns[1].text, /^scratch\none\ntwo\nthree\nfour\nfive/);
    assert.equal(base.columns[1].editable, false);
    await click('Show the merged text');
    await until((seen) => seen.columns[1]?.label === 'Merged', 'the merged column back');
  });

  describe('E2E-CNF-046 — the merge view coloured by kind, a conflict in the merge editor\'s orange (REQ-DIF-105)', function () {
    it('outlines a conflict in orange, and tints a side\'s lines by kind against the merged text', async () => {
      await fresh();
      const seen = await driver().executeScript(COLOURS);
      assert.deepEqual(seen.unset, [], `every theme variable the colours come from is set; the page has ${seen.given}`);
      const bar = (colour) => `${colour} 3px 0px 0px 0px inset`;
      assert.equal(seen.box, seen.conflict, 'the CONFLICT box\'s border is mergeEditor.conflict.unhandledFocused.border');
      assert.equal(seen.title, seen.warning, 'its title is editorWarning.foreground');
      assert.ok(seen.five?.includes(bar(seen.conflict)), `an open conflict's side lines carry the conflict bar: ${seen.five}`);
      assert.ok(seen.band.some((band) => band.includes('tw-conflict') && band.endsWith(seen.conflict)), `a conflict's band is outlined in it: ${seen.band}`);
      // The change map's conflict marks: the merge editor's ruler colour (no red: red is for errors).
      assert.ok(seen.map.length > 0 && seen.map.every((colour) => colour === seen.ruler), `the change map's conflict marks in ${seen.ruler}: ${seen.map}`);
      // Inside an open conflict the conflict colour stands alone: no changed-character marks.
      assert.equal(seen.fiveMarks, 0, 'FIVE-O, in an open conflict, carries no character marks');
      // Ours kept "three" where the merged text took theirs, THREE-T: a changed line, not the side's colour.
      assert.ok(seen.three?.includes(bar(seen.modified)), `a changed line carries the modified bar: ${seen.three}`);
      // Deny both sides of the first conflict: the merged text has nothing there, so ONE-O is only on ours, added.
      await click('Deny Yours');
      await click('Deny Theirs');
      await until((view) => view.boxes.length === 1, 'the first conflict resolved to nothing');
      const added = await driver().wait(async () => {
        const now = await driver().executeScript(COLOURS);
        return now.one?.includes(bar(now.added)) ? now : false;
      }, 10_000).catch(async () => assert.fail(`ONE-O, only on the side, never carried the added bar: ${JSON.stringify(await driver().executeScript(COLOURS))}`));
      assert.ok(added);
      // Resolve the second conflict to theirs: FIVE-O is now a changed line, and its differing character is marked.
      await click('Accept Theirs');
      await click('Deny Yours');
      await until((view) => view.boxes.length === 0, 'the second conflict resolved to theirs');
      await driver().wait(async () => (await driver().executeScript(COLOURS)).fiveMarks === 1, 10_000)
        .catch(async () => assert.fail(`FIVE-O's marks after the conflict resolved: ${JSON.stringify(await driver().executeScript(COLOURS))}`));
    });

    it('screenshots the merge view in three themes (when E2E_SHOTS names a folder)', async function () {
      const shots = process.env.E2E_SHOTS;
      if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
      mkdirSync(shots, { recursive: true });
      const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
      const original = readFileSync(settings, 'utf8');
      try {
        await fresh();
        for (const [label, name] of [['dark-2026', undefined], ['light-2026', 'Light 2026'], ['hc', 'Default High Contrast']]) {
          const current = JSON.parse(original);
          if (name) current['workbench.colorTheme'] = name;
          writeFileSync(settings, JSON.stringify(current, null, 2));
          await driver().sleep(2500);
          await leaveWebview();
          writeFileSync(join(shots, `E2E-CNF-046-${label}.png`), await driver().takeScreenshot(), 'base64');
          await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
        }
      } finally {
        await leaveWebview();
        writeFileSync(settings, original);
        await driver().sleep(1500);
      }
    });
  });

  describe('E2E-CNF-040 — a selection reads in every theme', function () {
    it('draws a real selection in the theme\'s selection colours, not CodeMirror\'s light default', async () => {
      await fresh();
      const seen = await selectionInThemes({
        enter: () => switchToWebviewWith('.mg-grid .side-by-side-column[role=region]'),
        editor: { selector: '.mg-grid .cm-editor', index: 1 },
        prefix: 'cnf040-selection',
      });
      assertSelection(assert, seen);
    });
  });

  describe('E2E-CNF-041 — take and deny per side, the box kept until both are decided, and undo', function () {
    it('keeps a conflict open on one take, and resolves it on the deny of the other side', async () => {
      // The first conflict's left take arrow, then its right deny control.
      const before = await fresh();
      assert.deepEqual(before.arrows.filter((arrow) => arrow.title.startsWith('Deny')).map((arrow) => arrow.glyph), ['✕', '✕', '✕', '✕']);
      await click('Accept Yours');
      const taken = await until((seen) => seen.boxes[0]?.state?.includes('taken'), 'the box to show the take');
      assert.equal(taken.status, '2 conflicts left', 'one side decided is not resolved');
      assert.equal(taken.boxes[0].shows, 'ONE-O');
      await click('Deny Theirs');
      const resolved = await until((seen) => seen.boxes.length === 1, 'the first conflict to resolve');
      assert.equal(resolved.status, '1 conflict left');
      // A new count is read out at once, within 5 s of the read-out before it.
      assert.equal(resolved.said, '1 conflict left', 'the new count was not read out');
      assert.match(resolved.columns[1].text, /^scratch\nONE-O\ntwo\nTHREE-T/);
    });

    it('refuses typing into an open conflict, and undo brings a decision back', async () => {
      await fresh();
      await click('Accept Yours');
      await click('Deny Theirs');
      await until((seen) => seen.boxes.length === 1, 'the first conflict resolved');
      await driver().findElement(By.css('.mg-grid .side-by-side-column:nth-child(3) .cm-content')).click();
      // VS Code's frame forwards a keydown that reaches the window to the workbench, which answers Ctrl+Z with the
      // browser's own undo a round trip later: it put back the X CodeMirror had just undone (1 run in 5 alone). So no
      // Ctrl+A or Ctrl+Z may reach the window; counted there, which fails every time the editor lets one through.
      await driver().executeScript(`window.reached = []; window.addEventListener('keydown', (e) => { if (e.ctrlKey || e.metaKey) if (e.key === 'a' || e.key === 'z') window.reached.push(e.key); });`);
      const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
      await driver().actions().keyDown(ctrl).sendKeys('a').keyUp(ctrl).sendKeys('X').perform();
      const typed = await until((seen) => !seen.columns[1].text.includes('THREE-T'), 'the typing to land');
      assert.equal(typed.boxes.length, 1, 'the open conflict survived the select-all and type');
      await driver().actions().keyDown(ctrl).sendKeys('z').keyUp(ctrl).perform();
      await until((seen) => seen.columns[1].text.includes('THREE-T'), 'undo of the typing');
      await driver().actions().keyDown(ctrl).sendKeys('z').keyUp(ctrl).perform();
      const undone = await until((seen) => seen.boxes.length === 2, 'undo of the deny');
      assert.equal(undone.status, '2 conflicts left');
      assert.match(undone.boxes[0].state, /taken/, 'the take before it is still there');
      assert.deepEqual(await driver().executeScript('return window.reached'), [], 'keys the editor took reached VS Code\'s frame');
    });

  });

  describe('E2E-CNF-042 — the keys its tooltips name, and the Ctrl+K chord', function () {
    it('names the keys in the tooltips, and the keys do what they say', async () => {
      const view = await fresh();
      assert.ok(view.tools.some((tool) => /^Next conflict \(.+\)$/.test(tool.title)), JSON.stringify(view.tools));
      assert.ok(view.arrows.some((arrow) => arrow.title === 'Accept Yours (Alt+Left)'), JSON.stringify(view.arrows));
      // The left side of the first conflict taken, the caret in the merged column: Alt+Right takes
      // the incoming side too, which resolves it with both, the left first.
      await click('Accept Yours');
      await until((seen) => seen.boxes[0]?.state?.includes('taken'), 'the take');
      await driver().findElement(By.css('.mg-grid .side-by-side-column:nth-child(3) .cm-content')).click();
      // The caret on the first line, in no box, so the keys act on the first open conflict.
      const home = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
      await driver().actions().keyDown(home).sendKeys(Key.HOME).keyUp(home).perform();
      await driver().actions().keyDown(Key.ALT).sendKeys(Key.ARROW_RIGHT).keyUp(Key.ALT).perform();
      await leaveWebview();
      await switchToWebviewWith('.mg-grid');
      const both = await until((seen) => seen.boxes.length === 1, 'Alt+Right to resolve the first conflict');
      assert.match(both.columns[1].text, /^scratch\nONE-O\nONE-T\ntwo/);
    });

    it('lets a Ctrl+K chord through the merge view, or records that it does not', async () => {
      await fresh();
      await driver().findElement(By.css('.mg-grid .side-by-side-column:nth-child(3) .cm-content')).click();
      const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
      await driver().actions().keyDown(ctrl).sendKeys('k').keyUp(ctrl).perform();
      await driver().actions().keyDown(ctrl).sendKeys('s').keyUp(ctrl).perform();
      await leaveWebview();
      const shortcuts = async () => (await driver().findElements(
        By.css('.tabs-container .tab[aria-label^="Keyboard Shortcuts"]'))).length > 0;
      const opened = await driver().wait(shortcuts, 5_000).catch(() => false);
      assert.equal(opened, CHORD_REACHES_VS_CODE, `Ctrl+K Ctrl+S in the merge view ${opened ? 'opened' : 'did not open'} Keyboard Shortcuts`);
      if (opened) await runCommandByKeyboard('View: Close Editor');
    });

  });

  describe('E2E-CNF-043 — Accept All from the "…" menu, then Save and Stage', function () {
    it('resolves every conflict from one side, then Save and Stage writes, stages it and finishes the merge (REQ-CNF-050)', async () => {
      await fresh();
      await click('More Actions');
      await driver().executeScript(`[...document.querySelectorAll('.side-by-side-menu button')].find((b) => b.textContent === 'Accept All Theirs').click();`);
      const done = await until((seen) => seen.boxes.length === 0, 'Accept All Theirs to resolve the rest');
      assert.equal(done.status, 'All conflicts resolved');
      await click('Write the merged file and stage it');
      await leaveWebview();
      // The last conflict staged, the merge continues by itself: staged means committed in the merge commit.
      const staged = () => git('status', '--porcelain').trim() === '' && !existsSync(join(REPO, '.git', 'MERGE_HEAD'));
      await driver().wait(staged, 15_000).catch(async () => {
        const said = await driver().executeScript(
          "return [...document.querySelectorAll('.notification-toast, .notifications-center .notification-list-item')].map((each) => each.textContent)");
        // What was happening when it did not: was the file written, is the index
      // locked, which git processes run, and does the staging land later after all.
      const onDisk = readFileSync(join(REPO, 'README.md'), 'utf8');
      const locked = existsSync(join(REPO, '.git', 'index.lock'));
      let processes = '';
      try { processes = execFileSync('pgrep', ['-a', 'git'], { encoding: 'utf8' }); } catch { processes = '(none)'; }
      const later = await driver().wait(staged, 40_000).then(() => true, () => false);
      // What the extension says it is waiting on: Dump Diagnostics, read back from the output
      // channel's log file under this run's VS Code (the queue per repository, running git).
      let dump = '(no diagnostics log found)';
      try {
        await runCommandByKeyboard('GongJuBao: Dump Diagnostics');
        await driver().sleep(2_000);
        const logs = [];
        const walk = (dir) => {
          for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) walk(path);
            else if (/(Diagnostics|Git Console).*\.log$/.test(entry.name)) logs.push([statSync(path).mtimeMs, path, entry.name]);
          }
        };
        walk(resolve(process.env.TEST_RESOURCES ?? '.vscode-test'));
        // The newest of each: every git command with its exit code and stderr, and the dump.
        const newest = (kind) => logs.filter((log) => log[2].includes(kind)).sort((a, b) => b[0] - a[0])[0];
        const consoleLog = newest('Git Console');
        const dumpLog = newest('Diagnostics');
        dump = `${consoleLog ? readFileSync(consoleLog[1], 'utf8').split('\n').slice(-60).join('\n') : '(no git console log)'}`
          + `\n---\n${dumpLog ? readFileSync(dumpLog[1], 'utf8').slice(0, 400) : '(no diagnostics log)'}`;
      } catch (error) {
        dump = `(diagnostics failed: ${error.message})`;
      }
      console.log(`E2E-CNF-043 diagnostics:\n${dump}`);
      assert.fail(`Save and Stage did not stage README.md: ${git('status', '--porcelain')}; notifications: ${JSON.stringify(said)}; `
        + `written: ${!onDisk.includes('<<<<<<<')} (${JSON.stringify(onDisk.slice(0, 80))}); index.lock: ${locked}; `
        + `git processes: ${JSON.stringify(processes.trim())}; staged within 40 s more: ${later}`);
      });
      assert.equal(readFileSync(join(REPO, 'README.md'), 'utf8'), 'scratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n');
      assert.equal(git('show', 'HEAD:README.md'), 'scratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n', 'the merge commit holds the merged file');
      assert.equal(git('rev-list', '--parents', '-1', 'HEAD').trim().split(' ').length, 3, 'HEAD is a merge commit');
    });

    // A cherry-pick stopped on conflicts can be saved. Save and Stage is
    // refused while a CONFLICT is left (REQ-CNF-043); Save, in sight beside it, writes the partial work
    // with the open conflict as markers, and the view opens again where it was left (REQ-CNF-047).
    describe('E2E-CNF-047 — Save in sight writes the open conflicts as markers, and the view resumes from them', function () {
    it('in a cherry-pick: Save and Stage refused with conflicts left, Save writes the open one as markers and the view resumes from it', async () => {
      await fresh('cherry-pick');
      assert.ok(existsSync(join(REPO, '.git', 'CHERRY_PICK_HEAD')), 'the fixture is not a cherry-pick');
      await click('Write the merged file and stage it');
      await driver().sleep(1_000);
      assert.match(readFileSync(join(REPO, 'README.md'), 'utf8'), /<<<<<<< /, 'Save and Stage wrote with conflicts left');
      await click('Accept Theirs');
      await click('Deny Yours');
      const one = await until((seen) => seen.boxes.length === 1, 'the first conflict to resolve');
      assert.ok(one.tools.some((tool) => tool.title.startsWith('Write the merged file without staging it')), 'no Save in sight');
      await click('Write the merged file without staging it');
      const partial = 'scratch\nONE-T\ntwo\nTHREE-T\nfour\n<<<<<<< ';
      await driver().wait(() => readFileSync(join(REPO, 'README.md'), 'utf8').startsWith(partial), 15_000)
        .catch(() => assert.fail(`Save did not write README.md: ${JSON.stringify(readFileSync(join(REPO, 'README.md'), 'utf8'))}`));
      // Save keeps the tab open, as VS Code's Save does, and Cancel right after it asks nothing.
      await click('Close without writing the file');
      await leaveWebview();
      await driver().wait(async () => (await driver().findElements(
        By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length === 0, 15_000, 'Cancel did not close the merge view');
      await driver().sleep(1_000);
      assert.equal((await driver().findElements(By.css('.monaco-dialog-box'))).length, 0, 'Cancel right after a Save asked');
      assert.match(readFileSync(join(REPO, 'README.md'), 'utf8'), /\nFIVE-O\n=======\nFIVE-T\n>>>>>>> [^\n]*\n$/, 'the open conflict as markers');
      assert.equal(git('status', '--porcelain').trim(), 'UU README.md', 'Save leaves the file unmerged');
      await openReadme();
      await runCommandByKeyboard('GongJuBao: Open in Merge View');
      await driver().wait(async () => (await driver().findElements(
        By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length > 0, 30_000, 'the merge view never opened again');
      await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
      const again = await until((seen) => seen.columns.length === 3 && seen.boxes.length === 1, 'the view to resume with one box');
      assert.equal(again.status, '1 conflict left');
      assert.match(again.columns[1].text, /^scratch\nONE-T\ntwo\nTHREE-T\nfour/, 'the decided conflict kept as decided');
    });
    });

    it('in a cherry-pick: Accept All, then Save and Stage stages it and continues the cherry-pick', async () => {
      await fresh('cherry-pick');
      await click('More Actions');
      await driver().executeScript(`[...document.querySelectorAll('.side-by-side-menu button')].find((b) => b.textContent === 'Accept All Theirs').click();`);
      await until((seen) => seen.boxes.length === 0, 'Accept All Theirs to resolve the rest');
      await click('Write the merged file and stage it');
      await leaveWebview();
      await driver().wait(() => !existsSync(join(REPO, '.git', 'CHERRY_PICK_HEAD')) && git('status', '--porcelain').trim() === '', 30_000)
        .catch(() => assert.fail(`the cherry-pick did not continue: ${git('status', '--porcelain')}`));
      assert.equal(git('show', 'HEAD:README.md'), 'scratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n', 'the picked commit holds the merged file');
      assert.equal(git('log', '-1', '--format=%s').trim(), 'theirs', 'HEAD is the picked commit');
    });
  });
  // "if all is resolved and I save, the merge window goes away." Ctrl+S in the merge view is
  // the view's own Save: with conflicts left it saves (REQ-CNF-047), with none it is Save and Stage (REQ-CNF-033),
  // and neither counts as a change made by another program, which the control case still catches.
  describe('E2E-CNF-043 — Ctrl+S in the merge view does what its buttons do', function () {
    const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
    const onDisk = () => readFileSync(join(REPO, 'README.md'), 'utf8');
    /** Ctrl+S with the caret in the merged column, as a user presses it. */
    const save = async () => {
      await driver().findElement(By.css('.mg-grid .side-by-side-column:nth-child(3) .cm-content')).click();
      // As in E2E-CNF-041: a key that reaches the window goes on to VS Code's frame, which would run its own Save
      // on the file behind the view too. Counted there.
      await driver().executeScript(`window.reached = []; window.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') window.reached.push(e.key); });`);
      await driver().actions().keyDown(ctrl).sendKeys('s').keyUp(ctrl).perform();
      assert.deepEqual(await driver().executeScript('return window.reached'), [], 'Ctrl+S reached VS Code\'s frame');
    };
    const notifications = async () => {
      await leaveWebview();
      const said = await driver().executeScript(
        "return [...document.querySelectorAll('.notification-toast, .notifications-center .notification-list-item')].map((each) => each.textContent)");
      await switchToWebviewWith('.mg-grid');
      return said;
    };

    it('with a conflict left: Ctrl+S saves it unstaged, and Save and Stage still finishes the merge after it', async () => {
      await fresh();
      await click('Accept Theirs');
      await click('Deny Yours');
      await until((seen) => seen.boxes.length === 1, 'the first conflict to resolve');
      await save();
      const partial = 'scratch\nONE-T\ntwo\nTHREE-T\nfour\n<<<<<<< ';
      await driver().wait(() => onDisk().startsWith(partial), 15_000)
        .catch(async () => assert.fail(`Ctrl+S did not save README.md: ${JSON.stringify(onDisk())}; notifications: ${JSON.stringify(await notifications())}`));
      assert.equal(git('status', '--porcelain').trim(), 'UU README.md', 'Ctrl+S with a conflict left staged the file');
      // Screenshot, when E2E_SHOTS names a folder: the view after Ctrl+S, with Save's notification.
      if (process.env.E2E_SHOTS) {
        mkdirSync(process.env.E2E_SHOTS, { recursive: true });
        await leaveWebview();
        await driver().sleep(1_000);
        writeFileSync(join(process.env.E2E_SHOTS, 'E2E-CNF-043-ctrl-s-conflict-left.png'), await driver().takeScreenshot(), 'base64');
        await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
      }
      await click('Accept Theirs');
      await click('Deny Yours');
      await until((seen) => seen.boxes.length === 0, 'the second conflict to resolve');
      await click('Write the merged file and stage it');
      await leaveWebview();
      await driver().wait(() => git('status', '--porcelain').trim() === '' && !existsSync(join(REPO, '.git', 'MERGE_HEAD')), 30_000)
        .catch(async () => {
          await switchToWebviewWith('.mg-grid').catch(() => undefined);
          assert.fail(`Save and Stage after Ctrl+S did not finish the merge: ${git('status', '--porcelain')}; notifications: ${JSON.stringify(await notifications().catch(() => []))}`);
        });
      assert.equal(git('show', 'HEAD:README.md'), 'scratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n', 'the merge commit holds the merged file');
    });

    it('with every conflict resolved: Ctrl+S is Save and Stage, the view closes and the merge finishes', async () => {
      await fresh();
      await click('More Actions');
      await driver().executeScript(`[...document.querySelectorAll('.side-by-side-menu button')].find((b) => b.textContent === 'Accept All Theirs').click();`);
      await until((seen) => seen.boxes.length === 0, 'Accept All Theirs to resolve the rest');
      await save();
      await leaveWebview();
      await driver().wait(() => git('status', '--porcelain').trim() === '' && !existsSync(join(REPO, '.git', 'MERGE_HEAD')), 30_000)
        .catch(() => assert.fail(`Ctrl+S did not stage and finish the merge: ${git('status', '--porcelain')}; on disk ${JSON.stringify(onDisk())}`));
      await driver().wait(async () => (await driver().findElements(
        By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length === 0, 15_000, 'Ctrl+S left the merge view open');
      assert.equal(git('show', 'HEAD:README.md'), 'scratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n', 'the merge commit holds the merged file');
    });

    /** README.md's text tab, in front, the caret in its text. */
    const textTab = async () => {
      await leaveWebview();
      await driver().findElement(By.css('.tabs-container .tab[aria-label^="README.md"]')).click();
      await driver().wait(async () => (await driver().findElements(
        By.css('.tabs-container .tab.active[aria-label^="README.md"]'))).length > 0, 10_000, 'README.md\'s tab never came to the front');
      await driver().findElement(By.css('.editor-instance .monaco-editor .view-lines')).click();
    };
    const mergeTab = async () => {
      await leaveWebview();
      await driver().findElement(By.css('.tabs-container .tab[aria-label^="Merge README.md"]')).click();
      await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
    };

    // The save that writes the file is VS Code's, of README.md's own tab.
    it('README.md edited in its text tab and saved with Ctrl+S: the view takes the saved text, and Save and Stage still finishes the merge', async () => {
      await fresh();
      await textTab();
      // A line of its own at the top, outside the conflicts (Enter first, so no suggestion takes it).
      await driver().actions().keyDown(ctrl).sendKeys(Key.HOME).keyUp(ctrl).sendKeys(Key.ENTER, Key.ARROW_UP, 'added in the tab').perform();
      await driver().actions().keyDown(ctrl).sendKeys('s').keyUp(ctrl).perform();
      await driver().wait(() => onDisk().startsWith('added in the tab\nscratch\n<<<<<<< '), 15_000)
        .catch(() => assert.fail(`the text tab's Ctrl+S did not write README.md: ${JSON.stringify(onDisk())}`));
      await mergeTab();
      await until((seen) => seen.boxes.length === 2 && seen.columns[1].text.startsWith('added in the tab\nscratch'),
        'the view to take the saved text, its two conflicts open');
      untouched('the text tab\'s save');
      await click('More Actions');
      await driver().executeScript(`[...document.querySelectorAll('.side-by-side-menu button')].find((b) => b.textContent === 'Accept All Theirs').click();`);
      await until((seen) => seen.boxes.length === 0, 'Accept All Theirs to resolve the rest');
      await click('Write the merged file and stage it');
      await leaveWebview();
      await driver().wait(() => git('status', '--porcelain').trim() === '' && !existsSync(join(REPO, '.git', 'MERGE_HEAD')), 30_000)
        .catch(async () => assert.fail(`Save and Stage after the text tab's save did not finish the merge: ${git('status', '--porcelain')}; notifications: ${JSON.stringify(await driver().executeScript(
          "return [...document.querySelectorAll('.notification-toast, .notifications-center .notification-list-item')].map((each) => each.textContent)"))}`));
      assert.equal(git('show', 'HEAD:README.md'), 'added in the tab\nscratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n', 'the merge commit holds the merged file');
    });

    /** Nothing staged and no Continue: the file still unmerged, the merge not committed. */
    const untouched = (what) => {
      assert.equal(git('status', '--porcelain').trim(), 'UU README.md', `${what} staged the file`);
      assert.ok(existsSync(join(REPO, '.git', 'MERGE_HEAD')), `${what} continued the merge`);
    };
    /** The modal dialog's text, answered with `button`. */
    const answer = async (button) => {
      await leaveWebview();
      const box = await driver().wait(async () => (await driver().findElements(By.css('.monaco-dialog-box')))[0] ?? false, 15_000, 'no dialog asked');
      const said = await driver().executeScript('return arguments[0].textContent;', box);
      const buttons = await driver().findElements(By.css('.monaco-dialog-box .monaco-button'));
      let clicked = false;
      for (const each of buttons) {
        if (!clicked && (await driver().executeScript('return arguments[0].textContent.trim();', each)) === button) {
          await each.click();
          clicked = true;
        }
      }
      assert.ok(clicked, `the dialog has no "${button}": ${said}`);
      return said;
    };
    /** A line of its own at the top of README.md's text tab, saved there with Ctrl+S. */
    const addLineInTab = async (save = true) => {
      await textTab();
      // Enter first, so no suggestion takes the line.
      await driver().actions().keyDown(ctrl).sendKeys(Key.HOME).keyUp(ctrl).sendKeys(Key.ENTER, Key.ARROW_UP, 'added in the tab').perform();
      if (save) await driver().actions().keyDown(ctrl).sendKeys('s').keyUp(ctrl).perform();
    };

    // A save VS Code makes of the file never stages and never continues.
    it('README.md edited in its text tab, then File: Save All Files with the merge view in front: the view takes the saved text, nothing is staged', async () => {
      await fresh();
      await addLineInTab(false);
      await mergeTab();
      await leaveWebview();
      await runCommandByKeyboard('File: Save All Files');
      await driver().wait(() => onDisk().startsWith('added in the tab\nscratch\n<<<<<<< '), 15_000)
        .catch(() => assert.fail(`Save All did not write README.md: ${JSON.stringify(onDisk())}`));
      await mergeTab();
      await until((seen) => seen.boxes.length === 2 && seen.columns[1].text.startsWith('added in the tab\nscratch'),
        'the view to take the saved text, its two conflicts open');
      untouched('Save All');
    });

    it('a half-edited conflict saved in the text tab (its <<<<<<< line deleted): the view asks, nothing is staged', async () => {
      await fresh();
      await textTab();
      // Line 2 is `<<<<<<< HEAD`; Ctrl+Shift+K deletes the line.
      await driver().actions().keyDown(ctrl).sendKeys(Key.HOME).keyUp(ctrl).sendKeys(Key.ARROW_DOWN)
        .keyDown(ctrl).keyDown(Key.SHIFT).sendKeys('k').keyUp(Key.SHIFT).keyUp(ctrl).perform();
      await driver().actions().keyDown(ctrl).sendKeys('s').keyUp(ctrl).perform();
      await driver().wait(() => onDisk().startsWith('scratch\nONE-O\n=======\n'), 15_000)
        .catch(() => assert.fail(`the text tab's Ctrl+S did not write README.md: ${JSON.stringify(onDisk())}`));
      // A half-edited block: the stray `=======` and `>>>>>>>` lines are not resumed as merged text (without the fix, the
      // first conflict read as resolved by hand, the two lines in the merged column); the view asks as for any other edit.
      assert.match(await answer('Open the File'), /was edited after git wrote the conflict/);
      await driver().sleep(1_000);
      untouched('a half-edited save');
      assert.ok(onDisk().startsWith('scratch\nONE-O\n=======\n'), 'the half-edited file was overwritten');
    });

    it('a stray marker line in the merged text, every conflict decided: Save and Stage refuses, naming the line, nothing staged', async () => {
      await fresh();
      // `>>>>>>> other` on a line of its own after `scratch`, outside the conflicts: what a half-edited block leaves.
      await driver().findElement(By.css('.mg-grid .side-by-side-column:nth-child(3) .cm-content')).click();
      await driver().actions().keyDown(ctrl).sendKeys(Key.HOME).keyUp(ctrl).sendKeys(Key.END, Key.ENTER, '>>>>>>> other').perform();
      await until((seen) => seen.columns[1].text.startsWith('scratch\n>>>>>>> other\n'), 'the typed line');
      await click('More Actions');
      await driver().executeScript(`[...document.querySelectorAll('.side-by-side-menu button')].find((b) => b.textContent === 'Accept All Theirs').click();`);
      await until((seen) => seen.boxes.length === 0, 'Accept All Theirs to resolve the rest');
      await click('Write the merged file and stage it');
      question.over(question.pageOf('#merge .mg-grid'));
      const { title, text } = await question.asked('Continue');
      assert.match(title, /still contains conflict markers/);
      assert.match(text, /Line 2 of README\.md starts with a conflict marker/);
      await question.press(Key.ENTER);
      await question.closed();
      question.over();
      await driver().sleep(1_000);
      untouched('Save and Stage over a stray marker line');
      assert.match(onDisk(), /^scratch\n<<<<<<< /, 'the file is not as git wrote it');
    });

    it('a conflict-marker-size=10 file saved in its text tab: the view resumes from it, its Save writes 10-character markers, a reopen resumes, Save and Stage finishes', async () => {
      const attributes = join(REPO, '.git', 'info', 'attributes');
      mkdirSync(join(REPO, '.git', 'info'), { recursive: true });
      writeFileSync(attributes, 'README.md conflict-marker-size=10\n');
      try {
        await closeMergeView('before the marker-size case');
        for (const args of [['merge', '--abort'], ['cherry-pick', '--abort'], ['reset', '-q', '--hard', ours]]) {
          try { git(...args); } catch { /* not merging */ }
        }
        try { git('merge', 'other'); } catch { /* the conflict is the point */ }
        assert.match(onDisk(), /^<{10} HEAD$/m, 'git did not write 10-character markers');
        await openReadme();
        await runCommandByKeyboard('GongJuBao: Open in Merge View');
        // REQ-CNF-047: git's own file at size 10 is the conflict git wrote, so the view opens without asking (cova: the
        // redo runs at the file's size; before, it wrote 7-character markers and the untouched file read as edited).
        await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
        await until((seen) => seen.boxes.length === 2, 'the view from the index stages');
        await leaveWebview();
        assert.equal((await driver().findElements(By.css('.monaco-dialog-box'))).length, 0, 'the view asked about git\'s own file');
        await addLineInTab();
        await driver().wait(() => onDisk().startsWith('added in the tab\n'), 15_000)
          .catch(() => assert.fail(`the text tab's Ctrl+S did not write README.md: ${JSON.stringify(onDisk())}`));
        // The view reads the saved file's 10-character blocks, as for size 7 (before, it found none and asked).
        await mergeTab();
        await until((seen) => seen.boxes.length === 2 && seen.columns[1].text.startsWith('added in the tab\nscratch'),
          'the view to take the saved text, its two conflicts open');
        untouched('a marker-size-10 save');
        // Its own Save writes the conflict left open at the file's size, which git reads back.
        await click('Accept Theirs');
        await click('Deny Yours');
        await until((seen) => seen.boxes.length === 1, 'the first conflict to resolve');
        await click('Write the merged file without staging it');
        await driver().wait(() => onDisk().startsWith('added in the tab\nscratch\nONE-T\n') && /^<{10} [^<]/m.test(onDisk()) && !/^<{7} /m.test(onDisk()), 15_000)
          .catch(() => assert.fail(`the view's Save did not write 10-character markers: ${JSON.stringify(onDisk())}`));
        untouched('the view\'s Save at size 10');
        // Closed and opened again, the view resumes from that file with no question, and Save and Stage finishes.
        await click('Close without writing the file');
        await leaveWebview();
        await driver().wait(async () => (await driver().findElements(
          By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length === 0, 15_000, 'Cancel did not close the merge view');
        await driver().sleep(1_000);
        const dialogs = await driver().findElements(By.css('.monaco-dialog-box'));
        assert.equal(dialogs.length, 0, `Cancel right after a Save asked: ${dialogs.length ? await driver().executeScript('return arguments[0].textContent;', dialogs[0]) : ''}`);
        await openReadme();
        await runCommandByKeyboard('GongJuBao: Open in Merge View');
        await driver().wait(async () => (await driver().findElements(
          By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length > 0, 30_000, 'the merge view never opened again');
        await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
        const again = await until((seen) => seen.columns.length === 3 && seen.boxes.length === 1, 'the view to resume with one box');
        assert.match(again.columns[1].text, /^added in the tab\nscratch\nONE-T\n/, 'the typed line and the decided conflict kept');
        await leaveWebview();
        assert.equal((await driver().findElements(By.css('.monaco-dialog-box'))).length, 0, 'the reopen asked');
        await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
        await click('Accept Theirs');
        await click('Deny Yours');
        await until((seen) => seen.boxes.length === 0, 'the last conflict to resolve');
        await click('Write the merged file and stage it');
        await leaveWebview();
        await driver().wait(() => git('status', '--porcelain').trim() === '' && !existsSync(join(REPO, '.git', 'MERGE_HEAD')), 30_000)
          .catch(() => assert.fail(`Save and Stage at size 10 did not finish the merge: ${git('status', '--porcelain')}; on disk ${JSON.stringify(onDisk())}`));
        assert.equal(git('show', 'HEAD:README.md'), 'added in the tab\nscratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n', 'the merge commit holds the merged file');
      } finally {
        rmSync(attributes, { force: true });
      }
    });

    it('a text-tab save while the view holds unsaved decisions: the decisions stay, the user is asked, and the view\'s Save is not refused', async () => {
      await fresh();
      await click('Accept Theirs');
      await click('Deny Yours');
      await until((seen) => seen.boxes.length === 1, 'the first conflict to resolve');
      await driver().wait(() => driver().executeScript("return document.body.dataset.edited === 'true'"), 10_000, 'the page never reported the decision');
      await addLineInTab();
      await driver().wait(() => onDisk().startsWith('added in the tab\n'), 15_000)
        .catch(() => assert.fail(`the text tab's Ctrl+S did not write README.md: ${JSON.stringify(onDisk())}`));
      await leaveWebview();
      // The choice that keeps the decisions is the first, primary button;
      // Reload from File, which drops them, comes second (the control: Reload from File first fails).
      const keep = await driver().wait(async () => {
        for (const toast of await driver().findElements(By.css('.notification-toast'))) {
          if (!(await toast.getText()).includes('holds decisions not saved yet')) continue;
          const buttons = await toast.findElements(By.css('.monaco-button'));
          const labels = [];
          for (const button of buttons) labels.push((await button.getText()).trim());
          return { buttons, labels };
        }
        return false;
      }, 15_000).catch(async () => assert.fail(`the user was not asked; notifications: ${JSON.stringify(await driver().executeScript(
        "return [...document.querySelectorAll('.notification-toast, .notifications-center .notification-list-item')].map((each) => each.textContent)"))}`));
      assert.deepStrictEqual(keep.labels.filter(Boolean), ['Keep Merge View Decisions', 'Reload from File'], 'the toast\'s buttons, in order');
      untouched('a save over unsaved decisions');
      await keep.buttons[keep.labels.indexOf('Keep Merge View Decisions')].click();
      await mergeTab();
      const kept = await until((seen) => seen.boxes.length === 1, 'the decisions to stay');
      assert.ok(!kept.columns[1].text.startsWith('added in the tab'), 'the view reloaded without asking');
      await click('Write the merged file without staging it');
      await driver().wait(() => onDisk().startsWith('scratch\nONE-T\ntwo\nTHREE-T\nfour\n<<<<<<< '), 15_000)
        .catch(() => assert.fail(`the view's Save after the question was refused: ${JSON.stringify(onDisk())}`));
      untouched('the view\'s Save');
    });

    // With `files.autoSave` `onFocusChange`, a focus change saves the dirty text
    // tab inside the page's 200 ms report of a take, and the view reloaded over the take without a question. The take is
    // made in the page while README.md, split beside it, holds the focus and is dirty; then a click on the merge view's
    // tab moves the focus, which saves README.md. (A click inside the webview did not fire that save in this harness:
    // measured, the tab stayed dirty.)
    it('files.autoSave onFocusChange: a take, then the focus change that saves the dirty text tab beside: the take is kept, and the user is asked', async () => {
      const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
      const original = readFileSync(settings, 'utf8');
      try {
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'files.autoSave': 'onFocusChange' }, null, 2));
        await driver().sleep(1_500);
        await fresh();
        await textTab();
        await runCommandByKeyboard('View: Split Editor Right');
        await mergeTab();
        // VS Code gives a webview the focus in two steps: 50 ms after the first one it sends the frame a message, and the
        // frame takes the focus when it handles that message, also when an editor got the focus in between. So the page
        // must have the focus before it moves on. Not with a command from the palette: when that closes, it gives the
        // focus back to the webview and starts the two steps again.
        await driver().wait(() => driver().executeScript('return document.hasFocus();'), 10_000, 'the merge view never took the focus');
        await leaveWebview();
        const rightEditor = await driver().wait(() => driver().executeScript(`
          const group = [...document.querySelectorAll('.editor-group-container')].find((each) => !each.querySelector('.tab[aria-label^="Merge README.md"]'));
          return group?.querySelector('.tab.active[aria-label^="README.md"]') ? group.querySelector('.monaco-editor .view-lines') : null;`), 10_000,
        'the right group never showed README.md');
        await rightEditor.click();
        // A Ctrl+Home sent before the editor has the focus is lost, and the line goes in at the caret the split copied
        // (the end of the file), so the save is not seen at the top.
        await driver().wait(() => driver().executeScript(`const group = document.querySelector('.editor-group-container.active');
          return !!group && group.contains(document.activeElement) && !!document.activeElement.closest('.monaco-editor');`), 10_000,
        'the right group\'s README.md editor never took the focus');
        await driver().actions().keyDown(ctrl).sendKeys(Key.HOME).keyUp(ctrl).perform();
        await driver().wait(async () => (await driver().findElement(By.css('[id="status.editor.selection"]')).getText()).includes('Ln 1, Col 1'), 10_000)
          .catch(async () => assert.fail(`Ctrl+Home did not put the caret at the top of README.md: ${JSON.stringify(await driver().executeScript(`
            const active = document.activeElement;
            const item = document.querySelector('[id="status.editor.selection"]');
            return { status: item && item.textContent, statusShown: !!item && item.offsetParent !== null,
              active: active && (active.className + ' ' + (active.getAttribute('aria-label') || '')).slice(0, 200),
              group: document.querySelector('.editor-group-container.active .tab.active')?.getAttribute('aria-label'),
              tabs: [...document.querySelectorAll('.tabs-container .tab')].map((t) => t.getAttribute('aria-label')) };`))}`));
        await driver().actions().sendKeys(Key.ENTER, Key.ARROW_UP, 'added in the tab').perform();
        await driver().wait(async () => (await driver().findElements(By.css('.tabs-container .tab.dirty[aria-label^="README.md"]'))).length > 0, 10_000,
          'README.md\'s tab never became dirty');
        const mergeHeader = await driver().findElement(By.css('.tabs-container .tab[aria-label^="Merge README.md"]'));
        await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
        const started = Date.now();
        await driver().executeScript(CLICK('Accept Theirs'));
        await leaveWebview();
        await mergeHeader.click();
        const elapsed = Date.now() - started;
        await driver().wait(() => onDisk().startsWith('added in the tab\n'), 15_000)
          .catch(() => assert.fail(`the focus change did not save README.md: ${JSON.stringify(onDisk())}`));
        await driver().wait(async () => {
          for (const toast of await driver().findElements(By.css('.notification-toast'))) {
            if ((await toast.getText()).includes('holds decisions not saved yet')) return true;
          }
          return false;
        }, 15_000).catch(async () => assert.fail(`the user was not asked (take to focus change: ${elapsed} ms); notifications: ${JSON.stringify(await driver().executeScript(
          "return [...document.querySelectorAll('.notification-toast, .notifications-center .notification-list-item')].map((each) => each.textContent)"))}`));
        await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
        const kept = await until((seen) => seen.boxes.length === 2, 'the view');
        assert.match(kept.boxes[0].state, /taken/, 'the take was lost');
        assert.ok(!kept.columns[1].text.startsWith('added in the tab'), 'the view reloaded over the take');
        untouched('a focus-change save');
        console.log(`  take to focus change: ${elapsed} ms`);
      } catch (error) {
        // The runner takes its screenshot after the cleanup below, when no editor is left.
        await VSBrowser.instance.takeScreenshot('E2E-CNF-043 onFocusChange, before the cleanup').catch(() => undefined);
        throw error;
      } finally {
        await leaveWebview();
        writeFileSync(settings, original);
        await driver().sleep(1_500);
        // Every editor in both groups, the edited view's question answered Exit.
        await closeMergeView('after the onFocusChange case');
      }
    });

    it('the control: a change another program makes to the file still refuses Ctrl+S and Save and Stage', async () => {
      await fresh();
      await click('More Actions');
      await driver().executeScript(`[...document.querySelectorAll('.side-by-side-menu button')].find((b) => b.textContent === 'Accept All Theirs').click();`);
      await until((seen) => seen.boxes.length === 0, 'Accept All Theirs to resolve the rest');
      const theirs = 'edited by another program\n';
      readme(theirs);
      await save();
      await driver().sleep(2_000);
      await click('Write the merged file and stage it');
      await driver().sleep(2_000);
      assert.equal(onDisk(), theirs, 'the other program\'s edit was overwritten');
      assert.equal(git('status', '--porcelain').trim(), 'UU README.md', 'the file was staged over the other program\'s edit');
      assert.ok((await notifications()).some((text) => text.includes('was resolved or changed since the merge view opened')), 'no refusal was shown');
    });
  });

  // What the page shows after a Save that VS Code's save participants changed.
  describe('E2E-CNF-054 — the merge view\'s Save tidies the file as VS Code\'s Save does, and the view shows it', function () {
    const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
    it('files.trimTrailingWhitespace on: blanks typed at the end of a line are gone from the file and from the merged column', async () => {
      const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
      const original = readFileSync(settings, 'utf8');
      try {
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'files.trimTrailingWhitespace': true }, null, 2));
        await driver().sleep(1_500);
        await fresh();
        await click('More Actions');
        await driver().executeScript(`[...document.querySelectorAll('.side-by-side-menu button')].find((b) => b.textContent === 'Accept All Theirs').click();`);
        await until((seen) => seen.boxes.length === 0, 'Accept All Theirs to resolve every conflict');
        await driver().findElement(By.css('.mg-grid .side-by-side-column:nth-child(3) .cm-content')).click();
        await driver().actions().keyDown(ctrl).sendKeys(Key.HOME).keyUp(ctrl).sendKeys(Key.END, '   ').perform();
        await until((seen) => seen.columns[1].text.split('\n')[0] === 'scratch   ', 'the blanks typed at the end of the first line');
        await click('Write the merged file without staging it');
        const theirs = 'scratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n';
        await driver().wait(() => readFileSync(join(REPO, 'README.md'), 'utf8') === theirs, 15_000)
          .catch(() => assert.fail(`Save did not write the trimmed text: ${JSON.stringify(readFileSync(join(REPO, 'README.md'), 'utf8'))}`));
        await until((seen) => seen.columns[1].text.split('\n')[0] === 'scratch', 'the merged column to show the file as saved, its blanks gone');
        assert.equal(git('status', '--porcelain').trim(), 'UU README.md', 'Save staged the file');
      } finally {
        writeFileSync(settings, original);
        await driver().sleep(1_500);
      }
    });
  });

  // The caret is the toolbar's last button, and its menu ran off the right edge.
  describe('E2E-CMD-033 — the merge view\'s menus wholly inside the window, closed by a click elsewhere (REQ-CMD-032)', function () {
    const MENU = `const menu = document.querySelector('body > [role=menu]');
      if (!menu) return null;
      const box = menu.getBoundingClientRect();
      return { left: box.left, top: box.top, right: box.right, bottom: box.bottom,
        width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };`;
    for (const title of ['More save options', 'More Actions']) {
      it(`opens "${title}" inside the window`, async () => {
        await fresh();
        await click(title);
        const box = await driver().executeScript(MENU);
        assert.ok(box, `no menu opened from "${title}"`);
        assert.ok(box.left >= 0 && box.top >= 0 && box.right <= box.width && box.bottom <= box.height,
          `the menu runs outside the window: ${JSON.stringify(box)}`);
        await driver().executeScript("document.querySelector('.mg-grid').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));");
        assert.equal(await driver().executeScript(MENU), null, 'a click elsewhere left the menu open');
        // Escape closes the menu only, not the merge view behind it.
        await click(title);
        await driver().actions().sendKeys(Key.ESCAPE).perform();
        await driver().sleep(1_000);
        assert.equal(await driver().executeScript(MENU), null, 'Escape left the menu open');
        assert.ok(await driver().executeScript("return document.querySelector('.mg-grid') !== null"), 'Escape in the menu closed the merge view');
      });

      // The opener toggles, a second click closes its menu rather than opening it again.
      it(`closes "${title}" on a second click on its button`, async () => {
        await fresh();
        const opener = await driver().executeScript('return [...document.querySelectorAll("button")].find((b) => b.title.startsWith(arguments[0])) ?? null;', title);
        assert.ok(opener, `no button titled "${title}…"`);
        await opener.click();
        await driver().wait(() => driver().executeScript(MENU), 10_000).catch(() => assert.fail(`no menu opened from "${title}"`));
        await opener.click();
        await driver().sleep(500);
        assert.equal(await driver().executeScript(MENU), null, `a second click on "${title}" left a menu open`);
      });

      // A click elsewhere in VS Code (here the activity bar: the merge view fills the editor area).
      it(`closes "${title}" on a click outside the webview`, async () => {
        await fresh();
        // A real click on the opener, as a user's: a scripted one leaves the webview without the focus a user's gives it.
        const opener = await driver().executeScript('return [...document.querySelectorAll("button")].find((b) => b.title.startsWith(arguments[0])) ?? null;', title);
        assert.ok(opener, `no button titled "${title}…"`);
        await opener.click();
        await driver().wait(() => driver().executeScript(MENU), 10_000).catch(() => assert.fail(`no menu opened from "${title}"`));
        assert.equal(await driver().executeScript('return document.hasFocus();'), true, 'the control: the webview has the focus before the click outside');
        await clickOutsideWebview('.part.activitybar');
        await switchToWebviewWith('.mg-grid');
        assert.equal(await driver().executeScript('return document.hasFocus();'), false, 'the control: the click left the focus in the webview');
        await driver().wait(async () => (await driver().executeScript(MENU)) === null, 5_000)
          .catch(() => assert.fail(`"${title}" stayed open after a click outside the webview`));
      });

      // DESIGN §7.4: Escape gives the focus back to the button that opened the menu.
      it(`gives the focus back to "${title}" on Escape`, async () => {
        await fresh();
        await click(title);
        assert.ok(await driver().executeScript(MENU), `no menu opened from "${title}"`);
        await driver().actions().sendKeys(Key.ESCAPE).perform();
        const focused = `return document.querySelector('body > [role=menu]') === null && (document.activeElement?.title ?? '').startsWith(${JSON.stringify(title)});`;
        await driver().wait(() => driver().executeScript(focused), 10_000).catch(async () =>
          assert.fail(`the focus is on ${await driver().executeScript("return document.activeElement?.outerHTML.slice(0, 120) ?? 'nothing'")}, not "${title}"`));
      });
    }

    // DESIGN §7.4: the arrows wrap, Home and End jump, as in the Log's menus.
    it('moves the focus inside "More Actions" with the arrows, Home and End', async () => {
      await fresh();
      await click('More Actions');
      const at = `const items = [...document.querySelectorAll('body > [role=menu] button')];
        return { at: items.indexOf(document.activeElement), count: items.length };`;
      const first = await driver().executeScript(at);
      assert.equal(first.at, 0, 'the menu opens with its first item focused');
      assert.ok(first.count >= 3, `More Actions has ${first.count} items`);
      const steps = [[Key.ARROW_DOWN, 1], [Key.END, first.count - 1], [Key.ARROW_DOWN, 0], [Key.ARROW_UP, first.count - 1], [Key.HOME, 0]];
      for (const [key, want] of steps) {
        await driver().actions().sendKeys(key).perform();
        await driver().wait(async () => (await driver().executeScript(at)).at === want, 10_000).catch(async () =>
          assert.fail(`after ${JSON.stringify(key)} the focus is on item ${(await driver().executeScript(at)).at}, not ${want}`));
      }
    });
  });
});
