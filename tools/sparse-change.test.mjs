/**
 * UT-BRN-069 — Change Sparse Folders…: the commands Apply runs, and the files it would take off the disk.
 *
 * The command lines and the guard's premises were run on git 2.56 in a scratch repository: `set --cone`
 * on a full linked worktree, `add` on a sparse one, a submodule left outside the cone, a nested worktree in it, and
 * an ignored file deleted when its folder left the set.
 */

import { describe, it, expect } from 'vitest';
import { added, changePlan, changeTally, folderChange, leavingPaths, narrows, stays, unchanged, wholeAboveCone, statusPaths, skipWorktreePaths } from '../src/core/branches/sparse-change.ts';
import { render } from './render.mjs';

/** @covers REQ-BRN-069 */
describe('UT-BRN-069 — Change Sparse Folders: the commands from the ticked folders, and the guard on what leaves the disk', () => {
  it('reads the skip-worktree entries of ls-files -v, assume-unchanged or not, and nothing else (gifix)', () => {
    expect(skipWorktreePaths('H README\0S app/core/a\0s app/with space\0h src/l\0')).toEqual(['app/core/a', 'app/with space']);
  });

  const nested = [
    { path: 'ext/sub', kind: 'submodule', root: '/r/ext/sub', keep: false },
    { path: 'tools/gen', kind: 'plain', root: '/r/tools/gen', keep: true },
    { path: 'vendor/sdk', kind: 'plain', root: '/r/vendor/sdk', keep: false },
  ];
  const form = { root: '/r', path: '/w', branch: 'feature', sparse: true, before: ['docs'], folders: ['docs'], nested, present: ['tools/gen'] };

  it('adds the folders that join a sparse worktree with `sparse-checkout add`, and nothing when nothing changes', () => {
    expect(unchanged(form)).toBe(true);
    expect(changePlan(form)).toEqual([]);
    expect(render(changeTally(form))).toBe('No change');
    const plan = changePlan({ ...form, folders: ['app/core', 'docs'] });
    expect(plan.map((command) => [command.cwd, command.args])).toEqual([['/w', ['sparse-checkout', 'add', '--end-of-options', 'app/core']]]);
    expect(render(plan[0].note)).toBe('Add app/core to the sparse set');
    expect(render(changeTally({ ...form, folders: ['app/core', 'docs'] }))).toBe('1 folder added');
  });

  it('sets the cone again when a folder leaves, the nested repository there kept in it', () => {
    const plan = changePlan({ ...form, before: ['app', 'docs'], folders: ['docs'] });
    expect(plan.map((command) => command.args)).toEqual([['sparse-checkout', 'set', '--cone', '--end-of-options', 'docs', 'tools/gen']]);
    expect(render(plan[0].note)).toBe('The checked folders only: app leaves the disk');
    expect(folderChange({ ...form, before: ['app', 'docs'], folders: ['docs'] })).toEqual({ removed: ['app'], joined: [] });
  });

  it('makes a full worktree sparse with `set`, even with the same folders', () => {
    const full = { ...form, sparse: false, before: [], folders: ['app', 'docs'] };
    expect(unchanged(full)).toBe(false);
    const plan = changePlan(full);
    expect(plan.map((command) => command.args)).toEqual([['sparse-checkout', 'set', '--cone', '--end-of-options', 'app', 'docs', 'tools/gen']]);
    expect(render(plan[0].note)).toMatch(/^Make the worktree sparse/);
    expect(render(changeTally(full))).toBe('Made sparse with 2 folders');
  });

  it('adds a checked nested repository as Create does, listing a plain one in the set; a submodule needs no set entry', () => {
    const more = { ...form, nested: nested.map((each) => ({ ...each, keep: true })) };
    expect(added(more).map((each) => each.path)).toEqual(['ext/sub', 'vendor/sdk']);
    const plan = changePlan(more, new Map([['vendor/sdk', 'tracking']]));
    expect(plan.map((command) => [command.cwd, command.args])).toEqual([
      ['/w', ['sparse-checkout', 'add', '--end-of-options', 'vendor/sdk']],
      ['/w', ['submodule', 'update', '--init', '--', 'ext/sub']],
      ['/r/vendor/sdk', ['worktree', 'add', '--track', '-b', 'feature', '--end-of-options', '/w/vendor/sdk', 'origin/feature']],
    ]);
    expect(render(changeTally(more))).toBe('2 nested repositories added');
    // Detached: no branch to give a nested repository, so none is added.
    expect(added({ ...more, branch: '' })).toEqual([]);
    expect(changePlan({ ...more, branch: '' })).toEqual([]);
  });

  it('keeps on the disk the top-level files, the files on the way to a set folder, and all under one', () => {
    const cone = ['app/core', 'docs'];
    expect(['top.txt', 'app/a.txt', 'app/core/c.txt', 'app/core/x/y.txt', 'docs/d.txt'].map((path) => stays(path, cone))).toEqual([true, true, true, true, true]);
    expect(['app/ui/u.txt', 'lib/l.txt', 'app/build/', 'node_modules/', 'docsx/a.txt'].map((path) => stays(path, cone))).toEqual([false, false, false, false, false]);
  });

  it('names the files with work in them that Apply would take off the disk, leaving out submodules and kept nested repositories', () => {
    const status = [' M app/ui/u.txt', '?? app/ui/new.txt', '!! app/core/build.log', ' M docs/d.txt', '!! tools/gen/', ' M ext/sub', '?? top.log', ''].join('\0');
    expect(leavingPaths(statusPaths(status), { ...form, folders: ['docs'] })).toEqual(['app/core/build.log', 'app/ui/new.txt', 'app/ui/u.txt']);
    expect(leavingPaths(statusPaths(status), { ...form, folders: ['app', 'docs'] })).toEqual([]);
    // The control: a nested repository not kept is named, as git would delete it.
    expect(leavingPaths(statusPaths(status), { ...form, folders: ['app', 'docs'], nested: nested.map((each) => ({ ...each, keep: false })) })).toEqual(['tools/gen/']);
  });

  it('asks for an ignored folder reported whole to be listed file by file when part of the cone is in it', () => {
    // `vendor/` ignored as a whole, `vendor/sdk` kept: the one line cannot say what in vendor/ leaves.
    const paths = statusPaths(['!! vendor/', '!! build/', '!! tools/', ''].join('\0'));
    const kept = { ...form, nested: nested.map((each) => ({ ...each, keep: each.path !== 'ext/sub' })) };
    expect(wholeAboveCone(paths, kept)).toEqual(['vendor/', 'tools/']);
    expect(wholeAboveCone(paths, form)).toEqual(['tools/']);
  });

  it('looks for work leaving only when Apply narrows: a full worktree made sparse, or a folder unchecked', () => {
    const sparse = { ...form, sparse: true, before: ['app/core', 'docs'] };
    expect(narrows({ ...sparse, folders: ['app/core', 'docs', 'tests'] })).toBe(false);
    expect(narrows({ ...sparse, folders: ['app/core'] })).toBe(true);
    expect(narrows({ ...sparse, sparse: false, folders: ['app/core', 'docs', 'tests'] })).toBe(true);
  });
});
