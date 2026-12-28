/**
 * What the graph asks git for (REQ-LOG-009), and what it does with
 * collapsible runs once it has the answer (REQ-LOG-008).
 */

import { RecordSplitter } from '../git/delimited';
import type { GraphOrder } from './protocol';
import { filterArgs, NO_FILTERS, type GrepSyntax, type LogFilters } from './filters';
import type { CommitNode } from './layout';

/**
 * The record format the graph reads, in `RecordSplitter`'s form: NUL before each value, which no value can
 * hold, so a name or a subject with any other byte in it cannot move the refs or the signature.
 * `%D` needs `--decorate=full` to be parseable; see `refs.ts` for why.
 */
export const GRAPH_FORMAT =
  '%x00%H%x00%P%x00%an%x00%ae%x00%cn%x00%ce%x00%aI%x00%cI%x00%D%x00%G?%x00%s';

/** The values of `GRAPH_FORMAT`, in order, for a parser that cannot drift from it. */
export const GRAPH_FIELDS = [
  'hash', 'parents', 'author', 'authorEmail', 'committer', 'committerEmail',
  'authorDate', 'commitDate', 'refs', 'signature', 'subject',
] as const;

/**
 * One commit as the graph's `git log` printed it: a value for each of `GRAPH_FIELDS`. Empty for a commit that could
 * not be read: `--skip` and "is there more" count what git printed, so a page must hold its place.
 */
export type GraphRecord = readonly string[];

/** The graph's commits as they arrive, each as soon as its last value is whole. */
export class GraphSplitter {
  private readonly records = new RecordSplitter(GRAPH_FIELDS.length, false);

  push(chunk: string): GraphRecord[] {
    return this.records.push(chunk).map((record) => record.head);
  }

  end(): GraphRecord[] {
    return this.records.end().map((record) => record.head);
  }
}

export interface GraphQuery {
  readonly order: GraphOrder;
  readonly firstParentOnly: boolean;
  readonly noMerges: boolean;
  /** How many commits to ask for. REQ-LOG-100 pages; this is one page. */
  readonly limit: number;
  /** How many commits to skip — the page offset. See `graphArgs` for why not a cursor. */
  readonly skip?: number;
  /** REQ-LOG-030's five dimensions. Absent means an unfiltered view. */
  readonly filters?: LogFilters;
  /**
   * Ask for `%G?`. Only the signature filter needs it on the page (REQ-LOG-118); absent, the
   * slot stays in the format but empty.
   *
   * Measured: `%G?` runs the verifier once per *signed* commit, so 200
   * ssh-signed commits took **1 998 ms** with it and **8 ms** without — a default page of a
   * signed repository was ~5 s of git before a row could be drawn.
   */
  readonly signatures?: boolean;
  /** REQ-LOG-136: walk the agent checkpoint refs too (`log.showAgentCheckpoints`). Absent hides them. */
  readonly showAgentCheckpoints?: boolean;
  /** How git reads the regex of the text filter. */
  readonly syntax?: GrepSyntax;
}

/** `GRAPH_FORMAT`, with the signature slot emptied unless the query asks for it. */
const formatFor = (query: GraphQuery): string =>
  query.signatures ? GRAPH_FORMAT : GRAPH_FORMAT.replace('%G?', '');

/**
 * Build the `git log` argument vector.
 *
 * All four flags were confirmed present in git 2.55 before being relied on:
 * `--date-order`, `--topo-order`, `--first-parent` and `--no-merges`.
 *
 * `--date-order` rather than the default: git's default is *reverse chronological with
 * topological constraints*, which is neither of the two orders REQ-LOG-009 offers by
 * name. Asking for what we mean beats accepting a default that resembles it.
 *
 * **Paging is `--skip`, not a cursor, and that was measured rather than chosen.** The
 * first version of this took the last hash of a page and asked for `<hash>^@` — "the
 * parents of" — which reads like the obvious cursor and silently loses history. On the
 * octopus fixture, page 1 returned the merge and `two`; page 2 from `two^@` returned only
 * `base`, and the branches `one` and `three` disappeared from the graph entirely, because
 * `^@` walks one commit's ancestry rather than every tip still pending. `--skip` over the
 * same ordered walk pages exactly: 2+2+1 across three pages reproduced all five commits
 * in the order the unpaged command gave them.
 *
 * It re-walks from the start for each page, which is a real cost on a long history and is
 * REQ-LOG-100's problem to solve in WP-3.5. A correct page that costs more beats a cheap
 * one that drops branches.
 */
