#!/usr/bin/env node
/**
 * The test report (REQ-TST-062): one self-contained HTML page, and a Markdown summary for a release's
 * notes, from the machine-readable results the three tiers write.
 *
 *   node tools/test-report.mjs [--results <dir>] [--html <file>] [--markdown <file>] [--title <text>]
 *
 * Reads, from the results directory (`resultsDir`): `tier1.json` (vitest's JSON reporter),
 * `tier2-<label>.json` and `tier3-<window>.json` (`tools/mocha-results.cjs`); and, from the checkout,
 * `coverage/coverage-summary.json` (tier 1's coverage), `coverage/combined-summary.json` (tiers 1, 2 and 3's,
 * `tools/coverage-merge.mjs`) and `docs/functions/tests/<area>.md` (which area
 * each test ID belongs to). Writes `<results>/test-report.html` and `<results>/test-report.md` unless told
 * otherwise. Nothing it writes is committed: the release attaches the page and puts the summary in its notes.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Where the machine-readable test results go: `GONGJUBAO_RESULTS`, or `test-results/` in the checkout
 * (ignored by git). Tier 1 writes `tier1.json`, tier 2 `tier2-<label>.json`, tier 3 `tier3-<window>.json`.
 */
export function resultsDir(root, env = process.env) {
  return env.GONGJUBAO_RESULTS || join(root, 'test-results');
}

const ID = /\b(?:UT|IT|E2E|CI|MV)-[A-Z0-9]+-\d{3}[a-z]?\b/;
const TIER_OF_PREFIX = { UT: 1, CI: 1, IT: 2, E2E: 3, MV: 0 };

