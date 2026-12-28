/**
 * Driving the rendered chrome without going through the command palette.
 *
 * No assertions live here — it is tier 3's counterpart to `tests/integration/support/`.
 *
 * **The command palette is not usable as a test surface in this stack**, and that cost
 * four sittings' worth of wrong theories, so the measurements are written down rather than
 * left to be rediscovered:
 *
 * - `Workbench.openCommandPrompt()` presses Ctrl and Shift and never releases them
 *   (`Workbench.js:138` — `keyDown(ctl).keyDown(SHIFT).sendKeys('p').perform()` with no
 *   `keyUp`). Releasing them by hand changes nothing measurable, so this is a real bug but
 *   not the cause.
 * - The cause is that `InputBox.create()` resolves as soon as the widget is *visible*,
 *   while its `<input>` is not yet interactable. `setText` then throws
 *   `element not interactable` on an element that `isDisplayed()` calls true and that
 *   accepts `sendKeys` when looked up directly.
 * - It cannot be polled away. Retrying `setText` on the same object never converges;
 *   re-resolving the widget each poll never converges either; only closing and reopening
 *   the whole palette does, and measured over five attempts that was **4 of 5, one of them
 *   after 19s and one failing outright after 30s**. A gate cannot be built on that.
 *
 * Clicking a contributed surface is reliable — 4 of 4, under two seconds each — and is the
 * better test regardless: REQ-TST-030 asks for the *rendered chrome*, and a status bar
 * item a user clicks is more of it than a command id typed into a text box.
 */

const { ActivityBar, BottomBarPanel, By, EditorView, InputBox, Key, VSBrowser } = require('vscode-extension-tester');

const TIMEOUT = 30_000;

/**
 * VS Code prefixes a contributed status bar id with the publisher and extension name, so
 * `gongjubao.branch` is rendered as `wireless-cable.gongjubao.gongjubao.branch`. Matched
 * on the suffix, because that prefixing is VS Code's business and has changed before.
 */
const BRANCH_WIDGET = By.css('[id$="gongjubao.branch"]');

/**
 * Wait until the workbench is up *and* this extension has contributed its containers.
 *
 * The second half is what makes it a real predicate rather than a hopeful one:
 * `waitForWorkbench` resolves on the workbench shell, which is up well before the
 * extension host has run our activation.
 */
async function ready() {
  // Defensive, and it earns its place the moment a second suite drives a webview: the
  // driver's frame is session state, so a suite that switches into one and fails before
  // switching back leaves every later suite looking at the wrong document.
  await VSBrowser.instance.driver.switchTo().defaultContent();
  await VSBrowser.instance.waitForWorkbench();
  // Nothing can be clicked underneath a modal, and one left by an earlier suite fails this
  // one on the activity bar with no hint of where it came from.
  await dismissModals('left over when this suite started');
  // `Commit`, not `Git`. REQ-TW-018 moved the Git container into the **panel**, where it is
  // a tab rather than an activity-bar control — a wait for `Git` would fail every suite, and
  // its message ("the extension never activated") would be wrong: the extension has
  // activated and the container is somewhere else. `Commit` is the one
  // container still in the activity bar, and it is contributed by the same activation.
  await VSBrowser.instance.driver.wait(
    async () => (await new ActivityBar().getViewControl('Commit')) !== undefined,
    TIMEOUT,
    'the Commit container never appeared, so the extension never activated',
  );
}

/**
 * Open the Git container, which now lives in the panel (REQ-TW-018).
 *
 * By clicking its tab in the panel's composite bar. `vscode-extension-tester` models the
 * panel's built-in tabs and not a contributed one, and driving the command palette to run
 * `workbench.view.extension.gongjubao-git` succeeds about four times in five — measured,
 * see `runCommandByKeyboard`. The tab is a DOM element with a stable label.
 */
/**
 * A record of the panel's tab switches, for a suite chasing who switched it (E2E-LOG-134's before-all): a
 * MutationObserver in the workbench notes every change of a panel tab's `checked` class with its time, the panel's
 * state and the focused element; `openGitPanel` adds what it clicked. `panelLog()` reads it back.
 */
const PANEL_STATE = `
  const panel = document.querySelector('.part.panel');
  const checked = [...document.querySelectorAll('.part.panel .composite-bar .action-item.checked .action-label')].map((each) => each.textContent.trim());
  const focus = document.activeElement;
  return { panel: panel ? (panel.offsetParent !== null ? 'open' : 'hidden') : 'none',
    maximised: !!document.querySelector('.monaco-workbench.maximized-panel, .part.panel.maximized') || document.querySelector('.part.panel')?.parentElement?.classList.contains('maximized') || false,
    hasFocus: document.hasFocus(), overlays: [...document.querySelectorAll('.context-view, .monaco-dialog-box, .quick-input-widget')].filter((each) => each.offsetParent !== null && getComputedStyle(each).display !== 'none').map((each) => each.className.split(' ')[0]),
    xterm: (document.querySelector('.part.panel .xterm-rows')?.textContent ?? '').trim().length,
    checked, focus: focus ? focus.tagName + (focus.className ? '.' + String(focus.className).split(' ').slice(0, 3).join('.') : '') + (focus.getAttribute('aria-label') ? '[' + focus.getAttribute('aria-label').slice(0, 40) + ']' : '') : null };`;
