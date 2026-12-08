/**
 * E2E-TST-021 — git in tier 3 cannot see the developer's git config (testiso).
 *
 * @covers REQ-TST-021
 *
 * The suites and the VS Code window they drive share the environment `tools/run-ui-tests.mjs`
 * gives `extest`. Run outside every repository, so only global and system config can answer.
 * The control: on 35b250e1 `user.name` answered from file:~/.gitconfig.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { homedir, tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

describe('E2E-TST-021 — tier 3\'s git reads a test-owned config and schedules nothing', () => {
  const git = (...args) => execFileSync('git', args, { cwd: tmpdir(), encoding: 'utf8' });
  const global = process.env.GIT_CONFIG_GLOBAL ?? '';

  it('answers user.name from a run-owned copy of the fixture, never ~/.gitconfig', () => {
    assert.equal(git('config', '--show-origin', '--get-all', 'user.name'), `file:${global}\tGongJuBao Test\n`);
    assert.notEqual(resolve(global), join(homedir(), '.gitconfig'));
    assert.equal(process.env.GIT_CONFIG_NOSYSTEM, '1');
    const origins = new Set(git('config', '--show-origin', '--list').split('\n').filter(Boolean).map((line) => line.split('\t')[0]));
    assert.deepEqual([...origins], [`file:${global}`]);
  });

  it('keeps XDG_CONFIG_HOME, the maintenance schedulers and the ssh agent away from the developer\'s', () => {
    const xdg = process.env.XDG_CONFIG_HOME ?? '';
    assert.ok(xdg && !resolve(xdg).startsWith(join(homedir(), '.config')), `XDG_CONFIG_HOME=${xdg}`);
    assert.match(process.env.GIT_TEST_MAINT_SCHEDULER ?? '', /(^|,)systemctl:true(,|$)/);
    assert.match(process.env.GIT_TEST_MAINT_SCHEDULER ?? '', /(^|,)crontab:true(,|$)/);
    assert.equal(process.env.SSH_AUTH_SOCK ?? '', '');
    // askpass: git would open the developer's askpass for HTTP credentials, GIT_TERMINAL_PROMPT=0 or not.
    assert.equal(process.env.SSH_ASKPASS ?? '', '');
    assert.equal(process.env.GIT_ASKPASS ?? '', '');
    assert.equal(process.env.SSH_ASKPASS_REQUIRE, 'never');
  });
});
