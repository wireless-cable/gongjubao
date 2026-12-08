/**
 * Coverage arithmetic and the traceability scoping — UT-TST-025, UT-TST-026.
 *
 * @covers REQ-TST-025, REQ-TST-026
 *
 * Both rules exist because a number or a gate can say something true about a denominator
 * nobody looked at.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  summarise, percent, belowFloor, layerOf, measurementProblems, fileCounts,
  MINIMUM_DOMAIN_FILES, FLOOR,
} from './coverage.mjs';
import { splitUncovered, baselineProblems, testBlocks, testIdProblems, ciEvidence, mvEvidence, provingIds } from './traceability-rules.mjs';
import { parseRequirements } from './spec.mjs';
import { orphanedExports, orphanProblems } from './check-orphans.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const file = (lines, covered, branches = lines, branchesCovered = covered) => ({
  lines: { total: lines, covered },
  branches: { total: branches, covered: branchesCovered },
  functions: { total: lines, covered },
  statements: { total: lines, covered },
});

/** @covers REQ-TST-026 */
describe('UT-TST-026 — coverage is measured over functional code', () => {
  const summary = {
    total: file(999, 0),
    '/repo/src/core/changes/tree.ts': file(100, 100),
    '/repo/src/core/git/redact.ts': file(100, 96),
    '/repo/src/views/changes.ts': file(200, 0),
    '/repo/src/commit/execute.ts': file(200, 0),
  };

  it('splits the domain layer from the adapters', () => {
    expect(layerOf('/repo/src/core/git/redact.ts')).toBe('domain');
    expect(layerOf('/repo/src/views/changes.ts')).toBe('adapter');
    // Windows paths are the same file.
    expect(layerOf('C:\\repo\\src\\core\\git\\redact.ts')).toBe('domain');
  });

  it('reports the product figure, not only the layer the floor applies to', () => {
    const totals = summarise(summary);
    expect(percent(totals.domain.lines)).toBe(98);
    expect(percent(totals.adapter.lines)).toBe(0);
    // The number this replaces: 98% over a denominator excluding half the extension.
    expect(percent(totals.product.lines)).toBeCloseTo(32.67, 2);
  });

  it('ignores istanbul\'s own total row rather than double-counting it', () => {
    const totals = summarise(summary);
    expect(totals.product.lines.total).toBe(600);
  });

  it('holds the floor against the domain layer', () => {
    expect(belowFloor(summarise(summary))).toEqual([]);
    const poor = summarise({ '/repo/src/core/a.ts': file(100, 50) });
    expect(belowFloor(poor).map((f) => f.metric)).toContain('lines');
    expect(belowFloor(poor)[0].minimum).toBe(FLOOR.lines);
  });

  it('does not fail an adapter for being uncovered by a tier that cannot reach it', () => {
    // Every adapter at zero, and the floor is still met: it is the domain layer's floor.
    expect(belowFloor(summarise(summary))).toEqual([]);
  });

  it('calls an empty denominator 100, not NaN', () => {
    // Right for display, wrong for a gate — which is what `measurementProblems` below is
    // for. Kept as its own case so the two answers cannot be confused for each other.
    expect(percent({ covered: 0, total: 0 })).toBe(100);
  });
});

/**
 * @covers REQ-TST-026
 *
 * A gate that cannot fail on the one input it exists to catch. Measured without this
 * test: with every
 * `src/core/**` row filtered out of `coverage/coverage-summary.json`,
 * `node tools/check-coverage.mjs` printed
 *
 *     domain   lines 100.00%  branches 100.00%  (0/0 lines)
 *     coverage floor met — domain layer at or above 90% lines, 85% branches.
 *
 * and exited **0**. Deleting the layer the floor applies to satisfied the floor.
 */
