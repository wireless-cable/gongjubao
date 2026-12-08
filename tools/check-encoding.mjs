#!/usr/bin/env node
/**
 * No raw control bytes in tracked source.
 *
 * This gate exists because the same mistake has now been made four times in this project,
 * and each time it was found by accident.
 *
 * A literal control character — NUL, the unit separator, the record separator — written
 * into a source file makes git classify that file as **binary**. `grep` then skips it
 * silently in every scan: no error, no warning, the file simply is not searched. The first
 * occurrence hid `src/core/commit/guards.ts` from every search over `src/` for an unknown
 * length of time. The fourth was caught only because an unrelated edit failed to match a
 * line.
 *
 * The fix in every case is the same: write the escape (`\u0000`, `\u001f`, `\u001e`) and
 * let the compiler produce the byte. This gate makes that mandatory rather than
 * remembered.
 *
 * Tab, newline and carriage return are ordinary text and are allowed. So is anything git
 * already tracks as binary by intent — images and the like — which is why the scan asks
 * git for the text files rather than walking the tree itself.
 *
 * Usage: node tools/check-encoding.mjs
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Control bytes that are never legitimate in source: everything but tab, LF and CR. */
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const NAMES = {
  '\u0000': 'NUL (\\u0000)',
  '\u001e': 'RS (\\u001e)',
  '\u001f': 'US (\\u001f)',
  '\u001b': 'ESC (\\u001b)',
};

/** Extensions we treat as source. Fixtures are exempt: some exist to carry odd bytes. */
const SOURCE = /\.(ts|tsx|mjs|cjs|js|json|css|md|ya?ml)$/;
const EXEMPT = /^tests\/fixtures\//;

export function offendingBytes(text) {
  const found = [];
  text.split('\n').forEach((line, index) => {
    if (!FORBIDDEN.test(line)) return;
    for (const character of line) {
      if (!FORBIDDEN.test(character)) continue;
      const code = character.codePointAt(0) ?? 0;
      found.push({
        line: index + 1,
        name: NAMES[character] ?? `U+${code.toString(16).padStart(4, '0').toUpperCase()}`,
      });
    }
  });
  return found;
}

/**
 * Prove it can fail before trusting it to pass.
 *
 * This project has shipped two gates that reported success over an input they could not
 * reject, so every new one carries its own control.
 */
function selfTest() {
  const cases = [
    ['const a = 1;\n', false],
    ["const RECORD = '\\u001e';\n", false],
    ['a\tb\r\nc\n', false],
    [`const RECORD = '${'\u001e'}';\n`, true],
    [`const NUL = '${'\u0000'}';\n`, true],
    [`const US = '${'\u001f'}';\n`, true],
  ];
  for (const [text, shouldFlag] of cases) {
    if ((offendingBytes(text).length > 0) !== shouldFlag) {
      console.error(`FAILURE: the encoding checker is broken on ${JSON.stringify(text)}`);
      process.exit(1);
    }
  }
  console.log(`encoding checker self-test passed — ${cases.length} cases, both directions.`);
}

function main() {
  selfTest();

  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((name) => name !== '' && SOURCE.test(name) && !EXEMPT.test(name));

  if (tracked.length === 0) {
    console.error('FAILURE: no source files found — this check would pass over nothing.');
    process.exit(1);
  }

  const problems = [];
  for (const name of tracked) {
    // A file git still tracks but that is gone from the working tree — a deletion staged
    // with `git rm --cached`, or not staged yet. Reported, not thrown: the first version
    // died on `ENOENT` with a stack trace, which reads as a broken gate rather than as the
    // ordinary state it is, and it stops every check after this one in `npm run check`.
    if (!existsSync(join(ROOT, name))) {
      problems.push(`${name}:0  tracked by git but missing from the working tree`);
      continue;
    }
    for (const hit of offendingBytes(readFileSync(join(ROOT, name), 'utf8'))) {
      problems.push(`${name}:${hit.line}  raw ${hit.name}`);
    }
  }

  if (problems.length > 0) {
    console.error('FAILURE: raw control bytes in tracked source\n');
    for (const problem of problems) console.error(`  ${problem}`);
    console.error('\nGit classes such a file as binary, and `grep` then skips it silently in');
    console.error('every scan. Write the escape — \\u0000, \\u001e, \\u001f — instead.');
    process.exit(1);
  }

  console.log(`encoding check passed — ${tracked.length} source file(s), no raw control bytes.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