async function watchPanel() {
  await VSBrowser.instance.driver.executeScript(`
    const state = () => { ${PANEL_STATE} };
    window.__panelLog = [{ t: Date.now(), what: 'watch', ...state() }];
    window.__panelObserver?.disconnect();
    window.__panelObserver = new MutationObserver((records) => {
      for (const record of records) {
        const item = record.target;
        if (!item.classList?.contains('action-item') || !item.closest('.part.panel .composite-bar')) continue;
        const was = (record.oldValue ?? '').split(' ').includes('checked'), now = item.classList.contains('checked');
        if (was !== now) window.__panelLog.push({ t: Date.now(), what: (now ? 'checked ' : 'unchecked ') + item.textContent.trim(), ...state() });
      }
    });
    window.__panelObserver.observe(document.querySelector('.monaco-workbench'), { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    // Modifier keys as the workbench sees them: a Control pressed and never released turns the next click into a
    // Ctrl+click (\`toggle\` does that).
    if (!window.__panelKeys) {
      window.__panelKeys = true;
      for (const type of ['keydown', 'keyup']) window.addEventListener(type, (event) => {
        if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key) && window.__panelLog) window.__panelLog.push({ t: Date.now(), what: type + ' ' + event.key, ...state() });
      }, true);
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dragstart', 'dragend', 'drop', 'contextmenu', 'dblclick', 'auxclick']) window.addEventListener(type, (event) => {
        if (!window.__panelLog || !event.target.closest?.('.part.panel')) return;
        const at = event.target.closest('.action-item') ?? event.target;
        const box = at.getBoundingClientRect();
        window.__panelLog.push({ t: Date.now(), what: type + ' ' + (at.textContent.trim().slice(0, 20) || at.className.slice(0, 40)) + ' at ' + event.clientX + ',' + event.clientY
          + ' box ' + [box.left, box.top, box.width, box.height].map(Math.round).join(',') + ' detail ' + event.detail + ' trusted ' + event.isTrusted + (event.ctrlKey ? ' +ctrl' : '') + (event.defaultPrevented ? ' prevented' : ''), ...state() });
      }, true);
    }`);
}
async function notePanel(what) {
  await VSBrowser.instance.driver.executeScript(`if (window.__panelLog) { const state = () => { ${PANEL_STATE} }; window.__panelLog.push({ t: Date.now(), what: arguments[0], ...state() }); }`, what).catch(() => undefined);
}
async function panelLog() {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  return driver.executeScript(`const log = window.__panelLog ?? []; const t0 = log[0]?.t ?? 0; return log.map((each) => ({ ...each, t: each.t - t0 }));`);
}

async function openGitPanel() {
  const driver = VSBrowser.instance.driver;
  await notePanel('openGitPanel: toggle(true)');
  // **The panel itself may be closed, and then there is no tab to click.** This waited for a
  // rendered `GIT` label, which exists only while the panel is open — so any suite that left
  // it closed made every later one time out with "the Git tab never appeared", naming a tab
  // that was never going to be drawn (seen on CI: seven suites in a
  // row). Opening the panel first is idempotent: `toggle(true)` on an open panel does nothing.
  try {
    await new BottomBarPanel().toggle(true);
  } catch {
    // An older workbench, or a panel that is already open and refuses the call. The wait
    // below is still the real check.
  } finally {
    // `toggle` leaves Control held when it opens the panel (measured: a Shift press read `ctrlKey` true
    // right after it, false right before), like `openCommandPrompt` above, so the next suite's keys went out as
    // Ctrl+Down and Ctrl+Enter and VS Code's menu ignored them (E2E-CMT-082 after E2E-GIT-042).
    // `actions().clear()` does not release it; a key-up of the same key does.
    const ctl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
    await driver.actions().keyDown(ctl).keyUp(ctl).perform();
  }
  // **By VS Code's own command for the container, never a click on its tab.** The panel ignores a click on one of its
  // tabs that comes too soon after it switched tabs: measured (a MutationObserver on the tabs and
  // every pointer event on them), a trusted click on Git, detail 1, no modifier, not prevented, inside the tab's box,
  // did nothing 116–239 ms after a click on Terminal or on Problems, and switched the panel every time from 309 ms
  // on. E2E-LOG-134's reload (Terminal, then Git) lost both of its clicks that way and timed out with TERMINAL
  // checked. `Focus on Repositories View`, the command VS Code registers for the container's Repositories view,
  // shows the container without going through the tab, so nothing has to be timed (there is no `View: Show Git` in
  // the palette). It runs every time, Git already checked or not: the click did, and left the workbench's focus in
  // the Repositories tree (the trace: `DIV.monaco-list[Repositories]` after every click), which callers rely on.
  // Returning early when Git was checked left focus wherever the last suite put it, and E2E-A11Y-001's
  // `#filter-text.focus()` in the Log then read back no active element (after the merge view).
  const gitChecked = async () => {
    await driver.switchTo().defaultContent();
    const checked = await driver.findElements({ css: '.part.panel .composite-bar .action-item.checked .action-label' });
    return !!checked[0] && (await checked[0].getText().catch(() => '')).trim().toUpperCase() === 'GIT';
  };
  await notePanel('openGitPanel: Focus on Repositories View');
  await runCommandByKeyboard('Focus on Repositories View');
  return driver.wait(gitChecked, TIMEOUT, '`Focus on Repositories View` did not make Git the panel\'s tab');
}

