/**
 * E2E-CMT-012 — a folder's + and − apply to every file under it.
 *
 * @covers REQ-CMT-012, REQ-CMT-024, REQ-CMT-096
 *
 * Unstaging or staging a folder applies to every file underneath it. The rows have no box (the + and −
 * stand for it), so this clicks the folder row's own + or − in the real Changes page, both ways, and reads the answer
 * from git and from every file row's state (`aria-checked`) under the folder.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, closingKeys, leaveWebview, switchToWebviewWith } = require('./support/chrome');
const { tmpdir } = require('node:os');
const { rows, rowIn, clickRow, toggleStaged, inPage, PAGE } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
const FILES = ['fold/a.txt', 'fold/b.txt', 'fold/deep/c.txt'];
const NEW_FILES = ['fresh/x.txt', 'fresh/y.txt'];
const status = (path) => git('status', '--porcelain', '--untracked-files=all', '--', path).split('\n').filter(Boolean).sort();

/** The file rows under `folder` in `section`, expanding the folder first. */
async function filesUnder(section, folder) {
  for (;;) {
    const row = await rowIn(section, folder);
    if (!row) return [];
    const all = await rows();
    const start = all.findIndex((each) => each.index === row.index);
    const subtree = [row];
    for (const each of all.slice(start + 1)) {
      if (each.level <= row.level) break;
      subtree.push(each);
    }
    // Folders start collapsed: open each one under it, then read again.
    const closed = subtree.find((each) => each.expanded === 'false');
    if (!closed) return subtree.filter((each) => each.expanded === null);
    // The tree may redraw between the read and the click (a refresh after git): read again.
    await clickRow(closed.index, 'twistie').catch(() => undefined);
    await driver().sleep(300);
  }
}

const waitStatus = (path, expected, what) =>
  driver().wait(() => JSON.stringify(status(path)) === JSON.stringify([...expected].sort()), 20_000,
    `${what}: git status reads ${JSON.stringify(status(path))}`);

/** Every file row under `folder` in `section`, as rendered (folders opened first), reads `checked`. */
const renderedUnder = (section, folder, count, checked, what) =>
  driver().wait(async () => {
    const under = await filesUnder(section, folder);
    return under.length === count && under.every((row) => row.checked === String(checked));
  }, 20_000, `${what}: the file rows under ${folder} in ${section} are not all ${checked ? 'checked' : 'unchecked'}`);

/**
 * How long after a click the rendered tree disagrees with itself: the folder row already shows
 * the new state while a file row under it, in the same section, still shows the old one. Logged,
 * and asserted below 300 ms by the cases; it is the window a slow `git status` (a large repository) stretches.
 *
 * Recorded in the page: a MutationObserver installed before `click` notes each redraw's shape, so
 * no redraw is missed between two WebDriver reads, which enter the page's frame each time and are slower than
 * the page. A folder already gone before the click, or no redraw at all, is a failure, not a 0.
 */
