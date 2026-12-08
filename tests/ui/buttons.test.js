/**
 * E2E-A11Y-004 — a button reads as a button, and a pressed toggle is a shape, in dark, light and
 * Dark High Contrast (DESIGN.md §7.2); E2E-CMD-034, the merge view's Save
 * drop-down beside VS Code's own menu (DESIGN.md §7.4).
 *
 * @covers REQ-A11Y-004, REQ-CMD-034
 *
 * Read from the rendered pages in each theme, the theme set in the window's user settings file
 * (`themedScreenshots`'s way, which VS Code applies without a reload):
 * - a secondary toolbar button has an edge the page does not: its border or its fill differs from
 *   the page's background (in VS Code's default dark theme its fill is transparent);
 * - a pressed toggle carries the `check` icon and an unpressed one does not, so it does not rest on
 *   colour (in Dark High Contrast the pressed and unpressed fills are both the page's);
 * - in dark and light, pressed also looks different from unpressed;
 * - the merge view's Base toggle draws its own icon, not an arrow; icon and text are apart;
 *   More Actions is one icon, named by `aria-label`, with a menu.
 * The screenshots (under `.vscode-test/screenshots/`) are for review by eye, not asserted.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { By, Key, ActivityBar, VSBrowser } = require('vscode-extension-tester');
const {
  ready, openLogWebview, leaveWebview, switchToWebviewWith, closeEditors, runCommandByKeyboard,
} = require('./support/chrome');
const { CHECK, themedScreenshots } = require('./support/blame-columns');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const readme = (text) => writeFileSync(join(REPO, 'README.md'), text);
const THEMES = [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']];
/** The `left` arrow the Base toggle drew before I30. */
const LEFT = 'M13 8H3M7 4L3 8l4 4';
/** The `merged` icon: the pressed Merged keeps it (REQ-DIF-101). */
const MERGED = 'M4 2v3l4 4M12 2v3l-4 4M8 9v5';

/** A button's look and icon; `arguments[0]` finds it. Shared by both pages. */
const LOOK = `
  const look = (button) => {
    if (!button) return null;
    const style = getComputedStyle(button);
    const svg = button.querySelector(':scope > svg');
    const span = button.querySelector(':scope > span');
    return {
      color: style.color, background: style.backgroundColor, border: style.borderTopColor, borderWidth: style.borderTopWidth,
      glyph: svg?.querySelector('path')?.getAttribute('d') ?? null, pressed: button.getAttribute('aria-pressed'),
      text: button.textContent.trim(), label: button.getAttribute('aria-label'), popup: button.getAttribute('aria-haspopup'),
      gap: svg && span && span.getClientRects().length ? span.getBoundingClientRect().left - svg.getBoundingClientRect().right : null,
      shadow: style.boxShadow,
    };
  };
  const page = getComputedStyle(document.body).backgroundColor;`;

const READ_MERGE = `${LOOK}
  const buttons = [...document.querySelectorAll('.tw-toolbar button')];
  return {
    page,
    prev: look(buttons.find((each) => each.title.startsWith('Previous conflict'))),
    base: look(buttons.find((each) => each.textContent.trim() === 'Base')),
    merged: look(buttons.find((each) => each.textContent.trim() === 'Merged')),
    more: look(buttons.find((each) => each.title === 'More Actions')),
  };`;

const READ_LOG = `${LOOK}
  const buttons = [...document.querySelectorAll('#toolbar button')];
  return { page, regex: look(buttons.find((each) => each.getAttribute('aria-label') === 'Regex')) };`;

const CLICK_REGEX = `[...document.querySelectorAll('#toolbar button')].find((each) => each.getAttribute('aria-label') === 'Regex').click();`;

/** Opaque and not the page's colour. */
const shows = (colour, page) => colour !== page && !/^rgba\(\d+, \d+, \d+, 0\)$/.test(colour) && colour !== 'transparent';
const edge = (button, page) => (button.borderWidth !== '0px' && shows(button.border, page)) || shows(button.background, page);
const looks = (button) => [button.color, button.background, button.border].join(' / ');