/** The status bar's branch widget, once the extension has drawn it. */
async function branchWidget() {
  const driver = VSBrowser.instance.driver;
  return driver.wait(
    async () => (await driver.findElements(BRANCH_WIDGET))[0] ?? false,
    TIMEOUT,
    'the status bar never showed the branch widget',
  );
}

/**
 * Click the branch widget and return the quick pick it opens (REQ-BRN-001).
 *
 * This is the entry point a user has: the widget's command is `gongjubao.showBranches`.
 */
async function openBranchesPopup() {
  await (await branchWidget()).click();
  return InputBox.create(TIMEOUT);
}

/**
 * Type into whatever quick input has focus.
 *
 * `InputBox.setText` and `InputBox.cancel` both reach for the widget's `<input>` and
 * `sendKeys` to it, which is the call that intermittently throws `element not
 * interactable` — see the header. Driver-level actions go to the *focused* element and
 * need no element to be interactable, so they do not have the problem at all.
 */
async function type(text) {
  await VSBrowser.instance.driver.actions().sendKeys(text).perform();
}

/** Close whatever quick input is open. The counterpart to `type`, for the same reason. */
async function dismiss() {
  await VSBrowser.instance.driver.actions().sendKeys(Key.ESCAPE).perform();
}

/**
 * Open the Log view and switch the driver into it (REQ-TST-031).
 *
 * A webview *view* in the side bar, not an editor, so `WebView`'s page object does not
 * apply — the frames are entered by hand. There are two, nested: VS Code's own
 * `iframe.webview` host and the extension's `iframe#active-frame` inside it. Asserting
 * from outside them would be asserting on extension-side state, which REQ-TST-031 exists
 * to forbid.
 *
 * The caller is inside the webview document when this returns, and must call
 * `leaveWebview()` — `ready()` also recovers, for the suite that fails before it can.
 */
async function openLogWebview() {
  await openGitPanel();
  // By content, not by position. Once any suite has opened a panel — the merge view, the
  // rebase editor — there is more than one webview alive, and taking the first one found
  // lands in whichever the DOM happens to list first.
  //
  // `#scroller[role="grid"]`, **not** `.row`: REQ-HIS-032 made the History view a webview and
  // its rows are `.row` too, so `.row` matched whichever of the two the DOM listed first and
  // the log's own elements then read back `null`. The grid is the log's and nothing else's.
  await switchToWebviewWith('#scroller[role="grid"]');
}

/**
 * Switch into whichever webview contains `selector`, and say so if none does.
 *
 * `WebView().switchToFrame()` picks a frame by heuristic, and with more than one webview
 * alive — this extension has the Log view in the side bar *and* a panel in the editor — it
 * can land on the wrong one. The symptom is a `querySelector` returning null in a test that
 * looks correct, while an earlier test in the same file passed.
 *
 * Picking by content is deterministic and self-verifying: the frame this returns is the one
 * with the thing the caller is about to assert on, or the call fails saying it looked.
 */
async function switchToWebviewWith(selector) {
  const driver = VSBrowser.instance.driver;
  const found = await driver.wait(async () => {
    await driver.switchTo().defaultContent();
    for (const host of await driver.findElements(By.css('iframe.webview'))) {
      try {
        await driver.switchTo().frame(host);
        const inner = (await driver.findElements(By.css('iframe#active-frame')))[0];
        if (!inner) {
          await driver.switchTo().defaultContent();
          continue;
        }
        await driver.switchTo().frame(inner);
        if (await driver.executeScript(`return !!document.querySelector(arguments[0]);`, selector)) return true;
      } catch {
        // A frame that went away mid-search. The next pass re-reads them all.
      }
      await driver.switchTo().defaultContent();
    }
    return false;
  }, TIMEOUT, `no webview on screen contains \`${selector}\``);
  return found;
}

