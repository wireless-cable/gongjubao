#!/usr/bin/env node
/**
 * The public guard: no tracked file holds a term from the local patterns file, in its path or in
 * its text.
 *
 * The terms are never committed. They live in `<git common dir>/public-guard/patterns.txt`, which
 * every worktree of the clone shares. One term per line; `#` starts a comment line.
 * - `term` matches anywhere in a word, in any case.
 * - `=Term` matches only a whole word in exactly this case.
 *
 * `PUBLIC_GUARD_PATTERNS=<file>` reads another patterns file instead.
 * Without the file (a fresh clone, CI) the check prints that it skipped and passes.
 * A binary file (a NUL byte in its first 8000 bytes, as git decides) is read by its path only.
 *
 * Usage:
 *   node tools/public-guard.mjs               check the tracked files
 *   node tools/public-guard.mjs init          append terms typed on stdin, one per line
 *   node tools/public-guard.mjs --add <term>  append one term
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The terms of a patterns file's text, comments and blank lines left out. */
export function terms(text) {
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'));
}

/** The public repository's own path: a term inside it is allowed there, and only there (not in `<path>_devel`). */
export const PUBLIC_REPOSITORY = 'wireless-cable/gongjubao';
const [account, product] = PUBLIC_REPOSITORY.split('/');
/**
 * Read as blank: the repository path; the extension ID `<account>.<product>` (also with the dot escaped, as in a
 * regular expression), not followed by a letter, digit or `_`, so `-companion` and `-<version>` pass; the manifest's
 * `"publisher": "<account>"`.
 */
const publicRepository = new RegExp([`${escape(PUBLIC_REPOSITORY)}(?![\\w-])`, `${escape(account)}\\\\?\\.${escape(product)}(?!\\w)`,
  `"publisher": "${escape(account)}"`].join('|'), 'gi');

/** A test for one line of text, or null when there is no term. The public repository's path is read as blank. */
export function matcher(list) {
  const anyCase = list.filter((term) => !term.startsWith('=')).map(escape);
  const wholeWord = list.filter((term) => term.startsWith('=')).map((term) => escape(term.slice(1)));
  const tests = [];
  if (anyCase.length) tests.push(new RegExp(anyCase.join('|'), 'i'));
  if (wholeWord.length) tests.push(new RegExp(`\\b(?:${wholeWord.join('|')})\\b`));
  if (!tests.length) return null;
  return (text) => {
    const rest = text.replace(publicRepository, ' ');
    return tests.some((test) => test.test(rest));
  };
}

/** `files` is `[{ path, text }]`, `text` undefined for a binary file. Gives `path:line`, line 0 for the path. */
export function scan(files, named) {
  return files.flatMap(({ path, text }) => {
    const found = named(path) ? [0] : [];
    (text ?? '').split('\n').forEach((line, index) => {
      if (text !== undefined && named(line)) found.push(index + 1);
    });
    return found.map((line) => `${path}:${line}`);
  });
}

/** Appends the terms the file does not hold yet; gives the count added. */
export function addTerms(file, list) {
  mkdirSync(dirname(file), { recursive: true });
  const held = new Set(existsSync(file) ? terms(readFileSync(file, 'utf8')) : []);
  const fresh = [...new Set(terms(list.join('\n')))].filter((term) => !held.has(term));
  if (fresh.length) appendFileSync(file, `${fresh.join('\n')}\n`);
  return fresh.length;
}

function patternsFile() {
  if (process.env.PUBLIC_GUARD_PATTERNS) return resolve(process.env.PUBLIC_GUARD_PATTERNS);
  const common = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
  return join(resolve(ROOT, common), 'public-guard', 'patterns.txt');
}

function tracked() {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((path) => path !== '' && existsSync(join(ROOT, path)))
    .map((path) => {
      const bytes = readFileSync(join(ROOT, path));
      return { path, text: bytes.subarray(0, 8000).includes(0) ? undefined : bytes.toString('utf8') };
    });
}

function check(file) {
  const named = existsSync(file) ? matcher(terms(readFileSync(file, 'utf8'))) : null;
  if (!named) {
    console.log('public guard: no local patterns, skipped');
    return;
  }
  const files = tracked();
  const found = scan(files, named);
  if (found.length > 0) {
    for (const hit of found) console.error(`  ${hit}`);
    console.error(`public guard: ${found.length} line(s) hold a local pattern (line 0 is the path).`);
    console.error('Write "the specification" or "the reference implementation" instead.');
    process.exit(1);
  }
  console.log(`public guard passed: ${files.length} tracked files, no local pattern.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, term] = process.argv.slice(2);
  const file = patternsFile();
  if (command === '--add') {
    if (!term) {
      console.error('Usage: node tools/public-guard.mjs --add <term>');
      process.exit(2);
    }
    console.log(`public guard: ${addTerms(file, [term])} term(s) added to ${file}`);
  } else if (command === 'init') {
    if (process.stdin.isTTY) console.log(`Type the terms, one per line; end with Ctrl+D. File: ${file}`);
    const typed = readFileSync(0, 'utf8').split('\n');
    console.log(`public guard: ${addTerms(file, typed)} term(s) added to ${file}`);
  } else if (command === undefined) {
    check(file);
  } else {
    console.error('Usage: node tools/public-guard.mjs [init | --add <term>]');
    process.exit(2);
  }
}
