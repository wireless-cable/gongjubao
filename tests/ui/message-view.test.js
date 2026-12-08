/**
 * E2E-CMT-084 — the message view between Changes and History, in a rendered window.
 *
 * @covers REQ-CMT-084, REQ-CMT-040, REQ-CMT-094, REQ-CMD-033
 *
 * `IT-CMT-084` holds the order, the shared message and the toggles. What only a rendered window
 * answers: that the view opens expanded where the manifest puts it, that a user can type into it,
 * that the subject length follows, and that the text is still there after the webview reloads.
 */

const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { execFileSync } = require('node:child_process');
const { ActivityBar, EditorView, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, switchToWebviewWith, leaveWebview, runCommandByKeyboard, clickOutsideWebview, dragSideBar } = require('./support/chrome');
const { themedScreenshots } = require('./support/blame-columns');

const TIMEOUT = 30_000;
const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const FIELD = '.msg textarea';
const SETTINGS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
/** The field's edge and the theme's input.border as the webview has them; the webview names a theme by its label without "Default " ("Dark+"). */
const EDGE = `
  const field = document.querySelector('${FIELD}');
  const probe = document.createElement('div');
  probe.style.color = 'var(--vscode-input-border)';
  document.body.append(probe);
  const themed = getComputedStyle(probe).color;
  probe.remove();
  return { theme: document.body.dataset.vscodeThemeName ?? document.body.dataset.vscodeThemeId ?? '', kind: document.body.dataset.vscodeThemeKind ?? '',
    variable: getComputedStyle(document.documentElement).getPropertyValue('--vscode-input-border').trim(), themed,
    border: getComputedStyle(field).borderTopColor, width: getComputedStyle(field).borderTopWidth };`;

/** The error box shown as a failed Generate shows it, its colours and its links' as the theme draws them. */
const ERROR_LINKS = `
  const box = document.querySelector('.msg .err');
  box.hidden = false;
  box.firstElementChild.textContent = 'Test Model gave no message text. Try again, or select another model. Show Log has the model\\'s reply.';
  const probe = document.createElement('div');
  probe.style.backgroundColor = 'var(--vscode-sideBar-background)';
  document.body.append(probe);
  const base = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return { theme: document.body.dataset.vscodeThemeName ?? document.body.dataset.vscodeThemeId ?? '', base,
    text: getComputedStyle(box).color, back: getComputedStyle(box).backgroundColor,
    links: [...box.querySelectorAll('button.link')].map((each) => ({ text: each.textContent, color: getComputedStyle(each).color, line: getComputedStyle(each).textDecorationLine })) };`;
