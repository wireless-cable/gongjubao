/**
 * The test report — UT-TST-062.
 *
 * The generator reads what the three tiers write and says it back as numbers; the reporter writes what
 * mocha ran; the release puts the summary in its notes and the page beside the files.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { format } from 'node:util';
import { areasOf, vitestPart, mochaPart, summarise, markdown, html, duration, resultsDir, readParts } from './test-report.mjs';
import { releaseNotesText, reportFiles } from './release-local.mjs';
import { uiWindowSteps } from './tiers.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

const DOCS = [
  ['blame', '# Blame (annotate) — tests\n\n<a id="ut-blm-001"></a>\n## UT-BLM-001 — x\n<a id="it-blm-001"></a>\n<a id="e2e-blm-010"></a>\n'],
  ['log', '# Log and commit graph — tests\n\n<a id="ut-log-090"></a>\n<a id="it-log-122"></a>\n'],
];

const VITEST = {
  testResults: [{
    name: join(ROOT, 'tools', 'blame.test.mjs'), startTime: 1000, endTime: 1500,
    assertionResults: [
      { fullName: 'UT-BLM-001 — parses porcelain', status: 'passed', duration: 12.4 },
      { fullName: 'UT-LOG-090 — the menu carries every row', status: 'failed', duration: 300 },
      { fullName: 'a case with no ID', status: 'skipped', duration: 0 },
      { fullName: 'UT-BLM-001 — needs the tool', status: 'skipped', duration: 0, meta: { skipReason: 'extester not installed' } },
    ],
  }, { name: join(ROOT, 'tools', 'log.test.mjs'), startTime: 1100, endTime: 3000, assertionResults: [] }],
};
const TIER2 = { label: 'default1', durationMs: 60_000, suites: [{ title: 'IT-BLM-001 — blame', durationMs: 50_000 }],
  tests: [{ title: 'IT-BLM-001 — blame annotates', suite: 'IT-BLM-001 — blame', state: 'passed', durationMs: 4000 },
    { title: 'IT-LOG-122 — "incoming" | marked', suite: 'IT-LOG-122', state: 'pending', durationMs: 0, reason: 'not on win32' }] };
const TIER3 = { label: 'main', durationMs: 120_000, suites: [], tests: [
  { title: 'E2E-BLM-010 — hover links', suite: 'E2E-BLM-010', state: 'failed', durationMs: 9000, error: 'timed out' }] };
const COVERAGE = {
  total: { lines: { pct: 50 }, statements: { pct: 51 }, functions: { pct: 52 }, branches: { pct: 53 } },
  '/r/src/core/a.ts': { lines: { total: 10, covered: 9 }, statements: { total: 10, covered: 9 }, functions: { total: 2, covered: 2 }, branches: { total: 4, covered: 1 } },
  '/r/src/log/view.ts': { lines: { total: 90, covered: 10 }, statements: { total: 90, covered: 10 }, functions: { total: 9, covered: 1 }, branches: { total: 9, covered: 0 } },
};

const report = () => summarise([vitestPart(VITEST, ROOT), mochaPart(TIER2, 2, 'x'), mochaPart(TIER3, 3, 'x')], areasOf(DOCS), COVERAGE);

/** @covers REQ-TST-062 */
describe('UT-TST-062 — the test report: results read, counted by tier, area and part, and written for a release', () => {
  it('maps each documented test ID to its area, with the area\'s title', () => {
    const { area, titles } = areasOf(DOCS);
    expect(area.get('IT-BLM-001')).toBe('blame');
    expect(area.get('E2E-BLM-010')).toBe('blame');
    expect(titles.get('log')).toBe('Log and commit graph');
  });

  it('counts each tier and each gate part, passed, failed and pending, and times them', () => {
    const { tiers, parts } = report();
    expect(tiers.map((t) => [t.cases, t.counts.passed, t.counts.failed, t.counts.pending])).toEqual([[4, 1, 1, 2], [2, 1, 0, 1], [1, 0, 1, 0]]);
    // Tier 1 from its first file's start to its last file's end.
    expect(tiers[0].durationMs).toBe(2000);
    expect(parts.map((p) => p.name)).toEqual(['tier 1', 'tier 2: default1', 'tier 3: main']);
  });

  it('counts the IDs the docs list per tier and the cases that ran under them per area; the rest is unmapped', () => {
    const { areas } = report();
    const blame = areas.find((a) => a.slug === 'blame');
    expect(blame.ids.slice(1)).toEqual([1, 1, 1]);
    expect(blame.cases.slice(1)).toEqual([2, 1, 1]);
    expect(areas.find((a) => a.slug === 'unmapped').cases[1]).toBe(1);
  });

  it('names the slowest cases and suites, and every failure', () => {
    const { slowestCases, slowestSuites, failed } = report();
    expect(slowestCases[0].title).toBe('E2E-BLM-010 — hover links');
    expect(slowestCases.some((t) => t.state === 'pending')).toBe(false);
    expect(slowestSuites[0].title).toBe('IT-BLM-001 — blame');
    expect(failed.map((t) => t.part)).toEqual(['tier 1', 'tier 3: main']);
  });

  it('lists every pending case with the reason its skip gave, or says it gave none', () => {
    const { pending } = report();
    expect(pending.map((t) => [t.part, t.id, t.title, t.reason])).toEqual([
      ['tier 1', null, 'a case with no ID', null],
      ['tier 1', 'UT-BLM-001', 'UT-BLM-001 — needs the tool', 'extester not installed'],
      ['tier 2: default1', 'IT-LOG-122', 'IT-LOG-122 — "incoming" | marked', 'not on win32'],
    ]);
    const text = markdown(report(), { title: 'T' });
    expect(text).toContain('**Pending:**\n\n- tier 1: a case with no ID — *no reason given*\n'
      + '- tier 1: UT-BLM-001 — needs the tool — extester not installed\n'
      + '- tier 2: default1: IT-LOG-122 — "incoming" \\| marked — not on win32');
    expect(text.indexOf('**Pending:**')).toBeGreaterThan(text.indexOf('**Failed:**'));
    const page = html(report(), { title: 'T' });
    expect(page).toContain('<h2>Pending</h2>');
    expect(page).toContain('tier 1: a case with no ID <span class="muted">— no reason given</span>');
    expect(page).toContain('tier 1: UT-BLM-001 — needs the tool <span class="muted">— extester not installed</span>');
  });

  it('gives tier 1\'s coverage for all of src/ and for src/core/ apart', () => {
    const { coverage } = report();
    expect(coverage.lines).toEqual({ all: 50, core: 90, both: null, host: null, webview: null });
    expect(coverage.branches).toEqual({ all: 53, core: 25, both: null, host: null, webview: null });
    expect(summarise([], areasOf(DOCS), null).coverage).toBe(null);
  });

  it('gives the merged coverage beside tier 1\'s, labelled by the tiers merged', () => {
    const combined = { all: { lines: { pct: 68 }, statements: { pct: 69 }, functions: { pct: 62 }, branches: { pct: 53 } },
      host: { lines: { pct: 85 }, statements: { pct: 86 }, functions: { pct: 61 }, branches: { pct: 3 } },
      webview: { lines: { pct: 2 }, statements: { pct: 3 }, functions: { pct: 5 }, branches: { pct: 3 } }, tier2: ['a', 'b'], tier3: [] };
    const both = summarise([vitestPart(VITEST, ROOT)], areasOf(DOCS), COVERAGE, combined);
    expect(both.coverage.lines).toEqual({ all: 50, core: 90, both: 68, host: 85, webview: 2 });
    const text = markdown(both, { title: 'T' });
    // The release's merge: tiers 1 and 2, tier 3 without --coverage.
    expect(text).toContain('| Measure | src/, tier 1 | src/, tiers 1 and 2 | src/core/, tier 1 | host outside src/core/, tiers 1 and 2 | src/webview/, tiers 1 and 2 |');
    expect(text).toContain('| lines | 50 % | 68 % | 90 % | 85 % | 2 % |');
    expect(text).toContain('by 2 tier 2 run(s) and added');
    expect(text).toContain('Tier 3 measured none');
    expect(html(both, { title: 'T' })).toContain('<b>68 %</b>');
    expect(html(both, { title: 'T' })).toContain('Coverage, src/ lines (tiers 1 and 2)');
    // A manual run with tier 3's windows merged says so.
    const three = summarise([vitestPart(VITEST, ROOT)], areasOf(DOCS), COVERAGE, { ...combined, tier3: ['c'] });
    expect(markdown(three, { title: 'T' })).toContain('| Measure | src/, tier 1 | src/, tiers 1 to 3 | src/core/, tier 1 | host outside src/core/, tiers 1 to 3 | src/webview/, tiers 1 to 3 |');
    expect(markdown(three, { title: 'T' })).toContain('by 2 tier 2 run(s) and 1 tier 3 window(s)');
    expect(html(three, { title: 'T' })).toContain('Coverage, src/ lines (tiers 1 to 3)');
  });

  it('writes Markdown a release can carry: tables, mermaid pies with safe labels, and that tiers 2 and 3 have no coverage', () => {
    const text = markdown(report(), { title: 'T' });
    expect(text).toMatch(/^## T\n/);
    expect(text).toContain('| Tier 1 | 4 | 1 | 1 | 2 | 2.0 s |');
    expect(text).toContain('pie showData title Time per gate part (s)');
    expect(text).toContain('"tier 3: main" : 120');
    expect(text).toContain('pie showData title Cases run per area');
    expect(text).toContain('| lines | 50 % | — | 90 % | — | — |');
    expect(text).toContain('Tier 2 coverage was not found');
    expect(text).toContain('- tier 3: main: E2E-BLM-010 — hover links');
    // A pipe in a title does not end the cell.
    expect(markdown(summarise([mochaPart({ ...TIER2, tests: [{ ...TIER2.tests[0], state: 'failed', title: 'a | b' }] }, 2)], areasOf(DOCS), null)))
      .toContain('- tier 2: default1: a \\| b');
  });

  it('writes one page with nothing loaded from elsewhere and git\'s text escaped', () => {
    const page = html(summarise([mochaPart({ ...TIER3, tests: [{ ...TIER3.tests[0], title: '<img src=x onerror=alert(1)>' }] }, 3)], areasOf(DOCS), COVERAGE), { title: 'T' });
    expect(page).toMatch(/^<!doctype html>/);
    expect(page).not.toMatch(/<script|<link|@import|url\(/i);
    expect(page).not.toContain('<img');
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(page).toContain('prefers-color-scheme: dark');
  });

  it('reads the parts a results directory holds, and only those', () => {
    const dir = mkdtempSync(join(tmpdir(), 'report-'));
    try {
      writeFileSync(join(dir, 'tier1.json'), JSON.stringify(VITEST));
      writeFileSync(join(dir, 'tier2-default2.json'), JSON.stringify({ ...TIER2, label: 'default2' }));
      writeFileSync(join(dir, 'tier3-main.json'), JSON.stringify(TIER3));
      writeFileSync(join(dir, 'tier3-main.mocharc.json'), '{}');
      expect(readParts(dir, ROOT).map((p) => p.name)).toEqual(['tier 1', 'tier 2: default2', 'tier 3: main']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(resultsDir('/r', {})).toBe('/r/test-results');
    expect(resultsDir('/r', { GONGJUBAO_RESULTS: '/elsewhere' })).toBe('/elsewhere');
    expect([duration(450), duration(12_340), duration(125_000)]).toEqual(['450 ms', '12.3 s', '2 min 05 s']);
  });

  it('is the spec reporter, and writes what mocha ran to the file it is given', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mocha-results-'));
    try {
      const suite = join(dir, 'a.test.cjs');
      writeFileSync(suite, `describe('the probe suite', () => {
        it('passes', () => {});
        it('fails', () => { throw new Error('no'); });
        it.skip('waits', () => {}); // skipReason: none, on purpose: the report's "no reason given"
        it('waits for a reason', function () { this.runnable().skipReason = 'not on win32'; this.skip(); });
        describe('a skipped suite', () => {
          before(function () { this.runnable().parent.skipReason = 'GONGJUBAO_SOAK not set'; this.skip(); });
          it('soaks', () => {});
        });
      });`);
      const Mocha = require('mocha');
      const output = join(dir, 'out', 'tier2-x.json');
      const mocha = new Mocha({ reporter: join(ROOT, 'tools', 'mocha-results.cjs'), reporterOptions: { output, label: 'x' } });
      mocha.addFile(suite);
      // Mocha's reporters print through `Base.consoleLog`, taken from `console.log` when mocha loads.
      const base = Mocha.reporters.Base;
      const log = base.consoleLog;
      let printed = '';
      base.consoleLog = (...args) => { printed += `${format(...args)}\n`; };
      try {
        await new Promise((done) => mocha.run(done));
      } finally {
        base.consoleLog = log;
      }
      expect(printed).toMatch(/1 passing/);
      expect(printed).toMatch(/1 failing/);
      // The error at the time of the failure, before the summary: a run stopped before its end keeps it.
      expect(printed.indexOf('Error: no')).toBeGreaterThan(-1);
      expect(printed.indexOf('Error: no')).toBeLessThan(printed.indexOf('1 failing'));
      const json = JSON.parse(readFileSync(output, 'utf8'));
      expect(json.label).toBe('x');
      expect(json.tests.map((t) => [t.title, t.state])).toEqual([
        ['the probe suite passes', 'passed'], ['the probe suite fails', 'failed'], ['the probe suite waits', 'pending'],
        ['the probe suite waits for a reason', 'pending'], ['the probe suite a skipped suite soaks', 'pending']]);
      // The reason, from the case or, for a hook's skip, from its suite; none for a bare `it.skip`.
      expect(json.tests.filter((t) => t.state === 'pending').map((t) => t.reason)).toEqual([null, 'not on win32', 'GONGJUBAO_SOAK not set']);
      expect(json.tests[1].error).toBe('no');
      expect(json.suites.map((s) => s.title)).toEqual(['the probe suite']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hands each tier 3 window the reporter through -m, before the suites and the variadic -r', () => {
    const steps = uiWindowSteps({ codeVersion: '1.0.0', extensionsDir: 'e', settings: 's.json', suites: ['a.js'], resources: ['r'], mochaConfig: 'm.json' });
    expect(steps).toEqual([['setup-and-run', '-c', '1.0.0', '-e', 'e', '-o', 's.json', '-m', 'm.json', 'a.js', '-r', 'r']]);
  });

  it('puts the summary under a release\'s notes, and names the files by commit', () => {
    const text = releaseNotesText({ notes: 'Changes.', head: 'abc', warnings: [], sha256: 'f00', report: '## Tests\n\n| a |\n' });
    expect(text).toBe('Changes.\n\nVerified by the local CI at abc.\nsha256 `f00`\n\n\n## Tests\n\n| a |\n\nThe whole report is attached to this release as an HTML page.\n');
    expect(releaseNotesText({ notes: 'Changes.', head: 'abc', warnings: ['w'], sha256: 'f00' })).toBe('Changes.\n\nVerified by the local CI at abc.\n\nNot gating: w.\nsha256 `f00`\n');
    expect(reportFiles('0123456789abcdef')).toEqual({ html: join('dist', 'test-report-0123456789ab.html'), markdown: join('dist', 'test-report-0123456789ab.md') });
  });
});
