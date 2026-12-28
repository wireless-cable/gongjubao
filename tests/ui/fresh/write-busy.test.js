/**
 * E2E-DIF-118 — the diff's and merge view's write controls go off while a write runs, and on again after it.
 *
 * @covers REQ-DIF-118
 *
 * A clean filter on the file holds `git hash-object -w --stdin-paths` (the copy every Save keeps first) while a hold
 * file exists, so the write stays running while the page is read. Ctrl+S, with real keys: the page is busy at once,
 * the write controls are `aria-disabled` with *Saving: wait for the save to finish* as their tooltip and description,
 * and no toolbar control moves; the indicator shows the label, its ring from 300 ms; a second Ctrl+S is refused
 * with the reason read out; past 10 s the bar is a line on the toolbar's edge and the toolbar keeps its height;
 * and once the hold goes the page is idle and the controls are on. The diff also shows another command's lock (Stage
 * All, held the same way): its arrows off at once, *Waiting…* from 300 ms, Ctrl+S still on. Each off control's
 * rendered contrast is measured in four themes. Screenshots go under `.vscode-test/screenshots/`.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, compareWithStaged, runCommandByKeyboard } = require('../support/chrome');
const question = require('../support/question');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const HOLD = join(SCRATCH, '.git', 'write-busy-hold');
const REACHED = join(SCRATCH, '.git', 'write-busy-reached');
const ATTRIBUTES = join(SCRATCH, '.git', 'info', 'attributes');
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);
const text = (changes = {}) => Array.from({ length: 12 }, (_, index) => changes[index + 1] ?? `line ${index + 1}`).join('\n') + '\n';
const driver = () => VSBrowser.instance.driver;
const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
const chord = (modifier, key) => driver().actions().keyDown(modifier).sendKeys(key).keyUp(modifier).perform();
const THEMES = [['dark', 'Default Dark Modern', 'vscode-dark'], ['light', 'Default Light Modern', 'vscode-light'],
  ['hc-dark', 'Default High Contrast', 'vscode-high-contrast'], ['hc-light', 'Default High Contrast Light', 'vscode-high-contrast-light']];
const SAVING_WHY = 'Saving: wait for the save to finish';

/** The page's write state, the controls named by `arguments[0]`, the indicator and the live region. */
const READ = `
  const controls = [...document.querySelectorAll(arguments[0])];
  const badge = document.querySelector('.tw-toolbar .waiting-inline .waiting-badge');
  const indicator = document.querySelector('.tw-toolbar .waiting-inline');
  return {
    state: document.body.dataset.writeBusy ?? null,
    controls: controls.map((each) => ({ off: each.getAttribute('aria-disabled'), title: each.title, disabled: each.disabled,
      colour: getComputedStyle(each).color })),
    shown: !!indicator && !indicator.hidden && indicator.offsetParent !== null,
    badge: badge?.textContent ?? null,
    described: controls.map((each) => each.getAttribute('aria-description')),
    ring: [...document.querySelectorAll('.tw-toolbar .waiting-inline .waiting-ring')].some((r) => getComputedStyle(r).visibility !== 'hidden'),
    bar: [...document.querySelectorAll('.tw-toolbar .waiting-inline .waiting-bar')].some((b) => !b.hidden),
    // Where every toolbar control is, and the toolbar's height.
    places: [...document.querySelectorAll('.tw-toolbar button')].filter((b) => b.getClientRects().length > 0)
      .map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width)]; }),
    toolbar: Math.round(document.querySelector('.tw-toolbar')?.getBoundingClientRect().height ?? 0),
    live: document.querySelector('.waiting-status')?.textContent ?? null,
    busy: document.querySelector('[aria-busy=true]') !== null,
    focus: document.activeElement?.className ?? null,
  };`;

/**
 * Each control's rendered text against what is behind it (its own background over its parents'), off and, from a
 * copy without `aria-disabled`, on; WCAG's ratio. Colours come as `rgb()` or, from `color-mix`, `color(srgb …)`.
 */
