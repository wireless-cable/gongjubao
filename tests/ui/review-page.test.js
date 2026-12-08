/**
 * The review page's look: the width it has (REQ-RVW-021), Cancel, Dry Run and
 * Continue coloured and large enough to see (REQ-RVW-022), and a plan's files as a list that folds
 * (REQ-RVW-024). The page is the one staging opens at review level `all`: a folder's checkbox in the
 * Changes tree stages its files through `git add`, whose plan names each of them.
 *
 * @covers REQ-RVW-021, REQ-RVW-022, REQ-RVW-024
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, closingKeys, leaveWebview, switchToWebviewWith } = require('./support/chrome');
const { rowIn, toggleStaged } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const TIMEOUT = 30_000;
const SETTINGS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' },
});
const driver = () => VSBrowser.instance.driver;
const THREE = ['rvp3/a.txt', 'rvp3/b.txt', 'rvp3/c.txt'];
const TWELVE = Array.from({ length: 12 }, (_, index) => `rvp12/f${String(index + 1).padStart(2, '0')}.txt`);
const THEMES = [['dark', 'Default Dark Modern'], ['light', 'Default Light Modern'], ['hc', 'Default High Contrast']];

/** What the page draws, read inside it: sizes, overlaps and colours as computed. */
const READ = `
  const box = (el) => el ? el.getBoundingClientRect() : null;
  const page = document.querySelector('.rv-page');
  const head = document.querySelector('.rv-step-head');
  const title = head?.querySelector('h3');
  const effects = head?.querySelector('.rv-effects');
  const pre = document.querySelector('.rv-code pre');
  const glyph = (button) => { const svg = button.querySelector('svg'); const r = box(svg); const s = svg && getComputedStyle(svg); return svg ? { w: r.width, h: r.height, fill: s.backgroundColor, ink: s.color } : null; };
  const buttons = [...document.querySelectorAll('.rv-toolbar button')].filter((b) => b.getClientRects().length > 0)
    .map((b) => ({ label: b.textContent.trim(), glyph: glyph(b) }));
  const fold = document.querySelector('.rv-fold');
  const rows = [...document.querySelectorAll('.rv-flist li')].filter((li) => li.getClientRects().length > 0);
  return {
    body: document.body.clientWidth, page: box(page)?.width ?? 0,
    stepWidth: box(document.querySelector('.rv-step'))?.width ?? 0, endWidth: box(document.querySelector('.rv-end'))?.width ?? 0,
    leadWidth: box(document.querySelector('.rv-lead'))?.width ?? 0,
    titleBottom: box(title)?.bottom ?? 0, effectsTop: box(effects)?.top ?? 0, effectsRight: box(effects)?.right ?? 0, headRight: box(head)?.right ?? 0,
    titleRight: box(title)?.right ?? 0, effectsLeft: box(effects)?.left ?? 0,
    preScroll: pre ? pre.scrollWidth - pre.clientWidth : -1,
    buttons,
    fold: fold ? { text: fold.textContent.trim(), expanded: fold.getAttribute('aria-expanded') } : null,
    rows: rows.map((li) => ({ text: li.textContent, tag: li.querySelector('button')?.tagName ?? null, title: li.querySelector('button')?.title ?? '' })),
  };`;

