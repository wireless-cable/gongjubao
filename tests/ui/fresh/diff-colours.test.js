/**
 * E2E-DIF-105 — removed red, added green, a changed line in its side's colour, from the theme, in a rendered window.
 *
 * @covers REQ-DIF-105, REQ-DIF-100, REQ-DIF-123
 *
 * UT-DIF-105 holds which kind each block and insertion line gets. What only a rendered window
 * answers: that the two-column diff paints each kind in the theme's own colours, and that a new
 * theme repaints them without a reload. The acceptance names Dark Modern's values, so the suite
 * sets Dark Modern, then Light Modern and Dark High Contrast; the test window's own default
 * (Dark 2026) is put back afterwards. Every colour is also compared with a probe painted from the
 * same theme variable, which must be set, so a theme the suite did not name is checked the same way.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { skipBecause, ready, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, compareWithStaged } = require('../support/chrome');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'diff-colours.txt';
const TIMEOUT = 30_000;
// One removed line (2), one changed line (port), one added line (new 6).
const OLD = 'keep 1\ngone 2\nkeep 3\nport = 8080;\nkeep 5\n';
const NEW = 'keep 1\nkeep 3\nport = 9090;\nkeep 5\nnew 6\n';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);
const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');

/**
 * What the page paints, each next to what the theme says. `probe` paints a throwaway element from a
 * CSS value and reads back the computed colour; an unset variable comes back as `unset`.
 */
const PAINTED = `
  const root = getComputedStyle(document.documentElement);
  const probe = (value, property = 'backgroundColor') => {
    const p = document.createElement('div');
    p.style[property] = value;
    document.body.append(p);
    const out = getComputedStyle(p)[property];
    p.remove();
    return out;
  };
  const colour = (variable) => root.getPropertyValue(variable).trim() === '' ? 'unset' : probe('var(' + variable + ')', 'color');
  const line = (column, text) => [...document.querySelectorAll('#side-by-side .cm-content')[column].querySelectorAll('.cm-line')].find((l) => l.textContent === text);
  const paint = (element) => element ? { background: getComputedStyle(element).backgroundColor, shadow: getComputedStyle(element).boxShadow } : null;
  const bands = [...document.querySelectorAll('#side-by-side .tw-link path')].map((p) => ({ kind: [...p.classList].find((c) => /^tw-(delete|insert|replace)$/.test(c)),
    current: p.classList.contains('tw-current'), fill: getComputedStyle(p).fill, stroke: getComputedStyle(p).stroke }));
  const word = (column) => {
    const mark = line(column, column === 0 ? 'port = 8080;' : 'port = 9090;')?.querySelector('.tw-text-removed, .tw-text-inserted');
    return mark ? { text: mark.textContent, background: getComputedStyle(mark).backgroundColor } : null;
  };
  return {
    theme: document.body.className.match(/vscode-(dark|light|high-contrast(-light)?)/)?.[0],
    removed: paint(line(0, 'gone 2')),
    changed: [paint(line(0, 'port = 8080;')), paint(line(1, 'port = 9090;'))],
    added: paint(line(1, 'new 6')),
    // The insertion lines: where the right lacks "gone 2" (above "keep 3") and the left lacks "new 6"
    // (above the left's last, empty line: the file ends in a newline).
    gaps: [paint(line(1, 'keep 3')), paint(document.querySelectorAll('#side-by-side .cm-content')[0].lastElementChild)],
    bands,
    words: [word(0), word(1)],
    map: [...document.querySelectorAll('#side-by-side .cmap-mark')].map((m) => m.className.replace('cmap-mark ', '') + ' ' + getComputedStyle(m).backgroundColor),
    want: {
      removedLine: probe('var(--vscode-diffEditor-removedLineBackground, var(--vscode-diffEditor-removedTextBackground, transparent))'),
      addedLine: probe('var(--vscode-diffEditor-insertedLineBackground, var(--vscode-diffEditor-insertedTextBackground, transparent))'),
      removedText: probe('var(--vscode-diffEditor-removedTextBackground, transparent)'),
      addedText: probe('var(--vscode-diffEditor-insertedTextBackground, transparent)'),
      removedBar: colour('--vscode-editorGutter-deletedBackground'),
      // The frame colour, as side-by-side.css picks it.
      current: colour('--vscode-contrastActiveBorder') !== 'unset' ? colour('--vscode-contrastActiveBorder') : colour('--vscode-focusBorder'),
      addedBar: colour('--vscode-editorGutter-addedBackground'),
      changedBar: colour('--vscode-editorGutter-modifiedBackground'),
      // The ruler's colour at full opacity, computed as the page computes the marks' own.
      removedMap: colour('--vscode-editorOverviewRuler-deletedForeground') === 'unset' ? 'unset'
        : probe('rgb(from var(--vscode-editorOverviewRuler-deletedForeground) r g b / 1)'),
    },
  };`;
