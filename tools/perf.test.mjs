/**
 * The performance properties that are arithmetic rather than measurement — UT-PERF-002 and
 * UT-PERF-010.
 *
 * Both requirements are stated against numbers no test on this tier can reach by running the
 * thing: 250 000 commits painted in a webview, and a heap ceiling in a running extension
 * host. What *is* reachable here is the property underneath each — the size of the window a
 * list builds, and the bound a cache keeps — and those are the halves that regress silently.
 * The measured halves (`IT-PERF-*`, `E2E-PERF-002`) are owed separately and are not what
 * these stand in for.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { visibleWindow, appendPage } from '../src/core/log/virtual.ts';
import { layout } from '../src/core/log/layout.ts';
import { benchmarks, compare, history, WORKLOAD } from './perf-gate.mjs';
import { BoundedCache } from '../src/core/cache/bounded.ts';

const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

/** A 900 px viewport of 22 px rows, which is the log at a routine window height. */
const viewport = { scrollTop: 0, viewportHeight: 900, rowHeight: 22, overscan: 8 };

/** @covers REQ-PERF-003 */
describe('UT-PERF-003 — a fully scrolled Log appends its pages without copying them', () => {
  /**
   * The property, counted rather than timed. The case was a 100 ms wall-clock bound, and
   * timing in tier 1 shares the machine with every other test file: it failed once at 152 ms
   * under a full run and passed alone. What M5 fixed is copying — a spread rewrote every row
   * already held, per page — and a count of the writes into the array sees that exactly: in
   * place is two writes per row appended (the element and the length), whatever the load.
   */
  const writesFor = (append) => {
    let writes = 0;
    const rows = new Proxy([], { set: (target, key, value) => { writes += 1; target[key] = value; return true; } });
    const pages = Array.from({ length: 50 }, (_, p) => Array.from({ length: 500 }, (_, r) => ({ hash: `c${p * 500 + r}` })));
    for (const page of pages) append(rows, page);
    return { writes, rows };
  };

  it('appends 50 pages of 500 rows in place, in order, with two writes per row', () => {
    const { writes, rows } = writesFor((rows, page) => expect(appendPage(rows, page)).toBe(rows));
    expect(rows).toHaveLength(25_000);
    expect(rows[0].hash).toBe('c0');
    expect(rows[24_999].hash).toBe('c24999');
    expect(writes).toBeLessThanOrEqual(2 * 25_000);
  });

  it('counts a copying append far over that bound (the control)', () => {
    // The shape M5 removed: every page rewrites everything already held.
    const { writes } = writesFor((rows, page) => { rows.splice(0, rows.length, ...rows, ...page); });
    expect(writes).toBeGreaterThan(10 * 2 * 25_000);
  }, 120_000); // under load: no time is asserted, only the runner's guard

  it('is what the host model and the webview use, not a spread', () => {
    // A source check: the two appends E found are the ones that run per page.
    // The host's since M6: the flat model's own append, in place too.
    expect(source('log/view.ts')).toMatch(/this\.commits\.append\(page\)/);
    expect(source('webview/main.ts')).toMatch(/appendPage\(rows, known\.rows\)/);
    expect(source('log/view.ts')).not.toMatch(/\[\.\.\.this\.commits, \.\.\.page\]/);
    expect(source('webview/main.ts')).not.toMatch(/\[\.\.\.rows, \.\.\.known\.rows\]/);
  });
});

