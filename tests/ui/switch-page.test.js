/**
 * E2E-BRN-025 — local changes in the way of a branch switch, as a page.
 *
 * @covers REQ-BRN-025
 *
 * The modal's **Show Files (N)…** opens a page listing
 * every changed file in two groups, each with Smart / Keep local / Force; a file shows the target's
 * version beside your copy and the page stays; Force asks first and its Cancel keeps every choice;
 * 480 px puts the list over an inline diff; each choice is a radio group the arrow keys move.
 * Escape closes the page and changes nothing. Shots in three themes, in
 * `.vscode-test/screenshots/` (not committed).
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { By, InputBox, Key, VSBrowser } = require('vscode-extension-tester');
const { closingKeys, ready, closeEditors, dismissModals, hidePanel, leaveWebview, runCommandByKeyboard, switchToWebviewWith, type, dragSideBar } = require('./support/chrome');
const { themedScreenshots } = require('./support/blame-columns');
const question = require('./support/question');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
/** Runs `script` inside the page, and comes back out. */
async function inPage(script, ...args) {
  await switchToWebviewWith('.sw-page');
  try {
    return await driver().executeScript(script, ...args);
  } finally {
    await leaveWebview();
  }
}
// Twelve files changed locally; sw-other changes the first nine (the mockup's 12 and 9).
const FILES = Array.from({ length: 12 }, (_, i) => `swp/file-${String(i + 1).padStart(2, '0')}.txt`);
const THEIRS = FILES.slice(0, 9);
const IGNORED = 'swp/keep.log';
const TIMEOUT = 30_000;
const SETTINGS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');

const MODAL = `
  const box = document.querySelector('.monaco-dialog-box');
  if (!box) return null;
  return { message: box.querySelector('.dialog-message-text')?.textContent ?? '', detail: box.querySelector('.dialog-message-detail')?.textContent ?? '',
    buttons: [...box.querySelectorAll('.monaco-button')].map((each) => each.textContent.trim()) };`;
const modal = () => driver().executeScript(MODAL);
const waitModal = (what) => driver().wait(async () => { const shown = await modal(); return shown?.message ? shown : false; }, 20_000, what);
async function press(label) {
  for (const button of await driver().findElements(By.css('.monaco-dialog-box .monaco-button'))) {
    if ((await driver().executeScript('return arguments[0].textContent.trim();', button)) === label) return button.click();
  }
  throw new Error(`no ${label} button`);
}
const QUICK = `
  const widget = document.querySelector('.quick-input-widget');
  if (!widget || widget.style.display === 'none' || widget.offsetParent === null) return null;
  return [...widget.querySelectorAll('.quick-input-list .monaco-list-row .label-name')].map((each) => each.textContent);`;