describe('UT-TST-026 — an empty denominator is a broken measurement, not full coverage', () => {
  const domainFiles = (count, entry = file(100, 100)) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`/repo/src/core/m${index}.ts`, entry]),
    );

  it('passes a summary that really did measure the domain layer', () => {
    const summary = domainFiles(MINIMUM_DOMAIN_FILES);
    expect(measurementProblems(summarise(summary), fileCounts(summary).domain)).toEqual([]);
  });

  it('fails when the domain layer contributed no lines at all', () => {
    // The exact input that produced the false green: adapters only.
    const summary = { total: file(999, 0), '/repo/src/views/changes.ts': file(200, 0) };
    const totals = summarise(summary);
    // The control that makes this test mean something: the old gate said this was fine.
    expect(percent(totals.domain.lines)).toBe(100);
    expect(belowFloor(totals)).toEqual([]);
    // And the new one does not.
    const problems = measurementProblems(totals, fileCounts(summary).domain);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(' ')).toContain('no lines at all');
  });

  it('fails when the summary carries a fraction of the domain layer', () => {
    // A narrowed `include` that still matches something is the quieter version of the
    // same accident, and percentages alone cannot show it.
    const summary = domainFiles(MINIMUM_DOMAIN_FILES - 1);
    const problems = measurementProblems(summarise(summary), fileCounts(summary).domain);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`below the ${MINIMUM_DOMAIN_FILES}`);
  });

  it('counts files by layer, ignoring istanbul\'s total row', () => {
    expect(fileCounts({
      total: file(9, 9),
      '/repo/src/core/a.ts': file(1, 1),
      '/repo/src/core/b.ts': file(1, 1),
      '/repo/src/log/view.ts': file(1, 1),
    })).toEqual({ domain: 2, adapter: 1 });
  });

  it('holds against this repository\'s own summary, when one has been written', () => {
    // The control for the control: the thresholds above are only meaningful if the real
    // summary clears them. Skipped rather than failed when `npm test` has not run, since
    // the file is a build product.
    const path = join(ROOT, 'coverage', 'coverage-summary.json');
    if (!existsSync(path)) return;
    const summary = JSON.parse(readFileSync(path, 'utf8'));
    expect(measurementProblems(summarise(summary), fileCounts(summary).domain)).toEqual([]);
    expect(fileCounts(summary).domain).toBeGreaterThanOrEqual(MINIMUM_DOMAIN_FILES);
  });
});

/** @covers REQ-TST-025 */
describe('UT-TST-025 — the traceability gate fails, scoped to finished packages', () => {
  const row = (id, { done, covered, tests = ['IT-X-001'] }) => ({
    id, package: 'WP-x', packageDone: done, covered, tests, binding: true,
  });

  it('counts a finished package\'s gap and not an unbuilt one\'s', () => {
    const split = splitUncovered([
      row('REQ-A-001', { done: true, covered: false }),
      row('REQ-B-001', { done: false, covered: false }),
      row('REQ-C-001', { done: true, covered: true }),
    ]);
    expect(split.done.map((r) => r.id)).toEqual(['REQ-A-001']);
    expect(split.pending.map((r) => r.id)).toEqual(['REQ-B-001']);
  });

  it('ignores a requirement that names no test — that is REQ-TST-002\'s complaint', () => {
    const split = splitUncovered([row('REQ-A-001', { done: true, covered: false, tests: [] })]);
    expect(split.done).toEqual([]);
  });

  it('fails on a gap the baseline does not list', () => {
    const problems = baselineProblems([row('REQ-A-001', { done: true, covered: false })], new Set());
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('no source claims to cover it');
  });

  it('lets a baselined gap through, so the debt is visible rather than red', () => {
    const listed = new Set(['REQ-A-001']);
    expect(baselineProblems([row('REQ-A-001', { done: true, covered: false })], listed)).toEqual([]);
  });

  it('fails on a baseline entry that no longer has a gap, so the list can only shrink', () => {
    // Without this the file becomes a place entries go to be forgotten.
    const problems = baselineProblems([], new Set(['REQ-A-001']));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('remove it from tests/uncovered.baseline');
  });
});

