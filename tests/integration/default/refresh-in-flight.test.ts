import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { REFRESH_STATUS_ARGS, STATUS_ARGS } from '../../../src/core/git/invocation';
import { api, git, gitWithEnv, quiesce, reset, root, rowsFor, waitFor, write } from '../support/harness';

/**
 * IT-GIT-086 — a slow status is not cancelled by the edits that keep arriving, and Refresh Changes
 * runs `git status` as a terminal does, optional locks allowed.
 *
 * @covers REQ-GIT-086
 *
 * Without the fix, on a 40 GB tree an edit took a long time to reach the Changes view, and
 * `git status` in a terminal made it appear. Measured on 40 000 files with stale stat data: our status
 * (a read, `GIT_OPTIONAL_LOCKS=0`) takes 4 s every time; each newer refresh cancelled the one in flight,
 * and the watcher asks at most every 1.5 s, so none finished while edits kept coming. The first case
 * makes `git status` slow (6 s, measured) with a `core.fsmonitor` hook that sleeps 3 s, and writes a file every 500 ms;
 * the control is main, where the marker file never appears while the writes go on.
 */
describe('IT-GIT-086 — a refresh in flight finishes; Refresh Changes refreshes the stat data', function () {
  this.timeout(90_000);
  after(async () => reset());

  it('shows an edit while other edits keep arriving and each status takes 6 s', async () => {
    await reset();
    const { changes, repositories } = await api();
    await repositories.rescan();
    await quiesce(repositories);
    const hook = join(root(), '.git', 'slow-fsmonitor.sh');
    // No answer from the hook makes git fall back to its own full scan; measured, a status then takes 6 s.
    writeFileSync(hook, '#!/bin/sh\nsleep 3\nexit 1\n');
    chmodSync(hook, 0o755);
    git('config', 'core.fsmonitor', hook);
    // The edits that keep arriving: one every 500 ms, written from the poll itself (REQ-TST-023).
    let written = 0;
    let lastWrite = 0;
    const editing = (): void => {
      if (Date.now() - lastWrite < 500) return;
      lastWrite = Date.now();
      write(`noise/${written++ % 5}.txt`, `${written}\n`);
    };
    try {
      write('marker.txt', 'appears\n');
      await waitFor(() => {
        editing();
        return rowsFor(changes, 'marker.txt').length > 0;
      }, 'the marker to appear while edits keep coming', 40_000);
      assert.ok(written >= 6, `edits kept arriving for at least one slow status (${written} written)`);
    } finally {
      git('config', '--unset', 'core.fsmonitor');
      rmSync(hook, { force: true });
    }
  });

  it('a refresh(root) asked after a write reads it, though a rescan replaces the objects while its status runs', async () => {
    // Without the fix the run wrote into the object the rescan had
    // just replaced, and `atRoot` returned the new one, holding the state copied from before the write.
    await reset();
    const extension = await api();
    await extension.repositories.rescan();
    write('n.txt', 'n\n');
    git('add', '--', 'n.txt');
    const executor = extension.repositories.git as unknown as { records: (args: readonly string[], ...rest: unknown[]) => Promise<unknown> };
    const records = executor.records;
    let statuses = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    executor.records = async function (this: unknown, args, ...rest) {
      if (args[0] === 'status' && ++statuses === 1) await gate;
      return records.call(this, args, ...rest);
    };
    type Held = { root: string; state: { status: { entries: { path: string; staged: string }[] } } };
    const held = (): Held | undefined => (extension.repositories as unknown as { all: Held[] }).all.find((each) => each.root === root());
    try {
      const mine = extension.repositories.refresh(root());
      await waitFor(() => statuses === 1, 'the refresh to ask for the status');
      const before = held();
      const other = extension.repositories.rescan();
      await waitFor(() => held() !== before, 'the rescan to replace the repository objects');
      release();
      await mine;
      assert.equal(held()?.state.status.entries.find((entry) => entry.path === 'n.txt')?.staged, 'added', 'the refresh answers with the add');
      await other;
    } finally {
      executor.records = records;
      release();
    }
  });

  it('Refresh Changes runs `git status` with optional locks, which writes the stat data back and changes nothing else', async () => {
    await reset();
    await api();
    const file = join(root(), 'README.md');
    // An hour back, not ahead: an mtime newer than the index would make the entry racy, re-read every time.
    const earlier = new Date(Date.now() - 3_600_000);
    utimesSync(file, earlier, earlier); // stat-dirty, content unchanged
    const readOnly = { GIT_OPTIONAL_LOCKS: '0' };
    assert.equal(gitWithEnv(readOnly, 'diff-files', '--name-only').trim(), 'README.md', 'control: the stat data is stale');
    const staged = git('ls-files', '-s');
    await vscode.commands.executeCommand('gongjubao.refreshChanges');
    assert.equal(gitWithEnv(readOnly, 'diff-files', '--name-only').trim(), '', 'the stat data was written back');
    assert.equal(git('ls-files', '-s'), staged, 'the index entries are as they were');
  });

  it('Refresh Changes\' status leaves a submodule\'s index to the submodule\'s own run', () => {
    // Allowed to lock, a superproject's status also rewrote the
    // submodule's index, outside the queue slot our own submodule checkout takes. Plain git, out of the
    // workspace; the control is STATUS_ARGS, which rewrites it.
    const base = mkdtempSync(join(tmpdir(), 'it-git-086-'));
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const run = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
    try {
      const lib = join(base, 'lib');
      const sup = join(base, 'sup');
      run(base, 'init', '-q', '-b', 'main', lib);
      for (let i = 0; i < 50; i++) writeFileSync(join(lib, `f${i}.txt`), `${i}\n`);
      run(lib, 'add', '-A');
      run(lib, 'commit', '-qm', 'lib');
      run(base, 'init', '-q', '-b', 'main', sup);
      writeFileSync(join(sup, 'a.txt'), 'a\n');
      run(sup, 'add', 'a.txt');
      run(sup, 'commit', '-qm', 'a');
      run(sup, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'sub');
      run(sup, 'commit', '-qm', 'sub');
      const index = join(sup, '.git', 'modules', 'sub', 'index');
      const subIndexAfter = (args: readonly string[]): boolean => {
        const earlier = new Date(Date.now() - 3_600_000);
        for (let i = 0; i < 50; i++) utimesSync(join(sup, 'sub', `f${i}.txt`), earlier, earlier);
        const before = readFileSync(index);
        run(sup, ...args);
        return before.equals(readFileSync(index));
      };
      assert.equal(subIndexAfter(STATUS_ARGS), false, 'control: the plain status rewrites the submodule index');
      assert.equal(subIndexAfter(REFRESH_STATUS_ARGS), true, 'Refresh Changes\' status leaves it alone');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
