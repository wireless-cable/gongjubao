/**
 * E2E-TST-030 — opening both tool windows.
 *
 * @covers REQ-TST-030, REQ-TW-001, REQ-TW-002, REQ-TW-018, REQ-TW-019
 *
 * The first tier-3 suite, and the reason gate 4 can now fail. Everything below drives the
 * rendered chrome through `vscode-extension-tester`: the real activity bar, the real side
 * bar, the real section headers. Nothing here reaches extension-side state, which is what
 * separates this tier from tier 2 — a view registered in `package.json` and never rendered
 * passes every tier-2 assertion there is.
 *
 * The expected containers and views are read out of `package.json` rather than
 * transcribed, so a view contributed and never rendered fails here instead of being
 * quietly absent from a hand-written list.
 *
 * Two things this had to learn from the rendered chrome rather than from the docs:
 *
 * - `getViewControl(name)` matches on a prefix of the activity bar item's label, so
 *   `'Git'` resolves to a `GitHub Actions` container when one is installed — the suite
 *   then passes against the wrong window. The control's own title is checked before
 *   anything is read out of the view it opens. The runner also points VS Code at an
 *   isolated extensions directory, so the developer's own extensions cannot decide this.
 * - A container holding exactly one view has an *empty* side bar title: VS Code renders
 *   the view's own header instead of the container's. `Commit` is such a container, so
 *   the title part is asserted only where there is one to read, and the section titles
 *   are what identify the window in every case.
 */

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { ActivityBar, BottomBarPanel, VSBrowser } = require('vscode-extension-tester');
const { ready, openGitPanel, runCommandByKeyboard } = require('./support/chrome');

const root = join(__dirname, '..', '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const nls = JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8'));

/**
 * Resolve a `%key%` reference the way VS Code does (REQ-A11Y-020).
 *
 * The manifest stopped carrying English when its strings moved into `package.nls.json`, so
 * a suite that expects what the *chrome* shows has to resolve first. Tier 3 caught this the
 * moment the bundle landed: the container search asked for
 * `%viewsContainer.gongjubao-git.title%` while the activity bar quite correctly said
 * `Git`. An unresolved key is left as it is rather than blanked — `checkManifestL10n` is
 * what reports a missing one, and blanking it here would hide it from the test looking
 * straight at it.
 */
const text = (value) => {
  const key = /^%([^%]+)%$/.exec(value)?.[1];
  return key !== undefined && Object.hasOwn(nls, key) ? nls[key] : value;
};

/**
 * The containers, read from wherever the manifest puts them (REQ-TW-018).
 *
 * This used to read `viewsContainers.activitybar` alone, which is why it had to change: the
 * Git container is contributed to `panel` now, and a list built from one home would have
 * quietly stopped checking it rather than failed.
 */
const WINDOWS = ['activitybar', 'panel'].flatMap((home) =>
  (manifest.contributes.viewsContainers[home] ?? []).map(({ id, title }) => ({
    home,
    container: text(title),
    // A view that is never shown (`when: false`) renders no section.
    views: manifest.contributes.views[id].filter((view) => view.when !== 'false').map((view) => text(view.name)),
  })));

const fold = (value) => value.trim().toLowerCase();

