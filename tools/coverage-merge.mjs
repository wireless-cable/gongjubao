#!/usr/bin/env node
/**
 * Tier 1, tier 2 and tier 3 coverage of `src/`, together (REQ-TST-003).
 *
 *   node tools/coverage-merge.mjs [--floor [lines=<pct>,functions=<pct>]] [<tier 2 or 3 coverage-final.json>...]
 *
 * Tier 1 (vitest, `coverage/coverage-final.json`) knows every `src/**\/*.ts` and its real statements and
 * functions. Tier 2 (`@vscode/test-cli`'s coverage, c8 over the extension host's bundle mapped back through its
 * source map; `coverage-tier2/<label>/coverage-final.json`) counts a statement per source line. The two maps
 * differ, so the files are not merged as Istanbul would: tier 1's statements and functions are the
 * denominator, and tier 2 marks one covered when it ran its line.
 *
 * Tier 3 (`npm run test:ui -- --coverage`, `coverage-tier3/<window>/coverage-final.json`) is read the same way and
 * counts as a tier 2 run below: c8 again, over the extension host of the rendered window, through the coverage
 * build's inline source map (`coverageBuildMaps`, `tier3ReportOptions`). It measures the extension host only: the
 * webviews' scripts run in frames of their own (out-of-process `iframe` targets, not the workbench's renderer that
 * ChromeDriver's CDP commands reach), so `src/webview/` is still tier 1's.
 *
 * - A statement is covered when tier 1 hit it or a tier 2 run hit its first line.
 * - A function is covered when tier 1 called it, a tier 2 function declared on the same line was called, or a
 *   tier 2 run hit a statement of its body below the line it is declared on.
 * - Lines are Istanbul's: a line is covered when a statement that starts on it is.
 * - Branches are tier 1's alone: V8's blocks and Istanbul's branches do not line up.
 *
 * Writes `coverage/combined-summary.json` ({ lines, statements, functions, branches } × { all, core, outside,
 * host, webview },
 * each { total, covered, pct }, and the tier 2 and tier 3 files read, `tier2` and `tier3`) for the test report.
 *
 * Refuses (exit 1) a tier 2 or 3 run whose coverage still holds a bundle of `out/` (`unmappedBundles`): c8 maps a
 * bundle to `src/` only through its source map, and the production build (`vscode:prepublish`, which every
 * `vsce package` runs, `npm run check:package` among them) has none. Tier 2 run on that
 * build measures the host's code far too low (11.68 % of its lines).
 *
 * `--floor` (the release run): exit 1, naming each measure, when the
 * extension host's code outside `src/core/` is under `HOST_FLOOR`; `--floor lines=90` sets a measure for one run
 * (the control that the floor can fail). `src/webview/` has no floor while no tier collects the webviews' coverage.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Per file of tier 1: which statements and functions are covered by either tier, and tier 1's branches. */
export function mergeCoverage(tier1, tier2s) {
  const files = {};
  for (const [path, one] of Object.entries(tier1)) {
    const lines = new Set();
    const called = new Set();
    for (const two of tier2s) {
      const file = two[path];
      if (!file) continue;
      for (const [id, hits] of Object.entries(file.s)) if (hits > 0) lines.add(file.statementMap[id].start.line);
      for (const [id, hits] of Object.entries(file.f)) if (hits > 0) called.add(file.fnMap[id].decl.start.line);
    }
    const statements = Object.entries(one.statementMap).map(([id, loc]) => ({ loc, covered: one.s[id] > 0 || lines.has(loc.start.line) }));
    const functions = Object.entries(one.fnMap).map(([id, fn]) => {
      const line = fn.decl.start.line;
      const body = statements.some(({ loc, covered }) => covered && lines.has(loc.start.line)
        && loc.start.line > line && loc.start.line <= fn.loc.end.line);
      return one.f[id] > 0 || called.has(line) || body;
    });
    const branches = Object.values(one.b).flat();
    files[path] = { statements, functions, branches: { total: branches.length, covered: branches.filter((hits) => hits > 0).length } };
  }
  return files;
}