/** @covers REQ-PERF-002 */
describe('UT-PERF-002 — the window is the viewport, not the history', () => {
  it('builds the same number of rows for 250 000 commits as for 500', () => {
    // The requirement's own acceptance: "DOM node count with 250 000 commits loaded is
    // within 2× that of 500". It is in fact identical, and asserting the equality rather
    // than the ratio is what catches a window that grows *slightly* with the list.
    const small = visibleWindow({ ...viewport, rowCount: 500 });
    const large = visibleWindow({ ...viewport, rowCount: 250_000 });
    expect(large.count).toBe(small.count);
    expect(large.count).toBeLessThanOrEqual(small.count * 2);
    expect(large.count).toBeLessThan(100);
  });

  it('grows with the viewport, which is the half that must scale', () => {
    const one = visibleWindow({ ...viewport, rowCount: 250_000 });
    const two = visibleWindow({ ...viewport, viewportHeight: 1800, rowCount: 250_000 });
    // Twice the viewport, twice the rows, give or take the fixed overscan band.
    expect(two.count - one.count).toBe(Math.ceil(900 / 22));
  });

  it('windows around the scroll position', () => {
    const { first, last, count } = visibleWindow({ ...viewport, scrollTop: 22_000, rowCount: 250_000 });
    expect(first).toBe(1000 - 8);
    expect(last).toBe(first + Math.ceil(900 / 22) + 16);
    expect(count).toBe(last - first + 1);
  });

  it('clamps to the end when the list shrinks under the scroll position', () => {
    // A filter applied while scrolled deep into history. The arithmetic that shipped inline
    // could leave `first` past `last`, and the list then renders nothing at all until the
    // next scroll event moves it.
    const { first, last, count } = visibleWindow({ ...viewport, scrollTop: 500_000, rowCount: 12 });
    expect(first).toBeLessThanOrEqual(last);
    expect(last).toBe(11);
    expect(count).toBeGreaterThan(0);
  });

  it('builds nothing for an empty list', () => {
    expect(visibleWindow({ ...viewport, rowCount: 0 }).count).toBe(0);
    expect(visibleWindow({ ...viewport, rowCount: 0 }).last).toBe(-1);
  });

  it('never asks for a negative row', () => {
    // `scrollTop` is negative during an overscroll bounce on macOS.
    expect(visibleWindow({ ...viewport, scrollTop: -400, rowCount: 500 }).first).toBe(0);
  });

  it('is what the webview actually uses, not a second copy of the same sum', () => {
    // The arithmetic was inline in `render` before this requirement moved it. A pure
    // function nobody calls would pass every test above and change nothing on screen.
    const webview = source('webview/main.ts');
    expect(webview).toMatch(/import \{ visibleWindow[^}]*\} from '..\/core\/log\/virtual'/);
    // One call, in `currentWindow()`, which every reader of the window goes through.
    expect(webview).toMatch(/visibleWindow\(\{\s*scrollTop: scroller\.scrollTop,/);
    expect(webview.match(/visibleWindow\(\{/g)).toHaveLength(1);
    expect(webview).not.toMatch(/Math\.floor\(scroller\.scrollTop \/ ROW_HEIGHT\)/);
  });
});

/** @covers REQ-PERF-010 */
describe('UT-PERF-010 — every cache has a bound, a policy and a clear', () => {
  it('holds no more than its bound', () => {
    const cache = new BoundedCache(3);
    for (let i = 0; i < 50; i++) cache.set(`k${i}`, i);
    expect(cache.size).toBe(3);
    expect([...cache.keys()]).toEqual(['k47', 'k48', 'k49']);
  });

  it('evicts the least recently used, and reading counts as using', () => {
    const cache = new BoundedCache(3);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    expect(cache.get('a')).toBe(1);
    cache.set('d', 4);
    // `b` is gone rather than `a`, because `a` was read after it was written.
    expect(cache.has('b')).toBe(false);
    expect(cache.has('a')).toBe(true);
  });

  it('treats an overwrite as a use', () => {
    const cache = new BoundedCache(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 9);
    cache.set('c', 3);
    expect(cache.get('a')).toBe(9);
    expect(cache.has('b')).toBe(false);
  });

  it('reports a miss as undefined without disturbing the order', () => {
    const cache = new BoundedCache(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('nothing')).toBeUndefined();
    cache.set('c', 3);
    expect([...cache.keys()]).toEqual(['b', 'c']);
  });

  it('empties on clear, which is what a repository change calls', () => {
    const cache = new BoundedCache(4);
    cache.set('a', 1);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get('a')).toBeUndefined();
  });

  it('refuses a bound that is not one', () => {
    // A cache constructed with 0 would evict every entry it was given and silently behave
    // as no cache at all; one constructed with Infinity is the unbounded map the
    // requirement exists to forbid, wearing a bound's clothes.
    for (const bad of [0, -1, 1.5, Number.POSITIVE_INFINITY, Number.NaN]) {
      expect(() => new BoundedCache(bad)).toThrow(/positive integer/);
    }
  });

  it('bounds the blame cache, the one cache whose key space is unbounded', () => {
    // Keyed by document URI and holding one entry per line: a 5 000-line file is 5 000
    // objects, and nothing was evicting them. The other long-lived maps in the extension are
    // keyed by repository root, where the bound is the number of repositories open.
    const blame = source('blame/annotations.ts');
    expect(blame).toMatch(/new BoundedCache<string, Blame>\(BLAME_DOCUMENTS\)/);
    expect(blame).toMatch(/const BLAME_DOCUMENTS = \d+;/);
    // And REQ-PERF-010's last clause, which is a clear on repository change rather than on
    // every state refresh — the same event carries both.
    expect(blame).toMatch(/repositories\.onDidChange\(\(all\) => \{[\s\S]*?this\.active\.clear\(\);/);
  });
});

/** @covers REQ-PERF-009, REQ-PKG-010 */
describe('UT-PKG-010 — one bundle per target, and nothing else in the package', () => {
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  const snapshot = readFileSync(new URL('../tests/vsix-files.snapshot', import.meta.url), 'utf8')
    .trim().split('\n');

  it('bundles each target into a single entry file', () => {
    // Six bundles for four script targets — the extension host, the graph's webview, the
    // History view's webview and the rebase helper — plus a stylesheet for each webview,
    // which esbuild bundles the same way. Each script target runs somewhere else, so "a
    // single entry file per target" is six outputs, not one.
    //
    // Eleven since H5: the merge view's page is a seventh script target (`merge.js`), styled by
    // the graph's stylesheet as before, so it brings no stylesheet of its own.
    //
    // Ten since WP-5.49: the side-by-side two-column comparison is a sixth script target with its
    // own stylesheet (`side-by-side.js`, `side-by-side.css`), CodeMirror bundled into it alone.
    //
    // Eight since WP-5.48: the three-pane comparison is a fifth script target with its own
    // stylesheet (`three-way.js`, `three-way.css`), for the same reason History is.
    //
    // Was four until REQ-HIS-032 made History a webview of its own. Folding it into the
    // graph's bundle would make every History view carry the canvas painter and every graph
    // carry the accordion; what they share is `src/core/**`, which is where shared code goes.
    expect([...build.matchAll(/bundle: true/g)]).toHaveLength(4);
    // Twelve since N7 gave the merge view a stylesheet of its own (`out/merge.css`); fourteen
    // since review mode's page is an eighth script target with its own stylesheet
    // (`out/review.js`, `out/review.css`).
    // Fifteen since the message view (REQ-CMT-084) brought `out/message.css`; its page script is
    // inline, as the rebase editor's is, so it adds no script target.
    // Seventeen since the switch page (REQ-BRN-025): `out/switch-page.js` and `out/switch-page.css`.
    // Nineteen since the Create Worktree page (REQ-BRN-064): `out/worktree-page.js` and `out/worktree-page.css`.
    // Twenty-one since the settings page (REQ-SET-043): `out/settings-page.js` and `out/settings-page.css`.
    // Twenty-three since the Changes page (REQ-CMT-090): `out/changes.js` and `out/changes.css`.
    // Twenty-five since the Branches and Worktrees pages: `out/tree.js` and `out/tree.css`.
    // Twenty-six since the message view's page script is a bundle of its own (`out/message.js`), so
    // its menus are the shared `presentMenu`.
    // Twenty-seven since the rebase editor's page script is a bundle (`out/rebase.js`), for its questions (REQ-NTF-021).
    // Two of the six inherit `bundle: true` by spreading another options object, so the
    // outfiles are counted rather than the flag: it is the outputs the requirement is about.
    expect([...build.matchAll(/outfile: join\(ROOT, 'out', '[^']+'\)/g)]).toHaveLength(27);
    expect(build).toContain("external: ['vscode']");
    expect(snapshot).toEqual(expect.arrayContaining(
      ['out/extension.js', 'out/webview.js', 'out/history.js', 'out/three-way.js', 'out/rebase-helper.js', 'out/review.js']));
  });

  it('leaves no require in a bundle but vscode and Node builtins (the jsonc-parser UMD case)', async () => {
    const { build } = await import('esbuild');
    const { unbundledRequires } = await import('./vsix.mjs');
    const bundle = async (mainFields, minify = false) => (await build({
      stdin: { contents: "export { parse } from 'jsonc-parser';", resolveDir: new URL('..', import.meta.url).pathname },
      bundle: true, platform: 'node', format: 'cjs', write: false, external: ['vscode'], logLevel: 'silent', mainFields, minify,
    })).outputFiles[0].text;
    // The control: the build as 66630a5 made it, which did not activate.
    expect(unbundledRequires(await bundle(['main', 'module']))).toContain('./impl/format');
    expect(unbundledRequires(await bundle(['module', 'main']))).toEqual([]);
    // Minified, as `vsce package` builds it, the require alias is renamed and still caught.
    expect(unbundledRequires(await bundle(['main', 'module'], true))).toContain('./impl/format');
    expect(unbundledRequires(await bundle(['module', 'main'], true))).toEqual([]);
    expect(unbundledRequires('require("vscode"); require("node:fs"); require2("path"); require("lodash")')).toEqual(['lodash']);
    expect(unbundledRequires('p.startsWith("./") || p.startsWith("../x"); n("../lib/a")')).toEqual(['../lib/a']);
  });

  it('packages no source, no dependencies and no test output', () => {
    // The requirement's acceptance verbatim. `CI-PKG-010` asserts the same thing against
    // what `vsce ls` actually emits; this asserts it of the committed baseline, so a
    // careless `--update` is visible in review rather than only in CI.
    for (const file of snapshot) {
      expect(file).not.toMatch(/^src\//);
      expect(file).not.toMatch(/^node_modules\//);
      expect(file).not.toMatch(/^out\/test\//);
      expect(file).not.toMatch(/\.map$/);
    }
  });

  it('ships the bundles rather than a directory of modules', () => {
    // Thirteen since H5, the merge view's page (`merge.js`) a seventh script; fourteen since N7
    // gave it a stylesheet of its own (`merge.css`); sixteen since review mode's page
    // brought `review.js` and `review.css`.
    // Twelve `out/` entries: one per bundle — six scripts and four stylesheets — the bundled
    // code's licences (`THIRD-PARTY-NOTICES.txt`) and the TextMate regex engine
    // (`onig.wasm`), which is WebAssembly and loaded, not bundled. A `.vscodeignore` that stopped excluding
    // the compiled tier-2 suite would put every module in the package and still match every
    // rule above, because none of them counts.
    // Seventeen since `message.css` (REQ-CMT-084); nineteen since the switch page's `switch-page.js` and
    // `switch-page.css` (REQ-BRN-025); twenty-one since the Create Worktree page's (REQ-BRN-064); twenty-three since
    // the settings page's (REQ-SET-043); twenty-five since the Changes page's (REQ-CMT-090); twenty-seven since the
    // Branches and Worktrees pages' `tree.js` and `tree.css`; twenty-eight since the message view's
    // `message.js`; twenty-nine since the rebase editor's `rebase.js`.
    expect(snapshot.filter((file) => file.startsWith('out/'))).toHaveLength(29);
  });
});

/** @covers REQ-CI-006 */
describe('CI-PERF-006 — a regression past the allowance fails the build', () => {
  const baseline = JSON.parse(
    readFileSync(new URL('../tests/perf.baseline.json', import.meta.url), 'utf8'));

  it('passes a measurement inside the allowance and fails one past it', () => {
    expect(compare({ a: 110 }, { a: 100 }, 0.2)).toEqual([]);
    const [problem] = compare({ a: 130 }, { a: 100 }, 0.2);
    expect(problem).toContain('30 % slower');
  });

  it('fails a benchmark the baseline does not name, so a new one cannot watch nothing', () => {
    expect(compare({ a: 100, b: 5 }, { a: 100 }, 0.2))
      .toEqual(['b has no baseline, so nothing gates it']);
  });

  it('fails a baseline entry nothing measured, so a rename cannot lose one', () => {
    expect(compare({}, { a: 100 }, 0.2)[0]).toContain('renamed or deleted');
  });

  it('fails on an artificially slowed graph layout — the requirement\'s own acceptance', () => {
    // Run against the real machinery rather than a hand-made pair of numbers: the gate is
    // `benchmarks` plus `compare`, and proving `compare` alone proves half a gate.
    //
    // **Both numbers here are the fix for a flake, and both were measured.** This read
    // `samples: 3` with a doubled layout, and failed two runs in three: three samples put the
    // ratio anywhere from 1.50 to 2.13 against a 1.2 threshold, and vitest runs suites
    // concurrently — so `fast` could be measured while another suite had the CPU, and the
    // doubled layout then looked within allowance. Nine samples fixed it in isolation and
    // still failed once in a full run. Five times the work is what survives the real thing:
    // across 30 measurements under six-way contention the ratio never fell below **1.83**.
    //
    // The statistic is left alone. `measure` takes a median deliberately — allocation-heavy
    // code has GC in it, and a minimum would report the run that got away with none.
    // `fast` and `slow` were two whole `benchmarks` runs, ~20 s apart, so a
    // load change between them (another agent's gate starting) could make the fivefold layout
    // read as no slower — it failed at load 21 on 16 cores and passed alone. The two are now
    // timed alternately, sample by sample, so both medians see the same load.
    const commits = history(20_000);
    const fast = () => layout(commits);
    const slow = () => { for (let i = 0; i < 5; i++) layout(commits); };
    fast();
    slow();
    const times = { fast: [], slow: [] };
    for (let sample = 0; sample < 9; sample++) {
      for (const [name, run] of [['fast', fast], ['slow', slow]]) {
        const started = performance.now();
        run();
        times[name].push(performance.now() - started);
      }
    }
    const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
    const problems = compare({ graphLayout: median(times.slow) }, { graphLayout: Math.max(median(times.fast), 1e-3) }, 0.2);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('graphLayout');
    expect(problems[0]).toContain('slower');
    // Its own timeout: 54 layouts of 20 000 commits is legitimately heavy, and under
    // Stryker `layout.ts` is the file being instrumented — the default 5 s stopped the mutation
    // gate's initial run, under vitest 3 and 5 alike.
  }, 60_000);

  it('has a committed baseline naming every benchmark, at the stated workload', () => {
    // The timing comparison itself runs in CI (`npm run check:perf`), never here — a
    // wall-clock assertion in the ordinary suite reports the machine. What tier 1 can say
    // is that the baseline exists, is complete, and describes the workload it was taken at.
    expect(Object.keys(baseline.benchmarks)).toEqual(Object.keys(benchmarks({ count: 10, samples: 1 })));
    // Each number says what it measures.
    expect(Object.keys(baseline.workloads)).toEqual(Object.keys(baseline.benchmarks));
    expect(baseline.workload).toBe(WORKLOAD);
    expect(baseline.tolerance).toBe(0.2);
    expect(baseline.measuredOn).toMatch(/node v\d+/);
    // It runs every workload once, small; under a loaded machine 5 s was not enough.
  }, 30_000);

  it('generates a history with lanes that open and close, not a straight line', () => {
    // A linear fixture would measure one lane and miss everything the layout costs.
    const commits = history(200);
    expect(commits).toHaveLength(200);
    expect(commits.filter((commit) => commit.parents.length === 2)).toHaveLength(4);
    expect(commits.at(-1).parents).toEqual([]);
    expect(layout(commits).width).toBeGreaterThan(1);
  });
});
