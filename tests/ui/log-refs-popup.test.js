/**
 * E2E-LOG-004 — the pointer on `+N` opens a popup with every ref of the commit, one on each line.
 *
 * @covers REQ-LOG-004, REQ-LOG-003, REQ-LOG-092
 *
 * In a rendered Log, with a real pointer: the place of the popup, its whole names, its menu and its copied text need
 * a layout and VS Code around the page. The 500 ms before it closes are held by the test: `holdClock` keeps the page's
 * timers of that length until the case runs them, so no case waits for time to pass. The fixture, newest first: HEAD,
 * a commit with 2 branches, one with 12 refs, one with a very long branch, then commits with 2 branches each, so that
 * the last row in view has a `+N` also.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { VSBrowser, Key } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, openGitPanel, rightClickInWebview, switchToWebviewWith } = require('./support/chrome');
const { openMenuLabels, closeOpenMenu } = require('./support/native-menu');
const { withTheme } = require('./support/blame-columns');

const TIMEOUT = 30_000;
const FILL = 16;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const SHOTS = resolve('.vscode-test', 'screenshots');
const LONG = 'popup/a-very-long-branch-name/that-needs-more-than-one-line-in-a-narrow-log/because-it-goes-on-and-on-and-on-to-the-end';
/** Two names that look the same when they are drawn as they are, and one that reads from right to left. */
const CODES = ['popup-codes/release', 'popup-codes/rel\u200base', 'popup-codes/a\u202eb'];
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});

const driver = () => VSBrowser.instance.driver;
const evaluate = (script, ...args) => driver().executeScript(script, ...args);
const row = (subject) => `[...document.querySelectorAll('.row')].find((each) => each.querySelector('.subject')?.textContent === '${subject}')`;
const moveTo = (element) => driver().actions().move({ origin: element }).perform();
const header = () => driver().findElement({ css: '#columns .col-subject' });
const isOpen = () => evaluate("return document.querySelector('.refs-popup') !== null;");
const waitClosed = (why) => driver().wait(async () => !(await isOpen()), 5_000, why);

/** The popup's box, its names with their own boxes, and the page's size. */
const POPUP = `
  const popup = document.querySelector('.refs-popup');
  if (!popup) return null;
  const box = (each) => { const r = each.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  return { ...box(popup), width: document.documentElement.clientWidth, height: document.documentElement.clientHeight,
    scrolls: popup.scrollHeight > popup.clientHeight + 1,
    names: [...popup.querySelectorAll('.chip')].map((chip) => ({ name: chip.dataset.name, kind: chip.dataset.kind, text: chip.textContent,
      glyph: getComputedStyle(chip.querySelector('.chip-text'), '::before').content, ...box(chip),
      colour: getComputedStyle(chip).color, tags: [...chip.querySelectorAll('*')].map((each) => each.localName).filter((each) => each !== 'span' && each !== 'wbr'),
      cut: [chip, chip.querySelector('.chip-text')].some((each) => getComputedStyle(each).webkitLineClamp !== 'none'
        || each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0 || each.scrollHeight > each.clientHeight + 1 && each.clientHeight > 0) })) };`;

/** Put the pointer on the `+N` of `subject`; the popup, once it is open. */
async function hover(subject) {
  // The popup of an earlier row can lie over this one's `+N`.
  await moveTo(await header());
  await evaluate("document.getElementById('scroller').dispatchEvent(new Event('scroll'));");
  await waitClosed('the popup of before stays');
  await moveTo(await evaluate(`return ${row(subject)}.querySelector('.chip.overflow');`));
  return driver().wait(() => evaluate(POPUP), 5_000, `no popup on the +N of ${subject}`);
}

