/**
 * E2E-DIF-058 — the side-by-side view's columns are syntax-coloured as the editor is.
 *
 * @covers REQ-DIF-058
 *
 * A TypeScript file, compared in the fresh window. What is asserted is what a user sees: a span
 * the page painted (`.tm-<id>`) whose computed colour is not the editor text's own, and that the
 * colour changes when the theme does. The control is the line's own colour, read beside it. The
 * three-pane view is asserted the same way, in its plain-DOM rows.
 */

const assert = require('node:assert/strict');
const { selectionInThemes, assertSelection } = require('../support/selection');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { ActivityBar, By, VSBrowser, until } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'side-by-side-colours.ts';
const TIMEOUT = 30_000;

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

const driver = () => VSBrowser.instance.driver;
const evaluate = (script) => driver().executeScript(script);

/** The first painted span in the working column, its colour, and its line's own colour. */
const COLOURS = `
  const column = document.querySelectorAll('#side-by-side .cm-editor')[1];
  const span = column && [...column.querySelectorAll('.cm-line span')].find((each) => /(^| )tm-\\d+( |$)/.test(each.className));
  if (!span) return null;
  return { span: getComputedStyle(span).color, line: getComputedStyle(span.closest('.cm-line')).color, text: span.textContent };`;

describe('E2E-DIF-058 — the side-by-side view is syntax-coloured, and follows the theme', function () {
  this.timeout(180_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), '// a note\nconst x = 1;\n');
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'sideBySide colours: a file');
    writeFileSync(join(SCRATCH, FILE), '// a note\nconst x = 2;\n');
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .cm-editor');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'sideBySide colours: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('paints a span in a colour of its own, and repaints it on a theme change', async () => {
    const before = await driver().wait(async () => evaluate(COLOURS), TIMEOUT, 'no coloured span in the working column');
    assert.notEqual(before.span, before.line, `the span "${before.text}" has the editor's colour: ${JSON.stringify(before)}`);

    await leaveWebview();
    await runCommandByKeyboard('Preferences: Toggle between Light/Dark Themes');
    try {
      await switchToWebviewWith('#side-by-side .cm-editor');
      const after = await driver().wait(async () => {
        const now = await evaluate(COLOURS);
        return now && now.span !== before.span ? now : null;
      }, TIMEOUT, `the span kept ${before.span} after the theme changed`);
      assert.notEqual(after.span, after.line);
    } finally {
      await leaveWebview();
      await runCommandByKeyboard('Preferences: Toggle between Light/Dark Themes');
      await switchToWebviewWith('#side-by-side .cm-editor');
    }
  });

  it('draws a real selection in the theme\'s selection colours, not CodeMirror\'s light default', async () => {
    const seen = await selectionInThemes({
      enter: () => switchToWebviewWith('#side-by-side .cm-editor'),
      editor: { selector: '#side-by-side .cm-editor', index: 1 },
      prefix: 'dif058-selection',
    });
    assertSelection(assert, seen);
  });
});

/**
 * Every painted token on a diff highlight, its own colour (`--tm-<id>`) and the colour drawn,
 * each as a ratio against the highlight as painted: the editor's background, the line's, and a changed
 * character's shape in the layer under the line colour (REQ-DIF-123), composited in the page.
 */
