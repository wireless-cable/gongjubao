/**
 * REQ-DIF-123: the outline of changed-character highlights that touch from one line to the next, as one shape. The
 * page measures each highlight's box (a mark's, or a whole line's); this joins the boxes of touching rows into
 * shapes and draws each as one closed SVG path: the union's outline, every corner rounded (a convex corner inward,
 * a concave step outward), so a staircase reads as one smooth area and one border goes around it.
 */

/** A highlight's box, in one coordinate space; boxes of one row share their top and bottom. */
export interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** The most boxes drawn as shapes; past it `shapeOutlines` gives null and the page paints each mark plainly. */
export const MAX_BOXES = 5000;

/** Rows closer than this are one row, or touch; layout leaves fractions of a pixel. */
const NEAR = 0.5;

const fixed = (n: number): string => String(Math.round(n * 100) / 100);

/** The parts of `a` and `b` (interval lists in order, no overlaps) that only one of them covers: one sweep. */
function exclusive(a: readonly [number, number][], b: readonly [number, number][]): [number, number][] {
  const cuts: number[] = [];
  for (let i = 0, j = 0, x = a.flat(), y = b.flat(); i < x.length || j < y.length;) {
    const next = j >= y.length || (i < x.length && x[i]! <= y[j]!) ? x[i++]! : y[j++]!;
    if (cuts[cuts.length - 1] !== next) cuts.push(next);
  }
  const out: [number, number][] = [];
  let [ia, ib] = [0, 0];
  for (let at = 0; at + 1 < cuts.length; at++) {
    const [from, to] = [cuts[at]!, cuts[at + 1]!];
    while (ia < a.length && a[ia]![1] <= from) ia += 1;
    while (ib < b.length && b[ib]![1] <= from) ib += 1;
    if ((ia < a.length && a[ia]![0] <= from) === (ib < b.length && b[ib]![0] <= from)) continue;
    const last = out[out.length - 1];
    if (last && last[1] === from) last[1] = to;
    else out.push([from, to]);
  }
  return out;
}

/** One closed loop of corner points as a path: each corner cut by up to `radius` and bent with a curve through it. */
function loopPath(points: readonly [number, number][], radius: number): string {
  // Drop points on a straight run (a side that goes on into the next row).
  const corners = points.filter((p, i) => {
    const a = points[(i + points.length - 1) % points.length]!;
    const b = points[(i + 1) % points.length]!;
    return !((a[0] === p[0] && p[0] === b[0]) || (a[1] === p[1] && p[1] === b[1]));
  });
  let d = '';
  corners.forEach((p, i) => {
    const a = corners[(i + corners.length - 1) % corners.length]!;
    const b = corners[(i + 1) % corners.length]!;
    const toward = (q: readonly [number, number]) => {
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      return { length, x: (q[0] - p[0]) / length, y: (q[1] - p[1]) / length };
    };
    const [u, v] = [toward(a), toward(b)];
    const r = Math.min(radius, u.length / 2, v.length / 2);
    d += `${i === 0 ? 'M' : 'L'}${fixed(p[0] + u.x * r)} ${fixed(p[1] + u.y * r)}Q${fixed(p[0])} ${fixed(p[1])} ${fixed(p[0] + v.x * r)} ${fixed(p[1] + v.y * r)}`;
  });
  return `${d}Z`;
}

/**
 * The shapes the boxes make (boxes with a coordinate that is not a finite number left out; null past `MAX_BOXES`), one path per shape (a shape with a hole has two loops; fill it even-odd). Boxes touch
 * when one's bottom meets the next row's top and their spans overlap; boxes of one row that meet are one span.
 * Linear in the boxes but for the sort. ponytail: a vertex where two boxes of one shape meet
 * only at a corner is walked as either turn, so the loop may pinch there; it still closes.
 */