async function staleWindow(section, folder, checked, click) {
  await inPage(`
    const tree = document.querySelector(arguments[2]);
    const shape = () => {
      const all = [...tree.querySelectorAll('.row')];
      const start = all.findIndex((row) => row.getAttribute('aria-level') === '1' && row.querySelector('.label')?.textContent.startsWith(arguments[0]));
      let at = -1;
      for (let i = start + 1; start >= 0 && i < all.length && all[i].getAttribute('aria-level') !== '1'; i++) {
        if (all[i].querySelector('.label')?.textContent === arguments[1]) { at = i; break; }
      }
      if (at < 0) return { shape: 'moved' };
      const level = Number(all[at].getAttribute('aria-level'));
      const files = [];
      for (const row of all.slice(at + 1)) {
        if (Number(row.getAttribute('aria-level')) <= level) break;
        if (!row.hasAttribute('aria-expanded')) files.push(row.getAttribute('aria-checked'));
      }
      const own = all[at].getAttribute('aria-checked');
      return { shape: own + '/' + files.map((each) => (each === 'true' ? 1 : 0)).join(''), own, stale: files.some((each) => each !== own) };
    };
    window.__ijDraws = [{ at: performance.now(), ...shape() }];
    window.__ijObserver?.disconnect();
    window.__ijObserver = new MutationObserver(() => window.__ijDraws.push({ at: performance.now(), ...shape() }));
    window.__ijObserver.observe(tree, { childList: true });`, section, folder, PAGE);
  await click();
  let draws = [];
  await driver().wait(async () => {
    draws = await inPage('return window.__ijDraws;');
    const last = draws.at(-1);
    return last.shape === 'moved' || (last.own === String(checked) && !last.stale);
  }, 10_000).catch(() => undefined);
  await inPage('window.__ijObserver?.disconnect();');
  if (draws[0]?.shape === 'moved') throw new Error(`${folder} was not under ${section} before the click`);
  if (draws.length < 2) throw new Error(`the page did not redraw after clicking ${folder} in ${section}`);
  // The time from each stale draw to the next draw, summed.
  let stale = 0;
  for (let i = 0; i < draws.length - 1; i++) if (draws[i].stale) stale += draws[i + 1].at - draws[i].at;
  stale = Math.round(stale);
  const began = draws[0].at;
  console.log(`      stale window after clicking ${folder} in ${section}: ${stale} ms; drawn: ${draws.map((each) => `${Math.round(each.at - began)}ms ${each.shape}`).join(', ')}`);
  // Once drawn as asked, never drawn as before until it moves: a redraw from the index not yet reread can
  // bring the old box back for a moment (a rescan's scanning event refreshes the model).
  const asked = draws.findIndex((each) => each.own === String(checked));
  const back = asked < 0 ? undefined : draws.slice(asked).find((each) => each.shape !== 'moved' && each.own !== String(checked));
  assert.equal(back, undefined, `the old state came back after the click: ${draws.map((each) => each.shape).join(', ')}`);
  return stale;
}

