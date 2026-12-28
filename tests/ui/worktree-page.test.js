/**
 * E2E-BRN-064 — the Create Worktree page: sparse by folder, with the nested repositories.
 *
 * @covers REQ-BRN-064, REQ-BRN-060, REQ-BRN-069
 *
 * The New Worktree page, a webview in the editor with a tree of checkboxes (mockup frames (a)–(c)), on the scratch workspace given folders `app/{core,ui,legacy}`, `docs`,
 * `tests` and two plain nested repositories, `vendor/sdk` and `tools/gen` (ignored). New Worktree… opens the page;
 * the tree is a `role="tree"` worked by the keyboard (Right, Down, Space, Left); `app` reads partial; unchecking
 * tools/gen drops it from the commands; Full checkout drops the sparse steps and keeps the nested repositories'
 * rows on; the commands shown are the argv Create runs; Create makes what the commands say and the result names
 * each repository. The Worktrees view's flat list is drawn after. Shots in three themes, in
 * `.vscode-test/screenshots/` (not committed).
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { Key, VSBrowser } = require('vscode-extension-tester');
const { closingKeys, ready, closeEditors, leaveWebview, openGitPanel, switchToWebviewWith, runCommandByKeyboard } = require('./support/chrome');
const { themedScreenshots } = require('./support/blame-columns');
const { treePage } = require('./support/tree-page');
const question = require('./support/question');

// The Worktrees view is a page; its rows are read and right-clicked inside it.
const worktreesView = treePage('worktrees');

const REPO = resolve('tests/workspaces/scratch');
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8', env });
const driver = () => VSBrowser.instance.driver;
const TIMEOUT = 30_000;
const BRANCH = 'feature/e2e-064';
/** The second worktree, whose tools/gen fails (its HEAD names no commit). */
const FAILING = 'feature/e2e-064-fails';
const FILES = ['app/core/a.txt', 'app/ui/b.txt', 'app/legacy/c.txt', 'docs/d.txt', 'tests/t.txt'];

/** The page as drawn, read inside it. */
const READ = `
  const rows = [...document.querySelectorAll('[role="treeitem"]')].map((row) => ({
    path: row.dataset.path, checked: row.getAttribute('aria-checked'), level: row.getAttribute('aria-level'),
    expanded: row.getAttribute('aria-expanded'), disabled: row.getAttribute('aria-disabled'), tab: row.tabIndex,
    what: row.querySelector('.wt-what')?.textContent ?? null, badge: row.querySelector('.wt-badge')?.textContent ?? null }));
  return {
    tree: document.querySelector('[role="tree"]')?.getAttribute('aria-label') ?? null,
    rows,
    focused: document.activeElement?.dataset?.path ?? null,
    tally: document.querySelector('.rv-status')?.textContent ?? '',
    problem: document.querySelector('.wt-problem')?.textContent ?? '',
    greyed: [...document.querySelectorAll('.wt-opt.wt-off > label')].map((label) => label.textContent),
    path: document.querySelector('.wt-field.wide')?.value ?? null,
    create: document.querySelector('.rv-disc-green')?.getAttribute('aria-disabled') ?? null,
    comments: [...document.querySelectorAll('.wt-comment')].map((line) => line.textContent),
    commands: [...document.querySelectorAll('.wt-commands .cmd')].map((line) => line.textContent),
    result: document.querySelector('.wt-repos') ? {
      heading: document.querySelector('.rv-title')?.textContent ?? '',
      rows: [...document.querySelectorAll('.wt-repos li')].map((li) => [li.className, li.querySelector('.wt-nm b')?.textContent, li.querySelector('.rv-state')?.textContent,
        li.querySelector('.wt-hint, .wt-err')?.textContent ?? '', li.querySelector('button.wt-console')?.textContent ?? null]),
      buttons: [...document.querySelectorAll('.rv-toolbar button')].map((button) => button.textContent || button.getAttribute('aria-label')),
      banner: document.querySelector('.rv-banner')?.textContent ?? null,
    } : null,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };`;
