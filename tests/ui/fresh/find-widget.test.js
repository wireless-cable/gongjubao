/**
 * E2E-DIF-110 — the find widget of the diff and merge tabs, in a real window.
 *
 * @covers REQ-DIF-102, REQ-DIF-110, REQ-DIF-111, REQ-DIF-112
 *
 * E2E-DIF-102 holds Ctrl+F, the count, Enter and Escape. What this adds, with real key presses: the keys with the
 * focus in the find field and in the text (F3/Shift+F3, Alt+C/W/R/L, Ctrl+H), that CodeMirror's own search is
 * gone (one widget, no `.cm-search` panel), the widget moving to another column, Replace and Replace All with one
 * undo, Find in Selection, the matches on the change map, an invalid pattern, the history shared by two tabs, and
 * in the merge view Ctrl+H in Merged against a read-only column and Replace All leaving a conflict alone.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);
/** 40 lines, `needle` on lines 5, 20 and 35, with the lines named in `changes` (1-based) replaced. */
const text = (changes = {}) => Array.from({ length: 40 }, (_, index) =>
  changes[index + 1] ?? ([5, 20, 35].includes(index + 1) ? `a needle on line ${index + 1}` : `line ${index + 1}`)).join('\n') + '\n';
const driver = () => VSBrowser.instance.driver;
const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
const chord = (modifier, key) => driver().actions().keyDown(modifier).sendKeys(key).keyUp(modifier).perform();
const press = (key) => driver().actions().sendKeys(key).perform();
/** A widget field's text replaced by `value`, typed by real keys, and read back. */
async function typeInto(name, value) {
  const field = await driver().findElement(By.css(`.fw input[name=${name}]`));
  await field.click();
  await field.clear();
  await field.sendKeys(value);
  await driver().wait(async () => (await field.getAttribute('value')) === value, TIMEOUT, `the ${name} field did not take ${value}: ${await field.getAttribute('value')}`);
}

/** The widget, its column (by index among `arguments[0]`), each column's text and what the page shows of it. */
const READ = `
  const columns = [...document.querySelectorAll(arguments[0])];
  const fw = document.querySelector('.fw');
  const column = fw?.parentElement;
  const field = fw?.querySelector('input[name=search]');
  const active = document.activeElement;
  return {
    widgets: document.querySelectorAll('.fw').length,
    codeMirrorPanels: document.querySelectorAll('.cm-search, .cm-panels .cm-panel').length,
    column: columns.indexOf(column),
    placeholder: field?.placeholder ?? null,
    value: field?.value ?? null,
    count: fw?.querySelector('.cnt')?.textContent ?? null,
    spoken: fw?.querySelector('.cnt')?.getAttribute('aria-label') ?? null,
    focus: active?.getAttribute('name') ?? (active?.closest('.cm-content') ? 'text' : active?.className ?? null),
    toggleHidden: fw ? fw.querySelector('.tg').hidden : null,
    replaceShown: fw ? !fw.querySelector('.rep').hidden : null,
    message: fw && !fw.querySelector('.msg').hidden ? fw.querySelector('.msg').textContent : '',
    invalid: field?.getAttribute('aria-invalid') ?? null,
    pressed: fw ? Object.fromEntries([...fw.querySelectorAll('[aria-pressed]')].map((each) => [each.getAttribute('aria-label'), each.getAttribute('aria-pressed') === 'true'])) : {},
    columns: columns.map((each) => ({
      text: [...each.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\\n'),
      matches: each.querySelectorAll('.cm-searchMatch').length,
      ticks: each.querySelectorAll('.cmap-hit:not(.cmap-hit-current)').length,
      currentTicks: each.querySelectorAll('.cmap-hit-current').length,
      strips: each.querySelectorAll('.cmap').length,
      range: each.querySelectorAll('.cm-findRange').length,
    })),
  };`;

async function dismiss(...labels) {
  for (const label of labels) {
    for (const button of await driver().findElements(By.xpath(`//div[contains(@class,'monaco-dialog-box')]//a[normalize-space()="${label}"]`))) {
      await button.click().catch(() => undefined);
    }
  }
}

