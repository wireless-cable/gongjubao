/**
 * E2E-NTF-023 — the questions over the Branches and Worktrees views and over the two branch pages, by their keys, in a
 * real window.
 *
 * @covers REQ-NTF-021, REQ-BRN-020, REQ-BRN-030, REQ-BRN-062
 *
 * For each form of the question: where the focus is at the start, where the keys take it, what Escape, a key and one
 * real click do, read from git and the disk. With `E2E_SHOTS` naming a folder, screenshots per theme go there.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { InputBox, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, leaveWebview, openGitPanel, runCommandByKeyboard, skipBecause, switchToWebviewWith, type } = require('./support/chrome');
const { pickFromMenu } = require('./support/changes-tree');
const { treePage } = require('./support/tree-page');
const { over, press, pressWith, ctrl, read, asked, closed, walk, inWindow, shoot, inThemes } = require('./support/question');

const REPO = resolve('tests/workspaces/scratch');
const TIMEOUT = 30_000;
const gitIn = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t.invalid', '-c', 'protocol.file.allow=always', ...args], {
  cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const git = (...args) => gitIn(REPO, ...args);
const driver = () => VSBrowser.instance.driver;
/** Runs `script` inside a worktree page of the editor. */
async function inEditor(script, ...args) {
  await switchToWebviewWith('.wt-page');
  try {
    return await driver().executeScript(script, ...args);
  } finally {
    await leaveWebview();
  }
}
const branches = treePage('branches');
const worktrees = treePage('worktrees');
const tip = (ref) => git('for-each-ref', '--format=%(objectname)', ref).trim();
const commit = (subject, parent = 'main') => git('commit-tree', '--no-gpg-sign', '-p', parent, '-m', subject, `${parent}^{tree}`).trim();
const clickOn = async (selector) => driver().actions().move({ ...await inWindow(selector), duration: 0 }).press().release().perform();

