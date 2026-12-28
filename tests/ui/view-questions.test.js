/**
 * E2E-NTF-022 — the other questions over the Changes view and its Stashes tab, by their keys, in a real window.
 *
 * @covers REQ-NTF-021, REQ-SHV-005, REQ-CNF-036, REQ-CMT-053, REQ-CMT-081
 *
 * For each form of the question: where the focus is at the start, where the keys take it, what Escape, a key and one
 * real click do, read from git. With `E2E_SHOTS` naming a folder, screenshots per theme go there.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, leaveWebview, runCommandByKeyboard, skipBecause, type } = require('./support/chrome');
const { rows, inPage, pickFromMenu, PAGE } = require('./support/changes-tree');
const { press, read, asked, closed, walk, act, inWindow, others, shoot, inThemes } = require('./support/question');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args], {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const drawn = (...labels) => driver().wait(async () => {
  const now = await rows().catch(() => []);
  return labels.every((label) => now.some((row) => row.label === label));
}, 30_000, `the rows ${labels}`);
const drawnPage = () => driver().wait(() => inPage(`return document.querySelector('.tabs')?.hidden === false;`).catch(() => false), 30_000, 'the page');
const openTab = (name) => inPage(`document.querySelector('.tab[data-tab="' + arguments[0] + '"]').click();`, name);
const clickOn = async (selector) => driver().actions().move({ ...await inWindow(selector), duration: 0 }).press().release().perform();
/** The host's message, given to the page by the test: the forms that no command of this view has. */
const send = (message) => inPage(`window.dispatchEvent(new MessageEvent('message', { data: arguments[0] }));`, message);
const option = (text, label = '', hint = '') => ({ label, hint, text: { off: text, on: text }, files: [] });
const WHICH = {
  type: 'question', id: 'which', question: {
    title: 'Which feature/login?', lead: 'Your branch and origin/feature/login are at different commits.',
    options: [option('', 'Your branch, as it is', 'Nothing changes in it.'), option('', 'Reset it to the remote', 'Commits only it has are lost.')],
    cancel: 'Cancel', confirm: 'Check Out', safe: true, sign: 'question',
  },
};
const INFORMS = { type: 'question', id: 'informs', question: { title: 'This worktree was not deleted', lead: '', options: [option('It holds a repository whose work would be lost with it.')], cancel: 'OK', sign: 'info' } };

