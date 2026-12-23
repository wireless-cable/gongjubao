/**
 * UT-DIF-105, UT-DIF-100 and UT-DIF-129 — which kind a block's lines and its insertion line take, which
 * characters of a changed line stand out, and the line too long to compare within itself.
 *
 * @covers REQ-DIF-105, REQ-DIF-100, REQ-DIF-108, REQ-DIF-123
 *
 * The colours themselves are the theme's (E2E-DIF-105 reads them in a window); this pins the classes
 * that pick them: a line only on the old side is removed, only on the new side added, a replaced one
 * changed, and the insertion line takes the kind of the lines the other side has.
 */

import { describe, it, expect } from 'vitest';
import { lineClass, gapClass, changedSpan, changedRanges, pairLines, blockMarks, longChangedLine, offsetsOf, MAX_MARKED_LINE, PAIR_CHARS } from '../src/core/diff/kinds.ts';

describe('UT-DIF-105 — a block\'s lines and its insertion line, by kind', () => {
  const removed = { kind: 'delete', a: [1, 2], b: [1, 1] };
  const added = { kind: 'insert', a: [4, 4], b: [3, 5] };
  const changed = { kind: 'replace', a: [2, 3], b: [2, 3] };

  it('colours a line by its block\'s kind, on the side that holds it', () => {
    expect([lineClass(removed), lineClass(added), lineClass(changed)]).toEqual(['tw-delete', 'tw-insert', 'tw-replace']);
  });

  it('draws the insertion line, on the side that lacks the lines, in their kind\'s colour', () => {
    // The new side lacks a removed line: its insertion line is the removed colour; the old side lacks an added one.
    expect([gapClass(removed), gapClass(added)]).toEqual(['tw-gap-delete', 'tw-gap-insert']);
  });

  it('tints a merge view side by kind against the merged text, a conflict in its own colour', async () => {
    const { sideMarks, wordMarks } = await import('../src/webview/merge-marks.ts');
    const { Text } = await import('@codemirror/state');
    // The side against the merged column: line 1 only on the side (added), line 3 changed, the merged
    // text's own line before the side's line 5 (the side's insertion line, removed), line 6 in a conflict.
    const doc = Text.of(['keep', 'extra', 'keep', 'port = 8080;', 'keep', 'tail', 'clash']);
    const chunks = [{ kind: 'delete', a: [1, 2], b: [1, 1] }, { kind: 'replace', a: [3, 4], b: [2, 3] },
      { kind: 'insert', a: [5, 5], b: [4, 5] }, { kind: 'replace', a: [6, 7], b: [6, 7] }];
    const classes = sideMarks(doc, [0, 7], new Set([6]), chunks)
      .map((range) => [doc.lineAt(range.from).number - 1, range.value.spec.class]);
    expect(classes).toEqual([[1, 'tw-insert tw-first tw-last'], [3, 'tw-replace tw-new tw-first tw-last'], [5, 'tw-gap-above tw-gap-delete'], [6, 'tw-conflict tw-first tw-last']]);
    const merged = ['keep', 'keep', 'port = 9090;', 'keep', 'new', 'tail', 'other'];
    const words = wordMarks(doc, [0, 7], chunks, merged)
      .map((range) => [doc.sliceString(range.from, range.to), range.value.spec.class]);
    expect(words).toContainEqual(['808', 'tw-text-inserted']);
    // Inside an open conflict the conflict colour stands alone; its characters are marked once it is resolved.
    expect(words).toContainEqual(['', 'tw-text-inserted']); // `clash`, in no pair: a whole-line class
    expect(wordMarks(doc, [0, 7], chunks, merged, new Set([6])).map((range) => doc.sliceString(range.from, range.to))).toEqual(['808']);
  });
});

describe('UT-DIF-100 — the changed characters of a changed line', () => {
  it('is the stretch between the common start and the common end, on each side', () => {
    expect(changedSpan('port = 8080;', 'port = 9090;')).toEqual({ a: [7, 10], b: [7, 10] });
    expect(changedSpan('const a = 1;', 'const ab = 1;')).toEqual({ a: [7, 7], b: [7, 8] });
  });

  it('marks nothing on a line that did not change, and all of a line that has nothing in common', () => {
    expect(changedSpan('same', 'same')).toBeNull();
    expect(changedSpan('abc', 'xyz')).toEqual({ a: [0, 3], b: [0, 3] });
  });

  it('does not let the common start and end overlap on a repeated character', () => {
    expect(changedSpan('aa', 'aaa')).toEqual({ a: [2, 2], b: [2, 3] });
  });
});