/**
 * Run a command from the palette, using nothing but keyboard actions.
 *
 * The palette is usable when driven by keyboard actions. Driven through `InputBox.setText()` it
 * succeeded four times in five, one taking 19 seconds: that call reaches for the widget's `<input>` and
 * `sendKeys` to it, and separately shells out to `clipboardy`. WebDriver considers several
 * of VS Code's rendered elements not interactable, and that input is one of them.
 *
 * Keyboard *actions* go to whatever has focus and need no element to be interactable, and
 * they are reliable here: the keyboard-only suite types into the log's filter field
 * throughout. Driven this way the palette opened and ran a command on the first attempt.
 *
 * The field is pre-filled with `>` when the palette opens, so the prefix is checked rather
 * than assumed — typing a second one happens to work and is not something to rely on.
 */
/** Whether a palette row's label is the command `name`: the whole title, alone or after a category, then its end or a comma. */
function isCommand(label, name) {
  const text = (label ?? '').toLowerCase();
  const wanted = name.toLowerCase();
  const at = text.indexOf(wanted);
  const end = text[at + wanted.length];
  return at >= 0 && (at === 0 || text.slice(at - 2, at) === ': ') && (end === undefined || end === ',');
}

async function runCommandByKeyboard(name) {
  const driver = VSBrowser.instance.driver;
  // The palette is the workbench's. Called from inside a webview's frame (a suite whose `before` entered the Log,
  // then a case that opens it again), `read` below saw no palette there, and each pass opened it again
  // while the text went to the frame; the palette stood open and empty until the wait timed out.
  await driver.switchTo().defaultContent();
  const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
  const target = `>${name}`;
  /**
   * Every key goes to the palette or not at all. The palette opens on its recently-used
   * list, and something opening beside the file (the blame pane that follows it) can close it
   * again: keys sent then landed in the file, and an Enter ran the recently-used row —
   * logged as `GongJuBao: Show Diff` runs "GongJuBao: Annotate with GongJuBao, recently
   * used" (an older command title). So each pass reads the palette first: closed, it is opened; open but not holding
   * the text, the text is typed into its focused input; holding it, Enter goes only when the
   * focused row is the command asked for.
   */
  const read = () => driver.executeScript(`
    const input = document.querySelector('.quick-input-box input');
    const open = !!input && input.offsetParent !== null;
    const row = document.querySelector('.quick-input-list .monaco-list-row.focused')
      ?? document.querySelector('.quick-input-list .monaco-list-row');
    // Whether a row further down is exactly the command: a longer title sharing the words can
    // rank first ("Blame Previous Revision" above "Blame Revision"), and one title is
    // the start of others ("GongJuBao: Blame"), so the title must end where the label does or at
    // its first comma (", recently used"), and start the label or follow a category ("GongJuBao: ").
    const is = (label) => { const text = (label ?? '').toLowerCase(); const at = text.indexOf(arguments[0]); const end = text[at + arguments[0].length];
      return at >= 0 && (at === 0 || text.slice(at - 2, at) === ': ') && (end === undefined || end === ','); };
    const exact = open && [...document.querySelectorAll('.quick-input-list .monaco-list-row')]
      .some((each) => is(each.getAttribute('aria-label')));
    return { open, focused: open && document.activeElement === input, exact,
      value: open ? input.value : null, row: open ? row?.getAttribute('aria-label') ?? null : null };`, name.toLowerCase());
  let state = null;
  let done = false;
  await driver.wait(async () => {
    state = await read();
    if (!state.open) {
      await driver.actions().keyDown(ctrl).keyDown(Key.SHIFT).sendKeys('p').keyUp(Key.SHIFT).keyUp(ctrl).perform();
      return false;
    }
    if (!state.focused) {
      await driver.executeScript(`document.querySelector('.quick-input-box input').focus();`);
      return false;
    }
    if (state.value !== target) {
      await driver.actions().keyDown(ctrl).sendKeys('a').keyUp(ctrl).sendKeys(target).perform();
      return false;
    }
    const matches = isCommand(state.row, name);
    if (!matches && state.exact) {
      // Down to the row that is the command, never Enter on another one.
      await driver.actions().sendKeys(Key.ARROW_DOWN).perform();
      return false;
    }
    if (!matches) return false;
    console.log(`palette: \`${name}\` runs "${state.row}"`);
    await driver.actions().sendKeys(Key.ENTER).perform();
    done = true;
    return true;
  }, TIMEOUT).catch(() => undefined);
  if (!done) throw new Error(`the palette did not run \`${name}\`: ${JSON.stringify(state)}`);
  // Until the workbench's `inQuickInput` context is false again, a key is the palette's: Ctrl+Home resolved to
  // `quickInput.first`, not the editor's `cursorTop`, though the focus was already in the editor. The quick input
  // clears that context in its focus tracker's blur handler, which runs in a `setTimeout(0)` after the focus left it,
  // and Chrome runs input before timers. So wait until the palette holding this command is gone (hidden with the
  // focus outside it, or reused by a quick pick the command opened), then let one timer task of the page run: it
  // comes after the tracker's, which was queued when the focus left.
  await driver.wait(async () => {
    const after = await read();
    if (after.open) return after.value !== target;
    return driver.executeScript("return !document.activeElement?.closest('.quick-input-widget');");
  }, TIMEOUT).catch(async () => { throw new Error(`the palette stayed open after \`${name}\` ran: ${JSON.stringify(await read())}`); });
  const tick = `${name} ${Date.now()}`;
  await driver.executeScript('const tick = arguments[0]; setTimeout(() => { window.gongjubaoTestTick = tick; }, 0);', tick);
  await driver.wait(() => driver.executeScript('return window.gongjubaoTestTick === arguments[0];', tick), TIMEOUT)
    .catch(() => { throw new Error(`the page ran no timer within ${TIMEOUT} ms after \`${name}\` ran`); });
}