/** Hold the page's timers of `delay` ms, those of the close: `pending` counts those that wait, `pass` runs them. */
const holdClock = (delay = 500) => evaluate(`
  window.heldDelay = arguments[0];
  if (!window.seenEvents) for (const name of ['pointerdown', 'click', 'contextmenu', 'blur', 'focus', 'copy']) {
    window.addEventListener(name, (event) => window.seenEvents.push([name, event.target.className ?? 'window', event.defaultPrevented].join(' ')), true);
  }
  window.seenEvents = [];
  if (window.heldClock) return;
  const real = { set: window.setTimeout, clear: window.clearTimeout };
  const waiting = new Map();
  let next = -1;
  window.setTimeout = (run, delay, ...rest) => {
    if (delay !== window.heldDelay) return real.set.call(window, run, delay, ...rest);
    waiting.set(next, run);
    return next--;
  };
  window.clearTimeout = (id) => { if (!waiting.delete(id)) real.clear.call(window, id); };
  window.heldClock = { waiting, real };`, delay);
const releaseClock = () => evaluate(`
  if (!window.heldClock) return;
  Object.assign(window, { setTimeout: window.heldClock.real.set, clearTimeout: window.heldClock.real.clear });
  for (const run of window.heldClock.waiting.values()) run();
  delete window.heldClock;`);
const pending = () => evaluate('return window.heldClock.waiting.size;');
/** What the page is, for a failure's message. */
const state = async () => JSON.stringify({ popup: await evaluate(POPUP), page: await evaluate(`return { events: window.seenEvents, focus: document.hasFocus(),
  selection: String(getSelection()), selected: [...document.querySelectorAll('.row[aria-selected=true] .subject')].map((each) => each.textContent),
  labels: [...document.querySelectorAll('.row')].slice(0, 5).map((each) => each.getAttribute('aria-label')) };`) });
const pass = () => evaluate('const { waiting } = window.heldClock; const runs = [...waiting.values()]; waiting.clear(); for (const run of runs) run();');

