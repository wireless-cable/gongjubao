/**
 * Update Project, the pure half — UT-SYN-021.
 *
 * @covers REQ-SYN-012, REQ-SYN-013, REQ-SYN-020, REQ-SYN-021, REQ-SYN-022, REQ-SYN-023
 *
 * IT-SYN-020…024 drive several repositories in a host and belong to tier 2.
 */

import { describe, it, expect } from 'vitest';
import { settingProperties } from './manifest.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  UPDATE_METHODS, methodArgs, updateArgs,
  stashMessage, findStash, summariseUpdate, updateRow, updateTitle,
  PARTIAL_FAILURE_TITLE, UPDATE_FAILED_TITLE, changedPaths,
  pullSkipReason, PULL_ALL_TITLES,
} from '../src/core/sync/update.ts';
import { pullAllArgs } from '../src/core/sync/pull.ts';
import { eachBounded, syncJobs, DEFAULT_SYNC_JOBS, MAX_SYNC_JOBS } from '../src/core/workspace/pool.ts';
import { sharedStore } from '../src/core/repository/gitdir.ts';
import { resolveAt } from '../src/core/repository/discovery.ts';
import { nodeFileSystem, storeOf } from '../src/repository/filesystem.ts';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { render } from './render.mjs';
import { valueDescription } from './manifest.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const ok = (label, changed = []) => ({ label, root: label, changed });
const failed = (label, error) => ({ label, root: label, changed: [], error });

/** @covers REQ-SYN-021 */
describe('UT-SYN-021 — the update method', () => {
  it('offers exactly the three the reference implementation names, and the setting agrees', () => {
    expect([...UPDATE_METHODS].sort()).toEqual(['branchDefault', 'merge', 'rebase']);
    const declared = settingProperties(manifest)['gongjubao.updateMethod'];
    expect([...declared.enum].sort()).toEqual([...UPDATE_METHODS].sort());
    expect(declared.default).toBe('branchDefault');
  });

  it('describes each in the reference implementation\'s own words', () => {
    // Where the user reads them: the setting's value descriptions (not a table in src/ that
    // nothing shows).
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const nls = JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8'));
    expect(valueDescription(manifest, nls, 'updateMethod', 'rebase')).toBe('Rebase the current branch on top of incoming changes');
    expect(valueDescription(manifest, nls, 'updateMethod', 'merge')).toBe('Merge incoming changes into the current branch');
    expect(valueDescription(manifest, nls, 'updateMethod', 'branchDefault')).toContain('pull.rebase');
  });

  it('says nothing for Branch Default, which is what defers to the branch', () => {
    // `--no-rebase` would silently override a branch configured to rebase — the opposite
    // of deferring to it.
    expect(methodArgs('branchDefault')).toEqual([]);
    expect(methodArgs('rebase')).toEqual(['--rebase']);
    expect(methodArgs('merge')).toEqual(['--no-rebase']);
  });

  it('names no remote or branch: the upstream is git\'s, and pull would forward an operand to its fetch', () => {
    expect(updateArgs('merge')).toEqual(['pull', '--progress', '--no-rebase']);
    expect(updateArgs('rebase')).toEqual(['pull', '--progress', '--rebase']);
  });
});

/** @covers REQ-SYN-022 */
describe('UT-SYN-022 — the stash an update makes is findable', () => {
  it('names the entry distinctively, so the notification can point at it', () => {
    const message = stashMessage('app', new Date('2026-09-02T08:30:00.000Z'));
    expect(message).toBe('gongjubao: update app 2026-09-02T08:30:00Z');
  });

  it('finds it again in git\'s own listing, by its commit', () => {
    // `git stash list --format='%gd %H'`; the entry made later sits at stash@{0}.
    const list = ['stash@{0} ' + 'b'.repeat(40), 'stash@{1} ' + 'a'.repeat(40)].join('\n');
    expect(findStash(list, 'a'.repeat(40))).toBe('stash@{1}');
    expect(findStash(list, 'c'.repeat(40))).toBe(null);
  });

  it('reports a stash it could not restore, in the row for that repository', () => {
    const row = updateRow({ label: 'app', root: 'app', changed: ['a.ts'], strandedStash: 'stash@{0}' });
    expect(row.ok).toBe(false);
    expect(render(row.summary)).toContain('stash@{0}');
    expect(render(row.summary)).toMatch(/not restored/);
    // With git's error too, where the update itself failed.
    const failedToo = updateRow({ label: 'app', root: 'app', changed: [], error: 'git said no', strandedStash: 'a'.repeat(40) });
    expect(failedToo.ok).toBe(false);
    expect(render(failedToo.summary)).toBe('git said no — your changes are in aaaaaaaaaaaa and were not restored');
  });
});

