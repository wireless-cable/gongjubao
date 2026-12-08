import * as assert from 'node:assert/strict';
import { layout } from '../../../src/core/log/layout';
import { CompactGraph } from '../../../src/core/log/order';
import { lineChunks } from '../../../src/core/diff/align';
import { mapMarks } from '../../../src/core/diff/change-map';
import { issueMatches, ISSUE_TIME_LIMIT_MS } from '../../../src/log/issue-match';

/**
 * Timing assertions kept out of `npm run check`, which runs under any load.
 *
 * @covers REQ-LOG-002, REQ-DIF-062, REQ-DIF-059, REQ-LOG-052, REQ-LOG-134
 *
 * Each one measures the machine as well as the code: UT-LOG-002 can read 13.09 against 12 under
 * load and then pass. Here they run under the `perf` label, which runs with the
 * machine to itself (the machine lock). What does not depend on load (the layout is complete,
 * the blocks are right, the pattern times out) stays in tier 1.
 */

type Commits = Parameters<typeof layout>[0];

const median = (list: number[]): number => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;

/** How much longer `run(large)` takes than `run(small)`: medians of samples taken alternately. */
function growth<T>(run: (input: T) => unknown, small: T, large: T, samples = 7): number {
  run(small);
  run(large);
  const times = { small: [] as number[], large: [] as number[] };
  for (let sample = 0; sample < samples; sample++) {
    for (const [name, input] of [['small', small], ['large', large]] as const) {
      const started = performance.now();
      run(input);
      times[name].push(performance.now() - started);
    }
  }
  return median(times.large) / Math.max(median(times.small), 1e-3);
}

/** A trunk with a branch merging back every tenth commit, about `trunk` × 1.1 commits. */
function branchy(trunk: number): Commits {
  const commits: Array<{ hash: string; parents: string[] }> = [];
  for (let n = 0; n < trunk; n++) {
    const branching = n % 10 === 0 && n + 3 < trunk;
    commits.push({ hash: `t${n}`, parents: n === trunk - 1 ? [] : branching ? [`t${n + 1}`, `b${n}`] : [`t${n + 1}`] });
    if (branching) commits.push({ hash: `b${n}`, parents: [`t${n + 3}`] });
  }
  return commits as unknown as Commits;
}

/** The O(n·m) longest-common-subsequence table the Myers diff replaced: the comparison and the control. */
function lcsLength(a: readonly string[], b: readonly string[]): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    let diagonal = 0;
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const below = row[j] ?? 0;
      row[j] = a[i] === b[j] ? diagonal + 1 : Math.max(below, row[j + 1] ?? 0);
      diagonal = below;
    }
  }
  return row[0] ?? 0;
}

describe('IT-LOG-002 — the layout\'s cost grows with the commits, not their square', function () {
  this.timeout(120_000);

  it('four times the commits costs about four times as much (bound 12; a quadratic control reads over it)', () => {
    // Measured at load 17 in tier 1: 4.0–6.8 for the layout, 21.9–27.4 for the quadratic control.
    const commits = branchy(9_000);
    const small = branchy(2_250);
    assert.equal(layout(commits).rows.length, commits.length, 'the control: the graph was laid out');
    const ratio = growth(layout, small, commits);
    assert.ok(ratio < 12, `layout grew ${ratio.toFixed(2)}x for 4x the commits`);
    const quadratic = (list: Commits) => { let seen = 0; for (const a of list) for (let i = 0; i < list.length; i += 1) if (list[i] === a) seen += 1; return seen; };
    const control = growth(quadratic, small, commits);
    assert.ok(control > 12, `the control: quadratic work grew only ${control.toFixed(2)}x`);
  });
});

/** About `count` commits with `open` branches alive at once, each `life` commits long before it merges (a busy history's shape). */
function busy(count: number, open = 30, life = 400): Commits {
  const commits: Array<{ hash: string; parents: string[] }> = [{ hash: 'm0', parents: [] }];
  const branches: Array<{ tip: string; born: number }> = [];
  let main = 'm0';
  let seq = 1;
  while (commits.length < count) {
    if (branches.length < open) {
      const hash = `b${seq++}`;
      commits.push({ hash, parents: [main] });
      branches.push({ tip: hash, born: commits.length });
      continue;
    }
    const at = (seq * 7919) % branches.length;
    const branch = branches[at]!;
    if (commits.length - branch.born > life) {
      const hash = `m${seq++}`;
      commits.push({ hash, parents: [main, branch.tip] });
      main = hash;
      branches.splice(at, 1);
    } else {
      const hash = `c${seq++}`;
      commits.push({ hash, parents: [branch.tip] });
      branch.tip = hash;
    }
  }
  return commits.reverse() as unknown as Commits;
}

