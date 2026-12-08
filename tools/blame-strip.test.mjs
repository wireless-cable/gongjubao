/**
 * UT-BLM-032 — a comparison's blame strip: which names are shared and level, and where each one
 * sits (REQ-BLM-032/033).
 *
 * @covers REQ-BLM-032
 */

import { describe, it, expect } from 'vitest';
import { blameStrip, caretCommit, centredRoom, equalPairs, stripFit, STRIP_SHARE } from '../src/core/blame/strip.ts';
import { blameRows } from '../src/core/blame/columns.ts';
import { ENGLISH } from '../src/core/blame/toggle.ts';

const line = (id) => ({ commit: id.repeat(40).slice(0, 40), author: id.toUpperCase(), authorEmail: `${id}@x`, time: 1, committerTime: 1, summary: id, uncommitted: false });
const NC = { ...line('0'), uncommitted: true };
const of = (ids) => [...ids].map((id) => (id === '_' ? NC : line(id)));
const H = 20;
/** Every line on one grid: a line's top is its index's row (the mockup's frames). */
const grid = (n) => Array.from({ length: n }, (_, i) => i * H);
/** One-based line numbers of each kind, the way the mockup's caption counts them. */
const lines = (cells, kind, named) => cells.flatMap((cell, i) => (cell.kind === kind && (named === undefined || cell.name === named) ? [i + 1] : []));

