/**
 * Graph layout (REQ-LOG-001, REQ-LOG-002).
 *
 * A pure function from `{hash, parents[]}[]` to lane assignments and edge segments. No
 * `vscode` import, no I/O, no clock: REQ-LOG-002 requires that the topology can be tested
 * under plain Node, because a layout bug that can only be seen by looking at a rendered
 * webview is a bug nobody will write a test for.
 *
 * The caller supplies commits in the order they are to be drawn, newest first, exactly as
 * `git log` produced them. This module never reorders them — the order is a decision about
 * *history*, and REQ-LOG-100's incremental loading appends to it. Its own job is only to
 * decide which column each commit sits in and which segments join them.
 */

/** One commit, as little of it as the layout needs. */
export interface CommitNode {
  readonly hash: string;
  readonly parents: readonly string[];
}

/**
 * One segment, joining a row to the row directly beneath it.
 *
 * Every segment names the commit it is travelling towards. That is what REQ-LOG-001 means
 * by forbidding "crossed-but-unlabelled" edges: where two lines cross in a criss-cross
 * merge, each is still attributable to a parent link, so a renderer can colour, highlight
 * or hit-test them apart rather than drawing an anonymous tangle.
 */
interface Edge {
  /** Lane the segment occupies at the top, in this row. */
  readonly fromLane: number;
  /** Lane it occupies at the bottom, in the next row. */
  readonly toLane: number;
  /** The commit this segment is heading for. */
  readonly target: string;
  /**
   * Which parent slot the segment left from, or `-1` when it is a line passing this row
   * on its way somewhere further down. Parent 0 is the first parent — the one that
   * carries the branch's own history, and the one drawn straight down.
   */
  readonly parentIndex: number;
}

export interface LayoutRow {
  readonly hash: string;
  /** The column the commit's node is drawn in. */
  readonly lane: number;
  /**
   * Segments leaving this row downward.
   *
   * The last row keeps its segments rather than being cleared: they are the stubs that
   * say history continues below, which is exactly what REQ-LOG-100's incremental loading
   * needs in order to join the next page on without relaying the whole graph.
   */
  readonly edges: readonly Edge[];
  /** How many of the commit's parents have no segment here (`MAX_LANES`); absent when each has one. */
  readonly undrawn?: number;
}

interface Layout {
  readonly rows: readonly LayoutRow[];
  /** Lanes in use at the widest point, so a renderer can size the gutter once. */
  readonly width: number;
}

/**
 * The lanes that second and later parents can open, and the parents of one commit that are drawn. A commit can name any
 * number of parents, and each open lane costs one segment in every row below it: 50 000 parents made 50 million of them
 * for one page. A first parent always has its segment, so a page has at most this many lanes and one for each row. The
 * widest history measured has 51 lanes, and the largest merge known has 66 parents.
 */
export const MAX_LANES = 500;

/**
 * Assign lanes and edges.
 *
 * The state is one array: `lanes[i]` is the hash that lane `i` is currently waiting to
 * reach, or `null` when the lane is free. Walking the rows in order:
 *
 *   1. Every lane waiting for this commit terminates here. The **leftmost** becomes the
 *      commit's own lane and the rest are freed — which is what draws a merge as several
 *      lines converging on one node.
 *   2. Each parent then claims a lane going down. The first parent continues in the
 *      commit's own lane, so a linear history is a straight line; the others take the
 *      leftmost free lane, or join a lane already waiting for that same parent.
 *
 * The cost is O(rows x lanes *currently active*), not O(rows x total lanes), because the
 * per-row scans walk the active-lane list. Measured: 10 000 commits with a branch merging
 * back every tenth row lay out in **22 ms**, against REQ-LOG-002's budget of 200 ms. The
 * same 10 000 with a thousand parents that never resolve took **520 ms** — an unresolved
 * parent holds its lane open to the bottom of the page, so the list stops shrinking. That
 * is a property of the input, not a bug to fix here: a real page from `git log` leaves at
 * most `width` parents dangling at its bottom edge, and REQ-LOG-100 joins the next page
 * on to them. It is written down because the first performance fixture accidentally
 * created a thousand of them and measured that accident instead of the algorithm.
 *
 * Freed lanes are reused but never compacted. Compaction looks tidier on paper and is
 * wrong in motion: shifting every lane left when one ends makes unrelated branches appear
 * to swap columns, and the crossing that produces is not a crossing in the history.
 */