/** @covers REQ-SYN-023 */
describe('UT-SYN-023 — Update Info', () => {
  it('titles the summary as the specification does', () => {
    expect(render(updateTitle('app'))).toBe('Update Project (app)');
    expect(PARTIAL_FAILURE_TITLE).toBe('Project Partially Updated');
  });

  it('names a partial failure as partial, not as a success count', () => {
    // Two of three roots updated. "Updated in 3 repositories" would be a lie of
    // aggregation: the user has to know which root is not where they think it is.
    const notification = summariseUpdate([ok('app', ['a.ts']), ok('docs'), failed('sdk', 'could not resolve host')]);
    expect(render(notification.message)).toContain(PARTIAL_FAILURE_TITLE);
    expect(notification.severity).toBe('warning');
    const rows = notification.detail.map(render);
    expect(rows).toContain('sdk: could not resolve host');
    expect(rows).toContain('app: 1 file');
    expect(rows).toContain('docs: already up to date');
  });

  it('is an error when every root failed, and information when none did', () => {
    expect(summariseUpdate([failed('app', 'x'), failed('sdk', 'y')]).severity).toBe('error');
    expect(summariseUpdate([ok('app'), ok('sdk')]).severity).toBe('info');
  });

  it('does not say "Updated" when every root failed', () => {
    // A failed update read "Updated — workspace — workspace: <git's error>".
    const message = render(summariseUpdate([failed('app', 'x'), failed('sdk', 'y')]).message);
    expect(message).toContain(UPDATE_FAILED_TITLE);
    expect(message).not.toMatch(/^Updated/);
  });

  it('says "Updated" when nothing failed, rather than crying partial', () => {
    expect(summariseUpdate([ok('app', ['a.ts'])]).message).not.toContain(PARTIAL_FAILURE_TITLE);
  });

  it('counts one file as a file', () => {
    expect(render(updateRow(ok('app', ['a.ts'])).summary)).toBe('1 file');
    expect(render(updateRow(ok('app', ['a.ts', 'b.ts'])).summary)).toBe('2 files');
  });
});

/** @covers REQ-SYN-023 */
describe('UT-SYN-023 — what arrived, from git\'s own listing', () => {
  it('reads status-and-path records', () => {
    // Real `git diff --name-status -z -M HEAD~1 HEAD` records, git 2.55, NUL-split.
    expect(changedPaths(['A', 'c.txt', 'M', 'd/b.txt'])).toEqual(['c.txt', 'd/b.txt']);
  });

  it('takes the new path of a rename, which is what arrived', () => {
    expect(changedPaths(['R100', 'a.txt', 'renamed.txt'])).toEqual(['renamed.txt']);
    expect(changedPaths(['C75', 'a.txt', 'copy.txt'])).toEqual(['copy.txt']);
  });

  it('reads a mixed listing without losing its place', () => {
    // The rename record is three fields where every other is two; miscounting it shifts
    // every path after it by one.
    expect(changedPaths(['A', 'c.txt', 'R100', 'a.txt', 'renamed.txt', 'M', 'd/b.txt']))
      .toEqual(['c.txt', 'renamed.txt', 'd/b.txt']);
  });

  it('reads an empty listing as nothing arrived', () => {
    expect(changedPaths([])).toEqual([]);
    expect(changedPaths([''])).toEqual([]);
  });
});

/**
 * Sync corner cases.
 *
 * @covers REQ-SYN-010, REQ-SYN-022
 *
 * Two uncovered branches, and the second is the one with a history: `findStash` returning
 * null is what makes `popStash` fall back to a bare `git stash pop`, which takes the most
 * recent entry — the defect the WP-2.2 security sweep found in Puller, where it could
 * restore somebody else's work over the user's. The fallback is deliberate and safe only
 * while "not found" really means not found, so the answer for empty input is the thing to
 * pin.
 */
