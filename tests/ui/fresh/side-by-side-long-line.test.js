/**
 * E2E-DIF-129 — a changed line too long to compare within itself, in a rendered window.
 *
 * @covers REQ-DIF-129
 *
 * UT-DIF-129 holds the cutoff. What only a rendered window answers: that the page with a minified file (one line of
 * 900 000 characters, changed in three places) opens and answers at once, marks the line whole and says why. The
 * token diff of that line froze the page. The file is under the fresh window's 1 MB `diffEditor.maxFileSize`, so the
 * comparison is loaded and not declined.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'side-by-side-long-line.min.js';
const TIMEOUT = 30_000;
const OLD = 'k1,'.repeat(300_000);
const NEW = `${OLD.slice(0, 1000)}X${OLD.slice(1001, 450_000)}Y${OLD.slice(450_001, 899_000)}Z${OLD.slice(899_001)}`;

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

const evaluate = (script, ...args) => VSBrowser.instance.driver.executeScript(script, ...args);
const driver = () => VSBrowser.instance.driver;

describe('E2E-DIF-129 — a minified line is marked whole, and the comparison opens at once', function () {
  this.timeout(180_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), `${OLD}\n`);
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'sideBySide: a minified file');
    writeFileSync(join(SCRATCH, FILE), `${NEW}\n`);
    await ready();
    await closeEditors();
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'sideBySide: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('opens, marks the changed line whole in both columns and says that it is too long to compare within', async () => {
    await openInEditor(FILE, TIMEOUT);
    const started = Date.now();
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .cm-editor');
    let seen;
    await driver().wait(async () => {
      seen = await evaluate(`
        const lines = [...document.querySelectorAll('#side-by-side .cm-content')].map((content) => content.querySelector('.cm-line'));
        return {
          classes: lines.map((line) => line?.className ?? null),
          marks: document.querySelectorAll('#side-by-side .cm-content .tw-text-removed:not(.cm-line), #side-by-side .cm-content .tw-text-inserted:not(.cm-line)').length,
          status: document.querySelector('#side-by-side .tw-status').textContent,
        };`);
      return seen.status.includes('too long');
    }, TIMEOUT, () => `the page to say why: ${JSON.stringify(seen)}`);
    const took = Date.now() - started;
    assert.match(seen.status, /Line 1 is too long to compare within it: shown as one changed line\./);
    assert.ok(seen.classes[0]?.includes('tw-text-removed') && seen.classes[1]?.includes('tw-text-inserted'),
      `the line is marked whole on both sides: ${JSON.stringify(seen.classes)}`);
    assert.equal(seen.marks, 0, 'no character marks inside the line');
    // The token diff of this line did not end in minutes; the cutoff opens it in seconds, the window's start included.
    assert.ok(took < 20_000, `opened in ${took} ms`);
    // The page still answers: a script round trip comes back at once.
    const before = Date.now();
    await evaluate('return 1;');
    assert.ok(Date.now() - before < 2000, 'the page answers');
  });
});
