/**
 * Test harnesses for requirements whose subject does not exist yet.
 *
 * REQ-TST-011 wants property tests over the graph layout function (WP-3.1), REQ-TST-012
 * an exhaustive truth table over the rewrite-safety predicate (WP-4.1), REQ-TST-013 a
 * patch-construction round-trip (WP-1.4). None of that code is written, so none of those
 * requirements can be *met* here — but the machinery each needs can be, and building it
 * now is what stops each of those packages inventing its own.
 *
 * The harnesses are tested; the assertions they will carry are not, because there is
 * nothing yet to assert about.
 */

/**
 * A deterministic pseudo-random source.
 *
 * Property tests must be reproducible: "1 000 generated DAGs pass" is only a useful
 * claim if a failing one can be replayed from its seed.
 */
export function seededRandom(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    // A 32-bit xorshift — small, fast, and adequate for shaping test data.
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x100000000;
  };
}

/**
 * Generate a random commit DAG (REQ-TST-011).
 *
 * Commits are produced in topological order — a parent always precedes its children —
 * because that is the order git log emits and the order any layout consumes.
 */
export function generateDag({ seed = 1, commits = 40, maxParents = 3, mergeChance = 0.25 } = {}) {
  const random = seededRandom(seed);
  const nodes = [];

  for (let i = 0; i < commits; i++) {
    const parents = [];
    if (i > 0) {
      const isMerge = random() < mergeChance && i > 2;
      const count = isMerge ? 2 + Math.floor(random() * (maxParents - 1)) : 1;
      const candidates = new Set();
      for (let p = 0; p < count; p++) {
        // Parents are chosen from earlier commits only, keeping the graph acyclic.
        candidates.add(Math.floor(random() * i));
      }
      parents.push(...[...candidates].sort((a, b) => b - a).map((index) => nodes[index].id));
    }
    nodes.push({ id: `c${String(i).padStart(4, '0')}`, parents });
  }
  return nodes;
}

/**
 * The four invariants REQ-TST-011 names, as predicates over a layout.
 *
 * A layout is `{ rows: [{ id, lane, row, edges: [{ to, fromLane, toLane }] }], laneCount }`.
 * WP-3.1 supplies the layout; these say what it must satisfy.
 */
export const LAYOUT_INVARIANTS = {
  oneLanePerCommit(layout) {
    const seen = new Map();
    for (const row of layout.rows) {
      const key = `${row.row}`;
      if (seen.has(key) && seen.get(key) !== row.lane) return `row ${row.row} holds two lanes`;
      seen.set(key, row.lane);
      if (typeof row.lane !== 'number' || row.lane < 0) return `${row.id} has no lane`;
    }
    return null;
  },

  noOverlappingEdges(layout) {
    const cells = new Set();
    for (const row of layout.rows) {
      for (const edge of row.edges ?? []) {
        const cell = `${row.row}:${edge.fromLane}->${edge.toLane}`;
        if (cells.has(cell)) return `two edges share cell ${cell}`;
        cells.add(cell);
      }
    }
    return null;
  },

  edgesTerminateAtParents(layout, dag) {
    const rowOf = new Map(layout.rows.map((row) => [row.id, row.row]));
    const byId = new Map(dag.map((node) => [node.id, node]));
    for (const row of layout.rows) {
      const node = byId.get(row.id);
      if (!node) return `${row.id} is laid out but not in the graph`;
      for (const parent of node.parents) {
        if (!rowOf.has(parent)) continue; // outside the loaded window
        const edge = (row.edges ?? []).find((candidate) => candidate.to === parent);
        if (!edge) return `${row.id} has no edge to parent ${parent}`;
      }
    }
    return null;
  },

  laneCountBounded(layout) {
    const highest = Math.max(-1, ...layout.rows.map((row) => row.lane));
    if (layout.laneCount <= highest) return `laneCount ${layout.laneCount} is below the highest lane ${highest}`;
    return null;
  },
};

/** Run every invariant, returning the failures. */
export function checkLayout(layout, dag) {
  return Object.entries(LAYOUT_INVARIANTS)
    .map(([name, check]) => {
      const failure = check(layout, dag);
      return failure ? `${name}: ${failure}` : null;
    })
    .filter(Boolean);
}

/**
 * An exhaustive truth table over boolean inputs (REQ-TST-012).
 *
 * "Every combination has an asserted expected result" is a claim about completeness, so
 * the harness generates the combinations rather than trusting a hand-written list to be
 * exhaustive — 2^6 is 64 rows, and a hand-written 64 is a hand-written 63 waiting to
 * happen.
 */
export function truthTable(names) {
  const rows = [];
  for (let mask = 0; mask < 2 ** names.length; mask++) {
    const row = {};
    names.forEach((name, index) => {
      row[name] = Boolean(mask & (1 << index));
    });
    rows.push(row);
  }
  return rows;
}

/** The inputs REQ-TST-012 enumerates for the rewrite-safety predicate. */
export const REWRITE_SAFETY_INPUTS = [
  'onCurrentBranch',
  'pushed',
  'onProtectedBranch',
  'isMergeCommit',
  'isRootCommit',
  'operationInProgress',
];

/**
 * A patch round-trip against a real repository (REQ-TST-013).
 *
 * Builds the patch, applies it with `git apply --cached`, and returns the resulting index
 * tree so a caller can compare it with the expected one. Spawns git, so this belongs to
 * tier 2.
 */
export function applyToIndex(fixture, patch) {
  fixture.git('apply', '--cached', '--whitespace=nowarn', '-', { input: patch });
  return fixture.git('write-tree').trim();
}

/** The tree a path currently has in the index, for comparison after a round-trip. */
export function indexTree(fixture) {
  return fixture.git('write-tree').trim();
}
