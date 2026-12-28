/**
 * Pull with rebase over several repositories as one run, the pure half — UT-SYN-014.
 *
 * @covers REQ-SYN-014
 *
 * What a Cancel runs in one repository to put it back where it was before the run, or why it leaves it alone; and
 * which repositories still hold a conflict, which keeps Continue from running. IT-SYN-014 runs these steps against
 * real repositories.
 */

import { describe, it, expect } from 'vitest';
import { restoreSteps, unresolvedRows, isRebaseRun, RECORD_ARGS, treesArgs, markerFiles, overwrittenUntracked, stashChange, strandedAutostash } from '../src/core/sync/rebase-run.ts';

const BEFORE = 'a'.repeat(40);
const AFTER = 'b'.repeat(40);
const SNAP = 'c'.repeat(40);
const NOW_SNAP = 'd'.repeat(40);

const start = (over = {}) => ({ ref: 'refs/heads/main', head: BEFORE, snapshot: SNAP, trees: 't1 i1', ...over });
const now = (over = {}) => ({ ref: 'refs/heads/main', head: AFTER, snapshot: NOW_SNAP, trees: 't2 i2', ...over });

describe('UT-SYN-014 — pull with rebase over several repositories as one run', () => {
  it('runs as one run only for a pull that rebases', () => {
    expect(isRebaseRun(['pull', '--progress', '--rebase', '--autostash'])).toBe(true);
    expect(isRebaseRun(['pull', '--progress', '--no-rebase'])).toBe(false);
    expect(isRebaseRun(['pull', '--progress'])).toBe(false);
  });

  it('records the branch, the commit, the upstream, a snapshot of the work and the stash list', () => {
    expect(RECORD_ARGS).toEqual({
      ref: ['symbolic-ref', '-q', 'HEAD'],
      head: ['rev-parse', '--verify', '--quiet', 'HEAD'],
      upstream: ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
      snapshot: ['stash', 'create'],
      stashes: ['stash', 'list', '-z', '--format=%H%x00%gs'],
    });
    // Two revisions: `--verify` takes exactly one, and with two it fails, which read as "no work" (IT-SYN-014 found it).
    expect(treesArgs(SNAP)).toEqual(['rev-parse', `${SNAP}^{tree}`, `${SNAP}^2^{tree}`]);
  });

  it('puts a finished repository back: keeps the new tip and the work found, moves the branch only from that tip, resets, applies the snapshot', () => {
    const steps = restoreSteps(start(), { head: AFTER, trees: 't2 i2' }, now());
    expect(steps).toEqual({ keep: [AFTER, NOW_SNAP], steps: [
      ['update-ref', '-m', 'gongjubao: cancel pull', 'refs/heads/main', BEFORE, AFTER],
      ['reset', '--hard', '-q', '--no-recurse-submodules', BEFORE],
      ['stash', 'apply', '--index', '-q', SNAP],
    ] });
  });

  it('with no work before the run, applies nothing; with no work now, keeps nothing', () => {
    const steps = restoreSteps(start({ snapshot: '', trees: '' }), { head: AFTER, trees: '' }, now({ snapshot: '', trees: '' }));
    expect(steps).toEqual({ keep: [AFTER], steps: [
      ['update-ref', '-m', 'gongjubao: cancel pull', 'refs/heads/main', BEFORE, AFTER],
      ['reset', '--hard', '-q', '--no-recurse-submodules', BEFORE],
    ] });
  });

  it('does nothing where nothing moved and the work is as it was', () => {
    expect(restoreSteps(start(), { head: BEFORE, trees: 't1 i1' }, now({ head: BEFORE, trees: 't1 i1' }))).toEqual({ keep: [], steps: [] });
  });

  it('after an abort (no finish recorded) restores the work exactly when the abort left it unstaged', () => {
    const steps = restoreSteps(start(), null, now({ head: BEFORE, trees: 't1 i0' }));
    expect(steps).toEqual({ keep: [NOW_SNAP], steps: [
      ['reset', '--hard', '-q', '--no-recurse-submodules', BEFORE],
      ['stash', 'apply', '--index', '-q', SNAP],
    ] });
  });

  it('leaves a repository alone, and says why, when it is not as the run left it', () => {
    const why = (result) => result.refused?.message;
    expect(why(restoreSteps(start(), { head: AFTER, trees: 't2 i2' }, now({ ref: 'refs/heads/other' }))))
      .toBe('another branch is checked out ({0})');
    expect(why(restoreSteps(start(), { head: AFTER, trees: 't2 i2' }, now({ head: 'e'.repeat(40) }))))
      .toBe('its branch moved after the pull, to {0}');
    expect(why(restoreSteps(start(), { head: AFTER, trees: 't2 i2' }, now({ trees: 't3 i2' }))))
      .toBe('its files changed after the pull');
    expect(why(restoreSteps(start(), null, now()))).toBe('the abort left it at {0}, not where it was');
    expect(why(restoreSteps(start({ ref: null }), { head: AFTER, trees: 't2 i2' }, now({ ref: null }))))
      .toBe('it was on no branch');
  });

  it('keeps Continue back while any repository holds a conflict, and names each', () => {
    expect(unresolvedRows([{ label: 'app', conflicted: [] }, { label: 'sdk', conflicted: ['a.txt'] }, { label: 'docs', conflicted: ['b.txt', 'c.txt'] }]))
      .toEqual(['sdk: a.txt', 'docs: b.txt, c.txt']);
    expect(unresolvedRows([{ label: 'sdk', conflicted: [] }])).toEqual([]);
  });

  it('finds the untracked paths a reset would overwrite: the path, a file in place of its directory, a directory over files', () => {
    const tracked = ['other', 'a', 'd/x', 'keep'].join('\0');
    expect(overwrittenUntracked(['other', 'new', 'a/b', 'd/', 'e/'].join('\0') + '\0', tracked)).toEqual(['other', 'a/b', 'd/']);
    expect(overwrittenUntracked('', tracked)).toEqual([]);
  });

  it('names the staged files that still hold conflict markers, once each', () => {
    expect(markerFiles('conflict.txt:1: leftover conflict marker\nconflict.txt:3: leftover conflict marker\nsrc/a.ts:2: trailing whitespace.\n+x \n'))
      .toEqual(['conflict.txt']);
  });

  it('tells git\'s autostash from a stash entry somebody added', () => {
    const [a, b, c] = ['aa', 'bb', 'cc'].map((each) => each.repeat(20));
    const list = (...entries) => entries.map(([hash, text]) => `${hash}\0${text}\0`).join('');
    const before = list([a, 'WIP on main: x']);
    expect(stashChange(before, before)).toBeNull();
    expect(stashChange(before, list([b, 'autostash']) + before)?.message).toBe('git kept its autostash {0}, which it could not apply, in the stash list (git stash apply {0})');
    expect(stashChange(before, list([c, 'On main: mine']) + before)?.message).toBe('a stash entry was added during the pull');
    expect(stashChange(before, '')?.message).toBe('a stash entry was removed during the pull');
    expect(strandedAutostash('', list([b, 'autostash']))).toBe(b);
    expect(strandedAutostash(before, list([b, 'autostash']) + before)).toBe(b);
    // A stash somebody made, whose message ends with the same word or copies an entry.
    for (const text of ['On main: mine', 'On main: autostash', `On main: x\n${b} autostash`]) {
      expect(strandedAutostash('', list([c, text])), text).toBeNull();
      expect(stashChange('', list([c, text]))?.message, text).toBe('a stash entry was added during the pull');
    }
  });

  it('finds an untracked file or symbolic link where the old commit tracks a directory', () => {
    const tracked = ['d/x', 'sub/deep/y', 'keep'].join('\0');
    // A file `d` and a link `d` read the same in `ls-files -o`: no slash, since git sees no directory.
    expect(overwrittenUntracked('d\0', tracked)).toEqual(['d']);
    expect(overwrittenUntracked('sub\0', tracked)).toEqual(['sub']);
    expect(overwrittenUntracked('su\0od d\0', tracked)).toEqual([]);
  });

  it('compares names without case when core.ignorecase is true', () => {
    expect(overwrittenUntracked('CASE\0', 'Case', true)).toEqual(['CASE']);
    expect(overwrittenUntracked('D\0', 'd/x', true)).toEqual(['D']);
    expect(overwrittenUntracked('CASE\0', 'Case')).toEqual([]);
  });
});