/** Each documented test ID's area, and the area's title, from `docs/functions/tests/<area>.md`. */
export function areasOf(files) {
  const area = new Map();
  const titles = new Map();
  for (const [slug, text] of files) {
    titles.set(slug, (text.match(/^# (.+?)(?: — tests)?$/m)?.[1] ?? slug).trim());
    for (const [, anchor] of text.matchAll(/<a id="([a-z0-9-]+)"><\/a>/g)) {
      const id = anchor.toUpperCase();
      if (ID.test(id) && !area.has(id)) area.set(id, slug);
    }
  }
  return { area, titles };
}

const stateOf = (status) => (status === 'passed' ? 'passed' : status === 'failed' ? 'failed' : 'pending');

/** Tier 1's part, from vitest's JSON reporter. */
export function vitestPart(json, root = ROOT) {
  const tests = [];
  const suites = [];
  let first = Infinity;
  let last = 0;
  for (const file of json.testResults ?? []) {
    const title = relative(root, file.name ?? '');
    first = Math.min(first, file.startTime ?? Infinity);
    last = Math.max(last, file.endTime ?? 0);
    suites.push({ title, durationMs: Math.max(0, (file.endTime ?? 0) - (file.startTime ?? 0)) });
    for (const test of file.assertionResults ?? []) {
      tests.push({ title: test.fullName ?? [...(test.ancestorTitles ?? []), test.title].join(' '), suite: title,
        state: stateOf(test.status), durationMs: Math.round(test.duration ?? 0),
        // `skipBecause` puts the reason in the case's meta, which vitest's JSON carries.
        ...(stateOf(test.status) === 'pending' ? { reason: test.meta?.skipReason ?? null } : {}) });
    }
  }
  return { tier: 1, name: 'tier 1', durationMs: Number.isFinite(first) ? last - first : 0, tests, suites };
}

/** A tier 2 label's or a tier 3 window's part, from `tools/mocha-results.cjs`. */
export function mochaPart(json, tier, label) {
  return { tier, name: `tier ${tier}: ${json.label || label}`, durationMs: json.durationMs ?? 0,
    tests: json.tests ?? [], suites: json.suites ?? [] };
}

/**
 * What the report says, from the parts, the areas, tier 1's coverage summary and the tiers merged with it
 * (`tools/coverage-merge.mjs`); either is null when there is none.
 */
export function summarise(parts, { area, titles }, coverage, combined = null) {
  for (const part of parts) {
    part.counts = { passed: 0, failed: 0, pending: 0 };
    for (const test of part.tests) {
      part.counts[test.state] += 1;
      test.id = test.title.match(ID)?.[0] ?? null;
      test.area = (test.id && area.get(test.id)) ?? 'unmapped';
    }
  }
  const tiers = [1, 2, 3].map((tier) => {
    const mine = parts.filter((part) => part.tier === tier);
    const counts = { passed: 0, failed: 0, pending: 0 };
    for (const part of mine) for (const key of Object.keys(counts)) counts[key] += part.counts[key];
    return { tier, parts: mine.length, counts, cases: counts.passed + counts.failed + counts.pending,
      durationMs: mine.reduce((sum, part) => sum + part.durationMs, 0) };
  });

  // Per area: the IDs the docs list for each tier, and the cases that ran under them.
  const areas = new Map([...titles].map(([slug, title]) => [slug, { slug, title, ids: [0, 0, 0, 0], cases: [0, 0, 0, 0] }]));
  for (const [id, slug] of area) {
    const tier = TIER_OF_PREFIX[id.split('-')[0]];
    if (tier) areas.get(slug).ids[tier] += 1;
  }
  for (const part of parts) {
    for (const test of part.tests) {
      if (!areas.has(test.area)) areas.set(test.area, { slug: test.area, title: test.area, ids: [0, 0, 0, 0], cases: [0, 0, 0, 0] });
      areas.get(test.area).cases[part.tier] += 1;
    }
  }

  const all = parts.flatMap((part) => part.tests.map((test) => ({ ...test, part: part.name })));
  const suites = parts.flatMap((part) => part.suites.map((suite) => ({ ...suite, part: part.name })));
  const byTime = (a, b) => b.durationMs - a.durationMs;
  return {
    parts, tiers,
    areas: [...areas.values()].filter((each) => each.ids.some(Boolean) || each.cases.some(Boolean))
      .sort((a, b) => sum(b.cases) - sum(a.cases) || a.title.localeCompare(b.title)),
    slowestCases: all.filter((test) => test.state !== 'pending').sort(byTime).slice(0, 20),
    slowestSuites: suites.sort(byTime).slice(0, 15),
    failed: all.filter((test) => test.state === 'failed'),
    pending: all.filter((test) => test.state === 'pending').map((test) => ({ ...test, reason: test.reason ?? null })),
    coverage: coverageOf(coverage, combined),
    coverageRuns: combined?.tier2?.length ?? 0,
    coverageWindows: combined?.tier3?.length ?? 0,
  };
}

const sum = (values) => values.reduce((a, b) => a + b, 0);

/**
 * Tier 1's coverage: the whole of `src/`, and the domain layer (`src/core/`) apart; with tier 2's,
 * all of `src/`, the extension host's code outside `src/core/` and the webviews' scripts for both tiers, else null.
 */
function coverageOf(summary, combined) {
  if (!summary?.total) return null;
  const metrics = ['lines', 'statements', 'functions', 'branches'];
  const core = Object.fromEntries(metrics.map((metric) => [metric, { total: 0, covered: 0 }]));
  for (const [file, entry] of Object.entries(summary)) {
    if (file === 'total' || !file.replace(/\\/g, '/').includes('/src/core/')) continue;
    for (const metric of metrics) {
      core[metric].total += entry[metric]?.total ?? 0;
      core[metric].covered += entry[metric]?.covered ?? 0;
    }
  }
  const pct = ({ total, covered }) => (total === 0 ? 100 : Math.round((covered / total) * 1000) / 10);
  return Object.fromEntries(metrics.map((metric) => [metric, { all: summary.total[metric]?.pct ?? 0, core: pct(core[metric]),
    both: combined?.all?.[metric]?.pct ?? null, host: combined?.host?.[metric]?.pct ?? null,
    webview: combined?.webview?.[metric]?.pct ?? null }]));
}

export const duration = (ms) => {
  const seconds = ms / 1000;
  if (seconds < 1) return `${Math.round(ms)} ms`;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${String(Math.round(seconds - minutes * 60)).padStart(2, '0')} s`;
};

/** The tiers the merged figures are of: tier 3's only when a run with `--coverage` wrote some (`coverage-tier3/`). */
const mergedTiers = (windows) => (windows ? 'tiers 1 to 3' : 'tiers 1 and 2');
const coverageHead = (windows) => ['Measure', 'src/, tier 1', `src/, ${mergedTiers(windows)}`, 'src/core/, tier 1',
  `host outside src/core/, ${mergedTiers(windows)}`, `src/webview/, ${mergedTiers(windows)}`];
const coverageRows = (coverage) => Object.entries(coverage).map(([m, v]) =>
  [m, `${v.all} %`, ...[v.both].map(pc), `${v.core} %`, ...[v.host, v.webview].map(pc)]);
function pc(value) {
  return value === null ? '—' : `${value} %`;
}
/** What the coverage figures are, said under them. */
const coverageNote = (runs, windows = 0) => (runs || windows
  ? `${windows ? 'Tiers 2 and 3\'s' : 'Tier 2\'s'} coverage is collected in VS Code's extension host (c8, mapped back to `
    + `src/) by ${runs} tier 2 run(s)${windows ? ` and ${windows} tier 3 window(s)` : ''} and added to tier 1's statements `
    + 'and functions by line; branches are tier 1\'s alone. '
    + (windows ? '' : 'Tier 3 measured none (it does only with --coverage). ')
    + 'The webviews\' own scripts run in frames no tier measures, so src/webview/ is tier 1\'s.'
  : 'Tier 2 coverage was not found (coverage/combined-summary.json): the figures are tier 1\'s. Tier 3 measures it only '
    + 'when run with --coverage.');

// --- Markdown ------------------------------------------------------------------------------------

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map((_, i) => (i === 0 ? '---' : '---:')).join('|')}|`,
  ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n');
const mermaidLabel = (text) => text.replace(/["\n]/g, ' ');

/** The summary for a release's notes: tables, and mermaid pies GitHub draws. */
export function markdown(report, { title = 'Test report' } = {}) {
  const { tiers, parts, areas, coverage, coverageRuns, coverageWindows, slowestCases, slowestSuites, failed, pending } = report;
  const out = [`## ${title}`, ''];
  out.push(table(['Tier', 'Cases', 'Passed', 'Failed', 'Pending', 'Time'],
    tiers.map((t) => [`Tier ${t.tier}`, t.cases, t.counts.passed, t.counts.failed, t.counts.pending, t.parts ? duration(t.durationMs) : 'not run'])));
  out.push('', 'Tier 2 and tier 3 times are summed over their labels and windows; two halves of a label run side by side.', '');
  out.push('### Gate parts', '', table(['Part', 'Passed', 'Failed', 'Pending', 'Time'],
    parts.map((p) => [p.name, p.counts.passed, p.counts.failed, p.counts.pending, duration(p.durationMs)])));
  if (failed.length) out.push('', '**Failed:**', '', ...failed.map((test) => `- ${test.part}: ${cell(test.title)}`));
  if (pending.length) out.push('', '**Pending:**', '', ...pending.map((test) => `- ${test.part}: ${cell(test.title)} — ${test.reason ? cell(test.reason) : '*no reason given*'}`));
  const ran = parts.filter((p) => p.durationMs > 0);
  if (ran.length) {
    out.push('', '```mermaid', 'pie showData title Time per gate part (s)',
      ...ran.map((p) => `  "${mermaidLabel(p.name)}" : ${Math.round(p.durationMs / 1000)}`), '```');
  }
  out.push('', '### Areas', '', table(['Area', 'UT IDs', 'IT IDs', 'E2E IDs', 'Tier 1 cases', 'Tier 2 cases', 'Tier 3 cases'],
    areas.map((a) => [a.title, a.ids[1], a.ids[2], a.ids[3], a.cases[1], a.cases[2], a.cases[3]])));
  const counted = areas.filter((a) => sum(a.cases) > 0);
  if (counted.length) {
    out.push('', '```mermaid', 'pie showData title Cases run per area',
      ...counted.map((a) => `  "${mermaidLabel(a.title)}" : ${sum(a.cases)}`), '```');
  }
  out.push('', '### Coverage', '');
  if (coverage) {
    out.push(table(coverageHead(coverageWindows), coverageRows(coverage)));
  } else out.push('No tier 1 coverage summary was found.');
  out.push('', coverageNote(coverageRuns, coverageWindows), '');
  out.push('### Slowest suites', '', table(['Suite', 'Part', 'Time'], slowestSuites.map((s) => [s.title, s.part, duration(s.durationMs)])));
  out.push('', '### Slowest cases', '', table(['Case', 'Part', 'Time'], slowestCases.map((t) => [t.title, t.part, duration(t.durationMs)])), '');
  return out.join('\n');
}

// --- HTML ----------------------------------------------------------------------------------------

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const htmlTable = (head, rows, bar) => `<table><thead><tr>${head.map((h, i) => `<th${i ? ' class="n"' : ''}>${escape(h)}</th>`).join('')}</tr></thead><tbody>${
  rows.map((row, r) => `<tr>${row.map((value, i) => `<td${i ? ' class="n"' : ''}>${escape(value)}${i === row.length - 1 && bar ? `<span class="bar" style="width:${bar[r]}%"></span>` : ''}</td>`).join('')}</tr>`).join('')
}</tbody></table>`;

const widths = (values) => {
  const top = Math.max(1, ...values);
  return values.map((value) => Math.round((value / top) * 100));
};

/** One self-contained page: no script, no external file; light and dark from the system. */
export function html(report, { title = 'Test report', generated = new Date().toISOString() } = {}) {
  const { tiers, parts, areas, coverage, coverageRuns, coverageWindows, slowestCases, slowestSuites, failed, pending } = report;
  const total = tiers.reduce((acc, t) => ({ cases: acc.cases + t.cases, failed: acc.failed + t.counts.failed }), { cases: 0, failed: 0 });
  const kpis = [
    ['Cases run', total.cases],
    ['Failed', total.failed],
    ...tiers.map((t) => [`Tier ${t.tier}`, t.parts ? `${t.cases} · ${duration(t.durationMs)}` : 'not run']),
    ['Coverage, src/ lines (tier 1)', coverage ? `${coverage.lines.all} %` : '—'],
    [`Coverage, src/ lines (${mergedTiers(coverageWindows)})`, coverage?.lines.both != null ? `${coverage.lines.both} %` : '—'],
  ];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
:root { --bg: #ffffff; --fg: #1f2328; --muted: #59636e; --line: #d1d9e0; --card: #f6f8fa; --bar: #0969da33; --bad: #cf222e; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --fg: #e6edf3; --muted: #9198a1; --line: #3d444d; --card: #151b23; --bar: #4493f855; --bad: #f85149; } }
body { margin: 0 auto; max-width: 1100px; padding: 24px 16px; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, sans-serif; }
h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 32px 0 8px; border-bottom: 1px solid var(--line); padding-bottom: 4px; }
.muted { color: var(--muted); }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin: 16px 0; }
.kpi { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 10px 12px; }
.kpi b { display: block; font-size: 20px; } .kpi.bad b { color: var(--bad); }
.wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-weight: 600; } .n { text-align: right; white-space: nowrap; } td { word-break: break-word; }
td.n { position: relative; } .bar { position: absolute; inset: 3px auto 3px 0; background: var(--bar); z-index: -1; }
tbody tr td:last-child { position: relative; z-index: 0; }
li { margin: 2px 0; }
</style></head><body>
<h1>${escape(title)}</h1>
<p class="muted">Generated ${escape(generated)} by tools/test-report.mjs.</p>
<div class="kpis">${kpis.map(([label, value]) => `<div class="kpi${label === 'Failed' && value ? ' bad' : ''}"><span class="muted">${escape(label)}</span><b>${escape(value)}</b></div>`).join('')}</div>
<h2>Tiers</h2><div class="wrap">${htmlTable(['Tier', 'Cases', 'Passed', 'Failed', 'Pending', 'Time'],
    tiers.map((t) => [`Tier ${t.tier}`, t.cases, t.counts.passed, t.counts.failed, t.counts.pending, t.parts ? duration(t.durationMs) : 'not run']),
    widths(tiers.map((t) => t.durationMs)))}</div>