/** The compact graph built as the Log builds it: 1 000-row slices, the width read after each. */
function compacted(commits: Commits): CompactGraph {
  const rows = layout(commits).rows.map((row, at) => ({ ...row, refs: at === 0 ? [{ kind: 'head' }] : [] }));
  const graph = new CompactGraph();
  for (let at = 0; at < rows.length; at += 1_000) {
    graph.append(rows.slice(at, at + 1_000));
    graph.width();
  }
  return graph;
}

describe('IT-LOG-134 — the compact graph costs what the layout costs, and a screen of it a fraction of a frame', function () {
  this.timeout(300_000);

  it('four times the commits costs about four times as much to build (bound 12)', () => {
    const small = busy(25_000);
    const large = busy(100_000);
    const rows = (commits: Commits) => layout(commits).rows.map((row) => ({ ...row, refs: [] }));
    const [smallRows, largeRows] = [rows(small), rows(large)];
    const build = (input: ReturnType<typeof rows>) => { const graph = new CompactGraph(); graph.append(input); return graph.width(); };
    assert.ok(build(largeRows) < 40, 'the control: the graph was built and compacted');
    const ratio = growth(build, smallRows, largeRows, 5);
    assert.ok(ratio < 12, `the compact graph grew ${ratio.toFixed(2)}x for 4x the commits`);
  });

  it('250 000 commits, 31 lanes open: built in slices in under 3 s, a selection change redraws 60 rows in under 16 ms', () => {
    // Measured off screen: layout 0.7 s, build 0.8 s + width 0.7 s, a screen 1.2 ms; the large reference
    // repository (linear, 250 000 commits): build 0.2 s + width 0.13 s.
    const commits = busy(250_000);
    const started = performance.now();
    const graph = compacted(commits);
    const built = performance.now() - started;
    assert.ok(graph.width() < 40, `the control: ${graph.width()} columns`);
    const screen: number[] = [];
    for (let sample = 0; sample < 7; sample++) {
      const first = 100_000 + sample * 1_000;
      const selected = new Set([first + 30]);
      const at = performance.now();
      for (let k = first; k < first + 60; k++) graph.row(k, selected);
      screen.push(performance.now() - at);
    }
    console.log(`IT-LOG-134: built in ${built.toFixed(0)} ms, a screen in ${median(screen).toFixed(2)} ms`);
    assert.ok(built < 3_000, `building the compact graph took ${built.toFixed(0)} ms`);
    assert.ok(median(screen) < 16, `a screen took ${median(screen).toFixed(2)} ms`);
  });
});

describe('IT-DIF-062 — the changed blocks cost a small fraction of the table they replaced', function () {
  this.timeout(60_000);

  it('1 500 lines with 60 edits, timed side by side with the O(n·m) table (under 0.25; the table itself is the control)', () => {
    const file = Array.from({ length: 5000 }, (_, i) => `line ${i} ${'x'.repeat(i % 37)}`);
    const a = file.slice(0, 1500);
    const b = a.map((line, i) => (i % 25 === 12 ? `${line} edited` : line));
    const ratio = (run: () => unknown): number => {
      const times = { run: [] as number[], table: [] as number[] };
      run();
      lcsLength(a, b);
      for (let sample = 0; sample < 5; sample += 1) {
        let started = performance.now();
        run();
        times.run.push(performance.now() - started);
        started = performance.now();
        lcsLength(a, b);
        times.table.push(performance.now() - started);
      }
      return median(times.run) / median(times.table);
    };
    const chunks = ratio(() => lineChunks(a, b));
    assert.ok(chunks < 0.25, `lineChunks took ${chunks.toFixed(3)} of the table's time`);
    const control = ratio(() => lcsLength(a, b));
    assert.ok(control > 0.5, `the control: the table read ${control.toFixed(3)} of itself`);
  });
});

describe('IT-DIF-059 — the change map of a 100 000-line file in under a frame', () => {
  it('maps 2 000 blocks in under 16 ms', () => {
    const blocks = Array.from({ length: 2000 }, (_, index) => ({ start: index * 50, end: index * 50 + 3, kind: 'insert' as const }));
    mapMarks(blocks, 100_000, 800);
    const started = performance.now();
    const marks = mapMarks(blocks, 100_000, 800);
    const took = performance.now() - started;
    assert.equal(marks.length, 2000);
    assert.ok(took < 16, `mapMarks took ${took.toFixed(1)} ms`);
  });
});

describe('IT-LOG-052 — a catastrophic issue pattern stops near the time limit', function () {
  this.timeout(30_000);

  it(`gives up within ${ISSUE_TIME_LIMIT_MS} ms + 200`, () => {
    const started = performance.now();
    const result = issueMatches('(x+)+$', `${'x'.repeat(30)}!`);
    const took = performance.now() - started;
    assert.equal(result.timedOut, true, 'the control: the pattern did time out');
    assert.ok(took < ISSUE_TIME_LIMIT_MS + 200, `issueMatches took ${took.toFixed(0)} ms`);
  });
});