describe('E2E-TST-030 — opening both tool windows', function () {
  // The first open pays for the extension host's activation; the download and the launch
  // are already done by the time this runs.
  this.timeout(120_000);

  it('contributes exactly the three tool windows the requirements name, in their homes', () => {
    // Two: REQ-TW-031 puts Worktrees in the Git panel, not in an Activity Bar container
    // of its own. This assertion is what reports the manifest moving without
    // the requirement.
    assert.deepEqual(
      WINDOWS.map((w) => [w.container, w.home]),
      [['Commit', 'activitybar'], ['Git', 'panel']],
    );
  });

  describe('the Commit tool window', () => {
    const { container, views } = WINDOWS.find((w) => w.home === 'activitybar');
    let sideBar;

    before(async () => {
      await ready();
      const control = await new ActivityBar().getViewControl(container);
      assert.ok(control, `no \`${container}\` container in the activity bar`);
      // The label carries a keybinding suffix — "Explorer (Ctrl+Shift+E)". Everything
      // before it must be this container, or a prefix match opened someone else's.
      const label = (await control.getTitle()).split('(')[0];
      assert.equal(fold(label), fold(container), 'the activity bar matched another container');
      sideBar = await control.openView();
    });

    it('renders every view the manifest contributes to it', async () => {
      const titles = await Promise.all(
        (await sideBar.getContent().getSections()).map(async (s) => fold(await s.getTitle())),
      );
      for (const view of views) {
        assert.ok(titles.includes(fold(view)),
          `\`${view}\` is contributed but did not render — the side bar shows ${JSON.stringify(titles)}`);
      }
    });

    /** @covers REQ-TW-019, REQ-CMT-084 */
    it('holds History below the commit view, which is where it now lives', () => {
      assert.deepEqual(views, ['Changes', 'Compare', 'Message', 'History']);
    });
  });

  /**
   * @covers REQ-TW-018
   *
   * The Git container in the bottom panel, opened by the extension rather than by the user,
   * with its views in the manifest's order. The geometry assertion is the one that earns its
   * place: it is what established that a panel container renders **columns**, which is why
   * the requirement asks for a left-to-right order and not for a stacked left column.
   */
  describe('the Git tool window', () => {
    const { views } = WINDOWS.find((w) => w.home === 'panel');

    before(async () => {
      await ready();
      await openGitPanel();
    });

    it('is a tab in the panel, not a control in the activity bar', async () => {
      const controls = await new ActivityBar().getViewControls();
      const titles = await Promise.all(controls.map(async (c) => fold((await c.getTitle()).split('(')[0])));
      assert.ok(!titles.includes('git'),
        `the Git container is still in the activity bar: ${JSON.stringify(titles)}`);
    });

    it('renders its views in the manifest order, left to right', async () => {
      const driver = VSBrowser.instance.driver;
      const panes = await driver.findElements({ css: '.part.panel .pane' });
      const seen = [];
      for (const pane of panes) {
        const title = await pane.findElement({ css: '.pane-header .title' }).getText().catch(() => '');
        const rect = await pane.getRect().catch(() => null);
        if (title && rect) seen.push({ title: fold(title), x: Math.round(rect.x) });
      }
      seen.sort((a, b) => a.x - b.x);
      assert.deepEqual(seen.map((p) => p.title), views.map(fold),
        `the panel shows ${JSON.stringify(seen)}`);
    });

    /**
     * E2E-TW-022 — Repositories takes the smaller share.
     *
     * @covers REQ-TW-022
     *
     * A ratio rather than a pixel count. The floor the workbench imposes was measured at
     * **222 px against an 852 px panel** and did not move between `initialSize` 1:7 and 1:50,
     * but nothing in this extension encodes it — the manifest asks for a share and the
     * workbench decides — so an assertion on 222 would be testing the host's constant, and
     * would break on a display where the panel is a different width.
     */
    it('gives Repositories the smaller share of the panel', async () => {
      const driver = VSBrowser.instance.driver;
      const measured = [];
      for (const pane of await driver.findElements({ css: '.part.panel .pane' })) {
        const title = await pane.findElement({ css: '.pane-header .title' }).getText().catch(() => '');
        const rect = await pane.getRect().catch(() => null);
        if (title && rect) measured.push({ title: fold(title), width: rect.width });
      }
      const repositories = measured.find((pane) => pane.title === 'repositories');
      const log = measured.find((pane) => pane.title === 'log');
      assert.ok(repositories && log, `expected both panes: ${JSON.stringify(measured)}`);
      // Equal halves is the state the requirement exists to change, and equal is what the
      // panel does by default — so "not equal, and smaller by a clear margin" is the claim.
      assert.ok(log.width > repositories.width * 1.5,
        `Repositories takes ${Math.round(repositories.width)}px against the log's ${Math.round(log.width)}px`);
    });

    it('lays them out as columns, which is why the requirement does not ask for a stack', async () => {
      // Measured, not assumed: same `y`, different `x`. Stacking two of them was tried with
      // `views.moveViewUp` and left the geometry identical, so it is a user drag and the
      // requirement says so.
      const driver = VSBrowser.instance.driver;
      const panes = await driver.findElements({ css: '.part.panel .pane' });
      const rects = (await Promise.all(panes.map((p) => p.getRect().catch(() => null)))).filter(Boolean);
      assert.ok(rects.length >= 2, 'fewer than two panes to compare');
      const ys = new Set(rects.map((r) => Math.round(r.y)));
      const xs = new Set(rects.map((r) => Math.round(r.x)));
      assert.equal(ys.size, 1, `panes are not on one row: ${JSON.stringify([...ys])}`);
      assert.equal(xs.size, rects.length, `panes share a column: ${JSON.stringify([...xs])}`);
    });
  });
});

