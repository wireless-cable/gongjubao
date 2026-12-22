/**
 * E2E-DIF-128 — the current change is marked, in a rendered window.
 *
 * @covers REQ-DIF-128, REQ-A11Y-001
 *
 * UT-DIF-128 holds the words and IT-DIF-128 the host. What only a rendered window answers: the frame round the current
 * change in both columns with the gutter, the band between them outlined in the frame's colour, the bold line numbers,
 * the tag on the frame's top edge in the read-only column and what it says as Ctrl+Space and Space change the state,
 * the toolbar status and what a screen reader hears, no tag where Space types or in a narrow column, half strength
 * without the focus, and the colours in dark, light and high contrast. The file: three changes, the second a line
 * that became two, the third a removed line.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { withTheme } = require('../support/blame-columns');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'current-change.txt';
const TIMEOUT = 30_000;
const HEAD = 'import a;\n\nfunction total(items) {\n  let sum = 0;\n  for (const it of items) {\n    sum += it.price;\n  }\n'
  + '  console.log(sum);\n  return sum;\n}\n';
const WORK = 'import a;\n\nfunction total(items) {\n  let sum = 0n;\n  for (const it of items) {\n    sum += price(it);\n'
  + '    seen.add(it.id);\n  }\n  return sum;\n}\n';
const THEMES = [['dark', 'Default Dark Modern', 'vscode-dark'], ['light', 'Default Light Modern', 'vscode-light'],
  ['hc', 'Default High Contrast', 'vscode-high-contrast']];

const git = (...args) =>
  execFileSync('git', args, { cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);
const press = (...keys) => driver().actions().sendKeys(...keys).perform();
const alt = (key) => driver().actions().keyDown(Key.ALT).sendKeys(key).keyUp(Key.ALT).perform();
const ctrlSpace = () => driver().actions().keyDown(Key.CONTROL).sendKeys(Key.SPACE).keyUp(Key.CONTROL).perform();

/**
 * The marker as drawn. Each colour is compared with a probe painted from the theme's variable, and a variable that is
 * not set says so, or the probe proves nothing.
 */
