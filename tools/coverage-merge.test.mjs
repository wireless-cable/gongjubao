/**
 * Tiers 1 and 2's coverage together — UT-TST-003.
 *
 * Tier 1's statements and functions are the denominator; tier 2 (one statement per source line, from c8) marks one
 * covered by its line. Invented coverage, in the shapes the two collectors write.
 */
import { describe, it, expect } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { Report } from 'c8';
import { HOST_FLOOR, belowFloor, coverageBuildMaps, mergeCoverage, parseFloor, summariseMerged, tier3ReportOptions, tierFiles, unmappedBundles } from './coverage-merge.mjs';

const loc = (line, end = line) => ({ start: { line, column: 0 }, end: { line: end, column: 9 } });
/** Tier 1: `a` (lines 2–4) called, `b` (6–9) not, `c` (11–12) not; a statement on lines 1, 3, 7, 8 and 12. */
const TIER1 = {
  '/r/src/view.ts': {
    statementMap: { 0: loc(1), 1: loc(3), 2: loc(7), 3: loc(8), 4: loc(12) },
    s: { 0: 1, 1: 4, 2: 0, 3: 0, 4: 0 },
    fnMap: { 0: { decl: loc(2), loc: loc(2, 4) }, 1: { decl: loc(6), loc: loc(6, 9) }, 2: { decl: loc(11), loc: loc(11, 12) } },
    f: { 0: 4, 1: 0, 2: 0 },
    b: { 0: [1, 0] },
  },
  '/r/src/webview/page.ts': {
    statementMap: { 0: loc(1) }, s: { 0: 0 }, fnMap: {}, f: {}, b: {},
  },
  '/r/src/core/pure.ts': {
    statementMap: { 0: loc(1) }, s: { 0: 1 }, fnMap: {}, f: {}, b: {},
  },
};
/** Tier 2: line 8 ran, so `b`'s body ran; line 12 did not; `c` was called by its declaration line. */
const TIER2 = {
  '/r/src/view.ts': {
    statementMap: { 0: loc(7), 1: loc(8), 2: loc(12) }, s: { 0: 0, 1: 3, 2: 0 },
    fnMap: { 0: { decl: loc(11), loc: loc(11, 12) } }, f: { 0: 2 }, b: {},
  },
  '/r/src/webview-only.ts': { statementMap: { 0: loc(1) }, s: { 0: 9 }, fnMap: {}, f: {}, b: {} },
};