<p class="muted">Tier 2 and tier 3 times are summed over their labels and windows; two halves of a label run side by side.</p>
<h2>Gate parts</h2><div class="wrap">${htmlTable(['Part', 'Passed', 'Failed', 'Pending', 'Time'],
    parts.map((p) => [p.name, p.counts.passed, p.counts.failed, p.counts.pending, duration(p.durationMs)]), widths(parts.map((p) => p.durationMs)))}</div>
${failed.length ? `<h2>Failed</h2><ul>${failed.map((t) => `<li>${escape(t.part)}: ${escape(t.title)}${t.error ? ` <span class="muted">— ${escape(t.error)}</span>` : ''}</li>`).join('')}</ul>` : ''}
${pending.length ? `<h2>Pending</h2><ul>${pending.map((t) => `<li>${escape(t.part)}: ${escape(t.title)} <span class="muted">— ${escape(t.reason ?? 'no reason given')}</span></li>`).join('')}</ul>` : ''}
<h2>Areas</h2><div class="wrap">${htmlTable(['Area', 'UT IDs', 'IT IDs', 'E2E IDs', 'Tier 1 cases', 'Tier 2 cases', 'Tier 3 cases', 'All cases'],
    areas.map((a) => [a.title, a.ids[1], a.ids[2], a.ids[3], a.cases[1], a.cases[2], a.cases[3], sum(a.cases)]), widths(areas.map((a) => sum(a.cases))))}</div>
