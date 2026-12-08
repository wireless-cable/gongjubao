/**
 * E2E-LOG-115 — a signed commit shows a lock beside its hash in the Log.
 *
 * @covers REQ-LOG-115
 *
 * Found doing M2: the rows never carried a signature, so the lock was never drawn.
 * The webview now asks the host for the rows on screen once the view holds still; this is the
 * rendered half of IT-LOG-115. An unsigned row beside it is the control: it gets no badge.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, openGitPanel } = require('./support/chrome');

const TIMEOUT = 30_000;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

describe('E2E-LOG-115 — a signed commit shows a lock beside its hash in the Log', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  let start = '';
  let keys = '';

  before(async () => {
    start = git('rev-parse', 'HEAD').trim();
    keys = mkdtempSync(join(tmpdir(), 'gongjubao-lock-'));
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(keys, 'key')]);
    writeFileSync(join(keys, 'allowed'), `tests@gongjubao.invalid ${readFileSync(join(keys, 'key.pub'), 'utf8')}`);
    // The repository's own config, so the extension's git verifies what this one signed.
    git('config', 'gpg.ssh.allowedSignersFile', join(keys, 'allowed'));
    const identity = ['-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid'];
    git(...identity, 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'lock unsigned');
    git(...identity, '-c', 'gpg.format=ssh', '-c', `user.signingkey=${join(keys, 'key.pub')}`,
      'commit', '-q', '-S', '--allow-empty', '-m', 'lock signed');
    await ready();
    await openGitPanel();
    await openLogWebview();
  });

  after(async () => {
    await leaveWebview();
    git('reset', '-q', '--soft', start);
    git('config', '--unset', 'gpg.ssh.allowedSignersFile');
    rmSync(keys, { recursive: true, force: true });
  });

  it('draws the lock on the signed row and nothing on the unsigned one', async () => {
    const rowOf = (subject) => `[...document.querySelectorAll('.row')].find((row) => row.textContent.includes('${subject}'))`;
    await driver().wait(async () => evaluate(`return Boolean(${rowOf('lock signed')}?.querySelector('.signature'));`),
      TIMEOUT, 'the signed row\'s badge');
    const seen = await evaluate(`
      const signed = ${rowOf('lock signed')}.querySelector('.signature');
      const unsigned = ${rowOf('lock unsigned')};
      return { className: signed.className, label: signed.getAttribute('aria-label'),
        unsigned: unsigned ? unsigned.querySelectorAll('.signature').length : -1 };`);
    assert.equal(seen.className, 'signature signed', JSON.stringify(seen));
    assert.equal(seen.label, 'Signature verified');
    assert.equal(seen.unsigned, 0, 'the unsigned row has a badge');
  });
});
