/**
 * UT-LOG-134 — the compact graph (REQ-LOG-134): long links to arrows, lanes packed per row, the current
 * branch kept whole in column 0, the selected commit's own links kept.
 */

import { describe, it, expect } from 'vitest';
import { layout } from '../src/core/log/layout.ts';
import { CompactGraph, COMPACT_SPAN, COMPACT_COLUMNS, drawnColumn, bundleLinks } from '../src/core/log/order.ts';
import { revisionChoices } from '../src/core/log/menu.ts';
import { FROM_WEBVIEW_KINDS } from '../src/core/log/protocol.ts';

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
    // REQ-LOG-139: the node past the bundle is drawn in column 3.
    expect(graph.row(49, none).lane).toBe(3);
    // Between, a row draws HEAD's line in column 0, the link that left the row above and its own node, wherever the
    // layout's lane: t25's lane 25 is column 2.
    for (let k = 2; k < 44; k++) expect(graph.row(k, none), `row ${k}`).toMatchObject({ lane: 2, edges: [{ fromLane: 0, toLane: 0 }, { fromLane: 2, toLane: 1 }] });
    // The links of t1…t43 (more than six rows) end in an arrow up to their commit; t0's is HEAD's, t44…t49's are short.
    // REQ-LOG-139: t3…t43's arrows are one stack in the bundle, its targets in row order.
    const arrows = graph.row(49, none).arrows;
    expect(arrows.map((arrow) => arrow.to)).toEqual(['t1', 't2', 't3']);
    expect(arrows[2].targets.map((target) => target.to)).toEqual(Array.from({ length: 41 }, (_, i) => `t${i + 3}`));
    // The widest row is the last before p, where every link arrives (REQ-LOG-114: the column is that wide).
    expect(graph.width()).toBe(50);
  });
});