const measure = () => ({ total: 0, covered: 0 });
const pct = ({ total, covered }) => ({ total, covered, pct: total ? Math.round((covered / total) * 10_000) / 100 : 100 });

/**
 * The four measures for all of `src/`, `src/core/` and the rest (`outside`), which is the extension host's code
 * (`host`) and the webviews' own scripts (`webview`, `src/webview/`: only tier 3 runs them, and it measures none).
 */
export function summariseMerged(files, root = ROOT) {
  const groups = { all: {}, core: {}, outside: {}, host: {}, webview: {} };
  for (const group of Object.values(groups)) for (const key of ['lines', 'statements', 'functions', 'branches']) group[key] = measure();
  for (const [path, file] of Object.entries(files)) {
    const rel = relative(root, path).split('\\').join('/');
    const into = rel.startsWith('src/core/') ? [groups.all, groups.core]
      : [groups.all, groups.outside, rel.startsWith('src/webview/') ? groups.webview : groups.host];
    const byLine = new Map();
    for (const { loc, covered } of file.statements) byLine.set(loc.start.line, (byLine.get(loc.start.line) ?? false) || covered);
    const counts = {
      lines: { total: byLine.size, covered: [...byLine.values()].filter(Boolean).length },
      statements: { total: file.statements.length, covered: file.statements.filter((each) => each.covered).length },
      functions: { total: file.functions.length, covered: file.functions.filter(Boolean).length },
      branches: file.branches,
    };
    for (const group of into) {
      for (const [key, value] of Object.entries(counts)) {
        group[key].total += value.total;
        group[key].covered += value.covered;
      }
    }
  }
  return Object.fromEntries(Object.entries(groups).map(([name, group]) =>
    [name, Object.fromEntries(Object.entries(group).map(([key, value]) => [key, pct(value)]))]));
}

/** The floor for the host's code outside `src/core/` (`host`), in per cent. */
export const HOST_FLOOR = { lines: 80, functions: 55 };

/** `--floor`'s value: `HOST_FLOOR`, with any `measure=pct` of `text` (comma-separated) in its place. */
export function parseFloor(text = '') {
  const floor = { ...HOST_FLOOR };
  for (const pair of text.split(',').filter(Boolean)) {
    const [key, value] = pair.split('=');
    if (!(key in floor) || !/^\d+(\.\d+)?$/.test(value ?? '')) throw new Error(`--floor takes lines=<pct>,functions=<pct>, not "${pair}"`);
    floor[key] = Number(value);
  }
  return floor;
}

/** One line per measure of `summary.host` under `floor`; empty when it holds. */
export function belowFloor(summary, floor = HOST_FLOOR) {
  return Object.entries(floor).filter(([key, min]) => summary.host[key].pct < min)
    .map(([key, min]) => `host code outside src/core/: ${key} ${summary.host[key].pct} % (${summary.host[key].covered}/${summary.host[key].total}) is under the floor of ${min} %`);
}

/**
 * The bundles in a tier 2 or tier 3 run's coverage that c8 could not map back to `src/` (no source map): files of
 * `out/` (tier 2's) or of `.vscode-test/` (tier 3's installed extension).
 */