/**
 * E2E-TW-031 — Worktrees is a column beside Repositories.
 *
 * @covers REQ-TW-031
 *
 * Written out, not read from the manifest: the activity bar has no Worktrees control, and the Git panel
 * shows Repositories, Branches (REQ-BRN-080), Worktrees and the log left to right on one row. The
 * log's width in the default arrangement is logged (at 1440 px) and must be the
 * widest: three equal columns left it 365 px wide before the panel views had `initialSize`.
 */
describe('E2E-TW-031 — Worktrees is a column beside Repositories', function () {
  this.timeout(120_000);

  before(async () => {
    await ready();
    await openGitPanel();
  });

  it('has no Worktrees control in the activity bar', async () => {
    const controls = await new ActivityBar().getViewControls();
    const titles = await Promise.all(controls.map(async (c) => fold((await c.getTitle()).split('(')[0])));
    assert.ok(!titles.includes('worktrees'), `a Worktrees container is still in the activity bar: ${JSON.stringify(titles)}`);
  });

  it('shows Repositories, Branches, Worktrees and the log as columns, the log the widest', async () => {
    const driver = VSBrowser.instance.driver;
    const measured = [];
    for (const pane of await driver.findElements({ css: '.part.panel .pane' })) {
      const title = await pane.findElement({ css: '.pane-header .title' }).getText().catch(() => '');
      const rect = await pane.getRect().catch(() => null);
      if (title && rect) measured.push({ title: fold(title), x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width) });
    }
    measured.sort((a, b) => a.x - b.x);
    const window = await driver.executeScript('return window.innerWidth;');
    console.log(`      E2E-TW-031 at a ${window} px window: ${JSON.stringify(measured)}`);
    assert.deepEqual(measured.map((pane) => pane.title), ['repositories', 'branches', 'worktrees', 'log'], `the panel shows ${JSON.stringify(measured)}`);
    assert.equal(new Set(measured.map((pane) => pane.y)).size, 1, 'the four are not on one row');
    const [repositories, branches, worktrees, log] = measured;
    assert.ok(log.width > repositories.width && log.width > branches.width && log.width > worktrees.width, `the log is not the widest: ${JSON.stringify(measured)}`);
  });
});

/**
 * E2E-TW-020 — Git and Commit as one tool window.
 *
 * @covers REQ-TW-020
 *
 * Driven through the rendered chrome because that is the only place the link is observable:
 * the state machine is unit-tested in `UT-TW-020`, but whether the two undocumented workbench
 * commands actually reveal and hide the containers is a question only a running window can
 * answer — and `WP-5.13` shipped two ids that were wrong precisely because nothing asked one.
 *
 * **The first version of this suite passed with the link removed**, which is the only reason
 * the sequence below looks the way it does. Read out of a window at rest, the default
 * arrangement already has *both* halves open — activity bar checked on `Commit`, panel checked
 * on `GIT` — so "opening Commit opens the Git panel" asserts nothing: the panel was open
 * before the test started. What cannot happen without the link is one half going away and the
 * other following, so that is what these two cases drive.
 *
 * The predicates read the composite bars' `.checked` item rather than the views inside, which
 * is the difference between "this chrome is showing our container" and "this chrome is open at
 * all". `BottomBarPanel.openTerminalView()` is avoided for the same reason it looked
 * attractive: it maximises the panel, and a maximised panel hides the side bar by itself,
 * which is exactly the observation this test is trying to make.
 */