export function graphArgs(query: GraphQuery): string[] {
  const args = [
    'log',
    query.order === 'topological' ? '--topo-order' : '--date-order',
    `--format=${formatFor(query)}`,
    '--decorate=full',
    '-z',
    `--max-count=${query.limit}`,
  ];
  if (query.firstParentOnly) args.push('--first-parent');
  if (query.noMerges) args.push('--no-merges');

  if (query.skip) args.push(`--skip=${query.skip}`);

  // The refs, the grep, the author and date bounds and the pathspec all come from one
  // place (REQ-LOG-030), so there is a single answer to "what is this view showing" and
  // the option terminator sits in exactly one spot.
  args.push(...filterArgs(query.filters ?? NO_FILTERS, query.showAgentCheckpoints, query.syntax));
  return args;
}

/**
 * The same walk as `graphArgs`, unbounded — no `--max-count`, no `--skip` — for one
 * process that the Log reads a page at a time. Only the options before the terminator are
 * touched: after it come refs and paths, which may be spelled like anything.
 */
export function streamGraphArgs(query: GraphQuery): string[] {
  const args = graphArgs({ ...query, skip: 0, limit: 1 });
  // `graphArgs` writes the terminator (`filterArgs`, REQ-LOG-030), before any `--` and its paths. Without one
  // every argument is an option: -1 would carry the last one past the filter.
  const found = args.indexOf('--end-of-options');
  const end = found < 0 ? args.length : found;
  return [...args.slice(0, end).filter((arg) => arg !== '--max-count=1'), ...args.slice(end)];
}

interface WireEdge {
  readonly fromLane: number;
  readonly toLane: number;
  readonly target: string;
  readonly parentIndex: number;
}

interface WireRow<E extends WireEdge> {
  readonly hash: string;
  readonly edges: readonly E[];
  /** Set by `packEdges`: the row's straight pass-through segments were left out, `unpackEdges` puts them back. */
  readonly implied?: true;
}

/**
 * The straight pass-through segments row `k` has, as the row above predicts them: every line that left the row above
 * for a lane and is not ending at this row carries on down that lane, with its target. `layout` puts a row's pass-through segments first, in lane order, then its own links.
 */
function predictedPassing(above: readonly WireEdge[], hash: string): Map<number, WireEdge> {
  const lanes = new Map<number, WireEdge>();
  for (const edge of above) {
    if (edge.target === hash || lanes.has(edge.toLane)) continue;
    lanes.set(edge.toLane, {
      fromLane: edge.toLane, toLane: edge.toLane, target: edge.target, parentIndex: -1,
    });
  }
  return lanes;
}

const sameEdge = (a: WireEdge, b: WireEdge): boolean => a.fromLane === b.fromLane && a.toLane === b.toLane
  && a.target === b.target && a.parentIndex === b.parentIndex
  && Object.keys(a).length === Object.keys(b).length;

/**
 * A page's rows with every pass-through segment the row above already says left out.
 *
 * `layout` gives each row a segment for every line passing it, so a page under N open branches carries N segments per
 * row: 1 000 rows under 400 feature branches were 241 000 segments, a 26 MB `graph` message, sent on every show of the
 * Log (measured in a soak test). What is left is what the row above cannot predict: the row's own links, a line that
 * bends into the next row's node, and a stub that changes. The first row of `rows` is kept whole, so each message
 * stands alone; a row whose segments are not in `layout`'s order is kept whole too, so `unpackEdges` is exact.
 */
