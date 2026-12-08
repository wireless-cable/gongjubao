#!/usr/bin/env node
/**
 * CI-PERF-006 — the performance regression gate (REQ-CI-006).
 *
 * Runs the benchmarks and fails the build when one is more than the allowed fraction slower
 * than the committed baseline.
 *
 * **Deliberately not part of `npm run check`.** The requirement says "measured in CI on a
 * fixed runner class", and that qualifier is the whole of it: a wall-clock comparison on a
 * developer's machine measures the machine. This project has already lost a session to
 * exactly that — a tier-3 suite failing five assertions under a kernel build, on code that
 * was correct. So the baseline records where it was taken, and a run on different hardware
 * is expected to disagree.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { registerHooks } from 'node:module';

// The gate loads src/ through Node's own type stripping, which needs the extension on every
// relative import; src/ leaves it off (esbuild and vitest resolve either way). Until M1 the one
// module measured had no imports, so nothing noticed. `registerHooks` needs node 22.15 or 24.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts')) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});
const { benchmarks, compare, WORKLOAD, WORKLOADS } = await import('./perf-gate.mjs');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/**
 * The runner class, as coarsely as is meaningful.
 *
 * Platform, architecture and the node *major* — a patch bump is not a different machine,
 * and pinning the full version would make the baseline expire every fortnight.
 */
const environment = () =>
  `${process.platform} ${process.arch} · node ${process.version.split('.')[0]}`;
const BASELINE = join(ROOT, 'tests', 'perf.baseline.json');
const update = process.argv.includes('--update');

const measured = benchmarks();

if (update) {
  const previous = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
  const written = {
    note: 'CI-PERF-006 (REQ-CI-006). Milliseconds, median of nine runs. Re-take with '
      + '`node tools/check-perf.mjs --update` on the runner class the gate runs on — a '
      + 'baseline from other hardware is not a baseline, it is a different machine. Without '
      + 'node 24 installed: `npx -y node@24 tools/check-perf.mjs --update`.',
    measuredOn: environment(),
    workload: WORKLOAD,
    tolerance: previous.tolerance ?? 0.2,
    workloads: WORKLOADS,
    benchmarks: Object.fromEntries(
      Object.entries(measured).map(([name, ms]) => [name, Number(ms.toFixed(1))]),
    ),
  };
  writeFileSync(BASELINE, `${JSON.stringify(written, null, 2)}\n`);
  console.log(`wrote ${BASELINE}`);
  process.exit(0);
}

// An absent baseline is a failure, not an invitation to write one — the same rule the
// packaging gate learned the hard way. A gate that re-baselines itself when its baseline
// goes missing cannot fail on the one input it exists to catch.
if (!existsSync(BASELINE)) {
  console.error(`FAILURE: ${BASELINE} is missing.\n`);
  console.error('There is nothing to compare against, so this gate would pass whatever the');
  console.error('tree currently does. Restore it from version control, or — on the runner');
  console.error('class this gate runs on — re-take it with `node tools/check-perf.mjs --update`.');
  process.exit(1);
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));

// REQ-CI-006's "on a fixed runner class" is a precondition, not a footnote. Comparing a
// number from one machine against a number from another measures the machines, and the
// answer is neither a pass nor a failure — so this refuses rather than reporting either.
// It is why the gate goes red the first time it runs on a new runner: the fix is to re-take
// the baseline there, deliberately, and commit it.
if (baseline.measuredOn !== environment()) {
  console.error('FAILURE: the baseline was taken on a different runner class.\n');
  console.error(`  baseline: ${baseline.measuredOn}`);
  console.error(`  here:     ${environment()}`);
  console.error('\nA comparison across machines measures the machines. Re-take the baseline');
  console.error('here with `node tools/check-perf.mjs --update` and commit it, or run the');
  console.error('gate on the runner class the baseline names.');
  process.exit(1);
}

const problems = compare(measured, baseline.benchmarks, baseline.tolerance);

for (const [name, ms] of Object.entries(measured)) {
  const before = baseline.benchmarks[name];
  const change = before ? `${(((ms - before) / before) * 100).toFixed(0)} %` : 'no baseline';
  console.log(`  ${name.padEnd(16)} ${ms.toFixed(1).padStart(8)} ms   was ${String(before ?? '—').padStart(6)} ms   ${change}`);
}
console.log(`  baseline taken on: ${baseline.measuredOn}`);

if (problems.length) {
  console.error(`\nFAILURE: ${problems.length} performance regression(s)\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('\nIf the change is a deliberate cost, re-take the baseline on the CI runner');
  console.error('class and commit it with the reason.');
  process.exit(1);
}

console.log(`\nperformance gate passed — within the ${(baseline.tolerance * 100).toFixed(0)} % allowance.`);
