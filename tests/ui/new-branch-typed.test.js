/**
 * E2E-BRN-012 — New Branch: what is typed is the name, and the prefixes are suggestions.
 *
 * @covers REQ-BRN-012, REQ-BRN-014
 *
 * With two branches sharing a prefix, New Branch opened a prefix pick before the name box. A name
 * typed into it was a filter that matched no item, and Enter closed it without a word. Typed
 * with real keys here, Enter at once, as a user does: the name goes on to the options step, and
 * Enter there creates it. `fix` is typed while `bugfix/` is offered, which contains it: the typed
 * name must win. A prefix is still a suggestion: arrowed to and picked, it goes in front of the name.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const { InputBox, VSBrowser, Key } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, type, dismissModals } = require('./support/chrome');

const driver = () => VSBrowser.instance.driver;
const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const current = () => git('branch', '--show-current').trim();
const exists = (name) => git('branch', '--list', name).trim() !== '';
const SHARED = ['bugfix/e2e-a', 'bugfix/e2e-b', 'feature/e2e-a', 'feature/e2e-b'];
const CREATED = ['typed-name', 'fix', 'feature/e2e-typed', 'e2e-my-branch_-x', 'e2e-trail'];

/** The open quick input's title, or null while none is open. */
const title = () => driver().executeScript(`
  const widget = document.querySelector('.quick-input-widget');
  return widget && widget.offsetParent !== null ? widget.querySelector('.quick-input-title')?.textContent ?? '' : null;`);

/** What the open quick input shows, for a failure message: its title, its text and its rows. */
const quickInput = () => driver().executeScript(`
  const widget = document.querySelector('.quick-input-widget');
  if (!widget || widget.offsetParent === null) return null;
  return { title: widget.querySelector('.quick-input-title')?.textContent, value: widget.querySelector('.quick-input-box input')?.value,
    rows: [...widget.querySelectorAll('.quick-input-list .monaco-list-row')].map((row) => (row.classList.contains('focused') ? '*' : '') + row.getAttribute('aria-label')) };`);

describe('E2E-BRN-012 — New Branch: typing is the name, the prefixes are suggestions', function () {
  this.timeout(180_000);
  let home;

  before(async () => {
    await ready();
    home = current();
    for (const name of SHARED) git('branch', name);
  });

  after(async () => {
    await dismissModals('after E2E-BRN-012');
    git('checkout', '-q', home);
    for (const name of [...SHARED, ...CREATED]) if (exists(name)) git('branch', '-D', name);
  });

  /** New Branch from the palette, `keys` typed into its first box (`{ shows }`: wait for the box to hold that), then Enter on the options step. */
  async function create(keys, name) {
    git('checkout', '-q', home);
    // A case that failed can leave its box open, and the palette's keys would be typed into it.
    if (await quickInput()) await type(Key.ESCAPE);
    await runCommandByKeyboard('GongJuBao: New Branch…');
    await InputBox.create(20_000);
    for (const key of keys) {
      // A picked prefix is put in the box by the extension, a round trip away; keys typed before it
      // is there are lost (`feature/yped`), so the case waits for it as a user sees it.
      if (typeof key === 'object') {
        await driver().wait(async () => (await quickInput())?.value === key.shows, 20_000)
          .catch(async () => assert.fail(`the box never showed ${key.shows}: ${JSON.stringify(await quickInput())}`));
      } else await type(key);
    }
    // The options step is titled with the name; on the old prefix pick it never came.
    await driver().wait(async () => String(await title()).includes(`New Branch ${name}`), 20_000)
      .catch(async () => assert.fail(`the options step for ${name} did not open: ${JSON.stringify(await quickInput())}`));
    await type(Key.ENTER);
    await driver().wait(() => current() === name, 20_000, `${name} was not created and checked out (on ${current()})`);
  }

  it('creates the typed name with Enter at once, though prefixes are offered', async () => {
    await create(['typed-name', Key.ENTER], 'typed-name');
  });

  it('creates the typed name when an offered prefix contains it (`fix`, beside `bugfix/`)', async () => {
    // Several rounds: with rows rebuilt on every key, an Enter right after `fix` reached a list
    // without the typed name and took `bugfix/` (1 of 2 runs, before the rows stayed fixed).
    for (let round = 0; round < 4; round += 1) {
      await create(['fix', Key.ENTER], 'fix');
      git('checkout', '-q', home);
      git('branch', '-D', 'fix');
    }
  });

  it('starts the name from a prefix arrowed to and picked, the control that prefixes are still offered', async () => {
    // The rows: the typed name, `bugfix/`, `feature/`.
    await create(['e2e-typed', Key.DOWN, Key.DOWN, Key.ENTER, { shows: 'feature/e2e-typed' }, Key.ENTER], 'feature/e2e-typed');
  });

  // E2E-BRN-014: the box rewrites what git refuses as it is typed, at the driver's full speed.
  it('E2E-BRN-014: rewrites a space to - and other refused characters to _ in the box as they are typed', async () => {
    await create(['e2e-my branch: x', { shows: 'e2e-my-branch_-x' }, Key.ENTER], 'e2e-my-branch_-x');
  });

  it('E2E-BRN-014: leaves a trailing . in the box while typing and drops it on Enter', async () => {
    await create(['e2e-trail.', { shows: 'e2e-trail.' }, Key.ENTER], 'e2e-trail');
  });
});
