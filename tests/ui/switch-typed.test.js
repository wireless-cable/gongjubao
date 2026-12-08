/**
 * E2E-TW-017 — Switch Branch: an existing name typed and Enter pressed at once switches to that branch.
 *
 * @covers REQ-TW-017
 *
 * Without the fix, Enter right after the last key of E2E-BRN-022 switched to `main` in 3 of 6 runs
 * while the picker showed only the typed branch, active. The picker's items are rebuilt on every key
 * (the create entry comes and goes), so the case types a name whose prefixes are all new names and
 * presses Enter with no pause, several times, from a branch that is neither `main` nor the target.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const { InputBox, VSBrowser, Key } = require('vscode-extension-tester');
const { ready, openGitPanel, runCommandByKeyboard, type, dismissModals } = require('./support/chrome');

const driver = () => VSBrowser.instance.driver;
const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const current = () => git('branch', '--show-current').trim();
const ROUNDS = 6;

describe('E2E-TW-017 — Switch Branch: a typed existing name and an immediate Enter switch to that branch', function () {
  this.timeout(60_000 + ROUNDS * 30_000);
  let home;

  before(async () => {
    await ready();
    home = current();
    git('branch', 'typed-switch');
    git('branch', 'pick-home');
  });

  after(async () => {
    await dismissModals('after E2E-TW-017');
    git('checkout', '-q', home);
    git('branch', '-D', 'typed-switch', 'pick-home');
    try { git('branch', '-D', 'typed-new'); } catch { /* the create case failed before creating it */ }
  });

  it(`lands on the typed branch in ${ROUNDS} of ${ROUNDS} rounds`, async () => {
    await openGitPanel();
    const landed = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      git('checkout', '-q', 'pick-home');
      await runCommandByKeyboard('GongJuBao: Switch Branch');
      await InputBox.create(20_000);
      await type('typed-switch');
      await type(Key.ENTER);
      await driver().wait(() => current() !== 'pick-home', 20_000, `round ${round + 1}: no switch happened`);
      landed.push(current());
    }
    assert.deepEqual(landed, Array(ROUNDS).fill('typed-switch'));
  });

  it('creates and switches to a typed new name with an immediate Enter (the create entry is last now)', async () => {
    git('checkout', '-q', 'pick-home');
    await runCommandByKeyboard('GongJuBao: Switch Branch');
    await InputBox.create(20_000);
    await type('typed-new');
    await type(Key.ENTER);
    await driver().wait(() => current() !== 'pick-home', 20_000, 'no switch happened');
    assert.equal(current(), 'typed-new');
  });
});
