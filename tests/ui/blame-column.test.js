/**
 * E2E-BLM-021 — a run's later lines are one continuous band in the column, with no text.
 *
 * @covers REQ-BLM-021
 *
 * The column has no grey rules between lines: one uniform colour per run, the lines continuous. A file whose
 * first 40 lines came from one commit and the rest from a second is annotated in the column.
 * The column's text is a `before` attachment, which is a CSS `::before`, so each rendered
 * line's pseudo-element is read through `getComputedStyle`: its text, its background and its
 * height against the line's. Line 1 carries the annotation; every later line of the run has
 * no text but padding, the same background as line 1, and a box as tall as the line, so the
 * rows touch. A screenshot is saved for the eye.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor } = require('./support/chrome');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const FILE = 'blame-band.txt';
const TIMEOUT = 30_000;
const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commit = (name, message) => git('-c', `user.name=${name}`, '-c', `user.email=${name.toLowerCase()}@example.invalid`,
  'commit', '-q', '--no-gpg-sign', '-m', message);
const driver = () => VSBrowser.instance.driver;

/** Each rendered line of the editor, top to bottom: its column text, background and heights. */
const READ = `
  const lines = [...document.querySelectorAll('.editor-instance .view-lines .view-line')]
    .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top));
  return lines.map((line) => {
    const host = [...line.querySelectorAll('span')].find((span) => {
      const content = getComputedStyle(span, '::before').content;
      return content && content !== 'none' && content !== 'normal';
    });
    const before = host ? getComputedStyle(host, '::before') : null;
    return {
      code: line.textContent.replace(/\\u00a0/g, ' ').trim(),
      text: before ? before.content : null,
      background: before ? before.backgroundColor : null,
      height: before ? before.height : null,
      line: line.getBoundingClientRect().height,
    };
  });`;

describe('E2E-BLM-021 — a run is one band, with no text after its first line', function () {
  this.timeout(180_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), Array.from({ length: 40 }, (_, i) => `first ${i + 1}`).join('\n') + '\n');
    git('add', FILE);
    commit('Alice', 'band: forty lines');
    writeFileSync(join(SCRATCH, FILE), Array.from({ length: 40 }, (_, i) => `first ${i + 1}`).join('\n') + '\nsecond 41\nsecond 42\n');
    git('add', FILE);
    commit('Bob', 'band: two more');
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Blame');
  });

  after(async () => {
    await closeEditors();
    rmSync(join(SCRATCH, FILE), { force: true });
    try { git('rm', '-q', '--cached', '--', FILE); commit('Tests', 'band: done'); } catch { /* nothing */ }
  });

  it("draws line 1's annotation, then the run's lines as one band with no text", async () => {
    let rows = [];
    await driver().wait(async () => {
      rows = await driver().executeScript(READ);
      return rows.length > 5 && rows.every((row) => row.text !== null);
    }, TIMEOUT, 'the annotation column on every rendered line').catch((error) => {
      throw new Error(`${error.message}; rows: ${JSON.stringify(rows.slice(0, 4))}`);
    });
    const shots = join(__dirname, '..', '..', '.vscode-test', 'screenshots');
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, 'E2E-BLM-021-band.png'), await driver().takeScreenshot(), 'base64');

    const run = rows.filter((row) => /^first \d+$/.test(row.code));
    assert.ok(run.length > 5, `several lines of the first run are on screen: ${JSON.stringify(rows.slice(0, 3))}`);
    assert.match(run[0].text, /Alice/, 'line 1 carries the annotation');
    // A band that cannot be seen is not one: the editor's dark theme draws the widget
    // background the column used to have one shade off its own, which is what the first
    // version of this fix shipped (screenshot E2E-BLM-021-band.png, no band visible).
    const editor = await driver().executeScript(
      "return getComputedStyle(document.querySelector('.editor-instance .monaco-editor-background')).backgroundColor;");
    assert.notEqual(run[0].background, editor, `the band shows against the editor (${run[0].background} on ${editor})`);
    assert.notEqual(run[0].background, 'rgba(0, 0, 0, 0)', 'the band has a colour');
    for (const [index, row] of run.slice(1).entries()) {
      // The pseudo-element's content is a quoted CSS string: padding only, no glyph.
      const shown = row.text.replace(/^"|"$/g, '').replace(/[\s\u00a0]|\\a0 ?/g, '');
      assert.equal(shown, '', `line ${index + 2} has no text in the column: ${JSON.stringify(row.text)}`);
      assert.equal(row.background, run[0].background, `line ${index + 2} is the run's one colour`);
      assert.equal(row.height, `${run[0].line}px`, `line ${index + 2}'s band is as tall as the line, so the rows touch`);
    }
  });
});

