/**
 * E2E-HIS-032 — the History accordion, in a rendered window.
 *
 * @covers REQ-HIS-032, REQ-HIS-023, REQ-A11Y-001, REQ-A11Y-003
 *
 * The state machine is `UT-HIS-032`'s and the wiring is `IT-HIS-032`'s. What only a rendered
 * window can answer is what REQ-HIS-032 spent a native tree to buy: whether the diff really
 * appears *beneath* the row, whether a keyboard user can reach it, and whether the row a
 * screen reader announces says what it is. The requirement is explicit that a webview gives
 * none of these for free, so none of them is assumed here.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { ActivityBar, EditorView, Key, VSBrowser } = require('vscode-extension-tester');
const {
  ready, switchToWebviewWith, leaveWebview, runCommandByKeyboard, openInEditor, openLogWebview, dragSideBar,
} = require('./support/chrome');
const { openMenuLabels, openMenuSeparators, closeOpenMenu, pickFromOpenMenu } = require('./support/native-menu');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const FILE = 'accordion.txt';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

describe('E2E-HIS-032 — the History accordion', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  /** What reaches the page (the dismiss events and their targets, errors), for a failure's message. */
  const watch161 = () => evaluate(`window.__seen161 = [];
    window.addEventListener('error', (e) => window.__seen161.push('error:' + e.message));
    for (const type of ['contextmenu', 'pointerdown', 'focusout', 'scroll', 'resize', 'blur', 'visibilitychange']) {
      window.addEventListener(type, (e) => window.__seen161.push(type + ':' + (e.target === window ? 'window' : e.target === document ? 'document' : (e.target.id || e.target.className || e.target.tagName))), true);
    }`);
  const seen = () => evaluate('return JSON.stringify(window.__seen161 ?? null);');
  /**
   * Right-click the row at `index` as a user does. A real click on it first: it gives the webview the focus a user's
   * right-click gives it (WebDriver's pointer actions do not reach this frame, an element click does). Without it the
   * menu took the focus of an unfocused frame, the frame lost it at once, and that closes the menu.
   * The click opens or closes the row's diff; the right-click opens a closed row first, so it ends open either way.
   */
  const rightClickRow = async (index) => {
    await (await driver().findElements({ css: '.row' }))[index].click();
    await driver().executeScript(`document.querySelectorAll('.row')[arguments[0]].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 40 }));`, index);
  };

  before(async () => {
    // Three revisions of one file, so "click the second, then the third" is a real sequence.
    for (const text of ['one', 'two', 'three']) {
      require('node:fs').writeFileSync(join(SCRATCH, FILE), `${text}\n`);
      git('add', FILE);
      git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
        'commit', '-q', '--no-gpg-sign', '-m', `accordion ${text}`);
    }
    await ready();
    // The file has to be open first: `gongjubao.showHistory` acts on a URI, and from the
    // palette with no editor there is nothing for it to act on — the first run of this suite
    // waited thirty seconds for rows that were never going to arrive.
    // Waited for, not assumed. The CI diagnostic read back
    // `{"empty":"Open a file and run Show History.","rows":0,"tabs":["Following"]}` — the view
    // had no subject at all, because the file never became an editor there. `openResources`
    // returns before the editor is on screen.
    //
    // Opened from the Explorer, not with `openResources`: that goes through the `code` command
    // line, and VS Code dropped the request ("CLI open request was dropped"), after which the
    // tester's Quick Open fallback retried for an hour, locally and in CI's tier 3. The Explorer is what merge-view.test.js already uses.
    await openInEditor(FILE, TIMEOUT);
    // **Open is not active.** REQ-HIS-022 follows the *active* editor, and the diagnostic came
    // back with the tab reading `Following` and no path — `follow(tabs, null)`, which is what
    // happens when the active editor is something else a previous suite left in front, or a
    // scheme `locate` refuses. Waiting for the title to be *open* did not fix that; selecting
    // it does.
    await new EditorView().openEditor(FILE).catch(() => undefined);
    // The Commit container has to be open, or its webview is not rendered and there is
    // nothing to switch into. Locally it is open from the default arrangement; on CI it was
    // not, and the hook failed with `no webview on screen contains #rows[role="listbox"]`.
    const commit = await new ActivityBar().getViewControl('Commit');
    assert.ok(commit, 'no Commit container in the activity bar');
    await commit.openView();
    await switchToWebviewWith('#rows[role="listbox"]');

    // **Following the editor is the mechanism; the command is the fallback, and it is
    // retried.** REQ-HIS-022 has the view follow the active editor while its following tab is
    // in front, and locally that alone populates it. On CI it did not — twice — so the
    // command is asked for as well, up to three times: `runCommandByKeyboard` is measured at
    // four successes in five, which is 99.2% over three attempts and was 80% over one. Each
    // attempt is followed by a short wait for rows, so a run that worked first time costs
    // nothing.
    const rows = async () => evaluate('return document.querySelectorAll(".row").length;');
    const listed = async (ms) => {
      try {
        await driver().wait(async () => (await rows()) >= 3, ms);
        return true;
      } catch {
        return false;
      }
    };
    if (!(await listed(5_000))) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await leaveWebview();
        await runCommandByKeyboard('GongJuBao: Show History');
        await switchToWebviewWith('#rows[role="listbox"]');
        if (await listed(5_000)) break;
      }
    }
    if (!(await listed(TIMEOUT))) {
      // Printed rather than guessed at: this reproduces on CI and not locally, and the
      // view's own empty message says which of the three states it is in — no subject at
      // all, a subject with no commits, or a pinned tab that is not following the editor.
      console.log(`DIAG history=${JSON.stringify(await evaluate(`
        return {
          rows: document.querySelectorAll('.row').length,
          empty: (document.querySelector('.empty') || {}).textContent,
          tabs: [...document.querySelectorAll('.tab')].map((t) => t.textContent),
          body: document.body.innerHTML.length,
        };`))}`);
      assert.fail('the History view never listed the revisions');
    }
  });

  after(async () => {
    // **The menu is dismissed first.** The last case opens it and asserts its items; a context
    // menu left up puts VS Code's `.context-view-block` over the whole workbench, and every
    // later suite then fails with `element click intercepted` on the panel's own tabs —
    // naming files that have nothing wrong with them. Two suites failed exactly that way.
    await driver().switchTo().defaultContent();
    await driver().actions().sendKeys(Key.ESCAPE).perform().catch(() => undefined);
    await leaveWebview();
    // E2E-BLM-034's file, gone before the commit below reloads the Log.
    require('node:fs').rmSync(join(SCRATCH, '.git-blame-ignore-revs'), { force: true });
    try { git('rm', '-q', '-f', FILE); } catch { /* already gone */ }
    try {
      git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
        'commit', '-q', '--no-gpg-sign', '-m', 'remove the accordion fixture');
    } catch { /* nothing to commit */ }
  });

  it('expands the diff directly beneath the row that was clicked', async () => {
    const measured = await evaluate(`
      const rows = [...document.querySelectorAll('.row')];
      rows[1].click();
      return { hash: rows[1].dataset.hash };`);
    await driver().wait(
      async () => (await evaluate('return !!document.querySelector(".diff");')) === true,
      TIMEOUT, 'no diff appeared');
    const layout = await evaluate(`
      const rows = [...document.querySelectorAll('.row')];
      const diff = document.querySelector('.diff');
      const previous = diff.previousElementSibling;
      return {
        below: previous === rows[1],
        expanded: rows[1].getAttribute('aria-expanded'),
        others: rows.filter((row) => row.getAttribute('aria-expanded') === 'true').length,
        controls: rows[1].getAttribute('aria-controls') === diff.id,
      };`);
    // *"expand in a diff style view below the selected history element"* — beneath **that**
    // row, which is the clause a panel appended to the end of the list would also satisfy.
    assert.equal(layout.below, true, 'the diff is not directly beneath the row that opened it');
    assert.equal(layout.expanded, 'true');
    assert.equal(layout.others, 1, 'more than one row reports itself expanded');
    // REQ-A11Y-003: the relationship is announced, not merely drawn.
    assert.equal(layout.controls, true, 'the row does not point at its own diff');
    assert.ok(measured.hash, 'the control: a row with a hash was clicked');
  });

  it('collapses on a second click and moves on a click elsewhere', async () => {
    await evaluate('document.querySelectorAll(".row")[1].click();');
    await driver().wait(
      async () => (await evaluate('return !document.querySelector(".diff");')) === true,
      TIMEOUT, 'clicking the open row again did not close it');

    await evaluate('document.querySelectorAll(".row")[2].click();');
    await driver().wait(
      async () => (await evaluate('return !!document.querySelector(".diff");')) === true,
      TIMEOUT, 'clicking a different row did not open it');
    const open = await evaluate(`
      const rows = [...document.querySelectorAll('.row')];
      return rows.findIndex((row) => row.getAttribute('aria-expanded') === 'true');`);
    assert.equal(open, 2, 'the previously open row did not shrink back');
  });

  it('keeps the open diff through a switch to the Explorer and back', async () => {
    /**
     * **Reported:** *"opening one of the commit diffs in the history window, then switching
     * to a different tab like explorer and back, leaves the diff in a permanent Loading
     * statement."*
     *
     * Only a rendered window can answer this one. REQ-ARC-033 keeps no context while the
     * view is hidden, so coming back re-runs the page script: it restores *which* row was
     * open from `setState` and renders the panel, and the diff it held is gone. The
     * extension re-sends it — and whether that message reaches a page that is still
     * loading is a property of the workbench, not of either side's code. `IT-HIS-032`
     * asserts the message is sent; this asserts it arrives.
     */
    await evaluate('document.querySelectorAll(".row")[1].click();');
    await driver().wait(
      async () => (await evaluate(`
        const diff = document.querySelector('.diff');
        return !!diff && diff.childElementCount > 0;`)) === true,
      TIMEOUT, 'the control: the diff never filled in the first place');

    // Away, and back. `openView` on another container is what hides this one — the same
    // gesture as clicking the Explorer icon.
    await leaveWebview();
    const explorer = await new ActivityBar().getViewControl('Explorer');
    assert.ok(explorer, 'no Explorer container in the activity bar');
    await explorer.openView();
    const commit = await new ActivityBar().getViewControl('Commit');
    assert.ok(commit, 'no Commit container in the activity bar');
    await commit.openView();
    await switchToWebviewWith('#rows[role="listbox"]');

    try {
      await driver().wait(async () => (await evaluate(`
        const diff = document.querySelector('.diff');
        return !!diff && diff.querySelectorAll('.diff-line').length > 0;`)) === true,
        TIMEOUT, 'the diff stayed empty after the view came back');
    } catch (error) {
      console.log(`DIAG restore=${JSON.stringify(await evaluate(`
        const diff = document.querySelector('.diff');
        return {
          rows: document.querySelectorAll('.row').length,
          expanded: [...document.querySelectorAll('.row')].map((r) => r.getAttribute('aria-expanded')),
          diff: diff ? diff.textContent.slice(0, 40) : null,
          lines: diff ? diff.querySelectorAll('.diff-line').length : 0,
        };`))}`);
      throw error;
    }

    // Left closed, because the cases after this one start from their own known state and
    // `render` is the only thing that puts a row back in the tab order.
    await evaluate(`
      const open = [...document.querySelectorAll('.row')]
        .find((row) => row.getAttribute('aria-expanded') === 'true');
      if (open) open.click();`);
  });

  it('shows the change to the file of the rows when the history goes to another file of the open commit', async () => {
    // Posted as the host's own messages say it: the same commit in the history of two files.
    const HASH = 'f073f073f073f073f073f073f073f073f073f073';
    const seen = await driver().executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      const rows = (path) => ({ kind: 'rows', rows: [{ hash: '${HASH}', subject: 'both', author: 'A', date: '2026-11-01' }],
        tabs: [], empty: null, path, open: '${HASH}', truncated: false });
      const diff = (path) => ({ kind: 'diff', path, hash: '${HASH}', diff: '@@ -1 +1 @@\\n+' + path, note: null });
      const shown = () => document.getElementById('diff-${HASH}')?.textContent ?? null;
      const seen = [];
      const steps = [rows('a.txt'), diff('a.txt'), rows('a.txt'), rows('b.txt'), diff('a.txt'), diff('b.txt')];
      const next = () => {
        if (steps.length === 0) { done(seen); return; }
        addEventListener('message', () => setTimeout(() => { seen.push(shown()); next(); }, 0), { once: true });
        window.postMessage(steps.shift(), '*');
      };
      next();`);
    await leaveWebview();
    await (await new ActivityBar().getViewControl('Explorer')).openView();
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await switchToWebviewWith('#rows[role="listbox"]');
    await driver().wait(async () => (await evaluate("return document.querySelectorAll('.row').length;")) >= 3, TIMEOUT, 'the real rows back');
    assert.deepEqual(seen, ['', '@@ -1 +1 @@+a.txt', '@@ -1 +1 @@+a.txt', '', '', '@@ -1 +1 @@+b.txt']);
  });

  it('is reachable and operable from the keyboard alone', async () => {
    // REQ-A11Y-001. The requirement names the cost of leaving a native tree, so this asserts
    // the replacement rather than trusting it: one row in the tab order, arrows to move,
    // Enter to activate.
    const tabbable = await evaluate(`
      return [...document.querySelectorAll('.row')].filter((row) => row.tabIndex === 0).length;`);
    assert.equal(tabbable, 1, 'more or fewer than one row is in the tab order');

    // Focus and both keystrokes in **one** round trip. Between two `executeScript` calls the
    // extension can publish rows, `render` rebuilds every row element, and the focus set by
    // the first call is gone by the second — which is why this failed only when another suite
    // had run first and left the repository changing underneath it.
    //
    // **Dispatched into the page, not sent through the driver.** Driver key actions go to
    // whatever the *window* has focused, and focusing an element inside a webview frame by
    // script does not give the frame that focus. What REQ-A11Y-001 requires of this view is
    // that its own key handling moves between rows and activates one; real key delivery
    // through the workbench is `keyboard-only.test.js`'s subject.
    await evaluate(`
      const press = (key) => document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      const rows = [...document.querySelectorAll('.row')];
      // Closed first, and this is the whole reason the case has a setup step: the previous
      // case leaves a row open, Enter on an *open* row closes it, and the assertion below
      // then read three collapsed rows and called the keyboard broken. Starting from a known
      // state is what makes "Enter opens" a claim about Enter.
      const open = rows.find((row) => row.getAttribute('aria-expanded') === 'true');
      if (open) { open.focus(); press('Enter'); }
      rows[0].focus();
      press('ArrowDown');
      press('Enter');`);
    try {
      await driver().wait(async () => {
        const focused = await evaluate(`
          const active = document.activeElement;
          return active && active.classList.contains('row')
            ? active.getAttribute('aria-expanded') : null;`);
        return focused === 'true';
      }, TIMEOUT, 'the keyboard could not open a revision');
    } catch (error) {
      console.log(`DIAG keyboard=${JSON.stringify(await evaluate(`
        return {
          active: document.activeElement ? document.activeElement.className : null,
          expanded: [...document.querySelectorAll('.row')].map((r) => r.getAttribute('aria-expanded')),
          tabbable: [...document.querySelectorAll('.row')].filter((r) => r.tabIndex === 0).length,
          rows: document.querySelectorAll('.row').length,
        };`))}`);
      throw error;
    }
  });

  it('names each row for a screen reader', async () => {
    // REQ-A11Y-003: subject, author, date and hash in the row's own accessible name, so a
    // reader moving down the list does not have to step into each row to hear who wrote it.
    const labels = await evaluate(`
      return [...document.querySelectorAll('.row')].map((row) => row.getAttribute('aria-label'));`);
    assert.ok(labels.length >= 3, `expected three rows, got ${labels.length}`);
    for (const label of labels) {
      assert.ok(label && label.split(',').length >= 4, `a row's name is not descriptive: ${label}`);
    }
    const roles = await evaluate(`
      return {
        list: document.getElementById('rows').getAttribute('role'),
        row: document.querySelector('.row').getAttribute('role'),
      };`);
    assert.deepEqual(roles, { list: 'listbox', row: 'option' });
  });

  it('waits for a diff under the shared indicator: the overlay with Loading changes… from 300 ms, no bare Loading…', async () => {
    // The host answers in milliseconds, so the page is handed an open row whose diff has not come yet,
    // as the host's own messages say it, and the diff after 600 ms. Coming back from the Explorer
    // afterwards gives the page its real rows again.
    const HASH = 'f107f107f107f107f107f107f107f107f107f107';
    const look = `
      const panel = document.getElementById('diff-${HASH}');
      const layer = document.querySelector('.waiting-layer[data-label="Loading changes…"]');
      const shown = (element) => !!element && !element.hidden && element.getClientRects().length > 0;
      const box = layer && layer.querySelector('.waiting-box');
      const p = panel ? panel.getBoundingClientRect() : null;
      const b = shown(box) ? box.getBoundingClientRect() : null;
      return {
        panel: !!panel, text: panel ? panel.textContent : null, busy: panel ? panel.getAttribute('aria-busy') : null,
        box: shown(box), label: shown(box) ? box.querySelector('.waiting-label').textContent : null,
        // The box sits inside the panel, not over the rows above and below it.
        inside: p && b ? b.top >= p.top - 1 && b.bottom <= p.bottom + 1 : null,
      };`;
    const seen = await driver().executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      const look = () => { ${look} };
      window.postMessage({ kind: 'rows', rows: [{ hash: '${HASH}', subject: 'waiting', author: 'A', date: '2026-11-01' }],
        tabs: [], empty: null, path: '${FILE}', open: '${HASH}', truncated: false }, '*');
      const seen = [];
      setTimeout(() => seen.push(look()), 100);
      setTimeout(() => { seen.push(look()); done(seen); }, 600);`);
    // A screenshot: the wait at 600 ms in three themes, when E2E_SHOTS names a folder.
    const shots = process.env.E2E_SHOTS;
    if (shots) {
      const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
      mkdirSync(shots, { recursive: true });
      const settings = join(process.env.TEST_RESOURCES || join(require('node:os').tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
      const original = readFileSync(settings, 'utf8');
      try {
        for (const [label, theme] of [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']]) {
          await leaveWebview();
          writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
          await driver().sleep(2500);
          writeFileSync(join(shots, `E2E-HIS-032-F107-${label}.png`), await driver().takeScreenshot(), 'base64');
        }
      } finally {
        writeFileSync(settings, original);
        await driver().sleep(1500);
        await switchToWebviewWith('#rows[role="listbox"]');
      }
    }
    seen.push(await driver().executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      window.postMessage({ kind: 'diff', path: '${FILE}', hash: '${HASH}', diff: '', note: 'No changes.' }, '*');
      setTimeout(() => { ${look.replace(/return \{/, 'done({').replace(/\};\s*$/, '});')} }, 100);`));
    await leaveWebview();
    await (await new ActivityBar().getViewControl('Explorer')).openView();
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await switchToWebviewWith('#rows[role="listbox"]');
    await driver().wait(async () => (await evaluate("return document.querySelectorAll('.row').length;")) >= 3, TIMEOUT, 'the real rows back');
    const [early, later, ended] = seen;
    assert.deepEqual(early, { panel: true, text: '', busy: 'true', box: false, label: null, inside: null }, `under 300 ms: busy, nothing drawn: ${JSON.stringify(early)}`);
    assert.deepEqual(later, { panel: true, text: '', busy: 'true', box: true, label: 'Loading changes…', inside: true }, `from 300 ms: the overlay with the label, inside the panel: ${JSON.stringify(later)}`);
    assert.deepEqual({ busy: ended.busy, box: ended.box, text: ended.text }, { busy: null, box: false, text: 'No changes.' }, `the diff in: ${JSON.stringify(ended)}`);
  });

  /** VS Code's own menu, the History's groups between separators, the command titles. */
  const MENU = [
    "Apply This File's Changes", 'Revert This File\'s Changes',
    'Copy Revision Number', 'Copy Diff for This File', 'Copy Diff', 'Save Patch for This File…', 'Save Patch…',
    'Get Version', 'Show File at Revision', 'Compare with Local', 'Show Diff for This Commit', 'Show Diff in New Window',
    'Show All Affected Files',
    'Blame Revision', 'Ignore in Blame: Add to Ignore-Revs File', 'Ignore in Blame for This Session',
    'Show in VCS Log',
    'Revert Commit', 'Fixup…', 'Squash Into…',
    'New Tag…',
    // On `gongjubao.hasRemote`; the scratch repository has its `origin` (withRemote, REQ-TST-044).
    'Open Commit on Remote', 'Copy Commit Link', 'Open Pull Request',
  ];

  it('offers the two actions on a right-click, then the revision\'s menu, in VS Code\'s own menu (REQ-HIS-004)', async () => {
    await watch161();
    await rightClickRow(1);
    await leaveWebview();
    const labels = await openMenuLabels('the History row').catch(async (error) => assert.fail(`${error.message}: ${await switchToWebviewWith('#rows[role="listbox"]').then(seen)}`));
    const separators = await openMenuSeparators();
    // Closed and back in the page before the asserts: a failure here left the menu open and the driver outside the
    // page, and the next two cases failed on reading no rows.
    await closeOpenMenu();
    await switchToWebviewWith('#rows[role="listbox"]');
    // The hunk's two actions, then every item REQ-HIS-004 lists, nothing lost from the drawn menu it replaced.
    assert.deepEqual(labels, MENU);
    assert.equal(separators, 7, 'the eight groups are not separated');
    assert.equal(await evaluate('return document.querySelector(".ij-menu, #menu");'), null, 'a drawn menu is left in the page');
  });

  it('E2E-BLM-034 — Add to Ignore-Revs File from that menu keeps the revision listed and marks it', async () => {
    const hash = await evaluate("return document.querySelectorAll('.row')[1].dataset.hash;");
    // This file's `evaluate` passes no arguments, so the page is asked through the driver.
    const mark = () => driver().executeScript(`
      const row = document.querySelector('.row[data-hash="' + arguments[0] + '"]');
      return row ? { mark: row.querySelector('.subject .ignored-mark')?.textContent ?? null, label: row.getAttribute('aria-label') } : null;`, hash);
    assert.equal((await mark())?.mark, null, 'the control: not marked before');
    await rightClickRow(1);
    await leaveWebview();
    await pickFromOpenMenu('Ignore in Blame: Add to Ignore-Revs File', 'the History row');
    await switchToWebviewWith('#rows[role="listbox"]');
    await driver().wait(async () => (await mark())?.mark === 'ignored by blame', TIMEOUT, 'the row to be marked');
    assert.match((await mark()).label, /, ignored by blame$/);
    assert.equal(require('node:fs').readFileSync(join(SCRATCH, '.git-blame-ignore-revs'), 'utf8'), `${hash}\n`);
    // Only that one: the first row is not listed in the file.
    const first = await evaluate("return document.querySelectorAll('.row')[0].querySelector('.ignored-mark');");
    assert.equal(first, null);
  });

  // REQ-A11Y-001: the keyboard opens the same menu (Shift+F10 on the focused row), on the selected lines' items.
  it('opens VS Code\'s menu from the keyboard, with the selected lines\' actions (REQ-A11Y-001, REQ-HIS-032)', async () => {
    await rightClickRow(1);
    await leaveWebview();
    await closeOpenMenu();
    await switchToWebviewWith('#rows[role="listbox"]');
    // Select the open diff's added line (not a header, which has no line in the file), then Shift+F10 on its row.
    const selected = await evaluate(`
      const line = [...document.querySelectorAll('.diff-line[data-new-line]')]
        .find((each) => Number(each.dataset.newLine) > 0 && each.textContent.startsWith('+'));
      if (!line) return false;
      const range = document.createRange();
      range.selectNodeContents(line);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.querySelectorAll('.row')[1].focus();
      return true;`);
    assert.equal(selected, true, 'the control: the open diff has a line to select');
    await driver().actions().keyDown(Key.SHIFT).sendKeys(Key.F10).keyUp(Key.SHIFT).perform();
    await leaveWebview();
    const labels = await openMenuLabels('Shift+F10 on the History row');
    assert.deepEqual(labels.slice(0, 2), ['Apply Selected Lines', 'Revert Selected Lines']);
    assert.deepEqual(labels.slice(2), MENU.slice(2));
    await closeOpenMenu();
    await switchToWebviewWith('#rows[role="listbox"]');
    await evaluate('getSelection().removeAllRanges();');
  });
  /**
   * E2E-HIS-023: the tabs are the Log's filter chips, on one line. Three long paths are handed to the
   * page as the host's own message says them, so the row cannot fit at any side bar width; the Log's chip is read
   * from the Log's own page and stylesheet, so the look is compared, not restated here.
   */
  it('E2E-HIS-023 — draws the tabs as the Log\'s filter chips on one line, a long path cut at its start, the full path on hover', async () => {
    const LOOK = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderTopStyle',
      'borderTopColor', 'borderTopLeftRadius', 'backgroundColor', 'color', 'fontSize', 'fontFamily', 'display'];
    const read = (selector) => `const style = getComputedStyle(${selector});
      return Object.fromEntries(${JSON.stringify(LOOK)}.map((name) => [name, style[name]]));`;
    // The Log's filter chip as `renderFilters` builds it, in the Log's toolbar, then taken out again.
    await leaveWebview();
    await openLogWebview();
    const log = await evaluate(`const bar = document.getElementById('toolbar');
      if (!bar) return null;
      const chip = document.createElement('button');
      chip.className = 'chip filter-chip';
      const label = document.createElement('span');
      label.className = 'chip-label';
      label.textContent = 'main';
      chip.append(label, ' ✕');
      bar.append(chip);
      const look = (() => { ${read('chip')} })();
      look.height = chip.getBoundingClientRect().height;
      chip.remove();
      return look;`);
    assert.ok(log, 'the control: the Log drew no toolbar to put a chip in');
    await leaveWebview();
    await switchToWebviewWith('#rows[role="listbox"]');

    const LONG = 'a/very/long/directory/that/goes/on/and/on/deep/inside/the/repository/where/nobody/looks/following-189.txt';
    const PINNED = ['another/long/directory/that/also/goes/on/and/on/for/a/while/pinned-one-189.ts',
      'and/a/third/long/directory/that/goes/on/and/on/for/ever/and/ever/pinned-two-189.md:3-9'];
    const tabs = [{ label: LONG, kind: 'following', active: true },
      ...PINNED.map((label) => ({ label, kind: 'pinned', active: false }))];
    const seen = await driver().executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      window.postMessage({ kind: 'rows', rows: [{ hash: '189'.padEnd(40, '9'), subject: 'chips', author: 'A', date: '2026-11-20' }],
        tabs: ${JSON.stringify(tabs)}, empty: null, path: null, open: null, truncated: false }, '*');
      setTimeout(() => {
        const row = document.getElementById('tabs');
        const chips = [...row.children];
        const box = (element) => element.getBoundingClientRect();
        const name = (chip) => chip.querySelector('.tab');
        const path = (chip) => chip.querySelector('.tab-path');
        /** Whether the text's last characters and its first are inside the path's box. */
        const shown = (chip) => {
          const element = path(chip);
          const text = element && [...element.querySelectorAll('*'), element].flatMap((each) => [...each.childNodes]).find((node) => node.nodeType === 3 && node.data.length > 10);
          if (!text) return null;
          const range = document.createRange();
          const at = (start, end) => { range.setStart(text, start); range.setEnd(text, end); return range.getBoundingClientRect(); };
          const outer = box(element);
          // The last three characters: at the side bar's own width the following chip keeps about that much.
          const end = at(text.data.length - 3, text.data.length);
          const start = at(0, 1);
          return { end: end.left >= outer.left - 1 && end.right <= outer.right + 1, start: start.left >= outer.left - 1 && start.right <= outer.right + 1 };
        };
        done({
          chips: chips.length,
          classes: chips.map((chip) => chip.className),
          look: (() => { ${read('chips[1]')} })(),
          height: chips[1] ? box(chips[1]).height : null,
          tops: chips.map((chip) => Math.round(box(chip).top)),
          rowFits: row.scrollHeight <= row.clientHeight + 1,
          rowHeight: box(row).height,
          ellipsis: chips.map((chip) => path(chip) && getComputedStyle(path(chip)).textOverflow),
          shown: chips.map(shown),
          titles: chips.map((chip) => name(chip)?.title ?? null),
          texts: chips.map((chip) => name(chip)?.textContent ?? null),
          closes: chips.map((chip) => chip.querySelector('.tab-close')?.getAttribute('aria-label') ?? null),
          // DESIGN §11.9: "Following:" keeps its space before the path at every width.
          space: (() => {
            // Measured from the colon's glyph, not the prefix's box: a kept space is inside that box.
            const text = chips[0]?.querySelector('.tab-prefix')?.firstChild;
            if (!text || !path(chips[0])) return null;
            const range = document.createRange();
            range.setStart(text, 0);
            range.setEnd(text, 'Following:'.length);
            return Math.round(box(path(chips[0])).left - range.getBoundingClientRect().right);
          })(),
          // DESIGN §11.9: the active chip shrinks last, so it keeps more of its path than the others.
          paths: chips.map((chip) => (path(chip) ? Math.round(box(path(chip)).width) : null)),
        });
      }, 200);`);
    // DESIGN §11.9: the active tab is the pressed toggle, its colours and a 2 px bar, told from an inactive chip in
    // all four themes (in high contrast the pressed fills are the page colour, so the bar is what tells them apart).
    const PRESSED = `const chips = [...document.querySelectorAll('#tabs > .filter-chip')];
      const look = (chip) => { const style = getComputedStyle(chip);
        return { background: style.backgroundColor, color: style.color, border: style.borderTopColor, shadow: style.boxShadow }; };
      return { kind: document.body.dataset.vscodeThemeKind ?? document.body.className, active: look(chips[0]), other: look(chips[1]) };`;
    const themes = [['dark', 'Default Dark Modern', 'vscode-dark'], ['light', 'Default Light Modern', 'vscode-light'],
      ['hc', 'Default High Contrast', 'vscode-high-contrast'], ['hclight', 'Default High Contrast Light', 'vscode-high-contrast-light']];
    const pressed = {};
    const shots = process.env.E2E_SHOTS;
    const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
    if (shots) mkdirSync(shots, { recursive: true });
    const settings = join(process.env.TEST_RESOURCES || join(require('node:os').tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
    const original = readFileSync(settings, 'utf8');
    try {
      for (const [label, theme, kind] of themes) {
        await leaveWebview();
        writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'workbench.colorTheme': theme }, null, 2));
        await switchToWebviewWith('#rows[role="listbox"]');
        pressed[label] = await driver().wait(async () => {
          const now = await evaluate(PRESSED);
          return now.kind.split(' ').includes(kind) || now.kind === kind ? now : null;
        }, TIMEOUT, `the page never took ${theme}`);
        await driver().sleep(300);
        pressed[label] = await evaluate(PRESSED);
        if (!shots) continue;
        await leaveWebview();
        writeFileSync(join(shots, `E2E-HIS-023-${label}-narrow.png`), await driver().takeScreenshot(), 'base64');
        if (label === 'dark' || label === 'light') {
          await dragSideBar(500);
          await driver().sleep(800);
          writeFileSync(join(shots, `E2E-HIS-023-${label}-wide.png`), await driver().takeScreenshot(), 'base64');
          await dragSideBar(-500);
          await driver().sleep(800);
        }
      }
    } finally {
      await leaveWebview();
      writeFileSync(settings, original);
      await driver().sleep(1500);
    }
    // DESIGN §11.9: a click on the chip's padding selects the tab, as a click on its text does. Last, because the
    // tab's click asks the host, whose answer puts the real tabs back.
    await switchToWebviewWith('#rows[role="listbox"]');
    const padding = await evaluate(`const chip = document.querySelector('#tabs > .filter-chip');
      const tab = chip?.querySelector('.tab');
      if (!tab) return null;
      let clicked = false;
      const seen = () => { clicked = true; };
      tab.addEventListener('click', seen);
      chip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      tab.removeEventListener('click', seen);
      return clicked;`);
    // The real rows and tabs back, as the waiting-box case gets them: the view hidden and shown again.
    await leaveWebview();
    await (await new ActivityBar().getViewControl('Explorer')).openView();
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await switchToWebviewWith('#rows[role="listbox"]');
    await driver().wait(async () => (await evaluate("return document.querySelectorAll('.row').length;")) >= 3, TIMEOUT, 'the real rows back');
    const real = await evaluate(`const tab = document.querySelector('#tabs .tab');
      return tab ? { text: tab.textContent, title: tab.title } : null;`);

    const report = JSON.stringify({ log, seen, real, pressed, padding });
    assert.equal(seen.chips, 3, `three chips: ${report}`);
    for (const each of seen.classes) assert.match(each, /\bfilter-chip\b/, `a tab is not a filter chip: ${report}`);
    // The pinned chip is the one that is not pressed, so its colours are the Log chip's own.
    assert.deepEqual(seen.look, Object.fromEntries(LOOK.map((name) => [name, log[name]])), `the tab chip does not look like the Log's filter chip: ${report}`);
    assert.ok(Math.abs(seen.height - log.height) <= 1, `the chip is ${seen.height} px high, the Log's ${log.height} px: ${report}`);
    assert.equal(new Set(seen.tops).size, 1, `the chips are not on one line: ${report}`);
    assert.ok(seen.rowFits && seen.rowHeight <= log.height + 12, `the tab row is more than one line: ${report}`);
    assert.deepEqual(seen.ellipsis, ['ellipsis', 'ellipsis', 'ellipsis'], `a path is not cut with an ellipsis: ${report}`);
    for (const each of seen.shown) assert.deepEqual(each, { end: true, start: false }, `a long path is not cut at its start with its file name shown: ${report}`);
    assert.deepEqual(seen.titles, [`Following: ${LONG}`, ...PINNED], `the full path is not the hover text: ${report}`);
    assert.deepEqual(seen.texts, [`Following: ${LONG}`, ...PINNED], `the accessible name is not the full path: ${report}`);
    assert.deepEqual(seen.closes, [null, ...PINNED.map((each) => `Close ${each}`)], `the close buttons: ${report}`);
    assert.ok(seen.space >= 2, `"Following:" runs into its path (${seen.space} px between them): ${report}`);
    assert.ok(seen.paths[0] > seen.paths[1] && seen.paths[0] > seen.paths[2], `the active chip did not keep the most of its path: ${report}`);
    assert.equal(padding, true, `a click on the chip's padding does not select its tab: ${report}`);
    for (const [label, state] of Object.entries(pressed)) {
      const bar = /^(.+?) 0px -2px 0px 0px inset$/.exec(state.active.shadow);
      assert.ok(bar, `${label}: the active chip has no 2 px bar: ${JSON.stringify(state)}`);
      assert.notEqual(bar[1], state.active.background, `${label}: the bar is the chip's own fill: ${JSON.stringify(state)}`);
      assert.ok(!/rgba\(0, 0, 0, 0\)/.test(bar[1]), `${label}: the bar is transparent: ${JSON.stringify(state)}`);
      assert.equal(state.other.shadow, 'none', `${label}: an inactive chip has a bar: ${JSON.stringify(state)}`);
    }
    // The host's own label: the page adds "Following: ", once.
    assert.deepEqual(real, { text: `Following: ${FILE}`, title: `Following: ${FILE}` }, `the real following tab: ${report}`);
  });
});
