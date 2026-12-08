/**
 * A revision expands its diff in place (REQ-HIS-032).
 *
 * @covers REQ-HIS-032
 */

import { describe, it, expect } from 'vitest';
import {
  changeArgs, reconcileExpansion, REVERSES, toggleExpansion,
} from '../src/core/history/accordion.ts';

const A = 'aaaaaaa';
const B = 'bbbbbbb';
const C = 'ccccccc';

describe('UT-HIS-032 — at most one revision is open', () => {
  it('opens a row that was closed', () => {
    expect(toggleExpansion(null, B)).toBe(B);
  });

  it('closes the same row when it is activated again', () => {
    // *"clicking on the history element again, this diff shall close again"*.
    expect(toggleExpansion(B, B)).toBeNull();
  });

  it('closes the open row when a different one is activated', () => {
    // The clause that makes this an accordion rather than a set of toggles: one step, not two.
    expect(toggleExpansion(B, C)).toBe(C);
  });

  it('walks the reporter\'s own sequence', () => {
    // Three revisions: open the second, close it, open the third — the acceptance verbatim.
    let open = null;
    open = toggleExpansion(open, B);
    expect(open).toBe(B);
    open = toggleExpansion(open, B);
    expect(open).toBeNull();
    open = toggleExpansion(open, C);
    expect(open).toBe(C);
    open = toggleExpansion(open, B);
    expect(open).toBe(B);
  });

  it('drops an expansion the new list no longer contains', () => {
    // The history re-runs when the file, the scope or the tab changes. A stale expansion would
    // render a diff under no row at all.
    expect(reconcileExpansion(B, [A, B, C])).toBe(B);
    expect(reconcileExpansion(B, [A, C])).toBeNull();
    expect(reconcileExpansion(null, [A])).toBeNull();
  });

});

describe('UT-HIS-032 — what the expanded diff shows and its two actions', () => {
  it('diffs the commit against its first parent', () => {
    // `<hash>^1 <hash>`, and the `^1` is the point: `git show` on a merge shows nothing by
    // default, which would render an empty accordion under a merge row and look broken.
    expect(changeArgs('abc1234', 'src/app.ts'))
      .toEqual(['diff', '--no-ext-diff', '--no-color', '--no-textconv', '--end-of-options', 'abc1234^1', 'abc1234', '--', 'src/app.ts']);
  });

  it('terminates its options, because a ref may begin with a dash', () => {
    expect(changeArgs('abc1234', 'src/app.ts')).toContain('--end-of-options');
    // The path comes after `--`, so a file named like a revision cannot be read as one.
    const args = changeArgs('abc1234', '-weird.ts');
    expect(args.indexOf('-weird.ts')).toBe(args.indexOf('--') + 1);
  });

  it('makes revert the reverse of cherry-pick, and nothing else', () => {
    // REQ-HIS-032 requires these to reuse REQ-DIF-043's apply rather than grow a second one,
    // so the only thing this layer decides is the direction.
    expect(REVERSES['cherry-pick']).toBe(false);
    expect(REVERSES.revert).toBe(true);
    expect(Object.keys(REVERSES).sort()).toEqual(['cherry-pick', 'revert']);
  });
});