/**
 * E2E-BLM-010 — Blame Revision opens the revision beside, in its own tint and header.
 *
 * @covers REQ-BLM-010
 *
 * As the reference implementation does it: the command opens the file at the line's revision in a
 * read-only tab beside the editor, annotated as of it, and the editor keeps its own annotation.
 * Read on screen: two editors, each with its annotation column; the revision's column has a
 * background of its own (the revision tint), different from the working tree's; and each editor
 * carries its header as a CodeLens line — "Working tree" and "Blame as of <hash> · <date>".
 */
describe('E2E-BLM-010 — Blame Revision opens a tinted, headed tab beside the editor', function () {
  this.timeout(180_000);
  const REVISED = 'blame-revision.txt';

  before(async () => {
    writeFileSync(join(SCRATCH, REVISED), 'one\ntwo\n');
    git('add', REVISED);
    commit('Alice', 'revision: two lines');
    await ready();
    await closeEditors();
    await openInEditor(REVISED, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Blame');
  });

  after(async () => {
    await closeEditors();
    rmSync(join(SCRATCH, REVISED), { force: true });
    try { git('rm', '-q', '--cached', '--', REVISED); commit('Tests', 'revision: done'); } catch { /* nothing */ }
  });

  it('shows the revision beside the editor, in a tint of its own, both headed', async () => {
    const hash = git('rev-parse', '--short=8', 'HEAD').trim();
    await driver().wait(async () => (await driver().findElements(By.css('.editor-instance .codelens-decoration'))).length > 0,
      TIMEOUT, 'the working tree header');
    await runCommandByKeyboard('GongJuBao: Blame Revision');
    const tab = By.css(`.tabs-container .tab[aria-label^="${REVISED} @ ${hash}"]`);
    await driver().wait(async () => (await driver().findElements(tab)).length > 0, TIMEOUT,
      `a tab "${REVISED} @ ${hash}"`);
    let seen = [];
    await driver().wait(async () => {
      seen = await driver().executeScript(`
        return [...document.querySelectorAll('.editor-instance')].map((editor) => {
          const line = editor.querySelector('.view-lines .view-line');
          const host = line && [...line.querySelectorAll('span')].find((span) => {
            const content = getComputedStyle(span, '::before').content;
            return content && content !== 'none' && content !== 'normal';
          });
          return {
            header: [...editor.querySelectorAll('.codelens-decoration')].map((lens) => lens.textContent.trim()).join(' '),
            background: host ? getComputedStyle(host, '::before').backgroundColor : null,
          };
        });`);
      return seen.length === 2 && seen.every((each) => each.background && each.header);
    }, TIMEOUT, 'two annotated editors with headers').catch((error) => {
      throw new Error(`${error.message}; editors: ${JSON.stringify(seen)}`);
    });
    const working = seen.find((each) => each.header.startsWith('Working tree'));
    const revision = seen.find((each) => each.header.startsWith(`Blame as of ${hash}`));
    assert.ok(working && revision, `a "Working tree" and a "Blame as of ${hash}" header: ${JSON.stringify(seen)}`);
    assert.notEqual(revision.background, working.background, 'the revision column has a tint of its own');
    const shots = join(__dirname, '..', '..', '.vscode-test', 'screenshots');
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, 'E2E-BLM-010-revision.png'), await driver().takeScreenshot(), 'base64');
  });
});