const ON_HIGHLIGHTS = `
  const parse = (text) => {
    const srgb = /color\\(srgb ([\\d.]+) ([\\d.]+) ([\\d.]+)(?: \\/ ([\\d.]+))?\\)/.exec(text);
    if (srgb) return [srgb[1] * 255, srgb[2] * 255, srgb[3] * 255, srgb[4] === undefined ? 1 : Number(srgb[4])];
    const rgb = /rgba?\\(([\\d.]+),? ([\\d.]+),? ([\\d.]+)(?:,? \\/? ?([\\d.]+))?\\)/.exec(text);
    return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])] : null;
  };
  const over = (top, under) => top ? [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) : under;
  const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
  const column = document.querySelectorAll('#side-by-side .cm-editor')[1];
  let behind = over(parse(getComputedStyle(column).backgroundColor), [0, 0, 0, 1]);
  return [...column.querySelectorAll('.cm-line span')].filter((span) => /(^| )tm-\\d+( |$)/.test(span.className)).map((span) => {
    const line = span.closest('.cm-line');
    if (!/(^| )tw-(delete|insert|replace|conflict)( |$)/.test(line.className)) return null;
    let ground = over(parse(getComputedStyle(line).backgroundColor), behind);
    const mark = span.closest('.tw-text-removed, .tw-text-inserted') ?? span.querySelector('.tw-text-removed, .tw-text-inserted');
    if (mark) {
      // REQ-DIF-123: the text colour is a shape in the pane's layer under the line, the line colour over it.
      const kind = mark.className.match(/tw-text-\\w+/)[0];
      const shape = column.querySelector('path.tw-shape.' + kind);
      ground = over(parse(getComputedStyle(line).backgroundColor), over(parse(shape ? getComputedStyle(shape).fill : 'rgba(0, 0, 0, 0)'), behind));
    }
    const id = /tm-(\\d+)/.exec(span.className)[1];
    const own = over(parse(getComputedStyle(span).getPropertyValue('--tm-' + id).trim().replace(/^#(..)(..)(..)(..)?$/, (m, r, g, b, a) => 'rgba(' + [r, g, b].map((h) => parseInt(h, 16)).join(', ') + ', ' + (a ? parseInt(a, 16) / 255 : 1) + ')')), ground);
    const drawn = over(parse(getComputedStyle(mark && span.contains(mark) ? mark : span).color), ground);
    return { text: span.textContent, line: line.className.replace(/cm-line ?/, ''), mark: Boolean(mark), own: ratio(own, ground), drawn: ratio(drawn, ground) };
  }).filter(Boolean);`;