const painted = () => evaluate(PAINTED);

/** A 3 px bar at the line's left edge, in `colour`. */
const bar = (paint, colour) => paint !== null && paint.shadow.includes(`${colour} 3px 0px 0px 0px inset`);
/** An insertion line along the top (`1px`) or the bottom (`-1px`) edge, in `colour`. */
const gap = (paint, colour, edge) => paint !== null && paint.shadow.includes(`${colour} 0px ${edge} 0px 0px inset`);

async function theme(name) {
  await leaveWebview();
  const current = JSON.parse(readFileSync(settings, 'utf8'));
  if (name === undefined) delete current['workbench.colorTheme'];
  else current['workbench.colorTheme'] = name;
  writeFileSync(settings, JSON.stringify(current, null, 2));
  await driver().sleep(2500);
  await switchToWebviewWith('#side-by-side .cm-editor');
}

/** The checks every theme passes: each kind in its own variables, none borrowed from another kind. */
function byKind(seen) {
  const { want } = seen;
  assert.ok(want.removedBar !== 'unset' && want.addedBar !== 'unset' && want.changedBar !== 'unset', `the gutter colours are set: ${JSON.stringify(want)}`);
  assert.equal(seen.removed?.background, want.removedLine, 'a removed line: the removed line background');
  assert.ok(bar(seen.removed, want.removedBar), `a removed line: the deleted gutter bar: ${seen.removed?.shadow}`);
  assert.deepEqual(seen.changed.map((p) => p?.background), [want.removedLine, want.addedLine], 'a changed line: its side\'s line colour, as VS Code\'s diff (REQ-DIF-123)');
  assert.ok(seen.changed.every((p) => bar(p, want.changedBar)), `a changed line: the modified gutter bar: ${JSON.stringify(seen.changed)}`);
  assert.equal(seen.added?.background, want.addedLine, 'an added line: the inserted line background');
  assert.ok(bar(seen.added, want.addedBar), `an added line: the added gutter bar: ${seen.added?.shadow}`);
  assert.ok(gap(seen.gaps[0], want.removedBar, '1px'), `the right's insertion line for the removed line, in the deleted colour: ${seen.gaps[0]?.shadow}`);
  assert.ok(gap(seen.gaps[1], want.addedBar, '1px'), `the left's insertion line for the added line, in the added colour: ${seen.gaps[1]?.shadow}`);
  // The current change's band takes the frame colour (REQ-DIF-128); every other band its kind's (REQ-DIF-105).
  const kinds = { 'tw-delete': want.removedBar, 'tw-insert': want.addedBar, 'tw-replace': want.changedBar };
  assert.deepEqual(seen.bands.map((b) => b.kind).sort(), ['tw-delete', 'tw-insert', 'tw-replace'], `a band of each kind: ${JSON.stringify(seen.bands)}`);
  assert.equal(seen.bands.filter((b) => b.current).length, 1, `one current band: ${JSON.stringify(seen.bands)}`);
  assert.deepEqual(seen.bands.map((b) => b.stroke), seen.bands.map((b) => (b.current ? want.current : kinds[b.kind])),
    `each band outlined in its kind's colour, the current one in the frame colour: ${JSON.stringify(seen.bands)} ${JSON.stringify(want)}`);
  assert.ok(seen.map.some((m) => m.startsWith('cmap-delete') && (want.removedMap === 'unset' || m.endsWith(want.removedMap))), `a removed mark on the change map: ${JSON.stringify(seen.map)}`);
}

