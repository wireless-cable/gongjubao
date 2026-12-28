/**
 * E2E-BRN-021 — the local-changes dialog shows its commands, Smart first, and Show Files.
 *
 * @covers REQ-BRN-021
 *
 * Switching to a branch that local changes stand in the
 * way of shows a modal with the exact commands Smart Checkout runs, Smart first and focused, and a
 * **Show Files (N)…** button. That button opens the switch page (REQ-BRN-025,
 * E2E-BRN-025, which took over this suite's file-list cases). Shots in three themes,
 * in `.vscode-test/screenshots/` (not committed).
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { InputBox, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, hidePanel, runCommandByKeyboard, type } = require('./support/chrome');
const { themedScreenshots } = require('./support/blame-columns');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const driver = () => VSBrowser.instance.driver;
const FILES = Array.from({ length: 12 }, (_, i) => `sw/file-${String(i + 1).padStart(2, '0')}.txt`);

/** The modal's message, its buttons as drawn, the default one, and which one has focus; null while none is up. */
const MODAL = `
  const box = document.querySelector('.monaco-dialog-box');
  if (!box) return null;
  const buttons = [...box.querySelectorAll('.monaco-button')];
  return {
    message: box.querySelector('.dialog-message-text')?.textContent ?? '',
    detail: box.querySelector('.dialog-message-detail')?.textContent ?? '',
    buttons: buttons.map((each) => each.textContent.trim()),
    // The default button is the one not drawn as secondary; on Linux VS Code puts it last, on the right.
    primary: buttons.filter((each) => !each.classList.contains('secondary')).map((each) => each.textContent.trim()),
    focused: buttons.find((each) => each === document.activeElement || each.contains(document.activeElement))?.textContent.trim() ?? null,
  };`;
const modal = () => driver().executeScript(MODAL);
// The box is drawn before its text: wait for the message too (an empty one was read once, under load).
const waitModal = (what) => driver().wait(async () => { const shown = await modal(); return shown?.message ? shown : false; }, 20_000, what);
/** The open quick input's title and its rows' labels; null while it is hidden. */
const QUICK = `
  const widget = document.querySelector('.quick-input-widget');
  if (!widget || widget.style.display === 'none' || widget.offsetParent === null) return null;
  return {
    title: widget.querySelector('.quick-input-title')?.textContent ?? '',
    rows: [...widget.querySelectorAll('.quick-input-list .monaco-list-row')].map((row) =>
      [row.querySelector('.label-name')?.textContent ?? '', row.querySelector('.label-description')?.textContent ?? ''].join(' ').trim()),
  };`;
const quick = () => driver().executeScript(QUICK);

describe('E2E-BRN-021 — the local-changes dialog: its commands, Smart first, and Show Files', function () {
  this.timeout(240_000);
  let start;
  let home;

  before(async () => {
    await ready();
    // The Branches view would ask in place of the dialog (REQ-NTF-021).
    await hidePanel();
    start = git('rev-parse', 'HEAD').trim();
    home = git('branch', '--show-current').trim();
    mkdirSync(join(REPO, 'sw'), { recursive: true });
    for (const file of FILES) writeFileSync(join(REPO, file), 'base\n');
    git('add', '--', 'sw');
    git('commit', '-qm', 'sw base');
    git('branch', 'sw-other');
    git('checkout', '-q', 'sw-other');
    for (const file of FILES) writeFileSync(join(REPO, file), `theirs: ${file}\n`);
    git('commit', '-qam', 'sw theirs');
    git('checkout', '-q', home);
    for (const file of FILES) writeFileSync(join(REPO, file), `mine: ${file}\n`);
  });

  after(async () => {
    await dismissModals('after E2E-BRN-021');
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    await closeEditors();
    git('checkout', '-q', '--force', home);
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq', '--', 'sw');
    git('branch', '-D', 'sw-other');
  });

  it('shows the commands Smart runs, with Smart first and focused, and Show Files (12)…', async () => {
    await runCommandByKeyboard('GongJuBao: Switch Branch');
    await InputBox.create(20_000);
    await type('sw-other');
    await driver().wait(async () => ((await quick())?.rows ?? []).some((row) => row.startsWith('sw-other')), 10_000, 'sw-other is not offered');
    await type(Key.ENTER);
    const shown = await waitModal('no local-changes dialog after switching to sw-other');
    // The message is one sentence; the files and the commands are the detail.
    assert.equal(shown.message, 'Your local changes to 12 files would be overwritten by checkout.', JSON.stringify(shown));
    for (const n of ['01', '02', '03', '04', '05']) assert.match(shown.detail, new RegExp(`sw/file-${n}\\.txt`));
    assert.doesNotMatch(shown.detail, /sw\/file-06\.txt/, 'five files, then the count');
    assert.match(shown.detail, /…and 7 more \(Show Files\)/);
    assert.match(shown.detail, /Smart Checkout stashes them, switches, and restores them:/);
    assert.match(shown.detail, /\$ git stash push --include-untracked -m /);
    assert.match(shown.detail, /\$ git switch --no-overwrite-ignore --end-of-options sw-other/);
    assert.match(shown.detail, /\$ git stash pop --index --end-of-options <that stash>/);
    assert.doesNotMatch(shown.message + shown.detail, /Git Checkout Problem/);
    assert.deepEqual(shown.primary, ['Smart Checkout'], `Smart is the default button: ${JSON.stringify(shown)}`);
    assert.equal(shown.focused, 'Smart Checkout', `Smart has focus: ${JSON.stringify(shown)}`);
    assert.ok(shown.buttons.includes('Force Checkout'), JSON.stringify(shown.buttons));
    assert.ok(shown.buttons.includes('Show Files (12)…'), JSON.stringify(shown.buttons));
    await themedScreenshots(driver(), 'brn021-dialog');
  });

  it('dismissing it changes nothing', async () => {
    await driver().actions().sendKeys(Key.ESCAPE).perform();
    await driver().wait(async () => (await modal()) === null, 10_000, 'the dialog stayed up');
    assert.equal(git('branch', '--show-current').trim(), home, 'nothing was switched');
    assert.equal(git('show', ':sw/file-01.txt'), 'base\n');
    assert.match(git('status', '--porcelain', '--', 'sw'), / M sw\/file-01\.txt/, 'the local change is where it was');
  });
});
