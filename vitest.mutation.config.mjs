import { defineConfig } from 'vitest/config';

/**
 * The test subset `CI-TST-007` mutates against (REQ-CI-007).
 *
 * Stryker runs the whole suite once per surviving mutant, so the set of tests it runs is
 * the difference between a gate that takes minutes and one nobody waits for. These five
 * files are the ones that import the three modules the requirement names — found by
 * grepping the imports rather than chosen, so a test moved into a sixth file is a test this
 * config stops running and the score notices.
 *
 * Coverage is off here: it is measured over the whole suite by `npm run check:coverage`,
 * and instrumenting it per mutant would multiply the slowest part of the run by the mutant
 * count for a number nothing reads.
 */
export default defineConfig({
  test: {
    include: [
      'tools/perf.test.mjs',
      'tools/log.test.mjs',
      'tools/patch.test.mjs',
      'tools/rewrite-guard.test.mjs',
      'tools/log-view.test.mjs',
    ],
  },
});
