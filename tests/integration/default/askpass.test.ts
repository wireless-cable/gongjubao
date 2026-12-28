import * as assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, trustFolder, waitFor } from '../support/harness';
import { GitExecutor } from '../../../src/git/executor';

/**
 * REQ-SYN-041: git may open the user's askpass for a remote's credentials, and a
 * cancelled or abandoned git never leaves it behind. The remote is a local HTTP server that answers
 * 401; the askpass is a script that writes its pid, ignores SIGTERM, holds none of git's pipes and
 * waits 30 s, as a prompt left on screen would. The control: without the fix such an askpass outlived a
 * cancel and the executor's dispose.
 *
 * @covers REQ-SYN-041
 */
describe('IT-SYN-041 — a credential prompt never outlives the git that opened it', function () {
  this.timeout(30_000);
  let dir = '';
  let server: Server;
  let url = '';
  let made = 0;
  const pids: number[] = [];
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  /** A fresh askpass and the file it writes its pid to. */
  function askpass(): { path: string; pidFile: string } {
    made += 1;
    const path = join(dir, `askpass${made}`);
    const pidFile = join(dir, `askpass${made}.pid`);
    writeFileSync(path, `#!/bin/sh\ntrap '' TERM\nexec 2>/dev/null\necho $$ > '${pidFile}'\nsleep 30 &\nwait\necho nobody\n`);
    chmodSync(path, 0o755);
    return { path, pidFile };
  }
  async function pidOf(pidFile: string): Promise<number> {
    await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '', 'git to open the askpass');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    pids.push(pid);
    return pid;
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'gongjubao-askpass-'));
    await trustFolder(dir);
    server = createServer((_request, response) => {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' });
      response.end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/repo.git`;
  });
  after(() => {
    // Never leave a prompt behind, whatever failed above.
    for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('fails at once with no askpass: an authentication error, never a hang (the control)', async () => {
    const git = (await api()).repositories.git as unknown as GitExecutor;
    const result = await git.run(['ls-remote', url], { cwd: dir, intent: 'read' });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /Username|terminal prompts disabled|Authentication failed/);
  });

  it('cancelled while the askpass is open: the askpass ends too, though it ignores SIGTERM', async () => {
    const git = (await api()).repositories.git as unknown as GitExecutor;
    const { path, pidFile } = askpass();
    const controller = new AbortController();
    const running = git.run(['ls-remote', url], { cwd: dir, intent: 'read', env: { SSH_ASKPASS: path }, signal: controller.signal });
    const pid = await pidOf(pidFile);
    assert.ok(alive(pid), 'the control: git opened the askpass and waits on it');
    controller.abort();
    assert.equal((await running).cancelled, true);
    await waitFor(() => !alive(pid), 'the askpass to end with the git that opened it', 3_000);
  });

  it('disposed (the extension deactivating) while the askpass is open: the askpass ends too', async () => {
    const path0 = ((await api()).repositories.git as unknown as GitExecutor).path;
    const git = new GitExecutor(path0, undefined, () => true, undefined, () => false);
    const { path, pidFile } = askpass();
    const running = git.run(['ls-remote', url], { cwd: dir, intent: 'read', env: { SSH_ASKPASS: path } });
    const pid = await pidOf(pidFile);
    await git.dispose();
    await running;
    await waitFor(() => !alive(pid), 'the askpass to end on dispose', 3_000);
  });
});
