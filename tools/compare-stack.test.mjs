/**
 * UT-DIF-114 — the Compare view's comparisons (REQ-DIF-114, DESIGN §11.6): the listing's git arguments,
 * the stack (newest first, the same comparison focused rather than added again, Change Ref…, Widen to Repository,
 * Close), a root's label and its rows as a tree or a list.
 */

import { describe, it, expect } from 'vitest';
import { listArgs, listingOf, open, close, changeRef, widen, rootLabel, rowsOf, comparisonId } from '../src/core/compare/stack.ts';

const ROOT = '/work/repo';
const files = (...paths) => paths.map((path) => ({ status: 'M', path }));
const of = (ref, folder, ...paths) => ({ root: ROOT, ref, ...(folder ? { folder } : {}), files: files(...paths) });

describe('UT-DIF-114 — the Compare view\'s comparisons', () => {
  /** @covers REQ-DIF-114 */
  it('lists tracked files against the ref, renames found, the ref past the options, the folder as a pathspec', () => {
    expect(listArgs('main')).toEqual(['diff', '--name-status', '-z', '-M', '--end-of-options', 'main', '--']);
    expect(listArgs('-x', 'src/ui')).toEqual(['diff', '--name-status', '-z', '-M', '--end-of-options', '-x', '--', 'src/ui']);
  });

  /** @covers REQ-DIF-114 */
  it('stacks newest first, and focuses the same ref and folder instead of adding it again', () => {
    let { stack, focus } = open([], of('main', undefined, 'a'));
    ({ stack, focus } = open(stack, of('v1', 'src', 'src/b')));
    expect(stack.map((each) => each.ref)).toEqual(['v1', 'main']);
    expect(focus).toBe(comparisonId(of('v1', 'src')));
    ({ stack, focus } = open(stack, of('main', undefined, 'a', 'c')));
    expect(stack.map((each) => each.ref)).toEqual(['v1', 'main']);
    expect(stack[1].files.map((each) => each.path)).toEqual(['a', 'c']);
    expect(focus).toBe(comparisonId(of('main')));
    // The same ref on another folder is another comparison.
    expect(open(stack, of('main', 'src', 'src/b')).stack).toHaveLength(3);
    expect(close(stack, comparisonId(of('v1', 'src'))).map((each) => each.ref)).toEqual(['main']);
  });

  /** @covers REQ-DIF-114 */
  it('changes a root\'s ref in place, and folds it into one already open', () => {
    const stack = [of('v1', 'src', 'src/b'), of('main', undefined, 'a')];
    const moved = changeRef(stack, comparisonId(stack[1]), 'v2', files('x'));
    expect(moved.stack.map((each) => each.ref)).toEqual(['v1', 'v2']);
    expect(moved.focus).toBe(comparisonId(of('v2')));
    // v1 on src changed to main, with main on src already open below it: this root goes, that one is focused.
    const both = [of('v1', 'src', 'src/b'), of('main', 'src', 'src/b')];
    const folded = changeRef(both, comparisonId(both[0]), 'main', files('src/b'));
    expect(folded.stack.map((each) => comparisonId(each))).toEqual([comparisonId(of('main', 'src'))]);
    expect(folded.focus).toBe(comparisonId(of('main', 'src')));
  });

  /** @covers REQ-DIF-114 */
  it('widens a folder\'s root to the repository, or into the whole-repository root of the same ref', () => {
    const stack = [of('main', 'src', 'src/b'), of('v1', undefined, 'a')];
    const wide = widen(stack, comparisonId(stack[0]), files('a', 'src/b'));
    expect(wide.stack[0]).toEqual(of('main', undefined, 'a', 'src/b'));
    expect(wide.focus).toBe(comparisonId(of('main')));
    const into = widen([of('main', 'src', 'src/b'), of('main', undefined, 'a')], comparisonId(of('main', 'src')), files('a'));
    expect(into.stack.map((each) => comparisonId(each))).toEqual([comparisonId(of('main'))]);
    // A root with no folder has nothing to widen.
    expect(widen(stack, comparisonId(stack[1]), files('z')).stack).toBe(stack);
  });

  /** @covers REQ-DIF-114 */
  it('labels a root with both sides, then its folder and count, and draws its files as a tree or a list', () => {
    expect(rootLabel(of('main', undefined, 'a', 'b'), 'Local')).toEqual({ label: 'main ↔ Local', description: '2 files' });
    // The count in the host's words: `1 file`, `nothing differs`.
    const words = (files) => (files === 0 ? 'nothing differs' : files === 1 ? '1 file' : `${files} files`);
    expect(rootLabel(of('v1', 'src/ui', 'src/ui/a'), 'Local', words)).toEqual({ label: 'v1 ↔ Local', description: 'src/ui · 1 file' });
    expect(rootLabel(of('v1', 'src/ui'), 'Local', words).description).toBe('src/ui · nothing differs');
    const comparison = { root: ROOT, ref: 'main', files: [{ status: 'M', path: 'src/a.ts' }, { status: 'R100', path: 'src/b.ts', from: 'old/b.ts' }, { status: 'D', path: 'c.ts' }] };
    const tree = rowsOf(comparison, false);
    expect(tree.map((node) => [node.kind, node.label])).toEqual([['directory', 'src'], ['file', 'c.ts']]);
    expect(tree[0].children.map((node) => [node.label, node.entry.status, node.entry.originalPath])).toEqual([['a.ts', 'modified', undefined], ['b.ts', 'renamed', 'old/b.ts']]);
    expect(tree[1].entry.status).toBe('deleted');
    const list = rowsOf(comparison, true);
    expect(list.map((node) => node.label)).toEqual(['c.ts', 'src/a.ts', 'src/b.ts']);
    // Two roots listing the same file keep apart.
    const other = rowsOf({ ...comparison, ref: 'v1' }, true);
    expect(new Set([...list, ...other].map((node) => node.id)).size).toBe(6);
  });

  /** @covers REQ-DIF-114 */
  it('carries a ref\'s comparisons from the Log and Compare with Remote: a commit on the right, a listing of its own', () => {
    const hash = 'a'.repeat(40);
    const parent = 'b'.repeat(40);
    // Compare with Remote: the remote branch against HEAD, both sides listed.
    const remote = { root: ROOT, ref: 'origin/main', right: 'HEAD', files: files('a') };
    expect(listingOf(remote)).toEqual(['diff', '--name-status', '-z', '-M', '--end-of-options', 'origin/main', 'HEAD', '--']);
    expect(rootLabel(remote, 'Local').label).toBe('origin/main ↔ HEAD');
    // A commit of the Log against the working tree lists what the commit touched, and is shortened in its label.
    const commit = { root: ROOT, ref: hash, listing: [parent, hash], files: files('a') };
    expect(listingOf(commit)).toEqual(['diff', '--name-status', '-z', '-M', '--end-of-options', parent, hash, '--']);
    expect(rootLabel(commit, 'Local').label).toBe('aaaaaaaa ↔ Local');
    // Three comparisons of one ref, each its own root; a whole-repository one keeps the id it had.
    const stack = [commit, remote, of('origin/main')].reduce((each, comparison) => open(each, comparison).stack, []);
    expect(stack).toHaveLength(3);
    expect(comparisonId(of('main'))).toBe(JSON.stringify([ROOT, 'main', '']));
    // Change Ref… drops the commit's own listing: the new ref is listed against the working tree.
    const changed = changeRef(stack, comparisonId(commit), 'main', files('z')).stack.find((each) => each.ref === 'main');
    expect(changed.listing).toBeUndefined();
    expect(listingOf(changed)).toEqual(listArgs('main'));
  });
});
