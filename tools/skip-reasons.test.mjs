/**
 * Every skip names its reason — UT-TST-062b.
 *
 * A pending case proves nothing, and a skip whose condition is wrong or stale looks the same as a right one, so
 * the reason goes beside it in the test report; `check:tiers` fails on a skip that gives none.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSkipReasons, collectTestFiles } from './tiers.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The samples spell skip as `SKIP` and runIf as `RUNIF`, so this file is not itself a bare skip to the check it tests. */
function check(sources) {
  const dir = mkdtempSync(join(tmpdir(), 'skip-reasons-'));
  try {
    const files = Object.entries(sources).map(([name, text]) => {
      const file = join(dir, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text.replaceAll('SKIP', 'skip').replaceAll('RUNIF', 'runIf'));
      return file;
    });
    return checkSkipReasons({ root: dir, files }).map((problem) => `${problem.file}:${problem.line}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** @covers REQ-TST-062 */
describe('UT-TST-062b — every skip names its reason', () => {
  it('rejects each bare form of skip, by file and line', () => {
    expect(check({
      'tests/ui/a.test.js': "it('x', function () {\n  if (!shots) this.SKIP();\n});\n",
      'tests/integration/b.test.ts': "beforeEach(function () { if (win) this.SKIP(); });\n",
      'tools/c.test.mjs': [
        "describe.SKIPIf(!INSTALLED)('a', () => {});",
        "it.RUNIF(linux)('b', () => {});",
        "it.SKIP('c', () => {});",
        "describe.SKIP('d', () => {});",
        "it('e', (ctx) => { ctx.SKIP(); });",
      ].join('\n'),
    })).toEqual(['tests/ui/a.test.js:2', 'tests/integration/b.test.ts:1',
      'tools/c.test.mjs:1', 'tools/c.test.mjs:2', 'tools/c.test.mjs:3', 'tools/c.test.mjs:4', 'tools/c.test.mjs:5']);
  });

  it('accepts a skip that says why', () => {
    expect(check({
      'tests/ui/a.test.js': "if (!shots) skipBecause(this, 'screenshots off: E2E_SHOTS not set');\n",
      'tools/c.test.mjs': "ctx.task.meta.skipReason = 'extester not installed';\nctx.SKIP();\n",
      'tools/d.test.mjs': "it.SKIP('waits', () => {}); // skipReason: none, on purpose\n",
    })).toEqual([]);
  });

  it('finds none in this checkout', () => {
    expect(checkSkipReasons({ root: ROOT, files: collectTestFiles(ROOT) })).toEqual([]);
  });

  it('installs the dev environment before a release runs tier 1, so UT-TST-027 is not skipped there', () => {
    const release = readFileSync(join(ROOT, 'tools', 'release-local.mjs'), 'utf8');
    const install = release.indexOf("['run', 'install:dev']");
    expect(install).toBeGreaterThan(0);
    expect(install).toBeLessThan(release.indexOf("'npm', ['run', 'check']"));
  });
});