const read = () => driver().executeScript(READ);
const keys = async (...each) => { for (const key of each) await driver().actions().sendKeys(key).perform(); };
const until = (test, what) => driver().wait(async () => { const now = await read(); return test(now) ? now : false; }, TIMEOUT, what);
const box = (seen, path) => seen.rows.find((row) => row.path === path)?.checked;
/** Fills a text field as a person does: focus, select all, type. */
async function fill(selector, text) {
  await driver().executeScript(`const field = document.querySelector(${JSON.stringify(selector)}); field.focus(); field.select();`);
  await keys(text);
}
const pageTab = async () => (await driver().executeScript(`return [...document.querySelectorAll('.tabs-container .tab')].some((tab) => (tab.getAttribute('aria-label') ?? '').startsWith('Create a worktree of scratch'));`));
/**
 * New Worktree… from the palette, until its page is open. Once the window has found the nested repositories (a
 * rescan, which may come before this suite's first case or only after its first Create) the command asks which
 * repository; scratch is the one labelled *workspace* (seen 1 run in 3 on the first case, every run on the last).
 */
async function newWorktree() {
  await runCommandByKeyboard('GongJuBao: New Worktree…');
  const picker = `return document.querySelector('.quick-input-widget:not([style*="display: none"]) .quick-input-title')?.textContent === 'Repository';`;
  await driver().wait(async () => (await pageTab()) || (await driver().executeScript(picker)), TIMEOUT, 'neither the page nor a repository picker');
  if (!(await pageTab())) await keys('workspace', Key.ENTER);
  await driver().wait(pageTab, TIMEOUT, 'the page did not open');
}

