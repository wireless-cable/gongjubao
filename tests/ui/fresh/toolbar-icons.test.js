/**
 * E2E-DIF-101 — the webview toolbars are icons, each named by its tooltip and its aria-label.
 *
 * @covers REQ-DIF-101
 *
 * Icons only on every webview toolbar, the label as the tooltip, which also keeps each toolbar to one
 * row at 1440 px. Opened as a user opens them: the two-column diff
 * (Compare with Staged Version), the three-pane view (Compare HEAD, Staged and Local Version) and the merge
 * view of a conflicted file. In each, every button drawn in the toolbar shows no word, has an icon, a tooltip
 * and an aria-label, and the toolbar is one row; the buttons are still reachable by Tab.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { ActivityBar, By, Key, VSBrowser, until } = require('vscode-extension-tester');
const {
  skipBecause,
  ready, closeEditors, switchToWebviewWith, leaveWebview, compareWithStaged, openInEditor, runCommandByKeyboard,
} = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'toolbar-icons.txt';
const CONFLICT = 'toolbar-conflict.txt';
const BRANCH = 'toolbar-e2e';
const TIMEOUT = 30_000;

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);
const driver = () => VSBrowser.instance.driver;
const evaluate = (script) => driver().executeScript(script);

/** Every button drawn in the page's toolbar: its visible words, icon, tooltip and aria-label; and how many rows it takes. */
const TOOLBAR = `
  const bar = document.querySelector('.tw-toolbar');
  if (!bar) return null;
  const shown = [...bar.querySelectorAll('button')].filter((button) => button.offsetParent !== null);
  // A second row starts where a button sits wholly below the first one; buttons of other heights on one row
  // have other tops (the primary Save and Stage), so distinct tops are not rows.
  const boxes = shown.map((button) => button.getBoundingClientRect());
  const first = boxes[0];
  return {
    width: Math.round(bar.getBoundingClientRect().width),
    rows: first ? 1 + new Set(boxes.filter((box) => box.top >= first.bottom).map((box) => Math.round(box.top))).size : 0,
    tops: boxes.map((box) => [Math.round(box.top), Math.round(box.height)]),
    buttons: shown.map((button) => ({
      words: button.innerText.trim(),
      icon: button.querySelector('svg') !== null,
      title: button.title,
      label: button.getAttribute('aria-label') ?? '',
    })),
  };`;

function iconsOnly(seen, page) {
  assert.ok(seen && seen.buttons.length > 0, `${page}: no toolbar buttons: ${JSON.stringify(seen)}`);
  const worded = seen.buttons.filter((button) => button.words !== '');
  assert.deepEqual(worded, [], `${page}: buttons that show words`);
  const unnamed = seen.buttons.filter((button) => !button.icon || button.title === '' || button.label === '');
  assert.deepEqual(unnamed, [], `${page}: buttons without an icon, a tooltip or an aria-label`);
  assert.equal(seen.rows, 1, `${page}: the toolbar takes one row at ${seen.width} px`);
  // One row and level: every button's top the same (the merge view's Base | Merged sat 1 px high).
  assert.deepEqual([...new Set(seen.tops.map(([top]) => top))].length, 1, `${page}: button tops ${JSON.stringify(seen.tops)}`);
}

/** The pressed toggles: their icon is still their own (not the check) and the bar under them is drawn. */
const PRESSED = `
  return [...document.querySelectorAll('.tw-toolbar button[aria-pressed="true"]')].map((button) => ({
    label: button.getAttribute('aria-label'),
    check: button.querySelector('svg path')?.getAttribute('d') === 'M3 8.5l3 3 7-7',
    shadow: getComputedStyle(button).boxShadow,
    // focusBorder resolved to a colour the way the shadow's colour is: through a probe element.
    focus: (() => { const probe = document.createElement('i'); probe.style.color = 'var(--vscode-focusBorder)'; document.body.append(probe);
      const colour = getComputedStyle(probe).color; probe.remove(); return colour; })(),
  }));`;

function pressedKeepIcons(pressed, page, count) {
  assert.equal(pressed.length, count, `${page}: pressed toggles ${JSON.stringify(pressed)}`);
  for (const toggle of pressed) {
    assert.equal(toggle.check, false, `${page}: "${toggle.label}" pressed keeps its own icon, not the check`);
    assert.match(toggle.shadow, /inset.*-2px|-2px.*inset/, `${page}: "${toggle.label}" pressed draws the bar: ${toggle.shadow}`);
    // The window's theme is Dark 2026: the bar is focusBorder (the bar matches the focus outline).
    assert.ok(toggle.shadow.startsWith(toggle.focus), `${page}: "${toggle.label}" bar ${toggle.shadow}, focusBorder ${toggle.focus}`);
  }
}

/** Tab from the first toolbar button walks the buttons: the focus lands on toolbar buttons, one after the other. */
async function reachableByTab(page) {
  await evaluate("document.querySelector('.tw-toolbar button').focus();");
  const focused = [];
  for (let i = 0; i < 3; i++) {
    focused.push(await evaluate("const a = document.activeElement; return a?.closest('.tw-toolbar') && a.tagName === 'BUTTON' ? a.getAttribute('aria-label') : null;"));
    await driver().actions().sendKeys(Key.TAB).perform();
  }
  assert.ok(focused.every(Boolean) && new Set(focused).size === 3, `${page}: Tab walks the toolbar's buttons: ${JSON.stringify(focused)}`);
}

