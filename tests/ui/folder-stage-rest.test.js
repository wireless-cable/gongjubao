/**
 * E2E-CMT-099 — the + on a Staged folder with a partly staged file stages the rest.
 *
 * @covers REQ-CMT-099
 *
 * In a rendered window: a folder under Staged holds a partly staged file and a fully staged one. Its row shows the
 * Stage icon (+) beside Unstage; a click on it stages the partly staged file fully and leaves the other as it is.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, dismissModals, leaveWebview } = require('./support/chrome');
const { rows, rowIn, inPage, PAGE } = require('./support/changes-tree');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) => execFileSync('git', args, {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
const status = (path) => git('status', '--porcelain', '--untracked-files=all', '--', path).replace(/\n$/, '');

describe('E2E-CMT-099 — the + on a Staged folder stages its partly staged files fully', function () {
  this.timeout(180_000);
  let start;

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    mkdirSync(join(REPO, 'rest'), { recursive: true });
    for (const name of ['part.txt', 'full.txt']) writeFileSync(join(REPO, 'rest', name), `${name}\n`);
    git('add', '--', 'rest');
    git('commit', '-qm', 'rest base');
    writeFileSync(join(REPO, 'rest', 'part.txt'), 'part staged\n');
    writeFileSync(join(REPO, 'rest', 'full.txt'), 'full staged\n');
    git('add', '--', 'rest');
    writeFileSync(join(REPO, 'rest', 'part.txt'), 'part staged\nand edited again\n');
    assert.deepEqual([status('rest/part.txt'), status('rest/full.txt')], ['MM rest/part.txt', 'M  rest/full.txt'], 'the fixture');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await driver().wait(async () => (await rowIn('Staged', 'rest').catch(() => undefined)) !== undefined, 30_000,
      'the page to draw the folder rest under Staged');
  });

  after(async () => {
    await driver().actions().sendKeys(Key.ESCAPE).perform().catch(() => undefined);
    await leaveWebview();
    await dismissModals('after E2E-CMT-099');
    git('reset', '-q', '--hard', start);
    rmSync(join(REPO, 'rest'), { recursive: true, force: true });
    await closeEditors();
  });

  it('shows Stage and Unstage on the folder, and its + stages the rest', async () => {
    const folder = await rowIn('Staged', 'rest');
    assert.equal(folder.checked, 'mixed', 'the folder is partly staged (–)');
    const actions = await inPage(`
      const row = document.querySelectorAll('${PAGE} .row')[arguments[0]];
      return [...row.querySelectorAll('.action')].map((action) => action.dataset.command);`, folder.index);
    assert.deepEqual(actions.filter((command) => /\.(stage|unstage)$/.test(command)), ['gongjubao.stage', 'gongjubao.unstage'],
      `the folder's actions: ${JSON.stringify(actions)}`);
    const clicked = await inPage(`
      const button = document.querySelectorAll('${PAGE} .row')[arguments[0]].querySelector('.action[data-command="gongjubao.stage"]');
      button.click();
      return true;`, folder.index);
    assert.ok(clicked);
    await driver().wait(() => status('rest/part.txt') === 'M  rest/part.txt', 20_000, `part.txt not fully staged: ${status('rest/part.txt')}`);
    assert.equal(status('rest/full.txt'), 'M  rest/full.txt', 'the fully staged file stays staged');
    await driver().wait(async () => (await rowIn('Staged', 'rest'))?.checked === 'true', 20_000,
      `the folder is not drawn fully staged: ${JSON.stringify(await rows())}`);
  });
});
