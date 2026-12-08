/**
 * Parser for `REQUIREMENTS.md` and the sections moved out of it (`SPEC_PARTS`).
 *
 * The specification is the single source of truth for what gets built (REQ-DEL-001),
 * so the delivery tooling reads it directly rather than keeping a second copy of the
 * requirement list that could drift out of step with it.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));

export const SPEC_PATH = join(HERE, '..', 'REQUIREMENTS.md');
/**
 * Public mode: the public export writes this marker. That tree has no handover notes
 * (`tools/delivery.mjs`) and no agent tools, so the checks that read them skip.
 */
export const PUBLIC_MARKER = '.public-tree';
export const PUBLIC_TREE = existsSync(join(HERE, '..', PUBLIC_MARKER));
/**
 * Sections moved out of `REQUIREMENTS.md` whole, each still numbered as it was
 * (§29 *Usability requirements*). The specification is the main file followed by these.
 */
export const SPEC_PARTS = ['docs/requirements/field-batches.md'].map((part) => join(HERE, '..', part));

/**
 * `REQ-XXX-000` is the illustrative template in §1.1, not a requirement.
 * REQ-DEL-001 excludes it from the coverage check by name.
 */
export const TEMPLATE_ID = 'REQ-XXX-000';

/** Levels that carry a delivery obligation, in the sense REQ-TST-002 uses. */
const BINDING = new Set(['MUST', 'MUST NOT', 'SHOULD', 'SHOULD NOT']);

/**
 * Split one markdown table row into cells.
 *
 * A cell may contain an escaped pipe — the setting catalogue writes enum types as
 * `a` \| `b` \| `c` — so a plain split on "|" tears those cells apart.
 */
export function splitRow(line) {
  const ESC = '\u0000';
  return line
    .replace(/\\\|/g, ESC)
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.replace(new RegExp(ESC, 'g'), '|').trim());
}

/** One file when a path is given; otherwise the whole specification, main file then its parts. */
export function readSpec(path) {
  if (path !== undefined) return readFileSync(path, 'utf8');
  return [SPEC_PATH, ...SPEC_PARTS].map((file) => readFileSync(file, 'utf8')).join('\n');
}

/**
 * Every requirement defined in the specification.
 *
 * A requirement block opens with `> **REQ-AREA-NNN (LEVEL)** — Title` and carries
 * `> **Tests:**` among its fields.
 *
 * Termination is not "the next blank line". Several requirements embed a table or a list,
 * which sits *unquoted* at column 0 with blank lines either side, and the quoted fields
 * resume after it — REQ-TST-020's runner configurations and REQ-TST-042's fixture
 * catalogue are both this shape. Ending at the first blank line truncates those blocks
 * before their `Tests:` line and reports them as naming no test, which is how eight
 * requirements were wrongly flagged as violating REQ-TST-002. A block therefore ends at
 * a blank line only once its `Tests:` line has been seen, and otherwise at the next
 * requirement header or section heading.
 *
 * @returns {Map<string, {id, area, num, level, title, tests: string[], planned: string[], binding: boolean, body: string}>}
 */
export function parseRequirements(text = readSpec()) {
  const out = new Map();
  const lines = text.split('\n');
  let current = null;

  for (const line of lines) {
    const header = line.match(
      /^> \*\*(REQ-([A-Z0-9]+)-(\d{3})) \((MUST NOT|MUST|SHOULD NOT|SHOULD|MAY)\)\*\*\s*—\s*(.*)$/,
    );
    if (header) {
      const [, id, area, num, level, title] = header;
      current = {
        id,
        area,
        num: Number(num),
        level,
        title: title.trim(),
        tests: [],
        planned: [],
        binding: BINDING.has(level),
        body: '',
        sawTests: false,
      };
      // A duplicated id would silently overwrite; surface it instead.
      if (out.has(id)) current.duplicate = true;
      out.set(id, current);
      continue;
    }

    if (!current) continue;

    // A markdown heading always ends the block.
    if (/^#{1,6}\s/.test(line)) {
      current = null;
      continue;
    }

    if (line.trim() === '') {
      // Only a blank line *after* the fields are complete ends the block; an earlier one
      // is the gap around an embedded table or list.
      if (current.tests.length > 0 || current.sawTests) current = null;
      continue;
    }

    current.body += line.replace(/^> ?/, '') + '\n';

    const tests = line.match(/^> \*\*Tests:\*\*\s*(.*)$/);
    if (tests) {
      current.sawTests = true;
      // `(planned) \`IT-X\`` names a test that does not exist yet (§1.1). Kept apart, so a
      // planned ID is listed under its requirement but never read as proof of it.
      const named = [...tests[1].matchAll(/(\(planned\)\s*)?`([A-Z0-9]+-[A-Z0-9]+-\d{3}[a-z]?)`/g)];
      current.tests = named.map((m) => m[2]);
      current.planned = named.filter((m) => m[1]).map((m) => m[2]);
    }
  }

  out.delete(TEMPLATE_ID);
  return out;
}

