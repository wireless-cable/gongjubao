/**
 * UT-PERF-117 — a Log page on the wire without the pass-through segments the row above implies.
 */

import { describe, it, expect } from 'vitest';
import { layout } from '../src/core/log/layout.ts';
import { packEdges, unpackEdges } from '../src/core/log/order.ts';

/** `n` main commits, newest first, and `branches` feature branches of two commits each forked off main and newer than it. */
function openBranches(n, branches) {
  const main = Array.from({ length: n }, (_, i) => ({ hash: `m${i}`, parents: i + 1 < n ? [`m${i + 1}`] : [] }));
  const tips = [];
  for (let b = 0; b < branches; b++) {
    const fork = `m${Math.floor(((b + 1) * n) / (branches + 1))}`;
    tips.push({ hash: `b${b}x`, parents: [`b${b}y`] }, { hash: `b${b}y`, parents: [fork] });
  }
  // The branches' commits are the newest, so every one of their lines passes every main row above its fork.
  const byHash = new Map([...tips, ...main].map((commit) => [commit.hash, commit]));
  const ordered = [...tips.filter((t) => t.hash.endsWith('x')), ...tips.filter((t) => t.hash.endsWith('y'))];
  const rows = [...ordered, ...main].map((commit) => byHash.get(commit.hash));
  return rows;
}

/** A seeded random history: merges, octopus merges, shared parents, parents outside the page. */
function randomHistory(seed, n) {
  let state = seed;
  const next = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  return Array.from({ length: n }, (_, i) => {
    const parents = [];
    const count = next() < 0.15 ? 2 + Math.floor(next() * 3) : next() < 0.03 ? 0 : 1;
    for (let p = 0; p < count; p++) parents.push(`c${Math.min(n + 5, i + 1 + Math.floor(next() * 40))}`);
    return { hash: `c${i}`, parents };
  });
}

const pageOf = (commits) => layout(commits).rows
  .map((row) => ({ ...row, subject: `subject of ${row.hash}`, refs: [] }));
const segments = (rows) => rows.reduce((sum, row) => sum + row.edges.length, 0);

/**
 * The rows the page gets back are the rows `layout` gave, compared as the wire carries them: as JSON. vitest's
 * `toEqual` over the 550 000 segments here took 850 of these cases' 1 000 ms and passed vitest's 5 s under load;
 * one string compare takes a few ms. `toEqual` runs only on a difference, for its diff.
 */
const expectSameJson = (actual, expected, expectedJson = JSON.stringify(expected)) => {
  if (JSON.stringify(actual) === expectedJson) return;
  expect(actual).toEqual(expected);
  expect.fail('equal to toEqual, but not as JSON (key order, or a key set to undefined)');
};

describe('UT-PERF-117 — a Log page sent without the segments the row above implies', () => {
  /** @covers REQ-LOG-001 */
  it('puts back exactly what was left out, on a page under 400 open branches', () => {
    const page = pageOf(openBranches(1000, 400));
    const packed = packEdges(page);
    const pageJson = JSON.stringify(page);
    expectSameJson(unpackEdges(packed), page, pageJson);
    // The control: the page is the shape #186 measured, a segment per open branch on every row.
    expect(segments(page)).toBeGreaterThan(200_000);
    // What goes is O(rows), not O(rows x lanes): each row keeps only its own links and what bends.
    expect(segments(packed)).toBeLessThan(3 * page.length);
    expect(JSON.stringify(packed).length * 20).toBeLessThan(pageJson.length);
  }, 120_000); // under load: no time is asserted, only the runner's guard

  /** @covers REQ-LOG-001 */
  it('puts back exactly what was left out, over random histories', () => {
    let implied = 0;
    let whole = 0;
    // Sixteen seeds, not the forty this began with: each history takes every path of `packEdges` that any
    // of the forty took, and 18 and 32 are the two of the forty with a row the row above predicts nothing for.
    for (let seed = 17; seed <= 32; seed++) {
      const page = pageOf(randomHistory(seed, 300));
      const packed = packEdges(page);
      expectSameJson(unpackEdges(packed), page);
      implied += packed.filter((row) => row.implied).length;
      whole += packed.filter((row, k) => k > 0 && !row.implied && row.edges.some((edge) => edge.parentIndex === -1)).length;
    }
    // The control: the histories did leave segments out, and the rows kept whole are the exception (one pass per seed since Long Edges went: about 4 800).
    expect(implied).toBeGreaterThan(4_000);
    expect(whole).toBeLessThan(implied / 10);
  }, 120_000); // under load: no time is asserted, only the runner's guard

  /** @covers REQ-LOG-001 */
  it('keeps the first row of a message whole, so each slice stands alone', () => {
    const page = pageOf(openBranches(200, 30));
    for (const at of [0, 37, 120]) {
      const slice = page.slice(at, at + 50);
      const packed = packEdges(slice);
      expect(packed[0]).toBe(slice[0]);
      expectSameJson(unpackEdges(packed), slice);
    }
  });

  /** @covers REQ-LOG-001 */
  it('leaves rows with nothing to imply as they are, unmarked', () => {
    const one = pageOf([{ hash: 'a', parents: ['b'] }]);
    expect(packEdges(one)).toEqual(one);
    const linear = pageOf([{ hash: 'a', parents: ['b'] }, { hash: 'b', parents: ['c'] }, { hash: 'c', parents: [] }]);
    expect(packEdges(linear).some((row) => row.implied)).toBe(false);
  });

  /** @covers REQ-LOG-001 */
  it('sends a row whose segments are not in the layout\'s order whole, so unpacking stays exact', () => {
    const page = pageOf(openBranches(20, 4));
    const k = page.findIndex((row, at) => at > 0 && row.edges.filter((edge) => edge.parentIndex === -1).length >= 2
      && row.edges.some((edge) => edge.parentIndex !== -1));
    // The control: the row as the layout gave it is sent with its pass-throughs left out.
    expect(packEdges(page)[k].implied).toBe(true);
    const passing = page[k].edges.filter((edge) => edge.parentIndex === -1);
    const own = page[k].edges.filter((edge) => edge.parentIndex !== -1);
    for (const edges of [[...own, ...passing], [...[...passing].reverse(), ...own]]) {
      const shuffled = page.map((row, at) => (at === k ? { ...row, edges } : row));
      const packed = packEdges(shuffled);
      expect(packed[k]).toBe(shuffled[k]);
      expectSameJson(unpackEdges(packed), shuffled);
    }
  });
});