export function packEdges<E extends WireEdge, R extends WireRow<E>>(rows: readonly R[]): R[] {
  return rows.map((row, k) => {
    if (k === 0) return row;
    const predicted = predictedPassing(rows[k - 1]!.edges, row.hash);
    if (predicted.size === 0) return row;
    // `unpackRow` gives back exactly these edges when the pass-throughs come first, in rising lane order, and cover
    // every predicted lane; checked here in the one pass, not by unpacking the row again (UT-PERF-117 does that).
    const kept: E[] = [];
    let lane = -Infinity;
    let own = false;
    let covered = 0;
    for (const edge of row.edges) {
      if (edge.parentIndex !== -1) { own = true; kept.push(edge); continue; }
      if (own || edge.fromLane <= lane) return row;
      lane = edge.fromLane;
      const guess = predicted.get(edge.fromLane);
      if (guess !== undefined) covered += 1;
      if (guess === undefined || !sameEdge(edge, guess)) kept.push(edge);
    }
    return covered < predicted.size || kept.length === row.edges.length ? row : { ...row, edges: kept, implied: true as const };
  });
}

/** The inverse of `packEdges`, for the page: every row's segments as `layout` gave them. */
export function unpackEdges<E extends WireEdge, R extends WireRow<E>>(rows: readonly R[]): R[] {
  const out: R[] = [];
  for (const row of rows) {
    if (row.implied !== true || out.length === 0) { out.push(row); continue; }
    const { implied: _implied, ...rest } = row;
    out.push({ ...rest, edges: unpackRow(out[out.length - 1]!.edges, row) } as unknown as R);
  }
  return out;
}

function unpackRow(above: readonly WireEdge[], row: WireRow<WireEdge>): WireEdge[] {
  const passing = predictedPassing(above, row.hash);
  const own: WireEdge[] = [];
  for (const edge of row.edges) {
    if (edge.parentIndex === -1) passing.set(edge.fromLane, edge);
    else own.push(edge);
  }
  return [...[...passing.entries()].sort((a, b) => a[0] - b[0]).map(([, edge]) => edge), ...own];
}

/** REQ-LOG-134: a parent link longer than this many rows collapses to two arrows. */
export const COMPACT_SPAN = 6;

/** One drawn segment of a compact row: columns, not lanes; `colour` is the layout's lane, so a line keeps its hue. */
export interface CompactEdge {
  readonly fromLane: number;
  readonly toLane: number;
  readonly colour: number;
  /** On HEAD's first-parent chain: drawn heavier, never collapsed. */
  readonly current: boolean;
  /** Set when 2 or more segments of the bundle land on this pair of drawn columns: drawn as one line. */
  readonly count?: number;
}

/** The end of a collapsed link: drawn in this row's column `lane`, pointing at the commit `to` at its other end. */
export interface CompactArrow {
  readonly lane: number;
  readonly colour: number;
  /** Down at the child's end (the parent is below), up at the parent's end. */
  readonly down: boolean;
  readonly to: string;
  /** Set for a stack of 2 or more arrows in the bundle: each arrow's commit and colour, in row order. */
  readonly targets?: readonly { readonly to: string; readonly colour: number }[];
  /** A stack's commit at this end, which every link in it shares: the row below for upward arrows, above for down. */
  readonly near?: string;
}

export interface CompactRow {
  /** The node's column. */
  readonly lane: number;
  readonly colour: number;
  readonly current: boolean;
  readonly edges: readonly CompactEdge[];
  readonly arrows: readonly CompactArrow[];
  /** How many packed columns the bundle holds (absent: the row draws all its columns). */
  readonly bundled?: number;
  /** The commit the bundle's links share at this row's end, when they share one (REQ-LOG-139's tooltip and menu). */
  readonly bundleTo?: string;
}

/** REQ-LOG-139: the most columns a compact row draws; the rest share the bundle in the last one. */
export const COMPACT_COLUMNS = 5;
const BUNDLE = COMPACT_COLUMNS - 1;

/**
 * REQ-LOG-139: the drawn column of packed column `column` in a row of `count` packed columns with the node at `node`.
 * The node and the columns left of the bundle keep their place; a node past the bundle takes the column before it.
 */
export function drawnColumn(column: number, node: number, count: number): number {
  if (count <= COMPACT_COLUMNS) return column;
  if (node < BUNDLE) return Math.min(column, BUNDLE);
  return column === node ? BUNDLE - 1 : column < BUNDLE - 1 ? column : BUNDLE;
}

/**
 * REQ-LOG-139: what the bundle of `row` stands for, for its tooltip: how many commits its arrows point at (else the
 * lanes it holds), and the commit its links share at this end, if they share one. Null for a row with no bundle.
 */
