/**
 * UT-DIF-127 — the changes of all files as one list: which change and which file come next.
 *
 * @covers REQ-DIF-127, REQ-DIF-055
 *
 * The rows are built with the Changes view's own tree, so the order is the one on screen: sections first, folders
 * before files. A staged file moves to another section, and that must not change which file comes next.
 */

import { describe, it, expect } from 'vitest';
import { buildTree, filesIn, partlyStagedOnce } from '../src/core/changes/tree.ts';
import { filesFrom, filesToWalk, keepOrder } from '../src/core/changes/walk.ts';
import { nextChange } from '../src/core/diff/three-way-view.ts';

const row = (path, side = 'unstaged', extra = {}) => ({ path, side, repository: '', status: side === 'unversioned' ? 'unversioned' : 'modified', ...extra });
const list = (...entries) => filesToWalk(buildTree(partlyStagedOnce(entries), { showIgnored: true }).flatMap(filesIn));
const names = (files) => files.map((file) => file.label);
const at = (path, repository = '') => ({ repository, path });

/** @covers REQ-DIF-127 */
describe('UT-DIF-127 — the next file of the Changes list', () => {
  it('goes through the files as the view shows them: sections, folders, files', () => {
    const now = list(row('b.txt'), row('src/a.txt'), row('a.txt'), row('z.txt', 'staged'), row('new.txt', 'unversioned'));
    expect(names(now)).toEqual(['z.txt', 'src/a.txt', 'a.txt', 'b.txt', 'new.txt']);
    expect(names(filesFrom(now, now, at('a.txt'), 1))).toEqual(['b.txt', 'new.txt']);
    expect(names(filesFrom(now, now, at('a.txt'), -1))).toEqual(['src/a.txt', 'z.txt']);
    expect(filesFrom(now, now, at('new.txt'), 1)).toEqual([]);
    expect(filesFrom(now, now, at('not-here.txt'), 1)).toEqual([]);
  });

  it('keeps its place when the file moves to Staged, wholly or partly, or leaves the list', () => {
    const opened = list(row('a.txt'), row('b.txt'), row('c.txt'));
    for (const b of [[row('b.txt', 'staged')], [row('b.txt', 'staged'), row('b.txt')], []]) {
      const now = list(row('a.txt'), row('c.txt'), ...b);
      const order = keepOrder(opened, now);
      expect(names(filesFrom(order, now, at('b.txt'), 1)), JSON.stringify(b)).toEqual(['c.txt']);
      expect(names(filesFrom(order, now, at('b.txt'), -1)), JSON.stringify(b)).toEqual(['a.txt']);
    }
    // The control: in the order of now, b.txt is the first row, and a.txt would come after it again.
    const now = list(row('a.txt'), row('c.txt'), row('b.txt', 'staged'));
    expect(names(filesFrom(now, now, at('b.txt'), 1))).toEqual(['a.txt', 'c.txt']);
  });

  it('goes past a file that left the list, and takes a file that came to it where its row is', () => {
    const opened = list(row('a.txt'), row('c.txt'), row('d.txt'));
    const now = list(row('0.txt'), row('a.txt'), row('b.txt'), row('d.txt'));
    const order = keepOrder(opened, now);
    expect(names(order)).toEqual(['0.txt', 'a.txt', 'b.txt', 'c.txt', 'd.txt']);
    expect(names(filesFrom(order, now, at('a.txt'), 1))).toEqual(['b.txt', 'd.txt']);
    expect(names(filesFrom(order, now, at('d.txt'), -1))).toEqual(['b.txt', 'a.txt', '0.txt']);
  });

  it('matches by repository and path: the same path in two repositories is two files', () => {
    const now = list(row('one/a.txt', 'unstaged', { repository: 'one' }), row('two/a.txt', 'unstaged', { repository: 'two' }));
    expect(now.map((file) => [file.repository, file.path])).toEqual([['one', 'a.txt'], ['two', 'a.txt']]);
    expect(names(filesFrom(now, now, at('a.txt', 'one'), 1))).toEqual(['two/a.txt']);
    expect(names(filesFrom(now, now, at('a.txt', 'two'), 1))).toEqual([]);
  });

  it('knows from the row what is not opened, and what has nothing left to stage', () => {
    const now = list(row('conflict.txt', 'conflicts', { status: 'conflicted' }), row('lib', 'unstaged', { submodule: {} }),
      row('log.txt', 'ignored', { status: 'ignored' }), row('s.txt', 'staged'), row('part.txt', 'staged'), row('part.txt'), row('u.txt'),
      row('gone.txt', 'staged', { status: 'deleted' }), row('gone.txt', 'unversioned'));
    const by = Object.fromEntries(now.map((file) => [file.label, file]));
    expect([by['conflict.txt'].skip, by.lib.skip, by['log.txt'].skip, by['u.txt'].skip]).toEqual(['conflict', 'submodule', 'ignored', undefined]);
    expect([by['s.txt'].staged, by['part.txt'].staged, by['u.txt'].staged]).toEqual([true, false, false]);
    // Deleted in the index and there again, untracked: two rows, one file, and not all of it is staged.
    expect(now.filter((file) => file.label === 'gone.txt')).toHaveLength(1);
    expect(by['gone.txt'].staged).toBe(false);
  });
});

/** @covers REQ-DIF-127, REQ-DIF-055 */
describe('UT-DIF-127 — the next change of a file', () => {
  it('goes from the change last gone to, also when the caret cannot stand on its line', () => {
    // Lines added after "c", the last line, with no newline at its end: the change is at line 3, the caret stays at 2.
    const stops = [0, 3];
    expect(nextChange(stops, 2, 1, 1)).toBeNull();
    expect(nextChange(stops, 2, 1, -1)).toBe(0);
    // The control: from the caret's line the same press finds that change again, for ever.
    expect(nextChange(stops, 2, undefined, 1)).toBe(1);
  });

  it('goes from the caret once it was moved, and has no change past the ends', () => {
    expect(nextChange([2, 8], 5, undefined, 1)).toBe(1);
    expect(nextChange([2, 8], 5, undefined, -1)).toBe(0);
    expect(nextChange([2, 8], 8, undefined, 1)).toBeNull();
    expect(nextChange([2, 8], 2, 0, -1)).toBeNull();
    expect(nextChange([], 0, undefined, 1)).toBeNull();
  });
});