/** The page as drawn, read inside it. */
const READ = `
  const visible = (el) => !!el && el.getClientRects().length > 0;
  const groups = [...document.querySelectorAll('.sw-group')].map((group) => ({
    title: group.querySelector('.sw-gtitle')?.textContent ?? '',
    rows: [...group.querySelectorAll('.sw-row')].map((row) => ({
      name: row.querySelector('.sw-name')?.textContent ?? '',
      radios: [...row.querySelectorAll('[role="radio"]')].map((radio) => ({
        label: radio.textContent, checked: radio.getAttribute('aria-checked'), disabled: radio.getAttribute('aria-disabled'), tab: radio.tabIndex })),
      group: row.querySelector('[role="radiogroup"]')?.getAttribute('aria-label') ?? '',
      mark: row.querySelector('.sw-ignored')?.textContent ?? null,
      aside: row.querySelector('.sw-aside')?.textContent ?? null,
      asideTitle: row.querySelector('.sw-aside')?.title ?? null,
      asideLabel: row.querySelector('.sw-aside')?.getAttribute('aria-label') ?? null,
      status: row.querySelector('.sw-st')?.textContent ?? null,
      // Where the choice column ends: the radio group's right edge, or the ignored row's text's.
      choiceRight: (row.querySelector('[role="radiogroup"]') ?? row.querySelector('.sw-ign'))?.getBoundingClientRect().right ?? null,
      // The short text whole: nothing cut by an ellipsis.
      asideFits: (() => { const aside = row.querySelector('.sw-aside'); return aside ? aside.scrollWidth <= aside.clientWidth : null; })(),
    })),
  }));
  const files = document.querySelector('.sw-files')?.getBoundingClientRect();
  const diff = document.querySelector('.sw-diff')?.getBoundingClientRect();
  const sides = [...document.querySelectorAll('.sw-sides .sw-side')].filter(visible);
  return {
    tally: document.querySelector('.sw-tally')?.textContent ?? '',
    lead: document.querySelector('.rv-lead')?.textContent ?? '',
    ignoredNote: document.querySelector('.sw-note-ignored')?.textContent ?? null,
    groups,
    commands: [...document.querySelectorAll('.sw-commands .cmd')].map((line) => line.textContent).join('\\n'),
    path: document.querySelector('.sw-path')?.textContent ?? null,
    sides: sides.map((side) => ({ head: side.querySelector('.sw-side-h')?.textContent ?? '', text: side.querySelector('.sw-code')?.textContent ?? '' })),
    inline: visible(document.querySelector('.sw-inline')) ? document.querySelector('.sw-inline .sw-code')?.textContent ?? '' : null,
    note: document.querySelector('.sw-note')?.textContent ?? null,
    split: files && diff ? { filesRight: files.right, diffLeft: diff.left, filesBottom: files.bottom, diffTop: diff.top } : null,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    look: (() => {
      const style = (el) => el ? getComputedStyle(el) : null;
      const size = (el) => el ? { w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, color: style(el).color } : null;
      const note = document.querySelector('.sw-note');
      const title = document.querySelector('.rv-title');
      const bar = document.querySelector('.rv-toolbar')?.getBoundingClientRect();
      const tally = document.querySelector('.sw-tally')?.getBoundingClientRect();
      const cancel = document.querySelector('.rv-toolbar .rv-disc-red')?.getBoundingClientRect();
      const radios = [...(document.querySelector('.sw-row [role="radiogroup"]')?.querySelectorAll('[role="radio"]') ?? [])];
      const chosen = radios.find((radio) => radio.getAttribute('aria-checked') === 'true');
      const other = radios.find((radio) => radio.getAttribute('aria-checked') === 'false' && radio.getAttribute('aria-disabled') !== 'true');
      return {
        note: note ? { icon: size(note.querySelector('svg')), border: style(note).borderLeftWidth, borderColor: style(note).borderLeftColor,
          code: [...note.querySelectorAll('code')].map((each) => each.textContent),
          children: [...note.children].map((each) => each.tagName),
          codeLines: [...note.querySelectorAll('code')].map((each) => each.getClientRects().length) } : null,
        title: { tab: title?.tabIndex, focused: document.activeElement === title, outline: style(title)?.outlineStyle },
        rowIcon: size(document.querySelector('.sw-file svg')), dirColor: style(document.querySelector('.sw-dir'))?.color ?? null,
        buttons: [...document.querySelectorAll('.rv-toolbar button')].map((each) => [each.getAttribute('aria-label'), each.title]),
        bar: bar && tally && cancel ? { width: bar.width, body: document.body.clientWidth, tallyLeft: tally.left, tallyRight: tally.right, cancelLeft: cancel.left } : null,
        chosen: chosen ? { shadow: style(chosen).boxShadow, weight: style(chosen).fontWeight } : null,
        unchosen: other ? { shadow: style(other).boxShadow, weight: style(other).fontWeight } : null,
        badge: (() => { const mark = document.querySelector('.sw-ignored'); return mark ? { border: style(mark).borderTopColor, width: style(mark).borderTopWidth } : null; })(),
        page: style(document.body).backgroundColor,
        scroll: { window: window.scrollY, body: document.body.scrollTop, html: document.documentElement.scrollTop, barTop: bar?.top ?? null,
          bodyScrolls: document.body.scrollHeight > document.body.clientHeight && getComputedStyle(document.body).overflowY !== 'visible' },
      };
    })(),
    focused: document.activeElement?.getAttribute('role') === 'radio'
      ? { label: document.activeElement.textContent, group: document.activeElement.closest('[role="radiogroup"]')?.getAttribute('aria-label') } : null,
  };`;
