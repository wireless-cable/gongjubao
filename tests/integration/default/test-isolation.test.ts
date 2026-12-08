import * as assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * IT-TST-021 — git inside the tier 2 host cannot see the developer's git config (testiso).
 *
 * @covers REQ-TST-021
 *
 * Run outside every repository, so only global and system config can answer. The control: on
 * 35b250e1 the global config was the tracked fixture itself (a `git config --global` wrote into
 * the repository) and XDG_CONFIG_HOME and the maintenance schedulers were the developer's.
 */
describe('IT-TST-021 — the test host\'s git reads a test-owned config and schedules nothing', () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: tmpdir(), encoding: 'utf8', env: process.env });
  const global = process.env.GIT_CONFIG_GLOBAL ?? '';

  it('answers user.name from a run-owned copy of the fixture, never ~/.gitconfig or the tracked fixture', () => {
    assert.equal(git('config', '--show-origin', '--get-all', 'user.name'), `file:${global}\tGongJuBao Test\n`);
    assert.notEqual(resolve(global), join(homedir(), '.gitconfig'));
    assert.doesNotMatch(global, /tests\/fixtures\/gitconfig$/, 'a --global write would change the tracked fixture');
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

  it('askpass: a 401 asks no askpass the runner was started with, through the environment the runner builds (the control: the same env without it does)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-askpass-'));
    // A server that asks for credentials, as the probe's did.
    const server = createServer((_request, response) => {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' });
      response.end();
    });
    try {
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/repo.git`;
      const asked = join(dir, 'asked');
      const askpass = join(dir, 'askpass');
      writeFileSync(askpass, `#!/bin/sh\necho "$1" >> '${asked}'\necho nobody\n`);
      chmodSync(askpass, 0o755);
      // The developer's shell, as the runner inherits it: an askpass, and git told not to prompt on a terminal.
      const parent = { ...process.env, SSH_ASKPASS: askpass, GIT_TERMINAL_PROMPT: '0' };
      const root = resolve(__dirname, '..', '..', '..', '..', '..');
      const { isolatedEnv } = await import(pathToFileURL(join(root, 'tools', 'test-env.mjs')).href) as { isolatedEnv(at: string): Record<string, string> };
      const lsRemote = (env: NodeJS.ProcessEnv) => new Promise<number>((done) => {
        execFile('git', ['ls-remote', url], { cwd: dir, env, timeout: 20_000 }, (error) => done(error ? Number((error as { code?: number }).code ?? 1) : 0));
      });
      assert.notEqual(await lsRemote(parent), 0);
      assert.ok(existsSync(asked), 'the control: git asks the askpass for the credentials of a 401, GIT_TERMINAL_PROMPT=0 or not');
      rmSync(asked);
      assert.notEqual(await lsRemote({ ...parent, ...isolatedEnv(join(dir, 'gitenv')) }), 0, 'refused without credentials');
      assert.equal(existsSync(asked), false, 'the runner\'s environment opens no askpass');
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});