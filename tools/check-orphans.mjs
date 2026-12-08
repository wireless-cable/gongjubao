#!/usr/bin/env node
/**
 * Exported code that production never calls.
 *
 * The shape it catches: a function written for a requirement, unit-tested, passing, and called
 * by nothing in `src/` — so the requirement reads as covered while the user cannot reach it. This lists every exported value of `src/` that
 * no other source file names (and its own file names only where it declares it), and fails
 * when one is added.
 *
 * `tests/orphans.baseline` is the list as measured, a countdown like `uncovered.baseline`: an
 * entry may leave it, by being wired in or deleted, and never join it; one that has gained a
 * caller must be removed. `--update` rewrites it, which a review will see.
 *
 * Usage: node tools/check-orphans.mjs [--update]
 */

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(import.meta.url)('typescript');
const BASELINE = join(ROOT, 'tests', 'orphans.baseline');

/** VS Code calls these; nothing in `src/` does, and nothing should. */
const ENTRY_POINTS = new Set(['src/extension.ts']);

/**
 * Methods the platform calls: VS Code's provider interfaces and Lit's element lifecycle. A class
 * that declares one is implementing a contract, not exporting an unused function.
 */
const PLATFORM_CALLBACKS = /^(provide[A-Z]\w*|resolve[A-Z]\w*|getChildren|getTreeItem|getParent|dispose|createRenderRoot|firstUpdated|updated|render|connectedCallback|disconnectedCallback)$/;

/**
 * `file name` for every exported value, and every public method of an exported class, that no
 * code in `files` names.
 *
 * Read with the TypeScript parser rather than a text search: a name in a
 * comment or a string is not a use — a text search passes `containedRefsArgs` because a comment
 * says it has no caller — and a class method is code too, which is how
 * `rootsForBranchOperation`, the whole of REQ-BRN-070, stayed invisible. Exported types and
 * interfaces count too: a type earns its `export` by having an importer; one
 * that only a test imports is a test surface and goes on the baseline with that reason.
 *
 * @param files source path → text, every file of `src/`
 */
export function orphanedExports(files) {
  const uses = new Map();
  const declared = [];
  for (const [file, text] of files) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const names = new Set();
    const declare = (identifier, label) => {
      names.add(identifier);
      if (!ENTRY_POINTS.has(file)) declared.push({ name: identifier.text, entry: `${file} ${label}` });
    };
    for (const statement of source.statements) {
      if (!statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
        declare(statement.name, statement.name.text);
      }
      if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
        declare(statement.name, statement.name.text);
      }
      if (ts.isVariableStatement(statement)) {
        for (const each of statement.declarationList.declarations) {
          if (ts.isIdentifier(each.name)) declare(each.name, each.name.text);
        }
      }
      if (ts.isClassDeclaration(statement) && statement.name) {
        for (const member of statement.members) {
          if (!(ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member))) continue;
          if (!member.name || !ts.isIdentifier(member.name) || PLATFORM_CALLBACKS.test(member.name.text)) continue;
          if (member.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)) continue;
          declare(member.name, `${statement.name.text}.${member.name.text}`);
        }
      }
    }
    const visit = (node) => {
      if (ts.isIdentifier(node) && !names.has(node)) uses.set(node.text, (uses.get(node.text) ?? 0) + 1);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return declared.filter(({ name }) => !uses.has(name)).map(({ entry }) => entry).sort();
}

/** What the baseline lets through, and what it must not: new orphans, and stale entries. */
export function orphanProblems(orphans, baseline) {
  const problems = [];
  for (const entry of orphans) {
    if (!baseline.has(entry)) problems.push(`${entry} is exported and nothing in src/ calls it — wire it in or delete it`);
  }
  for (const entry of baseline) {
    if (!orphans.includes(entry)) problems.push(`${entry} has a caller now, or is gone — remove it from tests/orphans.baseline`);
  }
  return problems;
}

function sources(directory, out = new Map()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) sources(path, out);
    else if (/\.ts$/.test(entry.name)) out.set(relative(ROOT, path), readFileSync(path, 'utf8'));
  }
  return out;
}

function main(argv) {
  // REQ-ARC-045: what only the WSL companion calls is called, not orphaned.
  const orphans = orphanedExports([...sources(join(ROOT, 'src')), ...sources(join(ROOT, 'companion', 'src'))])
    .filter((entry) => !entry.startsWith('companion/'));
  if (argv.includes('--update')) {
    writeFileSync(BASELINE, `${orphans.join('\n')}\n`);
    console.log(`wrote tests/orphans.baseline — ${orphans.length} entries`);
    return;
  }
  const baseline = new Set(existsSync(BASELINE)
    ? readFileSync(BASELINE, 'utf8').split('\n').map((line) => line.split('#')[0].trim()).filter(Boolean)
    : []);
  const problems = orphanProblems(orphans, baseline);
  if (problems.length) {
    console.log('FAILURES:');
    for (const problem of problems) console.log(`  ${problem}`);
    process.exit(1);
  }
  console.log(`orphan check passed — ${orphans.length} exported values and types with no caller in src/, all baselined (a countdown).`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
