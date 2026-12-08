/**
 * E2E-DIF-116 — Ctrl+A and Ctrl+C in the read-only columns of the diff, merge and three-pane tabs.
 * E2E-DIF-117 — their background tint, in dark, light and high contrast.
 *
 * @covers REQ-DIF-116, REQ-DIF-117
 *
 * In a read-only column Ctrl+A must select the text, not the page (line numbers, gutter, title, scrollbar). A read-only
 * CodeMirror column that is `contenteditable=false` takes no focus, and VS Code's frame answers the key with
 * `document.execCommand('selectAll')` on the page. Here, with real keys: a click in the read-only column gives
 * it the focus, Ctrl+A selects exactly its text, VS Code runs no Select All after it, Ctrl+C copies the text without
 * line numbers, typing changes nothing, and Ctrl+A with a toolbar button focused selects the column last used.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { By, Key, VSBrowser, until: located } = require('vscode-extension-tester');
const { ready, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, compareWithStaged } = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');
const { themedScreenshots, withTheme } = require('../support/blame-columns');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);
const text = (changes = {}) => Array.from({ length: 12 }, (_, index) => changes[index + 1] ?? `line ${index + 1}`).join('\n') + '\n';
const driver = () => VSBrowser.instance.driver;
const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
const chord = (modifier, key) => driver().actions().keyDown(modifier).sendKeys(key).keyUp(modifier).perform();
const trim = (value) => value.replace(/\n+$/, '');

/** Counts VS Code's late Select All and keeps what a copy put on the clipboard (as E2E-DIF-110 counts it). */
const WATCH = `
  const run = document.execCommand.bind(document);
  window.selectAlls = 0;
  window.copied = null;
  document.execCommand = (command, ...rest) => { if (command === 'selectAll') window.selectAlls += 1; return run(command, ...rest); };
  // CodeMirror writes its copy into the event; a plain page's copy is the selection's text, which the browser writes after.
  document.addEventListener('copy', (event) => { window.copied = event.clipboardData.getData('text/plain') || getSelection().toString(); });`;

/** The columns (`arguments[0]`), the focus, the selection and what was copied. */
const READ = `
  const columns = [...document.querySelectorAll(arguments[0])];
  return {
    selection: getSelection().toString(),
    focus: columns.findIndex((column) => column.contains(document.activeElement)),
    selectAlls: window.selectAlls ?? null,
    copied: window.copied ?? null,
    columns: columns.map((column) => ({
      text: [...column.querySelectorAll('.cm-line, .tw-text')].map((line) => line.textContent).join('\\n'),
      title: column.querySelector('.tw-title, .tw-head')?.textContent ?? '',
      numbers: [...column.querySelectorAll('.cm-gutterElement, .tw-no')].map((each) => each.textContent).filter(Boolean).slice(0, 3),
    })),
  };`;

/** Ctrl+A in column `at`, after a click on `click` (its text), then Ctrl+C: the selection and the copy are the text. */
async function selectAllIn(columns, click, at, label) {
  await driver().executeScript(WATCH);
  await (await driver().findElements(By.css(click)))[at].click();
  await chord(ctrl, 'a');
  const seen = await driver().wait(async () => {
    const now = await driver().executeScript(READ, columns);
    return now.selection.length > 0 ? now : false;
  }, TIMEOUT, `${label}: Ctrl+A selected nothing`);
  await chord(ctrl, 'c');
  // The late Select All comes a round trip after the key; given time to arrive, so a pass is not a race won.
  await driver().sleep(500);
  const after = await driver().executeScript(READ, columns);
  const column = seen.columns[at];
  assert.equal(seen.focus, at, `${label}: the column did not take the focus`);
  assert.equal(trim(seen.selection), trim(column.text), `${label}: Ctrl+A did not select exactly the column's text`);
  assert.ok(!seen.selection.includes(column.title), `${label}: the selection holds the title`);
  assert.equal(after.selectAlls, 0, `${label}: VS Code ran Select All on the page after Ctrl+A`);
  assert.equal(trim(after.copied ?? ''), trim(column.text), `${label}: Ctrl+C did not copy the text alone`);
  return after;
}