const CONTRAST = `
  const parse = (value) => {
    let match = /^rgba?\\(([^)]+)\\)/.exec(value);
    if (match) { const p = match[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
    match = /^color\\(srgb ([^)]+)\\)/.exec(value);
    if (match) { const p = match[1].split(/[\\s\\/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1]; }
    return null;
  };
  const over = (top, bottom) => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
  const behind = (element) => {
    const layers = [];
    for (let at = element; at; at = at.parentElement) {
      const colour = parse(getComputedStyle(at).backgroundColor);
      if (colour && colour[3] > 0) { layers.push(colour); if (colour[3] >= 1) break; }
    }
    return layers.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255, 1]);
  };
  const look = (element) => {
    const style = getComputedStyle(element);
    const back = behind(element);
    const text = over(parse(style.color), back);
    const border = parse(style.borderTopColor);
    return { text: ratio(text, back), border: border ? ratio(over(border, behind(element.parentElement)), behind(element.parentElement)) : null, back, colour: text };
  };
  return [...document.querySelectorAll(arguments[0])].filter((each) => each.getClientRects().length > 0).map((element) => {
    const off = look(element);
    const copy = element.cloneNode(true);
    copy.removeAttribute('aria-disabled');
    Object.assign(copy.style, { position: 'absolute', visibility: 'hidden' });
    element.parentElement.append(copy);
    const on = look(copy);
    copy.remove();
    return { control: element.title || element.textContent, offText: off.text, offBorder: off.border, onText: on.text, onBorder: on.border,
      textStep: ratio(off.colour, on.colour), backStep: ratio(off.back, on.back) };
  });`;

/** Wait for the page to be drawn in a theme of `kind` (VS Code sets it on the webview's body), and for one frame. */
async function themed(kind) {
  await driver().wait(async () => (await driver().executeScript('return document.body.dataset.vscodeThemeKind ?? null')) === kind,
    TIMEOUT, `the page to take the ${kind} theme`);
  await driver().executeAsyncScript('const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(() => done()));');
}

/** A clean filter on `file` that holds while `HOLD` exists, and says when it was reached. */
function slowClean(file) {
  mkdirSync(join(SCRATCH, '.git', 'info'), { recursive: true });
  writeFileSync(ATTRIBUTES, `${file} filter=writebusy\n`, { flag: 'a' });
  git('config', 'filter.writebusy.clean', `if [ -e '${HOLD}' ]; then : > '${REACHED}'; while [ -e '${HOLD}' ]; do sleep 0.1; done; fi; cat`);
}

function noSlowClean() {
  rmSync(HOLD, { force: true });
  rmSync(REACHED, { force: true });
  rmSync(ATTRIBUTES, { force: true });
  try { git('config', '--unset', 'filter.writebusy.clean'); } catch { /* not set */ }
}

/** Screenshots of the window in the four themes while the page is busy, each off control's contrast measured; the paths. */
async function shots(name, controls) {
  const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
  const original = readFileSync(settings, 'utf8');
  const kind = await driver().executeScript('return document.body.dataset.vscodeThemeKind ?? null');
  const out = resolve('.vscode-test', 'screenshots');
  mkdirSync(out, { recursive: true });
  const saved = [];
  const contrast = {};
  try {
    for (const [label, theme, themeKind] of THEMES) {
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
      await themed(themeKind);
      contrast[label] = await driver().executeScript(CONTRAST, controls);
      const file = join(out, `${name}-${label}.png`);
      writeFileSync(file, await driver().takeScreenshot(), 'base64');
      saved.push(file);
    }
  } finally {
    writeFileSync(settings, original);
    if (kind) await themed(kind);
  }
  console.log(`${name} screenshots: ${saved.join(' ')}`);
  console.log(`${name} contrast: ${JSON.stringify(contrast)}`);
  return { saved, contrast };
}

/** One screenshot of the window as it is now. */
async function shot(name) {
  const out = resolve('.vscode-test', 'screenshots');
  mkdirSync(out, { recursive: true });
  const file = join(out, `${name}.png`);
  writeFileSync(file, await driver().takeScreenshot(), 'base64');
  console.log(`${name} screenshot: ${file}`);
  return file;
}