describe('E2E-NTF-022 — the other questions over the Changes view', function () {
  this.timeout(240_000);
  let start;
  const stashes = () => git('stash', 'list', '--format=%gs').trim().split('\n').filter(Boolean).map((line) => line.replace(/^On \w+: /, ''));
  const stash = (...names) => {
    for (const name of names) {
      writeFileSync(join(REPO, 'README.md'), `${name}\n`);
      git('stash', 'push', '-q', '-m', name);
    }
  };

  /** A cherry-pick that stopped at a conflict in one.txt. */
  const conflict = () => {
    const commit = (content) => { writeFileSync(join(REPO, 'one.txt'), content); git('add', '--', 'one.txt'); git('commit', '-q', '--no-gpg-sign', '-m', content.trim()); };
    commit('base\n');
    git('checkout', '-q', '-B', 'incoming');
    commit('theirs\n');
    git('checkout', '-q', 'main');
    commit('ours\n');
    assert.throws(() => git('cherry-pick', 'incoming'));
  };
  const noConflict = () => {
    try { git('cherry-pick', '--abort'); } catch { /* It ended in the test. */ }
    git('checkout', '-q', '--force', 'main');
    git('branch', '-D', 'incoming');
  };

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await drawnPage();
    await others(false);
  });
  afterEach(async () => {
    await leaveWebview();
    if (await read().catch(() => null)) {
      await press(Key.ESCAPE);
      await closed();
    }
  });
  after(async () => {
    await leaveWebview();
    await dismissModals('after E2E-NTF-022');
    await openTab('changes').catch(() => undefined);
    await others(true);
    git('stash', 'clear');
    git('reset', '-q', '--hard', start);
    await closeEditors();
  });

  describe('of the Stashes tab', () => {
    before(async () => {
      stash('Dark theme colours', 'Half of the parser rewrite', 'Login form checks');
      await driver().wait(() => inPage(`return !document.querySelector('.tab[data-tab="stashes"] .badge').hidden;`), 30_000, 'the count of the stashes');
      await openTab('stashes');
      await drawn('Login form checks');
    });

    it('asks before Drop Stash with the focus on Cancel; Escape and Enter keep the stash, Right and Enter drop it', async () => {
      await act('Login form checks', 'gongjubao.dropStash');
      const first = await asked();
      assert.equal(first.title, `Drop Stash ${git('rev-parse', 'stash@{0}').slice(0, 12)}?`);
      assert.equal(first.text, '"Login form checks". Its changes are kept nowhere else.');
      assert.deepEqual([first.buttons, first.ring, first.sign, first.list, first.role], [['Cancel', 'Drop Stash'], 'solid', 'warning', false, 'alertdialog true']);
      assert.deepEqual(await walk(Key.TAB, Key.TAB, Key.ARROW_RIGHT, Key.ARROW_RIGHT, Key.ARROW_LEFT), ['Drop Stash', 'Cancel', 'Drop Stash', 'Drop Stash', 'Cancel']);
      await press(Key.ESCAPE);
      await closed();
      await act('Login form checks', 'gongjubao.dropStash');
      await asked();
      await press(Key.ENTER);
      await closed();
      assert.equal(stashes().length, 3);
      await act('Login form checks', 'gongjubao.dropStash');
      await asked();
      await press(Key.ARROW_RIGHT, Key.ENTER);
      await closed();
      await driver().wait(() => stashes().length === 2, 15_000, 'the stash to go');
      assert.deepEqual(stashes(), ['Half of the parser rewrite', 'Dark theme colours']);
    });

    it('clears the stashes with one real click', async () => {
      await pickFromMenu('Dark theme colours', 'Clear All Stashes…');
      const seen = await asked();
      assert.deepEqual([seen.title, seen.text, seen.buttons], ['Clear All Stashes?', '2 stashes. This cannot be undone.', ['Cancel', 'Clear All Stashes']]);
      await clickOn('.question-confirm');
      await closed();
      await driver().wait(() => stashes().length === 0, 15_000, 'the stashes to go');
    });
  });

  describe('of the Changes tab', () => {
    const unmerged = () => git('ls-files', '-u').trim() !== '';
    before(async () => {
      conflict();
      writeFileSync(join(REPO, 'a.new'), 'a\n');
      await openTab('changes');
      await drawn('one.txt', 'a.new');
    });
    after(() => {
      noConflict();
      rmSync(join(REPO, 'a.new'), { force: true });
    });

    it('Stage on conflict markers: the focus is on Open in Merge View; Right goes to Stage Anyway, which one real click presses', async () => {
      await pickFromMenu('one.txt', 'Stage');
      const seen = await asked('Open in Merge View');
      assert.deepEqual([seen.title, seen.text, seen.buttons, seen.ring], ['Stage it anyway?', 'one.txt still has 1 conflict.', ['Cancel', 'Open in Merge View', 'Stage Anyway'], 'solid']);
      assert.deepEqual(await walk(Key.ARROW_RIGHT, Key.ARROW_RIGHT, Key.TAB, Key.TAB), ['Stage Anyway', 'Stage Anyway', 'Cancel', 'Open in Merge View']);
      await press(Key.ESCAPE);
      await closed();
      assert.ok(unmerged(), 'Escape stages nothing');
      await pickFromMenu('one.txt', 'Stage');
      await asked('Open in Merge View');
      await clickOn('.question button:nth-of-type(3)');
      await closed();
      await driver().wait(() => !unmerged(), 15_000, 'Stage Anyway');
      assert.match(git('show', ':one.txt'), /^<<<<<<< /m);
    });

    it('Delete: Enter keeps the file; Right and Enter delete it', async () => {
      const there = () => existsSync(join(REPO, 'a.new'));
      await act('a.new', 'gongjubao.deleteUntracked');
      const seen = await asked();
      assert.deepEqual([seen.title, seen.buttons.length, seen.buttons[0], seen.list], ["Are you sure you want to delete 'a.new'?", 2, 'Cancel', false]);
      await press(Key.ENTER);
      await closed();
      assert.ok(there());
      await act('a.new', 'gongjubao.deleteUntracked');
      await asked();
      await press(Key.ARROW_RIGHT, Key.ENTER);
      // A window without a trash asks once more.
      await driver().wait(async () => !there() || (await read())?.title.startsWith('Unable'), 15_000, 'the delete');
      if (there()) {
        await asked();
        await press(Key.ARROW_RIGHT, Key.ENTER);
      }
      await driver().wait(() => !there(), 15_000, 'a.new to go');
    });

    it('Abort of the operation row: Escape goes on with it; Right and Enter abort', async () => {
      const running = () => existsSync(join(REPO, '.git/CHERRY_PICK_HEAD'));
      const abort = () => inPage(`document.querySelector('.action[data-command="gongjubao.abortOperation"]').click();`);
      await abort();
      const seen = await asked();
      assert.deepEqual([seen.title, seen.buttons], ['Abort Cherry-Pick?', ['Cancel', 'Abort Cherry-Pick']]);
      await press(Key.ESCAPE);
      await closed();
      assert.ok(running());
      await abort();
      await asked();
      await press(Key.ARROW_RIGHT, Key.ENTER);
      await closed();
      await driver().wait(() => !running(), 15_000, 'the abort');
    });

    it('Commit on a detached HEAD: Escape commits nothing; Right and Enter commit', async () => {
      git('checkout', '-q', '--force', '--detach');
      writeFileSync(join(REPO, 'one.txt'), 'detached\n');
      git('add', '--', 'one.txt');
      const head = () => git('rev-parse', 'HEAD').trim();
      const before = head();
      await drawn('one.txt');
      await runCommandByKeyboard('GongJuBao: Open Commit Message');
      await driver().wait(() => driver().executeScript(`return Boolean(document.activeElement?.closest('.editor-instance'));`), 15_000, 'the message editor');
      await type('on no branch');
      await runCommandByKeyboard('GongJuBao: Commit');
      const seen = await asked();
      assert.deepEqual([seen.title, seen.buttons], ['Commit anyway?', ['Cancel', 'Commit']]);
      if (process.env.E2E_SHOTS) await shoot('dark-commit-detached');
      await press(Key.ESCAPE);
      await closed();
      assert.equal(head(), before);
      await runCommandByKeyboard('GongJuBao: Commit');
      await asked();
      await press(Key.ARROW_RIGHT, Key.ENTER);
      await driver().wait(() => head() !== before, 15_000, 'the commit');
    });
  });

  describe('of the forms that another view has', () => {
    it('has the focus on the button that loses nothing, and comes back to it from the choices', async () => {
      await inPage(`document.querySelector('${PAGE}').focus();`);
      await send(WHICH);
      const seen = await asked('Check Out');
      assert.deepEqual([seen.buttons, seen.sign, seen.ticked, seen.ring], [['Cancel', 'Check Out'], 'question', [true, false], 'solid']);
      assert.deepEqual(await walk(Key.ARROW_UP, Key.ARROW_DOWN, Key.ARROW_LEFT, Key.TAB, Key.TAB), ['Reset it to the remote', 'Check Out', 'Cancel', 'Check Out', 'Reset it to the remote']);
    });

    it('only informs with one button, which Enter presses at once', async () => {
      await send(INFORMS);
      const seen = await asked('OK');
      assert.deepEqual([seen.buttons, seen.sign], [['OK'], 'info']);
      assert.deepEqual(await walk(Key.TAB, Key.ARROW_RIGHT), ['OK', 'OK']);
      await press(Key.ENTER);
      await closed();
    });

    it('a key that is held down presses no button that acts, but cancels', async () => {
      await send(WHICH);
      await asked('Check Out');
      /** Whether the page leaves this repeat of a key to the button with the focus. */
      const repeats = (key) => inPage(`return document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: arguments[0], repeat: arguments[1], bubbles: true, cancelable: true }));`, key, true);
      assert.deepEqual([await repeats('Enter'), await repeats(' ')], [false, false], 'on Check Out');
      assert.deepEqual(await walk(Key.ARROW_LEFT), ['Cancel']);
      assert.equal(await repeats('Enter'), true, 'on Cancel');
    });

    it('takes the next question that comes right after the end of the one before', async () => {
      await send(INFORMS);
      await asked('OK');
      await inPage(`for (const data of arguments[0]) window.dispatchEvent(new MessageEvent('message', { data }));`, [{ type: 'question-end', id: 'informs' }, WHICH]);
      const seen = await asked('Check Out');
      assert.equal(seen.title, 'Which feature/login?');
      await send({ type: 'question-end', id: 'which' });
      await closed();
    });

    it('goes when the host closes it, and only then', async () => {
      await send(INFORMS);
      await asked('OK');
      await send({ type: 'question-end', id: 'which' });
      assert.ok(await read(), 'the end of another question');
      await send({ type: 'question-end', id: 'informs' });
      await closed();
    });
  });

  // Of its own, so it comes after the others: mocha runs the cases of a group before its inner groups.
  describe('in each theme', () => {
    it('is drawn in each theme (when E2E_SHOTS names a folder)', async function () {
      if (!process.env.E2E_SHOTS) skipBecause(this, 'screenshots off: E2E_SHOTS not set');
      mkdirSync(process.env.E2E_SHOTS, { recursive: true });
      stash('Dark theme colours', 'Login form checks');
      conflict();
      writeFileSync(join(REPO, 'one.txt'), `${readFileSync(join(REPO, 'one.txt'), 'utf8')}by hand\n`);
      writeFileSync(join(REPO, 'a.new'), 'a\n');
      await driver().wait(() => inPage(`return !document.querySelector('.tab[data-tab="stashes"] .badge').hidden;`), 30_000, 'the count of the stashes');
      const shot = async (name, at) => {
        const { size, inView } = await asked(at);
        console.log(`      ${name}: ${JSON.stringify({ size, inView })}`);
        await shoot(name);
        await press(Key.ESCAPE);
        await closed();
      };
      await inThemes(async (theme) => {
        await openTab('stashes');
        await drawn('Login form checks');
        await act('Login form checks', 'gongjubao.dropStash');
        await shot(`${theme}-drop-stash`);
        await pickFromMenu('Login form checks', 'Clear All Stashes…');
        await shot(`${theme}-clear-stashes`);
        await openTab('changes');
        await drawn('one.txt', 'a.new');
        await pickFromMenu('one.txt', 'Stage');
        await shot(`${theme}-stage-markers`, 'Open in Merge View');
        await act('one.txt', 'gongjubao.acceptTheirs');
        await shot(`${theme}-accept`);
        await act('a.new', 'gongjubao.deleteUntracked');
        await shot(`${theme}-delete`);
        await inPage(`document.querySelector('.action[data-command="gongjubao.abortOperation"]').click();`);
        await shot(`${theme}-abort`);
        await send(WHICH);
        await shot(`${theme}-neutral`, 'Check Out');
        await send(INFORMS);
        await shot(`${theme}-informs`, 'OK');
      });
      noConflict();
      rmSync(join(REPO, 'a.new'), { force: true });
    });
  });
});