describe('E2E-DIF-116 — Ctrl+A in a read-only column selects its text', function () {
  this.timeout(300_000);

  describe('the two-column diff, Staged against Local (no staging boxes)', function () {
    const FILE = 'read-only-side-by-side.txt';
    const COLUMNS = '#side-by-side .side-by-side-column';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('read-only columns: two columns');
      writeFileSync(join(SCRATCH, FILE), text({ 4: 'CHANGED 4' }));
      await ready();
      await closeEditors();
      await openInEditor(FILE, TIMEOUT);
      await compareWithStaged(FILE);
      await switchToWebviewWith('#side-by-side .cm-editor');
    });
    after(async () => {
      await leaveWebview();
      await closeEditors().catch(() => undefined);
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('read-only columns: two columns done'); } catch { /* nothing */ }
    });

    it('selects and copies the read-only column\'s text alone, and typing there changes nothing', async () => {
      const seen = await selectAllIn(COLUMNS, `${COLUMNS} .cm-content`, 0, 'Staged');
      assert.equal(await driver().executeScript(`return document.querySelectorAll('${COLUMNS} .cm-content')[0].getAttribute('aria-readonly')`), 'true');
      await driver().actions().sendKeys('x', Key.BACK_SPACE, Key.ENTER).perform();
      await driver().sleep(300);
      assert.equal((await driver().executeScript(READ, COLUMNS)).columns[0].text, seen.columns[0].text, 'typing changed the read-only column');
    });

    it('selects the column last used when Ctrl+A comes with a toolbar button focused', async () => {
      await driver().executeScript(WATCH);
      await (await driver().findElements(By.css(`${COLUMNS} .cm-content`)))[0].click();
      await driver().executeScript("document.querySelector('.tw-toolbar button').focus();");
      await chord(ctrl, 'a');
      await driver().sleep(500);
      const seen = await driver().executeScript(READ, COLUMNS);
      assert.equal(trim(seen.selection), trim(seen.columns[0].text), 'Ctrl+A outside the columns did not select the column last used');
      assert.equal(seen.selectAlls, 0, 'VS Code ran Select All on the page');
    });
  });

  describe('the merge view, Yours and Theirs', function () {
    const FILE = 'read-only-merge.txt';
    const BRANCH = 'read-only-theirs';
    const COLUMNS = '#merge .side-by-side-column[role=region]:not(.mg-hidden)';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('read-only columns: base');
      git('checkout', '-q', '-B', BRANCH);
      writeFileSync(join(SCRATCH, FILE), text({ 6: 'THEIRS 6' }));
      commit('read-only columns: theirs');
      git('checkout', '-q', '-');
      writeFileSync(join(SCRATCH, FILE), text({ 6: 'OURS 6' }));
      commit('read-only columns: ours');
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
      for (const label of ['Exit', "Don't Save"]) {
        for (const button of await driver().findElements(By.xpath(`//div[contains(@class,'monaco-dialog-box')]//a[normalize-space()="${label}"]`))) {
          await button.click().catch(() => undefined);
        }
      }
      try { git('merge', '--abort'); } catch { /* none */ }
      try { git('branch', '-D', BRANCH); } catch { /* none */ }
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('read-only columns: merge done'); } catch { /* nothing */ }
    });

    it('selects and copies Yours, then Theirs, each alone', async () => {
      await selectAllIn(COLUMNS, `${COLUMNS} .cm-content`, 0, 'Yours');
      await selectAllIn(COLUMNS, `${COLUMNS} .cm-content`, 2, 'Theirs');
    });
  });

  describe('the three-pane view', function () {
    const FILE = 'read-only-three.txt';
    const COLUMNS = '#three-way .tw-pane';
    before(async () => {
      writeFileSync(join(SCRATCH, FILE), text());
      git('add', FILE);
      commit('read-only columns: three panes');
      writeFileSync(join(SCRATCH, FILE), text({ 3: 'STAGED 3' }));
      git('add', FILE);
      writeFileSync(join(SCRATCH, FILE), text({ 3: 'STAGED 3', 9: 'LOCAL 9' }));
      await ready();
      await closeEditors();
      await fromChangesRow(FILE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
      await driver().wait(located.elementLocated(By.css(`.tabs-container .tab[aria-label^="Three versions of ${FILE}"]`)), TIMEOUT, 'the three-pane tab');
      await switchToWebviewWith('#three-way .tw-toolbar');
    });
    after(async () => {
      await leaveWebview();
      await closeEditors().catch(() => undefined);
      rmSync(join(SCRATCH, FILE), { force: true });
      try { git('rm', '-q', '--cached', '--', FILE); commit('read-only columns: three panes done'); } catch { /* nothing */ }
    });

    it('selects and copies one pane\'s text, without its line numbers', async () => {
      const seen = await selectAllIn(COLUMNS, `${COLUMNS} .tw-scroll`, 0, 'HEAD pane');
      assert.ok(seen.columns[0].numbers.length > 0, 'the control: the pane shows line numbers');
      assert.ok(!/^1\s*line 1/m.test(seen.copied ?? ''), `the copy holds the line numbers: ${JSON.stringify(seen.copied)}`);
    });
  });
});