describe('UT-BLM-032 — the blame strip: shared and level names centred, the others against their text', () => {
  // The mockup's frame 1 (a commit against its parent), one-based in the comments.
  // Left 1–4 a, 5 b, 6–8 a, 9 c, 10 a, 11–12 c, 13–16 d, 17 e, 18 f.
  // Right 1–4 a, 5 x, 6–8 a, 9 y, 10 a, 11–12 y, 13–14 z (inserted), 15–18 d, 19 g, 20 f.
  const left = of('aaaabaaacaccddddef');
  const right = of('aaaaxaaayayyzzddddgf');
  const pairs = [[0, 0], [1, 1], [2, 2], [3, 3], [5, 5], [6, 6], [7, 7], [9, 9], [12, 14], [13, 15], [14, 16], [15, 17], [17, 19]];
  const strip = blameStrip({ left, right, pairs, leftTops: grid(left.length), rightTops: grid(right.length) });

  it('names a shared, level run once, centred, on its first level row; its band is straight there', () => {
    expect(strip.centred.map((c) => [c.commit[0], c.label.leftLine + 1, c.label.rightLine + 1, c.label.top / H + 1])).toEqual([
      ['a', 1, 1, 1], ['a', 6, 6, 6], ['a', 10, 10, 10],
      // Left 13–16 against right 15–18: level on left 15–16 / right 15–16 only, centred on the first.
      ['d', 15, 15, 15],
    ]);
    expect(strip.centred[3]).toMatchObject({ left: [12, 16], right: [14, 18], leftLevel: [14, 16], rightLevel: [14, 16] });
    // The shared runs' lines carry no name of their own, level or not (left 13–14, right 17–18 keep the band only).
    expect(lines(strip.left, 'shared')).toEqual([1, 2, 3, 4, 6, 7, 8, 10, 13, 14, 15, 16]);
    expect(lines(strip.right, 'shared')).toEqual([1, 2, 3, 4, 6, 7, 8, 10, 15, 16, 17, 18]);
    expect(strip.left.filter((cell) => cell.kind === 'shared' && cell.name)).toEqual([]);
  });

  it('names a changed line, an inserted line and a shared run level on no row in each column (the control: f is the same commit)', () => {
    expect(lines(strip.left, 'own', true)).toEqual([5, 9, 11, 17, 18]);
    expect(lines(strip.right, 'own', true)).toEqual([5, 9, 11, 13, 19, 20]);
    // A run's other lines carry no second name.
    expect(lines(strip.left, 'own', false)).toEqual([12]);
    expect(strip.centred.some((c) => c.commit[0] === 'f')).toBe(false);
  });

  it('level within half a pixel, as a scroll-synced diff draws its sides (REQ-DIF-053), and not a pixel off', () => {
    const near = blameStrip({ left: of('aa'), right: of('aa'), pairs: [[0, 0], [1, 1]], leftTops: [0.3, 20.3], rightTops: [0, 20] });
    expect(near.centred.map((c) => c.label.leftLine)).toEqual([0]);
    const off = blameStrip({ left: of('aa'), right: of('aa'), pairs: [[0, 0], [1, 1]], leftTops: [1.5, 21.5], rightTops: [0, 20] });
    expect(off.centred).toEqual([]);
    // A line out of view has no top, and is level with nothing.
    const unseen = blameStrip({ left: of('aa'), right: of('aa'), pairs: [[0, 0], [1, 1]], leftTops: [undefined, 20], rightTops: [undefined, 20] });
    expect(unseen.centred.map((c) => [c.label.leftLine, c.label.top])).toEqual([[1, 20]]);
  });

  it('a shared commit is the commit, not the author: the same author in two commits is not shared', () => {
    const sameAuthor = { ...line('q'), author: 'A', authorEmail: 'a@x' };
    const other = { ...line('r'), author: 'A', authorEmail: 'a@x' };
    const s = blameStrip({ left: [sameAuthor], right: [other], pairs: [[0, 0]], leftTops: [0], rightTops: [0] });
    expect(s.centred).toEqual([]);
    expect([s.left[0].kind, s.right[0].kind]).toEqual(['own', 'own']);
  });

  it('reads Not Committed Yet only in the right column, never centred; the left leaves it blank', () => {
    // Staged ↔ Local (mockup frame 2): line 2 staged and unchanged since, line 3 edited and not staged.
    const s = blameStrip({ left: of('a_b'), right: of('a__'), pairs: [[0, 0], [1, 1]], leftTops: grid(3), rightTops: grid(3) });
    expect(s.centred.map((c) => c.label.leftLine)).toEqual([0]);
    expect(s.left.map((c) => [c.kind, c.name])).toEqual([['shared', false], ['blank', false], ['own', true]]);
    expect(s.right.map((c) => [c.kind, c.name])).toEqual([['shared', false], ['uncommitted', true], ['uncommitted', false]]);
  });

  it('leaves out the column of a side with no blame; the other side keeps its names, and the left one its Not Committed Yet', () => {
    const s = blameStrip({ left: of('a_'), right: null, pairs: [[0, 0], [1, 1]], leftTops: grid(2), rightTops: grid(2) });
    expect(s.right).toBeNull();
    expect(s.centred).toEqual([]);
    expect(s.left.map((c) => [c.kind, c.name])).toEqual([['own', true], ['uncommitted', true]]);
  });

  it('a line with no blame (older than the merge base) is blank and breaks a run', () => {
    const s = blameStrip({ left: [line('a'), null, line('a')], right: null, pairs: [], leftTops: grid(3), rightTops: [] });
    expect(s.left.map((c) => [c.kind, c.name])).toEqual([['own', true], ['blank', false], ['own', true]]);
  });

  it('the equal pairs come from the diff\'s changed blocks', () => {
    expect(equalPairs([{ kind: 'replace', a: [4, 5], b: [4, 5] }, { kind: 'insert', a: [6, 6], b: [6, 8] }], 7, 9))
      .toEqual([[0, 0], [1, 1], [2, 2], [3, 3], [5, 5], [6, 8]]);
  });

  it('the strip takes what its labels need, at most 30 % of the diff: then the date goes, then names to 8 characters', () => {
    expect(STRIP_SHARE).toBe(0.3);
    // A 2 000 px diff: 600 px for the strip, (600 - 56) / 2 - 16 = 256 px per column, 32 characters of 8 px.
    const wide = { diff: 2_000, band: 56, charWidth: 8, padding: 16 };
    expect(stripFit(wide, 26, 12)).toEqual({ dates: true, width: 26 });
    // A 1 100 px window: 330 px, 121 px per column, 15 characters: the dates go.
    const review = { ...wide, diff: 1_100 };
    expect(stripFit(review, 26, 12)).toEqual({ dates: false, width: 12 });
    // Narrower: the names are cut, not below 8 characters; below that the strip passes 30 %.
    expect(stripFit({ ...wide, diff: 800 }, 26, 12)).toEqual({ dates: false, width: 9 });
    expect(stripFit({ ...wide, diff: 400 }, 26, 12)).toEqual({ dates: false, width: 8 });
  });

  it('a column that reads Not Committed Yet narrows to "Not Committed" whole, and no further', () => {
    const wide = { diff: 2_000, band: 56, charWidth: 8, padding: 16 };
    // Room for 15 characters: "Not Committed…" fits, cut by the column's ellipsis.
    expect(stripFit({ ...wide, diff: 1_100 }, 26, 17, 13)).toEqual({ dates: false, width: 15 });
    // Room for 9: the column keeps the 13 characters of "Not Committed" (the control: 9).
    expect(stripFit({ ...wide, diff: 800 }, 26, 17, 13)).toEqual({ dates: false, width: 13 });
    expect(stripFit({ ...wide, diff: 400 }, 26, 17, 13)).toEqual({ dates: false, width: 13 });
  });

  it('the floor is how far a name is cut, not a column\'s width: short names keep their own width', () => {
    // A tight cap (room for 4 characters): a column of 3-character names stays 3 (the control: 8, the floor).
    const tight = { diff: 400, band: 48, charWidth: 8, padding: 16 };
    expect(stripFit(tight, 14, 3)).toEqual({ dates: false, width: 3 });
    expect(stripFit(tight, 14, 3, 13)).toEqual({ dates: false, width: 3 });
    // Names longer than the floor are still cut to it, no further.
    expect(stripFit(tight, 26, 12)).toEqual({ dates: false, width: 8 });
  });

  it('names the part of a run that is in view: on its first level row in view, or its first line in view', () => {
    // One commit, 40 equal lines, level throughout; lines 10–29 in view on both sides.
    const long = blameStrip({ left: of('b'.repeat(40)), right: of('b'.repeat(40)), pairs: Array.from({ length: 40 }, (_, i) => [i, i]),
      leftTops: grid(40), rightTops: grid(40), leftShown: [10, 30], rightShown: [10, 30] });
    expect(long.centred.map((c) => [c.label.leftLine, c.label.rightLine])).toEqual([[10, 10]]);
    // The band still covers the whole level run, in view or not.
    expect(long.centred[0].leftLevel).toEqual([0, 40]);
    // An own run: its name on its first line in view, and only there.
    const own = blameStrip({ left: of('c'.repeat(20)), right: null, pairs: [], leftTops: grid(20), rightTops: [], leftShown: [5, 20] });
    expect(lines(own.left, 'own', true)).toEqual([6]);
    // A shared run whose level rows are all out of view: its name in each column, on its first line in view.
    // Left 0–5 against right 4–9 (four lines inserted above on the right): level on rows 4–5 only, out of view.
    const split = blameStrip({ left: of('dddddd'), right: of('xxxxdddddd'), pairs: [[0, 4], [1, 5], [2, 6], [3, 7], [4, 8], [5, 9]],
      leftTops: grid(6), rightTops: grid(10), leftShown: [0, 3], rightShown: [6, 10] });
    expect(split.centred.map((c) => c.label)).toEqual([null]);
    expect(lines(split.left, 'shared', true)).toEqual([1]);
    expect(lines(split.right, 'shared', true)).toEqual([7]);
  });

  it('a centred name keeps 4 px from the copy arrows on its row', () => {
    // Columns of 60 px, the 56 px band between them, arrows 18 px wide at the band's edges.
    expect(centredRoom(60, 56, 60, { a: false, b: false })).toEqual([0, 176]);
    // The left arrow at 60–78: the name moves right of it, 4 px clear.
    expect(centredRoom(60, 56, 60, { a: true, b: false })).toEqual([82, 176]);
    expect(centredRoom(60, 56, 60, { a: false, b: true })).toEqual([0, 94]);
    // Both: the wider side's column, 4 px from its arrow.
    expect(centredRoom(70, 56, 60, { a: true, b: true })).toEqual([0, 66]);
    expect(centredRoom(60, 56, 70, { a: true, b: true })).toEqual([120, 186]);
  });
  it('the key on the caret\'s line: its commit and "<author>, <date>: <subject>", or why nothing opens', () => {
    const ann = { commit: 'a'.repeat(40), author: 'Ann', authorEmail: 'ann@x', time: 1_700_000_000, committerTime: 1_700_000_000, summary: 'first: lines', uncommitted: false };
    const column = blameRows([ann, ann, { ...ann, uncommitted: true }, null], { mode: 'order', format: 'full', useCommitterTime: false, columns: { hash: false, time: false } });
    // Local time, in the strip's form: YYYY-MM-DD HH:MM.
    const at = new Date(1_700_000_000_000);
    const two = (n) => String(n).padStart(2, '0');
    const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
    // A run's second line, which shows no name, opens the run's commit all the same.
    expect(caretCommit(column, 1, ENGLISH)).toEqual({ commit: ann.commit, say: `Ann, ${day}: first: lines` });
    expect(caretCommit(column, 2, ENGLISH)).toEqual({ say: 'This line is not in a commit yet' });
    // A committed line with no blame (a shallow clone's cut) opens nothing and reads why.
    expect(caretCommit({ ...column, note: 'Shallow clone: no history' }, 3, ENGLISH)).toEqual({ say: 'Shallow clone: no history' });
    expect(caretCommit(column, 3, ENGLISH)).toEqual({ say: 'This line has no blame' });
    expect(caretCommit({ why: 'no commit' }, 0, ENGLISH)).toEqual({ say: 'This side has no blame' });
    expect(caretCommit(undefined, 0, ENGLISH)).toEqual({ say: 'This side has no blame' });
    expect(caretCommit(null, 0, ENGLISH)).toEqual({ say: 'Blame is off' });
  });
});