/**
 * Ctrl+S in `click` with the filter holding: busy at once and the controls off; a second Ctrl+S refused; idle and on
 * once the hold goes.
 */
async function heldSave(click, controls, label) {
  await (await driver().findElement(By.css(click))).click();
  const idle = await driver().executeScript(READ, controls);
  await shot(`fb205-${label}-idle`);
  writeFileSync(HOLD, '');
  await chord(ctrl, 's');
  const busy = await driver().wait(async () => {
    const now = await driver().executeScript(READ, controls);
    return now.state === 'own' ? now : false;
  }, TIMEOUT, `${label}: the page did not go busy on Ctrl+S`);
  await driver().wait(() => existsSync(REACHED), TIMEOUT, `${label}: the save did not reach the held copy`);
  // Past the 300 ms clock the ring shows (in its place from the start).
  const held = await driver().wait(async () => {
    const now = await driver().executeScript(READ, controls);
    return now.ring ? now : false;
  }, TIMEOUT, `${label}: the ring did not show past 300 ms`);
  await shot(`fb205-${label}-busy`);
  console.log(`E2E-DIF-118 ${label} busy: ${JSON.stringify(held)}`);
  assert.ok(held.controls.length > 0, `${label}: the control: no write control found`);
  for (const control of held.controls) {
    assert.equal(control.off, 'true', `${label}: a write control is not aria-disabled while the save runs`);
    assert.equal(control.disabled, false, `${label}: a write control is disabled, which takes it out of the Tab order`);
    assert.equal(control.title, SAVING_WHY, `${label}: the tooltip does not give the reason in DESIGN §8.1's shape`);
  }
  assert.ok(held.described.every((each) => each === SAVING_WHY), `${label}: aria-description: ${JSON.stringify(held.described)}`);
  assert.equal(held.shown, true, `${label}: the indicator is not shown`);
  assert.equal(held.badge, 'Saving…', `${label}: the indicator's label`);
  assert.equal(held.busy, true, `${label}: nothing is aria-busy`);
  assert.deepEqual(held.places, idle.places, `${label}: a toolbar control moved when the indicator showed`);
  // A second Ctrl+S: refused, said again, still one write running.
  await driver().executeScript("document.querySelector('.waiting-status').textContent = '';");
  await chord(ctrl, 's');
  await driver().wait(async () => (await driver().executeScript(READ, controls)).live === SAVING_WHY, 5_000,
    `${label}: the refused Ctrl+S did not read the reason out`);
  const { saved, contrast } = await shots(`fb205-${label}-busy`, controls);
  // Past 10 s the bar shows, on the toolbar's edge; the toolbar keeps its height.
  const long = await driver().wait(async () => {
    const now = await driver().executeScript(READ, controls);
    return now.bar ? now : false;
  }, TIMEOUT, `${label}: the bar did not show past 10 s`);
  await shot(`fb205-${label}-busy-10s`);
  assert.equal(long.toolbar, idle.toolbar, `${label}: the toolbar grew when the bar showed`);
  assert.deepEqual(long.places, idle.places, `${label}: a toolbar control moved when the bar showed`);
  rmSync(HOLD, { force: true });
  const after = await driver().wait(async () => {
    const now = await driver().executeScript(READ, controls);
    return now.state === 'idle' ? now : false;
  }, TIMEOUT, `${label}: the page did not go idle after the save`);
  for (const control of after.controls) assert.equal(control.off, null, `${label}: a write control stayed off after the save`);
  assert.ok(after.described.every((each) => each === null), `${label}: aria-description stayed after the save`);
  assert.equal(after.shown, false, `${label}: the indicator stayed`);
  assert.notEqual(held.controls[0].colour, after.controls[0].colour, `${label}: an off control is drawn as an on one`);
  return { busy, held, after, saved, contrast };
}