describe('UT-SYN-022 — finding the stash entry we made', () => {
  const listed = (...lines) => lines.join('\n');

  it('finds nothing in no output at all', () => {
    // `git stash list` in a repository with no stashes exits 0 and prints nothing.
    expect(findStash('', 'a'.repeat(40))).toBe(null);
    expect(findStash('\n', 'a'.repeat(40))).toBe(null);
  });

  it('ignores a line with no separator rather than reading it as a ref', () => {
    expect(findStash(listed('garbage', `stash@{0} ${'a'.repeat(40)}`), 'a'.repeat(40))).toBe('stash@{0}');
    expect(findStash('a'.repeat(40), 'a'.repeat(40))).toBe(null);
  });

  it('finds nothing when only somebody else\'s entries are there', () => {
    // Answering `stash@{0}` here is how a pop restores work nobody asked to restore.
    expect(findStash(listed(`stash@{0} ${'b'.repeat(40)}`), 'a'.repeat(40))).toBe(null);
  });
});

/** @covers REQ-SYN-012 */
describe('UT-SYN-012 — Pull All Repositories', () => {
  const state = (over = {}) => ({ detached: false, branch: 'main', upstream: 'origin/main', operation: 'none', ...over });

  it('pulls each from its own upstream with the Pull button\'s default, and names no remote', () => {
    expect(pullAllArgs('rebaseAutostash')).toEqual(['pull', '--progress', '--rebase', '--autostash']);
    expect(pullAllArgs('branchDefault')).toEqual(['pull', '--progress']);
  });

  it('skips a repository a pull cannot go on, and says why', () => {
    expect(pullSkipReason(state())).toBe(null);
    expect(render(pullSkipReason(state({ upstream: null })))).toBe('skipped: no upstream');
    expect(render(pullSkipReason(state({ detached: true, branch: null, upstream: null })))).toBe('skipped: detached HEAD');
    // An operation first: a rebase stopped part-way is also detached, and the rebase is the reason.
    expect(render(pullSkipReason(state({ operation: 'rebase', detached: true, branch: null })))).toBe('skipped: a rebase is in progress');
  });

  it('lists every repository in one notification: pulled, up to date, failed with git\'s reason, skipped', () => {
    const notification = summariseUpdate([
      ok('app', ['a.ts', 'b.ts']), ok('docs'), failed('sdk', 'fatal: could not read from remote\nmore'),
      { label: 'web', root: 'web', changed: [], skipped: pullSkipReason(state({ upstream: null })) },
    ], [], PULL_ALL_TITLES);
    expect(notification.detail.map(render)).toEqual([
      'app: 2 files', 'docs: already up to date', 'sdk: fatal: could not read from remote', 'web: skipped: no upstream',
    ]);
    expect(render(notification.message)).toBe('Partially Pulled in 4 repositories');
    expect(notification.severity).toBe('warning');
  });

  it('lists the repositories Cancel stopped as not pulled, not as failed', () => {
    const notification = summariseUpdate([ok('app'), { label: 'sdk', root: 'sdk', changed: [], cancelled: true }], [], PULL_ALL_TITLES);
    expect(notification.detail.map(render)).toEqual(['app: already up to date', 'sdk: not pulled: cancelled']);
    expect(notification.severity).toBe('info');
  });

  it('is no failure when a repository is only skipped', () => {
    const notification = summariseUpdate([ok('app'), { label: 'web', root: 'web', changed: [], skipped: pullSkipReason(state({ upstream: null })) }], [], PULL_ALL_TITLES);
    expect(notification.severity).toBe('info');
    expect(render(notification.message)).toBe('Pulled in 2 repositories');
    expect(render(summariseUpdate([failed('app', 'x')], [], PULL_ALL_TITLES).message)).toBe('Pull Failed — app');
  });
});