describe('E2E-LOG-004 — the refs behind +N, in a popup', function () {
  this.timeout(300_000);

  let start = '';
  let two = '';
  const branches = [];
  const tags = [];
  const commit = (subject) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
    'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', subject);
  const branch = (name, at = 'HEAD') => { git('branch', '-f', name, at); branches.push(name); };
  const tag = (name) => { git('tag', '-f', name); tags.push(name); };

  const toTop = () => evaluate("document.getElementById('scroller').scrollTop = 0;");

  before(async () => {
    start = git('rev-parse', 'HEAD').trim();
    for (let at = FILL; at > 0; at -= 1) {
      commit(`popup fill ${at}`);
      branch(`popup-fill/${at}-a`);
      branch(`popup-fill/${at}-b`);
    }
    commit('popup long');
    branch(LONG);
    branch('popup-long');
    commit('popup codes');
    for (const name of CODES) branch(name);
    commit('popup twelve');
    for (let at = 1; at <= 9; at += 1) branch(`popup-twelve/feature-${at}`);
    // A name that HTML would read as an element; Windows has no such file name.
    branch(process.platform === 'win32' ? 'popup-twelve/bold' : 'popup-twelve/<b>bold</b>');
    tag('popup-v1.0');
    tag('popup-v1.1');
    commit('popup two');
    branch('popup-two/one');
    branch('popup-two/two');
    two = git('rev-parse', 'HEAD').trim();
    commit('popup head');
    await ready();
    await openGitPanel();
    await openLogWebview();
    await toTop();
    await driver().wait(() => evaluate(`return Boolean(${row('popup two')}?.querySelector('.chip.overflow') && ${row('popup long')}?.querySelector('.chip.overflow'));`),
      TIMEOUT, 'the fixture is not in the Log');
  });

  beforeEach(async () => {
    await openLogWebview();
    await toTop();
    await holdClock();
  });

  afterEach(async function () {
    await openLogWebview();
    if (this.currentTest.state === 'failed') console.log(`E2E-LOG-004 failed with ${await state()}`);
    await releaseClock();
    await moveTo(await header());
    await evaluate("document.getElementById('scroller').dispatchEvent(new Event('scroll'));");
    // Escape clears a selection a case made (REQ-LOG-110), so that the details pane does not narrow the next case.
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
  });

  after(async () => {
    await leaveWebview();
    git('reset', '-q', '--soft', start);
    git('branch', '-D', ...branches);
    git('tag', '-d', ...tags);
  });

  it('lists every ref, one on each line, whole, in the chips\' order and colours; nothing moves', async () => {
    const cells = `return [...${row('popup twelve')}.querySelectorAll('[role=gridcell], .chip')].map((each) => JSON.stringify(each.getBoundingClientRect()));`;
    const before = await evaluate(cells);
    for (const [subject, count] of [['popup two', 2], ['popup twelve', 12], ['popup long', 2]]) {
      const seen = await hover(subject);
      const report = `${subject}: ${JSON.stringify(seen)}`;
      console.log(`E2E-LOG-004 ${report}`);
      const first = await evaluate(`const chip = ${row(subject)}.querySelector('.chip'); return { name: chip.dataset.name, colour: getComputedStyle(chip).color };`);
      const order = git('log', '-1', '--format=%D', '--decorate=full', '--all', `--grep=^${subject}$`).trim().split(', ').map((each) => each.replace(/^tag: /, '').replace(/^refs\/(heads|tags)\//, ''));
      assert.equal(order.length, count, report);
      assert.deepEqual(seen.names.map((each) => each.name), order, report);
      assert.deepEqual({ name: seen.names[0].name, colour: seen.names[0].colour }, first, `the first is the chip of the row: ${report}`);
      for (const [at, each] of seen.names.entries()) {
        assert.ok(!each.cut, `${each.name} is cut: ${report}`);
        assert.equal(each.text, each.name, report);
        assert.ok(each.glyph.length > 2, `no glyph: ${report}`);
        assert.deepEqual(each.tags, [], `a name was read as HTML: ${report}`);
        assert.ok(each.left >= seen.left && each.right <= seen.right, `${each.name} leaves the popup: ${report}`);
        if (at > 0) assert.ok(each.top >= seen.names[at - 1].bottom, `not one on each line: ${report}`);
      }
      assert.ok(seen.left >= 0 && seen.top >= 0 && seen.right <= seen.width && seen.bottom <= seen.height, `outside the window: ${report}`);
    }
    await moveTo(await evaluate(`return ${row('popup twelve')}.querySelector('.chip.overflow');`)).catch(() => undefined);
    assert.deepEqual(await evaluate(cells), before, 'the cells moved');
  });

  it('shows an invisible character of a name as its code, in the chips, the popup and the label of the row', async () => {
    const shown = { 'popup-codes/release': 'popup-codes/release', 'popup-codes/rel\u200base': 'popup-codes/rel⟨U+200B⟩ase', 'popup-codes/a\u202eb': 'popup-codes/a⟨U+202E⟩b' };
    const seen = await hover('popup codes');
    // The name itself stays as git has it: the menu of the chip acts on it.
    assert.deepEqual(Object.fromEntries(seen.names.map((each) => [each.name, each.text])), shown, JSON.stringify(seen));
    const drawn = await evaluate(`const row = ${row('popup codes')}; return { label: row.getAttribute('aria-label'),
      chips: [...row.querySelectorAll('[data-name]')].map((each) => [each.dataset.name, each.textContent]) };`);
    assert.ok(drawn.chips.length > 0 && drawn.chips.every(([name, text]) => text.endsWith(` ${shown[name]}`)), JSON.stringify(drawn));
    for (const text of Object.values(shown)) assert.ok(drawn.label.includes(text), JSON.stringify(drawn));
  });

  it('opens for a pointer that stays on +N, and not for one that only crosses it', async () => {
    await moveTo(await header());
    await holdClock(150);
    const more = () => evaluate(`return ${row('popup two')}.querySelector('.chip.overflow');`);
    await moveTo(await more());
    await driver().wait(async () => (await pending()) === 1, 5_000, 'no popup waits with the pointer on +N');
    assert.ok(!(await isOpen()), 'open at once');
    await moveTo(await header());
    await driver().wait(async () => (await pending()) === 0, 5_000, 'the popup still waits after the pointer left');
    assert.ok(!(await isOpen()), 'open for a pointer that crossed +N');
    await moveTo(await more());
    await driver().wait(async () => (await pending()) === 1, 5_000, 'no popup waits after the pointer came back');
    await pass();
    assert.ok(await isOpen(), 'not open after its 150 ms');
  });

  it('opens above the chip where there is no room below', async () => {
    const subject = await evaluate(`const list = document.getElementById('scroller').getBoundingClientRect();
      return [...document.querySelectorAll('.row')].filter((each) => each.querySelector('.chip.overflow') && each.getBoundingClientRect().bottom <= list.bottom)
        .sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0].querySelector('.subject').textContent;`);
    const seen = await hover(subject);
    const chip = await evaluate(`const r = ${row(subject)}.querySelector('.chip.overflow').getBoundingClientRect(); return { top: r.top, bottom: r.bottom };`);
    const height = seen.bottom - seen.top;
    assert.ok(chip.bottom + height > seen.height, `there is room below, so the case did not run: ${JSON.stringify({ seen, chip })}`);
    assert.ok(seen.bottom <= chip.top + 0.5 && seen.top >= 0, `not above its chip: ${JSON.stringify({ seen, chip })}`);
  });

  it('scrolls inside when the names need more height than it has', async () => {
    await hover('popup twelve');
    // The window made as short as 160 px for the popup, by its own limit.
    await evaluate("const style = document.createElement('style'); style.id = 'short-popup'; style.textContent = '.refs-popup { max-height: 160px !important; }'; document.head.append(style);");
    try {
      const last = await evaluate(`const popup = document.querySelector('.refs-popup'); popup.scrollTop = 10000;
        const chip = [...popup.querySelectorAll('.chip')].at(-1).getBoundingClientRect(); const own = popup.getBoundingClientRect();
        return { scrolled: popup.scrollTop, visible: chip.bottom <= own.bottom && chip.top >= own.top };`);
      assert.ok(last.scrolled > 0 && last.visible, `the last name is not reached: ${JSON.stringify(last)}`);
      assert.ok(await isOpen(), 'its own scroll closed it');
    } finally {
      await evaluate("document.getElementById('short-popup')?.remove();");
    }
  });

  it('stays while the pointer is in it, and closes 500 ms after the pointer left it and +N', async () => {
    await hover('popup two');
    assert.equal(await pending(), 0, 'a close waits with the pointer on +N');
    await moveTo(await driver().findElement({ css: '.refs-popup .chip:last-child' }));
    await pass();
    assert.ok(await isOpen(), 'closed with the pointer in it');
    await moveTo(await header());
    await driver().wait(async () => (await pending()) === 1, 5_000, 'no close waits after the pointer left');
    assert.ok(await isOpen(), 'closed before the 500 ms passed');
    await moveTo(await driver().findElement({ css: '.refs-popup .chip:last-child' }));
    await driver().wait(async () => (await pending()) === 0, 5_000, 'the close still waits after the pointer came back');
    assert.ok(await isOpen());
    await moveTo(await header());
    await driver().wait(async () => (await pending()) === 1, 5_000, 'no close waits after the second leave');
    await pass();
    assert.ok(!(await isOpen()), 'open after the 500 ms');
  });

  it('closes at once on Escape, a click outside, a scroll of the Log and a change of the rows', async () => {
    // The Escape is the popup's: the selected commit stays selected.
    await (await evaluate(`return ${row('popup head')}.querySelector('.subject');`)).click();
    const selected = () => evaluate("return document.querySelectorAll('.row[aria-selected=true]').length;");
    await driver().wait(async () => (await selected()) === 1, 5_000, 'nothing selected');
    await hover('popup two');
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    await waitClosed('open after Escape');
    assert.equal(await selected(), 1, 'the Escape cleared the selection too');

    await hover('popup two');
    await driver().actions().move({ origin: await header() }).press().release().perform();
    await waitClosed('open after a click outside');

    await hover('popup two');
    await evaluate("document.getElementById('scroller').scrollTop = 30;");
    await waitClosed('open after a scroll');
    await toTop();

    await hover('popup two');
    // The pointer in the popup: on `+N`, the row drawn again opens it afresh at once, with the new refs.
    await moveTo(await driver().findElement({ css: '.refs-popup .chip:last-child' }));
    // A reload that draws other rows again leaves the popup open.
    branch('popup-head');
    await driver().wait(() => evaluate(`return ${row('popup head')}.getAttribute('aria-label').includes('popup-head');`), TIMEOUT, 'the Log does not show the new branch');
    assert.ok(await isOpen(), 'closed by a change of another commit');
    branch('popup-two/three', two);
    await driver().wait(async () => !(await isOpen()), TIMEOUT, 'open over a commit whose refs changed');
    const seen = await hover('popup two');
    assert.equal(seen.names.length, 3, JSON.stringify(seen));
    assert.equal(await pending(), 0);
  });

  it('is reached from the chip beside it, also when the strip of that chip covers +N', async () => {
    await moveTo(await header());
    const chip = await evaluate(`return ${row('popup long')}.querySelector('.chip[data-name]');`);
    await moveTo(chip);
    const covered = () => evaluate(`const row = ${row('popup long')}; const more = row.querySelector('.chip.overflow');
      return { strip: getComputedStyle(row.querySelector('.refs-full')).visibility, right: row.querySelector('.refs-full').getBoundingClientRect().right,
        more: more.getBoundingClientRect().left, opacity: getComputedStyle(more).opacity };`);
    const seen = await driver().wait(async () => { const now = await covered(); return now.strip === 'visible' ? now : null; }, 5_000, 'no strip on the chip');
    assert.ok(seen.right > seen.more + 1, `the strip does not cover +N, so the case did not run: ${JSON.stringify(seen)}`);
    assert.equal(seen.opacity, '0', `+N is drawn over the name: ${JSON.stringify(seen)}`);
    assert.ok(!(await isOpen()), 'the popup opened on the chip');
    await moveTo(await evaluate(`return ${row('popup long')}.querySelector('.chip.overflow');`));
    await driver().wait(isOpen, 5_000, 'no popup from the chip beside +N');
    assert.equal((await covered()).strip, 'hidden', 'the strip stays on +N');
  });

  it('has the menu of the chip on each name, and stays open below it', async () => {
    await moveTo(await header());
    await rightClickInWebview('.row .chip[data-kind=localBranch]');
    await leaveWebview();
    const onChip = await openMenuLabels('a local branch\'s chip');
    await closeOpenMenu();
    await openLogWebview();
    // The page has the keyboard, as after the press of a real right-click.
    await (await header()).click();
    await hover('popup two');
    await moveTo(await driver().findElement({ css: ".refs-popup .chip[data-name='popup-two/one']" }));
    // Dispatched: the release of a real right-click lands on the menu, which is drawn at the pointer, and closes it.
    await rightClickInWebview(".refs-popup .chip[data-name='popup-two/one']");
    await leaveWebview();
    const labels = await openMenuLabels('a name in the popup');
    assert.deepEqual(labels, onChip);
    // The pointer onto the menu, out of the page.
    await driver().actions().move({ x: 5, y: 5 }).perform();
    // Not `openLogWebview`: it gives the Git panel the focus, which closes the menu.
    await switchToWebviewWith('.refs-popup');
    // WebDriver's pointer outside the frame sends the page no leave, as a hand's does.
    await evaluate("document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));");
    await pass();
    assert.ok(await isOpen(), 'the popup closed below its menu');
    assert.equal(await pending(), 0, 'a close waits while the menu is open');
    await leaveWebview();
    assert.ok((await openMenuLabels('a name in the popup')).length > 0, 'the menu is gone, so the case did not run');
    await closeOpenMenu();
    await openLogWebview();
    await moveTo(await header());
    await driver().wait(async () => (await pending()) === 1, 5_000, 'the popup stays for good after its menu closed');
    await pass();
    assert.ok(!(await isOpen()));
  });

  it('gives its names to the clipboard, without the glyph', async () => {
    await hover('popup two');
    const name = await driver().findElement({ css: ".refs-popup .chip[data-name='popup-two/one'] .chip-text" });
    const width = (await name.getRect()).width;
    // A drag over the name, from its glyph to its end.
    await driver().actions().move({ origin: name, x: Math.ceil(-width / 2) + 1, y: 0 }).press()
      .move({ origin: name, x: Math.floor(width / 2) - 1, y: 0 }).release().perform();
    assert.ok(await isOpen(), 'the drag closed it');
    assert.equal(await evaluate("return document.querySelectorAll('.row[aria-selected=true]').length;"), 0, 'the drag selected the commit');
    assert.equal(await evaluate('return String(getSelection());'), 'popup-two/one');
    // The press above gave the page the keyboard, and VS Code learns that by a message which nothing in the window
    // shows: until then its Copy does nothing. So the key is pressed until the page copies, as `v` below.
    await driver().wait(async () => {
      await driver().actions().keyDown(Key.CONTROL).sendKeys('c').keyUp(Key.CONTROL).perform();
      return evaluate("return window.seenEvents.some((each) => each.startsWith('copy '));");
    }, 10_000, 'Ctrl+C copied nothing');
    await evaluate("const field = document.createElement('textarea'); field.id = 'paste-here'; document.body.append(field); field.focus();");
    try {
      const pasted = await driver().wait(async () => {
        await driver().actions().keyDown(Key.CONTROL).sendKeys('v').keyUp(Key.CONTROL).perform();
        return evaluate("return document.getElementById('paste-here').value;");
      }, 10_000, 'nothing was pasted');
      assert.ok(pasted.startsWith('popup-two/one') && !pasted.includes('⎇'), `pasted ${JSON.stringify(pasted)}`);
    } finally {
      await evaluate("document.getElementById('paste-here')?.remove();");
    }
  });

  it('selects the commit on a click, as the chip does', async () => {
    await hover('popup two');
    await (await driver().findElement({ css: ".refs-popup .chip[data-name='popup-two/two']" })).click();
    await driver().wait(() => evaluate(`return ${row('popup two')}.getAttribute('aria-selected') === 'true';`), 5_000, 'the click did not select the commit');
    assert.ok(await isOpen(), 'the click closed it, so a double click could not select a word');
  });

  it('says before the subject how many parents of a commit the graph does not draw', async () => {
    // The largest number that is drawn is 500. One parent named 502 times makes the same segments as 502 commits.
    const person = 'GongJuBao Tests <tests@gongjubao.invalid>';
    const now = Math.floor(Date.now() / 1000);
    const text = `tree ${git('rev-parse', 'HEAD^{tree}').trim()}\n${`parent ${two}\n`.repeat(502)}author ${person} ${now} +0000\ncommitter ${person} ${now} +0000\n\npopup many parents\n`;
    const many = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--literally', '--stdin'], { cwd: SCRATCH, input: text, encoding: 'utf8' }).trim();
    branch('popup-many', many);
    const seen = await driver().wait(() => evaluate(`const found = [...document.querySelectorAll('.row')].find((each) => each.querySelector('.subject')?.textContent.includes('popup many parents'));
      return found ? { subject: found.querySelector('.subject').textContent, label: found.getAttribute('aria-label') } : null;`), TIMEOUT, 'the commit is not in the Log');
    assert.equal(seen.subject, '2 parents not drawn popup many parents');
    assert.ok(seen.label.includes('2 parents not drawn'), JSON.stringify(seen));
  });

  it('a shot of each in dark and light', async () => {
    mkdirSync(SHOTS, { recursive: true });
    for (const [label, theme] of [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern']]) {
      await releaseClock();
      await leaveWebview();
      await withTheme(driver(), theme, async () => {
        await openLogWebview();
        await driver().wait(() => evaluate(`const { vscodeThemeName, vscodeThemeId } = document.body.dataset;
          return [vscodeThemeName, vscodeThemeId].some((each) => each === '${theme}' || each === '${theme.replace(/^Default /, '')}') && Boolean(${row('popup long')});`), TIMEOUT, `no ${theme}`);
        for (const [name, subject] of [['2', 'popup fill 1'], ['12', 'popup twelve'], ['long', 'popup long']]) {
          const seen = await hover(subject);
          console.log(`E2E-LOG-004 ${label} ${name}: the page is ${seen.width} x ${seen.height}`);
          writeFileSync(join(SHOTS, `refs-popup-${label}-${name}.png`), await driver().takeScreenshot(), 'base64');
        }
        await leaveWebview();
      });
      await openLogWebview();
    }
  });
});