/**
 * Right-click something inside a webview, by dispatching the event.
 *
 * **WebDriver's pointer actions do not reach inside VS Code's nested webview frames.**
 * Measured in one window, with a capturing listener on the frame's `document`:
 *
 *     element.click()                             pointerdown, mousedown, click   ✓
 *     actions().click(element)                    nothing                         ✗
 *     actions().contextClick(element)             nothing                         ✗
 *     actions().move({origin}).press(RIGHT)       nothing                         ✗
 *     dispatchEvent(new MouseEvent('contextmenu'))  contextmenu, 22 menu items    ✓
 *
 * The element-click *command* works because it is not an action — chromedriver resolves the
 * element's browsing context itself. Actions are viewport coordinates, and something in the
 * webview host / active-frame nesting loses them; ChromeDriver 148.0.7778.178 is driving
 * Chrome 148.0.7778.280 here, which is the kind of mismatch that breaks input synthesis and
 * leaves everything else working. Keyboard actions are unaffected — the keyboard-only suite
 * drives real keys throughout — so it is the pointer path specifically.
 *
 * A `contextClick` that silently delivers nothing is the worst failure available: the test
 * waits, times out, and reports the menu as missing. That is what "no menu appeared for
 * `.row .subject`" meant, in a page whose handler was never called.
 *
 * What this exercises: the page's own `contextmenu` handler, the round trip to the
 * extension, and the menu it renders back. What it does not: the browser's native
 * right-click delivery, which is the part that is broken here anyway.
 */
/**
 * Right-click the row whose text contains `text`, wherever it happens to be.
 *
 * By content, never by position, and that is a repair rather than a preference. These
 * suites used `rightClickInWebview('.row .subject', 1)` — "the second row in the DOM" —
 * which was the second-newest commit for as long as the log was a full-height side bar.
 * REQ-TW-018 moved it into a **365 px panel column**; the visible window changed, index 1
 * stopped being the commit the test meant, and the rebase editor opened with one row where
 * two were expected. A subject is what the test is actually talking about.
 *
 * Scrolls the row into view first: the log renders a window over the history
 * (REQ-PERF-002), so a row that exists in the DOM may still be outside the viewport, and a
 * `contextmenu` dispatched at its centre would carry coordinates off-screen.
 */
async function rightClickRowContaining(text, selector = '.row') {
  const dispatched = await VSBrowser.instance.driver.executeScript(`
    const rows = [...document.querySelectorAll(arguments[1])];
    const target = rows.find((row) => row.textContent.includes(arguments[0]));
    if (!target) return false;
    target.scrollIntoView({ block: 'center' });
    const box = target.getBoundingClientRect();
    target.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
      clientX: Math.round(box.left + box.width / 2),
      clientY: Math.round(box.top + box.height / 2),
    }));
    return true;`, text, selector);
  if (!dispatched) {
    const seen = await VSBrowser.instance.driver.executeScript(
      `return [...document.querySelectorAll(arguments[0])].map((row) => row.textContent.trim()).slice(0, 20);`,
      selector);
    throw new Error(`no \`${selector}\` contains ${JSON.stringify(text)} — the webview shows ${JSON.stringify(seen)}`);
  }
}

/** Focus the row whose text contains `text`, for the keyboard flows. */
async function focusRowContaining(text, selector = '.row') {
  const focused = await VSBrowser.instance.driver.executeScript(`
    const rows = [...document.querySelectorAll(arguments[1])];
    const target = rows.find((row) => row.textContent.includes(arguments[0]));
    if (!target) return false;
    target.scrollIntoView({ block: 'center' });
    target.focus();
    return document.activeElement === target || target.contains(document.activeElement);`, text, selector);
  if (!focused) throw new Error(`could not focus a \`${selector}\` containing ${JSON.stringify(text)}`);
}