/** @covers REQ-TST-002 */
/** @covers REQ-TST-002 */
describe('UT-TST-002 — a planned test ID is listed under its requirement, never read as proof', () => {
  const spec = [
    '> **REQ-AAA-001 (MUST)** — something',
    '> **Requirement:** It MUST.',
    '> **Tests:** `UT-AAA-001`, (planned) `IT-AAA-001`, (planned)  `CI-AAA-001`',
    '',
  ].join('\n');

  it('keeps every named ID, and which of them are planned', () => {
    const requirement = parseRequirements(spec).get('REQ-AAA-001');
    expect(requirement.tests).toEqual(['UT-AAA-001', 'IT-AAA-001', 'CI-AAA-001']);
    expect(requirement.planned).toEqual(['IT-AAA-001', 'CI-AAA-001']);
    // Only the unplanned one may prove it: a step naming CI-AAA-001 is not evidence yet.
    expect(provingIds(requirement)).toEqual(['UT-AAA-001']);
  });

  it('marks nothing planned on a line with no marker — the control', () => {
    const requirement = parseRequirements(spec.replaceAll('(planned) ', '').replaceAll('(planned)  ', '')).get('REQ-AAA-001');
    expect(requirement.planned).toEqual([]);
  });

  it('reads a second ID for the same requirement, a letter after the number, as the test blocks and the docs do', () => {
    const requirement = parseRequirements(spec.replace('`UT-AAA-001`', '`UT-AAA-001`, `UT-AAA-001b`')).get('REQ-AAA-001');
    expect(requirement.tests).toContain('UT-AAA-001b');
  });
});

/** @covers REQ-TST-002 */
describe('UT-TST-002 — CI- and MV- evidence counts only as §1.1 defines it', () => {
  const scripts = {
    check: 'npm run typecheck && npm run check:coverage',
    typecheck: 'tsc --noEmit',
    'check:coverage': 'node tools/check-coverage.mjs',
    'check:other': 'node tools/stray.mjs',
  };
  const files = {
    'tools/check-coverage.mjs': '// this step is CI-TST-003',
    'tools/stray.mjs': '// claims CI-FOO-999, but no check step runs this file',
  };
  const read = (path) => files[path] ?? null;
  const workflow = [
    'jobs:',
    '  gates:',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      # CI-TST-022: the break threshold fails this step.',
    '      - name: Mutation testing',
    '        run: npm run check:mutation',
    '      # CI-BAR-001 is mentioned above a step that runs nothing',
    '      - uses: actions/cache@v4',
  ].join('\n');

  it('finds a CI- ID in a step the check chain runs and in a workflow step that runs something', () => {
    const found = ciEvidence({ scripts, workflows: [{ path: 'ci.yml', text: workflow }], read });
    expect(found.get('CI-TST-003')).toEqual(['npm run check: tools/check-coverage.mjs']);
    expect(found.get('CI-TST-022')).toEqual(['ci.yml: Mutation testing']);
  });

  it('does not count an ID in a file no check step runs, or above a step with no run — the control', () => {
    const found = ciEvidence({ scripts, workflows: [{ path: 'ci.yml', text: workflow }], read });
    expect(found.has('CI-FOO-999')).toBe(false);
    expect(found.has('CI-BAR-001')).toBe(false);
  });

  it('counts a manual checklist only once it is dated and says who ran it', () => {
    const steps = '# MV-ARC-043 — Dev Container\n\n1. Open the repository in a Dev Container.\n';
    expect(mvEvidence([{ path: 'a.md', text: steps }]).size).toBe(0);
    expect(mvEvidence([{ path: 'a.md', text: `${steps}Date: 2026-10-11\n` }]).size).toBe(0);
    // The blank form, as the checklist ships: empty fields followed by other lines are not filled.
    expect(mvEvidence([{ path: 'a.md', text: `${steps}Date:\nRun by:\nVS Code version:\n` }]).size).toBe(0);
    expect(mvEvidence([{ path: 'a.md', text: `${steps}Date: 2026-10-11\nRun by:\nVS Code version:\n` }]).size).toBe(0);
    expect(mvEvidence([{ path: 'a.md', text: `${steps}Date: 2026-10-11\nRun by: a tester\n` }]).get('MV-ARC-043')).toEqual(['a.md']);
  });
});