describe('E2E-A11Y-004 — buttons read as buttons, and a pressed toggle is a shape', function () {
  this.timeout(300_000);
  const driver = () => VSBrowser.instance.driver;
  const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');

  /** `read` once per theme, the window's settings put back after. */
  async function inThemes(selector, script) {
    const original = readFileSync(settings, 'utf8');
    const seen = {};
    try {
      for (const [label, theme] of THEMES) {
        await leaveWebview();
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await driver().sleep(2500);
        await switchToWebviewWith(selector);
        seen[label] = await driver().executeScript(script);
      }
    } finally {
      await leaveWebview();
      writeFileSync(settings, original);
      await driver().sleep(1500);
    }
    return seen;
  }

  describe('the merge view toolbar', function () {
    before(async () => {
      await ready();
      // merge-view.test.js's fixture: two conflicts on README.md.
      readme('scratch\none\ntwo\nthree\nfour\nfive\n');
      git('commit', '-aqm', 'base');
      git('checkout', '-b', 'other');
      readme('scratch\nONE-T\ntwo\nTHREE-T\nfour\nFIVE-T\n');
      git('commit', '-aqm', 'theirs');
      git('checkout', 'main');
      readme('scratch\nONE-O\ntwo\nthree\nfour\nFIVE-O\n');
      git('commit', '-aqm', 'ours');
      try { git('merge', 'other'); } catch { /* the conflict is the point */ }
      assert.equal(git('status', '--porcelain').trim(), 'UU README.md', 'the fixture is not conflicted');
      const explorer = await (await new ActivityBar().getViewControl('Explorer')).openView();
      const section = await explorer.getContent().getSection('scratch');
      await driver().wait(async () => (await section.getVisibleItems()).length > 0, 30_000, 'the Explorer never listed the workspace');
      await (await section.findItem('README.md')).select();
      await driver().wait(async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label^="README.md"]'))).length > 0, 30_000, 'README.md never opened');
      await runCommandByKeyboard('GongJuBao: Open in Merge View');
      await driver().wait(async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length > 0, 30_000, 'the merge view never opened');
      await switchToWebviewWith('.tw-toolbar');
      await leaveWebview();
    });

    after(async () => {
      await leaveWebview();
      for (const args of [['merge', '--abort'], ['checkout', '-f', 'main'], ['reset', '--hard', 'HEAD~2'], ['branch', '-D', 'other']]) {
        try { git(...args); } catch { /* already so */ }
      }
      await closeEditors();
    });

    it('has edges, a shaped pressed toggle, Base\'s own icon, icons without text, and More as one named icon', async () => {
      await themedScreenshots(driver(), 'dp1-merge');
      const seen = await inThemes('.tw-toolbar', READ_MERGE);
      for (const [theme, view] of Object.entries(seen)) {
        const at = `${theme}: ${JSON.stringify(view)}`;
        assert.ok(view.prev && view.base && view.merged && view.more, `the toolbar's buttons were not found (${at})`);
        assert.ok(edge(view.prev, view.page), `Prev Conflict has no edge against the page — ${at}`);
        assert.equal(view.prev.gap, null, `Prev Conflict draws text beside its icon (REQ-DIF-101) — ${at}`);
        assert.equal(view.merged.pressed, 'true');
        assert.equal(view.merged.glyph, MERGED, `the pressed Merged keeps its own icon (REQ-DIF-101) — ${at}`);
        assert.match(view.merged.shadow, /inset/, `the pressed Merged has no bar under it (the shape for high contrast) — ${at}`);
        assert.equal(view.base.pressed, 'false');
        assert.ok(view.base.glyph && view.base.glyph !== CHECK && view.base.glyph !== LEFT, `Base draws ${view.base.glyph} — ${at}`);
        assert.equal(view.more.text, '', `More shows text beside its icon — ${at}`);
        assert.equal(view.more.label, 'More Actions');
        assert.equal(view.more.popup, 'menu');
        if (theme !== 'hc') assert.notEqual(looks(view.merged), looks(view.base), `pressed and unpressed look the same — ${at}`);
      }
    });

    /**
     * E2E-CMD-034 — the merge view's drop-downs and VS Code's own context menu (the activity bar's, opened by a real
     * right-click) side by side in each theme (REQ-CMD-034's acceptance): the Save menu's row height, font, size and
     * menu colour, and a resting row's colours (More Actions' second item, beside VS Code's second; the Save menu's one
     * item is focused while it is open). The lit row (DESIGN §7.4): VS Code's, reached by Down, against the
     * Save menu's focused item, and More Actions with the pointer moved onto its third item while its first had the
     * focus: one lit row in each, the same fill and text colour as VS Code's.
     */
    describe('E2E-CMD-034 — a button\'s drop-down looks like VS Code\'s menu', function () {
      /** The row `arguments[1]` of the open menu: its height, its label's font, the colours on it and the menu's under it. */
      const ROW = `const [where, index] = arguments;
        const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
        const item = where === 'vscode'
          ? roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-menu-item')])[index]
          : document.querySelectorAll('body > [role=menu] [role=menuitem]')[index];
        if (!item) return null;
        let under = item.closest('.monaco-menu, [role=menu]');
        while (under && /rgba\\(0, 0, 0, 0\\)|transparent/.test(getComputedStyle(under).backgroundColor)) under = under.parentElement;
        const label = item.querySelector('.action-label') ?? item;
        const style = getComputedStyle(label);
        // Where the label's text starts: the first text node's first glyph, from the row's left edge.
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT, { acceptNode: (node) => node.textContent.trim() ? 1 : 3 });
        const text = walker.nextNode();
        const range = document.createRange();
        if (text) range.setStart(text, text.textContent.search(/\\S/)), range.setEnd(text, text.textContent.search(/\\S/) + 1);
        const box = item.getBoundingClientRect();
        const first = (where === 'vscode' ? item.closest('.monaco-menu').querySelector('.action-menu-item') : item.parentElement.querySelector('[role=menuitem]')).getBoundingClientRect();
        const frame = under ? under.getBoundingClientRect() : box;
        return { row: Math.round(box.height), font: style.fontFamily.replace(/["']/g, '').replace(/\\s*,\\s*/g, ','),
          size: style.fontSize, weight: style.fontWeight, color: style.color, fill: getComputedStyle(item).backgroundColor,
          menu: under ? getComputedStyle(under).backgroundColor : null, radius: under ? getComputedStyle(under).borderTopLeftRadius : null,
          lead: text ? Math.round(range.getBoundingClientRect().left - box.left) : null, inset: Math.round(box.left - frame.left),
          top: Math.round(first.top - frame.top) };`;
      /** The open menu's lit rows (any fill): their index, fill and text colour. */
      const LIT = `const roots = [document, ...[...document.querySelectorAll('*')].map((each) => each.shadowRoot).filter(Boolean)];
        const rows = arguments[0] === 'vscode'
          ? roots.flatMap((root) => [...root.querySelectorAll('.monaco-menu .action-menu-item')])
          : [...document.querySelectorAll('body > [role=menu] [role=menuitem]')];
        if (!rows.length) return null;
        return rows.filter((each) => !/rgba\\(0, 0, 0, 0\\)|transparent/.test(getComputedStyle(each).backgroundColor))
          .map((each) => ({ index: rows.indexOf(each), fill: getComputedStyle(each).backgroundColor,
            color: getComputedStyle(each.querySelector('.action-label') ?? each).color }));`;
      const open = (what) => `[...document.querySelectorAll('.tw-toolbar button')].find((each) => each.title === '${what}').click();`;

      it('draws the drop-down with VS Code\'s menu\'s row height, font and colours, in dark, light and high contrast', async () => {
        const original = readFileSync(settings, 'utf8');
        const seen = {};
        try {
          for (const [label, theme] of THEMES) {
            await leaveWebview();
            writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
            await driver().sleep(2500);
            await driver().actions().contextClick(await driver().findElement(By.css('.part.activitybar'))).perform();
            const vscode = await driver().wait(() => driver().executeScript(ROW, 'vscode', 1), 10_000, `${label}: no menu on the activity bar`);
            await driver().actions().sendKeys(Key.DOWN).perform();
            const vscodeLit = await driver().wait(async () => (await driver().executeScript(LIT, 'vscode'))?.length ? driver().executeScript(LIT, 'vscode') : null, 10_000, `${label}: Down lit no row of VS Code's menu`);
            await driver().actions().sendKeys(Key.ESCAPE).perform();
            await switchToWebviewWith('.tw-toolbar');
            await driver().executeScript(open('More save options'));
            const save = await driver().wait(() => driver().executeScript(ROW, 'drawn', 0), 10_000, `${label}: no Save menu`);
            const saveLit = await driver().executeScript(LIT, 'drawn');
            await driver().actions().sendKeys(Key.ESCAPE).perform();
            await driver().executeScript(open('More Actions'));
            const resting = await driver().wait(() => driver().executeScript(ROW, 'drawn', 1), 10_000, `${label}: no More Actions menu`);
            const third = (await driver().findElements(By.css('body > [role=menu] [role=menuitem]')))[2];
            await driver().actions().move({ origin: third }).perform();
            await driver().sleep(300);
            const pointed = await driver().executeScript(LIT, 'drawn');
            await driver().actions().sendKeys(Key.ESCAPE).perform();
            seen[label] = { vscode, save, resting, vscodeLit, saveLit, pointed };
          }
        } finally {
          await leaveWebview();
          writeFileSync(settings, original);
          await driver().sleep(1500);
        }
        for (const [label, { vscode, save, resting, vscodeLit, saveLit, pointed }] of Object.entries(seen)) {
          const at = `${label}: VS Code ${JSON.stringify(vscode)}, Save ${JSON.stringify(save)}, More Actions ${JSON.stringify(resting)}`;
          const lit = `${label}: VS Code ${JSON.stringify(vscodeLit)}, Save ${JSON.stringify(saveLit)}, More Actions with the pointer ${JSON.stringify(pointed)}`;
          // The control: Down lit one row of VS Code's menu (DESIGN §7.4: list.hoverBackground, menu.foreground).
          assert.equal(vscodeLit.length, 1, `VS Code's menu did not light one row — ${lit}`);
          const { fill: litFill, color: litColor } = vscodeLit[0];
          assert.deepEqual(saveLit, [{ index: 0, fill: litFill, color: litColor }], `the Save menu's focused row is not lit as VS Code's — ${lit}`);
          assert.deepEqual(pointed, [{ index: 2, fill: litFill, color: litColor }], `the pointer's row is not the one lit row, as VS Code's — ${lit}`);
          // The control: VS Code's menu was read, and is the measured one (DESIGN §7.4: 24 px rows, 13 px).
          assert.ok(vscode && vscode.row === 24 && vscode.size === '13px', `VS Code's menu was not read as measured — ${at}`);
          const { color, fill, ...rest } = vscode;
          const { color: _color, fill: _fill, ...saved } = save;
          assert.deepEqual(saved, rest, `the Save menu's rows are not VS Code's — ${at}`);
          assert.deepEqual(resting, vscode, `a resting row is not VS Code's — ${at}`);
        }
      });
    });
  });

  describe('the Log toolbar', function () {
    before(async () => {
      await ready();
      await openLogWebview();
      await leaveWebview();
    });

    after(async () => {
      await switchToWebviewWith('#toolbar');
      const pressed = await driver().executeScript(`${LOOK} return look([...document.querySelectorAll('#toolbar button')].find((each) => each.getAttribute('aria-label') === 'Regex')).pressed;`);
      if (pressed === 'true') await driver().executeScript(CLICK_REGEX);
      await leaveWebview();
    });

    it('draws Regex with an edge, unpressed without the check and pressed with it', async () => {
      const off = await inThemes('#toolbar', READ_LOG);
      await switchToWebviewWith('#toolbar');
      await driver().executeScript(CLICK_REGEX);
      await leaveWebview();
      await themedScreenshots(driver(), 'dp1-log');
      const on = await inThemes('#toolbar', READ_LOG);
      for (const [theme] of THEMES) {
        const at = `${theme}: off ${JSON.stringify(off[theme])} on ${JSON.stringify(on[theme])}`;
        assert.ok(off[theme].regex && on[theme].regex, `Regex not found (${at})`);
        assert.ok(edge(off[theme].regex, off[theme].page), `Regex has no edge against the page — ${at}`);
        assert.equal(off[theme].regex.pressed, 'false');
        assert.equal(off[theme].regex.glyph, null, `the unpressed Regex carries an icon — ${at}`);
        assert.equal(on[theme].regex.pressed, 'true');
        assert.equal(on[theme].regex.glyph, CHECK, `the pressed Regex carries no check — ${at}`);
        if (theme !== 'hc') assert.notEqual(looks(on[theme].regex), looks(off[theme].regex), `pressed and unpressed look the same — ${at}`);
      }
    });
  });
});