/**
 * E2E-BLM-020 — the line-number menu offers *GongJuBao: Blame* and *GongJuBao: Hide Blame*.
 *
 * @covers REQ-BLM-020
 *
 * Other extensions' entries sit in this menu beside ours, so ours names itself there; the palette
 * and every menu of our own say *Blame*. A right-click on line 1's number opens the menu
 * VS Code draws (in a shadow root on this workbench, a `.context-view` on older ones), and its
 * labels are read as the user sees them.
 */
describe('E2E-BLM-020 — the line-number menu names GongJuBao: Blame and GongJuBao: Hide Blame', function () {
  this.timeout(120_000);
  const NUMBERED = 'blame-menu.txt';

  /** Every label of the context menu that is open, wherever the workbench drew it. */
  const MENU = `
    const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
    return roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-label')])
      .map((label) => (label.getAttribute('aria-label') ?? label.textContent ?? '').trim()).filter(Boolean);`;

  before(async () => {
    writeFileSync(join(SCRATCH, NUMBERED), 'one\ntwo\n');
    git('add', NUMBERED);
    commit('Alice', 'menu: two lines');
    await ready();
    await closeEditors();
    await openInEditor(NUMBERED, TIMEOUT);
  });

  after(async () => {
    await driver().actions().sendKeys(Key.ESCAPE).perform().catch(() => undefined);
    await closeEditors();
    rmSync(join(SCRATCH, NUMBERED), { force: true });
    try { git('rm', '-q', '--cached', '--', NUMBERED); commit('Tests', 'menu: done'); } catch { /* nothing */ }
  });

  /** Right-click line 1's number until the menu holds `wanted`; its labels, and the menu closed again. */
  const lineNumberMenu = async (wanted) => {
    let labels = [];
    await driver().wait(async () => {
      const number = await driver().findElement(By.css('.editor-instance .margin-view-overlays .line-numbers'));
      await driver().actions().contextClick(number).perform();
      labels = await driver().executeScript(MENU);
      if (labels.includes(wanted)) return true;
      // Another menu, or the toggle not yet in the state asked for: closed, and asked again.
      if (labels.length > 0) await driver().actions().sendKeys(Key.ESCAPE).perform();
      return false;
    }, TIMEOUT).catch(() => undefined);
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    return labels;
  };

  it('reads GongJuBao: Blame while blame is off, and no bare Blame', async () => {
    const labels = await lineNumberMenu('GongJuBao: Blame');
    assert.ok(labels.includes('GongJuBao: Blame'), `the line-number menu held: ${labels.join(', ')}`);
    assert.equal(labels.includes('Blame'), false, `a bare Blame beside it: ${labels.join(', ')}`);
  });

  it('reads GongJuBao: Hide Blame while blame is on, and no bare Hide Blame', async () => {
    await runCommandByKeyboard('GongJuBao: Blame');
    try {
      const labels = await lineNumberMenu('GongJuBao: Hide Blame');
      assert.ok(labels.includes('GongJuBao: Hide Blame'), `the line-number menu held: ${labels.join(', ')}`);
      assert.equal(labels.includes('Hide Blame'), false, `a bare Hide Blame beside it: ${labels.join(', ')}`);
    } finally {
      await runCommandByKeyboard('GongJuBao: Hide Blame');
    }
  });
});

/**
 * E2E-BLM-002 — the column starts and ends at one x on every line, and an empty line's indent guides
 * stay right of it.
 *
 * @covers REQ-BLM-002
 *
 * In a YAML file indented with tabs, the indent guides of the block's empty lines must not be drawn
 * inside the blame column. VS Code places a guide on an empty line from column 1's measured left. With only
 * the `before` attachment on that line, column 1 has no part to measure, so the guide falls to 0. Read on
 * screen: each rendered line's annotation box (the span carrying the `::before`), and the `.core-guide`
 * elements on the overlay row at the same top. Every guide must be at or right of its line's annotation.
 */
