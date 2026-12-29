/**
 * Which coverage gaps fail the build (REQ-TST-025).
 *
 * Pure, and separate from `traceability.mjs`, which runs on import and so cannot be
 * imported by a test. The scoping rule is the whole of the requirement, so it is the part
 * that most needs a test of its own.
 */

/**
 * Split the uncovered requirements by whether their package is finished.
 *
 * A finished package's requirement with no source claiming to cover it is a regression.
 * The same gap in a package nobody has started is a schedule, and failing on it would
 * mean the build could not be green until the last phase was built — which teaches
 * everyone to ignore the gate.
 */
export function splitUncovered(rows) {
  const uncovered = rows.filter((row) => row.binding && row.tests.length > 0 && !row.covered);
  return {
    done: uncovered.filter((row) => row.packageDone),
    pending: uncovered.filter((row) => !row.packageDone),
  };
}

/**
 * What the baseline lets through, and what it must not.
 *
 * The list is a countdown: an id may leave it, never join it. So two failures, not one —
 * a gap that is not listed, and a listed id that no longer has a gap. The second is what
 * stops the file becoming a place where entries go to be forgotten.
 */
export function baselineProblems(uncoveredDone, baseline) {
  const problems = [];
  for (const row of uncoveredDone) {
    if (baseline.has(row.id)) continue;
    problems.push(
      `REQ-TST-025  ${row.id} is in ${row.package}, which is done, and no source claims to cover it`,
    );
  }
  for (const id of baseline) {
    if (uncoveredDone.some((row) => row.id === id)) continue;
    problems.push(
      `REQ-TST-025  ${id} is covered now, or is no longer in a done package — remove it from tests/uncovered.baseline`,
    );
  }
  return problems;
}

const TEST_ID = /(?:UT|IT|E2E|CI|MV)-[A-Z0-9]+-\d{3}[a-z]?/g;
const REQ_ID = /REQ-[A-Z0-9]+-\d{3}/g;

/**
 * The test blocks in one file: each `describe` statement's IDs, and the requirements its own
 * doc comment claims with `@covers` (the comment directly above it, not the file's).
 *
 * Anchored to a statement at the start of a line, so a describe written inside a string —
 * the docs tool's own fixtures — is not a test block.
 */
