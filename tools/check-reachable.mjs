#!/usr/bin/env node
/**
 * REQ-TST-054: every command a user can reach is exercised by a test.
 *
 * Reports the reachable-and-unexercised set and fails when it grows. The rules are in
 * `reachable.mjs`; this is the invocation and the file walking.
 */

import { readdirSync, readFileSync, existsSync, writeFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { unexercised, contributedCommands, reachableCommands, checkReachable } from './reachable.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'tests', 'unexercised.baseline');

const collect = (directory, out = []) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collect(path, out);
    else if (/\.(ts|mjs|js)$/.test(entry.name)) out.push(readFileSync(path, 'utf8'));
  }
  return out;
};

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
/**
 * This gate's own tests are **not** counted, and the gate found that itself.
 *
 * `reachable.test.mjs` names real command ids as fixture data — `gongjubao.stage` and
 * `gongjubao.stageAll`, to prove that a prefix match does not satisfy a longer id — and on
 * its first run the gate reported `stageAll` as newly exercised because of it. A test *about*
 * the gate is not a test *of* the command, and a checker that counted its own examples would
 * quietly shrink its own backlog.
 */
const SELF = 'reachable.test.mjs';

const sources = [
  ...collect(join(ROOT, 'tests')),
  ...readdirSync(join(ROOT, 'tools'))
    .filter((name) => name.endsWith('.test.mjs') && name !== SELF)
    .map((name) => readFileSync(join(ROOT, 'tools', name), 'utf8')),
];

const current = unexercised(manifest, sources);
const baseline = existsSync(BASELINE)
  ? readFileSync(BASELINE, 'utf8').split('\n').map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
  : [];

if (process.argv.includes('--update')) {
  writeFileSync(BASELINE, `${[
    '# REQ-TST-054: commands a user can reach that no test names.',
    '#',
    '# A countdown, not an exemption. The set may shrink without editing this file; it may',
    '# not grow. Writing a test must never require editing a baseline, and adding a command',
    "# to a menu without one must fail — so `--update` is for *recording a reduction*, and",
    '# a growth is a failure to fix rather than to re-record.',
    '',
    ...current,
  ].join('\n')}\n`);
  console.log(`wrote ${BASELINE} — ${current.length} command(s)`);
  process.exit(0);
}

const result = checkReachable(current, baseline);
const total = contributedCommands(manifest).length;
const reachable = reachableCommands(manifest).size;

console.log(`reachable commands: ${reachable} of ${total} contributed; `
  + `${result.count} named by no test.`);

if (result.removed.length > 0) {
  console.log(`\n${result.removed.length} newly exercised — run with --update to record it:`);
  for (const command of result.removed) console.log(`  + ${command}`);
}

if (!result.ok) {
  console.error('\nFAILURE: a command a user can reach was added without a test\n');
  for (const command of result.added) console.error(`  ${command}`);
  console.error('\nREQ-TST-054: a command that is hard to test is the one most likely to be broken.');
  process.exit(1);
}