describe('E2E-CMT-012 — a folder\'s + and − apply to every file under it', function () {
  this.timeout(180_000);
  let start;
  const ATTRIBUTES = join(REPO, '.git', 'info', 'attributes');
  /** What `.git/info/attributes` held before the slow cases appended to it; null when absent. */
  let attributes = null;
  /** While this file exists, the gated clean filter of the never-opened case holds `git add`. */
  const HOLD = join(REPO, '.git', 'slowclean.hold');

  /** A clean filter that sleeps 0.5 s per file, on `folder/**`: a large repository's slow `git add`. */
  const slowGit = (folder, patterns = [`${folder}/**`]) => {
    if (attributes === null && existsSync(ATTRIBUTES)) attributes = readFileSync(ATTRIBUTES, 'utf8');
    git('config', 'filter.slowclean.clean', 'sleep 0.5; cat');
    mkdirSync(join(REPO, '.git', 'info'), { recursive: true });
    for (const pattern of patterns) appendFileSync(ATTRIBUTES, `${pattern} filter=slowclean\n`);
  };

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 'fold', 'deep'), { recursive: true });
    for (const file of FILES) writeFileSync(join(REPO, file), 'base\n');
    git('add', '--', 'fold');
    git('commit', '-qm', 'fold base');
    for (const file of FILES) writeFileSync(join(REPO, file), 'changed\n');
    assert.deepEqual(status('fold'), FILES.map((file) => ` M ${file}`), 'the fixture: three unstaged files');
    await (await new ActivityBar().getViewControl('Commit')).openView();
  });

  after(async () => {
    // A slow `git add` a failed case left running still holds the index: wait it out first.
    await driver().wait(() => !existsSync(join(REPO, '.git', 'index.lock')), 20_000, 'git to release the index').catch(() => undefined);
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'fold'), { recursive: true, force: true });
    rmSync(join(REPO, 'fresh'), { recursive: true, force: true });
    rmSync(join(REPO, 'bulk'), { recursive: true, force: true });
    rmSync(join(REPO, 'comp'), { recursive: true, force: true });
    rmSync(join(REPO, 'slow'), { recursive: true, force: true });
    rmSync(join(REPO, 'shut'), { recursive: true, force: true });
    if (attributes === null) rmSync(ATTRIBUTES, { force: true }); else writeFileSync(ATTRIBUTES, attributes);
    try { git('config', '--unset', 'filter.slowclean.clean'); } catch { /* not set */ }
    await closeEditors();
  });

  it('stages every file under a folder on the folder\'s +', async () => {
    // Expanded, as every folder of 100 changes or fewer opens (REQ-CMT-080); the never-opened case is below.
    await driver().wait(async () => (await rowIn('Unstaged', 'fold')) !== undefined, 20_000, 'fold under Unstaged');
    assert.equal((await rowIn('Unstaged', 'fold'))?.expanded, 'true', 'the control: fold opens expanded (REQ-CMT-080)');
    await toggleStaged('Unstaged', 'fold');
    await waitStatus('fold', FILES.map((file) => `M  ${file}`), 'checking fold');
    await renderedUnder('Staged', 'fold', 3, true, 'checking fold');
    assert.equal(await rowIn('Unstaged', 'fold'), undefined, 'nothing of fold is left under Unstaged');
  });

  it('unstages every file under a folder on the folder\'s −', async () => {
    // Expanded this time (renderedUnder opened it): the file rows are on screen when it is clicked.
    const window = await staleWindow('Staged', 'fold', false, () => toggleStaged('Staged', 'fold'));
    assert.ok(window < 300, `the file rows disagreed with their folder for ${window} ms`);
    await waitStatus('fold', FILES.map((file) => ` M ${file}`), 'unchecking fold');
    await renderedUnder('Unstaged', 'fold', 3, false, 'unchecking fold');
    assert.equal(await rowIn('Staged', 'fold'), undefined, 'nothing of fold is left under Staged');
  });

  it('stages the rest when the folder is half staged and its unstaged row\'s + is clicked', async () => {
    git('add', '--', 'fold/a.txt');
    await waitStatus('fold', ['M  fold/a.txt', ' M fold/b.txt', ' M fold/deep/c.txt'], 'the fixture: one of three staged');
    await driver().wait(async () => (await rowIn('Staged', 'fold')) !== undefined, 20_000, 'fold under Staged');
    await toggleStaged('Unstaged', 'fold');
    await waitStatus('fold', FILES.map((file) => `M  ${file}`), 'checking the rest of fold');
    await renderedUnder('Staged', 'fold', 3, true, 'checking the rest of fold');
  });

  it('ends where git is when the folder is clicked twice before the tree has caught up', async () => {
    git('reset', '-q');
    await waitStatus('fold', FILES.map((file) => ` M ${file}`), 'the fixture: three unstaged files');
    await driver().wait(async () => (await rowIn('Unstaged', 'fold')) !== undefined, 20_000, 'fold under Unstaged');
    await toggleStaged('Unstaged', 'fold');
    // The second click lands on whichever fold row is there a moment later.
    await driver().sleep(100);
    const again = (await rowIn('Unstaged', 'fold')) ? 'Unstaged' : 'Staged';
    await toggleStaged(again, 'fold');
    await driver().sleep(3_000);
    const staged = status('fold').filter((line) => line.startsWith('M ')).length;
    assert.ok(staged === 0 || staged === 3, `all or none of fold staged, not ${staged}: ${JSON.stringify(status('fold'))}`);
    if (staged === 3) await renderedUnder('Staged', 'fold', 3, true, 'after two clicks');
    else await renderedUnder('Unstaged', 'fold', 3, false, 'after two clicks');
  });

  it('applies through a compacted folder chain (comp/inner/leaf as one row)', async () => {
    const chain = ['comp/inner/leaf/x.txt', 'comp/inner/leaf/y.txt'];
    mkdirSync(join(REPO, 'comp', 'inner', 'leaf'), { recursive: true });
    for (const file of chain) writeFileSync(join(REPO, file), 'new\n');
    await waitStatus('comp', chain.map((file) => `?? ${file}`), 'the fixture: two untracked files');
    await toggleStaged('Unversioned', 'comp/inner/leaf');
    await waitStatus('comp', chain.map((file) => `A  ${file}`), 'checking comp/inner/leaf');
    await renderedUnder('Staged', 'comp/inner/leaf', 2, true, 'checking comp/inner/leaf');
    await toggleStaged('Staged', 'comp/inner/leaf');
    await waitStatus('comp', chain.map((file) => `?? ${file}`), 'unchecking comp/inner/leaf');
    // Folders open expanded (REQ-CMT-080): a fixture left behind pushes the next case's rows out of the drawn part of the tree.
    rmSync(join(REPO, 'comp'), { recursive: true, force: true });
  });

  it('adds every new file under an unversioned folder, and takes them out again', async () => {
    git('reset', '-q');
    mkdirSync(join(REPO, 'fresh'), { recursive: true });
    for (const file of NEW_FILES) writeFileSync(join(REPO, file), 'new\n');
    await waitStatus('fresh', NEW_FILES.map((file) => `?? ${file}`), 'the fixture: two untracked files');
    await toggleStaged('Unversioned', 'fresh');
    await waitStatus('fresh', NEW_FILES.map((file) => `A  ${file}`), 'checking fresh');
    await renderedUnder('Staged', 'fresh', 2, true, 'checking fresh');
    await toggleStaged('Staged', 'fresh');
    await waitStatus('fresh', NEW_FILES.map((file) => `?? ${file}`), 'unchecking fresh');
    await renderedUnder('Unversioned', 'fresh', 2, false, 'unchecking fresh');
    // Folders open expanded (REQ-CMT-080): a fixture left behind pushes the next case's rows out of the drawn part of the tree.
    rmSync(join(REPO, 'fresh'), { recursive: true, force: true });
  });

  it('applies to every one of 150 files under a folder, both ways', async () => {
    // In a large repository a folder of many files takes the
    // batched path (several `git add` runs, or `--pathspec-from-file`).
    const bulk = Array.from({ length: 150 }, (_, index) => `bulk/sub${index % 3}/f${index}.txt`);
    for (const sub of ['sub0', 'sub1', 'sub2']) mkdirSync(join(REPO, 'bulk', sub), { recursive: true });
    for (const file of bulk) writeFileSync(join(REPO, file), 'new\n');
    await waitStatus('bulk', bulk.map((file) => `?? ${file}`), 'the fixture: 150 untracked files');
    await toggleStaged('Unversioned', 'bulk');
    await waitStatus('bulk', bulk.map((file) => `A  ${file}`), 'checking bulk');
    await toggleStaged('Staged', 'bulk');
    await waitStatus('bulk', bulk.map((file) => `?? ${file}`), 'unchecking bulk');
    // Folders open expanded (REQ-CMT-080): a fixture left behind pushes the next case's rows out of the drawn part of the tree.
    rmSync(join(REPO, 'bulk'), { recursive: true, force: true });
  });

  it('draws the files under a folder as the folder says while a slow git works', async () => {
    // A large repository's `git add` takes seconds. A clean filter that sleeps
    // stands in for one: 0.5 s per file, so staging three files takes about 1.5 s.
    const slow = ['slow/p.txt', 'slow/q.txt', 'slow/r.txt'];
    mkdirSync(join(REPO, 'slow'), { recursive: true });
    for (const file of slow) writeFileSync(join(REPO, file), 'new\n');
    slowGit('slow');
    await waitStatus('slow', slow.map((file) => `?? ${file}`), 'the fixture: three untracked files');
    await driver().wait(async () => (await rowIn('Unversioned', 'slow')) !== undefined, 20_000,
      `slow never appeared under Unversioned: ${JSON.stringify(await rows())}`);
    const shown = await filesUnder('Unversioned', 'slow');
    assert.equal(shown.length, 3, `the control: the three file rows are drawn under slow: ${JSON.stringify(await rows())}`);
    const window = await staleWindow('Unversioned', 'slow', true, () => toggleStaged('Unversioned', 'slow'));
    await waitStatus('slow', slow.map((file) => `A  ${file}`), 'checking slow');
    assert.ok(window < 300, `the file rows disagreed with their folder for ${window} ms`);
  });

  it('moves a never-opened folder to Staged while git is held, its files as asked when it is opened', async () => {
    // More than 100 files, so the folder starts folded (REQ-CMT-080); three of them filtered by a clean filter that
    // waits while HOLD exists, so git is still running when the rows are read however slow the machine is
    // (a fixed 1.5 s sleep can finish before the rows are read on a busy machine).
    const files = Array.from({ length: 101 }, (_, i) => `shut/f${String(i).padStart(3, '0')}.txt`);
    mkdirSync(join(REPO, 'shut'), { recursive: true });
    for (const file of files) writeFileSync(join(REPO, file), 'new\n');
    slowGit('shut', files.slice(0, 3));
    git('config', 'filter.slowclean.clean', `while [ -e '${HOLD}' ]; do sleep 0.05; done; cat`);
    await waitStatus('shut', files.map((file) => `?? ${file}`), 'the fixture: three untracked files');
    // The control: shut has never been opened, so with 101 files it is drawn folded. Waited on, not read once: the page
    // can draw shut from a scan that saw 100 files or fewer (open) before the one that sees all 101.
    await driver().wait(async () => (await rowIn('Unversioned', 'shut'))?.expanded === 'false', 20_000,
      'shut under Unversioned, folded (101 files, REQ-CMT-080)');
    writeFileSync(HOLD, '');
    let under, left, stillUntracked;
    try {
      await toggleStaged('Unversioned', 'shut');
      // Opened while git is held: the folder is under Staged, and its rows are drawn checked.
      await driver().wait(async () => (await rowIn('Staged', 'shut')) !== undefined, 20_000, 'shut under Staged while git is held');
      under = await filesUnder('Staged', 'shut');
      left = await rowIn('Unversioned', 'shut');
      stillUntracked = status('shut').every((line) => line.startsWith('??'));
    } finally {
      rmSync(HOLD, { force: true });
    }
    assert.equal(left, undefined, 'shut is no longer under Unversioned');
    assert.ok(stillUntracked, `the control: git had not finished when the rows were read: ${JSON.stringify(status('shut'))}`);
    // The tree draws the rows in view, not all 101.
    assert.ok(under.length > 0 && under.every((row) => row.checked === 'true'), `the opened rows show the click: ${JSON.stringify(under)}`);
    await waitStatus('shut', files.map((file) => `A  ${file}`), 'checking shut');
  });
});