describe('E2E-DIF-058 — a token on a diff highlight reads at 3:1 in every theme kind', function () {
  this.timeout(240_000);
  const CHANGED = 'side-by-side-contrast.ts';
  const SETTINGS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');

  before(async () => {
    writeFileSync(join(SCRATCH, CHANGED), '// the note as it was\nconst kept = "a string";\n// removed note\n');
    git('add', CHANGED);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'sideBySide contrast: a file');
    writeFileSync(join(SCRATCH, CHANGED), '// the note as it is now\nconst kept = "a string";\n// an added note\nconst more = "another";\n');
    await ready();
    await closeEditors();
    await openInEditor(CHANGED, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .cm-editor');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', CHANGED); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'sideBySide contrast: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, CHANGED), { force: true });
  });

  it('moves a token colour under 3:1 on a highlight to 3:1 and leaves one that reads, in Dark+, Light+ and High Contrast', async () => {
    const original = readFileSync(SETTINGS, 'utf8');
    const shots = resolve('.vscode-test', 'screenshots');
    mkdirSync(shots, { recursive: true });
    const seen = {};
    try {
      for (const [label, theme] of [['darkplus', 'Default Dark+'], ['lightplus', 'Default Light+'], ['hc', 'Default High Contrast']]) {
        await leaveWebview();
        writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await driver().sleep(2_500);
        await switchToWebviewWith('#side-by-side .cm-editor');
        const want = theme.replace(/^Default /, '');
        seen[label] = await driver().wait(async () => {
          // High Contrast is named "Dark High Contrast" on the page; its id is the label.
          const [name, id] = await evaluate('return [document.body.dataset.vscodeThemeName, document.body.dataset.vscodeThemeId];');
          const now = await evaluate(ON_HIGHLIGHTS);
          return (name === want || id === theme) && now.length > 0 ? now : null;
        }, TIMEOUT, `no painted token on a highlight in ${theme}`).catch(async (error) => {
          throw new Error(`${error.message}: the page says ${JSON.stringify(await evaluate('return [document.body.dataset.vscodeThemeName, document.body.dataset.vscodeThemeId, document.body.dataset.vscodeThemeKind];'))}, ${JSON.stringify(await evaluate(ON_HIGHLIGHTS))}`);
        });
        await leaveWebview();
        writeFileSync(join(shots, `dif058-contrast-${label}.png`), await driver().takeScreenshot(), 'base64');
        await switchToWebviewWith('#side-by-side .cm-editor');
      }
    } finally {
      await leaveWebview();
      writeFileSync(SETTINGS, original);
      await driver().sleep(1_500);
      await switchToWebviewWith('#side-by-side .cm-editor');
    }
    console.log(`E2E-DIF-058 contrast: ${JSON.stringify(seen)}`);
    // The controls: some token was under 3:1 in its own colour (something to fix), and some read at 3:1 to 4.5:1
    // (something REQ-DIF-123 leaves alone, which the 4.5:1 target moved).
    const all = Object.values(seen).flat();
    assert.ok(all.some((each) => each.own < 3), `no token under 3:1 to begin with: ${JSON.stringify(seen)}`);
    assert.ok(all.some((each) => each.own >= 3 && each.own < 4.5), `no token between 3:1 and 4.5:1: ${JSON.stringify(seen)}`);
    for (const [label, spans] of Object.entries(seen)) {
      for (const span of spans) {
        assert.ok(span.drawn >= 2.95, `${label}: "${span.text}" on ${span.line} draws at ${span.drawn}:1: ${JSON.stringify(span)}`);
        if (span.own >= 3) assert.ok(Math.abs(span.drawn - span.own) < 0.01, `${label}: "${span.text}" on ${span.line} reads at ${span.own}:1 but is moved to ${span.drawn}:1`);
      }
    }
  });
});

