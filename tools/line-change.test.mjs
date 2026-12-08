/**
 * Mapping the widget's change to a range in the file — UT-EDT-007.
 *
 * @covers REQ-EDT-007
 */

import { describe, it, expect } from 'vitest';
import {
  rangeOfChange, isLineChange, rangeFromInvocation,
} from '../src/core/gutter/line-change.ts';

const change = (os, oe, ms, me) => ({
  originalStartLineNumber: os,
  originalEndLineNumber: oe,
  modifiedStartLineNumber: ms,
  modifiedEndLineNumber: me,
});

describe('UT-EDT-007 — where a change sits in the file as it is now', () => {
  it('takes a modification at its modified extent', () => {
    expect(rangeOfChange(change(10, 12, 10, 12))).toEqual({ start: 10, end: 12 });
  });

  it('takes an insertion at the lines that were added', () => {
    // Nothing on the original side: VS Code says so with originalEndLineNumber 0.
    expect(rangeOfChange(change(4, 0, 5, 7))).toEqual({ start: 5, end: 7 });
  });

  it('anchors a deletion at the line it used to follow', () => {
    // Nothing on the modified side. The change occupies no line, so it is addressed by
    // the line beside it — the same choice WP-1.8 made for a deletion hunk.
    expect(rangeOfChange(change(8, 9, 7, 0))).toEqual({ start: 7, end: 7 });
  });

  it('never produces a range before the first line', () => {
    expect(rangeOfChange(change(1, 2, 0, 0))).toEqual({ start: 1, end: 1 });
  });

  it('never produces an end before its start', () => {
    expect(rangeOfChange(change(5, 6, 5, 3))).toEqual({ start: 5, end: 5 });
  });
});

describe('UT-EDT-007 — telling a widget invocation from an editor one', () => {
  const changes = [change(1, 1, 1, 1), change(10, 12, 10, 12)];

  it('reads the change the widget is on', () => {
    expect(rangeFromInvocation(changes, 1)).toEqual({ start: 10, end: 12 });
  });

  it('is not a widget call when the editor invoked it', () => {
    expect(rangeFromInvocation(undefined, undefined)).toBe(null);
    expect(rangeFromInvocation(changes, undefined)).toBe(null);
    expect(rangeFromInvocation(undefined, 0)).toBe(null);
  });

  it('refuses an index outside the array rather than acting on the wrong change', () => {
    // The audit found that widening `index >=` to `index >` keeps every test green, and
    // it does — but not because the test is weak. `changes[length]` is `undefined`, which
    // the shape guard rejects, so the two spellings are equivalent for every input. The
    // bound is redundant and documented as such in the source; what *is* asserted here is
    // the behaviour, which is that an index naming no change yields nothing.
    const three = [...changes, change(20, 21, 20, 21)];
    expect(rangeFromInvocation(three, 3)).toBe(null);
    expect(rangeFromInvocation(three, 2)).toEqual({ start: 20, end: 21 });
    expect(rangeFromInvocation(changes, 2)).toBe(null);
    expect(rangeFromInvocation(changes, -1)).toBe(null);
    expect(rangeFromInvocation(changes, 1.5)).toBe(null);
  });

  it('refuses anything that is not a line change', () => {
    expect(rangeFromInvocation([{ start: 1, end: 2 }], 0)).toBe(null);
    expect(rangeFromInvocation(['not a change'], 0)).toBe(null);
    expect(isLineChange(null)).toBe(false);
    expect(isLineChange({ modifiedStartLineNumber: 1 })).toBe(false);
  });
});
