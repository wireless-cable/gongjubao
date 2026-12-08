/**
 * The performance regression gate (REQ-CI-006).
 *
 * "The performance budgets MUST be measured in CI on a fixed runner class, and a regression
 * beyond 20 % against the previous release MUST fail the build."
 *
 * Two things are deliberately separated here. The **budgets** of REQ-PERF-001…008 are
 * absolute numbers measured in a running VS Code (`IT-PERF-*`); this is the other half — a
 * *relative* gate over the pure work, which is where an algorithmic regression actually
 * lands and the only part that can be measured without a host, a fixture and three minutes.
 *
 * It is not in `npm run check`. A wall-clock comparison on a developer's machine, mid
 * kernel build, reports the machine and not the change — this project has already spent a
 * session learning that. The requirement says "on a fixed runner class", so it runs as
 * `npm run check:perf`, in CI, where the runner is one.
 *
 * The measured quantity is a **median**, not a mean: one descheduled sample would otherwise
 * move the number more than a real 20 % regression does.
 */

import { layout as realLayout } from '../src/core/log/layout.ts';
import { PathResolver as RealResolver } from '../src/core/workspace/resolve.ts';
import { entriesFor } from '../src/core/changes/from-status.ts';
import { parseStatus } from '../src/core/repository/status.ts';
import { serialiseIndex, parseIndex, queryIndexText } from '../src/core/log/commit-index.ts';
import { visibleWindow } from '../src/core/log/virtual.ts';
import { lineChunks } from '../src/core/diff/align.ts';

/**
 * Commits per benchmark run.
 *
 * Measured: 20 000 commits lay out in **16.7 ms**, which puts the 20 % allowance at 3.3 ms —
 * close enough to ordinary scheduling noise that the gate would report the runner. 100 000
 * takes long enough that a real regression is larger than the jitter, and the whole
 * benchmark still runs in well under a second.
 */
export const WORKLOAD = 100_000;

/**
 * A deterministic history with lanes that open, travel and close.
 *
 * In `git log` order — newest first — so the first parent is the *next* entry. A purely
 * linear history would measure one lane and miss every part of the layout that costs
 * anything; a merge every fiftieth commit, joining eleven rows down, keeps a handful of
 * lanes alive at all times. The layout's own notes record what a bad fixture does here: a
 * thousand parents that never resolve held lanes open to the bottom and measured the
 * accident rather than the algorithm.
 */
export function history(count = WORKLOAD) {
  const nodes = [];
  for (let i = 0; i < count; i++) {
    const parents = i + 1 < count ? [`c${i + 1}`] : [];
    if (i % 50 === 0 && i + 11 < count) parents.push(`c${i + 11}`);
    nodes.push({ hash: `c${i}`, parents });
  }
  return nodes;
}

/**
 * Median milliseconds over `samples` runs, after two discarded warm-ups.
 *
 * Two, and the count is a measurement rather than a habit. Successive runs of the graph
 * layout over 100 000 commits came out **92.5, 61.7, 43.9, 58.6, 54.3, 49.8, 36.8, 46.7,
 * 42.5, 47.7, 36.0, 42.4 ms**: the first two are V8 still tiering up, and everything after
 * is the algorithm plus garbage collection. With a single warm-up the *cold* number is
 * 63 % above the warm one — which is more than the 20 % this gate exists to catch, so the
 * gate would have reported the interpreter and called it a regression. It did, in fact: the
 * acceptance control below passed a doubled layout as within budget until this was fixed.
 *
 * The remaining spread is real and is why the sample count is nine and the statistic is a
 * median. Allocation-heavy code has GC in it; averaging that in is how one collection
 * becomes a build failure.
 */