describe('E2E-DIF-058 — the three-pane view is syntax-coloured too', function () {
  this.timeout(180_000);
  const THREE = 'three-colours.ts';

  before(async () => {
    writeFileSync(join(SCRATCH, THREE), '// head\nconst x = 1;\n');
    git('add', THREE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'three colours: a file');
    writeFileSync(join(SCRATCH, THREE), '// staged\nconst x = 2;\n');
    git('add', THREE);
    writeFileSync(join(SCRATCH, THREE), '// local\nconst x = 3;\n');
    await ready();
    await closeEditors();
    await fromChangesRow(THREE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
    await driver().wait(until.elementLocated(By.css(`.tabs-container .tab[aria-label^="Three versions of ${THREE}"]`)), TIMEOUT,
      'the comparison\'s tab');
    await switchToWebviewWith('#three-way .tw-grid');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('reset', '-q', '--', THREE); } catch { /* not staged */ }
    try { git('rm', '-q', '--cached', '--', THREE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'three colours: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, THREE), { force: true });
  });

  it('paints each pane\'s comment in a colour of its own', async () => {
    const seen = await driver().wait(async () => {
      const panes = await evaluate(`return [...document.querySelectorAll('#three-way .tw-pane')].map((pane) => {
        const span = [...pane.querySelectorAll('.tw-text span')].find((each) => /(^| )tm-\\d+( |$)/.test(each.className));
        return span ? { span: getComputedStyle(span).color, line: getComputedStyle(span.closest('.tw-text')).color, text: span.textContent } : null;
      });`);
      return panes.length === 3 && panes.every(Boolean) ? panes : null;
    }, TIMEOUT, 'not every pane has a coloured span');
    for (const pane of seen) assert.notEqual(pane.span, pane.line, `"${pane.text}" has the text's own colour: ${JSON.stringify(seen)}`);
  });
});

/** @covers REQ-CNF-044 */
describe('E2E-CNF-044 — every merge column is syntax-coloured, and follows the theme', function () {
  this.timeout(180_000);
  const MERGED = 'merge-colours.ts';
  const BRANCH = 'merge-colours-other';
  const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
    'commit', '-q', '--no-gpg-sign', '-am', message);

  before(async () => {
    writeFileSync(join(SCRATCH, MERGED), '// a note\nconst x = 0;\n');
    git('add', MERGED);
    commit('merge colours: base');
    git('checkout', '-q', '-B', BRANCH);
    writeFileSync(join(SCRATCH, MERGED), '// a note\nconst x = 2;\n');
    commit('merge colours: theirs');
    git('checkout', '-q', '-');
    writeFileSync(join(SCRATCH, MERGED), '// a note\nconst x = 1;\n');
    commit('merge colours: ours');
    try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
    assert.match(readFileSync(join(SCRATCH, MERGED), 'utf8'), /<<<<<<</, 'the control: the file is conflicted');
    await ready();
    await closeEditors();
    await openInEditor(MERGED, TIMEOUT);
    const resolve = By.xpath("//*[normalize-space(text())='Resolve in Merge Editor']");
    await driver().wait(async () => (await driver().findElements(resolve)).length > 0, TIMEOUT,
      'the built-in Git extension to offer Resolve in Merge Editor');
    // Found and clicked in one pass, again if VS Code re-rendered the button in between: a
    // click on the element found a moment earlier can fail as stale.
    await driver().wait(() => driver().findElement(resolve).then((button) => button.click()).then(() => true, () => false), TIMEOUT,
      'Resolve in Merge Editor to take a click');
    await switchToWebviewWith('.mg-grid .side-by-side-column[role=region] .cm-editor');
  });

  after(async () => {
    await leaveWebview();
    // Closing the merge view unsaved asks REQ-CNF-017's question; Exit is the answer here.
    await closeEditors().catch(() => undefined);
    try { git('merge', '--abort'); } catch { /* none */ }
    try { git('branch', '-D', BRANCH); } catch { /* none */ }
    rmSync(join(SCRATCH, MERGED), { force: true });
    try { git('rm', '-q', '--cached', '--', MERGED); commit('merge colours: done'); } catch { /* nothing */ }
  });

  /** Per pane, in screen order, its first painted span's colour and its line's own colour. */
  const PANES = `return [...document.querySelectorAll('.mg-grid .side-by-side-column[role=region]:not(.mg-hidden)')].map((pane) => {
    const span = [...pane.querySelectorAll('.cm-line span')].find((each) => /(^| )tm-\\d+( |$)/.test(each.className));
    return { pane: pane.getAttribute('aria-label'),
      span: span ? getComputedStyle(span).color : null, line: span ? getComputedStyle(span.closest('.cm-line')).color : null };
  });`;

  it('paints both sides and the merged text, each in colours of their own, and repaints them with the theme', async () => {
    const coloured = (panes) => panes.length === 3 && panes.every((pane) => pane.span !== null && pane.span !== pane.line);
    const before = await driver().wait(async () => { const now = await evaluate(PANES); return coloured(now) ? now : null; },
      TIMEOUT, 'not every merge column has a coloured span');

    await leaveWebview();
    await runCommandByKeyboard('Preferences: Toggle between Light/Dark Themes');
    try {
      await switchToWebviewWith('.mg-grid .side-by-side-column[role=region] .cm-editor');
      await driver().wait(async () => {
        const now = await evaluate(PANES);
        return coloured(now) && now.every((pane, index) => pane.span !== before[index].span);
      }, TIMEOUT, `the merge columns kept their colours after the theme changed: ${JSON.stringify(before)}`);
    } finally {
      await leaveWebview();
      await runCommandByKeyboard('Preferences: Toggle between Light/Dark Themes');
      await switchToWebviewWith('.mg-grid .side-by-side-column[role=region] .cm-editor');
    }
  });
});
