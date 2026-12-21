/**
 * E2E-CMT-110 — Always Take Incoming: the menu entry, the sign on the row, and the entry that removes the mark.
 *
 * @covers REQ-CMT-110
 *
 * In the real window, with the real menu. The shots, in Dark, Light and High Contrast, go to `.vscode-test/screenshots/`.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, rightClickRowContaining, runCommandByKeyboard, switchToWebviewWith, leaveWebview } = require('./support/chrome');
const { inPage, rows, pickFromMenu, menu, PAGE } = require('./support/changes-tree');
const { themedScreenshots } = require('./support/blame-columns');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const TIMEOUT = 20_000;
const LIST = () => resolve(REPO, git('rev-parse', '--git-common-dir').trim(), 'info', 'gongjubao-take-incoming');
/** The rows with the sign: the label, the sign's tooltip, and whether it is inside the row and not drawn over. */
const signs = () => inPage(`
  return [...document.querySelectorAll('${PAGE} .row')].filter((row) => row.querySelector('.incoming-mark')).map((row) => {
    const sign = row.querySelector('.incoming-mark');
    const [box, around] = [sign.getBoundingClientRect(), row.getBoundingClientRect()];
    return { label: row.querySelector('.label').textContent, tooltip: sign.title, inside: box.width > 0 && box.left >= around.left && box.right <= Math.min(around.right, innerWidth),
      name: row.getAttribute('aria-label') ?? '' };
  });`);