/** @covers REQ-SYN-013 */
describe('UT-SYN-013 — fetch and pull over all repositories, parallelSyncJobs at a time', () => {
  const live = () => new AbortController().signal;
  /** Each item waits for its own release, so the test decides the order in which they finish. */
  const held = (count) => Array.from({ length: count }, () => {
    let release;
    const released = new Promise((resolve) => (release = resolve));
    return { released, release: () => release() };
  });
  const turn = () => new Promise((resolve) => setImmediate(resolve));

  it('reads the setting as 4 by default, 1 to 16, whole numbers', () => {
    expect(DEFAULT_SYNC_JOBS).toBe(4);
    expect(MAX_SYNC_JOBS).toBe(16);
    expect(syncJobs(17)).toBe(16);
    expect(syncJobs(1000)).toBe(16);
    expect(syncJobs(Number.POSITIVE_INFINITY)).toBe(4);
    expect(syncJobs(undefined)).toBe(4);
    expect(syncJobs('8')).toBe(4);
    expect(syncJobs(Number.NaN)).toBe(4);
    expect(syncJobs(0)).toBe(1);
    expect(syncJobs(-3)).toBe(1);
    expect(syncJobs(2.7)).toBe(2);
    expect(syncJobs(16)).toBe(16);
  });

  it('declares the same default and bounds in the manifest', () => {
    const declared = settingProperties(manifest)['gongjubao.parallelSyncJobs'];
    expect([declared.default, declared.minimum, declared.maximum]).toEqual([DEFAULT_SYNC_JOBS, 1, MAX_SYNC_JOBS]);
  });

  it('never runs more than the limit at once, reaches it, and starts the next as one finishes', async () => {
    const gates = held(7);
    let running = 0;
    let peak = 0;
    const started = [];
    const all = eachBounded([0, 1, 2, 3, 4, 5, 6], 3, live(), async (item) => {
      started.push(item);
      running += 1;
      peak = Math.max(peak, running);
      await gates[item].released;
      running -= 1;
      return item;
    }, () => undefined);
    await turn();
    expect(started).toEqual([0, 1, 2]);
    gates[1].release();
    await turn();
    expect(started).toEqual([0, 1, 2, 3]);
    for (const gate of gates) gate.release();
    expect(await all).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(3);
  });

  it('with a limit of 1, one after another', async () => {
    let running = 0;
    let peak = 0;
    await eachBounded([1, 2, 3], 1, live(), async () => { running += 1; peak = Math.max(peak, running); await turn(); running -= 1; }, () => undefined);
    expect(peak).toBe(1);
  });

  it('returns the results in the items\' order, whatever order they finish in', async () => {
    const gates = held(4);
    const all = eachBounded([0, 1, 2, 3], 4, live(), async (item) => { await gates[item].released; return `r${item}`; }, () => undefined);
    for (const index of [3, 1, 0, 2]) { gates[index].release(); await turn(); }
    expect(await all).toEqual(['r0', 'r1', 'r2', 'r3']);
  });

  it('once cancelled, starts no other: the queued ones get the stopped row, or are left out', async () => {
    const controller = new AbortController();
    const gates = held(5);
    const started = [];
    const work = async (item) => { started.push(item); await gates[item].released; return controller.signal.aborted ? `cancelled ${item}` : `done ${item}`; };
    const listed = eachBounded([0, 1, 2, 3, 4], 2, controller.signal, work, (item) => `not started ${item}`);
    await turn();
    controller.abort();
    for (const gate of gates) gate.release();
    expect(await listed).toEqual(['cancelled 0', 'cancelled 1', 'not started 2', 'not started 3', 'not started 4']);
    expect(started).toEqual([0, 1]);

    const second = new AbortController();
    const left = eachBounded([0, 1, 2], 1, second.signal, async (item) => { second.abort(); return item; }, () => undefined);
    expect(await left).toEqual([0]);
  });

  it('lets one failure finish the others first, then rethrows the first item\'s error', async () => {
    const finished = [];
    const all = eachBounded([0, 1, 2, 3], 2, live(), async (item) => {
      await turn();
      if (item === 1 || item === 3) throw new Error(`boom ${item}`);
      finished.push(item);
      return item;
    }, () => undefined);
    await expect(all).rejects.toThrow('boom 1');
    expect(finished.sort()).toEqual([0, 2]);
  });

  it('runs the items sharing a store one after another, in their order, beside the others', async () => {
    // Linked worktrees of one repository share refs/remotes and refs/stash: two fetches there at once fail with
    // `cannot lock ref`, and two Update Project stashes take each other's entry. The control is the other store,
    // which still runs beside them.
    const items = [{ id: 'main', store: '/r/.git' }, { id: 'other', store: '/o/.git' }, { id: 'wt', store: '/r/.git' }, { id: 'wt2', store: '/r/.git' }];
    const gates = Object.fromEntries(items.map((item, index) => [item.id, held(items.length)[index]]));
    const running = new Map();
    const started = [];
    let overlap = false;
    const all = eachBounded(items, 4, live(), async (item) => {
      started.push(item.id);
      if ((running.get(item.store) ?? 0) > 0) overlap = true;
      running.set(item.store, (running.get(item.store) ?? 0) + 1);
      await gates[item.id].released;
      running.set(item.store, running.get(item.store) - 1);
      return item.id;
    }, () => undefined, (item) => item.store);
    await turn();
    expect(started).toEqual(['main', 'other']);
    gates.main.release();
    await turn();
    expect(started).toEqual(['main', 'other', 'wt']);
    for (const gate of Object.values(gates)) gate.release();
    expect(await all).toEqual(['main', 'other', 'wt', 'wt2']);
    expect(overlap).toBe(false);
  });

  it('keeps a failure in a store from stopping the next item of that store', async () => {
    const finished = [];
    const all = eachBounded([0, 1, 2], 2, live(), async (item) => {
      if (item === 0) throw new Error('boom 0');
      finished.push(item);
    }, () => undefined, () => 'one store');
    await expect(all).rejects.toThrow('boom 0');
    expect(finished).toEqual([1, 2]);
  });

  it('keys a linked worktree by its main checkout\'s git dir and a submodule by its superproject\'s', () => {
    expect(sharedStore('/w/app/.git')).toBe('/w/app/.git');
    expect(sharedStore('/w/app/.git/')).toBe('/w/app/.git');
    expect(sharedStore('/w/app/.git/modules/lib')).toBe('/w/app/.git');
    expect(sharedStore('/w/app/.git/modules/lib/modules/deep')).toBe('/w/app/.git');
    // A submodule checked out in a superproject worktree, of a worktree of a bare superproject, of a
    // `--separate-git-dir` one: none is keyed apart from its superproject.
    expect(sharedStore('/w/app/.git/worktrees/wt/modules/lib')).toBe('/w/app/.git');
    expect(sharedStore('/w/sb.git/worktrees/x/modules/lib')).toBe('/w/sb.git');
    expect(sharedStore('/w/sgd.git/modules/lib')).toBe('/w/sgd.git');
    // Windows: backslashes, and VS Code's lower-case drive letter against git's upper-case one.
    expect(sharedStore('C:\\w\\app\\.git\\modules\\lib')).toBe('C:/w/app/.git');
    expect(sharedStore('c:/w/app/.git')).toBe(sharedStore('C:/w/app/.git'));
    // The control: a repository that merely lives under a folder called modules is its own store.
    expect(sharedStore('/home/me/modules/repo/.git')).toBe('/home/me/modules/repo/.git');
    expect(sharedStore('/w/other/.git')).not.toBe(sharedStore('/w/app/.git'));
  });

  it('gives a main checkout opened through a symbolic link the same store as its worktree', async () => {
    // As git lays it out: the worktree's pointer and the main checkout's record hold the real path.
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'gongjubao-store-')));
    try {
      const real = join(base, 'real');
      const record = join(real, 'app', '.git', 'worktrees', 'wt');
      mkdirSync(record, { recursive: true });
      writeFileSync(join(real, 'app', '.git', 'HEAD'), 'ref: refs/heads/main\n');
      writeFileSync(join(record, 'commondir'), '../..\n');
      mkdirSync(join(real, 'wt'));
      writeFileSync(join(real, 'wt', '.git'), `gitdir: ${record}\n`);
      symlinkSync(real, join(base, 'link'));

      const main = resolveAt(nodeFileSystem, join(base, 'link', 'app'));
      const worktree = resolveAt(nodeFileSystem, join(real, 'wt'));
      // The control: discovery reports the two commonDirs differently, as opened.
      expect(main?.commonDir).toBe(`${join(base, 'link', 'app')}/.git`);
      expect(worktree?.commonDir).toBe(`${join(real, 'app')}/.git`);
      expect(await storeOf(main.commonDir)).toBe(await storeOf(worktree.commonDir));
      expect(await storeOf(main.commonDir)).not.toBe(await storeOf(join(base, 'elsewhere', '.git')));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