export function bundleLinks(row: CompactRow): { readonly count: number; readonly to?: string } | null {
  if (row.bundled === undefined) return null;
  const targets = new Set(row.arrows.filter((arrow) => arrow.lane === BUNDLE).flatMap((arrow) => (arrow.targets ?? [arrow]).map((each) => each.to)));
  const count = targets.size > 0 ? targets.size : row.bundled;
  return row.bundleTo === undefined ? { count } : { count, to: row.bundleTo };
}

interface GraphRowShape {
  readonly hash: string;
  readonly lane: number;
  readonly edges: readonly { readonly fromLane: number; readonly toLane: number; readonly target: string; readonly parentIndex: number }[];
  readonly refs?: readonly { readonly kind: string }[];
}

/**
 * REQ-LOG-134 (DESIGN §11.4 method A): the graph with long links collapsed and each row's lanes packed.
 *
 * The layout stays the one answer about topology (`layout`); this only decides, per row, which of its
 * segments are drawn and in which column. A parent link is followed from the row it leaves through the lane it passes
 * down (its *path*); a path longer than `COMPACT_SPAN` rows keeps its first and its last segment, each ending in an
 * arrow to the other end, and gives up its lane between. Each row then numbers the lanes it still draws from the left.
 * Never collapsed: HEAD's first-parent chain (pinned to column 0) and the selected commits' own links.
 *
 * Built once per row as rows arrive (`append`, O(segments)); a row is drawn on demand (`row`), so a selection change
 * costs the rows on screen and nothing else.
 */
export class CompactGraph {
  private rows: GraphRowShape[] = [];
  private readonly at = new Map<string, number>();
  /**
   * Per segment, flat (row `k`'s segments from `offsets[k]`): the row its path left from (-1: none known), whether
   * that was a first-parent link, and the row of its target once loaded (-1 until then; a row never moves until a
   * reload). Flat because three small typed arrays per row cost more than their contents at 250 000 rows.
   */
  private readonly offsets: number[] = [];
  private starts = new Int32Array(1024);
  private firsts = new Uint8Array(1024);
  private ends = new Int32Array(1024);
  private segments = 0;
  /** `append`'s scratch, per lane: the row it was written for, and the row above's first segment into that lane. */
  private arriving = new Int32Array(64);
  /** `width`'s scratch: the row each lane was last counted in. */
  private counted = new Int32Array(16);
  private readonly chain = new Set<number>();
  /** The chain's last row so far (-1: no HEAD row yet), and the rows searched for HEAD. */
  private tail = -1;
  private searched = 0;
  /** How many rows had arrived when the chain was last extended. */
  private extended = -1;
  /** The widest row so far, and the rows it has been measured over. */
  private widest = 0;
  private measured = 0;

  constructor(private readonly span = COMPACT_SPAN) {}

  append(rows: readonly GraphRowShape[]): void {
    for (const row of rows) {
      const k = this.rows.length;
      this.rows.push(row);
      this.at.set(row.hash, k);
      const above = this.rows[k - 1];
      const base = this.segments;
      this.offsets.push(base);
      this.grow(base + row.edges.length);
      // The row above's first segment into each lane, stamped with this row so the scratch is never cleared.
      if (above) {
        for (let j = above.edges.length - 1; j >= 0; j--) {
          const lane = above.edges[j]!.toLane;
          if (lane * 2 + 1 >= this.arriving.length) {
            const grown = new Int32Array(Math.max((lane + 1) * 2, this.arriving.length * 2));
            grown.set(this.arriving);
            this.arriving = grown;
          }
          this.arriving[lane * 2] = k;
          this.arriving[lane * 2 + 1] = j;
        }
      }
      row.edges.forEach((edge, i) => {
        this.ends[base + i] = -1;
        if (edge.parentIndex >= 0) {
          this.starts[base + i] = k;
          this.firsts[base + i] = edge.parentIndex === 0 ? 1 : 0;
          return;
        }
        // Where the line arriving from the row above came from: the first segment into the lane for this target. A
        // parent link joining a lane already waiting for that parent ends there; the line carrying on is the older one.
        const lane = edge.fromLane;
        let from = above && lane * 2 < this.arriving.length && this.arriving[lane * 2] === k ? this.arriving[lane * 2 + 1]! : -1;
        if (from >= 0 && above!.edges[from]!.target !== edge.target) {
          from = above!.edges.findIndex((each) => each.toLane === lane && each.target === edge.target);
        }
        this.starts[base + i] = from < 0 ? -1 : this.starts[this.offsets[k - 1]! + from]!;
        this.firsts[base + i] = from < 0 ? 0 : this.firsts[this.offsets[k - 1]! + from]!;
      });
      this.segments = base + row.edges.length;
    }
  }

