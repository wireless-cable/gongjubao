#!/usr/bin/env node
/**
 * The code map for agents: which file holds which export.
 *
 * Generated from the TypeScript parser, never written by hand, like REFERENCE.md: `docs/map/INDEX.md`
 * has one line per directory of `src/`, and `docs/map/<dir>.md` one section per file — the file's
 * header sentence, its exported functions, classes, values and types with their signatures and first
 * doc line, the settings keys it reads and the requirement IDs it names. An agent reads the index,
 * then one directory file, instead of a graph query or a grep per question.
 *
 *   node tools/map.mjs           rebuild docs/map/
 *   node tools/map.mjs --check   fail when docs/map/ is not what src/ generates (REQ-TST-060)
 */

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, basename } from 'node:path';
import { refuseUnknown } from './cli-args.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ts = createRequire(import.meta.url)('typescript');

const SETTING_READ = /\bread<[^>]*>\(\s*'([a-zA-Z0-9.]+)'|\bgetConfiguration\(\s*'([a-zA-Z0-9.]+)'/g;
const REQ_ID = /\bREQ-[A-Z0-9]+-\d{3}\b/g;

/** First sentence of the file's first `/** … *\/` block — the header, or the first documented symbol's. */
function headerSentence(text) {
  const match = /\/\*\*([\s\S]*?)\*\//.exec(text);
  if (!match) return '';
  const body = match[1].split('\n').map((line) => line.replace(/^\s*\*\s?/, '').trim()).filter(Boolean).join(' ');
  const end = body.search(/[.!?](\s|$)/);
  return (end === -1 ? body : body.slice(0, end + 1)).slice(0, 240);
}

/** First line of the JSDoc attached to a node, if any. */
function docLine(node, source) {
  const ranges = ts.getLeadingCommentRanges(source.getFullText(), node.getFullStart()) ?? [];
  const block = ranges.filter((r) => r.kind === ts.SyntaxKind.MultiLineCommentTrivia).pop();
  if (!block) return '';
  const raw = source.getFullText().slice(block.pos, block.end);
  if (!raw.startsWith('/**')) return '';
  return headerSentence(raw);
}

function signature(node, source) {
  if (ts.isFunctionDeclaration(node)) {
    const params = node.parameters.map((p) => p.getText(source).replace(/\s+/g, ' ')).join(', ');
    const ret = node.type ? `: ${node.type.getText(source).replace(/\s+/g, ' ')}` : '';
    return `${node.name.text}(${params})${ret}`;
  }
  return '';
}

/** One file's entry: header, exports, settings, requirement IDs. */
export function describeFile(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const exports = [];
  for (const statement of source.statements) {
    const exported = statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    const doc = docLine(statement, source);
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      exports.push({ kind: 'function', name: statement.name.text, text: signature(statement, source), doc });
    } else if (ts.isClassDeclaration(statement) && statement.name) {
      const methods = statement.members
        .filter((m) => (ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m)) && m.name && ts.isIdentifier(m.name))
        .filter((m) => !m.modifiers?.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword))
        .map((m) => m.name.text);
      exports.push({ kind: 'class', name: statement.name.text, text: `class ${statement.name.text}${methods.length ? ` { ${methods.join(', ')} }` : ''}`, doc });
    } else if (ts.isVariableStatement(statement)) {
      for (const each of statement.declarationList.declarations) {
        if (!ts.isIdentifier(each.name)) continue;
        const type = each.type ? `: ${each.type.getText(source).replace(/\s+/g, ' ')}` : '';
        exports.push({ kind: 'value', name: each.name.text, text: `${each.name.text}${type}`, doc });
      }
    } else if (ts.isTypeAliasDeclaration(statement)) {
      exports.push({ kind: 'type', name: statement.name.text, text: `type ${statement.name.text}`, doc });
    } else if (ts.isInterfaceDeclaration(statement)) {
      exports.push({ kind: 'type', name: statement.name.text, text: `interface ${statement.name.text}`, doc });
    }
  }
  const settings = new Set();
  for (const m of text.matchAll(SETTING_READ)) settings.add(m[1] ?? m[2]);
  const requirements = new Set(text.match(REQ_ID) ?? []);
  return { path, header: headerSentence(text), exports, settings: [...settings].sort(), requirements: [...requirements].sort() };
}

