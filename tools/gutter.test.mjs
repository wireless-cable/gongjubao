/**
 * Gutter changes and Explorer decorations — UT-EDT-004, and the pure half of
 * REQ-EDT-002, REQ-EDT-003, REQ-EDT-020…022.
 *
 * @covers REQ-EDT-002, REQ-EDT-003, REQ-EDT-004, REQ-EDT-020, REQ-EDT-021, REQ-EDT-022
 */

import { describe, it, expect } from 'vitest';
import { parsePatch } from '../src/core/patch/parse.ts';
import {
  hunkRanges, hunkAt, nextHunk, previousHunk, previousContent,
} from '../src/core/gutter/hunks.ts';
import {
  decorate, propagates,
} from '../src/core/changes/decoration.ts';
import { CHANGE_ACTIONS, REQUIRED_STATUSES } from '../tests/integration/support/spec-tables.ts';

/** Real `git diff` output: three changes in a 60-line file. */
const THREE = parsePatch([
  'diff --git a/file.txt b/file.txt',
  'index 51ed5c4..f216e18 100644',
  '--- a/file.txt',
  '+++ b/file.txt',
  '@@ -3,7 +3,7 @@ line 1',
  ' line 2', ' line 3', ' line 4', '-line 5', '+line 5 CHANGED', ' line 6', ' line 7', ' line 8',
  '@@ -28,7 +28,7 @@ line 26',
  ' line 27', ' line 28', ' line 29', '-line 30', '+line 30 CHANGED', ' line 31', ' line 32', ' line 33',
  '@@ -53,7 +53,7 @@ line 51',
  ' line 52', ' line 53', ' line 54', '-line 55', '+line 55 CHANGED', ' line 56', ' line 57', ' line 58',
  '',
].join('\n'))[0];

/** A pure deletion: nothing added, so it occupies no editor line. */
const DELETION = parsePatch([
  'diff --git a/f.txt b/f.txt',
  'index aaa..bbb 100644',
  '--- a/f.txt',
  '+++ b/f.txt',
  '@@ -5,4 +5,3 @@',
  ' keep', '-gone', ' after', ' tail',
  '',
].join('\n'))[0];

describe('locating hunks in the editor', () => {
  it('gives each hunk its extent on the new side', () => {
    const ranges = hunkRanges(THREE);
    expect(ranges).toHaveLength(3);
    expect(ranges[0]).toMatchObject({ start: 3, end: 9, deletion: false });
    expect(ranges[1].start).toBe(28);
    expect(ranges[2].start).toBe(53);
  });

  it('anchors a pure deletion rather than highlighting an unrelated line', () => {
    // A hunk that only removes has no new-side line of its own; treating it as an
    // ordinary range would mark whatever now sits there.
    const [range] = hunkRanges(DELETION);
    expect(range.deletion).toBe(true);
    expect(range.start).toBe(range.end);
  });

  it('finds the hunk containing a line, and none outside one', () => {
    expect(hunkAt(THREE, 5)).toBe(THREE.hunks[0]);
    expect(hunkAt(THREE, 30)).toBe(THREE.hunks[1]);
    expect(hunkAt(THREE, 20)).toBeNull();
  });
});

/** @covers REQ-EDT-003 */
describe('UT-EDT-003 — change navigation', () => {
  it('moves to the next change', () => {
    expect(nextHunk(THREE, 1).start).toBe(3);
    expect(nextHunk(THREE, 5).start).toBe(28);
    expect(nextHunk(THREE, 30).start).toBe(53);
  });

  it('wraps at the end, so stepping never appears to stall', () => {
    expect(nextHunk(THREE, 60).start).toBe(3);
  });

  it('moves to the previous change, and wraps at the start', () => {
    expect(previousHunk(THREE, 30).start).toBe(3);
    expect(previousHunk(THREE, 60).start).toBe(53);
    expect(previousHunk(THREE, 1).start).toBe(53);
  });

  it('reports nothing when the file has no changes', () => {
    const clean = { ...THREE, hunks: [] };
    expect(nextHunk(clean, 1)).toBeNull();
    expect(previousHunk(clean, 1)).toBeNull();
  });
});

/** @covers REQ-EDT-004 */
describe('UT-EDT-004 — rollback reverts only the selected hunks', async () => {
  // Rollback asks `selectionFromRanges` which hunks a selection touches (it anchors a
  // deletion where it was); `hunksIntersecting`, which anchored it at the hunk's first context line,
  // is gone with its last caller.
  const { selectionFromRanges } = await import('../src/core/patch/build.ts');
  const touched = (ranges) => [...selectionFromRanges(THREE, ranges).hunks];

  it('takes the one hunk a selection sits inside', () => {
    // The acceptance: selecting lines inside one of three hunks reverts that hunk only.
    // The changed lines sit at new lines 6, 31 and 56 (each hunk opens with three context lines).
    expect(touched([{ start: 6, end: 6 }])).toEqual([THREE.hunks[0].index]);
  });

  it('takes several when the selection spans them', () => {
    expect(touched([{ start: 6, end: 31 }])).toHaveLength(2);
  });

  it('takes none when the selection lies between changes', () => {
    expect(touched([{ start: 15, end: 20 }])).toEqual([]);
  });

  it('handles several disjoint selections', () => {
    expect(touched([{ start: 6, end: 6 }, { start: 56, end: 56 }])).toHaveLength(2);
  });
});

/** @covers REQ-EDT-002 */
describe('UT-EDT-002 — the change popup offers four actions', () => {
  it('names all four, with the reference implementation\'s wording', () => {
    expect(CHANGE_ACTIONS.map((action) => action.title)).toEqual([
      'Rollback This Change', 'Show Diff for This Change', 'Copy Previous Content', 'Stage This Change',
    ]);
  });

  it('copies what the hunk replaced, not what replaced it', () => {
    const previous = previousContent(THREE.hunks[0]);
    expect(previous).toContain('line 5');
    expect(previous).not.toContain('CHANGED');
    // Context is part of the previous content; the added line is not.
    expect(previous.split('\n')).toHaveLength(7);
  });

  it('copies a deleted line as previous content', () => {
    expect(previousContent(DELETION.hunks[0])).toContain('gone');
  });
});

/** @covers REQ-EDT-020, REQ-EDT-021, REQ-EDT-022 */
describe('UT-EDT-020 / UT-EDT-021 / UT-EDT-022 — Explorer decorations', () => {
  it('uses the same badge vocabulary as the commit view', () => {
    // REQ-EDT-020 requires it explicitly, and one provider serves both surfaces.
    for (const status of REQUIRED_STATUSES) {
      expect(decorate(status).badge, status).toBeTruthy();
    }
  });

  it('makes a modified file and an untracked file visually distinct', () => {
    expect(decorate('modified').badge).not.toBe(decorate('unversioned').badge);
    expect(decorate('modified').colour).not.toBe(decorate('unversioned').colour);
  });

  it('marks the directories above a change, and not above an ignored file (UT-EDT-021)', () => {
    for (const status of REQUIRED_STATUSES.filter((s) => s !== 'ignored')) expect(propagates(status)).toBe(true);
    expect(propagates('ignored')).toBe(false);
  });

  it('decorates ignored files distinctly from untracked ones', () => {
    // REQ-EDT-022 is explicit that ignored must not read as untracked.
    expect(decorate('ignored').badge).not.toBe(decorate('unversioned').badge);
    expect(decorate('ignored').colour).toBe('gitDecoration.ignoredResourceForeground');
  });
});
