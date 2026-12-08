import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { resultsDir } from './tools/test-report.mjs';

/**
 * Tier 1 (REQ-TST-001, REQ-TST-003, REQ-TST-026).
 *
 * Runs under plain Node with no VS Code download.
 *
 * Coverage is measured over **all** functional code — every `.ts` under `src/` — not over
 * the one layer tier 1 can reach. Measuring `src/core/**` alone put 98% on the board
 * while excluding half the extension from the denominator, so the half where every
 * defect found in use lived could not move the number. Every file here declares runtime
 * bindings, so nothing is excluded as declaration-only.
 *
 * The floor still applies to the domain layer, because that is what tier 1 can cover;
 * `tools/check-coverage.mjs` enforces it and reports both figures.
 */
export default defineConfig({
  test: {
    include: ['tools/**/*.test.mjs'],
    // REQ-TST-062: the console output as before, and the run as JSON for `tools/test-report.mjs`.
    reporters: ['default', 'json'],
    outputFile: { json: join(resultsDir(import.meta.dirname), 'tier1.json') },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // `all: true` so a file no test imports still counts. Without it an adapter nobody
      // reaches simply vanishes from the denominator, which is the problem this is fixing.
      all: true,
      // `json` too: `tools/coverage-merge.mjs` adds tier 2's hits to these statements.
      reporter: ['text-summary', 'json-summary', 'json'],
      reportsDirectory: 'coverage',
      // REQ-TST-003's floor is enforced per layer by `npm run check:coverage`, not here:
      // a global floor over all functional code would fail on the adapters tier 1 cannot
      // reach, and lowering it to suit them would remove the floor that matters.
    },
  },
});