async function rightClickInWebview(selector, index = 0) {
  const dispatched = await VSBrowser.instance.driver.executeScript(`
    const target = document.querySelectorAll(arguments[0])[arguments[1]];
    if (!target) return false;
    const box = target.getBoundingClientRect();
    target.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
      clientX: Math.round(box.left + box.width / 2),
      clientY: Math.round(box.top + box.height / 2),
    }));
    return true;`, selector, index);
  if (!dispatched) throw new Error(`nothing matched \`${selector}\` in the webview`);
}

/**
 * A click in VS Code outside every webview, on the editor area, as a user clicks there.
 *
 * Not an event dispatched in the page: such a click never reaches the webview's document, which is the
 * whole of the bug. A real pointer click through WebDriver moves the focus out of the webview's frame.
 * `where` is a workbench part outside the webview (the editor area by default; the activity bar for a
 * webview that fills the editor area). Leaves the driver in the workbench document.
 */
async function clickOutsideWebview(where = '.part.editor') {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  const editor = await driver.findElement(By.css(where));
  await driver.actions().move({ origin: editor }).click().perform();
}

/** Drags the sash between the side bar and the editor by `dx` px (from the main document). */
async function dragSideBar(dx) {
  const driver = VSBrowser.instance.driver;
  const sash = await driver.executeScript(`
    const bar = document.querySelector('.part.sidebar')?.getBoundingClientRect();
    return bar ? [...document.querySelectorAll('.monaco-sash.vertical')].find((each) => Math.abs(each.getBoundingClientRect().left + each.getBoundingClientRect().width / 2 - bar.right) <= 4) ?? null : null;`);
  if (!sash) throw new Error('no sash at the side bar\'s edge');
  await driver.actions().move({ origin: sash }).press().move({ origin: 'pointer', x: Math.round(dx / 2), y: 0 }).move({ origin: 'pointer', x: dx - Math.round(dx / 2), y: 0 }).release().perform();
}

/** Return the driver to the workbench document. */
async function leaveWebview() {
  await VSBrowser.instance.driver.switchTo().defaultContent();
}

/**
 * Close every editor, answering the rebase editor's discard prompt if it appears.
 *
 * Teardown for any suite that opened the interactive rebase editor, and it is not optional.
 * `RebaseEditor.open()` returns a promise that settles when the plan is confirmed or the
 * panel disposed, and the operation awaiting it holds the repository's queue — so a panel
 * left open **wedges the extension**. The next suite's commands then do nothing at all, and
 * report it as "no menu appeared" or "the lens never appeared" in a file that is innocent.
 *
 * Escape is not an answer: it cancels the *close*, so the panel stays and the queue stays
 * held. The `Discard` button is the one that lets go.
 */
async function closeAll() {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  const closing = new EditorView().closeAllEditors().catch(() => undefined);

  // Raced against the prompt rather than sequenced after it: `closeAllEditors` does not
  // resolve while a modal is up, so waiting for it first would wait forever.
  //
  // Which prompt appears depends on the panel — the rebase editor asks whether to discard
  // an edited plan (REQ-RWR-045), and a panel over a file git has changed underneath can
  // ask about saving — so the button is matched by meaning rather than by one label. Escape
  // is the fallback and it is not an answer: it cancels the *close*, so the panel stays.
  // The loop therefore ends on "no modal is up", never on "I pressed something".
  const said = await dismissModals('after closing the editors');
  await closing;
  return said;
}

/** Close every editor and answer what they ask; it leaves the workbench with no modal. */
const closeEditors = () => closeMergeView('after closing the editors');

/**
 * Close every editor when a three-way merge view or a side-by-side comparison may be among them, answering its prompt
 * (REQ-CNF-043).
 *
 * Each asks about unsaved work ("exit without applying changes?", "unsaved edits") from its panel's dispose handler, so *after* the panel has
 * gone and after `closeEditors`' own look for a modal: a guess of how long to wait for it leaked the prompt into the
 * next suite (E2E-CMT-081 after E2E-DIF-059). Asked instead: the page says, once its last edit
 * report has gone to the host, whether that report said "edited" (`data-edited`); when it did, the prompt must come,
 * and is waited for in full and answered Exit or Discard Edits. Call it from anywhere; it leaves the workbench with no modal.
 */