  private grow(size: number): void {
    if (size <= this.starts.length) return;
    const length = Math.max(size, this.starts.length * 2);
    const starts = new Int32Array(length); starts.set(this.starts); this.starts = starts;
    const firsts = new Uint8Array(length); firsts.set(this.firsts); this.firsts = firsts;
    const ends = new Int32Array(length); ends.set(this.ends); this.ends = ends;
  }

  /** The row of `hash`, or -1 when it is not loaded. */
  indexOf(hash: string): number {
    return this.at.get(hash) ?? -1;
  }

  /** HEAD's first-parent chain, as row numbers: from the first row decorated HEAD, down its first parents loaded. */
  private current(): Set<number> {
    // Extended as rows arrive, never rebuilt: a reload makes a new graph.
    if (this.extended === this.rows.length) return this.chain;
    this.extended = this.rows.length;
    if (this.tail < 0) {
      for (; this.searched < this.rows.length && this.tail < 0; this.searched++) {
        if (this.rows[this.searched]!.refs?.some((ref) => ref.kind === 'head')) this.tail = this.searched;
      }
      if (this.tail < 0) return this.chain;
      this.chain.add(this.tail);
    }
    for (;;) {
      const first = this.rows[this.tail]!.edges.find((edge) => edge.parentIndex === 0);
      const next = first ? this.at.get(first.target) ?? -1 : -1;
      if (next < 0 || this.chain.has(next)) return this.chain;
      this.chain.add(next);
      this.tail = next;
    }
  }

  /** Whether segment `i` of row `k` is on a path drawn as two arrows, and that path's rows. */
  private collapsed(k: number, i: number, selected: ReadonlySet<number>): { s: number; t: number } | null {
    const at = this.offsets[k]! + i;
    const s = this.starts[at]!;
    if (s < 0) return null;
    if (this.ends[at]! < 0) this.ends[at] = this.at.get(this.rows[k]!.edges[i]!.target) ?? -1;
    const t = this.ends[at]! < 0 ? Infinity : this.ends[at]!;
    if (t - s <= this.span || selected.has(s) || selected.has(t)) return null;
    if (this.firsts[at] === 1 && this.current().has(s)) return null;
    return { s, t };
  }

  private hidden(k: number, i: number, selected: ReadonlySet<number>): boolean {
    const path = this.collapsed(k, i, selected);
    return path !== null && k > path.s && k < path.t - 1;
  }

  private kept(k: number, i: number): boolean {
    const at = this.offsets[k]! + i;
    const s = this.starts[at]!;
    return s >= 0 && this.firsts[at] === 1 && this.current().has(s);
  }