describe('E2E-DIF-110 — the find widget in a real window', function () {
  this.timeout(300_000);
  const COLUMNS = '#side-by-side .side-by-side-column';
  const read = async (step) => {
    const seen = await driver().executeScript(READ, COLUMNS);
    console.log(`E2E-DIF-110 ${step}: ${JSON.stringify({ ...seen, columns: seen.columns.map(({ text: _text, ...rest }) => rest) })}`);
    return seen;
  };
  const until = (step, test, message) => driver().wait(async () => { const seen = await driver().executeScript(READ, COLUMNS); return test(seen) ? seen : false; },
    TIMEOUT, message).catch(async (error) => { await read(`${step}, given up`); throw error; });
  const clickText = async (column) => (await driver().findElements(By.css(`${COLUMNS} .cm-content`)))[column].click();

  describe('the two-column diff', function () {
    const FILE = 'find-widget-side-by-side.txt';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('find widget: two columns');
      writeFileSync(join(SCRATCH, FILE), text({ 10: 'CHANGED 10' }));
      await ready();
      await closeEditors();
      await openInEditor(FILE, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .cm-editor');
    });
    after(async () => {
      await leaveWebview();
      await closeEditors().catch(() => undefined);
      await dismiss("Don't Save", 'Exit');
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('find widget: two columns done'); } catch { /* nothing */ }
    });

    it('takes the F3 key, Shift+F3 and Alt+C/W/R/L with the focus in the find field, and CodeMirror\'s own search is gone', async () => {
      await clickText(1);
      await chord(ctrl, 'f');
      await until('opened', (seen) => seen.focus === 'search', 'Ctrl+F gave the find field no focus');
      await press('needle');
      let seen = await until('typed', (now) => now.count === '3 results', 'not 3 results');
      assert.equal(seen.widgets, 1);
      assert.equal(seen.codeMirrorPanels, 0, 'CodeMirror\'s own search panel is there too');
      assert.equal(seen.column, 1);
      assert.equal(seen.placeholder, 'Find in Local', 'the field is not named after its column');
      await press(Key.F3);
      seen = await until('F3', (now) => now.count === '1 of 3', 'F3 in the field did not go to the first match');
      assert.equal(seen.spoken, "1 of 3 found for 'needle'");
      assert.equal(seen.columns[1].currentTicks, 1, 'the current match is not on the change map');
      assert.equal(seen.columns[1].ticks, 3, 'the matches are not on the change map');
      await chord(Key.SHIFT, Key.F3);
      await until('Shift+F3', (now) => now.count === '3 of 3', 'Shift+F3 in the field did not go back');
      for (const [key, label] of [['c', 'Match Case (Alt+C)'], ['w', 'Match Whole Word (Alt+W)'], ['r', 'Use Regular Expression (Alt+R)'], ['l', 'Find in Selection (Alt+L)']]) {
        await chord(Key.ALT, key);
        await until(`Alt+${key}`, (now) => now.pressed[label] === true, `Alt+${key.toUpperCase()} did not turn ${label} on`);
        await chord(Key.ALT, key);
        seen = await until(`Alt+${key} again`, (now) => now.pressed[label] === false, `Alt+${key.toUpperCase()} again did not turn it off`);
        assert.equal(seen.focus, 'search', `Alt+${key.toUpperCase()} took the focus from the field`);
      }
      // The control for "the field took them": the text is as it was, no `c`, `w`, `r` or `l` typed into it.
      assert.equal((await read('after the options')).value, 'needle');
      await press(Key.ESCAPE);
      seen = await until('Escape', (now) => now.widgets === 0, 'Escape did not close the widget');
      assert.equal(seen.focus, 'text', 'Escape did not give the focus back to the text');
      assert.equal(seen.columns[1].ticks + seen.columns[1].currentTicks, 0, 'the ticks stayed on the change map');
    });

    it('takes the F3 key and Ctrl+H with the focus in the text, and moves to the read-only column, which has no Replace', async () => {
      await clickText(1);
      await press(Key.F3);
      let seen = await until('F3 in the text', (now) => now.widgets === 1 && now.count === '1 of 3', 'F3 in the text did not open the widget at the first match');
      assert.equal(seen.focus, 'text', 'the F3 key in the text took the focus');
      await chord(ctrl, 'h');
      seen = await until('Ctrl+H', (now) => now.replaceShown && now.focus === 'replace', 'Ctrl+H did not open Replace with the focus in it');
      assert.equal(seen.toggleHidden, false);
      // Ctrl+F in HEAD's column: the one widget moves there with its query; no Toggle Replace, and Ctrl+H says why.
      await clickText(0);
      await chord(ctrl, 'f');
      seen = await until('moved', (now) => now.column === 0, 'the widget did not move to HEAD\'s column');
      assert.equal(seen.widgets, 1);
      assert.equal(seen.value, 'needle');
      assert.equal(seen.toggleHidden, true, 'Toggle Replace is shown in a read-only column');
      assert.equal(seen.replaceShown, false);
      assert.equal(seen.columns[1].ticks + seen.columns[1].currentTicks, 0, 'the working tree\'s change map kept the ticks');
      // HEAD's column has its own change map since: the ticks go on it (REQ-DIF-112).
      assert.equal(seen.columns[0].strips, 1, 'no strip in HEAD\'s column');
      assert.equal(seen.columns[0].ticks, 3);
      await clickText(0);
      await chord(ctrl, 'h');
      seen = await until('Ctrl+H read-only', (now) => now.message !== '', 'Ctrl+H in a read-only column said nothing');
      assert.match(seen.message, /^Replace is off: HEAD.* is read-only\.$/);
      assert.equal(seen.replaceShown, false);
      await press(Key.ESCAPE);
      seen = await until('closed in HEAD', (now) => now.widgets === 0, 'Escape did not close the widget');
      assert.equal(seen.columns[0].strips, 1, 'HEAD\'s change map went with the widget');
      assert.equal(seen.columns[0].ticks + seen.columns[0].currentTicks, 0, 'the ticks stayed on HEAD\'s change map');
    });

    it('limits the count to the selection with Find in Selection, and says why a pattern is invalid', async () => {
      await clickText(1);
      await chord(ctrl, Key.HOME);
      for (let line = 0; line < 9; line += 1) await chord(Key.SHIFT, Key.ARROW_DOWN);
      await chord(ctrl, 'f');
      await until('opened', (now) => now.focus === 'search', 'no focus in the field');
      // VS Code runs Select All in the page a round trip after an unprevented Ctrl+A, over what was typed since (the
      // field held `e`): counted here, so the race shows whatever the timing.
      await driver().executeScript(`
        const run = document.execCommand.bind(document);
        window.selectAlls = 0;
        document.execCommand = (command, ...rest) => { if (command === 'selectAll') window.selectAlls += 1; return run(command, ...rest); };`);
      await driver().actions().keyDown(ctrl).sendKeys('a').keyUp(ctrl).sendKeys('needle').perform();
      await until('typed', (now) => now.count === '3 results', 'not 3 results');
      await chord(Key.ALT, 'l');
      let seen = await until('in selection', (now) => now.count === '1 result', 'Find in Selection did not limit the count to lines 1–10');
      assert.ok(seen.columns[1].range >= 9, `the range is not drawn: ${seen.columns[1].range} lines`);
      assert.equal(seen.columns[1].ticks, 1, 'the change map shows matches outside the range');
      await chord(Key.ALT, 'l');
      await until('whole column', (now) => now.count === '3 results' && now.columns[1].range === 0, 'turning it off did not count the whole column');
      // An invalid pattern: the field says so, and the engine's message is under it.
      await chord(Key.ALT, 'r');
      await driver().actions().keyDown(ctrl).sendKeys('a').keyUp(ctrl).sendKeys('a(').perform();
      seen = await until('invalid', (now) => now.invalid === 'true', 'an invalid pattern did not mark the field');
      assert.match(seen.message, /Invalid regular expression/);
      await chord(Key.ALT, 'r');
      await press(Key.ESCAPE);
      assert.equal(await driver().executeScript('return window.selectAlls'), 0, 'VS Code ran Select All after Ctrl+A in the field');
    });

    it('replaces one match and then all of them in the working tree\'s column, and one Ctrl+Z gives them all back', async () => {
      await clickText(1);
      await chord(ctrl, 'h');
      await until('replace open', (now) => now.focus === 'replace', 'Ctrl+H gave the replace field no focus');
      // Shift+Tab to the find field, then the query; Tab back is not needed: Ctrl+H focuses replace again.
      await typeInto('search', 'needle');
      await typeInto('replace', 'pin');
      await press(Key.ENTER);
      let seen = await until('one replaced', (now) => (now.columns[1].text.match(/needle/g) ?? []).length === 2, 'Enter in the replace field replaced no match');
      assert.equal((seen.columns[1].text.match(/a pin on line/g) ?? []).length, 1);
      await driver().actions().keyDown(ctrl).keyDown(Key.ALT).sendKeys(Key.ENTER).keyUp(Key.ALT).keyUp(ctrl).perform();
      seen = await until('all replaced', (now) => !now.columns[1].text.includes('needle'), 'Ctrl+Alt+Enter left a match');
      assert.equal((seen.columns[1].text.match(/a pin on line/g) ?? []).length, 3);
      assert.equal(seen.count, 'No results');
      await press(Key.ESCAPE);
      await chord(ctrl, 'z');
      seen = await until('undone', (now) => (now.columns[1].text.match(/a pin on line/g) ?? []).length === 1, 'one Ctrl+Z did not undo Replace All as one step');
      await chord(ctrl, 'z');
      await until('undone twice', (now) => (now.columns[1].text.match(/needle/g) ?? []).length === 3, 'the second Ctrl+Z did not undo the single replace');
    });
  });

  describe('the merge view', function () {
    const FILE = 'find-widget-merge.txt';
    const BRANCH = 'find-widget-theirs';
    const MERGE = '#merge .side-by-side-column[role=region]:not(.mg-hidden)';
    const readMerge = (step) => driver().executeScript(READ, MERGE).then((seen) => {
      console.log(`E2E-DIF-110 merge ${step}: ${JSON.stringify({ ...seen, columns: seen.columns.map(({ text: _text, ...rest }) => rest) })}`);
      return seen;
    });
    const untilMerge = (step, test, message) => driver().wait(async () => { const seen = await driver().executeScript(READ, MERGE); return test(seen) ? seen : false; },
      TIMEOUT, message).catch(async (error) => { await readMerge(`${step}, given up`); throw error; });
    const clickMerge = async (column) => (await driver().findElements(By.css(`${MERGE} .cm-content`)))[column].click();
    before(async () => {
      // `needle` on lines 5 and 20 on every side; line 30 a conflict whose base text holds a third.
      writeFileSync(join(SCRATCH, FILE), text({ 30: 'a needle on line 30', 35: 'line 35' }));
      git('add', FILE);
      commit('find widget: base');
      git('checkout', '-q', '-B', BRANCH);
      writeFileSync(join(SCRATCH, FILE), text({ 30: 'THEIRS 30', 35: 'line 35' }));
      commit('find widget: theirs');
      git('checkout', '-q', '-');
      writeFileSync(join(SCRATCH, FILE), text({ 30: 'OURS 30', 35: 'line 35' }));
      commit('find widget: ours');
      try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
      assert.match(git('status', '--porcelain', '--', FILE), /^UU /, 'the control: the file is conflicted');
      await ready();
      await closeEditors();
      await openInEditor(FILE, TIMEOUT);
      const resolve = By.xpath("//*[normalize-space(text())='Resolve in Merge Editor']");
      await driver().wait(() => driver().findElement(resolve).then((button) => button.click()).then(() => true, () => false), TIMEOUT,
        'Resolve in Merge Editor to take a click');
      await switchToWebviewWith('#merge .mg-box');
    });
    after(async () => {
      await leaveWebview();
      await closeEditors().catch(() => undefined);
      await dismiss('Exit', "Don't Save");
      try { git('merge', '--abort'); } catch { /* none */ }
      try { git('branch', '-D', BRANCH); } catch { /* none */ }
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('find widget: merge done'); } catch { /* nothing */ }
    });

    it('opens Replace with Ctrl+H in Merged, not in a read-only column, and keeps the history of the other tab', async () => {
      await clickMerge(1);
      await chord(ctrl, 'f');
      let seen = await untilMerge('opened', (now) => now.focus === 'search', 'Ctrl+F in Merged gave the field no focus');
      assert.equal(seen.column, 1);
      assert.equal(seen.placeholder.startsWith('Find in '), true);
      // The history is the workspace's, so the diff tab's query is one Up away here.
      await press(Key.ARROW_UP);
      seen = await untilMerge('history', (now) => now.value !== '', 'Up gave no history in another tab');
      assert.equal(seen.value, 'needle', 'the history is not the one the diff tab kept');
      await chord(ctrl, 'h');
      seen = await untilMerge('Ctrl+H in Merged', (now) => now.replaceShown, 'Ctrl+H in Merged did not open Replace');
      assert.equal(seen.toggleHidden, false);
      await clickMerge(2);
      await chord(ctrl, 'h');
      seen = await untilMerge('Ctrl+H read-only', (now) => now.column === 2 && now.message !== '', 'Ctrl+H in a read-only column said nothing');
      assert.equal(seen.toggleHidden, true);
      assert.equal(seen.replaceShown, false);
      assert.match(seen.message, /^Replace is off: .* is read-only\.$/);
      await press(Key.ESCAPE);
    });

    it('leaves a match inside a conflict still open on Replace All in Merged, and says so', async () => {
      await clickMerge(1);
      await chord(ctrl, 'h');
      await untilMerge('replace open', (now) => now.focus === 'replace', 'Ctrl+H gave the replace field no focus');
      await typeInto('search', 'needle');
      let seen = await untilMerge('typed', (now) => now.count === '3 results', 'Merged does not hold three matches');
      await typeInto('replace', 'pin');
      await driver().actions().keyDown(ctrl).keyDown(Key.ALT).sendKeys(Key.ENTER).keyUp(Key.ALT).keyUp(ctrl).perform();
      seen = await untilMerge('all', (now) => /left inside a conflict/.test(now.message), 'Replace All did not say what it left');
      assert.equal(seen.message, 'Replaced 2; 1 left inside a conflict still open.');
      assert.equal((seen.columns[1].text.match(/a pin on line/g) ?? []).length, 2);
      assert.equal(seen.count, '1 result');
      await press(Key.ESCAPE);
    });
  });
});