const until = async (labels) => {
  let seen;
  await driver().wait(async () => (seen = await signs().catch(() => [])).map((each) => each.label).sort().join() === labels.join(), TIMEOUT, 'the signs')
    .catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(seen)}`); });
  return seen;
};

describe('E2E-CMT-110 — Always Take Incoming on a row', function () {
  this.timeout(240_000);

  before(async () => {
    await ready();
    rmSync(LIST(), { force: true });
    mkdirSync(join(REPO, 'tki', 'gen'), { recursive: true });
    for (const name of ['tki-a.lock', 'tki-b.txt', 'gen/tki-c.txt']) writeFileSync(join(REPO, 'tki', name), 'new\n');
    git('add', '--', 'tki');
    writeFileSync(join(REPO, 'tki', 'tki-b.txt'), 'changed again\n');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rows().catch(() => [])).some((row) => row.label === 'tki-c.txt'), TIMEOUT, 'the changes');
  });
  after(async () => {
    await dismissModals('after E2E-CMT-110');
    rmSync(LIST(), { force: true });
    git('reset', '-q', '--', 'tki');
    rmSync(join(REPO, 'tki'), { recursive: true, force: true });
    await closeEditors();
  });

  it('marks a file and a folder from the menu, shows the sign, and the same place in the menu removes the mark', async () => {
    await until([]);
    await pickFromMenu('tki-a.lock', 'Always Take Incoming');
    const [sign] = await until(['tki-a.lock']);
    assert.ok(sign.inside, JSON.stringify(sign));
    assert.match(sign.tooltip, /^Always Take Incoming: /);
    assert.match(sign.name, /always takes incoming/);
    await pickFromMenu('gen', 'Always Take Incoming');
    await until(['gen', 'tki-a.lock', 'tki-c.txt']);
    assert.equal(readFileSync(LIST(), 'utf8'), 'tki/tki-a.lock\ntki/gen/\n');
    await themedScreenshots(driver(), 'take239-signs');

    await switchToWebviewWith(PAGE);
    await rightClickRowContaining('tki-a.lock', `${PAGE} .row`);
    await leaveWebview();
    const entries = await driver().wait(async () => { const found = await menu(); return found?.length ? found : false; }, TIMEOUT, 'the menu');
    console.log(`      the menu: ${JSON.stringify(entries)}`);
    await themedScreenshots(driver(), 'take239-menu');
    await dismissModals('the menu');

    await pickFromMenu('tki-a.lock', 'Stop Always Taking Incoming');
    await until(['gen', 'tki-c.txt']);
    assert.ok(existsSync(LIST()));
    assert.equal(readFileSync(LIST(), 'utf8'), 'tki/gen/\n');
  });

  it('draws the sign beside the partly staged mark, under the pointer, and the pattern input', async () => {
    await pickFromMenu('tki-b.txt', 'Always Take Incoming');
    await until(['gen', 'tki-b.txt', 'tki-c.txt']);
    const columns = await inPage(`return [...document.querySelectorAll('${PAGE} .row .incoming-mark')].filter((sign) => !sign.closest('.row').classList.contains('partial')).map((sign) => Math.round(sign.getBoundingClientRect().left));`);
    assert.equal(new Set(columns).size, 1, `the folder's sign is in the files' column: ${columns.join()}`);
    await themedScreenshots(driver(), 'take239-partly-staged');
    await switchToWebviewWith(PAGE);
    try {
      const row = (await driver().findElements(By.css(`${PAGE} .row`)));
      for (const each of row) if ((await each.getText()).includes('tki-c.txt')) await driver().actions().move({ origin: each }).perform();
      assert.ok(await driver().executeScript(`return [...document.querySelectorAll('${PAGE} .row:hover')].some((row) => row.textContent.includes('tki-c.txt'));`), 'the pointer is on the marked row');
    } finally {
      await leaveWebview();
    }
    await themedScreenshots(driver(), 'take239-pointer');
    await pickFromMenu('tki-b.txt', 'Always Take Incoming by Pattern…');
    const input = await driver().wait(() => driver().executeScript(`return [...document.querySelectorAll('.quick-input-widget input')].find((each) => each.offsetParent && each.value === '*.txt') ?? false;`), TIMEOUT, 'the input with the pattern of the row');
    assert.ok(input);
    await themedScreenshots(driver(), 'take239-pattern');
    await driver().actions().sendKeys(Key.ESCAPE).perform();
  });

  it('says which files took the incoming version, for one file and for many', async () => {
    const start = git('rev-parse', 'HEAD').trim();
    const url = git('remote', 'get-url', 'origin').trim();
    const tracking = git('rev-parse', 'refs/remotes/origin/main').trim();
    const scratch = mkdtempSync(join(tmpdir(), 'take239-'));
    const author = ['-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m'];
    try {
      git('reset', '-q', '--', 'tki');
      rmSync(join(REPO, 'tki'), { recursive: true, force: true });
      git('init', '-q', '--bare', join(scratch, 'up.git'));
      git('remote', 'set-url', 'origin', join(scratch, 'up.git'));
      for (const count of [1, 12]) {
        const names = Array.from({ length: count }, (_, at) => `tki/generated-${at + 1}.lock`);
        const all = (text) => { mkdirSync(join(REPO, 'tki'), { recursive: true }); for (const name of names) writeFileSync(join(REPO, name), text); };
        all(`base ${count}\n`);
        git('add', '--', 'tki');
        git(...author, 'base');
        const base = git('rev-parse', 'HEAD').trim();
        all('theirs\n');
        git('add', '--', 'tki');
        git(...author, 'upstream');
        git('push', '-q', '--force', 'origin', 'HEAD:refs/heads/main');
        git('reset', '-q', '--hard', base);
        git('update-ref', 'refs/remotes/origin/main', base);
        all('mine\n');
        writeFileSync(LIST(), ':(glob)*.lock\n');
        await driver().wait(async () => (await signs().catch(() => [])).filter((each) => each.label.startsWith('generated-')).length === count, TIMEOUT, `${count} marked files`);
        await runCommandByKeyboard('GongJuBao: Update Project');
        const start = count === 1 ? 'Replaced your version of 1 file in' : `Replaced your versions of ${count} files in`;
        await driver().wait(() => driver().executeScript(`return [...document.querySelectorAll('.notifications-toasts .notification-list-item-message')].some((each) => each.textContent.startsWith(arguments[0]));`, start), TIMEOUT, `"${start}"`);
        await themedScreenshots(driver(), `take239-message-${count === 1 ? 'one' : 'many'}`);
        await runCommandByKeyboard('Notifications: Clear All Notifications');
      }
    } finally {
      git('reset', '-q', '--hard', start);
      git('remote', 'set-url', 'origin', url);
      git('update-ref', 'refs/remotes/origin/main', tracking);
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
