/**
 * E2E-NTF-021 — Rollback's confirmation over the Changes view, by its keys, in a real window.
 *
 * @covers REQ-NTF-021, REQ-CMT-060, REQ-CMT-061, REQ-CMT-092
 *
 * What no other tier can see: the question takes the keyboard focus wherever Rollback was started, real key presses
 * go where the requirement says, and nothing of the page behind can be reached while it is open. What each answer
 * does is read from git. With `E2E_SHOTS` naming a folder, screenshots per theme and of a small view go there.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, leaveWebview, runCommandByKeyboard, openInEditor, clickOutsideWebview, skipBecause } = require('./support/chrome');
const { rows, clickRow, inPage, pickFromMenu, PAGE } = require('./support/changes-tree');
const { press, pressWith, ctrl, read, asked, closed, walk, act, inWindow, others, shoot, inThemes } = require('./support/question');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const status = () => git('status', '--porcelain', '--untracked-files=all', '--', 'ask');
/** Rollback from a row's own icon. */
const fromRow = (label) => act(label, 'gongjubao.rollback');

describe('E2E-NTF-021 — Rollback asks over the Changes view', function () {
  this.timeout(240_000);
  let start;
  const LONG = `${'long-'.repeat(38)}name.ts`;
  const FEW = ['legacy.ts', 'login.ts', 'session.ts', 'token.ts'];
  const change = () => {
    git('checkout', '-q', 'HEAD', '--', 'ask');
    rmSync(join(REPO, 'ask', 'few', 'legacy.ts'));
    for (const name of FEW.slice(1)) writeFileSync(join(REPO, 'ask', 'few', name), 'edited\n');
    writeFileSync(join(REPO, 'ask', 'few', 'new.ts'), 'new\n');
    writeFileSync(join(REPO, 'ask', 'part.ts'), 'staged\n');
    git('add', '--', 'ask/part.ts');
    writeFileSync(join(REPO, 'ask', 'part.ts'), 'staged and edited\n');
    for (let index = 0; index < 38; index++) writeFileSync(join(REPO, 'ask', 'many', `file-${index}.ts`), 'edited\n');
  };
  const drawn = () => driver().wait(async () => {
    const now = await rows().catch(() => []);
    return ['few', 'many', 'new.ts'].every((each) => now.some((row) => row.label === each)) && now.some((row) => row.label === 'part.ts' && row.partial);
  }, 30_000, 'the page to draw the fixture');

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    for (const folder of ['few', 'many']) mkdirSync(join(REPO, 'ask', folder), { recursive: true });
    for (const name of FEW) writeFileSync(join(REPO, 'ask', 'few', name), 'base\n');
    for (const name of [LONG, 'part.ts']) writeFileSync(join(REPO, 'ask', name), 'base\n');
    for (let index = 0; index < 38; index++) writeFileSync(join(REPO, 'ask', 'many', `file-${index}.ts`), 'base\n');
    git('add', '--', 'ask');
    git('commit', '-qm', 'ask base');
    change();
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await drawn();
  });

  afterEach(async () => {
    await leaveWebview();
    if (await read().catch(() => null)) {
      await press(Key.ESCAPE);
      await closed();
    }
  });

  after(async () => {
    await leaveWebview();
    await dismissModals('after E2E-NTF-021');
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'ask'), { recursive: true, force: true });
    await closeEditors();
  });

  it('takes the focus on Cancel, goes everywhere by keyboard and never out of it, and Escape changes nothing', async () => {
    const before = status();
    await fromRow('few');
    const first = await asked();
    assert.equal(first.ring, 'solid', 'Cancel has a ring');
    assert.equal(first.role, 'alertdialog true');
    assert.equal(first.named, 'Roll back ask/few?');
    assert.ok(first.described, 'described by text that shows');
    assert.equal(first.below, 0, 'it starts below the tabs');
    assert.equal(first.text, 'Your changes to 4 files will be discarded. This cannot be undone.');
    assert.deepEqual(first.files, ['D!ask/few/legacy.ts', 'Mask/few/login.ts', 'Mask/few/session.ts', 'Mask/few/token.ts']);
    assert.deepEqual(first.ticked, []);
    assert.deepEqual(await walk(Key.ARROW_RIGHT, Key.ARROW_RIGHT, Key.ARROW_LEFT, Key.ARROW_LEFT, Key.ARROW_DOWN, Key.ARROW_UP),
      ['Rollback', 'Rollback', 'Cancel', 'Cancel', 'Cancel', 'Cancel']);
    assert.deepEqual((await walk(Key.TAB, Key.TAB, [Key.SHIFT, Key.TAB])).filter((at) => at === null), [], 'Tab stays inside');
    await press(Key.ESCAPE);
    await closed();
    assert.ok(await inPage(`return document.hasFocus() && document.activeElement === document.querySelector('${PAGE}');`), 'the list has the focus again');
    assert.equal(status(), before);
  });

  it('keeps the page behind out of reach: its keys, its rows and its menu', async () => {
    // With a text editor open, VS Code has a Find of its own for Ctrl+F.
    await openInEditor('README.md');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await drawn();
    await fromRow('few');
    await asked();
    const behind = () => inPage(`
      const list = document.querySelector('${PAGE}');
      const held = document.activeElement;
      list.focus();
      const took = document.activeElement === list;
      held.focus();
      const box = [...list.querySelectorAll('.row')].at(-1).getBoundingClientRect();
      const hit = document.elementFromPoint(Math.max(1, box.left + 2), Math.min(innerHeight - 2, Math.max(1, box.top + 2)));
      const tab = document.querySelector('.tab[data-tab="stashes"]');
      const at = tab.getBoundingClientRect();
      tab.focus();
      const tabs = document.activeElement === tab || document.elementFromPoint(at.left + 4, at.top + 8).closest('.tab') !== null;
      held.focus();
      return { took, tabs, hit: hit.closest('${PAGE}') !== null, filter: !document.querySelector('.filter-field').hidden, selected: list.querySelectorAll('.row.selected').length };`);
    const seen = await behind();
    assert.ok(!seen.took && !seen.hit && !seen.tabs, JSON.stringify(seen));
    await pressWith([ctrl], 'f');
    // Replace: on macOS it has another key, which the driver cannot type (Cmd+Option+F).
    if (ctrl === Key.CONTROL) await pressWith([ctrl], 'h');
    await pressWith([ctrl], 'a');
    assert.deepEqual(await behind(), seen, 'Ctrl+F, Ctrl+H and Ctrl+A do nothing');
    await leaveWebview();
    assert.equal(await driver().executeScript(`return document.querySelectorAll('.editor-widget.find-widget.visible').length;`), 0, 'no Find or Replace opened in the text editor');
    assert.equal(await inPage('return getSelection().toString();'), '', 'nor does Ctrl+A mark the text of the question');
    assert.equal((await read()).at, 'Cancel');
    await press(Key.ENTER);
    await closed();
    // The control: the same key opens the filter once the question is gone.
    await pressWith([ctrl], 'f');
    await driver().wait(async () => (await behind()).filter, 10_000, 'Ctrl+F to open the filter without a question');
    assert.ok((await behind()).tabs, 'and the tabs can be reached again');
    await press(Key.ESCAPE);
  });

  it('takes no mouse press and no Rollback just after it opens, but Cancel by a key at once', async () => {
    const before = status();
    await inPage(`
      window.asking = null;
      new MutationObserver((_, observer) => {
        const dialog = document.querySelector('dialog.question[open]');
        if (!dialog) return;
        observer.disconnect();
        const confirm = dialog.querySelector('.question-confirm');
        const cancel = dialog.querySelector('.question-cancel');
        const off = confirm.getAttribute('aria-disabled');
        const mouse = (on, type, Kind, more) => on.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, ...more }));
        // As the second click of a double click arrives; click() is what a key or a screen reader does.
        for (const each of [confirm, cancel]) {
          mouse(each, 'pointerdown', PointerEvent, { pointerType: 'mouse', screenX: 300, screenY: 300 });
          mouse(each, 'mousedown', MouseEvent, { detail: 2 });
          mouse(each, 'click', MouseEvent, { detail: 2 });
        }
        const pressed = dialog.open;
        confirm.click();
        const open = dialog.open;
        cancel.click();
        window.asking = { off, pressed, open, closed: !dialog.open };
      }).observe(document.body, { childList: true, subtree: true, attributes: true });`);
    await fromRow('few');
    const seen = await driver().wait(() => inPage('return window.asking;'), 15_000, 'the question to open');
    assert.deepEqual(seen, { off: 'true', pressed: true, open: true, closed: true });
    await closed();
    assert.equal(status(), before);
  });

  it('keeps a long file name readable and the buttons in view when the view is low', async () => {
    writeFileSync(join(REPO, 'ask', LONG), 'edited\n');
    try {
      await driver().wait(async () => (await rows()).some((row) => row.label === LONG), 30_000, 'the long name\'s row');
      await others(true);
      await fromRow(LONG);
      const seen = await asked();
      assert.ok(seen.size[1] <= 260, `the control: a low view, ${seen.size}`);
      assert.match(seen.title, /^Roll back ask\/long-.*….*name\.ts\?$/);
      assert.ok(seen.inView, JSON.stringify(seen));
      if (process.env.E2E_SHOTS) await shoot('small-long-name');
      await press(Key.ESCAPE);
      await closed();
    } finally {
      writeFileSync(join(REPO, 'ask', LONG), 'base\n');
    }
    await driver().wait(async () => !(await rows()).some((row) => row.label === LONG), 30_000, 'the row to go');
  });

  it('takes the focus from the row menu, from Ctrl+Alt+Z and from an editor', async () => {
    await pickFromMenu('few', 'Rollback');
    await asked();
    await press(Key.ESCAPE);
    await closed();
    await pressWith([ctrl, Key.ALT], 'z');
    await asked();
    await press(Key.ESCAPE);
    await closed();
    await openInEditor('README.md');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await drawn();
    await inPage(`[...document.querySelectorAll('${PAGE} .row')].find((each) => each.querySelector('.label').textContent === 'few').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));`);
    await press(Key.ESCAPE);
    await clickOutsideWebview();
    await runCommandByKeyboard('Rollback');
    assert.equal((await asked()).title, 'Roll back ask/few?');
  });

  it('scrolls a long list by keyboard and keeps the title and the buttons in view', async () => {
    await fromRow('many');
    const seen = await asked();
    assert.equal(seen.text, 'Your changes to 38 files will be discarded. This cannot be undone.');
    assert.equal(seen.files.length, 38);
    assert.ok(seen.inView, JSON.stringify(seen.size));
    assert.ok(seen.list && seen.scrolls, `the list shows and scrolls: ${JSON.stringify(seen.size)}`);
    assert.deepEqual(await walk([Key.SHIFT, Key.TAB]), ['list']);
    await press(Key.ARROW_DOWN);
    await driver().wait(async () => (await read()).scrolled > 0, 5_000, 'Down to scroll the list');
    assert.deepEqual(await walk(Key.TAB, Key.TAB, Key.TAB), ['Cancel', 'Rollback', 'list']);
  });

  it('asks what of a partly staged file goes, says what each choice does, and does what was selected', async () => {
    await fromRow('part.ts');
    const first = await asked();
    assert.equal(first.title, 'Roll back ask/part.ts?');
    assert.deepEqual(first.ticked, [true, false], 'the unstaged changes only, at the start');
    assert.match(first.text, /discard the unstaged changes to 1 partly staged file, keeping the staged part/);
    assert.deepEqual(await walk(Key.ARROW_UP, Key.ARROW_UP, Key.ARROW_UP), ['All changes', 'Unstaged changes only', 'Unstaged changes only']);
    assert.deepEqual(await walk(Key.ARROW_DOWN, Key.ENTER), ['All changes', 'All changes'], 'Enter on a choice does nothing');
    const second = await read();
    assert.deepEqual(second.ticked, [false, true]);
    assert.equal(second.text, 'Your changes to 1 file will be discarded. This cannot be undone.');
    assert.deepEqual(await walk(Key.ARROW_UP, Key.TAB, Key.TAB), ['Unstaged changes only', 'Cancel', 'Rollback']);
    await press(Key.ENTER);
    await closed();
    await driver().wait(() => status().includes('M  ask/part.ts'), 15_000, `only the unstaged change to go: ${status()}`);
    assert.equal(readFileSync(join(REPO, 'ask', 'part.ts'), 'utf8'), 'staged\n');
  });

  it('deletes the untracked files only with the check box, which Space ticks and Enter does not', async () => {
    // Every changed file: the selection has the untracked one.
    change();
    await drawn();
    await inPage(`document.querySelector('${PAGE}').focus();`);
    await pressWith([ctrl], 'a');
    await pressWith([ctrl, Key.ALT], 'z');
    const first = await asked();
    assert.deepEqual(first.ticked, [true, false, false]);
    assert.deepEqual(await walk(Key.ARROW_UP, Key.ENTER), ['Also delete 1 untracked file', 'Also delete 1 untracked file']);
    assert.deepEqual((await read()).ticked, [true, false, false], 'Enter does not tick it');
    await press(Key.SPACE);
    const ticked = await read();
    assert.deepEqual(ticked.ticked, [true, false, true]);
    assert.match(ticked.text, /delete 1 untracked file/);
    assert.equal(ticked.files.length, first.files.length + 1);
    assert.deepEqual(await walk(Key.ARROW_DOWN, Key.ARROW_RIGHT), ['Cancel', 'Rollback']);
    await press(Key.SPACE);
    await closed();
    await driver().wait(() => status() === 'M  ask/part.ts\n', 15_000, `all but the staged change to go: ${status()}`);
    change();
    await drawn();
  });

  it('takes a mouse press in the dead time once the mouse moved 8 px, and not before', async () => {
    const before = status();
    await inPage(`
      window.asking = null;
      new MutationObserver((_, observer) => {
        const dialog = document.querySelector('dialog.question[open]');
        if (!dialog) return;
        observer.disconnect();
        const cancel = dialog.querySelector('.question-cancel');
        const off = () => dialog.querySelector('.question-confirm').getAttribute('aria-disabled');
        const mouse = (type, Kind, more) => cancel.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, pointerType: 'mouse', screenY: 300, ...more }));
        const click = (screenX) => { mouse('pointerdown', PointerEvent, { screenX }); mouse('click', MouseEvent, { detail: 1 }); return dialog.open; };
        mouse('pointermove', PointerEvent, { screenX: 300 });
        mouse('pointermove', PointerEvent, { screenX: 307 });
        const near = [click(307), off()];
        mouse('pointermove', PointerEvent, { screenX: 308 });
        const far = off();
        // Back at the start, so the press itself is no movement.
        window.asking = { near, far, open: click(300) };
      }).observe(document.body, { childList: true, subtree: true, attributes: true });`);
    await fromRow('few');
    const seen = await driver().wait(() => inPage('return window.asking;'), 15_000, 'the question to open');
    assert.deepEqual(seen, { near: [true, 'true'], far: null, open: false });
    await closed();
    assert.equal(status(), before);
  });

  it('takes one real click on Rollback once the button is on', async () => {
    await fromRow('few');
    // Waits until `aria-disabled` is gone.
    await asked();
    await driver().actions().move({ ...await inWindow('.question-confirm'), duration: 0 }).press().release().perform();
    await closed();
    await driver().wait(() => !status().includes('ask/few/login.ts'), 15_000, `the folder's files to go back: ${status()}`);
    change();
    await drawn();
  });

  it('is drawn in each theme and in a small view (when E2E_SHOTS names a folder)', async function () {
    const shots = process.env.E2E_SHOTS;
    if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
    mkdirSync(shots, { recursive: true });
    await others(false);
    await inThemes(async (name, last) => {
      for (const [row, shot] of [['few', 'few'], ['many', 'many'], ['part.ts', 'partly']]) {
        await fromRow(row);
        const { size, inView, list, scrolls } = await asked();
        console.log(`      ${name} ${shot}: ${JSON.stringify({ size, inView, list, scrolls })}`);
        await shoot(`${name}-${shot}`);
        await press(Key.ESCAPE);
        await closed();
      }
      if (!last) return;
      await inPage(`document.querySelector('${PAGE}').focus();`);
      await pressWith([ctrl], 'a');
      await pressWith([ctrl, Key.ALT], 'z');
      await asked();
      await shoot('dark-all');
      await press(Key.ESCAPE);
      await closed();
      // A plain click on a row leaves the select-all.
      await clickRow((await rows()).findIndex((row) => row.label === 'new.ts'));
      await others(true);
      for (const [row, shot] of [['few', 'few'], ['part.ts', 'partly']]) {
        await fromRow(row);
        console.log(`      small ${shot}: ${JSON.stringify((({ size, inView, list }) => ({ size, inView, list }))(await asked()))}`);
        await shoot(`small-${shot}`);
        await press(Key.ESCAPE);
        await closed();
      }
    });
  });
});