describe('E2E-DIF-118 — a write turns the view\'s write controls off until it ends', function () {
  this.timeout(300_000);

  describe('the two-column diff, Staged against Local', function () {
    const FILE = 'write-busy-side-by-side.txt';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('write busy: diff');
      writeFileSync(join(SCRATCH, FILE), text({ 4: 'CHANGED 4', 10: 'CHANGED 10' }));
      slowClean(FILE);
      await ready();
      await closeEditors();
      await openInEditor(FILE, TIMEOUT);
      await compareWithStaged(FILE);
      await switchToWebviewWith('#side-by-side .cm-editor');
    });
    after(async () => {
      noSlowClean();
      await leaveWebview();
      await closeEditors().catch(() => undefined);
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('write busy: diff done'); } catch { /* nothing */ }
    });

    it('Ctrl+S turns the arrows into the index off, shows Saving…, refuses a second Ctrl+S, and ends idle', async () => {
      // The arrows whose click writes the index (the left column): the ones drawn off.
      await heldSave('#side-by-side .side-by-side-column:not(.side-by-side-ro) .cm-content', '#side-by-side .side-by-side-arrow.side-by-side-from-b', 'diff');
      assert.equal(readFileSync(join(SCRATCH, FILE), 'utf8'), text({ 4: 'CHANGED 4', 10: 'CHANGED 10' }), 'the save changed the text');
    });

    it('another command\'s lock (Stage All): the arrows off at once, Waiting… from 300 ms, in a 1440 px window and about 800 CSS px', async () => {
      // The index as it is, put back after: Stage All stages every change in the workspace.
      const index = git('write-tree').trim();
      const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
      const original = readFileSync(settings, 'utf8');
      let zoomed = false;
      writeFileSync(HOLD, '');
      try {
        await runCommandByKeyboard('Stage All');
        await switchToWebviewWith('#side-by-side .cm-editor');
        const locked = await driver().wait(async () => {
          const now = await driver().executeScript(READ, '#side-by-side .side-by-side-arrow.side-by-side-from-b');
          return now.state === 'locked' ? now : false;
        }, TIMEOUT, 'the diff did not take the lock');
        for (const control of locked.controls) assert.equal(control.off, 'true', 'an arrow into the index is on while Stage All runs');
        assert.match(locked.controls[0].title, /^Waiting: another git command runs in \S/);
        const shown = await driver().wait(async () => {
          const now = await driver().executeScript(READ, '#side-by-side .side-by-side-arrow.side-by-side-from-b');
          return now.badge === 'Waiting…' && now.shown && now.ring ? now : false;
        }, TIMEOUT, 'Waiting… did not show from 300 ms');
        assert.match(shown.live ?? '', /^Waiting: another git command runs in \S/, 'the reason was not read out');
        // The window here is 1440 px wide (Xvfb's screen; the webview gets about 1090 of it). ChromeDriver cannot resize an
        // Electron window (no Browser.getWindowForTarget), so the narrow case is VS Code's zoom: at 1.4 the page lays
        // out about 800 CSS px wide, drawn larger.
        await shot('fb205-diff-locked-1440');
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'window.zoomLevel': 1.4 }, null, 2));
        zoomed = true;
        await driver().wait(async () => (await driver().executeScript('return window.innerWidth')) < 900, TIMEOUT, 'the page to lay out narrower');
        await driver().executeAsyncScript('const done = arguments[0]; requestAnimationFrame(() => requestAnimationFrame(() => done()));');
        console.log(`E2E-DIF-118 locked at a webview ${await driver().executeScript('return window.innerWidth')} CSS px wide`);
        const narrow = await driver().executeScript(READ, '#side-by-side .side-by-side-arrow.side-by-side-from-b');
        assert.equal(narrow.badge, 'Waiting…', 'the badge at the narrow width');
        await shot('fb205-diff-locked-800');
      } finally {
        rmSync(HOLD, { force: true });
        if (zoomed) {
          writeFileSync(settings, original);
          await driver().wait(async () => (await driver().executeScript('return window.innerWidth')) > 1000, TIMEOUT, 'the zoom to go back');
        }
      }
      await driver().wait(async () => (await driver().executeScript(READ, '#side-by-side .side-by-side-arrow.side-by-side-from-b')).state === 'idle', TIMEOUT,
        'the diff did not go idle after Stage All');
      git('read-tree', index);
    });

    // Last: it leaves text in the column.
    it('text typed while a save runs is still unsaved after it: another file asks before it takes the tab', async () => {
      const column = '#side-by-side .side-by-side-column:not(.side-by-side-ro) .cm-content';
      const lines = () => driver().executeScript(`return [...document.querySelectorAll(arguments[0] + ' .cm-line')].map((line) => line.textContent);`, column);
      const controls = '#side-by-side .side-by-side-arrow.side-by-side-from-b';
      rmSync(REACHED, { force: true });
      await (await driver().findElement(By.css(column))).click();
      await chord(ctrl, Key.END);
      await driver().actions().sendKeys('saved').perform();
      writeFileSync(HOLD, '');
      try {
        await chord(ctrl, 's');
        await driver().wait(() => existsSync(REACHED), TIMEOUT, 'the save did not reach the held copy');
        await driver().actions().sendKeys(' typed').perform();
        await driver().wait(async () => (await lines()).at(-1) === 'saved typed', TIMEOUT, 'the text typed during the save');
      } finally {
        rmSync(HOLD, { force: true });
      }
      await driver().wait(async () => (await driver().executeScript(READ, controls)).state === 'idle', TIMEOUT, 'the page did not go idle after the save');
      assert.match(readFileSync(join(SCRATCH, FILE), 'utf8'), /\nsaved\n$/, 'the save has the text of the press');
      await leaveWebview();
      writeFileSync(join(SCRATCH, 'README.md'), 'changed\n');
      question.over(question.pageOf('#side-by-side .side-by-side-grid'));
      try {
        await compareWithStaged('README.md');
        assert.match((await question.asked()).title, /^The comparison has unsaved edits/);
        await question.press(Key.ESCAPE);
        await question.closed();
      } finally {
        question.over();
        git('checkout', '-q', '--', 'README.md');
      }
      await switchToWebviewWith('#side-by-side .cm-editor');
      assert.equal((await lines()).at(-1), 'saved typed');
    });
  });

  describe('the merge view', function () {
    const FILE = 'write-busy-merge.txt';
    const BRANCH = 'write-busy-theirs';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('write busy: base');
      git('checkout', '-q', '-B', BRANCH);
      writeFileSync(join(SCRATCH, FILE), text({ 6: 'THEIRS 6' }));
      commit('write busy: theirs');
      git('checkout', '-q', '-');
      writeFileSync(join(SCRATCH, FILE), text({ 6: 'OURS 6' }));
      commit('write busy: ours');
      try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
      assert.match(git('status', '--porcelain', '--', FILE), /^UU /, 'the control: the file is conflicted');
      await ready();
      await closeEditors();
      await openInEditor(FILE, TIMEOUT);
      const open = By.xpath("//*[normalize-space(text())='Resolve in Merge Editor']");
      await driver().wait(() => driver().findElement(open).then((button) => button.click()).then(() => true, () => false), TIMEOUT,
        'Resolve in Merge Editor to take a click');
      await switchToWebviewWith('#merge .mg-box');
      // Only now: the merge view does not open a file that goes through a filter.
      slowClean(FILE);
    });
    after(async () => {
      noSlowClean();
      await leaveWebview();
      await closeEditors().catch(() => undefined);
      for (const label of ['Exit', "Don't Save"]) {
        for (const button of await driver().findElements(By.xpath(`//div[contains(@class,'monaco-dialog-box')]//a[normalize-space()="${label}"]`))) {
          await button.click().catch(() => undefined);
        }
      }
      try { git('merge', '--abort'); } catch { /* none */ }
      try { git('branch', '-D', BRANCH); } catch { /* none */ }
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('write busy: merge done'); } catch { /* nothing */ }
    });

    it('Ctrl+S turns Save and Stage and the save menu off, shows Saving…, refuses a second Ctrl+S, and ends idle', async () => {
      await heldSave('#merge .side-by-side-column[role=region]:not(.mg-hidden) .cm-content', '#merge .tw-toolbar button.mg-primary', 'merge');
    });
  });
});