/**
 * The tint as the page paints it: each column's editor and gutter background (a gradient of the tint over the
 * editor's colour), its outline, and probes painted from the variables it should come from.
 */
const TINT = `
  const probe = (value) => { const p = document.createElement('div'); p.style.color = value; document.body.appendChild(p);
    const seen = getComputedStyle(p).color; p.remove(); return seen; };
  return {
    tint: probe('var(--vscode-gongjubao-readOnlyBackground)'),
    editor: probe('var(--vscode-editor-background)'),
    border: probe('var(--vscode-contrastBorder, transparent)'),
    columns: [...document.querySelectorAll('#side-by-side .side-by-side-column')].map((column) => {
      const editor = getComputedStyle(column.querySelector('.cm-editor'));
      const gutter = getComputedStyle(column.querySelector('.cm-gutters'));
      return { ro: column.classList.contains('side-by-side-ro'), image: editor.backgroundImage, colour: editor.backgroundColor,
        gutter: gutter.backgroundImage, outline: editor.outlineStyle + ' ' + editor.outlineColor };
    }),
  };`;

describe('E2E-DIF-117 — a read-only column is tinted, the working tree is not', function () {
  this.timeout(300_000);
  const FILE = 'read-only-tint.txt';
  before(async () => {
    writeFileSync(join(SCRATCH, FILE), text());
    git('add', FILE);
    commit('read-only tint');
    writeFileSync(join(SCRATCH, FILE), text({ 4: 'CHANGED 4' }));
    await ready();
    await closeEditors();
    await openInEditor(FILE, TIMEOUT);
    await compareWithStaged(FILE);
  });
  after(async () => {
    await closeEditors().catch(() => undefined);
    rmSync(join(SCRATCH, FILE), { force: true });
    try { git('rm', '-q', '--cached', '--', FILE); commit('read-only tint done'); } catch { /* nothing */ }
  });

  // The contributed defaults (package.json): dark #ffffff and light #000000 at alpha 08, high contrast transparent.
  for (const [theme, name, tint] of [['dark', 'Default Dark Modern', 'rgba(255, 255, 255, 0.03'], ['light', 'Default Light Modern', 'rgba(0, 0, 0, 0.03'],
    ['hc', 'Default High Contrast', 'rgba(0, 0, 0, 0)']]) {
    it(`tints the Index column's text and gutter in ${theme}, and only that column`, async () => {
      await withTheme(driver(), name, async () => {
        await switchToWebviewWith('#side-by-side .cm-editor');
        try {
          const seen = await driver().executeScript(TINT);
          console.log(`E2E-DIF-117 ${theme}: ${JSON.stringify(seen)}`);
          const [index, working] = seen.columns;
          assert.ok(seen.tint.startsWith(tint), `${theme}: the contributed colour is ${seen.tint}, not ${tint}…`);
          assert.equal(index.ro, true, 'the Index column is not marked read-only');
          assert.equal(working.ro, false, 'the working tree column is marked read-only');
          assert.ok(index.image.includes(seen.tint), `${theme}: the Index column's background is not the tint: ${index.image}`);
          assert.ok(index.gutter.includes(seen.tint), `${theme}: the Index column's gutter is not the tint: ${index.gutter}`);
          assert.equal(index.colour, seen.editor, `${theme}: the tint does not lie on the editor's background`);
          assert.equal(working.image, 'none', `${theme}: the working tree column is tinted`);
          assert.equal(working.colour, seen.editor, `${theme}: the working tree column is not the editor's background`);
          // A dashed contrastBorder edge: drawn in high contrast, in place of the tint; transparent where a theme has none.
          assert.equal(index.outline, `dashed ${seen.border}`, `${theme}: the edge is not contrastBorder: ${index.outline}`);
          if (theme === 'hc') assert.notEqual(seen.border, 'rgba(0, 0, 0, 0)', 'hc: the control, contrastBorder is set');
        } finally {
          await leaveWebview();
        }
      });
    });
  }

  it('leaves screenshots of the tint in the three themes', async () => {
    const saved = await themedScreenshots(driver(), 'read-only-tint');
    assert.equal(saved.length, 3);
  });
});