  /** The lanes row `k` draws, in column order: the current branch's first, then by lane. */
  private columns(k: number, selected: ReadonlySet<number>): number[] {
    const row = this.rows[k]!;
    const lanes = new Set<number>([row.lane]);
    const pinned = new Set<number>();
    if (this.current().has(k)) pinned.add(row.lane);
    row.edges.forEach((edge, i) => {
      if (this.hidden(k, i, selected)) return;
      lanes.add(edge.fromLane);
      if (this.kept(k, i)) pinned.add(edge.fromLane);
    });
    this.rows[k - 1]?.edges.forEach((edge, i) => {
      if (this.hidden(k - 1, i, selected)) return;
      lanes.add(edge.toLane);
      if (this.kept(k - 1, i)) pinned.add(edge.toLane);
    });
    return [...lanes].sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a)) || a - b);
  }

  /** Row `k` as drawn, with `selected` the selected rows' numbers. */
  row(k: number, selected: ReadonlySet<number>): CompactRow {
    const row = this.rows[k]!;
    const here = this.columns(k, selected);
    const below = k + 1 < this.rows.length ? this.columns(k + 1, selected) : null;
    const node = here.indexOf(row.lane);
    const nodeBelow = below ? below.indexOf(this.rows[k + 1]!.lane) : node;
    const top = (lane: number): number => drawnColumn(here.indexOf(lane), node, here.length);
    const bottom = below ? (lane: number): number => drawnColumn(below.indexOf(lane), nodeBelow, below.length) : top;
    const edges: CompactEdge[] = [];
    const arrows: CompactArrow[] = [];
    const wide = here.length > COMPACT_COLUMNS;
    const wideBelow = below !== null && below.length > COMPACT_COLUMNS;
    /** The parents the segments in the bundle lead to: one of them is the commit they share. */
    const leading = new Set<string>();
    row.edges.forEach((edge, i) => {
      if (this.hidden(k, i, selected)) return;
      // A segment off the bottom of the loaded rows keeps its lane's place, as the layout does.
      const drawn = { fromLane: top(edge.fromLane), toLane: bottom(edge.toLane), colour: edge.fromLane, current: this.kept(k, i) };
      edges.push(drawn);
      if ((wide && drawn.fromLane === BUNDLE) || (wideBelow && drawn.toLane === BUNDLE)) leading.add(edge.target);
      const path = this.collapsed(k, i, selected);
      if (path && k === path.t - 1) arrows.push({ lane: top(edge.fromLane), colour: edge.fromLane, down: false, to: this.rows[path.s]!.hash });
    });
    this.rows[k - 1]?.edges.forEach((edge, i) => {
      const path = this.collapsed(k - 1, i, selected);
      // In the colour of the lane the line runs down, as its other end's arrow is.
      if (path && k - 1 === path.s) arrows.push({ lane: top(edge.toLane), colour: edge.toLane, down: true, to: edge.target });
    });
    const shape = { lane: drawnColumn(node, node, here.length), colour: row.lane, current: this.current().has(k), edges, arrows };
    if (!wide && !wideBelow) return shape;
    const grouped = this.bundle(k, edges, arrows, wide);
    if (!wide) return { ...shape, ...grouped };
    // The commit shared at this end: an upward arrow's link ends at the row below, a downward one's at the row above.
    const ends = new Set(grouped.arrows.filter((arrow) => arrow.lane === BUNDLE).map((arrow) => this.rows[k + (arrow.down ? -1 : 1)]?.hash));
    const shared = ends.size > 0 ? ends : leading;
    const bundleTo = shared.size === 1 ? [...shared][0] : undefined;
    return { ...shape, ...grouped, bundled: here.length - BUNDLE, ...(bundleTo === undefined ? {} : { bundleTo }) };
  }

  /** REQ-LOG-139: the segments on one pair of drawn columns as one line, the arrows in the bundle as stacks. */
  private bundle(k: number, edges: readonly CompactEdge[], arrows: readonly CompactArrow[], stacked: boolean): Pick<CompactRow, 'edges' | 'arrows'> {
    const lines = new Map<number, CompactEdge>();
    for (const edge of edges) {
      const key = edge.fromLane * 1024 + edge.toLane;
      const seen = lines.get(key);
      lines.set(key, seen ? { ...seen, current: false, count: (seen.count ?? 1) + 1 } : edge);
    }
    if (!stacked) return { edges: [...lines.values()], arrows };
    const kept = arrows.filter((arrow) => arrow.lane !== BUNDLE);
    for (const down of [true, false]) {
      const stack = arrows.filter((arrow) => arrow.lane === BUNDLE && arrow.down === down);
      if (stack.length < 2) { kept.push(...stack); continue; }
      // A commit not loaded yet sorts last; two of them compare equal (Infinity - Infinity is NaN).
      const at = (hash: string): number => this.at.get(hash) ?? Infinity;
      const targets = stack.map(({ to, colour }) => ({ to, colour })).sort((a, b) => (at(a.to) - at(b.to)) || 0);
      const near = this.rows[k + (down ? -1 : 1)]?.hash;
      kept.push({ lane: BUNDLE, colour: targets[0]!.colour, down, to: targets[0]!.to, targets, ...(near === undefined ? {} : { near }) });
    }
    return { edges: [...lines.values()], arrows: kept };
  }

  /**
   * The most columns any row draws with nothing selected: the graph column's width (REQ-LOG-114).
   *
   * ponytail: measured once per row, as the rows arrive (each slice re-measures its first row's neighbour). A row
   * whose long link's other end arrives in a later page draws one column fewer than it was measured at, so the
   * column can be a lane wider than it needs; re-measuring everything per slice made streaming 250 000 rows
   * quadratic. Upgrade: re-measure the rows a newly loaded target shortens, when that lane shows.
   */
  width(): number {
    const none = new Set<number>();
    for (let k = Math.max(0, this.measured - 1); k < this.rows.length; k++) this.widest = Math.max(this.widest, this.count(k, none));
    this.measured = this.rows.length;
    return this.widest;
  }

  /** How many columns row `k` draws: `columns(k).length`, without building the list (`width` counts every row). */
  private count(k: number, selected: ReadonlySet<number>): number {
    const stamp = k + 1;
    let count = 0;
    const mark = (lane: number): void => {
      if (lane >= this.counted.length) {
        const grown = new Int32Array(Math.max(lane + 1, this.counted.length * 2));
        grown.set(this.counted);
        this.counted = grown;
      }
      if (this.counted[lane] !== stamp) {
        this.counted[lane] = stamp;
        count++;
      }
    };
    const row = this.rows[k]!;
    mark(row.lane);
    for (let i = 0; i < row.edges.length; i++) if (!this.hidden(k, i, selected)) mark(row.edges[i]!.fromLane);
    const above = this.rows[k - 1];
    if (above) for (let i = 0; i < above.edges.length; i++) if (!this.hidden(k - 1, i, selected)) mark(above.edges[i]!.toLane);
    return count;
  }
}