/**
 * Review mode `all`, where staging goes through the
 * review page first. The folder's + is clicked, the page opens; Cancel leaves git and the drawn tree
 * as they were, Continue stages every file and draws it so. What the tree shows while the page
 * is open is logged.
 */
describe('E2E-CMT-012 — a folder\'s + in review mode all', function () {
  this.timeout(180_000);
  const settings = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
  const files = ['rev/s.txt', 'rev/t.txt', 'rev/u.txt'];
  const ctrl = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;
  let original = '';

  const pageOpen = async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label^="Review: "]'))).length > 0;
  const pageGone = () => driver().wait(async () => !(await pageOpen()), 30_000, 'the review page to close');

  before(async () => {
    await ready();
    original = readFileSync(settings, 'utf8');
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(original), 'gongjubao.reviewMode': 'all' }, null, 2));
    await driver().sleep(1_500);
    mkdirSync(join(REPO, 'rev'), { recursive: true });
    for (const file of files) writeFileSync(join(REPO, file), 'new\n');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await waitStatus('rev', files.map((file) => `?? ${file}`), 'the fixture: three untracked files');
    await driver().wait(async () => (await rowIn('Unversioned', 'rev')) !== undefined, 20_000, 'rev under Unversioned');
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    writeFileSync(settings, original);
    try { git('reset', '-q', '--', 'rev'); } catch { /* nothing staged */ }
    rmSync(join(REPO, 'rev'), { recursive: true, force: true });
    await closeEditors();
  });

  it('Cancel on the review page stages nothing, and the rows go back to the index', async () => {
    await filesUnder('Unversioned', 'rev');
    await toggleStaged('Unversioned', 'rev');
    await driver().wait(pageOpen, 30_000, 'the review page to open for the stage');
    const whileOpen = await filesUnder('Unversioned', 'rev');
    console.log(`      while the review page is open: rev ${(await rowIn('Unversioned', 'rev'))?.checked}, files ${whileOpen.map((row) => row.checked).join(',')}; git ${JSON.stringify(status('rev'))}`);
    await switchToWebviewWith('.rv-page');
    await closingKeys(Key.ESCAPE);
    await leaveWebview();
    await pageGone();
    await waitStatus('rev', files.map((file) => `?? ${file}`), 'after Cancel');
    await renderedUnder('Unversioned', 'rev', 3, false, 'after Cancel');
    assert.equal((await rowIn('Unversioned', 'rev'))?.checked, 'false', 'the folder reads unstaged again');
  });

  it('Continue on the review page stages every file, drawn so', async () => {
    await toggleStaged('Unversioned', 'rev');
    await driver().wait(pageOpen, 30_000, 'the review page to open for the stage');
    await switchToWebviewWith('.rv-page');
    await closingKeys(ctrl, Key.ENTER);
    await leaveWebview();
    await pageGone();
    await waitStatus('rev', files.map((file) => `A  ${file}`), 'after Continue');
    await renderedUnder('Staged', 'rev', 3, true, 'after Continue');
  });
});
