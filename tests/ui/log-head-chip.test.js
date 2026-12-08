/**
 * E2E-LOG-003 — the current branch's chip is drawn inverted, in every theme kind.
 *
 * @covers REQ-LOG-003
 *
 * The HEAD branch's chip is drawn inverse, filled with colour, so it stands out from the other labels. Read from the rendered Log: the HEAD chip's computed background is the theme's
 * gitDecoration.modifiedResourceForeground, another chip's is not filled, and the HEAD chip's text reads
 * on its fill at 4.5:1, in a dark, a light and both high-contrast themes. A shot of each is saved.
 */

const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview } = require('./support/chrome');

const TIMEOUT = 30_000;
const SETTINGS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');

/** The HEAD chip's and the first other chip's computed colours, the theme's fill and the text's ratio on it. */
const CHIPS = `
  const parse = (text) => { const m = /rgba?\\(([\\d.]+),? ([\\d.]+),? ([\\d.]+)(?:,? \\/? ?([\\d.]+))?\\)/.exec(text); return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null; };
  const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
  const head = document.querySelector(".chip[data-kind='head']");
  if (!head) return null;
  const other = document.querySelector(".chip:not([data-kind='head']):not(.overflow)");
  const probe = document.createElement('span');
  probe.style.color = 'var(--vscode-gitDecoration-modifiedResourceForeground)';
  document.body.append(probe);
  const fill = getComputedStyle(probe).color;
  probe.remove();
  const style = getComputedStyle(head);
  return { theme: document.body.dataset.vscodeThemeName ?? '', id: document.body.dataset.vscodeThemeId ?? '', kind: document.body.dataset.vscodeThemeKind ?? '', fill,
    background: style.backgroundColor, color: style.color, ratio: ratio(parse(style.color), parse(style.backgroundColor)),
    other: other ? getComputedStyle(other).backgroundColor : null };`;

describe('E2E-LOG-003 — the HEAD chip, filled with its colour', function () {
  this.timeout(240_000);
  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  before(async () => {
    await ready();
    await openLogWebview();
  });

  after(async () => leaveWebview());

  it('is filled in Dark+, Light+, High Contrast and High Contrast Light, its text at 4.5:1', async () => {
    const original = readFileSync(SETTINGS, 'utf8');
    const shots = resolve('.vscode-test', 'screenshots');
    mkdirSync(shots, { recursive: true });
    const seen = {};
    try {
      for (const [label, theme] of [['darkplus', 'Default Dark+'], ['lightplus', 'Default Light+'],
        ['hc', 'Default High Contrast'], ['hclight', 'Default High Contrast Light']]) {
        await leaveWebview();
        writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await driver().sleep(2_500);
        await openLogWebview();
        seen[label] = await driver().wait(async () => {
          const now = await evaluate(CHIPS);
          return now && (now.theme === theme.replace(/^Default /, '') || now.id === theme) && now.background === now.fill ? now : null;
        }, TIMEOUT, `the HEAD chip is not filled in ${theme}: ${JSON.stringify(await evaluate(CHIPS))}`);
        await leaveWebview();
        writeFileSync(join(shots, `log003-head-chip-${label}.png`), await driver().takeScreenshot(), 'base64');
      }
    } finally {
      await leaveWebview();
      writeFileSync(SETTINGS, original);
      await driver().sleep(1_500);
    }
    console.log(`E2E-LOG-003: ${JSON.stringify(seen)}`);
    for (const [label, chip] of Object.entries(seen)) {
      assert.ok(chip.ratio >= 4.5, `${label}: the HEAD chip's text reads at ${chip.ratio}:1: ${JSON.stringify(chip)}`);
      if (chip.other !== null) assert.notEqual(chip.other, chip.background, `${label}: another chip is filled the same: ${JSON.stringify(chip)}`);
    }
  });
});