describe('UT-TST-002 — a test ID is on its requirement\'s Tests line, and its @covers agrees', () => {
  // The word is assembled so the docs tool, which reads titles anywhere in a file, does not
  // take these fixtures for tests of this repository.
  const d = ['descr', 'ibe'].join('');
  const file = [
    '/** @covers REQ-A-001 */',
    `${d}('UT-A-001 — listed where it claims', () => {});`,
    `${d}('UT-A-002 / UT-A-003 — a title naming two', () => {});`,
    '/** @covers REQ-B-001 */',
    `${d}('UT-A-004 — borrowed for another requirement', () => {});`,
    `  expect(ids("${d}('UT-A-005 — a fixture in a string', () => {})")).toEqual([]);`,
  ].join('\n');
  const blocks = testBlocks(file, 'f.test.mjs');

  it('reads statements, every ID of a title, and the comment directly above', () => {
    expect(blocks.map((block) => block.ids)).toEqual([['UT-A-001'], ['UT-A-002', 'UT-A-003'], ['UT-A-004']]);
    expect(blocks.map((block) => block.covers)).toEqual([['REQ-A-001'], [], ['REQ-B-001']]);
    expect(blocks[2].where).toBe('f.test.mjs:5');
  });

  it('fails an ID no Tests line names, and a claim the claimed requirement does not list', () => {
    const listed = new Map([['UT-A-001', ['REQ-A-001']], ['UT-A-002', ['REQ-A-002']], ['UT-A-004', ['REQ-A-004']]]);
    const problems = testIdProblems(blocks, listed);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/UT-A-003 .* is on no requirement's Tests line/);
    expect(problems[1]).toMatch(/UT-A-004 .* covers REQ-B-001, but is listed under REQ-A-004/);
  });
});

/** @covers REQ-TST-002 */
describe('UT-TST-002 — exported code nothing in src/ calls is counted, and the count only falls', () => {
  const files = new Map([
    ['src/a.ts', 'export function used() {}\nexport const lonely = 1;\nexport function selfCalled() {}\nconst x = selfCalled();'],
    ['src/b.ts', "import { used } from './a';\nused();\nexport type OnlyAType = string;"],
    ['src/extension.ts', 'export function deactivate() {}'],
  ]);

  it('finds a value or type no other file names, and not a self-use or an entry point', () => {
    expect(orphanedExports(files)).toEqual(['src/a.ts lonely', 'src/b.ts OnlyAType']);
  });

  it('does not count a name in a comment or a string, and reads class methods too', () => {
    // Both holes were real: `containedRefsArgs` passed because a comment named it, and
    // `rootsForBranchOperation`, a class method, was never looked at.
    const more = new Map([
      ['src/c.ts', 'export function commented() {}\nexport class Tool {\n  used() {}\n  unused() {}\n  provideThing() {}\n}'],
      ['src/d.ts', "// commented() has no caller\nconst s = 'commented';\nnew Tool().used();"],
    ]);
    expect(orphanedExports(more)).toEqual(['src/c.ts Tool.unused', 'src/c.ts commented']);
  });

  it('fails a new one and a stale baseline entry, and passes the list as it stands', () => {
    expect(orphanProblems(['src/a.ts lonely'], new Set(['src/a.ts lonely']))).toEqual([]);
    expect(orphanProblems(['src/a.ts lonely'], new Set())).toHaveLength(1);
    expect(orphanProblems([], new Set(['src/a.ts lonely']))[0]).toMatch(/remove it from tests\/orphans\.baseline/);
  });

  it('counts an exported type or interface that no other file names', () => {
    // A type earns its `export` by having an importer; an exported interface nobody imports is
    // dead surface like an exported function nobody calls. The one that is used is not listed.
    const files = new Map([
      ['src/a.ts', 'export interface Lonely { x: number }\nexport type Used = string;\nexport const value = 1;\n'],
      ['src/b.ts', "import type { Used } from './a';\nimport { value } from './a';\nexport const v: Used = String(value);\n"],
      ['src/extension.ts', "import { v } from './b';\nconsole.log(v);\n"],
    ]);
    const orphans = orphanedExports(files);
    expect(orphans).toContain('src/a.ts Lonely');
    expect(orphans).not.toContain('src/a.ts Used');
    expect(orphans).not.toContain('src/a.ts value');
  });
});
