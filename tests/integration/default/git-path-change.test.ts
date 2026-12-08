import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, root, waitFor } from '../support/harness';

/**
 * IT-ARC-022 — a change of the git path setting takes effect without a reload.
 *
 * @covers REQ-ARC-022, REQ-GIT-060
 *
 * Git and Scalar were looked for at activation and when trust was granted, never when
 * `gongjubao.git.path` changed. Here the setting moves to a wrapper that answers `--version`
 * with its own version and logs every other call before handing it to the real git: the
 * extension must use it at once (the control: on main the executor keeps the old git and the
 * wrapper's log stays empty), and look for Scalar beside it.
 */
describe('IT-ARC-022 — a change of the git path setting is used without a reload', function () {
  this.timeout(60_000);
  const config = () => vscode.workspace.getConfiguration('gongjubao');
  let dir = '';

  before(() => { dir = mkdtempSync(join(tmpdir(), 'gongjubao-gitpath-')); });
  after(async () => {
    await config().update('git.path', undefined, vscode.ConfigurationTarget.Global);
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses a git the setting names from the next call, with its version, and goes back when cleared', async () => {
    const extension = await api();
    const before = extension.repositories.git.path;
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const wrapper = join(dir, 'git');
    const log = join(dir, 'calls.log');
    // Every call starts with the executor's \`-c key=value\` pairs, so \`--version\` is looked for anywhere.
    writeFileSync(wrapper, `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = "--version" ] && { echo "git version 2.99.0.gitpath"; exit 0; }; done\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(wrapper, 0o755);

    await config().update('git.path', wrapper, vscode.ConfigurationTarget.Global);
    await waitFor(() => extension.repositories.git.path === wrapper, `the executor to use the wrapper (still ${extension.repositories.git.path})`);
    assert.equal((await extension.repositories.git.text(['--version'], { cwd: root() })).trim(), 'git version 2.99.0.gitpath', 'the new git\'s version');
    // The rescan after the change ran through the wrapper, so the views read the new git.
    await waitFor(() => existsSync(log) && readFileSync(log, 'utf8').includes('status'), 'a status through the wrapper');
    assert.equal(extension.scalar.gitPath, wrapper, 'Scalar is looked for beside the new git');

    await config().update('git.path', undefined, vscode.ConfigurationTarget.Global);
    await waitFor(() => extension.repositories.git.path === before, 'the executor back on the git it had');
    assert.notEqual((await extension.repositories.git.text(['--version'], { cwd: root() })).trim(), 'git version 2.99.0.gitpath');
  });
});
