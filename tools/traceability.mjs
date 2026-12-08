#!/usr/bin/env node
/**
 * Traceability report — REQ-TST-002, with the package column REQ-DEL-001 requires.
 *
 * Usage:
 *   node tools/traceability.mjs                 summary + problems, fails on package gaps
 *   node tools/traceability.mjs --full          also print every requirement row
 *   node tools/traceability.mjs --out FILE      write the full report as markdown
 *   node tools/traceability.mjs --require-tests also fail on missing/absent test ids
 *
 * Two gates, deliberately staged:
 *
 *   Package coverage (REQ-DEL-001) is enforced from this package onward — it depends
 *   only on the specification, which already exists.
 *
 *   Test coverage (REQ-TST-002) is enforced for requirements whose package is **done**
 *   (REQ-TST-025). A phase that has not been built is not a regression, so its
 *   requirements are reported separately and do not fail the run; `--require-tests`
 *   widens the failure to those as well.
 *
 *   That scope is the whole of it. The flag used to be the only enforcement, it appeared
 *   in no script and no workflow, and this file claimed "WP-0.9 turns the flag on in CI"
 *   — which it did not. Stripping the coverage annotation from both tests covering a
 *   requirement moved a printed counter by one and still reported "All gates passed".
 */

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { buildCoverage, PUBLIC_TREE } from './spec.mjs';

// Public mode: the handover notes and their reader are not in the public tree.
const statuses = PUBLIC_TREE ? new Map() : (await import('./delivery.mjs')).packageStatuses();
import { splitUncovered, baselineProblems, testBlocks, testIdProblems, ciEvidence, mvEvidence, provingIds } from './traceability-rules.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.vscode-test', 'coverage', 'mockups']);
const SOURCE = /\.[cm]?[jt]sx?$/;

/**
 * The machine-readable coverage annotation REQ-TST-002 requires. A file claims the
 * requirements it proves with an at-covers tag followed by requirement ids, e.g. the
 * tag then `REQ-AREA-NNN, REQ-AREA-NNN`.
 *
 * An explicit claim, not an incidental mention: scanning for bare test ids instead
 * counted an id named in a comment as an implementation, and reported REQ-DEL-007 as
 * covered when nothing tested it. The tag is spelled out of line above so that this
 * explanation does not itself match the scan — the same trap, one level up.
 */
const COVERS = new RegExp(String.raw`@covers\s+((?:REQ-[A-Z0-9]+-\d{3}[,\s]*)+)`, 'g');

function claimedCoverage(dir = ROOT, found = new Map()) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      claimedCoverage(path, found);
      continue;
    }
    if (!SOURCE.test(name)) continue;
    const text = readFileSync(path, 'utf8');
    for (const [, ids] of text.matchAll(COVERS)) {
      for (const id of ids.match(/REQ-[A-Z0-9]+-\d{3}/g) ?? []) {
        found.set(id, [...(found.get(id) ?? []), relative(ROOT, path)]);
      }
    }
  }
  return found;
}

/** Every `describe` block in the test files, for the test-ID rules. */
function blocksIn(dir = ROOT, found = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) blocksIn(path, found);
    else if (/\.test\.[cm]?[jt]s$/.test(name)) found.push(...testBlocks(readFileSync(path, 'utf8'), relative(ROOT, path)));
  }
  return found;
}

/** The CI- and MV- evidence §1.1 defines — named steps, and dated, signed checklists. */
function evidence() {
  const text = (path) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), 'utf8') : null);
  const listing = (dir) => (existsSync(join(ROOT, dir)) ? readdirSync(join(ROOT, dir)).map((name) => `${dir}/${name}`) : []);
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts ?? {};
  const workflows = listing('.github/workflows').filter((path) => /\.ya?ml$/.test(path)).map((path) => ({ path, text: text(path) }));
  const checklists = listing('docs/checklists').filter((path) => path.endsWith('.md')).map((path) => ({ path, text: text(path) }));
  return new Map([...ciEvidence({ scripts, workflows, read: text }), ...mvEvidence(checklists)]);
}

