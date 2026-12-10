/**
 * The spec reporter, and beside it the run as JSON for `tools/test-report.mjs` (REQ-TST-062).
 *
 * Tier 2 (`@vscode/test-cli`) and tier 3 (`extest`) each take one mocha reporter, and the spec
 * output is what people and `failingTests` read, so this one *is* the spec reporter, with a file
 * written at the end. Each failure's error is also printed when it happens. The file is the reporter option `output`; without one nothing is written.
 *
 * The JSON: `{ tool, label, started, ended, durationMs, tests: [{ title, suite, state, durationMs, reason? }],
 * suites: [{ title, durationMs }] }`, a suite being a top-level `describe`; a pending case's `reason` is what
 * `skipBecause` named, or null.
 */
const { mkdirSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
const Mocha = require('mocha');

class SpecAndResults extends Mocha.reporters.Spec {
  constructor(runner, options = {}) {
    super(runner, options);
    // The error when the case fails, not only in the summary at the end: a run stopped by a stall guard before its
    // end prints no summary, and lost the reason of a failure it had already seen.
    runner.on('fail', (test, error) => Mocha.reporters.Base.consoleLog(`      failed: ${test.fullTitle()}\n${String(error?.stack ?? error)}`));
    const settings = options.reporterOption || options.reporterOptions || {};
    const output = settings.output;
    if (!output) return;
    const started = Date.now();
    const tests = [];
    const suites = [];
    const opened = new Map();
    const top = (runnable) => {
      let suite = runnable.parent;
      while (suite && suite.parent && !suite.parent.root) suite = suite.parent;
      return suite && !suite.root ? suite.title : '';
    };
    // Why a case is pending, as `skipBecause` left it on the case or, from a hook, on its suite.
    const reasonOf = (test) => {
      for (let node = test; node; node = node.parent) if (typeof node.skipReason === 'string') return node.skipReason;
      return null;
    };
    const record = (state) => (test, error) => {
      // A hook that fails is reported as the hook: no test ran under that name, and the count says so.
      tests.push({ title: test.fullTitle(), suite: top(test), state, durationMs: test.duration ?? 0,
        ...(error ? { error: String(error.message ?? error).split('\n')[0].slice(0, 300) } : {}),
        ...(state === 'pending' ? { reason: reasonOf(test) } : {}) });
    };
    runner.on('suite', (suite) => { if (suite.parent && suite.parent.root) opened.set(suite, Date.now()); });
    runner.on('suite end', (suite) => {
      if (!opened.has(suite)) return;
      suites.push({ title: suite.title, durationMs: Date.now() - opened.get(suite) });
      opened.delete(suite);
    });
    runner.on('pass', record('passed'));
    runner.on('fail', record('failed'));
    runner.on('pending', record('pending'));
    runner.once('end', () => {
      const ended = Date.now();
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, `${JSON.stringify({
        tool: 'mocha', label: settings.label ?? '', started: new Date(started).toISOString(), ended: new Date(ended).toISOString(),
        durationMs: ended - started, tests, suites,
      }, null, 1)}\n`);
    });
  }
}

module.exports = SpecAndResults;
