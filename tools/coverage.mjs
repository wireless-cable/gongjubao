/**
 * Reading a coverage summary, and the floor that applies to which layer (REQ-TST-026).
 *
 * Pure, so the arithmetic — which is where a coverage figure quietly becomes a different
 * coverage figure — is testable without running a suite.
 */

/** REQ-TST-003's floor. Applies to the domain layer, which is what tier 1 can reach. */
export const FLOOR = { lines: 90, branches: 85, functions: 90, statements: 90 };

/** The layer a file belongs to. */
export function layerOf(path) {
  const normalised = path.replace(/\\/g, '/');
  return /(^|\/)src\/core\//.test(normalised) ? 'domain' : 'adapter';
}

/**
 * Totals per layer, and for the product as a whole.
 *
 * @param {Record<string, {lines: {covered: number, total: number}}>} summary
 *        Istanbul's `coverage-summary.json`, keyed by absolute path, plus a `total` key
 *        this ignores — it is recomputed here so the split and the whole come from one
 *        source and cannot disagree.
 */
export function summarise(summary, metrics = ['lines', 'branches', 'functions', 'statements']) {
  const zero = () => Object.fromEntries(metrics.map((m) => [m, { covered: 0, total: 0 }]));
  const totals = { domain: zero(), adapter: zero(), product: zero() };

  for (const [path, entry] of Object.entries(summary)) {
    if (path === 'total') continue;
    const layer = layerOf(path);
    for (const metric of metrics) {
      const value = entry[metric];
      if (!value) continue;
      for (const bucket of [totals[layer], totals.product]) {
        bucket[metric].covered += value.covered;
        bucket[metric].total += value.total;
      }
    }
  }
  return totals;
}

/**
 * A percentage, with an empty denominator reported as 100 rather than as NaN.
 *
 * Read `measurementProblems` before relying on this. 100-for-nothing is the right answer
 * for *display* — `NaN%` in a report helps nobody — and the wrong answer for a *gate*,
 * because "no files were measured" and "every line was covered" print identically. That
 * is the shape this project has already shipped twice: a tier-2 runner that matched no
 * files and reported success, and a packaging gate that re-baselined itself when its
 * snapshot went missing. So the floor check rejects an empty denominator before it ever
 * asks what the percentage is.
 */
export function percent({ covered, total }) {
  return total === 0 ? 100 : (covered / total) * 100;
}

/**
 * A floor on the denominator, not an exact count, so it fails on a collapse and not on
 * ordinary growth. The tree had 79 domain files when this was written.
 */
export const MINIMUM_DOMAIN_FILES = 40;

/**
 * The measurement is broken, before any question of the floor (REQ-TST-026).
 *
 * Measured during the P3 test audit, and it is why this exists: filtering every
 * `src/core/**` row out of `coverage/coverage-summary.json` made
 * `node tools/check-coverage.mjs` print `domain lines 100.00% (0/0 lines)` and
 * `coverage floor met`, exit **0**. Deleting the layer the floor applies to therefore
 * *satisfied* the floor. Any change that stopped vitest collecting the domain layer — a
 * narrowed `include`, a dropped `all: true`, a moved directory — would have landed
 * silently and taken the project's only real coverage number with it.
 */
export function measurementProblems(totals, files, metrics = ['lines', 'branches']) {
  const problems = [];
  for (const metric of metrics) {
    if (totals.domain[metric].total === 0) {
      problems.push(
        `the domain layer contributed no ${metric} at all — nothing was measured, and an ` +
        'empty denominator reads as 100%, so the floor below would be vacuous',
      );
    }
  }
  if (files !== undefined && files < MINIMUM_DOMAIN_FILES) {
    problems.push(
      `only ${files} domain file(s) in the coverage summary, below the ` +
      `${MINIMUM_DOMAIN_FILES} this project has — the suite is measuring a fraction of ` +
      'the layer the floor applies to',
    );
  }
  return problems;
}

/** How many files of each layer the summary actually carries. */
export function fileCounts(summary) {
  const counts = { domain: 0, adapter: 0 };
  for (const path of Object.keys(summary)) {
    if (path === 'total') continue;
    counts[layerOf(path)] += 1;
  }
  return counts;
}

/** Which metrics of the domain layer fall below the floor (REQ-TST-003). */
export function belowFloor(totals, floor = FLOOR) {
  return Object.entries(floor)
    .filter(([metric, minimum]) => percent(totals.domain[metric]) < minimum)
    .map(([metric, minimum]) => ({
      metric,
      actual: percent(totals.domain[metric]),
      minimum,
    }));
}
