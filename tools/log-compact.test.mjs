/**
 * UT-LOG-134 — the compact graph (REQ-LOG-134): long links to arrows, lanes packed per row, the current
 * branch kept whole in column 0, the selected commit's own links kept.
 */

import { describe, it, expect } from 'vitest';
import { layout } from '../src/core/log/layout.ts';
import { CompactGraph, COMPACT_SPAN } from '../src/core/log/order.ts';

/** `a -> b c` shorthand, newest first; `*` after a hash marks it as HEAD. */
function rowsOf(...lines) {
  const commits = lines.map((line) => {
    const [name, parents = ''] = line.split('->').map((part) => part.trim());
    return { hash: name.replace('*', ''), head: name.endsWith('*'), parents: parents ? parents.split(/\s+/) : [] };
  });
  return layout(commits).rows.map((row, index) => ({
    ...row, refs: commits[index].head ? [{ kind: 'head', name: 'main' }] : [],
  }));
}

// Row:  0 m0*  1 b  2 m1 … 9 m8  10 m9. `b`'s link to m9 is nine rows long.
const side = (head = 'm0') => rowsOf(
  `m0${head === 'm0' ? '*' : ''} -> m1`, `b${head === 'b' ? '*' : ''} -> m9`,
  'm1 -> m2', 'm2 -> m3', 'm3 -> m4', 'm4 -> m5', 'm5 -> m6', 'm6 -> m7', 'm7 -> m8', 'm8 -> m9', 'm9',
);
const graphOf = (rows) => { const graph = new CompactGraph(); graph.append(rows); return graph; };
const none = new Set();
/** Each row as `node column` and its drawn segments `from>to`, for readable assertions. */
const drawn = (graph, count, selected = none) => Array.from({ length: count }, (_, k) => {
  const row = graph.row(k, selected);
  return `${row.lane}:${row.edges.map((edge) => `${edge.fromLane}>${edge.toLane}`).join(',')}`;
});