describe('the review page\'s look', function () {
  this.timeout(300_000);
  let original = '';
  const pageOpen = async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label^="Review: "]'))).length > 0;
  const read = () => driver().executeScript(READ);

  /** The folder's + under Unstaged (the folder has no box): the page opens for its `git add`, and the driver is inside it. */
  async function stage(folder) {
    await driver().wait(async () => (await rowIn('Unstaged', folder)) !== undefined, 20_000, `${folder} under Unstaged`);
    await toggleStaged('Unstaged', folder);
    await driver().wait(pageOpen, TIMEOUT, 'the review page to open for the stage');
    await switchToWebviewWith('.rv-page');
    return driver().wait(async () => { const seen = await read(); return seen.buttons.length > 0 ? seen : false; }, TIMEOUT, 'the page drawn');
  }
  async function cancel() {
    await closingKeys(Key.ESCAPE);
    await leaveWebview();
    await driver().wait(async () => !(await pageOpen()), TIMEOUT, 'the review page to close');
  }

  before(async () => {
    await ready();
    original = readFileSync(SETTINGS, 'utf8');
    writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'gongjubao.reviewMode': 'all' }, null, 2));
    // Tracked files with a change each: staging them is a `git add` whose plan names them.
    mkdirSync(join(REPO, 'rvp3'), { recursive: true });
    mkdirSync(join(REPO, 'rvp12'), { recursive: true });
    for (const file of [...THREE, ...TWELVE]) writeFileSync(join(REPO, file), 'one\n');
    git('add', '--', 'rvp3', 'rvp12');
    git('commit', '-q', '--no-verify', '-m', 'rvp: the files the review page lists');
    for (const file of [...THREE, ...TWELVE]) writeFileSync(join(REPO, file), 'one\ntwo\n');
    await driver().sleep(1_500);
    await (await new ActivityBar().getViewControl('Commit')).openView();
  });

  afterEach(async () => {
    await leaveWebview().catch(() => undefined);
    if (await pageOpen()) {
      await switchToWebviewWith('.rv-page').catch(() => undefined);
      await cancel().catch(() => undefined);
    }
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    writeFileSync(SETTINGS, original);
    git('reset', '-q', '--hard', 'HEAD~1');
    rmSync(join(REPO, 'rvp3'), { recursive: true, force: true });
    rmSync(join(REPO, 'rvp12'), { recursive: true, force: true });
    await closeEditors();
  });

  describe('E2E-RVW-021 — the review page uses the width it has', () => {
    it('spans the editor with steps, the expected result and prose; at 480 px the effects wrap and the command wraps', async () => {
      const seen = await stage('rvp3');
      // The control: the window is wider than the 880 px the page was capped at, so a cap would show.
      assert.ok(seen.body > 1_000, `the window is too narrow to tell (${seen.body} px)`);
      for (const [what, width] of [['the page', seen.page], ['a step', seen.stepWidth], ['the expected result', seen.endWidth], ['the lead', seen.leadWidth]]) {
        assert.ok(width > seen.body - 60, `${what} is ${width} px of ${seen.body}`);
      }
      // 480 px: the page itself narrowed (a webview cannot be resized from inside), with a long command.
      await driver().executeScript(`
        document.body.style.width = '480px';
        const pre = document.querySelector('.rv-code pre');
        pre.append(' ' + 'rvp/a-very-long-path-name/'.repeat(8));
        const effects = document.querySelector('.rv-effects');
        for (const label of ['Reads the remote', 'Moves origin/main', 'Changes 4 files']) {
          const effect = document.createElement('span'); effect.className = 'rv-effect'; effect.textContent = label; effects.append(effect);
        }`);
      const narrow = await read();
      assert.equal(narrow.preScroll, 0, 'the command scrolls instead of wrapping in its box');
      assert.ok(narrow.titleRight <= narrow.effectsLeft || narrow.effectsTop >= narrow.titleBottom - 1,
        `the effects overlap the title: ${JSON.stringify(narrow)}`);
      assert.ok(narrow.effectsRight <= narrow.headRight + 1, `the effects leave the step: ${narrow.effectsRight} > ${narrow.headRight}`);
    });
  });

  describe('E2E-RVW-022 — Cancel and Continue are coloured and large enough to see', () => {
    it('draws each icon as a 20 px disc in its own colour, labels kept, in dark, light and high contrast', async () => {
      const settings = readFileSync(SETTINGS, 'utf8');
      try {
        for (const [label, theme] of THEMES) {
          writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(settings), 'workbench.colorTheme': theme }, null, 2));
          await driver().sleep(2_500);
          const seen = await stage('rvp3');
          const byLabel = Object.fromEntries(seen.buttons.map((button) => [button.label, button.glyph]));
          for (const name of ['Cancel', 'Continue']) {
            const glyph = byLabel[name];
            assert.ok(glyph, `${label}: no ${name} button with an icon: ${JSON.stringify(seen.buttons)}`);
            assert.ok(glyph.w >= 20 && glyph.h >= 20, `${label}: ${name}'s icon is ${glyph.w}×${glyph.h}`);
            assert.ok(!/rgba\(0, 0, 0, 0\)|transparent/.test(glyph.fill), `${label}: ${name}'s icon has no colour (${glyph.fill})`);
          }
          assert.notEqual(byLabel.Cancel.fill, byLabel.Continue.fill, `${label}: Cancel and Continue share a colour`);
          // Dry Run, when the page offers it (the sandbox is there and the plan reaches no remote), has a third.
          if (byLabel['Dry Run']) {
            assert.ok(byLabel['Dry Run'].w >= 20, `${label}: Dry Run's icon is ${byLabel['Dry Run'].w} px`);
            assert.ok(![byLabel.Cancel.fill, byLabel.Continue.fill].includes(byLabel['Dry Run'].fill), `${label}: Dry Run shares a colour`);
          }
          await cancel();
        }
      } finally {
        writeFileSync(SETTINGS, settings);
        await driver().sleep(1_500);
      }
    });
  });

  describe('E2E-RVW-024 — the files of a plan are a list that folds', () => {
    it('lists 3 files open, one per row, and a row opens its diff', async () => {
      const seen = await stage('rvp3');
      assert.equal(seen.fold, null, 'three files are not folded');
      assert.deepEqual(seen.rows.map((row) => row.text), ['a.txtrvp3', 'b.txtrvp3', 'c.txtrvp3']);
      assert.ok(seen.rows.every((row) => row.tag === 'BUTTON'), JSON.stringify(seen.rows));
      await driver().executeScript("[...document.querySelectorAll('.rv-flist button')][1].click();");
      await leaveWebview();
      await driver().wait(async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label*="b.txt"]'))).length > 0,
        TIMEOUT, 'the diff of rvp3/b.txt to open');
      // Beside the page, in another group: the page stays on screen, its tab still the active one of its group.
      const groups = await driver().executeScript(`
        return [...document.querySelectorAll('.editor-group-container')].map((group) =>
          [...group.querySelectorAll('.tabs-container .tab.active')].map((tab) => tab.getAttribute('aria-label') ?? ''));`);
      const review = groups.findIndex((labels) => labels.some((label) => label.startsWith('Review: ')));
      const diff = groups.findIndex((labels) => labels.some((label) => label.includes('b.txt')));
      assert.ok(review >= 0 && diff >= 0 && review !== diff, `the diff is not beside the page: ${JSON.stringify(groups)}`);
      // The diff has the keyboard: the page's tab is clicked so Escape reaches the page (measured: it went to the diff).
      await (await driver().findElement(By.css('.tabs-container .tab[aria-label^="Review: "]'))).click();
      await switchToWebviewWith('.rv-page');
      await cancel();
      await closeEditors();
    });

    it('folds 12 files behind "12 files", and the count unfolds them', async () => {
      const seen = await stage('rvp12');
      assert.deepEqual(seen.fold, { text: '12 files', expanded: 'false' });
      assert.equal(seen.rows.length, 0, 'the folded list draws no row');
      await driver().executeScript("document.querySelector('.rv-fold').focus();");
      await driver().actions().sendKeys(Key.ENTER).perform();
      const open = await driver().wait(async () => { const now = await read(); return now.rows.length > 0 ? now : false; }, TIMEOUT, 'the list to unfold');
      assert.equal(open.fold.expanded, 'true');
      assert.equal(open.rows.length, 12);
      assert.equal(open.rows[0].text, 'f01.txtrvp12');
      // Closed by its tab, not by Escape. A key into a page whose button a key just clicked hung
      // chromedriver about one time in 30 when that key closed the page: the page saw the key-down
      // and the panel was gone 1 ms later, and the driver never answered (Enter on the count, then
      // Escape: 5 hangs in 136; Escape with no key before it, after Enter or a letter on the title, or
      // after a script click on the count: 0 in 720; Enter on the count, then the tab closed: 0 in 180).
      // Closing the tab is Cancel too (`onDidDispose`).
      await leaveWebview();
      await closeEditors();
      await driver().wait(async () => !(await pageOpen()), TIMEOUT, 'the review page to close');
    });
  });
});