function report() {
  const { defined, packages, owner, unscheduled, duplicated, undefinedIds } = buildCoverage();
  const claimed = claimedCoverage();
  const proved = evidence();

  // REQ-TST-025: which packages are finished, so enforcement can be scoped to them.
  // Public mode: there are no handover notes, so no package reads as finished there.
  const done = new Set([...statuses].filter(([, status]) => (status ?? '').toLowerCase() === 'done').map(([id]) => id));

  const rows = [...defined.values()]
    .sort((a, b) => (a.area === b.area ? a.num - b.num : a.area.localeCompare(b.area)))
    .map((req) => {
      // A test file's @covers, or a CI-/MV- ID of the Tests line with its evidence.
      // A planned ID is not evidence, whatever a step says.
      const by = [...(claimed.get(req.id) ?? []), ...provingIds(req).flatMap((id) => proved.get(id) ?? [])];
      const pkg = owner.get(req.id) ?? '';
      return {
        ...req,
        package: pkg,
        packageDone: done.has(pkg),
        claimedBy: by,
        covered: by.length > 0,
        untestable: req.binding && req.tests.length === 0,
      };
    });

  return { defined, packages, owner, unscheduled, duplicated, undefinedIds, claimed, rows };
}

/** The Tests line as written: a planned ID keeps its marker. */
const named = (row) => row.tests.map((id) => (row.planned.includes(id) ? `(planned) ${id}` : id)).join(', ');

function markdown(r) {
  const lines = [
    '# Traceability report',
    '',
    `Generated from \`REQUIREMENTS.md\` and \`docs/requirements/\` — ${r.defined.size} requirements, ${r.packages.length} work packages.`,
    '',
    '| Requirement | Level | Package | Tests | Covered by |',
    '|---|---|---|---|---|',
  ];
  for (const row of r.rows) {
    lines.push(
      `| ${row.id} | ${row.level} | ${row.package || '**none**'} | ${
        named(row) || '—'
      } | ${row.claimedBy.join(', ') || 'not yet'} |`,
    );
  }
  return lines.join('\n') + '\n';
}

