import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, waitFor } from '../support/harness';

interface Row { label: string; root: string; changed: string[]; error?: string }

/**
 * Fetch and pull over all repositories, `parallelSyncJobs` at a time.
 *
 * @covers REQ-SYN-013
 *
 * Each root's `remote.origin.uploadpack` is a wrapper that counts the fetches running at that
 * moment: it marks itself running and waits until one more than the limit are running, or two
 * seconds pass, then writes the count it saw. A bounded pool never lets the extra one in, so
 * every count is at most the limit; the first ones started together see exactly the limit.
 * An unbounded one (or the old loop, for the limit-of-two case) is caught either way.
 */
describe('IT-SYN-013 — fetch and pull over all repositories in parallel', function () {
  this.timeout(60_000);

  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const NAMES = ['app', 'sdk', 'docs'] as const;
  const settings = () => vscode.workspace.getConfiguration('gongjubao');

  const folder = (name: string): string => {
    const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === name);
    assert.ok(found, `the ${name} folder should be open`);
    return found.uri.fsPath;
  };
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV });
  const head = (name: string): string => git(folder(name), 'rev-parse', 'HEAD').trim();

  function pushFromElsewhere(name: string, file: string): string {
    const clone = mkdtempSync(join(tmpdir(), `gongjubao-${name}-`));
    try {
      execFileSync('git', ['clone', '-q', `${folder(name)}-remote.git`, clone], { env: ENV });
      git(clone, 'config', 'user.email', 'away@gongjubao.invalid');
      git(clone, 'config', 'user.name', 'Somebody Else');
      writeFileSync(join(clone, file), `${file}\n`);
      git(clone, 'add', file);
      git(clone, 'commit', '-q', '-m', `add ${file}`);
      git(clone, 'push', '-q', 'origin', 'HEAD:main');
      return git(clone, 'rev-parse', 'HEAD').trim();
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  }

  /**
   * Runs `command` with every root fetching through the counting wrapper: the counts it saw, and for each fetch
   * how many were running against the same remote (two worktrees of one repository share one).
   */
  async function counted(jobs: number, command: string): Promise<{ counts: number[]; same: number[]; result: unknown }> {
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-parallel-'));
    mkdirSync(join(dir, 'running'));
    const wrapper = join(dir, 'upload-pack.sh');
    writeFileSync(wrapper, [
      '#!/bin/sh',
      `dir='${dir}'`,
      'echo "$1" > "$dir/running/$$"',
      'n=0',
      `while [ "$(ls "$dir/running" | wc -l)" -lt ${jobs + 1} ] && [ $n -lt 20 ]; do sleep 0.1; n=$((n+1)); done`,
      'ls "$dir/running" | wc -l >> "$dir/counts"',
      'grep -lxF "$1" "$dir"/running/* | wc -l >> "$dir/same"',
      'rm "$dir/running/$$"',
      'exec git upload-pack "$@"',
      '',
    ].join('\n'), { mode: 0o755 });
    for (const name of NAMES) git(folder(name), 'config', 'remote.origin.uploadpack', wrapper);
    await settings().update('parallelSyncJobs', jobs, vscode.ConfigurationTarget.Global);
    try {
      const result = await vscode.commands.executeCommand(command);
      const lines = (file: string) => existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').trim().split('\n').map(Number) : [];
      return { counts: lines('counts'), same: lines('same'), result };
    } finally {
      for (const name of NAMES) git(folder(name), 'config', '--unset', 'remote.origin.uploadpack');
      await settings().update('parallelSyncJobs', undefined, vscode.ConfigurationTarget.Global);
      rmSync(dir, { recursive: true, force: true });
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

  it('defaults to 4', () => {
    assert.equal(settings().inspect<number>('parallelSyncJobs')?.defaultValue, 4);
  });

  for (const jobs of [2, 1]) {
    it(`Pull All Repositories pulls all three, never more than ${jobs} at once, and ${jobs} at some point`, async () => {
      const wanted = Object.fromEntries(NAMES.map((name) => [name, pushFromElsewhere(name, `parallel-${jobs}.txt`)]));

      const { counts, result } = await counted(jobs, 'gongjubao.pullAll');
      const rows = result as Row[];

      assert.equal(counts.length, 3, `one fetch per repository, through the wrapper: ${counts.join(',')}`);
      assert.ok(Math.max(...counts) <= jobs, `at most ${jobs} at once, saw ${counts.join(',')}`);
      assert.equal(Math.max(...counts), jobs, `${jobs} at once at some point, saw ${counts.join(',')}`);
      for (const name of NAMES) assert.equal(head(name), wanted[name], `${name} pulled`);
      const { repositories } = await api();
      assert.deepEqual(rows.map((row) => row.root), repositories.all.map((repository) => repository.root), 'rows in the view\'s order');
      assert.ok(rows.every((row) => row.error === undefined && row.changed.length === 1), JSON.stringify(rows));
    });
  }

  it('Fetch fetches every repository, never more than the limit at once', async () => {
    const wanted = Object.fromEntries(NAMES.map((name) => [name, pushFromElsewhere(name, 'fetched.txt')]));

    const { counts, result } = await counted(2, 'gongjubao.fetch');

    assert.equal(result, true);
    assert.equal(counts.length, 3, counts.join(','));
    assert.equal(Math.max(...counts), 2, counts.join(','));
    for (const name of NAMES) assert.equal(git(folder(name), 'rev-parse', 'origin/main').trim(), wanted[name], `${name} fetched`);
  });

  describe('with a linked worktree of one root open beside it', () => {
    // Discovered as a repository of its own, sharing app's refs/remotes and refs/stash: before the fix both ran at
    // once, and git refused one fetch with `cannot lock ref`, and Update Project's stashes took each other's entry.
    const WORKTREE = 'wt183';
    const tree = (): string => join(folder('app'), WORKTREE);
    const repositoryCount = async (count: number): Promise<void> => {
      const { repositories } = await api();
      await repositories.rescan();
      await waitFor(() => repositories.all.length === count, `${count} repositories`);
    };

    before(async () => {
      const info = join(git(folder('app'), 'rev-parse', '--path-format=absolute', '--git-common-dir').trim(), 'info');
      mkdirSync(info, { recursive: true });
      const exclude = join(info, 'exclude');
      writeFileSync(exclude, `${existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''}/${WORKTREE}/\n`);
      git(folder('app'), 'worktree', 'add', '-q', '-b', WORKTREE, tree(), 'origin/main');
      git(tree(), 'branch', '-q', '--set-upstream-to=origin/main');
      await repositoryCount(4);
    });
    after(async () => {
      if (existsSync(tree())) git(folder('app'), 'worktree', 'remove', tree());
      if (git(folder('app'), 'branch', '--list', WORKTREE).trim() !== '') git(folder('app'), 'branch', '-q', '-D', WORKTREE);
      await repositoryCount(3);
    });
    beforeEach(() => {
      git(tree(), 'reset', '--hard', '-q', 'origin/main');
      git(tree(), 'clean', '-fdq');
    });

    it('opens the worktree as a fourth repository sharing app\'s git dir and store', async () => {
      const all = (await api()).repositories.all as unknown as Array<{ root: string; commonDir: string; store: string }>;
      const app = all.find((each) => each.root === folder('app'));
      assert.ok(app, 'app is open');
      assert.deepEqual(all.filter((each) => each.commonDir === app.commonDir).map((each) => each.root).sort(), [folder('app'), tree()].sort());
      assert.deepEqual(all.filter((each) => each.store === app.store).map((each) => each.root).sort(), [folder('app'), tree()].sort(), 'one store');
    });

    it('Fetch fetches the two worktrees one after the other, the other roots beside them', async () => {
      const wanted = pushFromElsewhere('app', 'wt-fetched.txt');
      const { counts, same, result } = await counted(4, 'gongjubao.fetch');
      assert.equal(result, true, 'no fetch failed');
      assert.equal(counts.length, 4, counts.join(','));
      assert.ok(Math.max(...counts) >= 2, `the others still ran beside them: ${counts.join(',')}`);
      assert.equal(Math.max(...same), 1, `never two fetches of app's remote at once: ${same.join(',')}`);
      assert.equal(git(tree(), 'rev-parse', 'origin/main').trim(), wanted);
    });

    it('Pull All Repositories pulls both worktrees, one after the other', async () => {
      const wanted = pushFromElsewhere('app', 'wt-pulled.txt');
      const { same, result } = await counted(4, 'gongjubao.pullAll');
      const rows = result as Row[];
      assert.ok(rows.every((row) => row.error === undefined), JSON.stringify(rows));
      assert.equal(Math.max(...same), 1, `never two pulls from app's remote at once: ${same.join(',')}`);
      assert.equal(head('app'), wanted);
      assert.equal(git(tree(), 'rev-parse', 'HEAD').trim(), wanted);
    });

    it('Update Project gives each worktree its own changes back and leaves no stash', async () => {
      pushFromElsewhere('app', 'wt-updated.txt');
      writeFileSync(join(folder('app'), 'README.md'), 'the main checkout\'s change\n');
      writeFileSync(join(tree(), 'README.md'), 'the worktree\'s change\n');
      const { repositories } = await api();
      await repositories.rescan();
      const { result } = await counted(4, 'gongjubao.updateProject');
      const rows = result as Row[];
      assert.ok(rows.every((row) => row.error === undefined), JSON.stringify(rows));
      assert.equal(readFileSync(join(folder('app'), 'README.md'), 'utf8'), 'the main checkout\'s change\n');
      assert.equal(readFileSync(join(tree(), 'README.md'), 'utf8'), 'the worktree\'s change\n');
      assert.equal(git(folder('app'), 'stash', 'list').trim(), '', 'no entry left behind');
    });

    it('one repository\'s throw is its own failed row, and the others are still pulled and summarised', async () => {
      const wanted = pushFromElsewhere('sdk', 'after-throw.txt');
      const { repositories } = await api();
      const executor = repositories.git as unknown as { run: (args: string[], options?: { cwd?: string }) => Promise<unknown> };
      const run = executor.run;
      executor.run = function (this: unknown, args, options) {
        if (options?.cwd === tree() && args[0] === 'pull') throw new Error('thrown for IT-SYN-013');
        return run.call(this, args, options);
      };
      try {
        const rows = await vscode.commands.executeCommand('gongjubao.pullAll') as Row[];
        const thrown = rows.find((row) => row.root === tree());
        assert.equal(thrown?.error, 'thrown for IT-SYN-013', JSON.stringify(rows));
        assert.equal(rows.length, 4, JSON.stringify(rows));
        assert.equal(head('sdk'), wanted, 'sdk pulled all the same');
      } finally {
        executor.run = run;
      }
    });
  });
});