async function closeMergeView(where) {
  const driver = VSBrowser.instance.driver;
  let edited = false;
  await driver.switchTo().defaultContent();
  const wasUp = (await driver.findElements(By.css('.monaco-dialog-box'))).length > 0;
  // The page with unsaved work, if any: one pass, since a view that is not open has nothing to report.
  for (const host of await driver.findElements(By.css('iframe.webview'))) {
    try {
      await driver.switchTo().frame(host);
      const inner = (await driver.findElements(By.css('iframe#active-frame')))[0];
      if (inner) {
        await driver.switchTo().frame(inner);
        if (await driver.executeScript(`return !!document.querySelector('.mg-grid, .side-by-side-grid');`)) {
          const said = await driver.wait(async () => {
            const now = await driver.executeScript(`return document.body.dataset.reporting === 'pending' ? null : { edited: document.body.dataset.edited === 'true' };`);
            return now ?? false;
          }, TIMEOUT, `the page's last edit report never went ${where}`);
          edited = said.edited;
        }
      }
    } catch {
      // A frame that went away mid-search: it has no view left to ask about.
    }
    await driver.switchTo().defaultContent();
    if (edited) break;
  }
  const asked = (await closeAll()).filter((said) => /exit without applying changes|has unsaved edits/.test(said));
  if (!edited && !wasUp && asked.length > 0) throw new Error(`a view without unsaved work asked ${where}: ${asked[0]}`);
  if (edited && asked.length === 0) {
    await driver.wait(async () => (await driver.findElements(By.css('.monaco-dialog-box'))).length > 0, TIMEOUT,
      `the view with unsaved work did not ask ${where}`);
    await dismissModals(where);
  }
}

/**
 * Clear any modal dialog that is up, and say what it said.
 *
 * A VS Code modal covers the workbench with `.monaco-dialog-modal-block`, so anything left
 * up fails the *next* suite with `element click intercepted` on the activity bar — a
 * message that names a file with nothing wrong in it. Reported as well as cleared, because
 * a dialog nobody expected is worth seeing in the log rather than silently dismissing.
 *
 * Buttons are matched by meaning rather than by one label: which prompt appears depends on
 * the panel — the rebase editor asks whether to discard an edited plan (REQ-RWR-045), and a
 * panel over a file git has changed underneath can ask about saving. Escape is the fallback
 * and it is not an answer — on a close prompt it cancels the close — so the loop ends on
 * "no modal is up", never on "I pressed something".
 *
 * `Exit` is the file merge's (REQ-CNF-017: "Are you sure you want to exit without applying
 * changes?", Exit or Cancel). Escape cancelled it, so E2E-CNF-010's merge panel stayed open
 * behind every later suite and its prompt came back at each suite's start (measured: three
 * times in four suites; once with `Exit`).
 */