/** @covers REQ-TST-003 */
describe('UT-TST-003 — tiers 1 and 2\'s coverage of src/ together', () => {
  it('is tier 1\'s own figure when there is no tier 2 run, with the host\'s code and the webviews\' apart', () => {
    const { all, core, outside, host, webview } = summariseMerged(mergeCoverage(TIER1, []), '/r');
    expect(host.lines).toEqual({ total: 5, covered: 2, pct: 40 });
    expect(webview.lines).toEqual({ total: 1, covered: 0, pct: 0 });
    expect(all.statements).toEqual({ total: 7, covered: 3, pct: 42.86 });
    expect(all.functions).toEqual({ total: 3, covered: 1, pct: 33.33 });
    expect(core.lines).toEqual({ total: 1, covered: 1, pct: 100 });
    expect(outside.lines).toEqual({ total: 6, covered: 2, pct: 33.33 });
  });

  it('adds what tier 2 ran: a statement by its line, a function by its body or its declaration', () => {
    const { all, host } = summariseMerged(mergeCoverage(TIER1, [TIER2]), '/r');
    // Line 8's statement now; 7 and 12 still not (tier 2 ran neither).
    expect(host.statements).toEqual({ total: 5, covered: 3, pct: 60 });
    // `b` by its body (line 8 below its declaration), `c` by tier 2's own function on line 11.
    expect(all.functions).toEqual({ total: 3, covered: 3, pct: 100 });
  });

  it('counts only tier 1\'s files and statements, and branches as tier 1\'s alone', () => {
    const { all } = summariseMerged(mergeCoverage(TIER1, [TIER2, TIER2]), '/r');
    expect(all.statements.total).toBe(7);
    expect(all.branches).toEqual({ total: 2, covered: 1, pct: 50 });
  });

  it('fails the floor of the host\'s code by each measure under it, and holds it at or over', () => {
    expect(HOST_FLOOR).toEqual({ lines: 80, functions: 55 });
    const summary = summariseMerged(mergeCoverage(TIER1, [TIER2]), '/r');
    // host: lines 3/5 = 60 %, functions 3/3 = 100 %.
    expect(belowFloor(summary)).toEqual(['host code outside src/core/: lines 60 % (3/5) is under the floor of 80 %']);
    expect(belowFloor(summary, parseFloor('lines=60'))).toEqual([]);
    // The control: a floor above the measured value fails, and says which measure and by how much.
    expect(belowFloor(summary, parseFloor('lines=60,functions=100.5'))).toEqual(['host code outside src/core/: functions 100 % (3/3) is under the floor of 100.5 %']);
    expect(() => parseFloor('branches=10')).toThrow(/--floor takes lines=<pct>,functions=<pct>/);
    expect(() => parseFloor('lines=')).toThrow(/--floor takes/);
  });

  it('names a tier 2 run\'s bundles of out/ that c8 did not map back to src/ (the production build)', () => {
    // Tier 2 run on the minified bundle `vsce package` leaves, with no source map, keeps `out/extension.js`
    // itself in its coverage, and the host's code measures 11.68 % of its lines.
    expect(unmappedBundles({ ...TIER2, '/r/out/extension.js': TIER2['/r/src/view.ts'], '/r/out/rebase-helper.js': TIER2['/r/src/view.ts'] }, '/r'))
      .toEqual(['/r/out/extension.js', '/r/out/rebase-helper.js']);
    // The control: a mapped run (src/ only, and node_modules, which esbuild's map names) has none.
    expect(unmappedBundles({ ...TIER2, '/r/node_modules/x/main.js': TIER2['/r/src/view.ts'] }, '/r')).toEqual([]);
    // Tier 3's: the installed extension's bundle, when the window ran a build without its source map.
    expect(unmappedBundles({ ...TIER2, '/r/.vscode-test/ui-extensions/x/out/extension.js': {} }, '/r'))
      .toEqual(['/r/.vscode-test/ui-extensions/x/out/extension.js']);
  });

  it('reads tier 3\'s windows beside tier 2\'s labels', () => {
    const dir = mkdtempSync(join(tmpdir(), 'covmerge-'));
    try {
      for (const run of ['coverage-tier2/default1', 'coverage-tier3/main', 'coverage-tier3/.v8']) mkdirSync(join(dir, run), { recursive: true });
      for (const run of ['coverage-tier2/default1', 'coverage-tier3/main']) writeFileSync(join(dir, run, 'coverage-final.json'), '{}');
      expect(tierFiles(dir)).toEqual([join(dir, 'coverage-tier2/default1/coverage-final.json'), join(dir, 'coverage-tier3/main/coverage-final.json')]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('maps a tier 3 window\'s V8 coverage of the installed coverage build back to src/, and nothing else it ran', async () => {
    // The real path, small: tools/build.mjs's coverage options (`coverageBuildMaps`), V8 coverage in the shape
    // NODE_V8_COVERAGE writes (by hand: tier 1 spawns nothing, REQ-TST-001; the runs themselves wrote the real
    // thing), and c8 with the runner's options. Without the slash on `sourceRoot` the
    // files came out as `out../src/…` and matched none of tier 1's.
    const dir = mkdtempSync(join(tmpdir(), 'covt3-'));
    try {
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src', 'page.ts'), 'export function ran(): number {\n  return 1;\n}\nexport function idle(): number {\n  return 2;\n}\n');
      writeFileSync(join(dir, 'src', 'main.ts'), "import { idle, ran } from './page';\nconsole.log(process.argv.length > 99 ? idle() : ran());\n");
      // Built into the checkout's out/, then installed elsewhere as packaging does (extest's `ui-extensions`).
      await build({ entryPoints: [join(dir, 'src', 'main.ts')], outfile: join(dir, 'out', 'extension.js'), bundle: true, platform: 'node',
        format: 'cjs', ...coverageBuildMaps(dir), logLevel: 'silent' });
      const installed = join(dir, '.vscode-test', 'ui-extensions', 'x', 'out', 'extension.js');
      mkdirSync(join(installed, '..'), { recursive: true });
      copyFileSync(join(dir, 'out', 'extension.js'), installed);
      writeFileSync(join(dir, 'other.js'), 'console.log(3);\n');
      const absolute = (map) => ({ ...map, sources: map.sources.map((each) => new URL((map.sourceRoot ?? '') + each, pathToFileURL(installed)).href) });
      // The bundle ran whole but `idle`; the other script ran whole.
      const source = readFileSync(installed, 'utf8');
      const range = (name, count) => {
        const startOffset = source.indexOf(`function ${name}`);
        return { functionName: name, isBlockCoverage: true, ranges: [{ startOffset, endOffset: source.indexOf('}', startOffset) + 1, count }] };
      };
      const whole = (length) => ({ functionName: '', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: length, count: 1 }] });
      const v8 = join(dir, 'v8');
      mkdirSync(v8);
      writeFileSync(join(v8, 'coverage-1-1-0.json'), JSON.stringify({ result: [
        { scriptId: '1', url: pathToFileURL(installed).href, functions: [whole(source.length), range('idle', 0), range('ran', 1)] },
        { scriptId: '2', url: pathToFileURL(join(dir, 'other.js')).href, functions: [whole(16)] },
      ],
      // As node and the extension host write it whenever NODE_V8_COVERAGE is set, and c8 maps through it: each source
      // made absolute as `sourceRoot` + source, as a URL from the script's (which is where a missing slash bites).
      'source-map-cache': { [pathToFileURL(installed).href]: { lineLengths: source.split('\n').map((line) => line.length),
        data: absolute(JSON.parse(Buffer.from(source.slice(source.lastIndexOf('base64,') + 7).trim(), 'base64').toString('utf8'))) } } }));
      const out = join(dir, 'coverage-tier3', 'main');
      await new Report(tier3ReportOptions(v8, out, join(dir, '.vscode-test', 'ui-extensions'))).run();
      const coverage = JSON.parse(readFileSync(join(out, 'coverage-final.json'), 'utf8'));
      expect(Object.keys(coverage).sort()).toEqual([join(dir, 'src', 'main.ts'), join(dir, 'src', 'page.ts')]);
      expect(unmappedBundles(coverage, dir)).toEqual([]);
      const page = coverage[join(dir, 'src', 'page.ts')];
      const called = Object.fromEntries(Object.entries(page.fnMap).map(([id, fn]) => [fn.name, page.f[id]]));
      expect(called).toEqual({ ran: 1, idle: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