<p class="muted">IDs: the tests docs/functions/tests/ lists for the area. Cases: the cases that ran under those IDs; <i>unmapped</i> holds the cases whose title names no listed ID.</p>
<h2>Coverage</h2>${coverage ? `<div class="wrap">${htmlTable(coverageHead(coverageWindows), coverageRows(coverage))}</div>` : '<p>No tier 1 coverage summary was found.</p>'}
<p>${escape(coverageNote(coverageRuns, coverageWindows))}</p>
<h2>Slowest suites</h2><div class="wrap">${htmlTable(['Suite', 'Part', 'Time'], slowestSuites.map((s) => [s.title, s.part, duration(s.durationMs)]), widths(slowestSuites.map((s) => s.durationMs)))}</div>
<h2>Slowest cases</h2><div class="wrap">${htmlTable(['Case', 'Part', 'Time'], slowestCases.map((t) => [t.title, t.part, duration(t.durationMs)]), widths(slowestCases.map((t) => t.durationMs)))}</div>
</body></html>
`;
}

// --- Reading the results -------------------------------------------------------------------------

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);

/** Every part found in `dir`: tier 1, then tier 2's labels and tier 3's windows by name. */
export function readParts(dir, root = ROOT) {
  const parts = [];
  const tier1 = readJson(join(dir, 'tier1.json'));
  if (tier1) parts.push(vitestPart(tier1, root));
  const names = existsSync(dir) ? readdirSync(dir).sort() : [];
  for (const tier of [2, 3]) {
    for (const name of names) {
      const match = name.match(new RegExp(`^tier${tier}-(.+)\\.json$`));
      if (match && !name.endsWith('.mocharc.json')) parts.push(mochaPart(readJson(join(dir, name)), tier, match[1]));
    }
  }
  return parts;
}

export function buildReport(dir, root = ROOT) {
  const docs = join(root, 'docs', 'functions', 'tests');
  const files = readdirSync(docs).filter((name) => name.endsWith('.md')).map((name) => [name.slice(0, -3), readFileSync(join(docs, name), 'utf8')]);
  return summarise(readParts(dir, root), areasOf(files), readJson(join(root, 'coverage', 'coverage-summary.json')),
    readJson(join(root, 'coverage', 'combined-summary.json')));
}

function option(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const known = new Set(['--results', '--html', '--markdown', '--title']);
  const unknown = argv.filter((arg, index) => arg.startsWith('--') && !known.has(arg) && !known.has(argv[index - 1]));
  if (unknown.length) {
    console.error(`unknown option: ${unknown.join(', ')}`);
    process.exit(2);
  }
  const dir = resolve(option(argv, '--results') ?? resultsDir(ROOT));
  const title = option(argv, '--title') ?? 'GongJuBao test report';
  const report = buildReport(dir);
  if (report.parts.length === 0) {
    console.error(`no results in ${dir}: run a tier first (npm test, npx vscode-test --label …, npm run test:ui).`);
    process.exit(1);
  }
  const htmlFile = resolve(option(argv, '--html') ?? join(dir, 'test-report.html'));
  const markdownFile = resolve(option(argv, '--markdown') ?? join(dir, 'test-report.md'));
  for (const [file, text] of [[htmlFile, html(report, { title })], [markdownFile, markdown(report, { title })]]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const cases = report.tiers.reduce((all, t) => all + t.cases, 0);
  console.log(`test report: ${report.parts.length} part(s), ${cases} case(s), ${report.failed.length} failed → ${relative(process.cwd(), htmlFile)}, ${relative(process.cwd(), markdownFile)}`);
}