/** `rgb(…)` / `rgba(…)` as [r, g, b, a]. */
const rgba = (css) => { const [r, g, b, a = 1] = (css.match(/[\d.]+/g) ?? []).map(Number); return [r, g, b, a]; };
/** `top` laid over the opaque `bottom`. */
const over = (top, bottom) => top.slice(0, 3).map((each, at) => each * top[3] + bottom[at] * (1 - top[3]));
/** WCAG 2's contrast ratio of two opaque colours. */
const contrast = (one, two) => {
  const lum = ([r, g, b]) => [r, g, b].map((each) => { const c = each / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, each, at) => sum + each * [0.2126, 0.7152, 0.0722][at], 0);
  const [high, low] = [lum(one), lum(two)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
};

describe('E2E-CMT-084 — the message view', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);
  let sideBar;

  before(async () => {
    await ready();
    const commit = await new ActivityBar().getViewControl('Commit');
    assert.ok(commit, 'no Commit container in the activity bar');
    sideBar = await commit.openView();
  });

  after(async () => {
    // The draft is per workspace: leave it empty for the suites after this one.
    try {
      await switchToWebviewWith(FIELD);
      await evaluate(`const f = document.querySelector('${FIELD}'); f.value = ''; f.dispatchEvent(new Event('input'));`);
    } catch { /* the view is gone; nothing was typed */ }
    await leaveWebview();
  });

  it('sits between Changes and History, expanded', async () => {
    const sections = await sideBar.getContent().getSections();
    const titles = await Promise.all(sections.map(async (s) => (await s.getTitle()).toLowerCase()));
    assert.deepEqual(titles, ['changes', 'compare', 'message', 'history']);
    assert.equal(await sections[1].isExpanded(), true, 'the message view opened collapsed');
  });

  it('starts small: the field and one row, not a share of the side bar', async () => {
    // About 110 px (a three-line field and the Commit row), where an even
    // share of the side bar gave about 270 px, 150 of them empty. The body is measured in the
    // workbench, and the page must still fit it without scrolling.
    await leaveWebview();
    const body = await evaluate(`
      const pane = [...document.querySelectorAll('.part.sidebar .pane')].find((each) =>
        each.querySelector('.pane-header')?.textContent.trim().toLowerCase().includes('message'));
      return pane ? pane.querySelector('.pane-body').getBoundingClientRect().height : null;`);
    assert.ok(body !== null, 'no Message pane in the side bar');
    console.log(`E2E-CMT-084: the Message view's body is ${body} px`);
    assert.ok(body <= 140, `the Message view's body is ${body} px tall`);
    await switchToWebviewWith(FIELD);
    const fits = await evaluate('return document.documentElement.scrollHeight <= window.innerHeight + 1;');
    assert.equal(fits, true, `the page scrolls inside ${body} px`);
    // The field keeps its size: the view's own divider is what resizes it.
    assert.equal(await evaluate(`return getComputedStyle(document.querySelector('${FIELD}')).resize;`), 'none');
    await leaveWebview();
  });

  it('the field has an edge in a theme without input.border, and the theme\'s own where it sets one', async () => {
    const original = readFileSync(SETTINGS, 'utf8');
    const inTheme = async (theme) => {
      await leaveWebview();
      writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
      await driver().sleep(2_500);
      await switchToWebviewWith(FIELD);
      const seen = await driver().wait(async () => { const now = await evaluate(EDGE); return now.theme === theme.replace(/^Default /, '') ? now : false; },
        TIMEOUT, `the webview did not turn ${theme}: ${JSON.stringify(await evaluate(EDGE))}`);
      console.log(`E2E-CMT-084 edge ${theme}: ${JSON.stringify(seen)}`);
      return seen;
    };
    try {
      // The control: Dark+ sets no input.border, so the webview has no variable and the old rule drew a transparent edge.
      const plain = await inTheme('Default Dark+');
      assert.equal(plain.variable, '', `Default Dark+ sets input.border after all: ${JSON.stringify(plain)}`);
      assert.equal(plain.width, '1px');
      assert.ok(!/^rgba\(.*, 0\)$|^transparent$/.test(plain.border), `no edge in Default Dark+: ${plain.border}`);
      await leaveWebview();
      const shots = resolve('.vscode-test', 'screenshots');
      mkdirSync(shots, { recursive: true });
      writeFileSync(join(shots, 'cmt084-msgbox-darkplus.png'), await driver().takeScreenshot(), 'base64');
      // A theme that sets input.border keeps it.
      const set = await inTheme('Dark 2026');
      assert.notEqual(set.variable, '', `Dark 2026 sets no input.border: ${JSON.stringify(set)}`);
      assert.equal(set.border, set.themed, 'the edge is not the theme\'s input.border');
    } finally {
      await leaveWebview();
      writeFileSync(SETTINGS, original);
      await driver().sleep(1_500);
    }
    await themedScreenshots(driver(), 'cmt084-msgbox');
  });

  it('takes typing, counts the subject, and keeps the text across a webview reload', async () => {
    await switchToWebviewWith(FIELD);
    const field = await driver().findElement({ css: FIELD });
    await field.click();
    await field.sendKeys('Split the lexer', Key.ENTER, Key.ENTER, 'The tokens move.');
    await driver().wait(async () => (await evaluate('return document.querySelector(".msg .count").textContent;')) === '15', TIMEOUT)
      .catch(async () => assert.fail(`the subject length did not follow the typing: ${JSON.stringify(await evaluate(
        `return { field: document.querySelector(${JSON.stringify(FIELD)}).value, count: document.querySelector('.msg .count').textContent };`))}`));
    const labels = await evaluate(`return [...document.querySelectorAll('.msg .fmore, .msg .ctl label, .msg .split > button, .msg [role="menuitem"]')]
      .map((e) => e.textContent.trim() || e.getAttribute('aria-label'));`);
    assert.deepEqual(labels, ['More Generate Actions', 'Select Model…', 'Default Prompt…', 'Amend', 'Sign-off', 'Commit', 'More Commit Actions', 'Commit and Push', 'Commit and Force Push (with Lease)…']);
    await leaveWebview();

    await runCommandByKeyboard('Developer: Reload Webviews');
    await switchToWebviewWith(FIELD);
    await driver().wait(async () => (await evaluate(`return document.querySelector('${FIELD}').value;`)) === 'Split the lexer\n\nThe tokens move.',
      TIMEOUT, 'the text did not survive the reload');
    await leaveWebview();
  });

  // The field fills the view, the row under it; Commit a split button whose menu opens upward.
  it('fills the view with the field, the row under it, and opens Commit\'s menu upward by keyboard', async () => {
    await switchToWebviewWith(FIELD);
    const box = await evaluate(`
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const field = rect('${FIELD}'), row = rect('.msg .ctl'), action = rect('.msg .fsplit');
      return { field: { top: field.top, bottom: field.bottom, right: field.right, height: field.height }, row: { top: row.top, bottom: row.bottom },
        action: { top: action.top, right: action.right }, inner: window.innerHeight,
        line: parseFloat(getComputedStyle(document.querySelector('${FIELD}')).lineHeight),
        padRight: parseFloat(getComputedStyle(document.querySelector('${FIELD}')).paddingRight) };`);
    console.log(`E2E-CMT-084 layout: ${JSON.stringify(box)}`);
    assert.ok(box.field.height >= 3 * box.line, `the field is under three lines: ${JSON.stringify(box)}`);
    assert.ok(box.row.top >= box.field.bottom && box.row.top - box.field.bottom <= 6, `the row is not right under the field: ${JSON.stringify(box)}`);
    assert.ok(box.inner - box.row.bottom <= 10, `the field does not fill the view: ${JSON.stringify(box)}`);
    // Generate, a split button, sits in the field's top right corner, and the text keeps clear of it.
    assert.ok(Math.abs(box.action.top - box.field.top - 4) <= 1 && Math.abs(box.field.right - box.action.right - 4) <= 1, `Generate is not in the corner: ${JSON.stringify(box)}`);
    assert.ok(box.padRight >= 45, `the text runs under Generate: ${JSON.stringify(box)}`);
    const more = await driver().findElement({ css: '.msg .split .more' });
    await more.sendKeys(Key.ENTER);
    const menu = () => evaluate(`const menu = document.querySelector('.msg .end [role="menu"]');
      return { open: !menu.hidden, focused: document.activeElement?.textContent ?? null, expanded: document.querySelector('.msg .more').getAttribute('aria-expanded'),
        above: menu.getBoundingClientRect().bottom <= document.querySelector('.msg .split').getBoundingClientRect().top,
        force: { off: menu.querySelectorAll('[role="menuitem"]')[1].getAttribute('aria-disabled'), tip: menu.querySelectorAll('[role="menuitem"]')[1].title } };`);
    const opened = await driver().wait(async () => { const now = await menu(); return now.open ? now : false; }, TIMEOUT, 'Enter on the caret opened no menu');
    assert.equal(opened.focused, 'Commit and Push');
    assert.equal(opened.expanded, 'true');
    assert.equal(opened.above, true, `the menu does not open upward: ${JSON.stringify(opened)}`);
    // The scratch repository is on main, a protected branch: no force push there, and it says so.
    assert.equal(opened.force.off, 'true');
    assert.match(opened.force.tip, /^main is a protected branch/);
    await driver().actions().sendKeys(Key.ARROW_DOWN).perform();
    assert.equal((await menu()).focused, 'Commit and Force Push (with Lease)…');
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    const closed = await menu();
    assert.equal(closed.open, false);
    assert.equal(await evaluate(`return document.activeElement === document.querySelector('.msg .more');`), true, 'Escape did not give the caret the focus back');
    // Screenshots: the menu open, in the three themes.
    await more.click();
    await driver().wait(async () => (await menu()).open, TIMEOUT, 'a click on the caret opened no menu');
    await leaveWebview();
    await themedScreenshots(driver(), 'cmt129-menu');
    await switchToWebviewWith(FIELD);
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    await leaveWebview();
  });

  // Generate as a split, its caret at the right with Select Model… and Default Prompt…, opening downward
  // from the field's corner; Default Prompt… lands on its setting in the Settings editor.
  it('opens Generate\'s menu from the caret at its right, downward, and Default Prompt… opens the setting', async () => {
    await switchToWebviewWith(FIELD);
    const state = () => evaluate(`const menu = document.querySelector('.msg .field-at [role="menu"]');
      const rect = (el) => el.getBoundingClientRect();
      const fa = rect(document.querySelector('.msg .fa')), caret = rect(document.querySelector('.msg .fmore'));
      return { open: !menu.hidden, focused: document.activeElement?.textContent ?? null, expanded: document.querySelector('.msg .fmore').getAttribute('aria-expanded'),
        items: [...menu.querySelectorAll('[role="menuitem"]')].map((each) => each.textContent),
        right: caret.left >= fa.right && Math.abs(caret.top - fa.top) <= 1, below: rect(menu).top >= caret.bottom };`);
    const caret = await driver().findElement({ css: '.msg .fmore' });
    await caret.sendKeys(Key.ENTER);
    const opened = await driver().wait(async () => { const now = await state(); return now.open ? now : false; }, TIMEOUT, 'Enter on Generate\'s caret opened no menu');
    assert.deepEqual(opened.items, ['Select Model…', 'Default Prompt…']);
    assert.equal(opened.focused, 'Select Model…');
    assert.equal(opened.expanded, 'true');
    assert.equal(opened.right, true, `the caret is not at Generate's right: ${JSON.stringify(opened)}`);
    assert.equal(opened.below, true, `the menu does not open downward: ${JSON.stringify(opened)}`);
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    assert.equal((await state()).open, false);
    assert.equal(await evaluate(`return document.activeElement === document.querySelector('.msg .fmore');`), true, 'Escape did not give the caret the focus back');
    // Screenshots: the menu open, in the three themes.
    await caret.click();
    await driver().wait(async () => (await state()).open, TIMEOUT, 'a click on the caret opened no menu');
    await leaveWebview();
    await themedScreenshots(driver(), 'cmt155-menu');
    await switchToWebviewWith(FIELD);
    await driver().wait(async () => (await state()).open, TIMEOUT, 'the menu closed across the theme switches');
    await driver().actions().sendKeys(Key.ARROW_DOWN, Key.ENTER).perform();
    await leaveWebview();
    const editors = new EditorView();
    await driver().wait(async () => (await editors.getOpenEditorTitles()).includes('Settings'), TIMEOUT, 'Default Prompt… opened no Settings editor');
    const search = await driver().wait(async () => {
      // The search box is a Monaco editor: its text is the rendered line, spaces as no-break ones.
      const value = await evaluate(`return (document.querySelector('.settings-editor .search-container .view-lines')?.textContent ?? '').replace(/\\u00a0/g, ' ').trim();`);
      return value || false;
    }, TIMEOUT, 'the Settings editor has no search');
    assert.equal(search, '@id:gongjubao.commitMessagePrompt');
    await editors.closeEditor('Settings');
  });

  // A click elsewhere in VS Code reaches no event in the page; the menus close on the window's blur.
  for (const [name, caret, list] of [['Commit', '.msg .more', '.msg .end [role="menu"]'], ['Generate', '.msg .fmore', '.msg .field-at [role="menu"]']]) {
    // The caret toggles; its own pointerdown is not a click outside the menu.
    it(`closes ${name}'s menu on a second click on its caret, and Tab gives the caret the focus back`, async () => {
      await switchToWebviewWith(FIELD);
      const state = () => evaluate(`const menu = document.querySelector('${list}');
        return { open: !menu.hidden, expanded: document.querySelector('${caret}').getAttribute('aria-expanded'),
          label: menu.getAttribute('aria-label'), onCaret: document.activeElement === document.querySelector('${caret}') };`);
      const button = await driver().findElement({ css: caret });
      await button.click();
      await driver().wait(async () => (await state()).open, TIMEOUT, `a click on ${name}'s caret opened no menu`);
      assert.ok((await state()).label, `${name}'s menu has no accessible name`);
      await button.click();
      await driver().sleep(500);
      assert.deepEqual(await state(), { open: false, expanded: 'false', label: (await state()).label, onCaret: true }, `a second click did not close ${name}'s menu`);
      // Tab closes the menu and gives the caret the focus back, as Escape does.
      await button.click();
      await driver().wait(async () => (await state()).open, TIMEOUT, `a third click on ${name}'s caret opened no menu`);
      await driver().actions().sendKeys(Key.TAB).perform();
      await driver().sleep(300);
      const after = await state();
      assert.equal(after.open, false, `Tab left ${name}'s menu open`);
      assert.equal(after.onCaret, true, `Tab did not give ${name}'s caret the focus back`);
      await leaveWebview();
    });

    it(`closes ${name}'s menu on a click in the editor area, outside the webview`, async () => {
      await switchToWebviewWith(FIELD);
      const open = () => evaluate(`const menu = document.querySelector('${list}'); return menu !== null && !menu.hidden && menu.isConnected;`);
      // What the page is told of the click, for the record: none of it is a pointer event.
      await evaluate(`window.__seen161 = [];
        window.addEventListener('blur', (e) => window.__seen161.push('blur:' + (e.target === window ? 'window' : 'element')), true);
        document.addEventListener('visibilitychange', () => window.__seen161.push('visibility:' + document.visibilityState));
        document.addEventListener('focusout', () => window.__seen161.push('focusout'), true);
        document.addEventListener('pointerdown', () => window.__seen161.push('pointerdown'), true);`);
      await driver().findElement({ css: caret }).click();
      await driver().wait(open, TIMEOUT, `a click on ${name}'s caret opened no menu`);
      assert.equal(await evaluate('return document.hasFocus();'), true, 'the control: the webview has the focus before the click outside');
      await clickOutsideWebview();
      await switchToWebviewWith(FIELD);
      const seen = await evaluate('return { events: window.__seen161, focused: document.hasFocus() };');
      console.log(`E2E-CMT-161 ${name}: ${JSON.stringify(seen)}`);
      // The control: the click left the webview, or the case proves nothing.
      assert.equal(seen.focused, false, `the click outside left the focus in the webview: ${JSON.stringify(seen)}`);
      await driver().wait(async () => !(await open()), 5_000).catch(() => assert.fail(`${name}'s menu stayed open: ${JSON.stringify(seen)}`));
      assert.equal(await evaluate(`return document.querySelector('${caret}').getAttribute('aria-expanded');`), 'false');
      await leaveWebview();
    });
  }

  // No chat model in the test window, so Generate stays, off, and says why.
  // Retry and Select Commit Message Model… in dark blue on the red error box, nearly unreadable.
  // The links take the box's own colour, underlined; read in each theme, against the box's fill over the side bar's.
  it('draws the error box\'s links in its own colour, underlined and readable, in dark, light and both high contrast themes', async () => {
    const original = readFileSync(SETTINGS, 'utf8');
    const seen = {};
    try {
      // The setting's name, and the name the webview is given.
      for (const [theme, shown] of [['Default Dark Modern', 'Dark Modern'], ['Default Light Modern', 'Light Modern'],
        ['Default High Contrast', 'Dark High Contrast'], ['Default High Contrast Light', 'Light High Contrast']]) {
        await leaveWebview();
        writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await driver().sleep(2_500);
        await switchToWebviewWith(FIELD);
        seen[theme] = await driver().wait(async () => {
          const now = await evaluate(ERROR_LINKS);
          return now.theme === shown ? now : false;
        }, TIMEOUT, `the webview did not turn ${theme}: ${JSON.stringify(await evaluate(ERROR_LINKS))}`);
        if (theme === 'Default Light Modern') {
          await leaveWebview();
          const shots = resolve('.vscode-test', 'screenshots');
          mkdirSync(shots, { recursive: true });
          writeFileSync(join(shots, 'cmt084-error-links-light.png'), await driver().takeScreenshot(), 'base64');
        }
      }
    } finally {
      await leaveWebview();
      writeFileSync(SETTINGS, original);
      await driver().sleep(1_500);
      await switchToWebviewWith(FIELD);
      await evaluate(`document.querySelector('.msg .err').hidden = true;`);
      await leaveWebview();
    }
    console.log(`E2E-CMT-084 error links ${JSON.stringify(seen)}`);
    for (const [theme, view] of Object.entries(seen)) {
      const at = `${theme}: ${JSON.stringify(view)}`;
      assert.deepEqual(view.links.map((each) => each.text), ['Retry', 'Select Commit Message Model…', 'Show Log'], at);
      for (const each of view.links) {
        assert.equal(each.color, view.text, `${each.text} is not drawn in the box's colour — ${at}`);
        assert.match(each.line, /underline/, `${each.text} is not underlined — ${at}`);
        const ratio = contrast(rgba(each.color), over(rgba(view.back), rgba(view.base)));
        assert.ok(ratio >= 4.5, `${each.text} has a contrast of ${ratio.toFixed(2)} — ${at}`);
      }
    }
  });

  it('keeps Generate off with a tooltip when no model is offered', async () => {
    await switchToWebviewWith(FIELD);
    const action = await driver().wait(async () => {
      const now = await evaluate(`const a = document.querySelector('.msg .fa'); return { off: a.getAttribute('aria-disabled'), tip: a.title, label: a.getAttribute('aria-label') };`);
      return now.tip ? now : false;
    }, TIMEOUT, 'Generate has no tooltip');
    assert.equal(action.off, 'true', `Generate is on: ${JSON.stringify(action)} (a model is offered in this window?)`);
    assert.match(action.tip, /no language model is available/);
    assert.equal(action.label, action.tip);
    await leaveWebview();
  });

  // Generate's streaming, the page's half (tier 2 has the host's): the parts streamed into the read-only field, then the
  // result put in as one edit, so Ctrl+Z gives back the text that was there. The host's messages are posted to the
  // page as the host would post them.
  it('streams into the field, replaces the text as one edit, and Ctrl+Z gives the earlier text back', async () => {
    await switchToWebviewWith(FIELD);
    const value = () => evaluate(`return document.querySelector('${FIELD}').value;`);
    await evaluate(`const f = document.querySelector('${FIELD}'); f.value = 'typed before'; f.dispatchEvent(new Event('input'));`);
    // The host's answer to that edit first: it carries the text, and arriving after the part it would put it back.
    await driver().wait(async () => (await evaluate('return document.querySelector(".msg .count").textContent;')) === '12',
      TIMEOUT, 'the host did not take the edit');
    await evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'generating', text: 'Add the' } }));`);
    await driver().wait(async () => (await value()) === 'Add the', TIMEOUT, `the part did not show: ${JSON.stringify(await value())}`);
    await evaluate(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'generated', text: 'Add the parser', replace: true } }));`);
    await driver().wait(async () => (await value()) === 'Add the parser', TIMEOUT, `the result did not land: ${JSON.stringify(await value())}`);
    // Ctrl+Z as VS Code delivers it: the webview's host page stops the key and the workbench's Undo posts
    // execCommand('undo') to the frame (1.145.2 webview/browser/pre/index.html, the keydown handler and the
    // 'execCommand' message), but only to the webview its 250 ms focus poll has seen focused. A real Ctrl+Z here
    // raced that poll whenever the test before this one left the focus outside the view (the Default Prompt case ends in Settings).
    await evaluate(`document.execCommand('undo');`);
    await driver().wait(async () => (await value()) === 'typed before', TIMEOUT, `Ctrl+Z gave ${JSON.stringify(await value())}`);
    await evaluate(`const f = document.querySelector('${FIELD}'); f.value = ''; f.dispatchEvent(new Event('input'));`);
    await leaveWebview();
  });

  it('steps Up and Down through a message typed and refused, and back to the draft', async () => {
    // The control: nothing is staged, so Commit refuses and the message is typed, never committed.
    assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'something is staged in the scratch repository');
    const head = git('rev-parse', 'HEAD').trim();
    const value = () => evaluate(`return document.querySelector('${FIELD}').value;`);
    const set = (text) => evaluate(`const f = document.querySelector('${FIELD}'); f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event('input'));`);
    await switchToWebviewWith(FIELD);
    await set('typed for Up, never committed');
    await driver().findElement({ css: '.msg .split .main' }).click();
    await driver().sleep(1_500);
    await leaveWebview();
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'Commit was not refused');
    await runCommandByKeyboard('Notifications: Clear All Notifications');
    await switchToWebviewWith(FIELD);
    await set('');
    const field = await driver().findElement({ css: FIELD });
    await field.click();
    await field.sendKeys('the draft');
    await field.sendKeys(Key.UP);
    await driver().wait(async () => (await value()) === 'typed for Up, never committed', TIMEOUT, `Up showed ${JSON.stringify(await value())}`);
    await field.sendKeys(Key.DOWN);
    await driver().wait(async () => (await value()) === 'the draft', TIMEOUT, `Down showed ${JSON.stringify(await value())}`);
    await leaveWebview();
  });

  /**
   * E2E-CMD-033 — REQ-CMD-033's acceptance: the side bar narrowed to about 200 px by its sash (`dragSideBar`, as
   * E2E-BRN-025 narrows the editor; the window itself cannot be resized here), Commit's caret menu, whose
   * "Commit and Force Push (with Lease)…" is wider than the view, is wholly inside the view, every item visible,
   * not covered and reached by the keys, rows at least 24 px, the long label wrapping, the rows scrolling when the
   * menu is taller than the view.
   */
  describe('E2E-CMD-033 — a button\'s drop-down wholly visible in a side bar 200 px wide', function () {
    let moved = null;
    after(async () => {
      await leaveWebview();
      if (moved) await dragSideBar(-moved).catch(() => undefined);
    });

    it('fits Commit\'s menu into the view: every item visible and reachable, rows at least 24 px, the long label wrapping', async () => {
      await leaveWebview();
      const width = () => driver().executeScript("return Math.round(document.querySelector('.part.sidebar').getBoundingClientRect().width);");
      const wide = await width();
      moved = 200 - wide;
      await dragSideBar(moved);
      await driver().wait(async () => Math.abs((await width()) - 200) <= 8, 5_000, `the side bar did not narrow to 200 px (${wide} → ${await width()})`);
      await switchToWebviewWith(FIELD);
      await driver().findElement({ css: '.msg .split .more' }).click();
      const menu = `const menu = document.querySelector('.msg .end [role="menu"]');`;
      await driver().wait(() => evaluate(`${menu} return !menu.hidden;`), TIMEOUT, 'a click on the caret opened no menu');
      const seen = await evaluate(`${menu}
        const view = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
        // The control: the menu as it would be drawn without the fit (its own width), wider than the view less 4 px each side.
        const probe = menu.cloneNode(true);
        Object.assign(probe.style, { width: '', maxHeight: '', overflowY: '', left: '0px', top: '0px', visibility: 'hidden' });
        menu.parentElement.append(probe);
        const natural = probe.offsetWidth;
        probe.remove();
        const box = (each) => { const r = each.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, height: r.height }; };
        const rows = [...menu.querySelectorAll('[role="menuitem"]')].map((row) => {
          // Scrolled to within the menu only (a scrollIntoView would also scroll the workbench's overlay).
          menu.scrollTop = Math.max(0, row.offsetTop + row.offsetHeight - menu.clientHeight);
          const at = box(row), frame = box(menu);
          const range = document.createRange();
          range.selectNodeContents(row);
          const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
          const hit = document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2);
          return { text: row.textContent, height: Math.round(at.height), lines, hit: row.contains(hit),
            visible: at.top >= frame.top - 0.5 && at.bottom <= frame.bottom + 0.5 && at.left >= 0 && at.right <= view.width && at.top >= 0 && at.bottom <= view.height };
        });
        menu.scrollTop = 0;
        return { view, natural, menu: box(menu), scrolls: menu.scrollHeight > menu.clientHeight, overflow: getComputedStyle(menu).overflowY, rows };`);
      const at = JSON.stringify(seen);
      console.log(`E2E-CMD-033 at 200 px: ${at}`);
      assert.ok(seen.view.width <= 210 && seen.natural > seen.view.width - 8, `the control: the menu fits the view as it is, so this checks nothing — ${at}`);
      assert.ok(seen.menu.left >= 0 && seen.menu.top >= 0 && seen.menu.right <= seen.view.width && seen.menu.bottom <= seen.view.height, `the menu runs outside the view — ${at}`);
      assert.deepEqual(seen.rows.map((row) => row.text), ['Commit and Push', 'Commit and Force Push (with Lease)…'], `not the Commit menu — ${at}`);
      for (const row of seen.rows) {
        assert.ok(row.visible && row.hit, `"${row.text}" is not visible or is covered — ${at}`);
        assert.ok(row.height >= 24, `"${row.text}" is under 24 px — ${at}`);
      }
      assert.ok(seen.rows[1].lines > 1, `the long label does not wrap — ${at}`);
      if (seen.scrolls) assert.equal(seen.overflow, 'auto', `the menu is taller than its box and its rows do not scroll — ${at}`);
      // Reachable by the keys too: Down reaches the long one.
      await driver().actions().sendKeys(Key.ARROW_DOWN).perform();
      assert.equal(await evaluate('return document.activeElement?.textContent ?? null;'), 'Commit and Force Push (with Lease)…');
      await driver().actions().sendKeys(Key.ESCAPE).perform();
      await leaveWebview();
      await dragSideBar(-moved);
      moved = null;
    });
  });
});
