/**
 * The change map's marks, from the block list — UT-DIF-059 (REQ-DIF-059).
 *
 * @covers REQ-DIF-059
 */

import { describe, it, expect } from 'vitest';
import { mapMarks, mapSpan, lineAtMap, chunkBlocks, threeWayBlocks, mergeBlocks, mergedBlocks, baseBlocks, inOpenBox, MIN_MARK } from '../src/core/diff/change-map.ts';
import { mergeModel } from '../src/core/conflicts/merge3.ts';

/** @covers REQ-DIF-059 */
describe("UT-DIF-059 — the change map's marks, from the block list", () => {
  it('puts the acceptance case at 0.5 %, 45 % and 95 % of the strip', () => {
    const blocks = [9, 899, 1899].map((start) => ({ start, end: start + 1, kind: 'replace' }));
    const marks = mapMarks(blocks, 2000, 400);
    expect(marks.map((mark) => mark.top)).toHaveLength(3);
    [0.005, 0.45, 0.95].forEach((share, index) => expect(Math.abs(marks[index].top - share * 400)).toBeLessThanOrEqual(2));
    expect(marks.map((mark) => mark.kind)).toEqual(['replace', 'replace', 'replace']);
  });

  it('never draws a mark thinner than 2 px, and keeps the last one inside the strip', () => {
    expect(mapSpan(500, 501, 100_000, 400).height).toBe(MIN_MARK);
    // An insertion point holds no lines and is still marked.
    expect(mapSpan(10, 10, 100, 400).height).toBe(MIN_MARK);
    const last = mapSpan(99_999, 100_000, 100_000, 400);
    expect(last.top + last.height).toBeLessThanOrEqual(400);
    // The control: a long block is as tall as its share, not the minimum.
    expect(mapSpan(0, 50, 100, 400)).toEqual({ top: 0, height: 200 });
  });

  it('maps a click back to the line under it, clamped at both ends', () => {
    expect(lineAtMap(180, 2000, 400)).toBe(900);
    expect(lineAtMap(-5, 2000, 400)).toBe(0);
    expect(lineAtMap(900, 2000, 400)).toBe(2000);
    expect(lineAtMap(10, 2000, 0)).toBe(0);
  });

  it('turns diff chunks into blocks on the side asked for, an insert and a delete alike', () => {
    const chunks = [
      { kind: 'replace', a: [0, 2], b: [0, 3] },
      { kind: 'delete', a: [5, 7], b: [6, 6] },
      { kind: 'insert', a: [9, 9], b: [9, 11] },
    ];
    expect(chunkBlocks(chunks, 'b')).toEqual([
      { start: 0, end: 3, kind: 'replace' },
      { start: 6, end: 6, kind: 'delete' },
      { start: 9, end: 11, kind: 'insert' },
    ]);
    // REQ-DIF-105: a removed block keeps its own kind, for the removed mark.
    expect(chunkBlocks(chunks, 'a')[1]).toEqual({ start: 5, end: 7, kind: 'delete' });
  });

  it('maps the blocks of a 100 000-line file, one mark each', () => {
    // How long it takes (under a frame, 16 ms) is IT-DIF-059 under the `perf` label.
    const blocks = Array.from({ length: 2000 }, (_, index) => ({ start: index * 50, end: index * 50 + 3, kind: 'insert' }));
    const marks = mapMarks(blocks, 100_000, 800);
    expect(marks).toHaveLength(2000);
  });
  it('gives a mark only where and how it is drawn', () => {
    const [mark, conflict] = mapMarks([{ start: 1, end: 2, kind: 'insert' }, { start: 5, end: 6, kind: 'conflict', resolved: true }], 10, 100);
    expect(mark).toEqual({ kind: 'insert', top: 10, height: 10 });
    expect(conflict).toEqual({ kind: 'conflict', resolved: true, top: 50, height: 10 });
  });

  it('carries the three-pane view\'s left pair over to the right pane through the right pair\'s alignment', () => {
    // HEAD → Staged replaces Staged line 2; Staged → Local inserts two lines after Staged line 0.
    const left = [{ kind: 'replace', a: [2, 3], b: [2, 3] }];
    const right = [{ kind: 'insert', a: [1, 1], b: [1, 3] }];
    expect(threeWayBlocks([left, right])).toEqual([
      { start: 1, end: 3, kind: 'insert' },
      // Staged line 2 is Local line 4: two lines were inserted above it.
      { start: 4, end: 5, kind: 'replace' },
    ]);
    // The control: without the right pair's alignment the block would sit at its Staged line.
    expect(threeWayBlocks([left, []])).toEqual([{ start: 2, end: 3, kind: 'replace' }]);
  });

  it('gives each three-pane pane every change in its own lines', () => {
    const left = [{ kind: 'replace', a: [2, 3], b: [2, 3] }];
    const right = [{ kind: 'insert', a: [1, 1], b: [1, 3] }];
    // The right pane, as before (the default).
    expect(threeWayBlocks([left, right], 2)).toEqual(threeWayBlocks([left, right]));
    // The middle pane: both pairs on its side, no carrying.
    expect(threeWayBlocks([left, right], 1)).toEqual([
      { start: 2, end: 3, kind: 'replace' },
      { start: 1, end: 1, kind: 'insert' },
    ]);
    // The left pane: its own, and the right pair's carried back through the left pair (Staged 1 is HEAD 1).
    expect(threeWayBlocks([left, right], 0)).toEqual([
      { start: 2, end: 3, kind: 'replace' },
      { start: 1, end: 1, kind: 'insert' },
    ]);
    // The control: a left pair that shifts lines moves the carried block.
    expect(threeWayBlocks([[{ kind: 'delete', a: [0, 2], b: [0, 0] }], right], 0)).toEqual([
      { start: 0, end: 2, kind: 'delete' },
      { start: 3, end: 3, kind: 'insert' },
    ]);
  });

  it('marks the merge view\'s differences outside the open conflicts, and every conflict, dimmed once resolved', () => {
    const chunks = [
      { kind: 'replace', a: [2, 4], b: [2, 3] },
      { kind: 'replace', a: [10, 11], b: [9, 10] },
      { kind: 'insert', a: [20, 22], b: [20, 20] },
    ];
    const open = [[2, 3]];
    expect(inOpenBox(chunks[0], open)).toBe(true);
    expect(inOpenBox(chunks[1], open)).toBe(false);
    expect(mergeBlocks(chunks, open, [{ range: [2, 4], resolved: false }, { range: [30, 31], resolved: true }])).toEqual([
      { start: 10, end: 11, kind: 'replace' },
      { start: 20, end: 22, kind: 'insert' },
      { start: 2, end: 4, kind: 'conflict', resolved: false },
      { start: 30, end: 31, kind: 'conflict', resolved: true },
    ]);
  });

  it('marks the Merged column\'s differences from both sides outside the open conflicts, and every box', () => {
    const fromLeft = [{ kind: 'replace', a: [2, 4], b: [2, 3] }, { kind: 'insert', a: [8, 8], b: [8, 9] }];
    const fromRight = [{ kind: 'replace', a: [2, 3], b: [2, 3] }, { kind: 'delete', a: [15, 16], b: [14, 14] }];
    expect(mergedBlocks([fromLeft, fromRight], [[2, 3]], [{ range: [2, 3], resolved: false }, { range: [20, 21], resolved: true }])).toEqual([
      // In the merged lines (`b`); the chunks inside the open box are the box's.
      { start: 8, end: 9, kind: 'insert' },
      { start: 14, end: 14, kind: 'delete' },
      { start: 2, end: 3, kind: 'conflict', resolved: false },
      { start: 20, end: 21, kind: 'conflict', resolved: true },
    ]);
  });

  it('marks what each side changed from Base, in its lines', () => {
    expect(baseBlocks([[{ kind: 'replace', a: [4, 5], b: [4, 6] }], [{ kind: 'delete', a: [9, 10], b: [10, 10] }]])).toEqual([
      { start: 4, end: 5, kind: 'replace' },
      { start: 9, end: 10, kind: 'delete' },
    ]);
  });

  it("draws a conflict on Base over its base lines, in place of the sides' changes there, dimmed once resolved", () => {
    // Base a b c d e; ours changes b and adds after e, theirs changes b too: one conflict over base line 1,
    // and a conflict where both sides only add (after d), which is empty in Base's lines.
    const { infos } = mergeModel({ base: 'a\nb\nc\nd\ne', ours: 'a\nB1\nc\nd\nx\ne\nf', theirs: 'a\nB2\nc\nd\ny\ne' });
    expect(infos.map((info) => info.baseRange)).toEqual([[1, 2], [4, 4]]);
    const pairs = [[{ kind: 'replace', a: [1, 2], b: [1, 2] }, { kind: 'insert', a: [4, 4], b: [4, 5] }, { kind: 'insert', a: [5, 5], b: [6, 7] }],
      [{ kind: 'replace', a: [1, 2], b: [1, 2] }, { kind: 'insert', a: [4, 4], b: [4, 5] }]];
    const conflicts = [{ range: infos[0].baseRange, resolved: false }, { range: infos[1].baseRange, resolved: true }];
    // The open conflict's base lines are its mark; the resolved one dims and leaves the sides' marks drawn.
    expect(baseBlocks(pairs, [infos[0].baseRange], conflicts)).toEqual([
      { start: 4, end: 4, kind: 'insert' },
      { start: 5, end: 5, kind: 'insert' },
      { start: 4, end: 4, kind: 'insert' },
      { start: 1, end: 2, kind: 'conflict', resolved: false },
      { start: 4, end: 4, kind: 'conflict', resolved: true },
    ]);
  });
});