describe('UT-DIF-129 — a changed line too long to compare within itself', () => {
  it('marks a changed line of 40 000 characters whole at once (the control: main tokenised it, quadratic, for seconds)', () => {
    const old = 'k1,'.repeat(13_334);
    const edited = `${old.slice(0, 20_000)}X${old.slice(20_001)}`;
    const started = performance.now();
    expect(changedRanges(old, edited)).toEqual({ a: [[0, old.length]], b: [[0, edited.length]] });
    expect(blockMarks([old], [edited])).toEqual({ a: ['whole'], b: ['whole'] });
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('cuts off at MAX_MARKED_LINE + 1 characters: that line is marked whole', () => {
    const line = 'a'.repeat(MAX_MARKED_LINE - 3);
    expect(changedRanges(`${line}8080`, `${line}9090`)).toEqual({ a: [[0, MAX_MARKED_LINE + 1]], b: [[0, MAX_MARKED_LINE + 1]] });
    expect(blockMarks([`${line}8080`], [`${line}9090`])).toEqual({ a: ['whole'], b: ['whole'] });
  });

  it('finds the token offsets in linear time: 50 000 tokens at once (a copy per token took seconds)', () => {
    const tokens = Array.from({ length: 50_000 }, (_, i) => (i % 2 ? ',' : 'k1'));
    const started = performance.now();
    const offsets = offsetsOf(tokens);
    expect(performance.now() - started).toBeLessThan(50);
    expect([offsets.length, offsets[1], offsets[2], offsets.at(-1)]).toEqual([50_001, 2, 3, 75_000]);
  });

  it('pairs a block over PAIR_CHARS characters by offset, its lines just under the cutoff, at once', () => {
    // 30 lines of 9 999 characters a side: 600 000 characters, 900 likeness pairs of long lines before the budget.
    const a = Array.from({ length: 30 }, (_, i) => `${i}`.padEnd(MAX_MARKED_LINE - 1, ' word'));
    const b = a.map((line) => `X${line.slice(1)}`);
    expect(30 * 2 * (MAX_MARKED_LINE - 1)).toBeGreaterThan(PAIR_CHARS);
    const started = performance.now();
    expect(pairLines(a, b)).toEqual(a.map((_, i) => [i, i]));
    expect(performance.now() - started).toBeLessThan(200);
    // Under the budget the block is still paired by likeness: the deleted first line pairs with none.
    expect(pairLines(['gone away', 'kept line', 'also kept'], ['kept line', 'also kept'])).toEqual([[1, 0], [2, 1]]);
  });

  it('does not compare within a changed line over MAX_MARKED_LINE characters: the line is marked whole, at once', () => {
    // A minified file: one line of 1.2 million characters, about 600 000 tokens, changed in three places.
    const old = 'k1,'.repeat(400_000);
    const edited = `${old.slice(0, 1000)}X${old.slice(1001, 600_000)}Y${old.slice(600_001, 1_199_000)}Z${old.slice(1_199_001)}`;
    const started = performance.now();
    expect(blockMarks([old], [edited])).toEqual({ a: ['whole'], b: ['whole'] });
    expect(changedRanges(old, edited)).toEqual({ a: [[0, old.length]], b: [[0, edited.length]] });
    expect(pairLines(['short', old], ['short', edited])).toEqual([[0, 0], [1, 1]]);
    expect(longChangedLine([{ kind: 'replace', a: [0, 1], b: [0, 1] }], [old], [edited])).toBe(1);
    // Linear work only: the token diff of these two lines did not end in minutes.
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('still compares within a line of exactly MAX_MARKED_LINE characters, and names no long line then', () => {
    const line = 'a'.repeat(MAX_MARKED_LINE - 4);
    expect(changedRanges(`${line}8080`, `${line}9090`)).toEqual({ a: [[MAX_MARKED_LINE - 4, MAX_MARKED_LINE - 1]], b: [[MAX_MARKED_LINE - 4, MAX_MARKED_LINE - 1]] });
    expect(longChangedLine([{ kind: 'replace', a: [0, 1], b: [0, 1] }], [`${line}8080`], [`${line}9090`])).toBeNull();
    // A long line in a block of only added lines is not compared within at all, and is not named.
    expect(longChangedLine([{ kind: 'insert', a: [0, 0], b: [0, 1] }], [], ['x'.repeat(MAX_MARKED_LINE + 1)])).toBeNull();
  });
});

describe('UT-DIF-108 — a changed block\'s lines paired by likeness, only what changed marked', () => {
  // A block with the first line deleted, the next three shifted left, `item` renamed `entry` in them.
  const old = ['    // add each price', '    for (const item of items) {', '      sum += item.price;', '    }'];
  const now = ['  for (const entry of items) {', '    sum += entry.price;', '  }'];

  it('pairs each line with the line it became, the deleted one with none', () => {
    expect(pairLines(old, now)).toEqual([[1, 0], [2, 1], [3, 2]]); // before: by offset, [0, 0], [1, 1], [2, 2]
  });

  it('marks the indentation and the renamed variable, and the deleted line whole', () => {
    const marked = (lines, ranges) => ranges.map((each, i) => each === 'whole' ? [lines[i]] : each.map(([from, to]) => lines[i].slice(from, to)));
    const ranges = blockMarks(old, now);
    expect(marked(old, ranges.a)).toEqual([['    // add each price'], ['    ', 'item'], ['      ', 'item'], ['    ']]);
    expect(marked(now, ranges.b)).toEqual([['  ', 'entry'], ['    ', 'entry'], ['  ']]);
  });

  it('narrows a word replaced by one word to the characters that differ, and marks a whitespace run whole', () => {
    expect(changedRanges('port = 8080;', 'port = 9090;')).toEqual({ a: [[7, 10]], b: [[7, 10]] });
    expect(changedRanges('a  b', 'a b')).toEqual({ a: [[1, 3]], b: [[1, 2]] });
    expect(changedRanges('same', 'same')).toEqual({ a: [], b: [] });
    // Two edits apart are two marks, the text between them unmarked (before: one stretch over both).
    expect(changedRanges('f(a, b)', 'f(x, y)')).toEqual({ a: [[2, 3], [5, 6]], b: [[2, 3], [5, 6]] });
  });

  it('marks the merge view\'s side the same way against the merged text, the block of unequal lengths included', async () => {
    const { wordMarks } = await import('../src/webview/merge-marks.ts');
    const { Text } = await import('@codemirror/state');
    // The side holds the old block, the merged text the new one: a replaced block of four lines against three.
    const doc = Text.of(['{', ...old, '}']);
    const merged = ['{', ...now, '}'];
    const marks = wordMarks(doc, [0, 6], [{ kind: 'replace', a: [1, 5], b: [1, 4] }], merged)
      .map((range) => [doc.lineAt(range.from).number - 1, doc.sliceString(range.from, range.to)]);
    // Before: nothing, a block of unequal lengths was not marked at all.
    // The deleted line whole, as a whole-line class (REQ-DIF-123).
    expect(marks).toEqual([[1, ''], [2, '    '], [2, 'item'], [3, '      '], [3, 'item'], [4, '    ']]);
  });

  it('keeps the offset pairing where the lines are alike at their offsets, and pairs nothing that is not alike', () => {
    expect(pairLines(['port = 8080;', 'host = a;'], ['port = 9090;', 'host = b;'])).toEqual([[0, 0], [1, 1]]);
    expect(pairLines(['alpha beta gamma'], ['delta epsilon'])).toEqual([]);
    expect(blockMarks(['alpha beta gamma'], ['delta epsilon'])).toEqual({ a: ['whole'], b: ['whole'] });
  });
});

describe('UT-DIF-123 — continuous, rounded blocks in the diff editor\'s colours', () => {
  // A changed block (one paired line, three in no pair) and an added block of three lines.
  const old = ['keep 1', 'total = 0;', 'keep 3', 'keep 4'];
  const now = ['keep 1', 'total = 1;', 'alpha beta gamma', 'delta epsilon', 'zeta eta theta', 'keep 3', 'added one', 'added two', 'added three', 'keep 4'];
  const chunks = [{ kind: 'replace', a: [1, 2], b: [1, 5] }, { kind: 'insert', a: [3, 3], b: [6, 9] }];
  /** Each decorated line: its zero-based number, its classes, and the text of its character marks. */
  const shape = (doc, set) => {
    const lines = new Map();
    const at = (from) => { const n = doc.lineAt(from).number - 1; if (!lines.has(n)) lines.set(n, { classes: '', marks: [] }); return lines.get(n); };
    set.between(0, doc.length, (from, to, value) => {
      if (value.spec.class && from === to && !value.spec.widget) at(from).classes = [at(from).classes, value.spec.class].filter(Boolean).join(' ');
      else at(from).marks.push(`${doc.sliceString(from, to)}|${value.spec.class}`);
    });
    return [...lines].map(([n, { classes, marks }]) => [n, classes, marks]);
  };

  it('colours a changed line by its side, marks a line in no pair as a whole line, and names each block\'s first and last line', async () => {
    const { decorationsFor } = await import('../src/webview/side-by-side-marks.ts');
    const { Text } = await import('@codemirror/state');
    const docB = Text.of(now);
    expect(shape(docB, decorationsFor(docB, 'b', chunks, old))).toEqual([
      [1, 'tw-replace tw-new tw-first', ['1|tw-text-inserted']],
      [2, 'tw-replace tw-new tw-text-inserted', []],
      [3, 'tw-replace tw-new tw-text-inserted', []],
      [4, 'tw-replace tw-new tw-last tw-text-inserted', []],
      [6, 'tw-insert tw-first', []],
      [7, 'tw-insert', []],
      [8, 'tw-insert tw-last', []],
    ]);
    const docA = Text.of(old);
    expect(shape(docA, decorationsFor(docA, 'a', chunks, now))).toEqual([
      [1, 'tw-replace tw-old tw-first tw-last', ['0|tw-text-removed']],
      [3, 'tw-gap-above tw-gap-insert', []],
    ]);
  });

  it('does the same on a merge view side against the merged text, an open conflict included', async () => {
    const { sideMarks, wordMarks } = await import('../src/webview/merge-marks.ts');
    const { Text } = await import('@codemirror/state');
    const doc = Text.of(now);
    const lines = (ranges) => ranges.map((range) => [doc.lineAt(range.from).number - 1, range.value.spec.class, doc.sliceString(range.from, range.to)]);
    // The side holds the new text, the merged column the old one; the side's last line in an open conflict.
    expect(lines(sideMarks(doc, [0, 10], new Set([9]), chunks.map(({ kind, a, b }) => ({ kind: kind === 'insert' ? 'delete' : kind, a: b, b: a }))))).toEqual([
      [1, 'tw-replace tw-new tw-first', ''],
      [2, 'tw-replace tw-new', ''],
      [3, 'tw-replace tw-new', ''],
      [4, 'tw-replace tw-new tw-last', ''],
      [6, 'tw-insert tw-first', ''],
      [7, 'tw-insert', ''],
      [8, 'tw-insert tw-last', ''],
      [9, 'tw-conflict tw-first tw-last', ''],
    ]);
    const words = lines(wordMarks(doc, [0, 10], [{ kind: 'replace', a: [1, 5], b: [1, 2] }], old));
    expect(words).toEqual([[1, 'tw-text-inserted', '1'], [2, 'tw-text-inserted', ''], [3, 'tw-text-inserted', ''], [4, 'tw-text-inserted', '']]);
  });

  it('draws highlights that touch from one line to the next as one closed shape, every outer corner rounded', async () => {
    const { shapeOutlines } = await import('../src/core/diff/shapes.ts');
    const box = (left, right, top) => ({ left, right, top, bottom: top + 10 });
    // Alone: four corners, each cut by 4 and bent through the corner.
    expect(shapeOutlines([box(0, 10, 0)])).toEqual(['M0 4Q0 0 4 0L6 0Q10 0 10 4L10 6Q10 10 6 10L4 10Q0 10 0 6Z']);
    // The same width on two lines: one shape, square where they meet (the sides run on).
    expect(shapeOutlines([box(0, 10, 0), box(0, 10, 10)])).toEqual(['M0 4Q0 0 4 0L6 0Q10 0 10 4L10 16Q10 20 6 20L4 20Q0 20 0 16Z']);
    // A staircase: a narrow mark over a wider one. The step's outer corner (10, 10) bends outward, a fillet, and the
    // wide part's corner (30, 10) is rounded: one closed outline, no open edge.
    expect(shapeOutlines([box(0, 10, 0), box(0, 30, 10)]))
      .toEqual(['M0 4Q0 0 4 0L6 0Q10 0 10 4L10 6Q10 10 14 10L26 10Q30 10 30 14L30 16Q30 20 26 20L4 20Q0 20 0 16Z']);
    // A mark that touches nothing below, beside a shape: two shapes. Boxes of one row that meet are one span.
    expect(shapeOutlines([box(10, 20, 0), box(0, 15, 10), box(15, 30, 10), box(40, 50, 10)])).toHaveLength(2);
    // Rows that do not meet are apart; empty boxes are nothing.
    expect(shapeOutlines([box(0, 10, 0), box(0, 10, 11), box(5, 5, 30)])).toHaveLength(2);
  });

  it('leaves out boxes that are not finite, and gives no shapes past MAX_BOXES boxes', async () => {
    const { shapeOutlines, MAX_BOXES } = await import('../src/core/diff/shapes.ts');
    const box = (left, right, top) => ({ left, right, top, bottom: top + 10 });
    // Before: an infinite or NaN coordinate went into the path as "NaN" and "Infinity".
    expect(shapeOutlines([box(0, Infinity, 0), box(NaN, 5, 0), { ...box(0, 5, 0), bottom: -Infinity }, box(0, 10, 20)]))
      .toEqual(shapeOutlines([box(0, 10, 20)]));
    // Before: 250 000 boxes took 0.5 s per redraw. Past the limit the page paints each mark plainly (mark-shapes.ts).
    expect(MAX_BOXES).toBe(5_000);
    const comb = (n) => Array.from({ length: n }, (_, i) => box(3 * (i % 100), 3 * (i % 100) + 2, 10 * Math.floor(i / 100)));
    expect(shapeOutlines(comb(MAX_BOXES))).toHaveLength(100);
    expect(shapeOutlines(comb(MAX_BOXES + 1))).toBeNull();
  });
});