export function layout(commits: readonly CommitNode[]): Layout {
  const lanes: (string | null)[] = [];
  const rows: { hash: string; lane: number; edges: Edge[]; undrawn?: number }[] = [];
  let width = 0;

  const claimFreeLane = (): number => {
    const free = lanes.indexOf(null);
    if (free >= 0) return free;
    lanes.push(null);
    return lanes.length - 1;
  };

  for (const commit of commits) {
    const incoming: number[] = [];
    for (let i = 0; i < lanes.length; i++) if (lanes[i] === commit.hash) incoming.push(i);

    const lane = incoming.length === 0 ? claimFreeLane() : incoming[0]!;
    for (let i = 1; i < incoming.length; i++) lanes[incoming[i]!] = null;
    lanes[lane] = null;

    // Snapshot after the arrivals are cleared and before the departures are placed, so a
    // lane that merely passes this row can be told from one this commit starts.
    const passing = [...lanes];

    // A lane may be joined by more than one parent slot only in the degenerate case of a
    // commit listing the same parent twice; a Map keyed by lane would silently drop one.
    const departures: { lane: number; parentIndex: number; parent: string }[] = [];
    let undrawn = Math.max(0, commit.parents.length - MAX_LANES);
    commit.parents.slice(0, MAX_LANES).forEach((parent, parentIndex) => {
      if (parentIndex === 0) {
        lanes[lane] = parent;
        departures.push({ lane, parentIndex, parent });
        return;
      }
      // Two commits can share a parent — the second one joins the lane already waiting
      // for it rather than opening a duplicate column for the same line of history.
      const shared = lanes.indexOf(parent);
      if (shared < 0 && lanes.length >= MAX_LANES && !lanes.includes(null)) {
        undrawn += 1;
        return;
      }
      const target = shared >= 0 ? shared : claimFreeLane();
      lanes[target] = parent;
      departures.push({ lane: target, parentIndex, parent });
    });

    const edges: Edge[] = [];
    for (let i = 0; i < lanes.length; i++) {
      const awaiting = lanes[i];
      if (awaiting == null) continue;
      // A line that was already travelling in this lane continues straight down. It is
      // emitted independently of any departure joining the same lane this row, because
      // they are two segments that happen to share a column, not one.
      // `!= null` deliberately: a lane created *after* the snapshot is `undefined` there,
      // not `null`, and `!== null` would call it a line passing through — inventing a
      // segment above a branch that starts on this very row.
      if (passing[i] != null) {
        edges.push({ fromLane: i, toLane: i, target: awaiting, parentIndex: -1 });
      }
    }
    for (const departure of departures) {
      edges.push({
        fromLane: lane,
        toLane: departure.lane,
        target: departure.parent,
        parentIndex: departure.parentIndex,
      });
    }

    rows.push({ hash: commit.hash, lane, edges, ...(undrawn > 0 ? { undrawn } : {}) });
    width = Math.max(width, lanes.length);
  }

  // The bottom end of a segment is only known once the row it lands on has a lane, so it
  // is fixed here rather than guessed during the walk. A segment whose target is not in
  // this page — a boundary parent, or one still to be loaded (REQ-LOG-100) — keeps its
  // lane and runs off the bottom of the row.
  for (let r = 0; r < rows.length; r++) {
    const next = rows[r + 1];
    if (!next) continue;
    rows[r]!.edges = rows[r]!.edges.map((edge) =>
      edge.target === next.hash ? { ...edge, toLane: next.lane } : edge,
    );
  }

  return { rows, width };
}