describe('E2E-BLM-002 — one column for every line, and no indent guide inside it', function () {
  this.timeout(180_000);
  const INDENTED = 'blame-tabs.yml';
  const READ_GUIDES = `
    const editor = document.querySelector('.editor-instance');
    const overlays = [...editor.querySelectorAll('.view-overlays > div')];
    return [...editor.querySelectorAll('.view-lines .view-line')].map((line) => {
      const host = [...line.querySelectorAll('span')].find((span) => {
        const content = getComputedStyle(span, '::before').content;
        return content && content !== 'none' && content !== 'normal';
      });
      const box = host ? host.getBoundingClientRect() : null;
      const top = parseFloat(line.style.top);
      const overlay = overlays.find((row) => parseFloat(row.style.top) === top);
      return {
        top,
        code: line.textContent.replace(/[\\u00a0\\u200b]/g, '').trim(),
        left: box ? box.left : null,
        right: box ? box.right : null,
        guides: overlay ? [...overlay.querySelectorAll('.core-guide')].map((guide) => guide.getBoundingClientRect().left) : [],
      };
    }).sort((a, b) => a.top - b.top);`;

  before(async () => {
    // Two levels of tab indent with empty lines inside the block: the empty lines carry guides.
    writeFileSync(join(SCRATCH, INDENTED), 'root:\n\tchild:\n\t\tleaf: 1\n\n\t\tleaf: 2\n\t\tleaf: 3\n\n\t\tleaf: 4\n\tother: 5\n');
    git('add', INDENTED);
    commit('Alice', 'tabs: an indented block with empty lines');
    await ready();
    await closeEditors();
    await openInEditor(INDENTED, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Blame');
  });

  after(async () => {
    await closeEditors();
    rmSync(join(SCRATCH, INDENTED), { force: true });
    try { git('rm', '-q', '--cached', '--', INDENTED); commit('Tests', 'tabs: done'); } catch { /* nothing */ }
  });

  it('draws every line\'s annotation at one x, and every indent guide right of it', async () => {
    let rows = [];
    await driver().wait(async () => {
      rows = await driver().executeScript(READ_GUIDES);
      // The file's nine lines; the empty tenth after its final newline is not blamed and has no annotation.
      return rows.length >= 9 && rows.slice(0, 9).every((row) => row.right !== null) && rows.some((row) => row.code === '' && row.guides.length > 0);
    }, TIMEOUT, 'the annotation on every line and the guides on an empty one').catch((error) => {
      throw new Error(`${error.message}; rows: ${JSON.stringify(rows)}`);
    });
    const shots = join(__dirname, '..', '..', '.vscode-test', 'screenshots');
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, 'E2E-BLM-002-guides.png'), await driver().takeScreenshot(), 'base64');

    const lines = rows.slice(0, 9);
    for (const [index, row] of lines.entries()) {
      assert.ok(Math.abs(row.left - lines[0].left) < 0.5 && Math.abs(row.right - lines[0].right) < 0.5,
        `line ${index + 1}'s annotation spans ${row.left}–${row.right}, line 1's ${lines[0].left}–${lines[0].right}`);
      for (const guide of row.guides) {
        assert.ok(guide >= row.right - 0.5, `line ${index + 1} (${JSON.stringify(row.code)}) has an indent guide at ${guide}, inside the column ending at ${row.right}`);
      }
    }
    // The control: the empty lines (4 and 7) do have guides, so the loop above read them.
    assert.ok(lines[3].code === '' && lines[3].guides.length > 0, `line 4 is empty and has guides: ${JSON.stringify(lines[3])}`);
  });
});
