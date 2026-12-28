/**
 * Review mode's dry run in a real window: Merge… at review level `some` opens the
 * review page, Dry Run runs the merge in a copy, and the page shows the three results of the
 * review-result mockup: as expected (Apply offered, the copy's links and the note on commands run in the copy), a
 * conflict to resolve in the copy (then "Apply will also run"), and an Apply that differs (what
 * differs and the debug information). Screenshots of each, and of the running state, in the three
 * themes (not committed): also the page after Continue the Dry Run with a
 * conflict left, and the page Apply shows when the repository moved since the dry run.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { closingKeys, ready, leaveWebview, switchToWebviewWith, closeEditors, runCommandByKeyboard, type } = require('./support/chrome');
const { themedScreenshots } = require('./support/blame-columns');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const RESOURCES = process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources');
const SANDBOXES = join(RESOURCES, 'settings', 'User', 'globalStorage', 'wireless-cable.gongjubao', 'sandbox');
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8',
  // No optional lock: a `git status` in a wait holds index.lock while it reads, and the extension's git can meet it.
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_OPTIONAL_LOCKS: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' },
});

/** What the page shows of the dry run, read inside it. */
const READ = `
  const visible = (b) => b.getClientRects().length > 0;
  return {
    title: document.querySelector('.rv-title')?.textContent ?? '',
    status: document.querySelector('.rv-status')?.textContent ?? '',
    buttons: [...document.querySelectorAll('.rv-toolbar button')].filter(visible).map((b) => b.textContent.trim() + (b.disabled || b.getAttribute('aria-disabled') === 'true' ? ' (disabled)' : '')),
    banner: document.querySelector('.rv-banner')?.textContent ?? '',
    states: [...document.querySelectorAll('.rv-state')].map((s) => s.textContent.trim()),
    sections: [...document.querySelectorAll('.rv-section')].map((s) => s.textContent),
    paths: [...document.querySelectorAll('.rv-path')].map((p) => ({ text: p.textContent, dir: p.dir, bidi: getComputedStyle(p).unicodeBidi })),
    also: [...document.querySelectorAll('.rv-also li')].map((li) => li.textContent.trim()),
    marks: [...document.querySelectorAll('.rv-files .rv-st')].map((s) => s.textContent),
    diffs: [...document.querySelectorAll('.rv-diffs li')].map((li) => li.textContent.trim()),
    focused: document.activeElement?.tagName ?? '',
  };`;