function main(argv) {
  const full = argv.includes('--full');
  const requireTests = argv.includes('--require-tests');
  const outIdx = argv.indexOf('--out');
  const out = outIdx >= 0 ? argv[outIdx + 1] : null;

  const r = report();
  const problems = [];

  // --- REQ-DEL-001: every requirement in exactly one package -------------------
  for (const id of r.unscheduled) problems.push(`REQ-DEL-001  ${id} is in no work package`);
  for (const [id, pkgs] of r.duplicated) problems.push(`REQ-DEL-001  ${id} is in ${pkgs.length} packages: ${pkgs.join(', ')}`);
  for (const [id, pkgs] of r.undefinedIds) problems.push(`REQ-DEL-001  ${id} is packaged (${pkgs.join(', ')}) but not defined`);

  // --- REQ-DEL-002: a package fits one session ---------------------------------
  for (const p of r.packages) {
    if (p.requirements.length > 20) problems.push(`REQ-DEL-002  ${p.id} carries ${p.requirements.length} requirements (ceiling is 20)`);
    if (p.declared !== p.requirements.length) problems.push(`REQ-DEL-002  ${p.id} declares n=${p.declared} but expands to ${p.requirements.length}`);
    for (const u of p.unparsed) problems.push(`parse        ${p.id} has an unreadable requirement group: "${u}"`);
  }

  const gateFailures = problems.length;

  // --- REQ-TST-002: reported always, enforced only with --require-tests --------
  const untestable = r.rows.filter((x) => x.untestable);
  const uncovered = r.rows.filter((x) => x.binding && x.tests.length > 0 && !x.covered);
  // REQ-TST-025: a finished package's requirement with no `@covers` is a regression; one
  // in a package nobody has started is a schedule.
  const { done: uncoveredDone, pending: uncoveredPending } = splitUncovered(r.rows);

  if (out) {
    writeFileSync(out, markdown(r));
    console.log(`wrote ${out}`);
  }

  if (full) {
    console.log('Requirement     Level      Package   Tests');
    for (const row of r.rows) {
      console.log(
        `${row.id.padEnd(15)} ${row.level.padEnd(10)} ${(row.package || '—').padEnd(9)} ${named(row) || '—'}`,
      );
    }
    console.log('');
  }

  console.log(`requirements       : ${r.defined.size}`);
  console.log(`work packages      : ${r.packages.length}`);
  console.log(`packaged           : ${r.owner.size}/${r.defined.size}`);
  console.log(`binding (MUST/SHOULD): ${r.rows.filter((x) => x.binding).length}`);
  console.log(`requirements claimed : ${r.claimed.size}`);
  console.log(`covered by a live test: ${r.rows.filter((x) => x.covered).length}`);

  if (untestable.length) {
    console.log(`\nREQ-TST-002 — binding requirement naming no test id (${untestable.length}):`);
    for (const x of untestable) console.log(`  ${x.id.padEnd(14)} ${x.package.padEnd(8)} (${x.level}) ${x.title}`);
  }
  console.log(`uncovered, package done: ${uncoveredDone.length}`);
  console.log(`uncovered, not yet built : ${uncoveredPending.length}`);

  if (uncoveredDone.length) {
    console.log(`\nREQ-TST-025 — a finished package's requirement with no @covers (${uncoveredDone.length}):`);
    for (const x of uncoveredDone) console.log(`  ${x.id.padEnd(14)} ${x.package.padEnd(8)} needs ${named(x)}`);
  }
  if (uncoveredPending.length && (full || requireTests)) {
    console.log(`\nREQ-TST-002 — no @covers annotation yet, package not done (${uncoveredPending.length}):`);
    for (const x of uncoveredPending) console.log(`  ${x.id.padEnd(14)} ${x.package.padEnd(8)} needs ${named(x)}`);
  }

  // --- REQ-TST-025: enforced always, for finished packages only ----------------
  //
  // Turning this on found 30 requirements in finished packages with no source claiming
  // to cover them — every one of them naming an integration or CI test that does not
  // exist. Failing on all 30 would leave the tree red, and REQ-DEL-003 does not allow
  // that; claiming coverage that is not there would be worse.
  //
  // So they are baselined: listed by name, dated, and allowed to fail nothing. The list
  // is a countdown, not an exemption — an id may leave it, never join it, and an id that
  // has since gained coverage must be removed or this fails too. The debt is visible and
  // it cannot grow.
  const baselinePath = join(ROOT, 'tests', 'uncovered.baseline');
  const baseline = new Set(
    existsSync(baselinePath)
      ? readFileSync(baselinePath, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)
      : [],
  );

  // Public mode: which packages are done is read from the handover notes, which the public tree has not, so
  // the done-scoped baseline is not checked there.
  if (PUBLIC_TREE) console.log('REQ-TST-025 baseline: skipped, the public tree has no handover notes');
  else problems.push(...baselineProblems(uncoveredDone, baseline));

  // --- REQ-TST-002, the other direction: tests to requirements ----------------
  const listedUnder = new Map();
  for (const row of r.rows) {
    for (const id of row.tests) listedUnder.set(id, [...(listedUnder.get(id) ?? []), row.id]);
  }
  problems.push(...testIdProblems(blocksIn(), listedUnder));
  if (baseline.size) {
    console.log(`baselined as uncovered  : ${baseline.size} (tests/uncovered.baseline — a countdown, not an exemption)`);
  }
  if (requireTests) {
    if (untestable.length) problems.push(`REQ-TST-002  ${untestable.length} binding requirements name no test id`);
    if (uncoveredPending.length) {
      problems.push(`REQ-TST-002  ${uncoveredPending.length} binding requirements in unbuilt packages have no @covers annotation`);
    }
  }

  // Printed here, after every check has had its say. It used to print before the
  // coverage checks ran, so those failures were counted in the total and never named —
  // "1 failure(s)" with nothing above it saying which.
  if (problems.length) {
    console.log('\nFAILURES:');
    for (const p of problems) console.log(`  ${p}`);
  }

  if (problems.length) {
    console.log(
      `\n${problems.length} failure(s)${
        requireTests ? '' : gateFailures === 0 ? ' — package gates passed' : ''
      }.`,
    );
    process.exit(1);
  }

  console.log(`\nAll gates passed${requireTests ? ' (including --require-tests)' : ''}.`);
}

main(process.argv.slice(2));