interface CollapsedRun {
  /** The commit the dotted segment hangs beneath. */
  readonly from: string;
  /** The commit it lands on. */
  readonly to: string;
  /** How many commits are hidden between them. */
  readonly hidden: number;
}

/**
 * REQ-LOG-008: find the linear runs that can collapse to one dotted segment.
 *
 * A run is a maximal stretch of commits each having exactly one parent and exactly one
 * child, carrying no refs — a stretch where nothing happened worth a row. The acceptance
 * is specific: collapsing a 50-commit linear run yields one segment labelled 50.
 *
 * Commits carrying refs are never swallowed. A branch tip or tag hidden inside a dotted
 * line is a thing the user was looking for and cannot see, which is worse than a long
 * list.
 */
export function linearRuns(
  commits: readonly CommitNode[],
  hasRefs: (hash: string) => boolean,
): CollapsedRun[] {
  const childCount = new Map<string, number>();
  for (const commit of commits) {
    for (const parent of commit.parents) {
      childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
    }
  }

  const runs: CollapsedRun[] = [];
  let index = 0;
  while (index < commits.length) {
    const start = commits[index]!;
    // A run hangs *beneath* `start`, so `start` itself is kept and only what follows is
    // considered for hiding.
    let end = index + 1;
    const hidden: string[] = [];
    while (end < commits.length) {
      const candidate = commits[end]!;
      const collapsible =
        candidate.parents.length === 1 &&
        (childCount.get(candidate.hash) ?? 0) === 1 &&
        !hasRefs(candidate.hash) &&
        commits[end - 1]!.parents[0] === candidate.hash;
      if (!collapsible) break;
      hidden.push(candidate.hash);
      end += 1;
    }

    // Two or fewer is not worth a dotted line: the segment costs a row of its own.
    if (hidden.length >= 2 && end < commits.length) {
      runs.push({ from: start.hash, to: commits[end]!.hash, hidden: hidden.length });
      index = end;
    } else {
      index += 1;
    }
  }
  return runs;
}

