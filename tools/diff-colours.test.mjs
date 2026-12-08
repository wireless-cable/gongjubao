/**
 * UT-DIF-105 and UT-DIF-100 — which kind a block's lines and its insertion line take, and which
 * characters of a changed line stand out.
 *
 * @covers REQ-DIF-105, REQ-DIF-100, REQ-DIF-108
 *
 * The colours themselves are the theme's (E2E-DIF-105 reads them in a window); this pins the classes
 * that pick them: a line only on the old side is removed, only on the new side added, a replaced one
 * changed, and the insertion line takes the kind of the lines the other side has.
 */

import { describe, it, expect } from 'vitest';
import { lineClass, gapClass, changedSpan, changedRanges, pairLines, blockRanges } from '../src/core/diff/kinds.ts';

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
    expect(classes).toEqual([[1, 'tw-insert'], [3, 'tw-replace'], [5, 'tw-gap-above tw-gap-delete'], [6, 'tw-conflict']]);
    const merged = ['keep', 'keep', 'port = 9090;', 'keep', 'new', 'tail', 'other'];
    const words = wordMarks(doc, [0, 7], chunks, merged)
      .map((range) => [doc.sliceString(range.from, range.to), range.value.spec.class]);
    expect(words).toContainEqual(['808', 'tw-text-inserted']);
    // Inside an open conflict the conflict colour stands alone; its characters are marked once it is resolved.
    expect(words.map(([text]) => text)).toContain('clash');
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

describe('UT-DIF-108 — a changed block\'s lines paired by likeness, only what changed marked', () => {
  // A block with the first line deleted, the next three shifted left, `item` renamed `entry` in them.
  const old = ['    // add each price', '    for (const item of items) {', '      sum += item.price;', '    }'];
  const now = ['  for (const entry of items) {', '    sum += entry.price;', '  }'];

  it('pairs each line with the line it became, the deleted one with none', () => {
    expect(pairLines(old, now)).toEqual([[1, 0], [2, 1], [3, 2]]); // before: by offset, [0, 0], [1, 1], [2, 2]
  });

  it('marks the indentation and the renamed variable, and the deleted line whole', () => {
    const marked = (lines, ranges) => ranges.map((each, i) => each.map(([from, to]) => lines[i].slice(from, to)));
    const ranges = blockRanges(old, now);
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
    expect(marks).toEqual([[1, '    // add each price'], [2, '    '], [2, 'item'], [3, '      '], [3, 'item'], [4, '    ']]);
  });

  it('keeps the offset pairing where the lines are alike at their offsets, and pairs nothing that is not alike', () => {
    expect(pairLines(['port = 8080;', 'host = a;'], ['port = 9090;', 'host = b;'])).toEqual([[0, 0], [1, 1]]);
    expect(pairLines(['alpha beta gamma'], ['delta epsilon'])).toEqual([]);
    expect(blockRanges(['alpha beta gamma'], ['delta epsilon'])).toEqual({ a: [[[0, 16]]], b: [[[0, 13]]] });
  });
});