async function threePane() {
  await fromChangesRow(FILE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
  await driver().wait(until.elementLocated(By.css(`.tabs-container .tab[aria-label^="Three versions of ${FILE}"]`)), TIMEOUT, 'the three-pane tab');
  await switchToWebviewWith('#three-way .tw-toolbar');
}

async function mergeView() {
  await openInEditor(CONFLICT, TIMEOUT);
  await runCommandByKeyboard('GongJuBao: Open in Merge View');
  await driver().wait(until.elementLocated(By.css(`.tabs-container .tab[aria-label^="Merge ${CONFLICT}"]`)), TIMEOUT, 'the merge tab');
  await switchToWebviewWith('#merge .tw-toolbar');
}

async function diff() {
  await compareWithStaged(FILE);
  await switchToWebviewWith('#side-by-side .tw-toolbar');
}

const PAGES = [['diff', diff], ['three-pane', threePane], ['merge', mergeView]];

describe('E2E-DIF-101 — the webview toolbars are icons with their names as tooltips', function () {
  this.timeout(300_000);

  before(async () => {
    // The merge first, while the index matches HEAD (git refuses to merge over staged changes).
    writeFileSync(join(SCRATCH, FILE), 'one\ntwo\nthree\n');
    writeFileSync(join(SCRATCH, CONFLICT), 'base\n');
    git('add', FILE, CONFLICT);
    commit('toolbar e2e: base');
    git('checkout', '-q', '-B', BRANCH);
    writeFileSync(join(SCRATCH, CONFLICT), 'theirs\n');
    commit('toolbar e2e: theirs');
    git('checkout', '-q', '-');
    writeFileSync(join(SCRATCH, CONFLICT), 'ours\n');
    commit('toolbar e2e: ours');
    try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
    assert.match(readFileSync(join(SCRATCH, CONFLICT), 'utf8'), /<<<<<<</, 'the control: the file is conflicted');
    // Three versions of FILE: HEAD, a staged one, a local one.
    writeFileSync(join(SCRATCH, FILE), 'one\nTWO staged\nthree\n');
    git('add', FILE);
    writeFileSync(join(SCRATCH, FILE), 'one\nTWO local\nthree\n');
    await ready();
    await closeEditors();
  });

  afterEach(async () => {
    await leaveWebview();
    await closeEditors().catch(() => undefined);
    // Closing the merge view unsaved asks REQ-CNF-017's question; Exit is the answer here.
    for (const button of await driver().findElements(By.xpath("//div[contains(@class,'monaco-dialog-box')]//a[normalize-space()='Exit']"))) {
      await button.click().catch(() => undefined);
    }
  });

  after(async () => {
    try { git('merge', '--abort'); } catch { /* none */ }
    try { git('branch', '-D', BRANCH); } catch { /* none */ }
    rmSync(join(SCRATCH, FILE), { force: true });
    rmSync(join(SCRATCH, CONFLICT), { force: true });
    try { git('rm', '-q', '--cached', '--', FILE, CONFLICT); commit('toolbar e2e: done'); } catch { /* nothing */ }
  });

  for (const [page, open] of PAGES) {
    it(`shows only icons in the ${page} toolbar, each named, on one row, and reachable by Tab`, async () => {
      await open();
      const seen = await driver().wait(async () => evaluate(TOOLBAR), TIMEOUT, `the ${page} toolbar`);
      console.log(`      ${page} toolbar: ${JSON.stringify(seen)}`);
      iconsOnly(seen, page);
      await reachableByTab(page);
      if (page === 'merge') {
        // Merged is pressed as the view opens; Blame turned on is the other icon toggle.
        await evaluate(`document.querySelector('.tw-toolbar button[aria-label="Blame beside the columns"]').click();`);
        await driver().wait(async () => (await evaluate(PRESSED)).length === 2, TIMEOUT, 'Blame pressed').catch(() => undefined);
        const pressed = await evaluate(PRESSED);
        console.log(`      merge pressed: ${JSON.stringify(pressed)}`);
        pressedKeepIcons(pressed, page, 2);
      }
    });
  }

  it('screenshots the three toolbars in three themes (when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(shots, { recursive: true });
    const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    try {
      for (const [label, theme] of [['dark-2026', undefined], ['light-2026', 'Light 2026'], ['hc', 'Default High Contrast']]) {
        const current = JSON.parse(original);
        if (theme) current['workbench.colorTheme'] = theme;
        writeFileSync(settings, JSON.stringify(current, null, 2));
        await driver().sleep(2500);
        for (const [page, open] of PAGES) {
          await open();
          // The merge view with two toggles on: Merged (as it opens) and Blame.
          if (page === 'merge') await evaluate(`document.querySelector('.tw-toolbar button[aria-label="Blame beside the columns"]').click();`);
          await driver().sleep(500);
          await leaveWebview();
          writeFileSync(join(shots, `E2E-DIF-101-${label}-${page}.png`), await driver().takeScreenshot(), 'base64');
          await closeEditors().catch(() => undefined);
          for (const button of await driver().findElements(By.xpath("//div[contains(@class,'monaco-dialog-box')]//a[normalize-space()='Exit']"))) {
            await button.click().catch(() => undefined);
          }
        }
      }
    } finally {
      writeFileSync(settings, original);
      await driver().sleep(1500);
    }
  });
});
