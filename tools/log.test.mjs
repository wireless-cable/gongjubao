/**
 * Graph layout — UT-LOG-001, UT-LOG-002.
 *
 * Each requirement is claimed by the test that asserts it, never by a blanket `@covers`
 * on this header. IT-LOG-001 builds the same shapes with real git and belongs to tier 2.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { layout, MAX_LANES } from '../src/core/log/layout.ts';
import { isMergeCommit } from '../src/core/log/columns.ts';
import { LANE_COLOUR_IDS, laneColourVariable } from '../src/core/log/lane-colours.ts';

/** `a -> b c` shorthand, newest first, so a fixture reads like the graph it describes. */
function graph(...lines) {
  return lines.map((line) => {
    const [hash, parents = ''] = line.split('->').map((part) => part.trim());
    return { hash, parents: parents ? parents.split(/\s+/) : [] };
  });
}

const laneOf = (result) => Object.fromEntries(result.rows.map((row) => [row.hash, row.lane]));

/** Every segment leaving `hash`, as `from->to@target` strings, for readable assertions. */
const edgesFrom = (result, hash) =>
  result.rows
    .find((row) => row.hash === hash)
    .edges.map((edge) => `${edge.fromLane}->${edge.toLane}@${edge.target}`)
    .sort();

/** @covers REQ-LOG-001 */
describe('UT-LOG-001 — lanes and edges follow the true parent set', () => {
  it('draws a linear history as one straight lane', () => {
    const result = layout(graph('a -> b', 'b -> c', 'c ->'));
    expect(laneOf(result)).toEqual({ a: 0, b: 0, c: 0 });
    expect(result.width).toBe(1);
    expect(edgesFrom(result, 'a')).toEqual(['0->0@b']);
  });

  it('gives a merge one lane per parent, converging again at the merge base', () => {
    // m has two parents; both sides rejoin at r, which is what puts r back in lane 0.
    const result = layout(graph('m -> a b', 'a -> r', 'b -> r', 'r ->'));
    expect(laneOf(result)).toEqual({ m: 0, a: 0, b: 1, r: 0 });
    expect(result.width).toBe(2);
    // The first parent goes straight down; the second fans out to its own lane.
    expect(edgesFrom(result, 'm')).toEqual(['0->0@a', '0->1@b']);
  });

  it('renders every edge of an octopus merge, not just the first two', () => {
    // REQ-LOG-001 names this case explicitly. Three parents means three segments.
    const result = layout(graph('o -> a b c', 'a ->', 'b ->', 'c ->'));
    expect(edgesFrom(result, 'o')).toEqual(['0->0@a', '0->1@b', '0->2@c']);
    expect(result.width).toBe(3);
  });

  it('keeps a five-parent octopus attributable, one segment per parent', () => {
    const result = layout(graph('o -> a b c d e', 'a ->', 'b ->', 'c ->', 'd ->', 'e ->'));
    const parents = result.rows[0].edges.map((edge) => edge.target).sort();
    expect(parents).toEqual(['a', 'b', 'c', 'd', 'e']);
    // Every segment carries the slot it left from, so none is anonymous.
    expect(result.rows[0].edges.map((edge) => edge.parentIndex).sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it('draws at most 500 parents and lanes, counts the rest, and keeps the first parent of each commit', () => {
    const names = (from, count) => Array.from({ length: count }, (_, at) => `p${from + at}`);
    // The largest merge that people have made has 66 parents: each has its segment, and no count.
    for (const count of [2, 16, 66, MAX_LANES]) {
      const [row] = layout([{ hash: 'm', parents: names(0, count) }]).rows;
      expect(row.edges.map((edge) => edge.target)).toEqual(names(0, count));
      expect(row).not.toHaveProperty('undrawn');
    }
    // A page after a commit with 50 000 parents, none of which is on it: 50 million segments without the limit.
    const page = [
      { hash: 'm', parents: names(0, 50_000) },
      { hash: 'n', parents: ['own', 'p3', 'new'] },
      ...Array.from({ length: 998 }, (_, at) => ({ hash: `c${at}`, parents: at === 997 ? [] : [`c${at + 1}`] })),
    ];
    const { rows, width } = layout(page);
    expect(width).toBe(MAX_LANES + 2);
    expect(rows[0]).toMatchObject({ undrawn: 50_000 - MAX_LANES });
    // The first parent always, a parent whose lane is open already, and not a new one.
    expect(rows[1].edges.filter((edge) => edge.parentIndex >= 0).map((edge) => edge.target)).toEqual(['own', 'p3']);
    expect(rows[1].undrawn).toBe(1);
    expect(rows[2].edges.at(-1)).toMatchObject({ target: 'c1', parentIndex: 0 });
    expect(rows.reduce((sum, row) => sum + row.edges.length, 0)).toBeLessThan(600_000);
    expect(isMergeCommit({ edges: [], undrawnLabel: '1 parent not drawn' })).toBe(true);
  });

  it('labels both lines of a criss-cross merge, so the crossing is attributable', () => {
    // REQ-LOG-001 forbids "crossed-but-unlabelled" edges. m2 reaches back to p, which m1
    // already claimed, so the two lines cross — and each still names its target.
    const result = layout(graph('m1 -> p q', 'm2 -> q p', 'p ->', 'q ->'));
    const crossing = result.rows.find((row) => row.hash === 'm2').edges;
    expect(crossing.every((edge) => edge.target !== undefined && edge.target !== '')).toBe(true);
    // The two segments leaving m2 end in different lanes: that is the crossing itself.
    const departures = crossing.filter((edge) => edge.parentIndex >= 0);
    expect(departures).toHaveLength(2);
    expect(new Set(departures.map((edge) => edge.toLane)).size).toBe(2);
  });

  it('draws the lanes that merely pass a row, not only the ones it starts', () => {
    // **A line travelling past a commit is a segment of that row.** In `m -> a b`, the row
    // for `a` has lane 1 holding `b`, which neither begins nor ends there — and without it
    // the graph shows a line that stops at `m` and reappears at `b` with nothing between.
    // `CI-TST-007` deleted the whole loop that emits these (`for (let i = 0; false; i++)`)
    // and the suite stayed green, so every fixture here happened to assert only departures.
    const result = layout(graph('m -> a b', 'a -> r', 'b -> r', 'r ->'));
    expect(edgesFrom(result, 'a')).toEqual(['0->0@r', '1->1@b']);
    // `parentIndex` is what tells the two kinds apart: -1 is a line passing through, and a
    // renderer that colours by parent slot needs the distinction.
    const passing = result.rows.find((row) => row.hash === 'a').edges
      .filter((edge) => edge.parentIndex === -1);
    expect(passing).toEqual([{ fromLane: 1, toLane: 1, target: 'b', parentIndex: -1 }]);
  });

  it('lands a segment in the lane its target actually takes, not the one it was queued in', () => {
    // `x` already left lane 0 waiting for `p`. `m`'s **first** parent is also `p`, so lane 1
    // is left waiting for it too, and when `p` arrives both lanes converge on it.
    //
    // The segment reads `1->0@p` rather than `1->1@p`, and that is the second pass doing its
    // job: a segment's bottom end is the lane its target actually lands in, which is only
    // known once that row has one. Asserted here because the first shape written for this
    // test expected `1->1@p` — the lane the parent was *queued* in — which is what the graph
    // would draw if the fix-up pass were dropped.
    const result = layout(graph('x -> p', 'm -> p q', 'p ->', 'q ->'));
    expect(laneOf(result).m).toBe(1);
    expect(laneOf(result).p).toBe(0);
    // Three segments, and each is a different kind: `0->0@p` is lane 0 travelling past this
    // row towards `p`, `1->0@p` is `m`'s first parent, `1->2@q` is its second.
    expect(edgesFrom(result, 'm')).toEqual(['0->0@p', '1->0@p', '1->2@q']);
  });

  it('reuses a lane a line has left rather than fanning out for ever', () => {
    // Two unrelated roots. The first frees lane 0 when it ends, so the second takes it back
    // and the graph is one column wide — not one column per root. `lanes.indexOf(null)`
    // returns 0 for exactly this case, so `>= 0` and `> 0` differ only here.
    expect(layout(graph('a ->', 'b ->')).width).toBe(1);
    expect(laneOf(layout(graph('a ->', 'b ->')))).toEqual({ a: 0, b: 0 });
  });

  it('lets two commits share a parent without opening a duplicate lane for it', () => {
    // b and c both point at d. One line of history, so one lane waiting for it.
    const result = layout(graph('a -> b c', 'b -> d', 'c -> d', 'd ->'));
    expect(laneOf(result).d).toBe(0);
    expect(result.width).toBe(2);
  });

  it('runs a segment off the bottom when its target is not on this page', () => {
    // REQ-LOG-100 loads more later; the stub is how the next page joins on.
    const result = layout(graph('a -> b', 'b -> off-page'));
    const last = result.rows.at(-1);
    expect(last.edges.map((edge) => edge.target)).toEqual(['off-page']);
  });

  it('handles an empty history and a single root commit', () => {
    expect(layout([])).toEqual({ rows: [], width: 0 });
    const single = layout(graph('only ->'));
    expect(single.rows).toHaveLength(1);
    expect(single.rows[0].edges).toEqual([]);
    expect(single.width).toBe(1);
  });

  it('does not invent a segment above a branch that starts on this very row', () => {
    // The regression this guards: the "is this lane already occupied" snapshot is taken
    // before new lanes are appended, so a freshly created lane reads as `undefined`
    // rather than `null` there. Testing `!== null` instead of `!= null` drew a
    // pass-through segment above a line that had not existed yet.
    const result = layout(graph('m -> a b', 'a ->', 'b ->'));
    const passThrough = result.rows[0].edges.filter((edge) => edge.parentIndex === -1);
    expect(passThrough).toEqual([]);
  });

  it('reuses a lane freed by a finished branch rather than growing for ever', () => {
    const result = layout(graph(
      'm -> a b', 'a -> r', 'b -> r', 'r -> s', 's -> t u', 't -> v', 'u -> v', 'v ->',
    ));
    // Two branches, one at a time: the second reuses the column the first gave back.
    expect(result.width).toBe(2);
  });
});

/** @covers REQ-LOG-002 */
describe('UT-LOG-002 — layout is a pure function, fast enough to run on every page', () => {
  it('imports without a VS Code host and returns a plain data structure', () => {
    // The import at the top of this file is the assertion: tier 1 runs under plain Node
    // with no `vscode` module available, so a stray import would fail before any test ran.
    const result = layout(graph('a -> b', 'b ->'));
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  /** A trunk with a branch merging back every tenth commit, about `trunk` × 1.1 commits. */
  const branchy = (trunk) => {
    const commits = [];
    for (let n = 0; n < trunk; n++) {
      const branching = n % 10 === 0 && n + 3 < trunk;
      commits.push({
        hash: `t${n}`,
        parents: n === trunk - 1 ? [] : branching ? [`t${n + 1}`, `b${n}`] : [`t${n + 1}`],
      });
      // The branch commit sits between its merge and the trunk commit it rejoins, which
      // is where `git log` would put it, and keeps its lane alive for three rows.
      if (branching) commits.push({ hash: `b${n}`, parents: [`t${n + 3}`] });
    }
    return commits;
  };

  it('lays out 10 000 commits completely, reusing lanes', () => {
    // REQ-LOG-002's acceptance is 10 000 commits in 200 ms. That number is the perf gate's
    // (`npm run check:perf`, the `graphLayout` benchmark); how the cost grows with the commits is
    // IT-LOG-002 under the `perf` label (a ratio measured here reads 13.09 against 12
    // under load). What tier 1 asserts does not depend on load: the layout is complete.
    // Every parent named is a commit in the list, bar the root's absence of any: an
    // unresolved parent holds its lane open to the bottom of the page, and a fixture full of
    // them measures that accident rather than the algorithm.
    const commits = branchy(9_000);
    const result = layout(commits);
    // The control: assert it actually laid the graph out, so a version that returned
    // early would fail here rather than posting an impressive ratio.
    expect(result.rows).toHaveLength(commits.length);
    expect(result.rows.length).toBeGreaterThan(9_000);
    // Width stays small because branches close: proof the lanes are being reused.
    expect(result.width).toBeLessThan(10);
  }, 120_000);

  it('is deterministic — the same input gives the same layout', () => {
    const input = graph('m -> a b', 'a -> r', 'b -> r', 'r ->');
    expect(layout(input)).toEqual(layout(input));
  });
});

/**
 * The graph's lane palette — UT-A11Y-010.
 *
 * @covers REQ-A11Y-010
 *
 * REQ-A11Y-010's acceptance is that "a custom theme overriding the contributed graph-lane
 * colours changes the graph", and the whole of that hangs on one agreement: the CSS custom
 * property the painter reads must be the one VS Code publishes for a colour the manifest
 * contributes. Nothing at runtime enforces it — `getPropertyValue` on a name nobody
 * declared returns an empty string, the canvas keeps whatever `strokeStyle` was set last,
 * and the graph renders in a single colour that looks deliberate.
 *
 * So the two ends are asserted against each other here rather than against a transcription
 * of either.
 */
describe('UT-A11Y-010 — the contributed lane colours', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const contributed = manifest.contributes.colors ?? [];

  it('contributes exactly the ids the painter cycles through, then a blame band for each', () => {
    // The blame column's runs are drawn in a faint band of their author's lane
    // colour, one per lane; and a revision tab's column in a tint of its own.
    expect(contributed.map((colour) => colour.id)).toEqual([
      ...LANE_COLOUR_IDS,
      ...LANE_COLOUR_IDS.map((id) => id.replace('graphLane', 'blameBand')),
      // A revision tab's column; the author's text, per theme kind.
      'gongjubao.blameRevisionBackground',
      ...LANE_COLOUR_IDS.map((id) => id.replace('graphLane', 'blameAuthor')),
      // REQ-DIF-117: the read-only columns' tint.
      'gongjubao.readOnlyBackground',
      // REQ-TW-033: a filtered view's header tint, and the Log's colour per filter type.
      'gongjubao.filteredView',
      ...['Branch', 'User', 'Date', 'Path', 'Text', 'Signature'].map((type) => `gongjubao.logFilter${type}`),
    ]);
  });

  /**
   * REQ-A11Y-010: a default is a theme reference. The exception: a
   * translucent overlay — `#RRGGBBAA` with alpha at most 0x40 — drawn over the editor's own
   * background may be a literal, as the age tint's rgba is; an opaque literal is a colour that
   * ignores the theme.
   */
  const allowedDefault = (value) => {
    const literal = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.exec(value);
    // A theme colour's id may end in a digit (`scmGraph.foreground3`), and is still a reference.
    if (!literal) return /^[a-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/.test(value);
    return literal[1] !== undefined && Number.parseInt(literal[1], 16) <= 0x40;
  };

  it('allows a translucent literal and refuses an opaque one (the control)', () => {
    expect(allowedDefault('charts.blue')).toBe(true);
    expect(allowedDefault('#3794FF30')).toBe(true);
    expect(allowedDefault('#3794FF40')).toBe(true);
    expect(allowedDefault('#3794FF41')).toBe(false);
    expect(allowedDefault('#3794FF')).toBe(false);
  });

  it('gives every lane a default in all four theme kinds', () => {
    // A colour with no default for a theme kind is undefined there, which is the empty
    // string again — in exactly the themes least likely to be tried.
    for (const colour of contributed) {
      expect(Object.keys(colour.defaults ?? {}).sort())
        .toEqual(['dark', 'highContrast', 'highContrastLight', 'light']);
      for (const value of Object.values(colour.defaults)) expect(allowedDefault(value), `${colour.id}: ${value}`).toBe(true);
    }
  });

  it('maps a lane to the custom property VS Code publishes for its id', () => {
    expect(laneColourVariable(0)).toBe('--vscode-gongjubao-graphLane1');
    expect(laneColourVariable(5)).toBe('--vscode-gongjubao-graphLane6');
  });

  it('keeps every id to a single dot, which is what makes that mapping safe', () => {
    // The first version used `gongjubao.graph.lane1` and shipped broken: VS Code
    // published `--vscode-gongjubao-graph.lane1`, replacing only the *first* dot, while
    // the painter replaced them all and read a variable nobody had defined. It resolved to
    // an empty string, the painter fell back, and every lane drew in one colour. One dot
    // leaves nothing to disagree about, whichever rule VS Code applies.
    for (const id of LANE_COLOUR_IDS) {
      expect(id.split('.')).toHaveLength(2);
    }
  });

  it('cycles, so a graph wider than the palette still has a colour for every lane', () => {
    expect(laneColourVariable(6)).toBe(laneColourVariable(0));
    expect(laneColourVariable(13)).toBe(laneColourVariable(1));
    // Negative lanes cannot occur, but a modulo that returns `undefined` for one would
    // paint `undefined` into `strokeStyle` and silently keep the previous colour.
    expect(laneColourVariable(-1)).toBe(laneColourVariable(1));
  });
});
