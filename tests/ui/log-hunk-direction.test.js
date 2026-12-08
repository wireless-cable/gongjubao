/**
 * E2E-DIF-045 — the hunk menu offers one direction, in a real window.
 *
 * @covers REQ-DIF-045
 *
 * `UT-DIF-045` proves the decision and `IT-DIF-045` proves git answers it. Neither can see
 * the part this asserts: that `gongjubao.hunkAction` reaches a `when` clause at all, and
 * that the submenu a user opens therefore holds *one* of the two entries rather than both.
 * A context key that is computed correctly and published to nothing looks identical from
 * every tier below this one.
 *
 * **The first tier-3 suite here to drive a native VS Code menu.** Every other one asserts on
 * webview DOM, which is this extension's own; this is the workbench's, reached through
 * `TextEditor.openContextMenu()` and a nested `select()`. Both menus are closed explicitly —
 * a menu left open is exactly the kind of state the runner's ordering note warns makes later
 * suites fail in files that are innocent.
 *
 * **The fixture is built here and removed again.** The scratch repository is linear and
 * shared, and this needs a commit that is *not* an ancestor of `HEAD` — which is the whole
 * distinction under test, and which no other suite's fixture provides.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { VSBrowser, DiffEditor, EditorView, ContextMenu } = require('vscode-extension-tester');
const {
  ready, openGitPanel, openLogWebview, leaveWebview, dismissModals, runCommandByKeyboard,
} = require('./support/chrome');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const SIDE_BRANCH = 'e2e-hunk-direction';
const ON_HEAD = 'hunk direction: on head';
const OFF_HEAD = 'hunk direction: off head';
const FILE = 'hunk-direction.txt';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

describe('E2E-DIF-045 — one direction in the hunk menu', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  /** Leave the Git tab and come back, which is what makes the log re-read the repository. */
  const reloadLog = async () => {
    await driver().switchTo().defaultContent();
    for (const tab of await driver().findElements({ css: '.part.panel .composite-bar .action-label' })) {
      if ((await tab.getText().catch(() => '')).trim().toUpperCase() === 'TERMINAL') {
        await tab.click();
        break;
      }
    }
    await driver().wait(async () => {
      const chosen = await driver().findElements(
        { css: '.part.panel .composite-bar .action-item.checked .action-label' });
      const label = chosen[0] ? (await chosen[0].getText().catch(() => '')).trim().toUpperCase() : '';
      // Terminal shown, not merely Git unchecked: mid-switch no tab is checked, and Git clicked then was undone by the
      // Terminal's own activation landing after it (E2E-LOG-134's diagnostics: TERMINAL checked, no Log).
      return label === 'TERMINAL';
    }, TIMEOUT, 'the panel never showed the Terminal tab');
    await openGitPanel();
  };

  /**
   * Open the diff of one commit against its parent, by the route a user takes.
   *
   * Selecting the row fetches the details pane; the file row inside it posts `openFileDiff`,
   * which opens `<commit>^ ↔ <commit>` — two commits, which is what REQ-DIF-045 is about.
   */
  const openDiffOf = async (subject) => {
    await openLogWebview();
    await driver().wait(async () => await evaluate(
      `const row = [...document.querySelectorAll('.row')]`
      + `  .find((r) => (r.querySelector('.subject') || {}).textContent?.includes(${JSON.stringify(subject)}));`
      + `if (row) row.click();`
      + `return Boolean(row);`), TIMEOUT, `the log never showed "${subject}"`);
    // Wait for the pane to be *this* commit's before clicking anything in it. The details
    // pane is not cleared while the next commit's details are fetched, so clicking the first
    // `.file-entry` found reopens the previous commit's diff — which is what this suite did
    // first, and it fails as "the menu never changed" rather than as "the wrong file".
    await driver().wait(async () => await evaluate(
      `const pane = document.querySelector('.message');`
      + `return Boolean(pane && pane.textContent.includes(${JSON.stringify(subject)}));`),
      TIMEOUT, `the details pane never showed "${subject}"`);
    await driver().wait(async () => await evaluate(
      `const entry = document.querySelector('.file-entry');`
      + `if (entry) entry.click();`
      + `return Boolean(entry);`), TIMEOUT, 'the details pane never listed a changed file');
    await leaveWebview();
  };

  /**
   * The editor's context menu — **opened by its command, not by a right-click**.
   *
   * A right-click cannot reach it in this workbench, and that was measured rather than assumed.
   * Context-clicking the pane returns the **minimap's** menu — `Minimap · Render Characters ·
   * Vertical size · Slider · Side` — from the element's centre *and* from a point on line 1,
   * and no editor menu appears anywhere in the document or in any shadow root afterwards.
   * Neither `editor.minimap.enabled: false` nor `editor.experimentalGpuAcceleration: off`
   * changes it. There is also no line element to aim at: the text is painted rather than laid
   * out, so `.view-line` count is `0` and a tree-walk finds no text node holding it.
   *
   * The keybinding is no help either: `editor.action.showContextMenu` is bound to `Shift+F10`
   * under `textInputFocus`, and sending it with the caret in the pane produces **nothing**.
   * Running the same command from the palette does, and what it opens is the real thing —
   * `Explain · Code Review · Copy · Git · Command Palette…` — which is what this suite is for.
   *
   * The click first is not decoration: it puts the caret in the hunk, which is the state a user
   * is in when they reach for this menu, and `textInputFocus` is what the command's own
   * keybinding is gated on.
   */
  const openEditorMenu = async (modified) => {
    const rect = await modified.getRect();
    await driver().actions()
      .move({ origin: modified, x: Math.round(-rect.width / 2) + 70, y: Math.round(-rect.height / 2) + 12 })
      .click()
      .perform();
    await runCommandByKeyboard('Show Editor Context Menu');
    // Both shapes the library knows: this workbench renders the menu inside an open shadow
    // root, older ones in the document-level `.context-view`.
    const shadow = await modified.waitForShadowRootMenu();
    if (shadow) return shadow;
    return await new ContextMenu(await driver().findElement({ css: '.monaco-workbench' })).wait();
  };

  /** The labels the editor's Git submenu offers, with both menus closed again. */
  const gitSubmenuLabels = async () => {
    // Closing editors can put a dialog up, and its backdrop swallows the click on `Git` —
    // observed as `ElementClickInterceptedError ... monaco-dialog-modal-block dimmed`. The
    // helper also prints what the dialog said, so a new one is never a silent retry.
    await dismissModals('before opening the editor context menu');
    const modified = await new DiffEditor().getModifiedEditor();
    const menu = await openEditorMenu(modified);
    const git = await menu.getItem('Git');
    if (!git) {
      // **Name what the menu actually held**, because the bare assertion was read as a product
      // claim three times and was wrong every time: the menu was the minimap's, and once the
      // fallback matched the *panel's* own `Git` tab and tried to click it 1 041 px down the
      // window. A failure that lists its labels cannot be misread that way again.
      const seen = await Promise.all((await menu.getItems()).map((item) => item.getLabel()));
      await menu.close().catch(() => undefined);
      assert.fail(`the editor context menu carries no Git submenu — it held: ${seen.join(', ')}`);
    }
    const submenu = await git.select();
    assert.ok(submenu, 'the Git entry did not open a submenu');
    const labels = await Promise.all((await submenu.getItems()).map((item) => item.getLabel()));
    await submenu.close().catch(() => undefined);
    await menu.close().catch(() => undefined);
    return labels.map((label) => label.trim());
  };

  before(async () => {
    await ready();
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    const author = ['-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid'];

    git('checkout', '-q', branch);
    require('node:fs').writeFileSync(join(SCRATCH, FILE), 'one\ntwo\nthree\n');
    git('add', '-A');
    git(...author, 'commit', '-q', '--no-gpg-sign', '-m', ON_HEAD);

    // `-B`, because a previous run that died before `after` leaves the branch behind.
    git('checkout', '-q', '-B', SIDE_BRANCH);
    require('node:fs').writeFileSync(join(SCRATCH, FILE), 'one\ntwo\nthree\nfour\n');
    git('add', '-A');
    git(...author, 'commit', '-q', '--no-gpg-sign', '-m', OFF_HEAD);
    git('checkout', '-q', branch);

    await reloadLog();
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    await new EditorView().closeAllEditors().catch(() => undefined);
    git('branch', '-D', SIDE_BRANCH);
    git('reset', '-q', '--hard', 'HEAD~1');
    git('clean', '-qfd');
  });

  /**
   * The submenu once the direction has settled, or a failure naming what it settled on.
   *
   * Waited on rather than sampled once (REQ-TST-023). Publishing the direction costs a
   * `merge-base` call, so between the diff opening and that answer arriving the key reads
   * `none` and the submenu holds *both* entries — a real interval, not a test artefact.
   * Polling the menu is the only way to observe it from here, since a context key has no
   * reader.
   */
  const settledLabels = async (wanted, unwanted, timeout = TIMEOUT) => {
    let seen = [];
    await driver().wait(async () => {
      // The diff editor may not be in the DOM yet: a lookup that finds nothing is a retry, not the
      // end of the wait (tonight's gate, E2E-DIF-045: the throw ended the wait with the diff on screen).
      try {
        seen = await gitSubmenuLabels();
      } catch (error) {
        if (error.name === 'NoSuchElementError') return false;
        throw error;
      }
      return seen.includes(wanted) && !seen.includes(unwanted);
    }, timeout, () => `the submenu never settled on ${wanted} alone — last saw: ${seen.join(', ')}`)
      .catch((error) => { throw new Error(error.message); });
    return seen;
  };

  it('retries while the diff editor is not there yet, rather than ending the wait on the lookup', async () => {
    await new EditorView().closeAllEditors().catch(() => undefined);
    await dismissModals('before the lookup with no diff open');
    // No diff is open, so the editor lookup fails on every round; the wait must run to its
    // timeout and say what it saw, not end on the first NoSuchElementError.
    await assert.rejects(settledLabels('Revert This Hunk', 'Apply This Hunk', 3_000), /never settled on Revert This Hunk alone/);
  });

  it('offers Revert and not Apply for a commit already on this branch', async () => {
    await openDiffOf(ON_HEAD);
    const labels = await settledLabels('Revert This Hunk', 'Apply This Hunk');

    // The control: an empty submenu would satisfy "does not include Apply" on its own, so the
    // presence assertion is what stops this passing against a menu that never rendered.
    assert.ok(labels.length > 0, 'the Git submenu listed no entries');
    assert.ok(labels.includes('Revert This Hunk'), labels.join(', '));
    assert.ok(!labels.includes('Apply This Hunk'),
      `Apply This Hunk is offered for a commit already in HEAD: ${labels.join(', ')}`);
  });

  it('offers Apply and not Revert for a commit on an unmerged branch', async () => {
    await new EditorView().closeAllEditors().catch(() => undefined);
    await dismissModals('after closing the first comparison');
    await openDiffOf(OFF_HEAD);
    const labels = await settledLabels('Apply This Hunk', 'Revert This Hunk');

    assert.ok(labels.length > 0, 'the Git submenu listed no entries');
    assert.ok(labels.includes('Apply This Hunk'), labels.join(', '));
    assert.ok(!labels.includes('Revert This Hunk'),
      `Revert This Hunk is offered for a commit not in HEAD: ${labels.join(', ')}`);
  });
});
