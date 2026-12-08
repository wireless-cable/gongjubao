/**
 * Writes `merge3-oracle.json`: 300 random three-way merges and git's own answer for each
 * (`git merge-file -p`), the oracle UT-CNF-040 compares `merge3` with. Tier 1 may not spawn git
 * (REQ-TST-001), so git is asked here, once; run `node tools/fixtures/merge3-oracle.mjs` to
 * regenerate it (it is deterministic: same seed, same cases).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let seed = 7;
const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const mutate = (lines) => lines.flatMap((line) => {
  const roll = random(10);
  return roll === 0 ? [] : roll === 1 ? [line, `new${random(1000)}`] : roll === 2 ? [`edit${random(1000)}`] : [line];
});
const text = (lines) => `${lines.join('\n')}\n`;

const cases = [];
const directory = mkdtempSync(join(tmpdir(), 'merge3-oracle-'));
try {
  for (let round = 0; round < 300; round++) {
    const base = Array.from({ length: 4 + random(12) }, (_, index) => `line${index}`);
    const ours = mutate(base);
    const theirs = mutate(base);
    for (const [name, lines] of [['base', base], ['ours', ours], ['theirs', theirs]]) writeFileSync(join(directory, name), text(lines));
    let git;
    try {
      git = execFileSync('git', ['merge-file', '-p', '-L', 'ours', '-L', 'base', '-L', 'theirs', 'ours', 'base', 'theirs'], { cwd: directory, encoding: 'utf8' });
    } catch (error) {
      git = error.stdout;
    }
    cases.push({ base: text(base), ours: text(ours), theirs: text(theirs), git });
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'merge3-oracle.json'), `${JSON.stringify(cases)}\n`);
console.log(`wrote ${cases.length} cases`);