/**
 * Interleave several repositories' pages into one ordered page (REQ-TW-021).
 *
 * The log shows the selected set of repositories, not `all[0]` alone, so each
 * one answers separately and the answers are merged here, which is a different problem from
 * paging a single history:
 *
 * - **The dates are parsed, not compared as text.** `%aI`/`%cI` are ISO 8601 *with the
 *   committer's offset*, so `…T21:30:00+00:00` is later than `…T22:00:00+02:00` and a
 *   lexicographic sort would put them the wrong way round for anyone who travels.
 * - **`skip` is applied here, not by git.** `--skip=N` in each repository skips N commits *per
 *   repository*, which is not the Nth commit of the merge. The caller asks each one for
 *   `skip + limit` and this takes the window out of the merged order — more work per page, and
 *   the only version that pages a combined log correctly. One repository keeps git's own
 *   `--skip`, because there the two are the same thing and the cheap one is right.
 * - Ties keep the order the pages came in, so a repeated call cannot shuffle two commits that
 *   share a timestamp — common in generated histories and not rare in real ones.
 * - **Within a repository, git's order stands**: the pages are merged head by head, never
 *   sorted as one list, so a repository whose dates run out of order (clock skew, a rebase)
 *   keeps each child above its parent, and page N is the same whether it came from here or
 *   from the parked streams.
 */
export function mergePages<T>(
  pages: readonly (readonly T[])[],
  dateOf: (item: T) => string,
  window: { skip: number; limit: number },
): T[] {
  // A k-way merge rather than a sort of everything, so each repository keeps git's own
  // order — a child is never drawn below its parent when a repository's dates are out of order —
  // and the streamed route (`MultiStream`), which merges the same way, gives the same rows.
  const at = pages.map(() => 0);
  const merged: T[] = [];
  while (merged.length < window.skip + window.limit) {
    const next = nextSource(pages.map((page, source) =>
      (at[source]! < page.length ? Date.parse(dateOf(page[at[source]!]!)) : undefined)));
    if (next < 0) break;
    merged.push(pages[next]![at[next]!]!);
    at[next]! += 1;
  }
  return merged.slice(window.skip);
}

/**
 * Which repository's next commit comes next in a multi-root Log — the one whose head is
 * latest by the order key, the first repository in scope on a tie; `undefined` is a repository
 * with nothing left, and an unreadable date sorts last. `-1` when every one is exhausted.
 */
export function nextSource(heads: readonly (number | undefined)[]): number {
  let best = -1;
  let bestAt = 0;
  heads.forEach((at, source) => {
    if (at === undefined) return;
    const key = Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
    if (best < 0 || key > bestAt) {
      best = source;
      bestAt = key;
    }
  });
  return best;
}

/**
 * Read a page out of a list of hashes the index already resolved (REQ-PERF-006).
 *
 * The index is built, saved and resumed, and until this existed **nothing consulted it**:
 * every filtered view went to `git log --grep`, which over 250 000 commits is ~1 130 ms and
 * which a commit-graph does not help — the graph holds topology, not messages. The
 * requirement's own 500 ms is only reachable through the index, which is what its wording
 * implies and what `CommitIndexer` was built for.
 */
export function pageOfHashes(
  hashes: readonly string[],
  window: { skip: number; limit: number },
): string[] {
  return hashes.slice(window.skip, window.skip + window.limit);
}

/**
 * Ask git for exactly these commits, in the order given.
 *
 * `--no-walk` because there is nothing to walk: the set is already decided, and a walk would
 * re-derive it at the cost the index exists to avoid. `--no-walk=unsorted` keeps the order
 * this list arrived in — the index answers in the order it recorded, which is git's own log
 * order, so re-sorting would be work to produce the same answer.
 *
 * The hashes go after `--end-of-options` and are bounded to one page by `pageOfHashes` before
 * they get here: a command line holding 250 000 arguments is not a fast path.
 */
export function hashPageArgs(query: GraphQuery, hashes: readonly string[]): string[] {
  return [
    'log',
    '--no-walk=unsorted',
    `--format=${formatFor(query)}`,
    '--decorate=full',
    '-z',
    ...(query.noMerges ? ['--no-merges'] : []),
    '--end-of-options',
    ...hashes,
  ];
}

/**
 * REQ-LOG-115: git's signature state for these commits, and nothing else.
 *
 * The page leaves `%G?` out, so the rows on screen are asked about here. The hashes come
 * from a webview message; the caller limits them to hex hashes, and `--end-of-options` keeps
 * any of them from being read as a flag.
 */
export function signatureLookupArgs(hashes: readonly string[]): string[] {
  return ['log', '--no-walk=unsorted', '--format=%H%x1f%G?', '-z', '--end-of-options', ...hashes];
}