const MARKER = `
  const probe = (property, variable) => {
    const p = document.createElement('div');
    p.style[property] = 'var(' + variable + ')';
    document.body.append(p);
    const value = getComputedStyle(p)[property];
    p.remove();
    return getComputedStyle(document.documentElement).getPropertyValue(variable.split(',')[0]).trim() === '' ? 'unset ' + variable : value;
  };
  const editors = [...document.querySelectorAll('#side-by-side .cm-editor')];
  const column = (index) => {
    const editor = editors[index];
    const box = editor.getBoundingClientRect();
    const lines = [...editor.querySelectorAll('.cm-line')];
    const frames = [...editor.querySelectorAll('.side-by-side-current-frame')].map((frame) => {
      const r = frame.getBoundingClientRect();
      const s = getComputedStyle(frame);
      // The lines the frame holds: those whose box is inside it.
      const inside = lines.filter((line) => { const l = line.getBoundingClientRect(); return l.top >= r.top - 1 && l.bottom <= r.bottom + 1 && l.height > 0; });
      return {
        empty: frame.classList.contains('side-by-side-current-empty'),
        lines: r.height === 0 ? [] : inside.map((line) => line.textContent),
        fits: inside.length === 0 || (Math.abs(inside[0].getBoundingClientRect().top - r.top) <= 1 && Math.abs(inside.at(-1).getBoundingClientRect().bottom - r.bottom) <= 1),
        gutter: Math.abs(r.left - box.left) <= 1 && r.left <= editor.querySelector('.cm-gutters').getBoundingClientRect().left + 1,
        width: s.borderTopWidth, style: s.borderTopStyle, colour: s.borderTopColor, radius: s.borderTopLeftRadius,
      };
    });
    const tags = [...editor.querySelectorAll('.side-by-side-current-tag')].map((tag) => {
      const r = tag.getBoundingClientRect();
      const s = getComputedStyle(tag);
      const frame = editor.querySelector('.side-by-side-current-frame').getBoundingClientRect();
      const glyph = tag.querySelector('.side-by-side-current-glyph');
      return {
        text: [...tag.children].map((child) => child.textContent).filter(Boolean),
        glyph: glyph ? [...glyph.querySelectorAll('path')].filter((p) => getComputedStyle(p).display !== 'none').map((p) => p.getAttribute('class')).join('') || 'empty' : null,
        title: tag.title,
        below: tag.classList.contains('side-by-side-current-tag-below'),
        // On the frame's top edge, or hanging from its bottom edge at the column's top.
        onEdge: tag.classList.contains('side-by-side-current-tag-below') ? Math.abs(r.top - frame.bottom) <= 1 : Math.abs(r.bottom - frame.top) <= 1,
        // 6 px from the text area's right edge (the scroll bar is not text).
        right: Math.abs(box.left + editor.querySelector('.cm-scroller').clientWidth - 6 - r.right) <= 1,
        background: s.backgroundColor, border: s.borderTopColor,
        kbd: (() => { const k = getComputedStyle(tag.querySelector('kbd')); return [k.color, k.backgroundColor]; })(),
      };
    });
    const numbers = [...editor.querySelectorAll('.cm-lineNumbers .side-by-side-current-line')].map((n) => {
      const s = getComputedStyle(n);
      return { text: n.textContent, weight: s.fontWeight, colour: s.color };
    });
    const layer = editor.querySelector('.side-by-side-current');
    const first = editor.querySelector('.side-by-side-current-frame');
    return { frames, tags, numbers, width: box.width, opacity: layer ? getComputedStyle(layer).opacity : null,
      frameBottom: first ? first.getBoundingClientRect().bottom - editor.querySelector('.cm-scroller').getBoundingClientRect().top : null };
  };
  const bands = [...document.querySelectorAll('#side-by-side .side-by-side-band .tw-band')].map((band) => {
    const s = getComputedStyle(band);
    return { current: band.classList.contains('tw-current'), width: s.strokeWidth, opacity: s.strokeOpacity, colour: s.stroke };
  });
  const kind = document.body.dataset.vscodeThemeKind;
  const current = kind.startsWith('vscode-high-contrast') ? '--vscode-contrastActiveBorder' : '--vscode-focusBorder';
  return {
    kind, columns: [column(0), column(1)], bands,
    status: document.querySelector('#side-by-side .tw-status').textContent,
    live: document.querySelector('.waiting-status').textContent,
    want: {
      current: probe('borderTopColor', current), stroke: probe('stroke', current), number: probe('color', '--vscode-editorLineNumber-activeForeground'),
      widget: probe('backgroundColor', '--vscode-editorWidget-background'),
      kbd: [probe('color', '--vscode-keybindingLabel-foreground'), probe('backgroundColor', '--vscode-keybindingLabel-background')],
    },
  };`;
const marker = () => evaluate(MARKER);
async function until(test, what) {
  let seen;
  await driver().wait(async () => test(seen = await marker()), TIMEOUT, what).catch((error) => {
    throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
  });
  return seen;
}

/** Every text the page's live region holds from now on, in order. */
const record = () => evaluate(`
  const region = document.querySelector('.waiting-status');
  window.__heard = [];
  new MutationObserver(() => window.__heard.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });`);
const heard = () => evaluate('return window.__heard;');

/** Click a line of a column (0 HEAD, 1 working tree), again if CodeMirror redrew it meanwhile. */
async function clickLine(column, text) {
  await driver().wait(async () => {
    try {
      const line = await evaluate(`return [...document.querySelectorAll('#side-by-side .cm-content')[arguments[0]].querySelectorAll('.cm-line')].find((l) => l.textContent === arguments[1]);`, column, text);
      if (!line) return false;
      await line.click();
      return true;
    } catch {
      return false;
    }
  }, TIMEOUT, `the line ${text} in column ${column}`);
}