describe('E2E-DIF-105 — colours by kind, from the theme', function () {
  this.timeout(240_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), OLD);
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'diff colours: a file to compare');
    writeFileSync(join(SCRATCH, FILE), NEW);
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await compareWithStaged(FILE);
    await switchToWebviewWith('#side-by-side .cm-editor');
  });

  after(async () => {
    await theme(undefined);
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'diff colours: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('paints Dark Modern\'s values: removed red, added green, a changed line in its side\'s colour, each with its bar', async () => {
    await theme('Default Dark Modern');
    const seen = await painted();
    byKind(seen);
    // The acceptance's literal values.
    assert.deepEqual([seen.removed?.background, seen.want.removedBar, seen.want.changedBar, seen.want.addedBar],
      ['rgba(255, 0, 0, 0.2)', 'rgb(248, 81, 73)', 'rgb(0, 120, 212)', 'rgb(46, 160, 67)']);
  });

  it('repaints every kind in Light Modern and in Dark High Contrast, without a reload', async () => {
    const dark = await painted();
    await theme('Default Light Modern');
    const light = await painted();
    byKind(light);
    assert.notEqual(light.want.changedBar, dark.want.changedBar, 'the modified colour followed the theme');
    await theme('Default High Contrast');
    const contrast = await painted();
    byKind(contrast);
    // High contrast sets no diff backgrounds: the bars carry the kind.
    assert.deepEqual([contrast.removed?.background, contrast.added?.background], ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
  });

  it('marks the changed characters in the theme\'s text colour over the line\'s, as VS Code\'s diff (REQ-DIF-100, REQ-DIF-123)', async () => {
    for (const name of ['Default Dark Modern', 'Default Light Modern', undefined]) {
      await theme(name);
      const seen = await evaluate(`${PAINTED.replace(/return \{[\s\S]*$/, '')}
        return [0, 1].map((column) => {
          const mark = line(column, column === 0 ? 'port = 8080;' : 'port = 9090;')?.querySelector('.tw-text-removed, .tw-text-inserted');
          if (!mark) return null;
          const style = getComputedStyle(mark);
          const kind = mark.className.match(/tw-text-\\w+/)[0];
          // REQ-DIF-123: the mark paints nothing itself; a shape in its pane's layer has its colour.
          const shape = mark.closest('.cm-editor').querySelector('path.tw-shape.' + kind);
          return { text: mark.textContent, kind, colour: style.backgroundColor, image: style.backgroundImage,
            shape: shape ? getComputedStyle(shape).fill : 'none' };
        });`);
      const want = (await painted()).want;
      assert.deepEqual(seen.map((s) => s && [s.text, s.kind]), [['808', 'tw-text-removed'], ['909', 'tw-text-inserted']], `the changed characters, as marks: ${JSON.stringify(seen)}`);
      // Only the text colour, over the line: no colour of its own under it (before: the gutter colour at 50 %).
      assert.deepEqual(seen.map((s) => [s.colour, s.image, s.shape]), [['rgba(0, 0, 0, 0)', 'none', want.removedText], ['rgba(0, 0, 0, 0)', 'none', want.addedText]],
        `${name ?? 'the default theme'}: the marks in the theme's text colours: ${JSON.stringify(seen)}`);
    }
  });

  it('screenshots the diff in five themes (when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(shots, { recursive: true });
    for (const [label, name] of [['dark-2026', undefined], ['light-2026', 'Light 2026'], ['dark-modern', 'Default Dark Modern'],
      ['light-modern', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
      await theme(name);
      await leaveWebview();
      writeFileSync(join(shots, `E2E-DIF-105-${label}.png`), await driver().takeScreenshot(), 'base64');
      await switchToWebviewWith('#side-by-side .cm-editor');
    }
  });
});