async function dismissModals(where) {
  const driver = VSBrowser.instance.driver;
  const DISMISSIVE = /^(discard|discard edits|don't save|do not save|exit|no|ok|yes)$/i;
  const seen = [];
  await driver.wait(async () => {
    const boxes = await driver.findElements(By.css('.monaco-dialog-box'));
    if (boxes.length > 0) {
      const said = await driver.executeScript(
        `return arguments[0].textContent.trim().slice(0, 160);`, boxes[0]);
      if (!seen.includes(said)) {
        seen.push(said);
        console.log(`  note: dismissing a modal ${where}: ${JSON.stringify(said)}`);
      }
    }
    for (const button of await driver.findElements(By.css('.monaco-dialog-box .monaco-button'))) {
      const label = (await driver.executeScript(
        `return arguments[0].textContent.trim();`, button)) ?? '';
      if (DISMISSIVE.test(label)) {
        await button.click();
        return false;
      }
    }
    if ((await driver.findElements(By.css('.monaco-dialog-modal-block'))).length > 0) {
      await driver.actions().sendKeys(Key.ESCAPE).perform();
      return false;
    }
    return true;
  }, TIMEOUT, `a modal dialog stayed up ${where}`);
  return seen;
}

/**
 * Open a workspace file as an editor, from the Explorer.
 *
 * Not `VSBrowser.openResources`: that goes through the `code` command line, and VS Code dropped
 * the request ("CLI open request was dropped"), after which the tester's Quick Open fallback
 * retried without end — an hour in the local CI, and the failure CI's tier 3 had too.
 * The tab element is the evidence it opened, as merge-view.test.js checks it.
 */
async function openInEditor(file, timeout = 30_000) {
  const driver = VSBrowser.instance.driver;
  const explorer = await (await new ActivityBar().getViewControl('Explorer')).openView();
  // A file a suite has just written is not always in the Explorer yet: in a window that has
  // only just opened its watcher had not reported it after 30 s (E2E-DIF-071, E2E-BLM-025, both
  // first in the fresh window; the Explorer listed every other file). A refresh reads the disk.
  //
  // By the section's own Refresh Explorer button, not the palette. VS Code 1.138's palette has
  // no `File: Refresh Explorer` at all (measured in 3 fresh windows, Explorer closed and open: 25 s
  // of `Refresh Explorer, similar commands` and never the command), so every run that needed the
  // refresh failed, and it is needed only while a fresh window's watcher has not caught up: the
  // first suite to write a file and open it at once. It was never a palette race. The section is
  // read again on every round, and a stale one is a retry: it re-renders as the files arrive
  // (measured once in five windows, a StaleElementReferenceError on the button's click).
  let item;
  let refreshed = false;
  await driver.wait(async () => {
    try {
      const [section] = await explorer.getContent().getSections();
      item = await section.findItem(file).catch(() => undefined);
      if (item !== undefined) return true;
      const refresh = refreshed ? undefined : await section.getAction('Refresh Explorer');
      if (refresh) {
        await refresh.click();
        refreshed = true;
        console.log(`explorer: ${file} was not listed yet; refreshed the section`);
      }
    } catch (error) {
      if (error.name !== 'StaleElementReferenceError') throw error;
    }
    return false;
  }, timeout, `${file} never appeared in the Explorer`).catch(async (error) => {
    const sections = await explorer.getContent().getSections();
    const seen = await Promise.all(sections.map(async (each) => ({
      title: await each.getTitle().catch(() => '?'),
      expanded: await each.isExpanded().catch(() => '?'),
      items: await each.getVisibleItems().then((items) => Promise.all(items.map((i) => i.getLabel()))).catch((e) => String(e.message).slice(0, 80)),
    })));
    throw new Error(`${error.message}; the Explorer showed ${JSON.stringify(seen)}`);
  });
  await item.select();
  const tab = By.css(`.tabs-container .tab[aria-label^="${file}"]`);
  await driver.wait(async () => (await driver.findElements(tab)).length > 0, timeout, `${file} never opened as an editor`);
  // Selecting in the Explorer leaves the keyboard there; `openResources` used to leave it in
  // the editor, and a command that acts on the editor needs it there. Clicking the tab moves it.
  await (await driver.findElement(tab)).click();
}

/**
 * A real key press that closes the webview that has the keyboard: pressed and released with the driver
 * in the workbench, never inside the webview's frame. Chromedriver sends a key to the frame it is in,
 * and waits for that frame's renderer to answer; when the key closes the page, the renderer can be gone
 * first, and the driver waits 600 s ("Timed out receiving message from renderer: 600.000"), every later
 * command behind it. Seen on the key-up and on the key-down itself: E2E-RVW-021's after-each hook
 * (2 × 300 s), and 1 Escape in 25.
 * From the workbench the key still reaches the page that has the focus; the page acts on keydown.
 * The release is a command of its own. Ctrl+W with press and release in one command, also from the workbench, got no answer
 * in rare rounds on a busy computer.
 */
async function closingKeys(...keys) {
  const driver = VSBrowser.instance.driver;
  await leaveWebview();
  let actions = driver.actions();
  for (const key of keys) actions = actions.keyDown(key);
  await actions.perform();
  await driver.actions().clear();
}

/**
 * The side-by-side view of Index ↔ Local, from the Changes row's menu (Compare with Staged Version).
 *
 * REQ-DIF-103 made Show Diff the HEAD ↔ working tree view that stages by checkbox, so a suite about
 * the index column, its arrows or the editable working tree opens this one instead.
 */
async function compareWithStaged(file, timeout = 30_000) {
  const { fromChangesRow } = require('./changes-tree');
  await fromChangesRow(file, 'Compare with Staged Version', timeout);
}

/**
 * Skip this case, or from a hook its suite, saying why: the reason goes beside the pending case in
 * the test report (`tools/mocha-results.cjs`). The only way a tier 3 suite skips (UT-TST-062b).
 */
function skipBecause(context, reason) {
  const runnable = context.runnable();
  (runnable.type === 'hook' ? runnable.parent : runnable).skipReason = reason;
  context.skip();
}

/** Closes the panel when it is open: VS Code has no Hide Panel in the palette otherwise. */
async function hidePanel() {
  const open = () => VSBrowser.instance.driver.executeScript(`const panel = document.querySelector('.part.panel'); return !!panel && panel.offsetParent !== null && panel.getBoundingClientRect().height > 0;`);
  await leaveWebview();
  if (!(await open())) return;
  await runCommandByKeyboard('View: Hide Panel');
  await VSBrowser.instance.driver.wait(async () => !(await open()), 10_000, 'the panel to close');
}

module.exports = {
  skipBecause, compareWithStaged, closingKeys, openInEditor, ready, branchWidget, openBranchesPopup, type, dismiss, openLogWebview, openGitPanel, hidePanel, leaveWebview,
  clickOutsideWebview, dragSideBar,
  switchToWebviewWith, closeEditors, closeMergeView, dismissModals, rightClickInWebview, runCommandByKeyboard,
  rightClickRowContaining, focusRowContaining, watchPanel, notePanel, panelLog,
};
