#!/usr/bin/env node
/**
 * This repository's own tracked filenames (REQ-CI-001).
 *
 * @covers REQ-CMT-056
 *
 * A name Windows refuses does not fail a test — it fails `git checkout`, so CI dies at
 * the checkout step before a single test runs and the report says nothing about why.
 * That is exactly what happened: `src/core/git/nul.ts` was named after NUL-delimited
 * output, and `nul` is a reserved device name.
 *
 * The check reuses REQ-CMT-056's own implementation. The rule was already written and
 * tested for a *user's* files; nothing was applying it to ours.
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { tmpdir } from 'node:os';
import { rmSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const bundle = join(tmpdir(), `gongjubao-guards-${process.pid}.cjs`);

await build({
  entryPoints: [join(ROOT, 'src', 'core', 'commit', 'guards.ts')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  logLevel: 'error',
});

let problematicFilenames;
try {
  ({ problematicFilenames } = createRequire(import.meta.url)(bundle));
} finally {
  rmSync(bundle, { force: true });
}
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);

const problems = problematicFilenames(tracked, []);
if (problems.length > 0) {
  console.error('FAILURES: tracked files that will not check out everywhere\n');
  for (const problem of problems) console.error(`  ${problem.path} — ${problem.reason}`);
  console.error('\nA name Windows refuses fails `git checkout`, not a test.');
  process.exit(1);
}

console.log(`filename check passed — ${tracked.length} tracked files, all portable.`);