export function measure(run, samples = 9) {
  run();
  run();
  const times = [];
  for (let i = 0; i < samples; i++) {
    const started = performance.now();
    run();
    times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

/**
 * Every benchmark, as `{ name: milliseconds }`.
 *
 * `layout` is a parameter so the gate's own acceptance — "an artificially slowed graph
 * layout fails the gate" — can be run against the real machinery rather than against a
 * hand-made pair of numbers. A gate proven only on invented input is proven on invented
 * input.
 */
export function benchmarks({ layout = realLayout, Resolver = RealResolver, count = WORKLOAD, samples = 9 } = {}) {
  const commits = history(count);
  const { repositories, paths } = workspace(count);
  const resolver = new Resolver(repositories, { caseSensitive: true });
  const status = (n) => ({ entries: paths.slice(0, n).map((path) => ({ path: path.slice('r30/'.length), staged: 'modified', unstaged: 'none' })) });
  const few = status(Math.min(5_000, count));
  const many = status(count);
  const records = paths.map((path, i) => `1 ${i % 2 ? '.M' : 'M.'} N... 100644 100644 100644 ${'a'.repeat(40)} ${'b'.repeat(40)} ${path}`);
  const index = paths.map((path, i) => ({ hash: `${i}`.padStart(40, '0'), author: `Author ${i % 50}`, authorEmail: `a${i % 50}@example.com`, message: `change ${i} in module ${i % 97}`, paths: [path] }));
  const indexText = serialiseIndex(index);
  const query = { users: [], paths: [], text: 'module 42', regex: false, matchCase: false, since: null, until: null, branches: [], excluded: [] };
  // Scaled with `count` like every workload here, so tier 1's `count: 10` stays light.
  const sides = alignment(Math.min(5_000, count));
  return {
    graphLayout: measure(() => layout(commits), samples),
    // Once per changed file on every refresh, and per working-tree watcher event.
    resolve61: measure(() => { for (const path of paths) resolver.resolve(path); }, samples),
    entriesFor5k61: measure(() => entriesFor('r30', few, resolver), samples),
    entriesFor100k61: measure(() => entriesFor('r30', many, resolver), samples),
    // The other pure hot paths. One status per refresh (REQ-GIT-010).
    parseStatus100k: measure(() => parseStatus(records), samples),
    // The commit index: written as it builds, read back when a filter needs it (REQ-LOG-101).
    serialiseIndex100k: measure(() => serialiseIndex(index), samples),
    parseIndex100k: measure(() => parseIndex(indexText), samples),
    // Every filter keystroke against an index (`matchingFor`'s pure half).
    queryIndex100k: measure(() => queryIndexText(indexText, query), samples),
    // Per scroll frame; constant time, so ten million calls lift it clear of the jitter.
    visibleWindow10m: measure(() => {
      for (let i = 0; i < 10_000_000; i++) visibleWindow({ scrollTop: i, viewportHeight: 900, rowHeight: 22, rowCount: count, overscan: 10 });
    }, samples),
    // The side-by-side view's alignment, M8's acceptance case: Myers over 5 000 lines with 200
    // spread edits, twenty times a sample — one call is ~1 ms, too short to time against 20 %.
    alignLines: measure(() => { for (let n = 0; n < 20; n += 1) lineChunks(sides.a, sides.b); }, samples),
  };
}

/** What each benchmark measures, written beside its number in the baseline. */
export const WORKLOADS = {
  graphLayout: 'layout of 100 000 commits, a merge every 50th joining 11 rows down',
  resolve61: 'PathResolver.resolve of 100 000 paths at 61 repositories',
  entriesFor5k61: 'entriesFor of 5 000 status entries at 61 repositories',
  entriesFor100k61: 'entriesFor of 100 000 status entries at 61 repositories',
  parseStatus100k: 'parseStatus of 100 000 porcelain v2 records',
  serialiseIndex100k: 'serialiseIndex of 100 000 commit-index records',
  parseIndex100k: 'parseIndex of the same 100 000 records',
  queryIndex100k: 'queryIndexText for a text filter over those records',
  visibleWindow10m: 'visibleWindow called 10 000 000 times',
  alignLines: 'lineChunks ×20 of two 5 000-line sides, an edit every 25 lines',
};

/**
 * P2's alignment fixture: one file's two versions, 2 000 lines each, with an edit every
 * 40 lines — the shape a real review has, and enough of a middle that the O(n·m) table does
 * its work rather than the common-ends trim answering alone.
 */
export function alignment(lines = 5_000) {
  const a = Array.from({ length: lines }, (_, i) => `line ${i}`);
  const b = a.map((line, i) => (i % 25 === 12 ? `${line} changed` : line));
  return { a, b };
}

/**
 * M1's fixture: 61 repositories (the stress workspace's count), one at the workspace root and
 * sixty beneath it, some nested and some sharing a name prefix (`r3`, `r30`); and `count`
 * paths, all inside `r30`, at a few depths — the Changes tree of one busy repository.
 */
export function workspace(count = WORKLOAD) {
  const repositories = [{ root: '' }];
  for (let i = 0; i < 60; i++) repositories.push({ root: i % 7 === 6 ? `r${i - 1}/nested/r${i}` : `r${i}` });
  const paths = [];
  for (let i = 0; i < count; i++) paths.push(`r30/src/module${i % 97}/${i % 3 === 0 ? 'deep/' : ''}file${i}.ts`);
  return { repositories, paths };
}

/**
 * What regressed, and by how much.
 *
 * Both directions are reported. A benchmark the baseline does not name is a benchmark
 * nothing gates — the shape by which a new one is added, never baselined, and silently
 * watches nothing — and a baseline entry with no measurement is a benchmark that was
 * deleted or renamed without the baseline following.
 */
export function compare(measured, baseline, tolerance = 0.2) {
  const problems = [];
  for (const [name, before] of Object.entries(baseline)) {
    const now = measured[name];
    if (now === undefined) {
      problems.push(`${name} is in the baseline but was not measured — renamed or deleted?`);
      continue;
    }
    const ceiling = before * (1 + tolerance);
    if (now > ceiling) {
      problems.push(
        `${name} took ${now.toFixed(1)} ms against a baseline of ${before.toFixed(1)} ms`
        + ` — ${(((now - before) / before) * 100).toFixed(0)} % slower, past the`
        + ` ${(tolerance * 100).toFixed(0)} % allowance`,
      );
    }
  }
  for (const name of Object.keys(measured)) {
    if (!(name in baseline)) problems.push(`${name} has no baseline, so nothing gates it`);
  }
  return problems;
}
