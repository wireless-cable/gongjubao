#!/usr/bin/env node
/**
 * Build-time enforcement of the architectural rules. The argument is the root to check; the default is this repository.
 *
 * @covers REQ-ARC-001, REQ-ARC-003, REQ-ARC-011, REQ-ARC-012, REQ-ARC-013, REQ-ARC-020
 */

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { checkArchitecture, checkLayers, collectSources, reviewExemptions } from './architecture.mjs';

const ROOT = process.argv[2] ? resolve(process.argv[2]) : join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

const files = existsSync(SRC) ? collectSources(SRC) : [];
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const violations = checkArchitecture({ root: ROOT, files, manifest });
violations.push(...checkLayers(ROOT));
// REQ-ARC-045: the WSL companion is held to the same rules, against its own manifest.
const COMPANION = join(ROOT, 'companion');
if (existsSync(join(COMPANION, 'src'))) {
  const companionFiles = collectSources(join(COMPANION, 'src'));
  files.push(...companionFiles);
  violations.push(...checkArchitecture({ root: ROOT, files: companionFiles, manifest: JSON.parse(readFileSync(join(COMPANION, 'package.json'), 'utf8')) }));
}

// Review mode: the exemptions, each a reviewed command that runs without a page.
const BASELINE = join(ROOT, 'tests', 'review-exemptions.baseline');
const declared = readFileSync(BASELINE, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
const { found: exemptions, forged } = reviewExemptions({ root: ROOT, files: collectSources(SRC) });
for (const file of forged) violations.push({ rule: 'REQ-RVW-003', file, line: 0, message: 'an exemption written by hand (`exempt:`); use `EXEMPT.<name>` from src/core/review/scope.ts, which check:architecture counts' });
const count = (list, key) => list.filter((each) => each === key).length;
for (const key of new Set([...declared, ...exemptions])) {
  const [have, want] = [count(exemptions, key), count(declared, key)];
  if (have > want) violations.push({ rule: 'REQ-RVW-003', file: key.split('|')[0], line: 0, message: `a review exemption (${key}) not in tests/review-exemptions.baseline: add it there, where the review sees it` });
  if (have < want) violations.push({ rule: 'REQ-RVW-003', file: key.split('|')[0], line: 0, message: `tests/review-exemptions.baseline lists ${key} ${want} time(s) and the source has ${have}: remove the entry` });
}

if (violations.length) {
  console.error('FAILURES:');
  for (const v of violations) console.error(`  ${v.rule}  ${v.file}:${v.line}  ${v.message}`);
  process.exit(1);
}

console.log(`architecture checks passed — ${files.length} source file(s) scanned.`);