const read = () => driver().executeScript(READ);
/** The contrast ratio (WCAG) of a computed `rgb()`/`rgba()` colour drawn over an opaque one. */
function contrast(fore, back) {
  const rgb = (text) => (text.match(/[\d.]+/g) ?? []).map(Number);
  const [r, g, b, alpha = 1] = rgb(fore);
  const under = rgb(back);
  // A see-through colour is drawn over the page: blend it first (transparent is the page itself, 1:1).
  const drawn = [r, g, b].map((each, i) => alpha * each + (1 - alpha) * under[i]);
  const lum = ([red, green, blue]) => [red, green, blue].map((each) => { const c = each / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; })
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [one, two] = [lum(drawn), lum(under)].sort((x, y) => y - x);
  return (one + 0.05) / (two + 0.05);
}
const pageOpen = async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label^="Switch to sw-other"]'))).length > 0;
/**
 * Whether the code box's Copy button covers any of the box's text: each text run's line boxes against
 * the button's box. `strip` first removes the box's right padding (the room kept for the button), the
 * control that shows this check can fail.
 */
const COPY_CLEAR = `
  const box = document.querySelector('.sw-commands .rv-code');
  const style = document.createElement('style');
  if (arguments[0]) { style.textContent = '.sw-commands .rv-code pre { padding-right: 8px !important; }'; document.head.append(style); }
  const button = box.querySelector('.rv-copy').getBoundingClientRect();
  const walker = document.createTreeWalker(box.querySelector('pre'), NodeFilter.SHOW_TEXT);
  const hits = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const line of range.getClientRects()) {
      if (line.width > 0 && line.left < button.right && line.right > button.left && line.top < button.bottom && line.bottom > button.top) hits.push(node.textContent.slice(0, 40));
    }
  }
  style.remove();
  return { hits, button: { left: Math.round(button.left), top: Math.round(button.top) } };`;
/** The commands scrolled to the top of the page, below the sticky toolbar, so the box's top edge shows. */
/** It scrolls the page's own document only: a scrollIntoView also scrolls the workbench's webview overlay, by 5 px. */
const SHOW_COMMANDS = `
  const down = document.querySelector('.sw-commands').getBoundingClientRect().top - (document.querySelector('.rv-toolbar').getBoundingClientRect().height + 8);
  window.scrollBy(0, down);`;
/** The workbench's webview overlay containers that are scrolled, as [class, scrollTop] (read from the main document). */
async function overlayScroll() {
  await driver().switchTo().defaultContent();
  return driver().executeScript(`return [...document.querySelectorAll('.webview-overlay-content')].filter((each) => each.scrollTop > 0)
    .map((each) => [each.className.toString(), each.scrollTop]);`);
}
async function copyClears(where) {
  const control = await driver().executeScript(COPY_CLEAR, true);
  assert.ok(control.hits.length > 0, `${where}: the control (no room kept) did not cover any text, so the check cannot fail`);
  const real = await driver().executeScript(COPY_CLEAR, false);
  assert.deepEqual(real.hits, [], `${where}: Copy covers text`);
}

const choiceOf = (seen, name) => seen.groups.flatMap((group) => group.rows).find((row) => row.name === name)?.radios.find((radio) => radio.checked === 'true')?.label;

