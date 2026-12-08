/**
 * E2E-BRN-001 — the branches popup, in the rendered chrome.
 *
 * @covers REQ-TST-030
 *
 * The second of REQ-TST-030's seven flows. What this reaches that tier 1 and tier 2 cannot:
 * `sectionsFor()` is unit-tested and returns groups, but nothing until now checked that VS
 * Code *draws* them as separators, in order, above the right rows. A quick pick built from
 * correct groups still renders wrong if the items are assembled wrong, and every tier below
 * this one would stay green.
 *
 * Sections are read from `.quick-input-list-separator` rather than from `getQuickPicks()`,
 * which skips separator rows entirely — that is the whole thing being asserted here, so it
 * has to come out of the DOM. Rows without a separator above them contribute an empty
 * string, which is why the empties are dropped rather than counted.
 *
 * The popup is opened by **clicking the status bar branch widget**, not by typing the
 * command — see `support/chrome.js` for the measurements behind that. It also makes the
 * first assertion free: a widget that is not drawn cannot be clicked, so every test here
 * depends on the entry point a user actually has.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const { By, InputBox, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, branchWidget, openBranchesPopup, type, dismiss } = require('./support/chrome');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

/** Branches this suite adds, and removes again however it ends. */
const ADDED = ['feature/alpha', 'feature/beta', 'hotfix/urgent'];

/**
 * A row's branch name, without the chrome VS Code draws into the label.
 *
 * The focused row carries a leading `⏎` — the keybinding hint for Enter — so a plain
 * `trim()` leaves it attached and the comparison fails on a glyph rather than on a name.
 */
const nameOf = (label) => label.replace(/^[\s\u23ce]+/, '').trim();

/** REQ-BRN-001's sections, in the order the popup must draw them for this repository. */
const EXPECTED_SECTIONS = ['Current Branch', 'Local Branches', 'Remote Branches'];

/** @covers REQ-BRN-001 */
describe('E2E-BRN-001 — the branches popup', function () {
  this.timeout(120_000);

  const driver = () => VSBrowser.instance.driver;
  const keys = async (...sequence) => driver().actions().sendKeys(...sequence).perform();

  before(async () => {
    await ready();
    // Ordered after the workbench is up: creating refs first fires the repository watcher
    // during startup, and the popup would then be built from a half-scanned repository.
    for (const name of ADDED) git('branch', name);
  });

  after(() => {
    // `after` rather than the end of a test, so a failure mid-suite still leaves the
    // fixture as it found it — the branches survive the process otherwise, and the next
    // run fails on `a branch named 'feature/alpha' already exists` instead of on itself.
    for (const name of ADDED) {
      try {
        git('branch', '-D', name);
      } catch {
        // Already gone, or never created because `before` failed. Either is fine here.
      }
    }
  });

  it('draws the status bar branch widget, which is how the popup is reached', async () => {
    const widget = await branchWidget();
    assert.equal((await widget.getText()).trim(), 'main');
  });

  it('opens, titled for the repository it is showing', async () => {
    const input = await openBranchesPopup();
    try {
      assert.match(await input.getTitle(), /^Branches — /);
    } finally {
      await dismiss();
    }
  });

  it('draws REQ-BRN-001 sections as separators, in order', async () => {
    await openBranchesPopup();
    try {
      const separators = await VSBrowser.instance.driver.findElements(By.css('.quick-input-list-separator'));
      const labels = (await Promise.all(separators.map((element) => element.getText())))
        .map((text) => text.trim())
        .filter(Boolean);
      assert.deepEqual(labels, EXPECTED_SECTIONS);
    } finally {
      await dismiss();
    }
  });

  it('filters to one branch as you type', async () => {
    const input = await openBranchesPopup();
    try {
      await type('hotfix/urgent');
      const labels = await Promise.all((await input.getQuickPicks()).map((pick) => pick.getLabel()));
      assert.deepEqual(labels.map(nameOf), ['hotfix/urgent']);
    } finally {
      await dismiss();
    }
  });

  it('opens the per-branch actions for the branch chosen', async () => {
    const input = await openBranchesPopup();
    try {
      // Filtered to one row and confirmed with Enter, rather than clicked.
      //
      // `selectQuickPick` routes through `resetPosition` → `setText`, which is the path
      // this suite exists on the other side of. A plain element click on the row looked
      // like the answer and is not: it registers most of the time, and the failure is
      // silent — the popup simply stays open and the assertion reads as "the actions menu
      // has the wrong title". Keyboard input goes to whatever has focus and needs no
      // element to be interactable, which is the one thing measured to be reliable here.
      await type('feature/alpha');
      await driver().wait(
        async () => (await input.getQuickPicks()).length === 1, 20_000, 'the popup never filtered to one row');
      await keys(Key.ENTER);

      // Waited for, not read once. Confirming does not replace the quick pick in place: the
      // extension resolves the branch's actions and opens a *second* one, so `InputBox`
      // binds to the branches popup that is still on screen and the assertion reads its
      // title — reported as "the actions menu is called Branches", which is true and is not
      // the failure. REQ-BRN-005: the actions are for *this* branch, and say so.
      const actions = await InputBox.create(20_000);
      await driver().wait(
        async () => (await actions.getTitle().catch(() => '')) === 'feature/alpha',
        20_000, 'the per-branch actions never opened');

      const labels = (await Promise.all((await actions.getQuickPicks()).map((pick) => pick.getLabel())))
        .map(nameOf);
      for (const expected of ['Checkout feature/alpha', 'Merge into Current', 'Delete']) {
        assert.ok(labels.includes(expected), `no \`${expected}\` action — the menu shows ${JSON.stringify(labels)}`);
      }
    } finally {
      await dismiss();
    }
  });
});
