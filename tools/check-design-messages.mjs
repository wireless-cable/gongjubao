#!/usr/bin/env node
/**
 * DESIGN.md §12, the message rules: E9 and E14.
 *
 * - **E9**: a notification's text ends with `.` or `?` — the `l10n.t` pattern that is the first
 *   argument of `show{Information,Warning,Error}Message`.
 * - **E14**: a quick pick placeholder starts with `Select` or is a question — the `l10n.t` pattern
 *   of a `placeHolder:` in a `showQuickPick` or `createQuickPick` (an input box's placeholder is a
 *   hint for typing, not a prompt to pick, and E14 does not apply to it).
 *
 * A pattern written as `'…' + '…'` across lines is read whole (reading only its first
 * literal would report notifications that end with a period).
 *
 * Read: `src/**\/*.ts` outside `src/webview/` (the pages' text is E7's). Only a literal pattern is
 * checked; a placeholder built elsewhere (a summary, a path) is not a prompt this can read. Sites
 * still to fix are `<rule> <file>|<pattern>` lines in `tests/design-messages.baseline`; an entry
 * that passes, or names a pattern that is gone, fails the check until it is removed, so the list
 * only shrinks.
 *
 * Usage: node tools/check-design-messages.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'tests', 'design-messages.baseline');

const PART = String.raw`'(?:[^'\\]|\\.)*'`;
/** One literal, or several joined with `+`; `pattern()` gives its text. */
const LITERAL = String.raw`(${PART}(?:\s*\+\s*${PART})*)`;
const NOTIFY = new RegExp(String.raw`show(?:Information|Warning|Error)Message\(\s*(?:vscode\.)?l10n\.t\(\s*${LITERAL}`, 'g');
const PLACEHOLDER = new RegExp(String.raw`placeHolder:\s*(?:vscode\.)?l10n\.t\(\s*${LITERAL}`, 'g');
const OPENS = /(show|create)(QuickPick|InputBox)\b/g;

/** The text of a literal or a `+` chain of them. */
function pattern(literal) {
  return [...literal.matchAll(new RegExp(PART, 'g'))].map(([part]) => part.slice(1, -1)).join('');
}

/** Whether the placeholder at `index` belongs to a quick pick: the nearest call before it opens one. */
function inQuickPick(source, index) {
  let kind;
  for (const match of source.slice(0, index).matchAll(OPENS)) kind = match[2];
  return kind === 'QuickPick';
}

/** The E9 and E14 findings in one file's text, as `{ rule, pattern }`. */
export function findings(source) {
  const found = [];
  for (const match of source.matchAll(NOTIFY)) {
    const text = pattern(match[1]);
    if (!/[.?]$/.test(text)) found.push({ rule: 'E9', pattern: text });
  }
  for (const match of source.matchAll(PLACEHOLDER)) {
    const text = pattern(match[1]);
    if (!inQuickPick(source, match.index)) continue;
    if (!/^Select\b/.test(text) && !/\?$/.test(text)) found.push({ rule: 'E14', pattern: text });
  }
  return found;
}

function sources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'webview' ? [] : sources(path);
    return name.endsWith('.ts') && !name.endsWith('.d.ts') ? [path] : [];
  });
}

/** Every finding under `src/`, as baseline lines. */
export function scan(root = ROOT) {
  return sources(join(root, 'src')).flatMap((path) =>
    findings(readFileSync(path, 'utf8')).map(({ rule, pattern }) => `${rule} ${relative(root, path)}|${pattern}`));
}

/** What fails: findings not in the baseline, and baseline lines no longer found. */
export function compare(found, baseline) {
  const now = new Set(found);
  const allowed = new Set(baseline);
  return {
    added: [...now].filter((line) => !allowed.has(line)),
    stale: [...allowed].filter((line) => !now.has(line)),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const baseline = readFileSync(BASELINE, 'utf8').split('\n').filter((line) => line.trim() !== '' && !line.startsWith('#'));
  const { added, stale } = compare(scan(), baseline);
  for (const line of added) console.error(`  ${line}  (DESIGN.md §9: notifications end with . or ?; placeholders start with Select or ask)`);
  for (const line of stale) console.error(`  ${line}  (fixed or gone: remove it from tests/design-messages.baseline)`);
  if (added.length || stale.length) {
    console.error(`design messages: ${added.length} new, ${stale.length} stale baseline line(s).`);
    process.exitCode = 1;
  } else {
    console.log(`design messages passed — E9 and E14, ${baseline.length} site(s) still in the baseline.`);
  }
}