/** The frame, band and line numbers of change 2 (HEAD line 6, working tree lines 6–7), in the theme's colours. */
function assertSecond(seen) {
  const [left, right] = seen.columns;
  const frame = { empty: false, fits: true, gutter: true, width: '2px', style: 'solid', colour: seen.want.current, radius: '4px' };
  assert.deepEqual(left.frames, [{ ...frame, lines: ['    sum += it.price;'] }], 'one frame in HEAD\'s column, round the block and its gutter');
  assert.deepEqual(right.frames, [{ ...frame, lines: ['    sum += price(it);', '    seen.add(it.id);'] }], 'one frame in the working tree\'s column');
  assert.deepEqual(seen.bands.map((band) => [band.current, band.width, band.opacity]), [[false, '1px', '0.6'], [true, '2px', '1'], [false, '1px', '0.6']],
    'the current band outlined 2 px at full strength, the others as before');
  assert.equal(seen.bands[1].colour, seen.want.stroke, 'the band in the frame\'s colour');
  const bold = (texts) => texts.map((text) => ({ text, weight: '700', colour: seen.want.number }));
  assert.deepEqual([left.numbers, right.numbers], [bold(['6']), bold(['6', '7'])], 'the block\'s line numbers bold in the active colour');
}

describe('E2E-DIF-128 — the current change is marked', function () {
  this.timeout(300_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), HEAD);
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'current change: a file', '--', FILE);
    writeFileSync(join(SCRATCH, FILE), WORK);
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .side-by-side-box');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'current change: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('frames the change under the caret in both columns, with the band, the line numbers, the tag and the status', async () => {
    await clickLine(0, '    sum += it.price;');
    const seen = await until((now) => now.status.startsWith('Change 2 of 3'), 'change 2 to be current');
    assertSecond(seen);
    const [left, right] = seen.columns;
    assert.deepEqual(left.tags, [{ text: ['Not staged', '·', 'Space', 'Stage, then next change'], glyph: 'empty', title: 'Ctrl+Space stages or unstages one line',
      below: false, onEdge: true, right: true, background: seen.want.widget, border: seen.want.current, kbd: seen.want.kbd }], 'the tag on the frame\'s top edge, right');
    assert.deepEqual(right.tags, [], 'no tag in the working tree\'s column');
    assert.equal(seen.status, 'Change 2 of 3 · Not staged');
    assert.equal(seen.live, 'Change 2 of 3 · Not staged · Space: Stage, then next change', 'a screen reader hears what the tag shows');
  });

  it('follows the state and reads it: Space with the boxes\' sentence and on, Staged, one line, the rest', async () => {
    await record();
    await press(Key.SPACE);
    let seen = await until((now) => now.status === 'Change 3 of 3 · Not staged', 'change 2 staged, and on to change 3');
    // The first box changed says when it is staged (REQ-DIF-103); the step's read-out in the same task keeps it first.
    assert.ok((await heard()).includes('Staged when you leave this window · Change 3 of 3 · Not staged · Space: Stage, then next change'),
      `the sentence and the next change, in one read-out: ${JSON.stringify(await heard())}`);
    assert.equal(seen.live, 'Staged when you leave this window · Change 3 of 3 · Not staged · Space: Stage, then next change');
    // A removed line: the working tree's frame is a 2 px line where it was.
    assert.deepEqual(seen.columns[1].frames.map((frame) => [frame.empty, frame.lines, frame.width]), [[true, [], '2px']]);
    assert.deepEqual(seen.columns[0].frames.map((frame) => frame.lines), [['  console.log(sum);']]);
    await alt(Key.ARROW_UP);
    seen = await until((now) => now.status === 'Change 2 of 3 · Staged', 'back on change 2, staged');
    assert.deepEqual(seen.columns[0].tags.map((tag) => [tag.text, tag.glyph]), [[['Staged', '·', 'Space', 'Unstage'], 'tick']]);
    assert.equal(seen.live, 'Change 2 of 3 · Staged · Space: Unstage');
    // A change of state on the same change is read, without the sentence, which was said once.
    await ctrlSpace();
    seen = await until((now) => now.status === 'Change 2 of 3 · 1 of 2 lines staged', 'one line unstaged');
    assert.deepEqual(seen.columns[0].tags.map((tag) => [tag.text, tag.glyph]),
      [[['1 of 2 lines staged', '·', 'Space', 'Stage the rest, then next change'], 'dash']]);
    assert.equal(seen.live, '1 of 2 lines staged · Space: Stage the rest, then next change');
    await press(Key.SPACE);
    await until((now) => now.status === 'Change 3 of 3 · Not staged', 'the rest staged, and on to change 3');
    await alt(Key.ARROW_UP);
    await until((now) => now.status === 'Change 2 of 3 · Staged', 'back on change 2, staged');
    assert.equal((await heard()).filter((text) => text.includes('Staged when you leave this window')).length, 1, 'the sentence once');
  });

  it('shows no tag where Space types, nor in a column narrower than 360 px', async () => {
    await clickLine(1, '  let sum = 0n;');
    let seen = await until((now) => now.status.startsWith('Change 1 of 3'), 'change 1 from the working tree\'s column');
    assert.equal(seen.status, 'Change 1 of 3 · Not staged', 'the state still in the status');
    assert.deepEqual([seen.columns[0].frames.length, seen.columns[1].frames.length, seen.columns[0].tags, seen.columns[1].tags], [1, 1, [], []]);
    assert.equal(seen.live, 'Change 1 of 3 · Not staged', 'no Space read out where Space types');
    await clickLine(0, '    sum += it.price;');
    await until((now) => now.columns[0].tags.length === 1, 'the tag again in HEAD\'s column');
    try {
      await evaluate(`document.getElementById('side-by-side').style.width = '700px';`);
      seen = await until((now) => now.columns[0].width < 360 && now.columns[0].tags.length === 0, 'a narrow column without the tag');
      assert.deepEqual([seen.columns[0].tags, seen.columns[0].frames.length], [[], 1], `no tag at ${seen.columns[0].width} px, the frame stays`);
      await evaluate(`document.getElementById('side-by-side').style.width = '820px';`);
      seen = await until((now) => now.columns[0].width >= 360 && now.columns[0].tags.length === 1, 'a column of 360 px or more, with the tag');
      assert.equal(seen.columns[0].tags.length, 1, `the control: a tag at ${seen.columns[0].width} px`);
    } finally {
      await evaluate(`document.getElementById('side-by-side').style.width = '';`);
    }
  });

  it('hangs the tag below the frame at the column\'s top, and shows none once the block is above the column', async () => {
    await clickLine(0, '    sum += it.price;');
    await until((now) => now.columns[0].tags.length === 1, 'the tag');
    /** HEAD's line of change 2 `gap` px under the column's top (negative: above it). */
    const scrollTo = (gap) => evaluate(`
      const scroller = document.querySelectorAll('#side-by-side .cm-scroller')[0];
      const line = [...scroller.querySelectorAll('.cm-line')].find((l) => l.textContent === '    sum += it.price;');
      scroller.scrollTop += line.getBoundingClientRect().top - scroller.getBoundingClientRect().top - arguments[0];`, gap);
    try {
      await evaluate(`document.getElementById('side-by-side').style.height = '140px';`);
      await until((now) => now.columns[0].frames.length === 1, 'the short page');
      await scrollTo(4);
      let seen = await until((now) => now.columns[0].tags.length === 1 && now.columns[0].tags[0].below, 'the tag below the frame');
      assert.deepEqual(seen.columns[0].tags.map((tag) => [tag.onEdge, tag.right, tag.text]),
        [[true, true, ['Staged', '·', 'Space', 'Unstage']]], 'on the frame\'s bottom edge, not over its first line');
      await leaveWebview();
      const out = resolve(process.env.E2E_SHOTS_DIR || join('.vscode-test', 'screenshots'));
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'current-change-top-dark.png'), await driver().takeScreenshot(), 'base64');
      await switchToWebviewWith('#side-by-side .side-by-side-current-frame');
      await scrollTo(-25);
      seen = await until((now) => now.columns[0].frameBottom !== null && now.columns[0].frameBottom <= 0 && now.columns[0].tags.length === 0,
        'the block above the column, and no tag');
      assert.equal(seen.status, 'Change 2 of 3 · Staged', 'still the current change');
    } finally {
      await evaluate(`document.getElementById('side-by-side').style.height = ''; document.querySelectorAll('#side-by-side .cm-scroller').forEach((s) => { s.scrollTop = 0; });`);
    }
  });

  it('stays at half strength while the comparison does not have the focus', async () => {
    let seen = await until((now) => now.columns[0].opacity === '1', 'full strength with the focus');
    assert.equal(seen.bands[1].opacity, '1');
    await leaveWebview();
    for (const container of ['Commit', 'Explorer']) await (await new ActivityBar().getViewControl(container)).openView();
    await switchToWebviewWith('#side-by-side .side-by-side-current-frame');
    seen = await until((now) => now.columns[0].opacity === '0.5', 'half strength without the focus');
    assert.deepEqual([seen.columns[1].opacity, seen.bands[1].opacity, seen.columns[0].frames.length, seen.columns[0].tags.length], ['0.5', '0.5', 1, 1]);
    await leaveWebview();
    const out = resolve(process.env.E2E_SHOTS_DIR || join('.vscode-test', 'screenshots'));
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'current-change-unfocused-dark.png'), await driver().takeScreenshot(), 'base64');
    await switchToWebviewWith('#side-by-side .side-by-side-current-frame');
    await clickLine(0, '    sum += it.price;');
    await until((now) => now.columns[0].opacity === '1', 'full strength again');
  });

  it('draws it in the theme\'s colours in dark, light and high contrast', async () => {
    const out = resolve(process.env.E2E_SHOTS_DIR || join('.vscode-test', 'screenshots'));
    mkdirSync(out, { recursive: true });
    for (const [label, theme, kind] of THEMES) {
      await leaveWebview();
      await withTheme(driver(), theme, async () => {
        await switchToWebviewWith('#side-by-side .side-by-side-current-frame');
        await clickLine(0, '    sum += it.price;');
        const seen = await until((now) => now.kind === kind && now.columns[0].opacity === '1', `the ${label} theme`);
        assertSecond(seen);
        assert.deepEqual(seen.columns[0].tags.map((tag) => [tag.background, tag.border]), [[seen.want.widget, seen.want.current]]);
        await leaveWebview();
        writeFileSync(join(out, `current-change-${label}.png`), await driver().takeScreenshot(), 'base64');
      });
    }
    console.log(`E2E-DIF-128 screenshots: ${out}/current-change-{dark,light,hc}.png`);
  });

  it('does not promise a stage while unsaved edits keep Space from staging, in Unstaged Changes Only', async () => {
    await switchToWebviewWith('#side-by-side .side-by-side-current-frame');
    const SAVE = 'Save your edits first: Space stages only what is saved.';
    // The toggle loads the page again: the frame is found again afterwards.
    const mode = async (heading) => {
      await evaluate(`document.querySelector('#side-by-side .tw-toolbar button[aria-label="Unstaged Changes Only"]').click();`);
      await driver().wait(async () => {
        try {
          await leaveWebview();
          await switchToWebviewWith('#side-by-side .side-by-side-current-frame');
          return (await evaluate(`return document.querySelector('#side-by-side .tw-title').textContent;`)).includes(heading);
        } catch {
          return false;
        }
      }, TIMEOUT, `the left column ${heading}`);
    };
    await mode('— Staged');
    await clickLine(0, '  let sum = 0;');
    let seen = await until((now) => now.columns[0].tags.length === 1 && now.status.startsWith('Change 1 of'), 'Unstaged Changes Only');
    assert.deepEqual(seen.columns[0].tags.map((tag) => [tag.text, tag.glyph]), [[['Not staged', '·', 'Space', 'Stage, then next change'], null]],
      'the control: no glyph, and Space stages');
    try {
      await clickLine(1, 'import a;');
      await press(Key.END, 'x');
      await clickLine(0, '  let sum = 0;');
      seen = await until((now) => now.columns[0].tags[0]?.text.at(-1) === 'Save first', 'what Space says with unsaved edits');
      // A short action in the tag; the full sentence Space says in the tooltip.
      assert.deepEqual(seen.columns[0].tags.map((tag) => [tag.text, tag.title]), [[['Not staged', '·', 'Space', 'Save first'], SAVE]]);
    } finally {
      // The edit undone and saved as it was on disk, so the page has no unsaved edits; then all changes again.
      await clickLine(1, 'import a;x');
      await driver().actions().keyDown(Key.CONTROL).sendKeys('z').keyUp(Key.CONTROL).perform();
      await driver().actions().keyDown(Key.CONTROL).sendKeys('s').keyUp(Key.CONTROL).perform();
      await clickLine(0, '  let sum = 0;');
      await until((now) => now.columns[0].tags[0]?.text.at(-1) === 'Stage, then next change', 'no unsaved edits again');
      await mode('@ HEAD');
    }
  });
});
