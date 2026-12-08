import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, renameSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, waitFor } from '../support/harness';

/**
 * Update Project across three roots.
 *
 * @covers REQ-SYN-020, REQ-SYN-023
 *
 * This is the requirement's own acceptance shape — "with three roots, one invocation
 * updates all three and reports per-root outcomes" — and the partial-failure case it
 * names, which is the one that matters: two roots updated and one not looks like success
 * from every angle except the one that counts.
 */
describe('IT-SYN-020 — Update Project over every repository', function () {
  this.timeout(60_000);

  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const NAMES = ['app', 'sdk', 'docs'] as const;

  const folder = (name: string): string => {
    const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === name);
    assert.ok(found, `the ${name} folder should be open`);
    return found.uri.fsPath;
  };
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV });
  const head = (name: string): string => git(folder(name), 'rev-parse', 'HEAD').trim();

  /** Somebody else pushes to one root's remote. */
  function pushFromElsewhere(name: string, message: string): string {
    const remote = `${folder(name)}-remote.git`;
    const clone = mkdtempSync(join(tmpdir(), `gongjubao-${name}-`));
    try {
      execFileSync('git', ['clone', '-q', remote, clone], { env: ENV });
      git(clone, 'config', 'user.email', 'away@gongjubao.invalid');
      git(clone, 'config', 'user.name', 'Somebody Else');
      git(clone, 'commit', '-q', '--allow-empty', '-m', message);
      git(clone, 'push', '-q', 'origin', 'HEAD:main');
      return git(clone, 'rev-parse', 'HEAD').trim();
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  }

  beforeEach(async () => {
    for (const name of NAMES) {
      git(folder(name), 'fetch', '-q', 'origin');
      git(folder(name), 'reset', '--hard', '-q', 'origin/main');
      git(folder(name), 'clean', '-fdq');
    }
    const { repositories } = await api();
    await repositories.rescan();
  });

  it('has three roots, each with a remote of its own', () => {
    // The control: without it, "all three updated" could be true of nothing happening.
    assert.equal(vscode.workspace.workspaceFolders?.length, 3);
    for (const name of NAMES) {
      assert.match(git(folder(name), 'remote', 'get-url', 'origin').trim(), new RegExp(`${name}-remote\\.git$`));
    }
  });

  it('updates all three from one invocation', async () => {
    const wanted = Object.fromEntries(NAMES.map((name) => [name, pushFromElsewhere(name, `for ${name}`)]));
    for (const name of NAMES) assert.notEqual(head(name), wanted[name], `${name} must start behind`);

    await vscode.commands.executeCommand('gongjubao.updateProject');

    for (const name of NAMES) {
      await waitFor(() => head(name) === wanted[name], `${name} to reach its remote`);
    }
  });

  it('updates the roots it can when one of them cannot be reached', async () => {
    // REQ-SYN-023's acceptance: one of three fails, and the other two still update.
    const wanted = Object.fromEntries(
      NAMES.filter((name) => name !== 'sdk').map((name) => [name, pushFromElsewhere(name, `for ${name}`)]),
    );
    const before = head('sdk');
    const remote = `${folder('sdk')}-remote.git`;
    const moved = `${remote}.moved`;

    renameSync(remote, moved);
    try {
      await vscode.commands.executeCommand('gongjubao.updateProject');
      for (const name of ['app', 'docs'] as const) {
        await waitFor(() => head(name) === wanted[name], `${name} to update despite sdk failing`);
      }
      assert.equal(head('sdk'), before, 'the unreachable root must not have moved');
    } finally {
      if (existsSync(moved)) renameSync(moved, remote);
    }
  });

  it('leaves nothing behind in a root that failed', async () => {
    const remote = `${folder('sdk')}-remote.git`;
    const moved = `${remote}.moved`;
    renameSync(remote, moved);
    try {
      await vscode.commands.executeCommand('gongjubao.updateProject');
      // A failed update must not leave the tree mid-merge or half-stashed.
      assert.equal(git(folder('sdk'), 'status', '--porcelain').trim(), '');
      assert.equal(git(folder('sdk'), 'stash', 'list').trim(), '', 'no stash may be stranded');
    } finally {
      if (existsSync(moved)) renameSync(moved, remote);
    }
  });
});