describe('UT-LOG-139 — the compact graph draws at most 5 columns, the rest in one bundle', () => {
  /** @covers REQ-LOG-139 */
  it('maps a row of more than 5 columns: 0 to 3 kept and the rest in column 4, or the node in 3 when it is further right', () => {
    expect(COMPACT_COLUMNS).toBe(5);
    // Five columns or fewer: no change.
    expect([0, 1, 2, 3, 4].map((column) => drawnColumn(column, 4, 5))).toEqual([0, 1, 2, 3, 4]);
    // The node in columns 0 to 3: columns 0 to 3 kept, every column from 4 up in the bundle.
    expect([0, 1, 2, 3, 4, 5, 6].map((column) => drawnColumn(column, 2, 7))).toEqual([0, 1, 2, 3, 4, 4, 4]);
    expect([0, 1, 2, 3, 4, 5].map((column) => drawnColumn(column, 3, 6))).toEqual([0, 1, 2, 3, 4, 4]);
    // The node in column 4 or further: 0 to 2 kept, the node in 3, every other column from 3 up in the bundle.
    expect([0, 1, 2, 3, 4, 5, 6].map((column) => drawnColumn(column, 5, 7))).toEqual([0, 1, 2, 4, 4, 3, 4]);
    expect([0, 1, 2, 3, 4, 5].map((column) => drawnColumn(column, 4, 6))).toEqual([0, 1, 2, 4, 3, 4]);
  });

  /** @covers REQ-LOG-139 */
  it('never draws past column 4; the node and HEAD\'s line are never in the bundle; one line per pair of columns', () => {
    const tips = Array.from({ length: 50 }, (_, i) => `t${i}${i === 0 ? '*' : ''} -> p`);
    const graph = graphOf(rowsOf(...tips, 'p'));
    for (let k = 0; k < 51; k++) {
      const row = graph.row(k, none);
      const columns = [row.lane, ...row.edges.flatMap((edge) => [edge.fromLane, edge.toLane]), ...row.arrows.map((arrow) => arrow.lane)];
      expect(Math.max(...columns), `row ${k}`).toBeLessThan(COMPACT_COLUMNS);
      if (row.bundled !== undefined) expect(row.lane, `row ${k}`).toBeLessThan(COMPACT_COLUMNS - 1);
      // HEAD's line stays alone in column 0, heavier, never grouped.
      if (k < 50) expect(row.edges.filter((edge) => edge.fromLane === 0 && edge.toLane === 0), `row ${k}`).toEqual([{ fromLane: 0, toLane: 0, colour: 0, current: true }]);
      const pairs = row.edges.map((edge) => `${edge.fromLane}>${edge.toLane}`);
      expect(new Set(pairs).size, `row ${k}`).toBe(pairs.length);
    }
    // Row 49: 50 columns, the node t49 in column 3; t3…t48 arrive in p's row through the bundle as one line.
    const last = graph.row(49, none);
    expect(last).toMatchObject({ lane: 3, colour: 49, bundled: 46 });
    expect(last.edges.find((edge) => edge.fromLane === 4)).toMatchObject({ toLane: 0, count: 46, current: false });
    // A bundle of one is drawn as a lane: row 48's own segment.
    expect(graph.row(48, none).edges.filter((edge) => edge.count === undefined).map((edge) => edge.colour)).toEqual([0, 44, 45, 48]);
  });

  /** @covers REQ-LOG-139 */
  it('stacks the bundle\'s arrows by direction, in the order of their target rows; one arrow stays as it was', () => {
    const tips = Array.from({ length: 50 }, (_, i) => `t${i}${i === 0 ? '*' : ''} -> p`);
    const arrows = graphOf(rowsOf(...tips, 'p')).row(49, none).arrows;
    expect(arrows.slice(0, 2)).toEqual([{ lane: 1, colour: 1, down: false, to: 't1' }, { lane: 2, colour: 2, down: false, to: 't2' }]);
    expect(arrows[2]).toMatchObject({ lane: 4, down: false, to: 't3' });
    expect(arrows[2].targets[0]).toEqual({ to: 't3', colour: 3 });
    expect(arrows[2].targets).toHaveLength(41);
  });

  /** @covers REQ-LOG-139 */
  it('leaves a graph of 5 columns or fewer as it was, and bends a lane into the bundle a row early', () => {
    // m (HEAD) and f1…f5 off x: rows 0 to 4 draw at most 5 columns, row 5 draws 6.
    const graph = graphOf(rowsOf('m* -> x', 'f1 -> x', 'f2 -> x', 'f3 -> x', 'f4 -> x', 'f5 -> x', 'x'));
    expect(drawn(graph, 4)).toEqual(['0:0>0', '1:0>0,1>1', '2:0>0,1>1,2>2', '3:0>0,1>1,2>2,3>3']);
    for (let k = 0; k < 4; k++) expect(graph.row(k, none).bundled, `row ${k}`).toBeUndefined();
    // Row 4 has 5 columns; its lane 3 and its node f4 bend into the next row's bundle.
    expect(drawn(graph, 5)[4]).toBe('4:0>0,1>1,2>2,3>4,4>4');
    // Row 5: f5 in column 3, f3's and f4's lines one bundle of 2 down to x.
    expect(graph.row(5, none)).toMatchObject({ lane: 3, colour: 5, bundled: 2 });
    expect(drawn(graph, 6)[5]).toBe('3:0>0,1>0,2>0,4>0,3>0');
    expect(graph.row(5, none).edges.find((edge) => edge.fromLane === 4).count).toBe(2);
  });

  /** @covers REQ-LOG-139 */
  it('names the bundle by the commit its links share at this end; none for a row without one', () => {
    const tips = Array.from({ length: 50 }, (_, i) => `t${i}${i === 0 ? '*' : ''} -> p`);
    const graph = graphOf(rowsOf(...tips, 'p'));
    // Row 49's upward stack: 41 links whose other ends differ, all ending at p, the row below.
    expect(graph.row(49, none).arrows[2].near).toBe('p');
    expect(bundleLinks(graph.row(49, none))).toEqual({ count: 41, to: 'p' });
    // Row 48 has a bundle of lines and no arrow in it: its 2 lanes, all leading to p.
    expect(bundleLinks(graph.row(48, none))).toEqual({ count: 2, to: 'p' });
    expect(bundleLinks(graph.row(2, none))).toBeNull();
    // Two stacks that share different commits: no name; a far end listed twice counts once.
    expect(bundleLinks({ lane: 3, colour: 0, current: false, edges: [], bundled: 3,
      arrows: [{ lane: 4, colour: 1, down: true, to: 'x', near: 'a', targets: [{ to: 'x', colour: 1 }, { to: 'x', colour: 2 }] },
        { lane: 4, colour: 1, down: false, to: 'y', near: 'b', targets: [{ to: 'y', colour: 1 }, { to: 'z', colour: 2 }] }] })).toEqual({ count: 3 });
  });

  /** @covers REQ-LOG-139 */
  it('takes only commit hashes from the page for the Quick Pick of every target, the subject as the label', () => {
    expect(FROM_WEBVIEW_KINDS).toContain('pickRevision');
    const a = 'a'.repeat(40);
    const b = 'b'.repeat(40);
    expect(revisionChoices([{ hash: a, subject: 'Fix it' }, { hash: 'HEAD~1', subject: 'x' }, { hash: `--${a}` }, null, { hash: b }], 10))
      .toEqual([{ label: 'Fix it', description: 'aaaaaaaa', hash: a }, { label: 'bbbbbbbb', description: 'bbbbbbbb', hash: b }]);
    expect(revisionChoices([{ hash: a, subject: 'y'.repeat(500) }], 10)[0].label).toHaveLength(200);
    expect(revisionChoices(Array.from({ length: 5 }, () => ({ hash: a })), 3)).toHaveLength(3);
    expect(revisionChoices('nope', 3)).toEqual([]);
    // The cap is taken before the hashes are checked: the page's list is read no further than it.
    expect(revisionChoices([{ hash: 'HEAD' }, { hash: 'HEAD' }, { hash: a }], 2)).toEqual([]);
    // A subject cannot draw an icon or reorder the line: no `$(`, and a bidirectional mark is its code.
    expect(revisionChoices([{ hash: a, subject: 'Fix $(check) \u202Eevil' }], 1)[0].label).toBe('Fix $ (check) ⟨U+202E⟩evil');
  });
});