/**
 * Expand one cell of the package table's requirement column.
 *
 * Accepts `AREA-NNN` and `AREA-NNN…NNN`. A range names the defined requirements whose
 * number falls inside it, so a gap in the numbering does not invent a requirement.
 */
export function expandRequirementSpec(cell, defined) {
  const ids = [];
  const unparsed = [];

  for (const raw of cell.split(',')) {
    const group = raw.trim();
    if (!group) continue;

    const range = group.match(/^([A-Z0-9]+)-(\d{3})…(\d{3})$/);
    if (range) {
      const [, area, lo, hi] = range;
      for (const req of defined.values()) {
        if (req.area === area && req.num >= Number(lo) && req.num <= Number(hi)) ids.push(req.id);
      }
      continue;
    }

    const single = group.match(/^([A-Z0-9]+)-(\d{3})$/);
    if (single) {
      ids.push(`REQ-${group}`);
      continue;
    }

    unparsed.push(group);
  }

  return { ids, unparsed };
}

/**
 * The work packages of §28.2, in table order, each tagged with the phase it sits under.
 *
 * @returns {Array<{id, phase, phaseName, release: string|null, scope, cell, declared: number,
 *                  requirements: string[], unparsed: string[]}>}
 */
export function parsePackages(text = readSpec()) {
  const start = text.indexOf('### 28.2 Work packages');
  const end = text.indexOf('### 28.3 Handover note format');
  if (start < 0 || end < 0) throw new Error('§28.2 work-package table not found in the specification');

  const defined = parseRequirements(text);
  const packages = [];
  let phase = null;
  let phaseName = null;
  let release = null;

  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('|')) continue;

    // Phase banner row: | **P0 — Foundation** | | | |   (optionally "→ **v0.1**")
    const banner = line.match(/^\|\s*\*\*(P\d)\s*—\s*([^*]+)\*\*\s*(?:→\s*\*\*(v[\d.]+)\*\*)?\s*\|/);
    if (banner) {
      phase = banner[1];
      phaseName = banner[2].trim();
      release = banner[3] ?? null;
      continue;
    }

    const cells = splitRow(line);
    const id = cells[0]?.match(/^`(WP-[\d.]+)`$/)?.[1];
    if (!id) continue;

    const { ids, unparsed } = expandRequirementSpec(cells[2] ?? '', defined);
    packages.push({
      id,
      phase,
      phaseName,
      release,
      scope: cells[1] ?? '',
      cell: cells[2] ?? '',
      declared: Number(cells[3]),
      requirements: ids,
      unparsed,
    });
  }

  return packages;
}

/**
 * Which package owns each requirement, plus anything the assignment got wrong.
 * REQ-DEL-001 requires exactly one package per requirement.
 */
export function buildCoverage(text = readSpec()) {
  const defined = parseRequirements(text);
  const packages = parsePackages(text);

  const owner = new Map();
  const duplicated = new Map();
  const undefinedIds = new Map();

  for (const pkg of packages) {
    for (const id of pkg.requirements) {
      if (!defined.has(id)) {
        undefinedIds.set(id, [...(undefinedIds.get(id) ?? []), pkg.id]);
        continue;
      }
      if (owner.has(id)) {
        duplicated.set(id, [...(duplicated.get(id) ?? [owner.get(id)]), pkg.id]);
        continue;
      }
      owner.set(id, pkg.id);
    }
  }

  const unscheduled = [...defined.keys()].filter((id) => !owner.has(id)).sort();

  return { defined, packages, owner, unscheduled, duplicated, undefinedIds };
}

/**
 * The setting catalogue of §19.2 — key, type, default, as the specification states them.
 *
 * Parsed rather than transcribed so the manifest can be checked against the document
 * instead of against a second hand-written copy of it.
 */