describe('E2E-TW-020 — opening Commit opens Git', function () {
  this.timeout(120_000);

  const driver = () => VSBrowser.instance.driver;

  /** Text of the elements at `css`, tolerating a workbench mid-render. */
  const labels = async (css) => {
    const found = await driver().findElements({ css });
    const read = await Promise.all(found.map((e) => e.getText().catch(() => '')));
    return read.map((value) => value.trim().toUpperCase()).filter(Boolean);
  };

  /** Whether the side bar is open *on this extension's Commit container*. */
  const commitOpen = async () =>
    (await driver().findElements({ css: '.part.sidebar.hidden' })).length === 0
    && (await labels('.part.sidebar .composite.title h2')).includes('COMMIT');

  /** Whether the panel is open *with the Git tab selected*. */
  const gitPanelOpen = async () =>
    (await driver().findElements({ css: '.part.panel.hidden' })).length === 0
    && (await labels('.part.panel .composite-bar .action-item.checked .action-label')).includes('GIT');

  /** Click the first element at `css` whose label contains `want`. */
  const clickLabelled = async (css, want) => {
    for (const element of await driver().findElements({ css })) {
      const text = (await element.getText().catch(() => ''))
        || (await element.getAttribute('aria-label').catch(() => '')) || '';
      if (text.toUpperCase().includes(want)) {
        await element.click();
        return true;
      }
    }
    return false;
  };

  before(async () => {
    await ready();
    // The control for both cases below, and the reason they are written as they are: the
    // default arrangement has both halves up, so neither case can pass by finding nothing.
    await driver().wait(async () => (await commitOpen()) && (await gitPanelOpen()), 30_000,
      'the pair was not both open to begin with, so this suite proves nothing');
  });

  it('leaves Commit alone when the panel moves off the Git tab', async () => {
    // **The reporter asked for the opposite, and it had to be withdrawn.** This demanded that
    // selecting the Terminal took the Commit container with it. Nothing distinguishes that
    // from any other reason a container stops being visible, so the rule closed the Git panel
    // whenever the Side Bar collapsed — and a webview whose panel closes is disposed, because
    // REQ-ARC-033 keeps no hidden context. Seven tier-3 suites failed on it, in `before` and
    // `after` hooks naming files that were innocent.
    assert.ok(await commitOpen(), 'the control: the pair was open before this');
    assert.ok(await clickLabelled('.part.panel .composite-bar .action-label', 'TERMINAL'),
      'no Terminal tab in the panel');
    await driver().wait(async () => !(await gitPanelOpen()), 20_000, 'the Git tab stayed selected');
    assert.ok(await commitOpen(), 'moving off the Git tab closed the Commit container');
  });

  it('opens Git with Commit', async () => {
    // Commit brings Git, Git does not bring Commit.
    //
    // Clicking an activity-bar control that is already active **closes** it, so Commit is
    // closed first and then opened: revealing a half that is already on screen fires no
    // visibility change, and the link would have nothing to react to. The previous case left
    // the panel on the Terminal, so the Git tab coming back is the link's doing.
    assert.ok(await clickLabelled('.part.activitybar .action-label', 'COMMIT'),
      'no Commit control in the activity bar');
    await driver().wait(async () => !(await commitOpen()), 20_000, 'Commit did not close');
    assert.ok(!(await gitPanelOpen()), 'the control: the Git tab was already selected');
    // Opened again by VS Code's command for the container's Changes view, not by a second click on the control.
    // A second click that comes right after the click that closed Commit does not open it again; the side
    // bar stayed shut for 20 s in 4 of 4 runs, and opened with a 1.5 s pause
    // before the click. `openGitPanel` measured the same for the panel's tabs.
    await runCommandByKeyboard('Focus on Changes View');
    await driver().wait(async () => await commitOpen(), 20_000, 'Commit did not open');
    await driver().wait(async () => await gitPanelOpen(), 20_000,
      'opening Commit did not bring the Git panel');
  });
});
