/**
 * Blame in the columns of a comparison: what a column blames, and the rows its gutter draws —
 * UT-BLM-030 (REQ-BLM-030).
 *
 * @covers REQ-BLM-030
 */

import { describe, it, expect } from 'vitest';
import { blameRows, columnSource, localMoment, NO_BLAME, paneSource } from '../src/core/blame/columns.ts';
import { BLAME_TOGGLE, ENGLISH, blameText } from '../src/core/blame/toggle.ts';

const line = (commit, author, time, summary = 's') => ({
  commit: commit.repeat(40).slice(0, 40), author, authorEmail: `${author.toLowerCase()}@x`, time, committerTime: time + 86_400 * 400, summary, uncommitted: false,
});
const A = line('a', 'Ann', 1_700_000_000, 'first');
const B = line('b', 'Bob', 1_800_000_000, 'second');
const options = (mode = 'order') => ({ mode, format: 'full', useCommitterTime: false, columns: { hash: false, time: false } });

/** @covers REQ-BLM-030 */
describe('UT-BLM-030 — what a comparison column blames, and its rows', () => {
  it('dates in local time: the date, the time of day only with the time column, the hover\'s once; the committer\'s when asked', () => {
    // 1 700 000 000 is 2023-11-14 22:13 UTC and 2023-11-15 06:13 in Taipei: a UTC date or time shows.
    const saved = process.env.TZ;
    process.env.TZ = 'Asia/Taipei';
    try {
      expect(localMoment(1_700_000_000)).toEqual({ date: '2023-11-15', time: '06:13' });
      const at = { ...A, time: 1_700_000_000, committerTime: 1_700_000_000 + 86_400 };
      const off = blameRows([at], { ...options(), columns: { hash: false, time: false } }).rows[0];
      // REQ-BLM-023: no time of day in the column while showTime is off (the control: a UTC rendering writes "2023-11-14 22:13").
      expect(off.t.trimEnd().endsWith('2023-11-15')).toBe(true);
      expect(off.t).not.toMatch(/\d\d:\d\d/);
      // The hover: local, once.
      expect(off.h.split('\n')[2]).toBe('2023-11-15 06:13');
      const on = blameRows([at], { ...options(), columns: { hash: false, time: true } }).rows[0];
      expect(on.t.trimEnd().endsWith('2023-11-15 06:13')).toBe(true);
      const committed = blameRows([at], { ...options(), useCommitterTime: true, columns: { hash: false, time: true } }).rows[0];
      expect(committed.t.trimEnd().endsWith('2023-11-16 06:13')).toBe(true);
      expect(committed.h.split('\n')[2]).toBe('2023-11-16 06:13');
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });

  it('shows the annotation once per run, and blank on the run\'s other lines', () => {
    const { rows, width } = blameRows([A, A, A, B], options());
    expect(rows.map((row) => row.t !== '')).toEqual([true, false, false, true]);
    expect(rows[0].t).toContain('Ann');
    expect(rows[3].t).toContain('Bob');
    // Every annotation is as wide as the column; the dates line up.
    expect([...rows[0].t].length).toBe(width);
    expect([...rows[3].t].length).toBe(width);
    // Every annotated line, not only the first, carries its commit for the hover and the click.
    expect(rows[2].k).toBe(A.commit);
    expect(rows[2].h).toContain('first');
    expect(rows[2].h).toContain('ann@x');
  });

  it('leaves a line with no blame (older than the merge base) blank and uncoloured, and breaks the run there', () => {
    const { rows } = blameRows([A, null, A], options());
    expect(rows[1]).toEqual({ t: '', c: null, s: -1, h: '', k: '' });
    expect(rows[2].t).not.toBe('');
  });

  it('colours as the editor column does: age in Colour by Order, the author in Colour by Author', () => {
    const order = blameRows([A, B], options('order')).rows;
    expect(order.map((row) => row.s)).toEqual([0, 1]);
    expect(order[0].c).toBeNull();
    const author = blameRows([A, B], options('author')).rows;
    expect(author[0].c).toMatch(/^gongjubao\.blameAuthor\d$/);
    expect(author[0].c).not.toBe(author[1].c);
  });

  it('names the hash and the time only when asked', () => {
    const plain = blameRows([A], options()).rows[0].t;
    const both = blameRows([A], { ...options(), columns: { hash: true, time: true } }).rows[0].t;
    expect(plain).not.toContain('aaaaaaaa');
    expect(both).toContain('aaaaaaaa');
    expect(both).toMatch(/\d\d:\d\d/);
  });

  it('blames a revision column at its revision, the working tree and the index on their text, and nothing for a conflict stage or an empty side', () => {
    expect(columnSource({ kind: 'commit', rev: 'HEAD' })).toEqual({ blame: { rev: 'HEAD' } });
    expect(columnSource({ kind: 'working' })).toEqual({ blame: { rev: null } });
    // The Staged column is blamed like the working tree, on the text it shows (`--contents -`).
    expect(columnSource({ kind: 'index' })).toEqual({ blame: { rev: null } });
    expect(columnSource({ kind: 'commit', rev: ':2' })).toEqual({ why: NO_BLAME.stage });
    expect(columnSource(null)).toEqual({ why: NO_BLAME.outside });
  });

  it('maps a three-pane column\'s revision: the file on disk and the index blamed on their text, a conflict stage refused', () => {
    expect(paneSource(null)).toEqual({ blame: { rev: null } });
    expect(paneSource('')).toEqual({ blame: { rev: null } });
    expect(paneSource(':0')).toEqual({ blame: { rev: null } });
    for (const stage of [':1', ':2', ':3']) expect(paneSource(stage)).toEqual({ why: NO_BLAME.stage });
    expect(paneSource('HEAD')).toEqual({ blame: { rev: 'HEAD' } });
  });
  it('names each commit of consecutive runs after itself, not after the run before', () => {
    const C = line('c', 'Cay', 1_750_000_000, 'third');
    const rows = blameRows([A, A, B, B, C, A], options()).rows;
    expect(rows.map((row) => row.t.split('\u00a0')[0])).toEqual(['Ann', '', 'Bob', '', 'Cay', 'Ann']);
    expect(rows.map((row) => row.k.slice(0, 1))).toEqual(['a', 'a', 'b', 'b', 'c', 'a']);
  });

  it('dates and shades by the committer with blame.useCommitterTime', () => {
    const author = blameRows([A], options()).rows[0].t;
    const committer = blameRows([A], { ...options(), useCommitterTime: true }).rows[0].t;
    expect(author).not.toBe(committer);
    expect(committer).toContain(new Date((A.committerTime) * 1000).getFullYear().toString());
  });

  it('names the toggle Blame, in words the host localises, English when none were sent', () => {
    expect(ENGLISH).toEqual({
      label: 'Blame', show: 'Show blame beside the columns', hide: 'Hide blame', aria: 'Blame beside the columns', none: 'no blame', notCommitted: 'Not Committed Yet', notCommittedShort: 'Not Committed', notCommittedHover: 'This line is not in a commit yet',
      readOut: '{0}, {1}: {2}', off: 'Blame is off', sideNone: 'This side has no blame', lineNone: 'This line has no blame', keyHint: '{0}: show the commit of the caret\'s line',
    });
    expect(Object.values(BLAME_TOGGLE).every((value) => value.args.length === 0)).toBe(true);
    expect(blameText(JSON.stringify({ label: 'Blame (fr)', hide: '' }))).toEqual({ ...ENGLISH, label: 'Blame (fr)' });
    expect(blameText(null)).toEqual(ENGLISH);
    expect(blameText('not json')).toEqual(ENGLISH);
    expect(Object.values(ENGLISH).some((text) => /annotat/i.test(text))).toBe(false);
  });
});

/** @covers REQ-BLM-033 */
describe('UT-BLM-033 — a line not committed yet reads "Not Committed Yet", on the side where the change is', () => {
  const NC = { ...line('0', 'Not Committed Yet', 1_900_000_000), uncommitted: true };

  it('marks an uncommitted row, with no text, colour, band or commit of its own (the page words it)', () => {
    const { rows } = blameRows([A, NC, B], options('author'));
    expect(rows[1]).toEqual({ t: '', c: null, s: -1, h: '', k: '', u: true });
    // The control: a line with no blame at all (older than the merge base) is not marked.
    expect(blameRows([A, null], options()).rows[1].u).toBeUndefined();
    expect(rows[0].u).toBeUndefined();
  });

  it('the words travel with the toggle\'s, localised by the host', () => {
    expect(ENGLISH.notCommitted).toBe('Not Committed Yet');
    expect(ENGLISH.notCommittedHover).toMatch(/not in a commit/);
    expect(blameText(JSON.stringify({ notCommitted: 'Noch nicht committet' })).notCommitted).toBe('Noch nicht committet');
  });

  it('in the strip: the right column only, never centred; the left only when the right side has no blame', async () => {
    const { blameStrip } = await import('../src/core/blame/strip.ts');
    const row = (u) => (u ? { commit: '', uncommitted: true } : { commit: 'a'.repeat(40), uncommitted: false });
    // Staged ↔ Local: line 2 staged and unchanged since (uncommitted on both sides).
    const both = blameStrip({ left: [row(false), row(true)], right: [row(false), row(true)], pairs: [[0, 0], [1, 1]], leftTops: [0, 20], rightTops: [0, 20] });
    expect(both.left.map((c) => c.kind)).toEqual(['shared', 'blank']);
    expect(both.right.map((c) => [c.kind, c.name])).toEqual([['shared', false], ['uncommitted', true]]);
    expect(both.centred).toHaveLength(1);
    const alone = blameStrip({ left: [row(true)], right: null, pairs: [], leftTops: [0], rightTops: [] });
    expect(alone.left.map((c) => [c.kind, c.name])).toEqual([['uncommitted', true]]);
  });
});