export function unmappedBundles(tier2, root = ROOT) {
  return Object.keys(tier2).filter((path) => /^(out|\.vscode-test)\//.test(relative(root, path).split('\\').join('/')));
}

/**
 * The scripts' esbuild options in tier 3's coverage build (tools/build.mjs, REQ-TST-003): unminified, as `npm run
 * build` is, so V8's ranges map back line by line; the source map inline, because `.vscodeignore` drops `*.map` and
 * c8 reads the installed bundle; `sourceRoot` the checkout's `out/`, slash and all (the map's sources are appended to
 * it: without it they were `out../src/…`), so `../src/…` leads to the checkout's sources, not into the installed copy.
 */
export function coverageBuildMaps(root) {
  return { sourcemap: 'inline', sourceRoot: `${join(root, 'out')}/`, minify: false };
}

/**
 * c8's options for one tier 3 window (`npm run test:ui -- --coverage`): the V8 coverage its processes wrote to
 * `tempDirectory`, of the installed extension's scripts alone (extest, vsce and VS Code's own wrote theirs there too),
 * mapped back through the coverage build's inline source map into `reportsDirectory`. c8 filters by the script's
 * path before it maps, as tier 2's comment in `.vscode-test.mjs` says, so `include` names the installed scripts.
 */
export function tier3ReportOptions(tempDirectory, reportsDirectory, extensionsDir) {
  // `allowExternal`: the patterns are absolute, so they hold whatever the working directory is.
  return { tempDirectory, reportsDirectory, reporter: ['json', 'json-summary'], include: [`${resolve(extensionsDir).split('\\').join('/')}/**/out/*.js`],
    exclude: [], excludeNodeModules: false, allowExternal: true, all: false, mergeAsync: true };
}

/** Every `coverage-tier2/<label>/coverage-final.json` and `coverage-tier3/<window>/coverage-final.json` of the checkout. */
export function tierFiles(root) {
  return ['coverage-tier2', 'coverage-tier3'].flatMap((name) => {
    const dir = join(root, name);
    return existsSync(dir) ? readdirSync(dir).sort().map((run) => join(dir, run, 'coverage-final.json')).filter(existsSync) : [];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tier1File = join(ROOT, 'coverage', 'coverage-final.json');
  if (!existsSync(tier1File)) {
    console.error('no tier 1 coverage (coverage/coverage-final.json): run `npm test` first.');
    process.exit(1);
  }
  const args = process.argv.slice(2);
  const at = args.indexOf('--floor');
  const floorText = at >= 0 && args[at + 1] && /=/.test(args[at + 1]) ? args[at + 1] : '';
  const floor = at >= 0 ? parseFloor(floorText) : null;
  const files = args.filter((arg, index) => index !== at && !(floorText && index === at + 1));
  const inputs = files.length ? files.map((file) => resolve(file)) : tierFiles(ROOT);
  const tier2s = inputs.map((file) => JSON.parse(readFileSync(file, 'utf8')));
  const unmapped = inputs.flatMap((file, index) => unmappedBundles(tier2s[index]).map((bundle) => `${relative(ROOT, file)}: ${relative(ROOT, bundle)}`));
  if (unmapped.length) {
    for (const line of unmapped) console.error(`✗ ${line} was not mapped back to src/`);
    console.error('the run(s) above ran a bundle without its source map (the production build that `vsce package` '
      + 'leaves): tier 2 after `npm run build`, tier 3 with `npm run test:ui -- --coverage`; then run them again.');
    process.exit(1);
  }
  const summary = summariseMerged(mergeCoverage(JSON.parse(readFileSync(tier1File, 'utf8')), tier2s));
  const read = inputs.map((file) => relative(ROOT, file).split('\\').join('/'));
  const tier3 = read.filter((file) => file.startsWith('coverage-tier3/'));
  const tier2 = read.filter((file) => !tier3.includes(file));
  writeFileSync(join(ROOT, 'coverage', 'combined-summary.json'), `${JSON.stringify({ ...summary, tier2, tier3 }, null, 1)}\n`);
  for (const [name, group] of Object.entries(summary)) {
    console.log(`${name.padEnd(8)} ${Object.entries(group).map(([key, value]) => `${key} ${value.pct} % (${value.covered}/${value.total})`).join(', ')}`);
  }
  console.log(`tiers 1, 2 and 3 over src/, from ${tier2.length} tier 2 run(s) and ${tier3.length} tier 3 window(s)${inputs.length ? '' : ' (tier 1 alone)'}.`);
  if (floor) {
    const under = belowFloor(summary, floor);
    for (const line of under) console.error(`✗ ${line}`);
    if (under.length) process.exit(1);
    console.log(`✓ host code outside src/core/ holds its floor: ${Object.entries(floor).map(([key, min]) => `${key} ≥ ${min} %`).join(', ')}.`);
  }
}