export function testBlocks(text, file) {
  const blocks = [];
  const head = /^[ \t]*describe(?:\.\w+)?\(\s*['"`]((?:(?:UT|IT|E2E|CI|MV)-[A-Z0-9]+-\d{3}[a-z]?(?:\s*\/\s*)?)+)/gm;
  for (const match of text.matchAll(head)) {
    const before = text.slice(0, match.index).trimEnd();
    const comment = before.endsWith('*/') ? before.slice(before.lastIndexOf('/**')) : '';
    const covers = [...comment.matchAll(/@covers([^\n]*)/g)].flatMap(([, ids]) => ids.match(REQ_ID) ?? []);
    blocks.push({
      ids: match[1].match(TEST_ID),
      covers,
      where: `${file}:${text.slice(0, match.index).split('\n').length}`,
    });
  }
  return blocks;
}

/**
 * REQ-TST-002's link in the other direction: a test ID must be named by the
 * Tests line of a requirement, and a block's own `@covers` must name one that lists it.
 *
 * Measured before this rule: 92 IDs on no Tests line, nine `@covers` naming requirements that
 * did not list the test, and IDs reused for unrelated blocks — the last caught by the second
 * rule, since an ID borrowed for another requirement is not on that requirement's line.
 *
 * @param blocks from `testBlocks`
 * @param listedUnder test ID → the requirements whose Tests line names it
 */
export function testIdProblems(blocks, listedUnder) {
  const problems = [];
  for (const block of blocks) {
    for (const id of block.ids) {
      const listed = listedUnder.get(id) ?? [];
      if (listed.length === 0) {
        problems.push(`REQ-TST-002  ${id} (${block.where}) is on no requirement's Tests line`);
      } else if (block.covers.length > 0 && !block.covers.some((req) => listed.includes(req))) {
        problems.push(`REQ-TST-002  ${id} (${block.where}) covers ${block.covers.join(', ')}, but is listed under ${listed.join(', ')}`);
      }
    }
  }
  return problems;
}

const CI_ID = /\bCI-[A-Z0-9]+-\d{3}\b/g;
const MV_ID = /\bMV-[A-Z0-9]+-\d{3}\b/;

/**
 * R14, §1.1: a `CI-<AREA>-<NNN>` is verified by a named CI job or `npm run check` step, and the
 * evidence is that step passing. So a CI- ID counts only where a step names it:
 *  - in a workflow, inside one step (its `- name:`/`- run:` line, the lines under it and the
 *    comments just above it) that has a `run:` — a comment elsewhere in the file is not a step;
 *  - or in a file the `check` script runs, reached through its `npm run <script>` chain to
 *    `node <file>` — the step is `npm run check`.
 * Returns CI- ID → where it was found.
 */
export function ciEvidence({ scripts, workflows, read }) {
  const found = new Map();
  const note = (id, where) => found.set(id, [...(found.get(id) ?? []), where]);

  for (const { path, text } of workflows) {
    // One chunk per step: from its `- name:`/`- run:`/`- uses:` line to the next one, with the
    // comment lines directly above it.
    const steps = [];
    let comments = [];
    for (const line of text.split('\n')) {
      if (/^\s*#/.test(line)) { comments.push(line); continue; }
      const start = /^\s*- (?:name|run|uses):\s*(.*)$/.exec(line);
      if (start) steps.push({ name: start[1].trim(), lines: [...comments, line] });
      else if (steps.length) steps[steps.length - 1].lines.push(...comments, line);
      comments = [];
    }
    for (const step of steps) {
      const body = step.lines.join('\n');
      if (!/^\s*-?\s*run:/m.test(body)) continue;
      for (const id of new Set(body.match(CI_ID) ?? [])) note(id, `${path}: ${step.name}`);
    }
  }

  const files = new Set();
  const visit = (name, seen = new Set()) => {
    if (seen.has(name) || scripts[name] === undefined) return;
    seen.add(name);
    for (const [, next] of scripts[name].matchAll(/npm run ([\w:-]+)/g)) visit(next, seen);
    for (const [, file] of scripts[name].matchAll(/\bnode\s+(\S+\.[cm]?js)\b/g)) files.add(file);
  };
  visit('check');
  for (const file of [...files].sort()) {
    const text = read(file);
    if (text === null) continue;
    for (const id of new Set(text.match(CI_ID) ?? [])) note(id, `npm run check: ${file}`);
  }
  return found;
}

/**
 * R14, §1.1: an `MV-<AREA>-<NNN>` is a checklist kept in the repository, with the date it
 * was run and who ran it, a person or an agent. A checklist counts once it says all three: its MV- ID, a
 * `Date: YYYY-MM-DD` line and a `Run by:` line naming someone. A checklist not yet run is not
 * evidence. Returns MV- ID → file.
 */
export function mvEvidence(files) {
  const found = new Map();
  for (const { path, text } of files) {
    const id = MV_ID.exec(text)?.[0];
    // On the same line: `\s` would run on to the next line and read an empty field as filled.
    const dated = /^[ \t]*Date:[ \t]*\d{4}-\d{2}-\d{2}\b/m.test(text);
    const by = /^[ \t]*Run by:[ \t]*\S/m.test(text);
    if (id && dated && by) found.set(id, [...(found.get(id) ?? []), path]);
  }
  return found;
}

/** The IDs on a Tests line that may prove a requirement — every one but the planned. */
export function provingIds(requirement) {
  return requirement.tests.filter((id) => !(requirement.planned ?? []).includes(id));
}