describe('review mode: the dry run on the review page', function () {
  this.timeout(240_000);
  const driver = () => VSBrowser.instance.driver;
  const settings = join(RESOURCES, 'settings', 'User', 'settings.json');
  let original = '';
  let head = '';
  let branch = '';

  before(async () => {
    await ready();
    original = readFileSync(settings, 'utf8');
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'gongjubao.reviewMode': 'some' }, null, 2));
    head = git('rev-parse', 'HEAD').trim();
    branch = git('symbolic-ref', '--short', 'HEAD').trim();
    // Two branches off HEAD: one adds a file (a clean merge), one changes README.md as HEAD does not.
    git('checkout', '-q', '-b', 'rvw-clean');
    writeFileSync(join(SCRATCH, 'rvw-added.txt'), 'added on rvw-clean\n');
    git('add', 'rvw-added.txt');
    git('commit', '-q', '--no-verify', '-m', 'rvw-clean: add a file');
    git('checkout', '-q', branch);
    git('checkout', '-q', '-b', 'rvw-conflict');
    writeFileSync(join(SCRATCH, 'README.md'), 'theirs\n');
    git('commit', '-q', '--no-verify', '-am', 'rvw-conflict: theirs');
    git('checkout', '-q', branch);
    await driver().sleep(1500);
  });

  afterEach(async () => {
    await leaveWebview().catch(() => undefined);
    await closeEditors();
    try { git('merge', '--abort'); } catch { /* no merge in progress */ }
    // Every case starts at the suite's HEAD, also after a case that failed before its own reset.
    git('reset', '-q', '--hard', head);
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    writeFileSync(settings, original);
    rmSync(join(SCRATCH, '.git', 'hooks', 'post-merge'), { force: true });
    git('checkout', '-q', '-f', branch);
    git('reset', '-q', '--hard', head);
    git('branch', '-q', '-D', 'rvw-clean', 'rvw-conflict');
    git('clean', '-q', '-f', '--', 'rvw-added.txt', 'rvw-hooked.txt');
    await closeEditors();
  });

  /** Merge… of `name` from the palette; the review page opens and the driver is inside it. */
  async function mergeOnPage(name) {
    await runCommandByKeyboard('Merge…');
    await driver().sleep(500);
    await type(`${name}${Key.ENTER}`);
    await driver().sleep(800);
    await type(Key.ENTER); // no merge options
    await switchToWebviewWith('.rv-page');
    return driver().wait(async () => {
      const seen = await driver().executeScript(READ);
      return seen.buttons.includes('Dry Run') ? seen : false;
    }, TIMEOUT, 'the review page with Dry Run');
  }

  const press = (label) => driver().executeScript(
    `[...document.querySelectorAll('.rv-toolbar button')].find((b) => b.textContent.trim() === arguments[0] && b.getClientRects().length > 0).click();`, label);
  const until = (test, what) => driver().wait(async () => {
    const seen = await driver().executeScript(READ);
    return test(seen) ? seen : false;
  }, TIMEOUT, what);
  async function shoot(name) {
    await leaveWebview();
    await themedScreenshots(driver(), name);
    await switchToWebviewWith('.rv-page');
  }
  /** The one copy a dry run made (its tree), from the extension's global storage. */
  const theCopy = () => {
    const ids = existsSync(SANDBOXES) ? readdirSync(SANDBOXES) : [];
    assert.equal(ids.length, 1, JSON.stringify(ids));
    return join(SANDBOXES, ids[0], 'tree');
  };

  /** @covers REQ-RVW-011 */
  describe('E2E-RVW-011 — the dry run\'s result page, as expected', () => {
  it('as expected: the copy\'s links, the note on commands run in it and Apply; Cancel leaves your repository and removes the copy', async () => {
    const before = git('rev-parse', 'HEAD').trim();
    await mergeOnPage('rvw-clean');
    await press('Dry Run');
    const done = await until((seen) => seen.buttons.includes('Apply'), 'the dry run to finish');
    assert.match(done.title, /^Dry run: /);
    assert.ok(done.banner.includes('Open the Copy in a New Window') && done.banner.includes('Commands you run yourself in the opened copy are not'), done.banner);
    assert.deepEqual(done.buttons, ['Cancel', 'Apply']);
    assert.ok(done.paths.some((path) => path.text === 'rvw-added.txt' && path.dir === 'ltr' && path.bidi === 'isolate'), JSON.stringify(done.paths));
    assert.equal(done.focused, 'H1', 'the title has focus when the result arrives');
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'the dry run left your repository');
    await shoot('rvw-dry-done');
    // The running state, drawn by the page from a view as the host posts it while a step runs.
    await driver().executeScript("window.dispatchEvent(new MessageEvent('message', { data: { kind: 'dryRun', view: arguments[0] } }));", {
      planId: await driver().executeScript("return JSON.parse(document.getElementById('review-data').textContent).view.planId;"),
      nonce: 'n', phase: 'running', title: 'Dry run: Merge', status: 'Dry run: step 1 of 1', tone: 'info',
      banner: [`Running on a copy of the repository: ${theCopy()}.`, 'Your repository, its branches and your files are not touched.', 'The dry run copies 12.0 KB in 9 files; the objects are shared, not copied.'],
      copy: null, isolation: '', steps: [{ title: 'Merge', words: ['git', 'merge', 'rvw-clean'], state: 'running', detail: null, output: null }],
      files: [], conflicts: [], alsoRuns: null, differences: [], debug: null, can: { apply: false, resume: false, close: false, again: false },
    });
    await until((seen) => seen.states[0] === 'Running', 'the running view');
    await shoot('rvw-dry-running');
    await leaveWebview();
    await closeEditors();
    await driver().wait(async () => (existsSync(SANDBOXES) ? readdirSync(SANDBOXES) : []).length === 0, TIMEOUT, 'the copy to be removed');
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'closing the page ran nothing');
  });
  });

  /** @covers REQ-RVW-012 */
  describe('E2E-RVW-012 — Apply after the repository moved runs nothing and offers Review Again', () => {
  it('drifted: the page says what moved, Review Again shows the plan again, and Escape cancels', async () => {
    const before = git('rev-parse', 'HEAD').trim();
    await mergeOnPage('rvw-clean');
    await press('Dry Run');
    await until((seen) => seen.buttons.includes('Apply'), 'the dry run to finish');
    writeFileSync(join(SCRATCH, 'README.md'), 'edited after the dry run\n');
    await press('Apply');
    const drifted = await until((seen) => seen.buttons.includes('Review Again'), 'the drifted page');
    assert.deepEqual(drifted.buttons, ['Cancel', 'Review Again']);
    assert.ok(drifted.banner.includes('Your repository changed since the dry run, so Apply ran nothing'), drifted.banner);
    assert.equal(drifted.focused, 'H1');
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'Apply ran nothing');
    await shoot('rvw-apply-drifted');
    await press('Review Again');
    const again = await until((seen) => seen.buttons.includes('Continue'), 'the plan again');
    assert.deepEqual(again.buttons, ['Dry Run', 'Cancel', 'Continue']);
    await closingKeys(Key.ESCAPE);
    await driver().wait(async () => (await driver().findElements({ css: '.tabs-container .tab[aria-label^="Review: "]' })).length === 0, TIMEOUT, 'the page to close');
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'Escape ran nothing');
    git('checkout', '-q', '--', 'README.md');
  });
  });

  /** @covers REQ-RVW-014 */
  describe('E2E-RVW-014 — a conflict resolved in the copy and marked there', () => {
  it('a conflict: resolved in the copy, the dry run goes on, Apply will also run the replay, and Apply commits the merge', async () => {
    // Ours: README.md changed on the current branch too, so the merge of rvw-conflict conflicts.
    writeFileSync(join(SCRATCH, 'README.md'), 'ours\n');
    git('commit', '-q', '--no-verify', '-am', 'rvw: ours');
    await mergeOnPage('rvw-conflict');
    await press('Dry Run');
    const stopped = await until((seen) => seen.buttons.includes('Continue the Dry Run'), 'the dry run to stop on the conflict');
    assert.ok(stopped.states.some((state) => state.startsWith('Conflict')), JSON.stringify(stopped.states));
    assert.ok(stopped.paths.some((path) => path.text === 'README.md'));
    await shoot('rvw-dry-stopped');
    // DESIGN §8.1: Apply, off while the dry run waits on the conflict, is aria-disabled and held at
    // 70 % through colour, not `disabled` at half opacity: still in the Tab order, its focus ring at full
    // strength, its tooltip saying why. Its text mixes with the toolbar's side bar background.
    const off = await driver().executeScript(`
      const b = [...document.querySelectorAll('.rv-toolbar button')].find((x) => x.textContent.trim() === 'Apply' && x.getClientRects().length > 0);
      const probe = document.createElement('span');
      document.body.append(probe);
      probe.style.color = 'color-mix(in srgb, var(--vscode-button-secondaryForeground) 70%, var(--vscode-sideBar-background))';
      probe.style.backgroundColor = 'color-mix(in srgb, var(--vscode-button-secondaryBackground) 70%, transparent)';
      const want = { color: getComputedStyle(probe).color, background: getComputedStyle(probe).backgroundColor };
      probe.remove();
      const style = getComputedStyle(b);
      return { disabled: b.disabled, aria: b.getAttribute('aria-disabled'), tabbable: !b.disabled && b.tabIndex >= 0, opacity: style.opacity,
        title: b.title, color: style.color === want.color, background: style.backgroundColor === want.background, seen: [style.color, style.backgroundColor, want] };`);
    assert.deepEqual({ ...off, seen: undefined }, { disabled: false, aria: 'true', tabbable: true, opacity: '1', title: 'Apply is offered when the dry run has finished',
      color: true, background: true, seen: undefined }, `Apply while it is off: ${JSON.stringify(off)}`);
    // …and Tab reaches it, its focus ring drawn at full strength.
    await driver().executeScript("document.querySelector('.rv-title').focus();");
    for (let step = 0; step < 20; step += 1) {
      if (await driver().executeScript("return document.activeElement?.textContent.trim() === 'Apply';")) break;
      await driver().actions().sendKeys(Key.TAB).perform();
    }
    const ring = await driver().executeScript(`
      const b = document.activeElement;
      const probe = document.createElement('span');
      document.body.append(probe);
      probe.style.color = 'var(--vscode-focusBorder)';
      const focusBorder = getComputedStyle(probe).color;
      probe.remove();
      const style = getComputedStyle(b);
      return { label: b.textContent.trim(), aria: b.getAttribute('aria-disabled'), visible: b.matches(':focus-visible'), opacity: style.opacity,
        outline: [style.outlineStyle, style.outlineWidth].join(' '), colour: style.outlineColor === focusBorder, seen: [style.outlineColor, focusBorder] };`);
    assert.deepEqual({ ...ring, seen: undefined }, { label: 'Apply', aria: 'true', visible: true, opacity: '1', outline: 'solid 1px', colour: true, seen: undefined },
      `Tab to the off Apply: ${JSON.stringify(ring)}`);
    await leaveWebview();
    require('node:fs').mkdirSync(join('.vscode-test', 'screenshots'), { recursive: true });
    writeFileSync(join('.vscode-test', 'screenshots', 'rvw-apply-off-focus-dark.png'), await driver().takeScreenshot(), 'base64');
    await switchToWebviewWith('.rv-page');
    // Continue with the conflict left: the page says which file, and stays.
    await press('Continue the Dry Run');
    const unresolved = await until((seen) => seen.banner.includes('README.md still has a conflict'), 'the page to say what is left');
    assert.ok(unresolved.buttons.includes('Continue the Dry Run'), JSON.stringify(unresolved.buttons));
    await shoot('rvw-dry-unresolved');
    const tree = theCopy();
    writeFileSync(join(tree, 'README.md'), 'resolved in the copy\n');
    await driver().executeScript(
      "[...document.querySelectorAll('.rv-files button')].find((b) => b.textContent.trim() === 'Mark as Resolved').click();");
    await until((seen) => seen.marks.includes('✓'), 'the conflict marked as resolved');
    assert.equal(execFileSync('git', ['ls-files', '-u'], { cwd: tree, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim(), '', 'staged in the copy');
    await press('Continue the Dry Run');
    const done = await until((seen) => seen.buttons.includes('Apply') && !seen.buttons.includes('Apply (disabled)'), 'the dry run to finish');
    assert.ok(done.sections.includes('Apply will also run'), JSON.stringify(done.sections));
    assert.ok(done.also.some((line) => line.includes('hash-object')) && done.also.some((line) => line.includes('README.md')), JSON.stringify(done.also));
    await shoot('rvw-dry-alsoruns');
    await press('Apply');
    await leaveWebview();
    // git replaces README.md while Apply merges, so for a moment it does not exist: that is "not yet", not a failure.
    const readme = () => { try { return readFileSync(join(SCRATCH, 'README.md'), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; } };
    await driver().wait(() => readme() === 'resolved in the copy\n' && git('status', '--porcelain').trim() === '', TIMEOUT, 'Apply to commit the resolved merge');
    assert.equal(git('log', '-1', '--format=%P').trim().split(' ').length, 2, 'a merge commit');
    git('reset', '-q', '--hard', head);
  });
  });

  /**
   * A click and a read in one script, so nothing from the host can come in between;
   * the button has focus, as after Tab, and is clicked twice, as an impatient person does.
   * `arguments[1]`, when given, is a copy count sent as the host sends it, to see where it lands.
   */
  const OFF = "(b) => b.disabled || b.getAttribute('aria-disabled') === 'true'";
  const CLICK_AND_READ = `
    const off = ${OFF};
    const shown = () => [...document.querySelectorAll('.rv-toolbar button')].filter((b) => b.getClientRects().length > 0);
    const button = shown().find((b) => b.textContent.trim() === arguments[0]);
    button.focus();
    button.click();
    button.click();
    if (arguments[1]) {
      const { planId } = JSON.parse(document.getElementById('review-data').textContent).view;
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'status', planId, text: arguments[1] } }));
    }
    return {
      buttons: shown().map((b) => b.textContent.trim() + (off(b) ? ' (disabled)' : '')),
      status: document.querySelector('.rv-status')?.textContent ?? '',
      waiting: document.querySelector('.waiting-label')?.textContent ?? '',
      busy: document.querySelector('.rv-page').getAttribute('aria-busy'),
      reasons: shown().filter(off).map((b) => b.title),
      kept: document.activeElement === button,
      // The page's one live region: what a screen reader is told on the click.
      live: document.querySelector('.waiting-status')?.textContent ?? null,
      // DESIGN §8.1: the badge at once, the ring only from 300 ms, the plan never dimmed.
      look: {
        badge: [...document.querySelectorAll('.waiting-badge')].filter((b) => b.getClientRects().length > 0).map((b) => b.textContent),
        // Kept in the flow from the start: shown is visible, not only laid out.
        ring: [...document.querySelectorAll('.waiting-ring')].some((r) => r.getClientRects().length > 0 && getComputedStyle(r).visibility !== 'hidden'),
        dim: [document.querySelector('.rv-page'), ...document.querySelector('.rv-page').children].some((e) => getComputedStyle(e).opacity !== '1'),
      },
    };`;
  const IDLE = `return {
    busy: document.querySelector('.rv-page').getAttribute('aria-busy'),
    notes: [...document.querySelectorAll('.rv-page > .rv-note')].map((n) => n.textContent),
    titles: [...document.querySelectorAll('.rv-toolbar button')].filter((b) => b.getClientRects().length > 0).map((b) => b.title),
    focused: document.activeElement?.tagName ?? '',
  };`;
  const WAIT = 'Wait for the current action to finish';

  /** @covers REQ-RVW-006 */
  describe('E2E-RVW-020 — Continue, Dry Run and Apply answer on the click', () => {
  it('each click makes the page busy at once and a second click does nothing; the host\'s answer ends it', async () => {
    const before = git('rev-parse', 'HEAD').trim();
    const tip = git('rev-parse', 'rvw-clean').trim();
    const shown = await mergeOnPage('rvw-clean');
    // Continue, refused because the repository moved: busy on the click, idle again on the host's notes.
    // "Working…" once, in the waiting indicator; the pressed button keeps focus.
    writeFileSync(join(SCRATCH, 'README.md'), 'moved while the page was open\n');
    // The live region is read only at Apply; the other clicks compare without it.
    const bare = ({ live, ...rest }) => rest;
    const continuing = await driver().executeScript(CLICK_AND_READ, 'Continue');
    assert.deepEqual(bare(continuing), { buttons: ['Dry Run (disabled)', 'Cancel', 'Continue (disabled)'], status: shown.status, waiting: 'Working…', busy: 'true', reasons: [WAIT, WAIT], kept: true,
      look: { badge: ['Working…'], ring: false, dim: false } });
    const refused = await until((seen) => seen.buttons.join() === 'Dry Run,Cancel,Continue', 'the page to take Continue back');
    assert.equal(refused.status.endsWith('Working…'), false, refused.status);
    const after = await driver().executeScript(IDLE);
    assert.equal(after.busy, null);
    assert.equal(after.focused, 'H1', 'the host\'s answer takes focus to the title');
    assert.deepEqual(after.titles.slice(-1), ['Run the steps on the repository (Ctrl+Enter)'], 'the tooltip is given back');
    assert.ok(after.notes.some((note) => note.startsWith('The repository changed while this page was open')), JSON.stringify(after.notes));
    git('checkout', '-q', '--', 'README.md');
    // Dry Run: busy on the click, Cancel still stops it; the copy's count goes in the indicator.
    const dry = await driver().executeScript(CLICK_AND_READ, 'Dry Run', 'Copying the repository: 1 of 2 files');
    assert.deepEqual(bare(dry), { buttons: ['Dry Run (disabled)', 'Cancel', 'Continue (disabled)'], status: shown.status, waiting: 'Copying the repository: 1 of 2 files', busy: 'true', reasons: [WAIT, WAIT], kept: true,
      look: { badge: ['Copying the repository: 1 of 2 files'], ring: false, dim: false } });
    await until((seen) => seen.buttons.join() === 'Cancel,Apply', 'the dry run to finish');
    const done = await driver().executeScript(IDLE);
    assert.equal(done.busy, 'false');
    assert.equal(done.focused, 'H1');
    // Apply: busy on the click, and nothing stops it.
    const applying = await driver().executeScript(CLICK_AND_READ, 'Apply');
    // Apply's Working…, right after the Dry Run's result page forced its status, is read out.
    assert.equal(applying.live, 'Working…', `the live region on the Apply click: ${JSON.stringify(applying)}`);
    assert.deepEqual({ ...bare(applying), status: undefined }, { buttons: ['Cancel (disabled)', 'Apply (disabled)'], status: undefined, waiting: 'Working…', busy: 'true',
      reasons: ['Apply is running on your repository and cannot be stopped', WAIT], kept: true, look: { badge: ['Working…'], ring: false, dim: false } });
    assert.equal(applying.status.includes('Working…'), false, applying.status);
    await leaveWebview();
    await driver().wait(async () => (await driver().findElements({ css: '.tabs-container .tab[aria-label^="Review: "]' })).length === 0, TIMEOUT, 'Apply to end and close the page');
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'merged once');
    git('reset', '-q', '--hard', before);
  });
  });

  /** @covers REQ-RVW-013 */
  describe('E2E-RVW-013 — an Apply that differs', () => {
  it('an Apply that differs: what differs and the debug information; Escape closes and the merge stays as it ran', async () => {
    writeFileSync(join(SCRATCH, '.git', 'hooks', 'post-merge'), '#!/bin/sh\necho hooked > rvw-hooked.txt\n');
    chmodSync(join(SCRATCH, '.git', 'hooks', 'post-merge'), 0o755);
    await mergeOnPage('rvw-clean');
    await press('Dry Run');
    await until((seen) => seen.buttons.includes('Apply'), 'the dry run to finish');
    await press('Apply');
    const differs = await until((seen) => seen.buttons.includes('Close'), 'Apply\'s result');
    assert.match(differs.title, /^Apply: /);
    assert.ok(differs.sections.includes('What differs') && differs.sections.includes('Debug information'), JSON.stringify(differs.sections));
    assert.deepEqual(differs.buttons, ['Copy Debug Information', 'Show Git Console', 'Close']);
    assert.ok(differs.diffs.some((line) => line.startsWith('rvw-hooked.txt: in the dry run, no change; in your repository, a new file not yet added')), JSON.stringify(differs.diffs));
    assert.ok(differs.diffs.every((line) => !line.includes('??')), JSON.stringify(differs.diffs));
    // The path in the editor font, isolated; the words in the UI font.
    assert.deepEqual(await driver().executeScript("return [...document.querySelectorAll('.rv-diffs .rv-path')].map((p) => p.textContent);").then((paths) => paths.slice(0, 1)), ['rvw-hooked.txt']);
    // The feature was answered when Apply ended, so its progress toast is gone while the page stays.
    await leaveWebview();
    await driver().wait(async () => (await driver().findElements({ xpath: "//div[contains(@class,'notification-toast')]//*[contains(text(),'Merging')]" })).length === 0, TIMEOUT, 'the merge\'s progress to end');
    await switchToWebviewWith('.rv-page');
    await shoot('rvw-apply-differs');
    await closingKeys(Key.ESCAPE);
    await driver().wait(async () => (await driver().findElements({ css: '.tabs-container .tab[aria-label^="Review: "]' })).length === 0, TIMEOUT, 'the page to close');
    assert.ok(existsSync(join(SCRATCH, 'rvw-hooked.txt')), 'the hook ran on Apply');
    rmSync(join(SCRATCH, '.git', 'hooks', 'post-merge'), { force: true });
    git('reset', '-q', '--hard', head);
  });
  });
});