function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (/\.ts$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) out.push(path);
  }
  return out;
}

const slug = (dir) => dir.replace(/\//g, '-');

/** Render the map: `{ 'INDEX.md': text, '<slug>.md': text, … }` from `{ relativePath: text }`. */
export function renderMap(files) {
  const byDir = new Map();
  for (const [path, text] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const dir = dirname(path);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(describeFile(path, text));
  }
  const out = {};
  const index = ['# Code map', '', 'Generated by `node tools/map.mjs` from `src/`; `npm run check:map` fails when it is stale. One line per directory; the purpose is the header sentence of the directory\'s best-documented file (most exports). Open the directory file for every file\'s exports, the settings it reads and the requirements it names.', '', '| Directory | Files | Purpose |', '|---|---|---|'];
  for (const [dir, entries] of [...byDir].sort(([a], [b]) => a.localeCompare(b))) {
    const lead = [...entries].sort((a, b) => b.exports.length - a.exports.length || a.path.localeCompare(b.path))[0];
    index.push(`| [${dir}](${slug(dir)}.md) | ${entries.length} | ${lead.header || '(no header docblock)'} |`);
    const lines = [`# ${dir}`, '', `Generated by \`node tools/map.mjs\`; do not edit. Back to the [index](INDEX.md).`, ''];
    for (const entry of entries) {
      lines.push(`## ${basename(entry.path)}`, '');
      if (entry.header) lines.push(entry.header, '');
      if (entry.exports.length) {
        for (const e of entry.exports) lines.push(`- \`${e.text}\`${e.doc ? ` — ${e.doc}` : ''}`);
        lines.push('');
      }
      if (entry.settings.length) lines.push(`Settings read: ${entry.settings.map((s) => `\`${s}\``).join(', ')}`, '');
      if (entry.requirements.length) lines.push(`Requirements: ${entry.requirements.join(', ')}`, '');
    }
    out[`${slug(dir)}.md`] = lines.join('\n').replace(/\n+$/, '\n');
  }
  out['INDEX.md'] = index.join('\n') + '\n';
  return out;
}

/** What is stale, missing or extra in `dir` against `rendered`. */
export function mapProblems(rendered, dir) {
  const problems = [];
  const present = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')) : [];
  for (const [name, text] of Object.entries(rendered)) {
    const path = join(dir, name);
    if (!existsSync(path)) problems.push(`${name} is missing — run npm run map`);
    else if (readFileSync(path, 'utf8') !== text) problems.push(`${name} is stale — run npm run map`);
  }
  for (const name of present) if (!(name in rendered)) problems.push(`${name} describes no directory of src/ any more — run npm run map`);
  return problems.sort();
}

function main(argv) {
  const files = new Map(sourceFiles(join(ROOT, 'src')).map((p) => [relative(ROOT, p), readFileSync(p, 'utf8')]));
  const rendered = renderMap(files);
  const dir = join(ROOT, 'docs', 'map');
  if (argv.includes('--check')) {
    const problems = mapProblems(rendered, dir);
    if (problems.length) {
      console.log('FAILURES:');
      for (const p of problems) console.log(`  ${p}`);
      process.exit(1);
    }
    console.log(`code map current — ${Object.keys(rendered).length - 1} directories of src/ described.`);
    return;
  }
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (f.endsWith('.md') && !(f in rendered)) rmSync(join(dir, f));
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(rendered)) writeFileSync(join(dir, name), text);
  console.log(`wrote docs/map — ${Object.keys(rendered).length - 1} directories, ${files.size} files.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
  && !refuseUnknown('map', process.argv.slice(2), ['--check'], 'node tools/map.mjs [--check]')) main(process.argv.slice(2));