describe('UT-LOG-134 — a compact graph', () => {
  /** @covers REQ-LOG-134 */
  it('collapses a link longer than six rows to its first and last segment, each with an arrow to the other end', () => {
    expect(COMPACT_SPAN).toBe(6);
    const graph = graphOf(side());
    // b's line leaves row 1 and arrives at row 10; between, only main's lane is drawn, packed to column 0.
    expect(drawn(graph, 11)).toEqual([
      '0:0>0', '1:0>0,1>1', '0:0>0', '0:0>0', '0:0>0', '0:0>0', '0:0>0', '0:0>0', '0:0>0', '0:1>0,0>0', '0:',
    ]);
    expect(graph.row(2, none).arrows).toEqual([{ lane: 1, colour: 1, down: true, to: 'm9' }]);
    expect(graph.row(9, none).arrows).toEqual([{ lane: 1, colour: 1, down: false, to: 'b' }]);
    // The colour is still the layout's lane: the line keeps its identity across the jump.
    expect(graph.row(1, none).edges.find((edge) => edge.fromLane === 1).colour).toBe(1);
    expect(graph.width()).toBe(2);
  });

  /** @covers REQ-LOG-134 */
  it('keeps a link of six rows or fewer whole', () => {
    const graph = graphOf(rowsOf('m0* -> m1', 'b -> m5', 'm1 -> m2', 'm2 -> m3', 'm3 -> m4', 'm4 -> m5', 'm5'));
    for (let k = 1; k < 6; k++) expect(graph.row(k, none).edges.some((edge) => edge.colour === 1)).toBe(true);
    for (let k = 0; k < 7; k++) expect(graph.row(k, none).arrows).toEqual([]);
  });

  /** @covers REQ-LOG-134 */
  it('never collapses HEAD\'s first-parent chain, and draws it in column 0 on every row', () => {
    const graph = graphOf(side('b'));
    // b is HEAD: its line is kept whole and pinned left; main's lane moves to column 1 beside it.
    const rows = drawn(graph, 11);
    expect(rows[1]).toBe('0:1>1,0>0');
    for (let k = 2; k < 9; k++) expect(rows[k]).toBe('1:0>0,1>1');
    expect(rows[9]).toBe('1:0>0,1>0');
    expect(rows[10]).toBe('0:');
    for (let k = 1; k < 10; k++) expect(graph.row(k, none).edges.filter((edge) => edge.current).map((edge) => edge.fromLane)).toEqual([0]);
    expect(graph.row(1, none).current).toBe(true);
    expect(graph.row(2, none).current).toBe(false);
    for (let k = 0; k < 11; k++) expect(graph.row(k, none).arrows).toEqual([]);
  });

  /** @covers REQ-LOG-134 */
  it('keeps the selected commit\'s own links whole, at either end', () => {
    for (const selected of [new Set([1]), new Set([10])]) {
      const graph = graphOf(side());
      for (let k = 1; k < 10; k++) expect(graph.row(k, selected).edges.some((edge) => edge.colour === 1), `row ${k}`).toBe(true);
      expect(graph.row(2, selected).arrows).toEqual([]);
    }
  });

  /** @covers REQ-LOG-134 */
  it('stubs a long link to a parent not loaded with a downward arrow naming it', () => {
    const rows = rowsOf('m0* -> m1', 'b -> z', 'm1 -> m2', 'm2 -> m3', 'm3 -> m4', 'm4 -> m5', 'm5 -> m6', 'm6 -> m7', 'm7 -> m8', 'm8');
    const graph = graphOf(rows);
    expect(graph.row(2, none).arrows).toEqual([{ lane: 1, colour: 1, down: true, to: 'z' }]);
    for (let k = 2; k < 10; k++) expect(graph.row(k, none).edges.some((edge) => edge.colour === 1), `row ${k}`).toBe(false);
  });

  /** @covers REQ-LOG-134 */
  it('draws the same whether the rows arrive at once or in slices', () => {
    const rows = side();
    const sliced = new CompactGraph();
    sliced.append(rows.slice(0, 4));
    sliced.append(rows.slice(4));
    expect(drawn(sliced, 11)).toEqual(drawn(graphOf(rows), 11));
    expect(sliced.row(2, none).arrows).toEqual(graphOf(rows).row(2, none).arrows);
  });

  /** @covers REQ-LOG-134 */
  it('finds a commit\'s row by its hash, so a selection by hash keeps its links whole, and -1 for one not loaded', () => {
    const graph = graphOf(side());
    expect(graph.indexOf('b')).toBe(1);
    expect(graph.indexOf('m9')).toBe(10);
    expect(graph.indexOf('z')).toBe(-1);
    // The page turns its selection into rows this way; the selected b keeps its link drawn on every row between.
    const selected = new Set(['b', 'z'].map((hash) => graph.indexOf(hash)).filter((at) => at >= 0));
    for (let k = 1; k < 10; k++) expect(graph.row(k, selected).edges.some((edge) => edge.colour === 1), `row ${k}`).toBe(true);
  });

  /** @covers REQ-LOG-134 */
  it('collapses a merge\'s second-parent link from HEAD\'s chain: only first parents are the current branch', () => {
    // HEAD m0 merges x, nine rows down: that link is not the chain, so it collapses; the chain m0 … m9 stays whole.
    const graph = graphOf(rowsOf('m0* -> m1 x', 'm1 -> m2', 'm2 -> m3', 'm3 -> m4', 'm4 -> m5', 'm5 -> m6', 'm6 -> m7', 'm7 -> m8', 'm8 -> m9', 'x -> m9', 'm9'));
    expect(graph.row(1, none).arrows).toEqual([{ lane: 1, colour: 1, down: true, to: 'x' }]);
    expect(graph.row(8, none).arrows).toEqual([{ lane: 1, colour: 1, down: false, to: 'm0' }]);
    for (let k = 2; k < 8; k++) expect(graph.row(k, none).edges.map((edge) => [edge.colour, edge.current]), `row ${k}`).toEqual([[0, true]]);
    for (let k = 0; k < 11; k++) expect(graph.row(k, none).current, `row ${k}`).toBe(k !== 9);
  });

  /** @covers REQ-LOG-134 */
  it('collapses every long link when no row is HEAD, and pins nothing', () => {
    const rows = side().map((row) => ({ ...row, refs: [] }));
    const graph = graphOf(rows);
    expect(drawn(graph, 11)).toEqual(drawn(graphOf(side()), 11));
    for (let k = 0; k < 11; k++) expect(graph.row(k, none).current).toBe(false);
  });

  /** @covers REQ-LOG-134 */
  it('extends HEAD\'s chain as its first parents arrive in later slices', () => {
    const rows = side('b');
    const sliced = new CompactGraph();
    sliced.append(rows.slice(0, 2));
    // b's parent m9 is not loaded yet: the chain is b alone, its segment off the bottom kept in its column. m0's link
    // to m1, not loaded either, is a link to a parent not loaded: its first segment and its arrow only.
    expect(sliced.row(1, none)).toMatchObject({ lane: 0, current: true, edges: [{ fromLane: 0, toLane: 0, current: true }] });
    expect(sliced.row(0, none).arrows).toEqual([]);
    sliced.append(rows.slice(2));
    expect(drawn(sliced, 11)).toEqual(drawn(graphOf(rows), 11));
    expect(sliced.row(10, none).current).toBe(true);
  });

  /** @covers REQ-LOG-134, REQ-LOG-114 */
  it('packs a graph fifty lanes wide: the rows a long link passes draw only what is still there', () => {
    // t0 (HEAD) … t49 each a child of p, newest first: the layout puts t_i in lane i, and its link to p is 50 - i rows.
    const tips = Array.from({ length: 50 }, (_, i) => `t${i}${i === 0 ? '*' : ''} -> p`);
    const graph = graphOf(rowsOf(...tips, 'p'));
    expect(graph.row(49, none).lane).toBe(49);
    // Between, a row draws HEAD's line in column 0, the link that left the row above and its own node, wherever the
    // layout's lane: t25's lane 25 is column 2.
    for (let k = 2; k < 44; k++) expect(graph.row(k, none), `row ${k}`).toMatchObject({ lane: 2, edges: [{ fromLane: 0, toLane: 0 }, { fromLane: 2, toLane: 1 }] });
    // The links of t1…t43 (more than six rows) end in an arrow up to their commit; t0's is HEAD's, t44…t49's are short.
    expect(graph.row(49, none).arrows.map((arrow) => arrow.to)).toEqual(Array.from({ length: 43 }, (_, i) => `t${i + 1}`));
    // The widest row is the last before p, where every link arrives (REQ-LOG-114: the column is that wide).
    expect(graph.width()).toBe(50);
  });
});