describe('E2E-BRN-064 — the Create Worktree page: sparse by folder, with the nested repositories', function () {
  this.timeout(300_000);
  let start;
  let place;
  let target;
  let failing;

  before(async () => {
    await ready();
    start = git(REPO, 'rev-parse', 'HEAD').trim();
    for (const file of FILES) {
      mkdirSync(join(REPO, file, '..'), { recursive: true });
      writeFileSync(join(REPO, file), `${file}\n`);
    }
    git(REPO, 'add', '--', 'app', 'docs', 'tests');
    git(REPO, 'commit', '-qm', 'e2e-064 folders');
    place = realpathSync(mkdtempSync(join(tmpdir(), 'e2e-brn-064-')));
    target = join(place, 'scratch-feature-e2e-064');
    failing = join(place, 'failing');
    // A folder for Browse…'s dialog to list once it has gone to `place` (see the case).
    mkdirSync(join(place, 'browse-here'));
    for (const nested of ['vendor/sdk', 'tools/gen']) {
      const at = join(REPO, nested);
      mkdirSync(at, { recursive: true });
      git(at, 'init', '-q', '-b', 'main');
      writeFileSync(join(at, 'f.txt'), `${nested}\n`);
      git(at, 'add', '-A');
      git(at, 'commit', '-qm', nested);
    }
    // Ignored in scratch, as a nested repository usually is; info/exclude, so no tracked file changes.
    writeFileSync(join(REPO, '.git', 'info', 'exclude'), 'vendor/\ntools/\n');
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    await closeEditors();
    // The default path too: a case that fails before Browse… and Create still runs makes it beside scratch.
    for (const made of [target, failing, `${REPO}-feature-e2e-064`]) {
      for (const nested of ['vendor/sdk', 'tools/gen']) {
        try { git(join(REPO, nested), 'worktree', 'remove', '--force', join(made, nested)); } catch { /* not made */ }
      }
      try { git(REPO, 'worktree', 'remove', '--force', made); } catch { /* not made */ }
    }
    rmSync(`${REPO}-feature-e2e-064`, { recursive: true, force: true });
    git(REPO, 'worktree', 'prune');
    for (const branch of [BRANCH, FAILING]) try { git(REPO, 'branch', '-D', branch); } catch { /* not made */ }
    git(REPO, 'reset', '-q', '--hard', start);
    // Only what this suite made: docs/ is scratch's own (docs/notes.md), so reset takes docs/d.txt back out.
    for (const folder of ['vendor', 'tools', 'app', 'tests']) rmSync(join(REPO, folder), { recursive: true, force: true });
    writeFileSync(join(REPO, '.git', 'info', 'exclude'), '');
    rmSync(place, { recursive: true, force: true });
  });

  it('opens from New Worktree…: the folders two levels deep and the nested repositories, sparse first, nothing said in red', async () => {
    await newWorktree();
    await switchToWebviewWith('.wt-page');
    const seen = await until((now) => now.rows.length > 0, 'the tree was not drawn');
    assert.equal(seen.tree, 'Folders to check out');
    assert.deepEqual(seen.rows.map((row) => [row.path, row.level, row.badge]), [
      ['app', '1', null], ['docs', '1', null], ['src', '1', null], ['tests', '1', null],
      ['tools', '1', null], ['tools/gen', '2', 'nested repository'],
      ['vendor', '1', null], ['vendor/sdk', '2', 'nested repository'],
    ], 'tops closed unless a nested repository is under them');
    // Sparse first, so every row is on.
    assert.deepEqual(seen.rows.filter((row) => row.disabled === 'true').map((row) => row.path), [], 'a folder row is off');
    assert.deepEqual(seen.rows.filter((row) => row.tab === 0).map((row) => row.path), ['app'], 'one Tab stop');
    assert.equal(seen.create, 'true', 'Create is off with no branch named');
    // Nothing in red before an edit; the branch line not chosen is greyed.
    assert.equal(seen.problem, '', 'a problem said before anything was typed');
    assert.deepEqual(seen.greyed, ['Existing']);
    await themedScreenshots(driver(), 'brn064-open');
    // With Existing chosen, New's name field greys with its line (an input, which the rule missed).
    const pick = (name) => driver().executeScript(`[...document.querySelectorAll('.wt-opt')].find((opt) => opt.textContent.startsWith(${JSON.stringify(name)}))?.querySelector('input[type="radio"]')?.click();`);
    await pick('Existing');
    await until((now) => now.greyed.includes('New'), 'Existing was not chosen');
    const field = await driver().executeScript(`
      const probe = document.createElement('div');
      probe.style.color = 'var(--vscode-disabledForeground)';
      document.body.append(probe);
      const grey = getComputedStyle(probe).color;
      probe.remove();
      const input = document.querySelector('.wt-opt.wt-off input[type="text"]');
      return { grey, colour: input ? getComputedStyle(input).color : null };`);
    assert.equal(field.colour, field.grey, `New's field is not greyed with Existing chosen: ${JSON.stringify(field)}`);
    await pick('New');
    // A Create tried says why it is off.
    await driver().executeScript(`document.querySelector('.rv-title').focus();`);
    await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.ENTER).keyUp(Key.CONTROL).perform();
    await until((now) => now.problem === 'Name the branch.', 'Ctrl+Enter did not say why Create is off');
  });

  it('a new branch, sparse: the keyboard checks app/core, app/ui and docs, app reads partial, tools/gen left out', async () => {
    await driver().executeScript(`[...document.querySelectorAll('.wt-opt')].find((opt) => opt.textContent.startsWith('New'))?.querySelector('input[type="radio"]')?.click();`);
    await fill('.wt-opt:nth-of-type(2) input[type="text"]', BRANCH);
    await until((now) => now.commands.some((line) => line.includes(BRANCH)), 'the branch did not reach the commands');
    // Sparse with nothing checked is not a worktree to make.
    await until((now) => now.problem === 'Check a folder, or choose Full checkout.' && now.create === 'true', 'Create was not off with no folder checked');
    // Browse… takes the folder the worktree goes in, the name kept (VS Code's simple dialog, the tests' setting).
    await driver().executeScript(`document.querySelector('.wt-opt .wt-text').click();`);
    await leaveWebview();
    await driver().wait(async () => (await driver().executeScript(`const box = document.querySelector('.quick-input-widget:not([style*="display: none"])');
      return !!box?.querySelector('input') && box.querySelectorAll('.quick-input-list .monaco-list-row').length > 0;`)), TIMEOUT, 'Browse… opened no dialog with its folder listed');
    // F?brn064dlg: typed a key at a time, the dialog completes each segment inline (`/tmp/e` gets the rest of
    // the folder's name selected), and a key landing on that completion can leave it listing /tmp with the
    // whole path in the box. The path goes in as one change, as a paste does.
    await driver().executeScript(`const input = document.querySelector('.quick-input-widget input');
      input.value = ${JSON.stringify(`${place}/`)}; input.dispatchEvent(new Event('input', { bubbles: true }));`);
    // Enter accepts only once the dialog has gone to the folder typed, with no row active: before, it goes there
    // instead (VS Code's SimpleFileDialog.onDidAccept), and an active folder row is opened (1 run in 7 lost it).
    const dialog = `const box = document.querySelector('.quick-input-widget');
      return { value: box?.querySelector('input')?.value, open: !!box && box.style.display !== 'none',
        rows: [...(box?.querySelectorAll('.quick-input-list .monaco-list-row') ?? [])].map((row) => row.textContent),
        active: !!box?.querySelector('.quick-input-list .monaco-list-row.focused') };`;
    await driver().wait(async () => {
      const now = await driver().executeScript(dialog);
      return now.value === `${place}/` && now.rows.some((row) => row.includes('browse-here')) && !now.active;
    }, TIMEOUT, 'the dialog did not go to the folder typed')
      .catch(async (error) => { console.log(`Browse… dialog: ${JSON.stringify(await driver().executeScript(dialog))}`); throw error; });
    await keys(Key.ENTER);
    await driver().wait(async () => !(await driver().executeScript(dialog)).open, 10_000, 'Enter did not accept the folder')
      .catch(async (error) => { console.log(`Browse… dialog: ${JSON.stringify(await driver().executeScript(dialog))}`); throw error; });
    await switchToWebviewWith('.wt-page');
    await until((now) => now.path === target, 'Browse… did not put the worktree in the folder chosen');
    // The folder chosen is kept, and the name still follows the branch until Path is typed in.
    await fill('.wt-opt:nth-of-type(2) input[type="text"]', `${BRANCH}-n2`);
    await until((now) => now.path === `${target}-n2`, 'after Browse… the path no longer follows the branch');
    await fill('.wt-opt:nth-of-type(2) input[type="text"]', BRANCH);
    await until((now) => now.path === target, 'the path did not follow the branch back');
    await driver().executeScript(`document.querySelector('[role="treeitem"][tabindex="0"]').focus();`);
    // app: Right opens it, Down to core, Space; Down Down to ui, Space; Left back to app, Left closes, Down to docs, Space.
    await keys(Key.ARROW_RIGHT, Key.ARROW_DOWN, Key.SPACE, Key.ARROW_DOWN, Key.ARROW_DOWN, Key.SPACE, Key.ARROW_LEFT, Key.ARROW_LEFT, Key.ARROW_DOWN);
    let seen = await read();
    assert.equal(seen.focused, 'docs', `Left from ui goes to app, Left again closes it, so Down is docs: ${seen.focused}`);
    await keys(Key.SPACE);
    // tools/gen: End is vendor/sdk; Up Up to tools/gen; Space unchecks it.
    await keys(Key.END, Key.ARROW_UP, Key.ARROW_UP, Key.SPACE);
    seen = await until((now) => box(now, 'tools/gen') === 'false', 'tools/gen was not unchecked');
    // app is closed again, so its children are not rows now.
    assert.deepEqual(Object.fromEntries(seen.rows.map((row) => [row.path, row.checked])), {
      app: 'mixed', docs: 'true', src: 'false', tests: 'false',
      tools: 'false', 'tools/gen': 'false', vendor: 'true', 'vendor/sdk': 'true',
    });
    assert.equal(seen.rows.find((row) => row.path === 'vendor')?.what, '— needed for vendor/sdk');
    // The host answers each change with the commands; the boxes above are the page's own, so wait for its answer.
    seen = await until((now) => now.tally === '3 folders · 1 nested repository' && now.commands.length === 4, 'the host did not answer the last change');
    assert.equal(seen.problem, '');
    // What Create runs, word for word as the plan's argv (acceptance (5)); tools/gen named as left out (3).
    assert.deepEqual(seen.commands, [
      `$ git worktree add --no-checkout -b ${BRANCH} --end-of-options ${target} main`,
      `$ git -C ${target} sparse-checkout set --cone --end-of-options app/core app/ui docs vendor/sdk`,
      `$ git -C ${target} checkout`,
      `$ git -C ${join(REPO, 'vendor/sdk')} worktree add -b ${BRANCH} --end-of-options ${target}/vendor/sdk HEAD`,
    ]);
    assert.equal(seen.comments.at(-1), '# tools/gen is unchecked: not created');
    assert.match(seen.comments[1], /nested repositories are listed too, or a later sparse-checkout would delete them/);
    assert.ok(seen.overflow <= 0, `the page scrolls sideways by ${seen.overflow}px`);
    assert.equal(existsSync(target), false, 'nothing runs before Create');
    await themedScreenshots(driver(), 'brn064-sparse');
    // What Create runs, scrolled to the top under the toolbar.
    await driver().executeScript(`document.querySelector('.wt-commands').scrollIntoView({ block: 'start' });
      const up = -(document.querySelector('.rv-toolbar').getBoundingClientRect().height + 8); window.scrollBy(0, up); document.body.scrollBy(0, up);`);
    await themedScreenshots(driver(), 'brn064-commands');
    await driver().executeScript('window.scrollTo(0, 0); document.body.scrollTo(0, 0);');
  });

  it('Full checkout drops the sparse steps; the nested repositories keep their rows', async () => {
    await driver().executeScript(`[...document.querySelectorAll('.wt-opt')].find((opt) => opt.textContent.startsWith('Full checkout'))?.querySelector('input')?.click();`);
    const seen = await until((now) => now.tally === 'Full checkout · 1 nested repository', 'Full checkout was not taken');
    assert.deepEqual(seen.commands, [
      `$ git worktree add -b ${BRANCH} --end-of-options ${target} main`,
      `$ git -C ${join(REPO, 'vendor/sdk')} worktree add -b ${BRANCH} --end-of-options ${target}/vendor/sdk HEAD`,
    ]);
    assert.deepEqual(seen.rows.filter((row) => row.disabled !== 'true').map((row) => row.path), ['tools/gen', 'vendor/sdk']);
    await themedScreenshots(driver(), 'brn064-full');
    await driver().executeScript(`[...document.querySelectorAll('.wt-opt')].find((opt) => opt.textContent.startsWith('Only the folders'))?.querySelector('input')?.click();`);
    await until((now) => now.commands.length === 4, 'back to sparse');
  });

  it('Create (Ctrl+Enter) makes what the commands say, and the result names each repository', async () => {
    await driver().executeScript(`document.querySelector('.rv-title').focus();`);
    await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.ENTER).keyUp(Key.CONTROL).perform();
    const seen = await until((now) => now.result && now.result.buttons.includes('Open in New Window'), 'no result');
    // What each one got, the commit with it.
    const sdk = git(join(REPO, 'vendor/sdk'), 'rev-parse', '--short', 'HEAD').trim();
    assert.deepEqual(seen.result.rows, [
      ['wt-done', 'scratch', 'Done', `New branch ${BRANCH} from main; 3 folders checked out`, null],
      ['wt-done', 'vendor/sdk', 'Done', `Branch ${BRANCH} created from its HEAD (${sdk})`, null],
    ]);
    assert.equal(seen.result.banner, null, 'a banner with nothing failed');
    assert.deepEqual(seen.result.buttons, ['Remove This Worktree…', 'Open in New Window']);
    const at = (path) => existsSync(join(target, path));
    assert.deepEqual(['app/core/a.txt', 'app/ui/b.txt', 'docs/d.txt', 'vendor/sdk/f.txt'].filter((path) => !at(path)), [], 'missing');
    assert.deepEqual(['app/legacy/c.txt', 'tests/t.txt', 'tools/gen'].filter(at), [], 'made, though left out');
    assert.equal(git(join(target, 'vendor/sdk'), 'branch', '--show-current').trim(), BRANCH);
    assert.equal(git(REPO, 'status', '--porcelain'), '', 'the main checkout changed');
    await themedScreenshots(driver(), 'brn064-result');
  });

  it('the Worktrees view lists scratch and the new worktree flat, the nested sdk folded in', async () => {
    await closingKeys(Key.ESCAPE);
    await driver().wait(async () => !(await pageTab()), TIMEOUT, 'Escape did not close the page');
    await openGitPanel();
    const rows = await driver().wait(async () => {
      const now = (await worktreesView.rows().catch(() => [])).map((row) => [row.label, row.description]);
      return now.length >= 2 ? now : false;
    }, TIMEOUT, 'the Worktrees view did not list the new worktree');
    assert.deepEqual(rows.map(([label]) => label), ['scratch', 'scratch-feature-e2e-064'], JSON.stringify(rows));
    await themedScreenshots(driver(), 'brn064-view');
  });

  it('E2E-BRN-069: Change Sparse Folders… on the new worktree\'s row, not on the main checkout\'s; ticking tests adds it', async () => {
    // The Worktrees view is open from the case before.
    const menu = (label) => worktreesView.menuOf(label);
    const main = await menu('scratch');
    assert.ok(main.includes('Delete Worktree') && !main.includes('Change Sparse Folders…'), `the main checkout's menu: ${JSON.stringify(main)}`);
    await keys(Key.ESCAPE);
    const linked = await menu('scratch-feature-e2e-064');
    assert.ok(linked.includes('Change Sparse Folders…'), JSON.stringify(linked));
    // The menu is worked by the keyboard, as a person may: a click on its item did not run it here (the menu stayed open).
    const items = linked.filter((label) => label !== '');
    for (let index = 0; index <= items.indexOf('Change Sparse Folders…'); index++) await keys(Key.ARROW_DOWN);
    await keys(Key.ENTER);
    const changeTab = `return [...document.querySelectorAll('.tabs-container .tab')].some((tab) => (tab.getAttribute('aria-label') ?? '').startsWith('Change the sparse folders of scratch-feature-e2e-064'));`;
    await driver().wait(async () => driver().executeScript(changeTab), TIMEOUT).catch(async (error) => {
      const now = await driver().executeScript(`return { tabs: [...document.querySelectorAll('.tabs-container .tab')].map((tab) => tab.getAttribute('aria-label')),
        menu: [...document.querySelectorAll('.context-view .monaco-menu .action-label')].map((item) => item.textContent),
        notes: [...document.querySelectorAll('.notification-list-item-message')].map((note) => note.textContent) };`);
      throw new Error(`the page did not open: ${JSON.stringify(now)} (${error.message})`);
    });
    await switchToWebviewWith('.wt-page');
    let seen = await until((now) => now.rows.length > 0, 'the tree was not drawn');
    // The cone set as Create left it: app/core, app/ui and docs on; vendor/sdk there and locked; tools/gen not there.
    assert.deepEqual(['app', 'docs', 'tests', 'vendor/sdk', 'tools/gen'].map((path) => box(seen, path)), ['mixed', 'true', 'false', 'true', 'false']);
    assert.equal(seen.rows.find((row) => row.path === 'vendor/sdk').disabled, 'true');
    assert.equal(seen.create, 'true', 'Apply is on with nothing to change');
    assert.equal(seen.path, null, 'the page has a path field');
    await driver().executeScript(`document.querySelector('[role="treeitem"][data-path="tests"]').click();`);
    seen = await until((now) => now.create === null, 'ticking tests did not turn Apply on');
    assert.equal(seen.tally, '1 folder added');
    assert.deepEqual(seen.commands, [`$ git -C ${target} sparse-checkout add --end-of-options tests`]);
    await themedScreenshots(driver(), 'brn069-page');
    await driver().executeScript(`document.querySelector('.rv-title').focus();`);
    await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.ENTER).keyUp(Key.CONTROL).perform();
    seen = await until((now) => now.result && now.tally === 'Applied', 'Apply did not finish');
    assert.ok(existsSync(join(target, 'tests/t.txt')), 'tests was not checked out');
    assert.equal(git(target, 'sparse-checkout', 'list').trim().split('\n').join(' '), 'app/core app/ui docs tests vendor/sdk');
    await closingKeys(Key.ESCAPE);
  });

  it('a nested repository that fails: its row has git\'s cause and opens the Git console; the rest is kept', async () => {
    // tools/gen's HEAD names a branch with no commit, so its `worktree add … HEAD` is refused (measured, git 2.56:
    // "fatal: invalid reference: HEAD", after a warning).
    git(join(REPO, 'tools/gen'), 'symbolic-ref', 'HEAD', 'refs/heads/nothing');
    await newWorktree();
    await switchToWebviewWith('.wt-page');
    await until((now) => now.rows.length > 0, 'the tree was not drawn');
    await fill('.wt-opt:nth-of-type(2) input[type="text"]', FAILING);
    await fill('.wt-field.wide', failing);
    await driver().executeScript(`document.querySelector('[role="treeitem"][data-path="docs"]').click();`);
    await until((now) => now.problem === '' && now.create === null && now.path === failing, 'the form was not ready');
    await driver().executeScript(`document.querySelector('.rv-title').focus();`);
    await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.ENTER).keyUp(Key.CONTROL).perform();
    const seen = await until((now) => now.result && now.result.buttons.includes('Open in New Window'), 'no result');
    assert.equal(seen.tally, 'Created, with 1 failure');
    const gen = seen.result.rows.find((row) => row[1] === 'tools/gen');
    assert.deepEqual(gen, ['wt-fail', 'tools/gen', 'Failed', 'invalid reference: HEAD', 'Show Git Console']);
    assert.deepEqual(seen.result.rows.filter((row) => row[0] !== 'wt-done').map((row) => row[1]), ['tools/gen'], 'another row failed');
    assert.ok(existsSync(join(failing, 'docs/d.txt')) && existsSync(join(failing, 'vendor/sdk/f.txt')), 'what was made was not kept');
    await themedScreenshots(driver(), 'brn064-failed');
    await driver().executeScript(`document.querySelector('button.wt-console').click();`);
    await leaveWebview();
    // The console in the panel, its view filtered to the cause: later commands (the rescan's) follow the entry,
    // which may scroll it away, and Monaco draws only the lines on screen. Monaco draws a space as U+00A0; \s takes both.
    const panel = `return { channel: [...document.querySelectorAll('.part.panel select')].map((select) => select.value),
      lines: [...document.querySelectorAll('.part.panel .monaco-editor .view-lines')].map((lines) => lines.textContent.replace(/\\s+/g, ' ')) };`;
    await driver().wait(async () => (await driver().executeScript(panel)).channel.includes('GongJuBao Git Console'), TIMEOUT, 'Show Git Console showed no console');
    await driver().executeScript(`document.querySelector('.part.panel .viewpane-filter input').focus();`);
    await keys('invalid reference');
    try {
      await driver().wait(async () => (await driver().executeScript(panel)).lines.some((text) => text.includes('fatal: invalid reference: HEAD')), TIMEOUT,
        'the console has no line with the failure');
    } finally {
      await driver().executeScript(`document.querySelector('.part.panel .viewpane-filter input').focus();`);
      await driver().actions().keyDown(Key.CONTROL).sendKeys('a').keyUp(Key.CONTROL).sendKeys(Key.BACK_SPACE).perform();
    }
  });

  // Of its own, so it comes after the others: mocha runs the cases of a group before its inner groups.
  describe('a submodule whose address only the commit names', () => {
    const at = (answer) => join(place, `asked-${answer}`);
    let source;
    let head;

    before(async () => {
      // The page of the case before, and the HEAD that made its tools/gen fail.
      await leaveWebview();
      await closeEditors();
      git(join(REPO, 'tools/gen'), 'symbolic-ref', 'HEAD', 'refs/heads/main');
      head = git(REPO, 'rev-parse', 'HEAD').trim();
      // With a character that turns the direction of the text, which the question makes visible.
      source = join(place, 'lib-\u202Esource');
      git(place, 'init', '-q', '-b', 'main', source);
      writeFileSync(join(source, 'lib.txt'), 'lib\n');
      git(source, 'add', '--', 'lib.txt');
      git(source, 'commit', '-qm', 'lib');
      git(REPO, 'clone', '-q', source, 'lib/asked');
      // In the commit and on the disk, and not in the configuration, where `git submodule add` would put its address.
      writeFileSync(join(REPO, '.gitmodules'), `[submodule "asked"]\n\tpath = lib/asked\n\turl = ${source}\n`);
      git(REPO, 'add', '--', '.gitmodules', 'lib/asked');
      git(REPO, 'commit', '-qm', 'e2e-064 submodule');
      question.over(question.pageOf('.wt-page'));
    });

    after(async () => {
      question.over();
      await leaveWebview();
      await closeEditors();
      for (const answer of ['no', 'yes']) {
        for (const nested of ['vendor/sdk', 'tools/gen']) try { git(join(REPO, nested), 'worktree', 'remove', '--force', join(at(answer), nested)); } catch { /* not made */ }
        try { git(REPO, 'worktree', 'remove', '--force', at(answer)); } catch { /* not made */ }
        try { git(REPO, 'branch', '-D', `feature/asked-${answer}`); } catch { /* not made */ }
      }
      try { git(REPO, 'config', '--remove-section', 'submodule.asked'); } catch { /* not cloned */ }
      rmSync(join(REPO, 'lib'), { recursive: true, force: true });
      git(REPO, 'reset', '-q', '--hard', head);
    });

    for (const [answer, keys_, row] of [
      ['no', [Key.ENTER], ['wt-wait', 'lib/asked', 'Not cloned', 'Its address was not accepted']],
      ['yes', [Key.ARROW_RIGHT, Key.ENTER], ['wt-done', 'lib/asked', 'Done']],
    ]) {
      it(`the page shows the address with the focus on Cancel; the keys answer ${answer}`, async () => {
        await newWorktree();
        await switchToWebviewWith('.wt-page');
        await until((now) => now.rows.some((each) => each.path === 'lib/asked'), 'the submodule was not drawn');
        await fill('.wt-opt:nth-of-type(2) input[type="text"]', `feature/asked-${answer}`);
        await fill('.wt-field.wide', at(answer));
        await driver().executeScript(`document.querySelector('[role="treeitem"][data-path="docs"]').click();`);
        const { commands } = await until((now) => now.problem === '' && now.create === null && now.path === at(answer), 'the form was not ready');
        assert.equal(commands.filter((line) => line.includes(' config -- submodule.asked.url ')).length, 1, commands.join('\n'));
        await driver().executeScript(`document.querySelector('.rv-title').focus();`);
        await driver().actions().keyDown(Key.CONTROL).sendKeys(Key.ENTER).keyUp(Key.CONTROL).perform();
        await leaveWebview();
        const seen = await question.asked();
        assert.deepEqual([seen.title, seen.buttons], ['Clone the submodule lib/asked?', ['Cancel', 'Clone']]);
        assert.ok(seen.text.split('\n').includes(source.replace('\u202E', '⟨U+202E⟩')), seen.text);
        for (const key of keys_) await question.press(key);
        await question.closed();
        await switchToWebviewWith('.wt-page');
        const done = await until((now) => now.result && now.result.buttons.includes('Open in New Window'), 'no result');
        assert.deepEqual(done.result.rows.find((each) => each[1] === 'lib/asked').slice(0, row.length), row);
        assert.equal(done.tally, 'Created');
        assert.equal(existsSync(join(at(answer), 'lib/asked/lib.txt')), answer === 'yes');
        await closingKeys(Key.ESCAPE);
        await driver().wait(async () => !(await pageTab()), TIMEOUT, 'Escape did not close the page');
      });
    }

    it('a relative address follows the branch and the path of the form', async () => {
      try { git(REPO, 'config', '--unset', 'submodule.asked.url'); } catch { /* not cloned */ }
      git(REPO, 'config', '--file', '.gitmodules', 'submodule.asked.url', '../relative');
      git(REPO, 'commit', '-qam', 'e2e-064 relative');
      // The remote of this branch has no URL, so git takes the folder of the new worktree in its place.
      git(REPO, 'config', 'branch.feature/relative.remote', 'nowhere');
      try {
        await newWorktree();
        await switchToWebviewWith('.wt-page');
        await until((now) => now.rows.some((each) => each.path === 'lib/asked'), 'the submodule was not drawn');
        await fill('.wt-opt:nth-of-type(2) input[type="text"]', 'feature/relative');
        for (const folder of ['one', 'two']) {
          const path = join(place, folder, 'w');
          await fill('.wt-field.wide', path);
          const { commands } = await until((now) => now.path === path && now.commands.some((line) => line.includes(join(place, folder, 'w'))), 'the form was not ready');
          assert.ok(commands.some((line) => line.includes(`submodule.asked.url ${join(place, folder, 'relative')}`)), commands.join('\n'));
        }
        await closingKeys(Key.ESCAPE);
        await driver().wait(async () => !(await pageTab()), TIMEOUT, 'Escape did not close the page');
      } finally {
        git(REPO, 'config', '--remove-section', 'branch.feature/relative');
      }
    });
  });
});