describe('E2E-NTF-023 — the questions over the Branches and Worktrees views', function () {
  this.timeout(240_000);
  let away;
  let exclude;
  /** The panel over the whole window, so that a question has room for its list, or as it was. */
  const tall = async (on) => {
    await leaveWebview();
    const height = () => driver().executeScript(`return document.querySelector('.part.panel').getBoundingClientRect().height > innerHeight * 0.7;`);
    if ((await height()) !== on) await runCommandByKeyboard('View: Toggle Maximized Panel');
    await driver().wait(async () => (await height()) === on, 10_000, 'the height of the panel');
  };
  const wt = () => join(away, 'e2e-ask-wt');
  const held = () => join(away, 'e2e-ask-held');

  const drawn = (page, label, there = true) => driver().wait(async () => (await page.rows().catch(() => [])).some((row) => row.label === label) === there, TIMEOUT, `the row ${label}`);
  const pick = async (page, label, entry) => {
    over(page);
    await drawn(page, label);
    await pickFromMenu(label, entry, page.PAGE);
  };
  /** Checkout Tag or Revision, which the Command Palette starts while the Branches view shows. */
  const checkOut = async (ref) => {
    await runCommandByKeyboard('GongJuBao: Checkout Tag or Revision…');
    await InputBox.create(TIMEOUT);
    await type(ref);
    await type(Key.ENTER);
    over(branches);
  };
  const make = () => {
    if (!tip('refs/heads/e2e-ask-own')) git('branch', 'e2e-ask-own', commit('Read the header first', commit('Document the parser')));
    if (!tip('refs/heads/e2e-ask-both')) git('branch', '--no-track', 'e2e-ask-both', commit('here'));
    if (!existsSync(wt())) {
      git('worktree', 'add', '-q', ...(tip('refs/heads/e2e-ask-wt') ? [wt(), 'e2e-ask-wt'] : ['-b', 'e2e-ask-wt', wt()]));
      for (const folder of ['asked', 'kept']) {
        mkdirSync(join(wt(), folder), { recursive: true });
        writeFileSync(join(wt(), folder, 'a.txt'), 'a\n');
      }
      gitIn(wt(), 'add', '--', 'asked', 'kept');
      if (gitIn(wt(), 'status', '--porcelain').trim()) gitIn(wt(), 'commit', '-q', '--no-gpg-sign', '-m', 'two folders');
    }
    writeFileSync(join(wt(), 'cache.e2eignored'), 'cache\n');
    if (!existsSync(held())) {
      git('worktree', 'add', '-q', '--detach', held());
      // A worktree of another repository, with a change.
      const source = join(away, 'source');
      if (!existsSync(source)) {
        gitIn(away, 'init', '-q', '-b', 'main', 'source');
        gitIn(source, 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'one');
      }
      gitIn(source, 'worktree', 'add', '-q', '--detach', join(held(), 'vendor'));
      writeFileSync(join(held(), 'vendor', 'new.txt'), 'new\n');
    }
  };

  before(async () => {
    away = realpathSync(mkdtempSync(join(tmpdir(), 'e2e-ntf-023-')));
    exclude = readFileSync(join(REPO, '.git/info/exclude'), 'utf8');
    writeFileSync(join(REPO, '.git/info/exclude'), '*.e2eignored\nvendor/\n');
    git('push', '-q', 'origin', `${commit('there')}:refs/heads/e2e-ask-both`);
    git('fetch', '-q', 'origin');
    make();
    await ready();
    await openGitPanel();
    await tall(true);
  });
  afterEach(async () => {
    await leaveWebview();
    if (await read().catch(() => null)) {
      await press(Key.ESCAPE);
      await closed();
    }
  });
  after(async () => {
    over();
    await dismissModals('after E2E-NTF-023');
    await tall(false);
    await closeEditors();
    git('checkout', '-q', '--force', 'main');
    for (const path of [wt(), held()]) try { git('worktree', 'remove', '--force', path); } catch { /* deleted by the test */ }
    rmSync(away, { recursive: true, force: true });
    git('worktree', 'prune');
    for (const name of ['e2e-ask-own', 'e2e-ask-both', 'e2e-ask-wt']) if (tip(`refs/heads/${name}`)) git('branch', '-q', '-D', name);
    git('push', '-q', 'origin', '--delete', 'e2e-ask-both');
    // Put back, not deleted: a later suite reads the file that `git init` made.
    writeFileSync(join(REPO, '.git/info/exclude'), exclude);
  });

  it('Delete Branch on an unmerged one: the focus is on Cancel; Escape keeps it, the arrows and Enter delete it', async () => {
    await pick(branches, 'e2e-ask-own', 'Delete Branch');
    const seen = await asked();
    assert.equal(seen.title, 'Delete e2e-ask-own?');
    assert.deepEqual(seen.files.map((line) => line.replace(/^\S+\s+/, '')), ['Read the header first', 'Document the parser']);
    assert.deepEqual([seen.buttons, seen.ring, seen.sign, seen.list], [['Cancel', 'Delete Anyway', 'View Commits'], 'solid', 'warning', true]);
    assert.deepEqual(await walk(Key.ARROW_RIGHT, Key.ARROW_RIGHT, Key.TAB, Key.TAB), ['Delete Anyway', 'View Commits', 'Cancel', 'Delete Anyway']);
    await press(Key.ESCAPE);
    await closed();
    assert.notEqual(tip('refs/heads/e2e-ask-own'), '');
    await pick(branches, 'e2e-ask-own', 'Delete Branch');
    await asked();
    await press(Key.ARROW_RIGHT, Key.ENTER);
    await closed();
    await driver().wait(() => tip('refs/heads/e2e-ask-own') === '', TIMEOUT, 'the branch to go');
  });

  it('Checkout of two branches that diverged: the choices, the focus on Check Out, which one real click presses', async () => {
    const mine = tip('refs/heads/e2e-ask-both');
    await checkOut('origin/e2e-ask-both');
    const seen = await asked('Check Out');
    assert.deepEqual([seen.title, seen.buttons, seen.ticked, seen.sign, seen.ring], ['Which e2e-ask-both?', ['Cancel', 'Check Out'], [true, false], 'question', 'solid']);
    assert.deepEqual(await walk(Key.ARROW_UP, Key.ARROW_UP, Key.TAB, Key.TAB), ['Reset to Remote', 'Check Out Existing', 'Cancel', 'Check Out']);
    await clickOn('.question-confirm');
    await closed();
    await driver().wait(() => git('branch', '--show-current').trim() === 'e2e-ask-both', TIMEOUT, 'the checkout');
    assert.equal(tip('refs/heads/e2e-ask-both'), mine, 'the first choice changes nothing in the branch');
    git('checkout', '-q', 'main');
  });

  it('Checkout of a revision: the focus is on Create a Branch Here; Escape checks out nothing', async () => {
    await checkOut('main~0');
    const seen = await asked('Create a Branch Here');
    assert.deepEqual([seen.title, seen.buttons, seen.sign], ['Check out main~0?', ['Cancel', 'Create a Branch Here', 'Check Out Detached'], 'question']);
    await press(Key.ESCAPE);
    await closed();
    assert.equal(git('branch', '--show-current').trim(), 'main');
  });

  /** The page of Change Sparse Folders, with `asked` left out and Apply pressed. */
  const makeSparse = async () => {
    await pick(worktrees, 'e2e-ask-wt', 'Change Sparse Folders…');
    await tall(false);
    over({ PAGE: '.wt-page', inPage: inEditor });
    await driver().wait(() => inEditor(`return document.querySelector('[role="treeitem"][data-path="asked"]') !== null;`).catch(() => false), TIMEOUT, 'the page');
    await inEditor(`document.querySelector('[role="treeitem"][data-path="asked"]').click();`);
    await driver().wait(() => inEditor(`return document.querySelector('.rv-disc-green').getAttribute('aria-disabled') === null;`), TIMEOUT, 'Apply to be on');
    await inEditor(`document.querySelector('.rv-title').focus();`);
    await pressWith([ctrl], Key.ENTER);
  };

  it('Make Sparse asks over its own page: Escape closes only the question, and one real click on it acts', async () => {
    await makeSparse();
    const seen = await asked();
    assert.deepEqual([seen.title, seen.text, seen.buttons], [`Make ${wt()} a sparse checkout?`, 'Everything outside the checked folders and the top-level files leaves the disk.', ['Cancel', 'Make Sparse']]);
    if (process.env.E2E_SHOTS) {
      mkdirSync(process.env.E2E_SHOTS, { recursive: true });
      await shoot('dark-make-sparse');
    }
    await press(Key.ESCAPE);
    await closed();
    assert.ok(existsSync(join(wt(), 'asked/a.txt')));
    await inEditor(`document.querySelector('.rv-title').focus();`);
    await pressWith([ctrl], Key.ENTER);
    await asked();
    await clickOn('.question-confirm');
    await closed();
    await driver().wait(() => !existsSync(join(wt(), 'asked/a.txt')), TIMEOUT, 'the folder to leave the disk');
    assert.ok(existsSync(join(wt(), 'kept/a.txt')));
    await closeEditors();
    await tall(true);
  });

  it('Delete Worktree: the focus is on Cancel, which Enter presses; one real click deletes it', async () => {
    await pick(worktrees, 'e2e-ask-wt', 'Delete Worktree');
    const seen = await asked();
    assert.deepEqual([seen.title, seen.buttons, seen.files, seen.sign], ['Delete this worktree?', ['Cancel', 'Delete Worktree'], ['cache.e2eignored'], 'warning']);
    assert.ok(seen.text.startsWith(wt()), seen.text);
    await press(Key.ENTER);
    await closed();
    assert.ok(existsSync(wt()));
    await pick(worktrees, 'e2e-ask-wt', 'Delete Worktree');
    await asked();
    await clickOn('.question-confirm');
    await closed();
    await driver().wait(() => !existsSync(wt()), TIMEOUT, 'the worktree to go');
  });

  it('Delete Worktree with work inside only informs, with one button', async () => {
    await pick(worktrees, 'e2e-ask-held', 'Delete Worktree');
    const seen = await asked('OK');
    assert.deepEqual([seen.title, seen.buttons], ['This worktree was not deleted', ['OK']]);
    assert.match(seen.files.join(), /^vendor\/? is a worktree of the repository at .*source.* with 1 change/);
    await press(Key.ENTER);
    await closed();
    assert.ok(existsSync(held()));
  });

  // Of its own, so it comes after the others: mocha runs the cases of a group before its inner groups.
  describe('in each theme', () => {
    it('is drawn in each theme (when E2E_SHOTS names a folder)', async function () {
      if (!process.env.E2E_SHOTS) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
      mkdirSync(process.env.E2E_SHOTS, { recursive: true });
      make();
        const shot = async (name, at) => {
        const { size, inView } = await asked(at);
        console.log(`      ${name}: ${JSON.stringify({ size, inView })}`);
        await shoot(name);
        await press(Key.ESCAPE);
        await closed();
      };
      over(branches);
      await inThemes(async (theme) => {
        await pick(branches, 'e2e-ask-own', 'Delete Branch');
        await shot(`${theme}-delete-branch`);
        await checkOut('origin/e2e-ask-both');
        await shot(`${theme}-diverged`, 'Check Out');
        await pick(worktrees, 'e2e-ask-wt', 'Delete Worktree');
        await shot(`${theme}-delete-worktree`);
        await pick(worktrees, 'e2e-ask-held', 'Delete Worktree');
        await shot(`${theme}-worktree-refused`, 'OK');
        over(branches);
      });
    });
  });
});