export function shapeOutlines(boxes: readonly Box[], radius = 4): string[] | null {
  if (boxes.length > MAX_BOXES) return null;
  // Rows, top to bottom, each its spans in order with touching ones merged.
  const rows: { top: number; bottom: number; spans: [number, number][] }[] = [];
  for (const box of [...boxes].filter((b) => [b.left, b.right, b.top, b.bottom].every(Number.isFinite) && b.right > b.left && b.bottom > b.top).sort((a, b) => a.top - b.top || a.left - b.left)) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row.top - box.top) < NEAR) {
      const last = row.spans[row.spans.length - 1]!;
      if (box.left <= last[1] + NEAR) last[1] = Math.max(last[1], box.right);
      else row.spans.push([box.left, box.right]);
      row.bottom = Math.max(row.bottom, box.bottom);
    } else rows.push({ top: box.top, bottom: box.bottom, spans: [[box.left, box.right]] });
  }
  // Shapes: union-find (by rank, paths halved) over the spans of touching rows, numbered row by row.
  const first: number[] = [];
  let count = 0;
  for (const row of rows) { first.push(count); count += row.spans.length; }
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const rank = new Uint8Array(count);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  const union = (a: number, b: number) => {
    let [x, y] = [find(a), find(b)];
    if (x === y) return;
    if (rank[x]! < rank[y]!) [x, y] = [y, x];
    parent[y] = x;
    if (rank[x] === rank[y]) rank[x]! += 1;
  };
  rows.forEach((row, r) => {
    const next = rows[r + 1];
    if (!next || Math.abs(next.top - row.bottom) >= NEAR) return;
    let j = 0;
    row.spans.forEach(([from, to], s) => {
      while (j < next.spans.length && next.spans[j]![1] <= from) j += 1;
      for (let k = j; k < next.spans.length && next.spans[k]![0] < to; k++) union(first[r]! + s, first[r + 1]! + k);
    });
  });
  const shapes = new Map<number, Map<number, [number, number][]>>();
  rows.forEach((row, r) => row.spans.forEach((span, s) => {
    const root = find(first[r]! + s);
    const byRow = shapes.get(root) ?? shapes.set(root, new Map()).get(root)!;
    (byRow.get(r) ?? byRow.set(r, []).get(r)!).push(span);
  }));
  const paths: string[] = [];
  for (const byRow of shapes.values()) {
    // Edges of the union: each span's sides over its row, and at each row's top and the last row's bottom the parts
    // only one of the two rows covers. A row's bottom is the next row's top, so the edges meet.
    const order = [...byRow.keys()].sort((a, b) => a - b);
    const edges: [number, number, number, number][] = [];
    order.forEach((r, i) => {
      const spans = byRow.get(r)!;
      const top = rows[r]!.top;
      const bottom = byRow.has(r + 1) ? rows[r + 1]!.top : rows[r]!.bottom;
      for (const [from, to] of exclusive(i > 0 && order[i - 1] === r - 1 ? byRow.get(r - 1)! : [], spans)) edges.push([from, top, to, top]);
      for (const [from, to] of spans) edges.push([from, top, from, bottom], [to, top, to, bottom]);
      if (!byRow.has(r + 1)) for (const [from, to] of spans) edges.push([from, bottom, to, bottom]);
    });
    // Walk the edges into closed loops.
    // A vertex by number: both coordinates to 1/100 px, packed into one safe integer (x under 290 000 px, y under
    // 2 600 000 px, a document far longer than any pane shows).
    const key = (x: number, y: number) => (Math.round(x * 100) + 2 ** 22) * 2 ** 28 + Math.round(y * 100) + 2 ** 22;
    const at = new Map<number, number[]>();
    edges.forEach(([x1, y1, x2, y2], e) => {
      for (const k of [key(x1, y1), key(x2, y2)]) (at.get(k) ?? at.set(k, []).get(k)!).push(e);
    });
    const used = new Set<number>();
    const loops: string[] = [];
    for (let first = 0; first < edges.length; first++) {
      if (used.has(first)) continue;
      const points: [number, number][] = [];
      let edge = first;
      let [x, y] = [edges[first]![0], edges[first]![1]];
      while (!used.has(edge)) {
        used.add(edge);
        points.push([x, y]);
        const [x1, y1, x2, y2] = edges[edge]!;
        [x, y] = key(x1, y1) === key(x, y) ? [x2, y2] : [x1, y1];
        edge = at.get(key(x, y))!.find((other) => !used.has(other)) ?? edge;
      }
      loops.push(loopPath(points, radius));
    }
    paths.push(loops.join(''));
  }
  return paths;
}