export function parseSettingCatalogue(text = readSpec()) {
  const start = text.indexOf('### 19.2 The setting catalogue');
  const end = text.indexOf('> **REQ-SET-010', start);
  if (start < 0 || end < 0) throw new Error('§19.2 setting catalogue not found in the specification');

  const rows = [];
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = splitRow(line);
    if (cells.length < 3) continue;
    if (/^-+$/.test(cells[0]) || cells[0] === 'Setting') continue;

    // "`externalTools.diff` / `.merge`" declares two settings from one row.
    const keys = [...cells[0].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    if (!keys.length) continue;
    const base = keys[0];
    const names = keys.map((k) => (k.startsWith('.') ? base.split('.')[0] + k : k));

    const type = cells[1].replace(/`/g, '').trim();
    const rawDefault = cells[2].replace(/`/g, '').trim();
    for (const name of names) rows.push({ key: name, type, rawDefault });
  }
  return rows;
}

/**
 * The fixture catalogue of §23.5 (REQ-TST-042).
 *
 * A row may declare several fixtures with a shared stem, as the setting catalogue does:
 * `inprogress.merge` / `.rebase` / `.cherrypick` / `.revert`.
 */
export function parseFixtureCatalogue(text = readSpec()) {
  const start = text.indexOf('> **REQ-TST-042');
  const end = text.indexOf('> **REQ-TST-043', start);
  if (start < 0 || end < 0) throw new Error('REQ-TST-042 fixture catalogue not found');

  const names = [];
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = splitRow(line);
    if (cells.length < 2 || /^-+$/.test(cells[0]) || cells[0] === 'Fixture') continue;

    const quoted = [...cells[0].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    if (!quoted.length) continue;
    const stem = quoted[0].split('.')[0];
    for (const name of quoted) names.push(name.startsWith('.') ? `${stem}${name}` : name);
  }
  return names;
}

/**
 * The reference repositories of §22, as sizes rather than names.
 *
 * The budgets in REQ-PERF-001…008 are stated *against these repositories*, so the numbers in
 * this table are part of those requirements and not a property of the test harness. Parsed
 * from the document for the same reason the fixture catalogue is: a fixture built at a
 * fraction of its stated size passes every test written against it, and this project has
 * already shipped exactly that — 1 000 commits standing in for 20 000, and 10 000 for
 * 250 000, with nothing anywhere saying so.
 *
 * @returns {Record<string, {commits: number, refs: number, files: number}>} keyed
 *   `perf.small` / `perf.medium` / `perf.large`, the names the fixture catalogue uses.
 */
export function parseReferenceRepositories(text = readSpec()) {
  const start = text.indexOf('**Reference repositories:**');
  const end = text.indexOf('> **REQ-PERF-001', start);
  if (start < 0 || end < 0) throw new Error('the reference-repository table was not found');

  const sizes = {};
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = splitRow(line);
    const name = cells[0]?.match(/^`([^`]+)`$/)?.[1];
    if (!name) continue;
    // "250 000" is written with a space, which is the document being readable rather than
    // machine-friendly. Anything but a digit goes.
    const number = (cell) => Number(String(cell).replace(/\D/g, ''));
    sizes[`perf.${name}`] = {
      commits: number(cells[1]),
      refs: number(cells[2]),
      files: number(cells[3]),
    };
  }
  return sizes;
}

/**
 * Any markdown table between two markers, as arrays of cells.
 *
 * Several requirements carry their real content in a table — the runner labels, the
 * setting catalogue, the fixture list — and checking the implementation against the
 * document beats checking it against a second copy someone typed out.
 */
export function parseSpecTable(startMarker, endMarker, text = readSpec()) {
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker, start + startMarker.length);
  if (start < 0 || end < 0) throw new Error(`table between "${startMarker}" and "${endMarker}" not found`);

  // A markdown table is a header row, a separator row, then the data. Identifying the
  // header structurally beats guessing from its content: REQ-DIF-010's first column is
  // prose, so a heuristic looking for backticks read the whole table as headers and
  // returned nothing.
  const rows = [];
  let seenSeparator = false;
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = splitRow(line);
    if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) {
      seenSeparator = true;
      continue;
    }
    if (!seenSeparator) continue; // the header
    if (cells.length < 2) continue;
    rows.push(cells.map((cell) => cell.replace(/^`|`$/g, '')));
  }
  return rows;
}
