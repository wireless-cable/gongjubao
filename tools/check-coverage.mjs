#!/usr/bin/env node
/**
 * Coverage, by layer (REQ-TST-003, REQ-TST-026).
 *
 * @covers REQ-TST-026
 *
 * This step, `npm run check:coverage` in `npm run check`, is `CI-TST-003`: the domain layer's
 * floors (REQ-TST-003), and the run fails below them (§1.1's CI- evidence).
 *
 * Two figures, always, because one of them was hiding the other: the domain layer, where
 * the floor applies and tier 1 can reach; and the whole product, which is what a reader
 * assumes a coverage number means. Reporting only the first put 98% on the board over
 * half the extension.
 */

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  summarise, percent, belowFloor, measurementProblems, fileCounts, FLOOR,
} from './coverage.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const path = join(ROOT, 'coverage', 'coverage-summary.json');

if (!existsSync(path)) {
  console.error(`FAILURE: ${path} is missing — run \`npm test\` first, which writes it.`);
  process.exit(1);
}

const summary = JSON.parse(readFileSync(path, 'utf8'));
const totals = summarise(summary);
const counts = fileCounts(summary);
const show = (name, bucket) =>
  `${name.padEnd(8)} lines ${percent(bucket.lines).toFixed(2).padStart(6)}%  ` +
  `branches ${percent(bucket.branches).toFixed(2).padStart(6)}%  ` +
  `(${bucket.lines.covered}/${bucket.lines.total} lines)`;

console.log(show('domain', totals.domain));
console.log(show('adapter', totals.adapter));
console.log(show('product', totals.product));
console.log(`files    domain ${counts.domain}  adapter ${counts.adapter}`);

// Before the floor, and deliberately: an empty denominator prints as 100% and would
// *satisfy* the floor. Measured — stripping every `src/core/**` row out of the summary
// gave "domain lines 100.00% (0/0 lines) … coverage floor met" and exit 0.
const broken = measurementProblems(totals, counts.domain);
if (broken.length) {
  console.error('\nFAILURES:');
  for (const problem of broken) console.error(`  REQ-TST-026  ${problem}`);
  console.error('\nThe measurement is wrong, not the coverage. Check `vitest.config.mjs`\'s');
  console.error('`coverage.include` and `all: true`, and that `npm test` actually ran.');
  process.exit(1);
}

const failures = belowFloor(totals);
if (failures.length) {
  console.error('\nFAILURES:');
  for (const { metric, actual, minimum } of failures) {
    console.error(`  REQ-TST-003  domain ${metric} ${actual.toFixed(2)}% is below the ${minimum}% floor`);
  }
  process.exit(1);
}

console.log(`\ncoverage floor met — domain layer at or above ${FLOOR.lines}% lines, ${FLOOR.branches}% branches.`);