describe('E2E-BRN-025 — local changes in the way of a branch switch, as a page', function () {
  this.timeout(300_000);
  let start;
  let home;
  let stashes;
  let resized = null;

  before(async () => {
    await ready();
    // The Branches view would ask in place of the dialog (REQ-NTF-021).
    await hidePanel();
    start = git('rev-parse', 'HEAD').trim();
    home = git('branch', '--show-current').trim();
    stashes = git('stash', 'list');
    mkdirSync(join(REPO, 'swp'), { recursive: true });
    for (const file of FILES) writeFileSync(join(REPO, file), 'one\ntwo\nthree\n');
    // One ignored file sw-other tracks: the switch would overwrite it, so the plan's step 1 sets it aside.
    writeFileSync(join(REPO, 'swp', '.gitignore'), '*.log\n');
    git('add', '--', 'swp');
    git('commit', '-qm', 'swp base');
    git('branch', 'sw-other');
    git('checkout', '-q', 'sw-other');
    for (const file of THEIRS) writeFileSync(join(REPO, file), 'theirs\ntwo\nthree\n');
    writeFileSync(join(REPO, IGNORED), 'theirs\n');
    git('add', '-f', '--', IGNORED);
    git('commit', '-qam', 'swp theirs');
    git('checkout', '-q', home);
    for (const file of FILES) writeFileSync(join(REPO, file), 'one\ntwo\nmine\n');
    writeFileSync(join(REPO, IGNORED), 'mine\n');
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    if (resized) await dragSideBar(-resized).catch(() => undefined);
    await dismissModals('after E2E-BRN-025');
    await closeEditors();
    git('checkout', '-q', '--force', home);
    git('reset', '-q', '--hard', start);
    git('clean', '-fdxq', '--', 'swp');
    git('branch', '-D', 'sw-other');
  });

  it('opens from the modal\'s Show Files: every file in two groups, Keep local off in the way', async () => {
    await runCommandByKeyboard('GongJuBao: Switch Branch');
    await InputBox.create(20_000);
    await type('sw-other');
    await driver().wait(async () => ((await driver().executeScript(QUICK)) ?? []).some((row) => row === 'sw-other'), 10_000, 'sw-other is not offered');
    await type(Key.ENTER);
    const shown = await waitModal('no local-changes dialog after switching to sw-other');
    // Ten: git names the nine and, with `--no-overwrite-ignore`, the ignored keep.log sw-other tracks.
    assert.ok(shown.buttons.includes('Show Files (10)…'), JSON.stringify(shown.buttons));
    await press('Show Files (10)…');
    await driver().wait(pageOpen, TIMEOUT, 'the switch page did not open');
    await switchToWebviewWith('.sw-page');
    const seen = await driver().wait(async () => { const now = await read(); return now.groups.length === 2 ? now : false; }, TIMEOUT, 'the page drawn');
    assert.equal(seen.tally, '12 files: 9 Smart · 3 Keep local · 0 Force · 1 ignored, set aside');
    // The page lists what the modal counted: the in-the-way group's ten rows are its ten.
    assert.deepEqual(seen.groups.map((group) => [group.title, group.rows.length]), [['In the way (10)', 10], ['Not in the way (3)', 3]]);
    const ignoredRow = seen.groups[0].rows.find((row) => row.name === 'keep.log');
    assert.ok(ignoredRow, `no row for the ignored keep.log: ${JSON.stringify(seen.groups[0].rows.map((row) => row.name))}`);
    assert.deepEqual([ignoredRow.mark, ignoredRow.radios.length, ignoredRow.group], ['ignored', 0, ''], 'marked ignored, no choice');
    // The short text on the row, the whole sentence its tooltip and accessible name; no status
    // letter, so the mark starts where the other rows' radio groups do; the lead names the ignored file.
    assert.equal(ignoredRow.aside, 'Set aside (step 1), then replaced');
    const sentence = 'Set aside in the ignored-files stash (step 1), then replaced by sw-other’s version';
    assert.deepEqual([ignoredRow.asideTitle, ignoredRow.asideLabel], [sentence, sentence]);
    assert.equal(ignoredRow.status, '', 'no status letter on the ignored row');
    // Sized to its text, after the empty status column, ending where the radio groups end (the page's mockup).
    const radioRight = seen.groups[0].rows[0].choiceRight;
    assert.ok(Math.abs(ignoredRow.choiceRight - radioRight) <= 1, `the row's text ends at ${ignoredRow.choiceRight}, the radio groups at ${radioRight}`);
    assert.equal(ignoredRow.asideFits, true, 'the short text is cut at full width');
    assert.equal(seen.lead, 'sw-other changes 9 of the 12 files you have changed, and 1 ignored file it tracks. Choose for each file what happens to your copy, then Apply.');
    for (const row of seen.groups[0].rows.filter((each) => each.mark === null)) {
      assert.deepEqual(row.radios.map((radio) => [radio.label, radio.checked, radio.disabled]),
        [['Smart', 'true', null], ['Keep local', 'false', 'true'], ['Force', 'false', null]], row.name);
    }
    for (const row of seen.groups[1].rows) assert.equal(row.radios.find((radio) => radio.checked === 'true')?.label, 'Keep local', row.name);
    assert.equal(seen.groups[0].rows[0].group, 'What happens to swp/file-01.txt');
    assert.match(seen.commands, /\$ git stash push --include-untracked -m 'gongjubao: update [^']*' -- ':\(literal\)swp\/file-01\.txt'/);
    assert.match(seen.commands, /\$ git switch --no-overwrite-ignore --end-of-options sw-other/);
    assert.match(seen.commands, /\$ git stash pop --index --end-of-options <step 2’s stash>/);
    assert.equal(git('branch', '--show-current').trim(), home, 'nothing runs before Apply');
    // The title takes focus on open and draws no ring; a 14 px file glyph in
    // descriptionForeground before each name; the discs named with their keys.
    assert.deepEqual([seen.look.title.tab, seen.look.title.focused, seen.look.title.outline], [-1, true, 'none'], JSON.stringify(seen.look.title));
    assert.ok(seen.look.rowIcon && seen.look.rowIcon.w === 14 && seen.look.rowIcon.color === seen.look.dirColor, `the row's file glyph: ${JSON.stringify(seen.look)}`);
    assert.deepEqual(seen.look.buttons, [['Cancel (Escape)', 'Cancel (Escape)'], ['Apply (Ctrl+Enter)', 'Apply (Ctrl+Enter)']]);
    await themedScreenshots(driver(), 'brn025-page');
    // "What Apply runs", scrolled into view: step 1 is the ignored file's stash, drawn word for word as the plan's argv.
    const first = await driver().executeScript(`
      ${SHOW_COMMANDS}
      return { comment: document.querySelector('.sw-comment')?.textContent ?? '', command: document.querySelector('.sw-commands .cmd')?.textContent ?? '' };`);
    const argv = ['stash', 'push', '--all', '-m', 'gongjubao: switch sw-other backup (ignored files)', '--', `:(literal)${IGNORED}`];
    // Shell-quoted, as the modal's commands: what a person pastes is the argv.
    assert.equal(first.command, `$ git stash push --all -m 'gongjubao: switch sw-other backup (ignored files)' -- ':(literal)${IGNORED}'`, 'step 1 as drawn');
    const words = first.command.slice(2).match(/(?:'[^']*'|[^\s'])+/g).map((word) => word.replace(/'([^']*)'/g, '$1'));
    assert.deepEqual(words, ['git', ...argv], 'step 1 read back as a shell would');
    assert.equal(first.comment, '# 1. The 1 ignored file sw-other tracks, which the switch would overwrite: kept in this stash, `git stash apply` brings it back');
    await copyClears('wide');
    await themedScreenshots(driver(), 'brn025-commands');
    await driver().executeScript('window.scrollTo(0, 0); document.body.scrollTo(0, 0);');
  });

  it('a file opens the target\'s version beside your copy, and the page stays', async () => {
    await driver().executeScript("document.querySelector('.sw-file').click();");
    const seen = await driver().wait(async () => { const now = await read(); return now.sides.length === 2 ? now : false; }, TIMEOUT, 'no diff beside the list');
    assert.equal(seen.path, 'swp/file-01.txt');
    assert.deepEqual(seen.sides.map((side) => side.head), ['sw-other', 'Your copy']);
    assert.match(seen.sides[0].text, /theirs/);
    assert.doesNotMatch(seen.sides[0].text, /mine/);
    assert.match(seen.sides[1].text, /mine/);
    assert.ok(seen.split && seen.split.diffLeft >= seen.split.filesRight - 1, `the diff is not beside the list: ${JSON.stringify(seen.split)}`);
    // The ignored row opens its diff as the others do: sw-other's keep.log beside yours.
    await driver().executeScript("[...document.querySelectorAll('.sw-row')].find((row) => row.querySelector('.sw-name')?.textContent === 'keep.log')?.querySelector('.sw-file')?.click();");
    const ignored = await driver().wait(async () => { const now = await read(); return now.path === 'swp/keep.log' && now.sides.length === 2 ? now : false; }, TIMEOUT, 'no diff for the ignored row');
    assert.match(ignored.sides[0].text, /theirs/);
    assert.match(ignored.sides[1].text, /mine/);
    assert.match(ignored.ignoredNote ?? '', /^An ignored file sw-other tracks: the switch would overwrite it/, 'the ignored row\'s note');
    // The shots show the page's top: no webview overlay of the workbench scrolled (a scrollIntoView in the page scrolls
    // the overlay's container too, and the frame's top 5 px went under the tabs, clipping the discs).
    assert.deepEqual(await overlayScroll(), [], 'a webview overlay is scrolled');
    await switchToWebviewWith('.sw-page');
    await themedScreenshots(driver(), 'brn025-ignored-diff');
    await driver().executeScript("document.querySelector('.sw-file').click();");
    await driver().wait(async () => (await read()).path === 'swp/file-01.txt', TIMEOUT, 'back on file-01');
    await leaveWebview();
    assert.ok(await pageOpen(), 'the page closed');
    await switchToWebviewWith('.sw-page');
    await themedScreenshots(driver(), 'brn025-diff');
  });

  it('each choice is a radio group: one Tab stop, the arrow keys move and choose, past the disabled one', async () => {
    const before = await read();
    for (const row of before.groups[0].rows.filter((each) => each.mark === null)) assert.deepEqual(row.radios.map((radio) => radio.tab), [0, -1, -1], `one Tab stop: ${row.name}`);
    await driver().executeScript("document.querySelector('.sw-row [role=\"radio\"][aria-checked=\"true\"]').focus();");
    await driver().actions().sendKeys(Key.ARROW_RIGHT).perform();
    const forced = await driver().wait(async () => { const now = await read(); return choiceOf(now, 'file-01.txt') === 'Force' ? now : false; }, TIMEOUT, 'ArrowRight did not choose Force');
    assert.deepEqual(forced.focused, { label: 'Force', group: 'What happens to swp/file-01.txt' }, 'the focus follows the choice');
    assert.equal(forced.tally, '12 files: 8 Smart · 3 Keep local · 1 Force · 1 ignored, set aside');
    assert.match(forced.commands, /-m 'gongjubao: force switch sw-other backup' -- ':\(literal\)swp\/file-01\.txt'/, 'Force moved the file to the backup stash');
    assert.doesNotMatch(forced.commands.split('\n').find((line) => line.includes('update')) ?? '', /file-01/, 'and out of the Smart stash');
    assert.match(forced.note ?? '', /^Force replaces your copy with sw-other's/);
    // The review page's warning note: a 16 px icon in the warning colour, a 2 px left border in it, the command as code.
    const note = forced.look.note;
    assert.ok(note?.icon && note.icon.w === 16 && note.icon.color === note.borderColor, `the note's icon: ${JSON.stringify(note)}`);
    assert.equal(note.border, '2px');
    assert.deepEqual(note.code, ['git stash apply']);
    // The icon and one text box: as flex items, each text run was a column of its own (seen in a shot).
    assert.deepEqual(note.children, ['svg', 'SPAN'], JSON.stringify(note));
    assert.deepEqual(note.codeLines, [1], 'the command breaks across lines');
    await driver().actions().sendKeys(Key.ARROW_RIGHT).perform();
    await driver().wait(async () => choiceOf(await read(), 'file-01.txt') === 'Smart', TIMEOUT, 'ArrowRight from Force did not wrap to Smart');
    await driver().actions().sendKeys(Key.ARROW_LEFT).perform();
    await driver().wait(async () => choiceOf(await read(), 'file-01.txt') === 'Force', TIMEOUT, 'ArrowLeft did not choose Force');
    await themedScreenshots(driver(), 'brn025-force');
  });

  it('Apply with a Force file asks first, and its Cancel returns to the page with every choice', async () => {
    // Ctrl+Enter is Apply, as its label says.
    await driver().executeScript("document.querySelector('.rv-title').focus();");
    await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.ENTER).keyUp(Key.CONTROL).perform();
    await leaveWebview();
    question.over({ PAGE: '.sw-page', inPage });
    const asked = await question.asked();
    assert.equal(asked.title, 'Discard your local changes to 1 file and switch?');
    assert.deepEqual(asked.files, ['swp/file-01.txt']);
    assert.match(asked.text, /Your changes go to the stash 'gongjubao: force switch sw-other backup' first/);
    assert.deepEqual(asked.buttons, ['Cancel', 'Discard and Switch']);
    assert.equal(await modal(), null, 'the page asks, not the dialog');
    if (process.env.E2E_SHOTS) {
      mkdirSync(process.env.E2E_SHOTS, { recursive: true });
      await question.shoot('dark-switch-page-force');
    }
    // Escape is the question's, not the page's.
    await question.press(Key.ESCAPE);
    await question.closed();
    question.over();
    assert.ok(await pageOpen(), 'the page closed on the confirmation\'s Cancel');
    await switchToWebviewWith('.sw-page');
    const kept = await read();
    assert.equal(choiceOf(kept, 'file-01.txt'), 'Force', 'the choice was kept');
    assert.equal(kept.tally, '12 files: 8 Smart · 3 Keep local · 1 Force · 1 ignored, set aside');
    assert.equal(git('branch', '--show-current').trim(), home, 'nothing was switched');
    assert.equal(git('stash', 'list'), stashes, 'nothing was stashed');
  });

  it('a group\'s "all:" links set every file in it, and the commands follow', async () => {
    await switchToWebviewWith('.sw-page');
    const all = (group, label) => driver().executeScript(
      "[...document.querySelectorAll('.sw-group')][arguments[0]].querySelectorAll('.sw-all .sw-link').forEach((each) => { if (each.textContent === arguments[1]) each.click(); });", group, label);
    const tally = (text) => driver().wait(async () => (await read()).tally === text, TIMEOUT, `the tally did not read ${text}`);
    await all(0, 'Force');
    await tally('12 files: 0 Smart · 3 Keep local · 9 Force · 1 ignored, set aside');
    const forced = await read();
    assert.ok(forced.groups[0].rows.filter((row) => row.mark === null).every((row) => choiceOf(forced, row.name) === 'Force'), 'every file in the way is on Force');
    assert.match(forced.commands, /backup' -- (':\(literal\)swp\/file-0\d\.txt' ?){9}/, 'the backup stash names the nine');
    assert.doesNotMatch(forced.commands, /gongjubao: update/, 'and there is no Smart stash');
    await all(1, 'Smart');
    await tally('12 files: 3 Smart · 0 Keep local · 9 Force · 1 ignored, set aside');
    await all(0, 'Smart');
    await all(1, 'Keep local');
    await tally('12 files: 9 Smart · 3 Keep local · 0 Force · 1 ignored, set aside');
  });

  it('in high contrast the chosen option is told apart by more than its fill, a chosen Force in the warning colour', async () => {
    await switchToWebviewWith('.sw-page');
    const original = readFileSync(SETTINGS, 'utf8');
    try {
      writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': 'Default High Contrast' }, null, 2));
      // The theme first, then the read: a read taken before the check can predate the switch (a 1 px ring).
      const seen = await driver().wait(async () =>
        (await driver().executeScript("return document.body.dataset.vscodeThemeKind ?? '';")).startsWith('vscode-high-contrast') && read(), TIMEOUT, 'the page did not turn high contrast');
      assert.ok(seen.look.chosen && seen.look.unchosen, JSON.stringify(seen.look));
      assert.notEqual(seen.look.chosen.shadow, seen.look.unchosen.shadow, `the same border: ${JSON.stringify(seen.look)}`);
      assert.match(seen.look.chosen.shadow, /0px 0px 0px 2px inset/, `not a 2 px inset ring: ${seen.look.chosen.shadow}`);
      assert.ok(Number(seen.look.chosen.weight) >= 600 && Number(seen.look.unchosen.weight) < 600, `the weights: ${JSON.stringify(seen.look)}`);
      // A chosen Force: the same ring, in the warning colour.
      await driver().executeScript("document.querySelector('.sw-row [role=\"radio\"][aria-checked=\"true\"]').focus();");
      await driver().actions().sendKeys(Key.ARROW_RIGHT).perform();
      const force = await driver().wait(async () => { const now = await read(); return choiceOf(now, 'file-01.txt') === 'Force' ? now : false; }, TIMEOUT, 'no Force');
      assert.match(force.look.chosen.shadow, /0px 0px 0px 2px inset/);
      assert.notEqual(force.look.chosen.shadow, seen.look.chosen.shadow, 'a chosen Force has the same ring colour as a chosen Smart');
      assert.equal(force.look.note?.borderColor && force.look.chosen.shadow.includes(force.look.note.borderColor), true, `Force's ring is not the warning colour: ${JSON.stringify(force.look)}`);
      await driver().actions().sendKeys(Key.ARROW_LEFT).perform();
      await driver().wait(async () => choiceOf(await read(), 'file-01.txt') === 'Smart', TIMEOUT, 'not back to Smart');
    } finally {
      writeFileSync(SETTINGS, original);
      await driver().sleep(1_500);
    }
  });

  it('in light the ignored badge has a visible edge', async () => {
    await switchToWebviewWith('.sw-page');
    const original = readFileSync(SETTINGS, 'utf8');
    try {
      writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': 'Default Light Modern' }, null, 2));
      // The theme first, then the read: a read taken before the check can predate the switch (a 1 px ring).
      const seen = await driver().wait(async () =>
        (await driver().executeScript("return document.body.dataset.vscodeThemeKind ?? '';")) === 'vscode-light' && read(), TIMEOUT, 'the page did not turn light');
      assert.ok(seen.look.badge, 'no ignored badge');
      assert.equal(seen.look.badge.width, '1px');
      // The edge against the page: not transparent, and at least 1.5:1 (Light Modern's panel border is about 1.2:1 on white).
      assert.ok(contrast(seen.look.badge.border, seen.look.page) >= 1.5, `the badge's edge does not show: ${JSON.stringify([seen.look.badge, seen.look.page, contrast(seen.look.badge.border, seen.look.page)])}`);
    } finally {
      writeFileSync(SETTINGS, original);
      await driver().sleep(1_500);
    }
  });

  it('at 480 px the list is over an inline diff, the toolbar spans it, and nothing scrolls sideways', async () => {
    // A real 480 px editor: the side bar's sash dragged until the page's frame is 480 px wide, not the page
    // narrowed from inside (Electron's driver cannot resize the window: Browser.getWindowForTarget is not there).
    await leaveWebview();
    const frame = () => driver().executeScript(`
      // A webview is an overlay outside the editor part in the DOM: the one drawn over the editor part.
      const editor = document.querySelector('.part.editor').getBoundingClientRect();
      const frames = [...document.querySelectorAll('iframe.webview')].map((each) => each.getBoundingClientRect())
        .filter((box) => box.width > 0 && box.left >= editor.left - 1 && box.right <= editor.right + 1 && box.top >= editor.top - 1 && box.bottom <= editor.bottom + 1);
      return frames.length ? Math.round(frames[0].width) : 0;`);
    const wide = await frame();
    await dragSideBar(wide - 480);
    resized = wide - 480;
    await driver().wait(async () => Math.abs((await frame()) - 480) <= 8, 5_000, `the editor did not narrow to 480 px (${wide} → ${await frame()})`);
    await switchToWebviewWith('.sw-page');
    const narrow = await driver().wait(async () => { const now = await read(); return now.inline !== null ? now : false; }, TIMEOUT, 'no inline diff at 480 px');
    assert.equal(narrow.sides.length, 0, 'the two sides are still drawn');
    assert.ok(narrow.split.diffTop >= narrow.split.filesBottom - 1, `the diff is not under the list: ${JSON.stringify(narrow.split)}`);
    assert.match(narrow.inline, /theirs/);
    assert.match(narrow.inline, /mine/);
    assert.ok(narrow.overflow <= 0, `the page scrolls sideways by ${narrow.overflow} px`);
    // The ignored row's short text whole at 480 px too: the name gives way.
    const narrowIgnored = narrow.groups[0].rows.find((row) => row.mark === 'ignored');
    assert.equal(narrowIgnored?.asideFits, true, `the short text is cut at 480 px: ${JSON.stringify(narrowIgnored)}`);
    // The commands break only between words: one box per argument, each on one line when it fits.
    const args = await driver().executeScript(`
      const pre = document.querySelector('.sw-commands pre');
      const width = pre.clientWidth;
      return [...pre.querySelectorAll('.cmd .arg')].map((arg) => ({ text: arg.textContent, lines: arg.getClientRects().length, fits: arg.scrollWidth <= width,
        tall: Math.round(arg.getBoundingClientRect().height) > Math.round(parseFloat(getComputedStyle(arg).lineHeight)) + 1 }));`);
    assert.ok(args.length > 10, `no .arg boxes: ${JSON.stringify(args)}`);
    const broken = args.filter((arg) => arg.tall && arg.text.length < 40);
    assert.deepEqual(broken, [], 'a short argument broke across lines');
    const bar = narrow.look.bar;
    assert.ok(bar && Math.abs(bar.width - bar.body) <= 1, `the toolbar does not span the page: ${JSON.stringify(bar)}`);
    assert.ok(bar.tallyLeft <= 16 && bar.tallyRight < bar.cancelLeft, `the tally is not at the left: ${JSON.stringify(bar)}`);
    await themedScreenshots(driver(), 'brn025-narrow');
    await driver().executeScript(SHOW_COMMANDS);
    await copyClears('480 px');
    await themedScreenshots(driver(), 'brn025-narrow-commands');
    await driver().executeScript('window.scrollTo(0, 0); document.body.scrollTo(0, 0);');
    await leaveWebview();
    await dragSideBar(-resized);
    resized = null;
    await switchToWebviewWith('.sw-page');
  });

  it('Escape closes the page and changes nothing', async () => {
    await switchToWebviewWith('.sw-page');
    await driver().executeScript("document.querySelector('.rv-title').focus();");
    await closingKeys(Key.ESCAPE);
    await driver().wait(async () => !(await pageOpen()), TIMEOUT, 'the page stayed open');
    assert.equal(await modal(), null, 'the modal came back');
    assert.equal(git('branch', '--show-current').trim(), home);
    assert.equal(git('stash', 'list'), stashes);
    assert.match(git('status', '--porcelain', '--', 'swp'), / M swp\/file-01\.txt/, 'the local change is where it was');
    assert.equal(readFileSync(join(REPO, IGNORED), 'utf8'), 'mine\n', 'the ignored file is as it was');
  });
});
