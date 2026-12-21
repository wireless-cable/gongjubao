/**
 * Reading a comparison's blame columns off the page (E2E-BLM-030, E2E-BLM-031): for each
 * CodeMirror column, every drawn line's text and top, and the blame cell level with it.
 */

/** `arguments[0]`: the selector of the columns, in page order. Run with `executeScript`. */
const READ_COLUMNS = `
  const columns = [...document.querySelectorAll(arguments[0])].filter((column) => column.getBoundingClientRect().width > 0);
  return columns.map((column) => {
    const cells = [...column.querySelectorAll('.blame-cell')].map((cell) => ({ top: cell.getBoundingClientRect().top, text: cell.textContent, title: cell.title, commit: cell.dataset.commit || '' }));
    return [...column.querySelectorAll('.cm-line')].map((line) => {
      const top = line.getBoundingClientRect().top;
      const cell = cells.find((each) => Math.abs(each.top - top) < 1);
      return { line: line.textContent, top, cell: cell || null };
    });
  });`;

/**
 * The side-by-side diff's blame strip (REQ-BLM-032): every drawn cell (its place `l`, `c` or `r`, its line on
 * that side, its text, commit, hover, top and left edge in the strip) and each column's drawn lines.
 */
const READ_STRIP = `
  const layer = document.querySelector('#side-by-side .side-by-side-blame');
  const box = layer ? layer.getBoundingClientRect() : { left: 0, width: 0 };
  const cells = layer ? [...layer.querySelectorAll('.blame-cell')].map((cell) => {
    const rect = cell.getBoundingClientRect();
    return { place: cell.dataset.place, line: Number(cell.dataset.line), right: cell.dataset.right === undefined ? null : Number(cell.dataset.right),
      text: cell.textContent, commit: cell.dataset.commit || '', title: cell.title, top: rect.top, x: Math.round(rect.left - box.left), width: Math.round(rect.width) };
  }) : [];
  const columns = [...document.querySelectorAll('#side-by-side .side-by-side-column')].map((column) => [...column.querySelectorAll('.cm-line')].map((line) => ({ line: line.textContent, top: line.getBoundingClientRect().top })));
  const areas = [...document.querySelectorAll('#side-by-side .cm-scroller')].map((each) => { const rect = each.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom }; });
  const grid = document.querySelector('#side-by-side .side-by-side-grid');
  return { cells, columns, areas, width: Math.round(box.width), diff: grid ? Math.round(grid.getBoundingClientRect().width) : 0 };`;

/** Click the Blame toggle and wait until the page has drawn what the host answered. */
const TOGGLE = `
  const done = arguments[arguments.length - 1];
  const button = [...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label')?.startsWith('Blame'));
  if (!button) return done({ none: true });
  const before = button.getAttribute('aria-pressed');
  const look = () => { const style = getComputedStyle(button); return [style.color, style.backgroundColor, style.outlineStyle, style.outlineColor, style.boxShadow].join(' / '); };
  const lookBefore = look();
  button.click();
  const frame = () => new Promise((settle) => requestAnimationFrame(() => settle()));
  (async () => {
    for (let wait = 0; wait < 100; wait += 1) {
      await frame();
      const pressed = button.getAttribute('aria-pressed');
      const cells = document.querySelectorAll('.blame-cell').length;
      if (pressed !== before && (pressed === 'false' ? cells === 0 : cells > 0)) break;
    }
    await new Promise((settle) => setTimeout(settle, 300));
    // Away from the button, so the reading is the pressed state's and not the hover's.
    button.blur();
    done({ pressed: button.getAttribute('aria-pressed'), title: button.title, cells: document.querySelectorAll('.blame-cell').length,
      look: { before: lookBefore, after: look() }, glyph: button.querySelector(':scope > svg path')?.getAttribute('d') ?? null, noBlame: [...document.querySelectorAll('.blame-none')].map((note) => note.parentElement?.textContent ?? '') });
  })();`;

const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');

/** The themes each screenshot set covers: dark, light and one high-contrast. */
const THEMES = [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']];

/**
 * Screenshots of the window in each theme, saved as `.vscode-test/screenshots/<name>-<theme>.png`
 * (not committed), or in the folder that `E2E_SHOTS_DIR` names. The theme is set in the window's user settings file, which VS Code applies
 * without a reload, and the file is put back as it was afterwards. Returns the paths.
 */
async function themedScreenshots(driver, name) {
  const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
  const original = readFileSync(settings, 'utf8');
  const out = resolve(process.env.E2E_SHOTS_DIR || join('.vscode-test', 'screenshots'));
  mkdirSync(out, { recursive: true });
  const saved = [];
  try {
    for (const [label, theme] of THEMES) {
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
      await driver.sleep(2500);
      const file = join(out, `${name}-${label}.png`);
      writeFileSync(file, await driver.takeScreenshot(), 'base64');
      saved.push(file);
    }
  } finally {
    writeFileSync(settings, original);
    await driver.sleep(1500);
  }
  console.log(`${name} screenshots: ${saved.join(' ')}`);
  return saved;
}

/** Run `run` with the window in `theme` (a THEMES name), the user's theme restored after. */
async function withTheme(driver, theme, run) {
  const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
  const original = readFileSync(settings, 'utf8');
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
  await driver.sleep(2500);
  try {
    return await run();
  } finally {
    writeFileSync(settings, original);
    await driver.sleep(1500);
  }
}

/** The \`check\` icon's path (src/webview/icons.ts): a pressed text toggle carries it (DESIGN.md §7.2). */
const CHECK = 'M3 8.5l3 3 7-7';
/** The \`blame\` icon's path: the Blame toggle keeps it while pressed, the bar under it showing pressed (REQ-DIF-101). */
const BLAME = 'M3 2v12M6 4h7M6 8h7M6 12h5';

module.exports = { READ_COLUMNS, READ_STRIP, TOGGLE, CHECK, BLAME, themedScreenshots, withTheme };
