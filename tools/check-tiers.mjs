#!/usr/bin/env node
/**
 * Enforces the tier-1 boundary.
 *
 * @covers REQ-TST-001, REQ-TST-014, REQ-TST-020, REQ-TST-023, REQ-TST-062 (a skip names its reason)
 */

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  checkTierOne, checkNoVscodeMock, checkSuitesNonEmpty, checkSkipReasons, collectTestFiles,
  isTierOne, isTierTwo, isTierThree,
} from './tiers.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = collectTestFiles(ROOT);
const problems = [
  ...checkTierOne({ root: ROOT, files }),
  ...checkSuitesNonEmpty({ root: ROOT, files }),
  ...checkNoVscodeMock(ROOT),
  ...checkSkipReasons({ root: ROOT, files }),
];

if (problems.length) {
  console.error('FAILURES:');
  for (const p of problems) console.error(`  ${p.rule}  ${p.file}:${p.line}  ${p.message}`);
  process.exit(1);
}
const one = files.filter((f) => isTierOne(f, ROOT)).length;
const two = files.filter((f) => isTierTwo(f, ROOT)).length;
// Tier 3 is counted but not gated here: its own gate is `npm run test:ui`, which has to
// read the handover notes to know which flows are owed a suite. Counting it keeps this line from
// implying tier 3 does not exist, which is how gate 4 stayed invisible.
const three = files.filter((f) => isTierThree(f, ROOT)).length;
console.log(`tier checks passed — ${one} tier-1, ${two} tier-2 and ${three} tier-3 test file(s); tiers 1 and 2 are non-empty.`);
