#!/usr/bin/env node
/**
 * REQ-A11Y-020's acceptance: "a lint rule rejects string literals passed to notification
 * and UI APIs outside `l10n.t`". This is that rule, run over the product sources.
 *
 * @covers REQ-A11Y-020, REQ-A11Y-021, REQ-A11Y-022
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkL10n, checkManifestL10n, checkCoreProse } from './l10n.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

const sources = (dir, found = []) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, found);
    else if (name.endsWith('.ts')) found.push(path);
  }
  return found;
};

const files = sources(SRC);
// The control, and it is not decoration: a walk that finds nothing passes, and a rule that
// scanned no files is indistinguishable from a codebase with no problems.
if (files.length === 0) {
  console.error('FAILURE: no sources found — this check would pass over nothing.');
  process.exit(1);
}

/**
 * The pure layer's countdown (REQ-A11Y-020).
 *
 * Concatenated prose fails in any `src/core/**` file not listed, and a listed file with
 * none left fails too — the list can only shrink. See the baseline's own header for the
 * seam that replaces it.
 */
const baselinePath = join(ROOT, 'tests', 'core-prose.baseline');
const baseline = new Set(readFileSync(baselinePath, 'utf8')
  .split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')));

/**
 * Git data built by interpolation, which REQ-A11Y-022 forbids translating.
 *
 * By file and line, with a reason each. Never a whole-file skip: the next literal added to
 * an exempted file would inherit the exemption without anybody deciding it should.
 */
const GIT_DATA = new Map([
  // Line-numbered, so adding an import above a line moves it and the gate says so rather
  // than silently exempting whatever now sits there. That is the trade: a brittle key that
  // fails loudly beats a pattern match that quietly covers a line nobody meant to exempt.
  ['src/core/apply/pick.ts:80', 'the `(cherry picked from commit …)` trailer git itself writes'],
  ['src/core/branches/checkout.ts:116',
    'the line `git worktree list --porcelain` prints, matched literally, not read by anyone'],
  ['src/core/cache/bounded.ts:26',
    'an Error thrown at a programming mistake — a cache constructed with a bound that is not'
    + ' a positive integer. Same class as console/entry.ts:50, and it names the offending'
    + ' value because the whole point of the throw is that the developer sees which one'],
  ['src/core/commit/generate.ts:39',
    'the request sent to the chat model that writes the commit message (REQ-CMT-048), never shown to'
    + ' a user: the model reads it, and the instruction lines around it are English for the model too'],
  ['src/core/console/entry.ts:50',
    'an Error thrown at a programming mistake — a caller passing a capacity below the'
    + ' minimum. Nobody but a developer reads it, and a translated assertion is harder to'
    + ' search for, not easier to act on'],
  ['src/core/log/csp.ts:41',
    'a Content-Security-Policy directive. Not prose and not read by a user — it is a header'
    + " the browser parses, and a translated `img-src` is a policy that does not apply"],
  ['src/core/log/csp.ts:44',
    'the font-src directive, data: allowed for the icon theme fonts the Changes page carries as bytes'
    + ' (REQ-CMT-093). A directive, as line 41'],
  ['src/core/log/csp.ts:55',
    'the `<meta>` tag carrying that policy. Markup, for the same reason'],
  ['src/core/log/csp.ts:69',
    'the HTML frame every webview page shares: doctype, charset, the policy tag and'
    + ' the inline stylesheet. Markup, for the same reason; the title it carries is passed in'],
  ['src/core/log/csp.ts:99',
    'the inline `<script nonce>` element a page carries its bundle in (REQ-ARC-035). Markup'],
  ['src/core/rewrite/reset.ts:65',
    'an Error thrown at a programming mistake — a mode id that is not one of the four.'
    + ' Same class as console/entry.ts:50: nobody but a developer reads it'],
  ['src/core/git/invocation.ts:476',
    'an Error thrown at a security boundary (`notOptions`): an operand that begins with "-" never reaches git'
    + ' as an option. No caller passes one on purpose, so the text is for whoever reads the stack trace'],
  ['src/core/rewrite/todo.ts:200',
    'an Error thrown at a programming mistake, and a *security* boundary besides — the todo'
    + ' is a file git executes, and this is what stops an unrecognised id being written into'
    + ' it verbatim. The text is for whoever reads the stack trace'],
  ['src/core/git/delimited.ts:78',
    "git's own diagnostic, and the fallback when stderr is empty. It is substituted *into*"
    + ' localised sentences as a value — "Could not list branches: {0}" — so translating it'
    + ' would translate the evidence rather than the report'],
]);

const coreProse = [];
for (const file of files) {
  const relativePath = relative(ROOT, file);
  if (!relativePath.startsWith(`src${sep}core${sep}`)) continue;
  const found = checkCoreProse({
    file: relativePath,
    text: readFileSync(file, 'utf8'),
    exempt: (name, line) => GIT_DATA.get(`${name.split(sep).join('/')}:${line}`),
  });
  if (baseline.has(relativePath.split(sep).join('/'))) {
    if (found.length === 0) {
      coreProse.push(`REQ-A11Y-020  ${relativePath} builds no prose now — remove it from tests/core-prose.baseline`);
    }
    continue;
  }
  for (const problem of found) {
    coreProse.push(`${problem.rule}  ${problem.file}:${problem.line}  ${problem.message}`);
  }
}

const problems = files.flatMap((file) =>
  checkL10n({ file: relative(ROOT, file), text: readFileSync(file, 'utf8') }))
  .map((problem) => `${problem.rule}  ${problem.file}:${problem.line}  ${problem.message}`)
  .concat(coreProse)
  .concat(checkManifestL10n({
    manifest: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')),
    nls: JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8')),
  }));

if (problems.length > 0) {
  console.error(`FAILURE: ${problems.length} localisation problem(s)\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('\nUser-visible text goes through `vscode.l10n.t`. Git\'s own vocabulary —');
  console.error('refs, hashes, subcommands, flags — does not (REQ-A11Y-022).');
  process.exit(1);
}

console.log(`localisation checks passed — ${files.length} source file(s) and the manifest.`);
if (baseline.size > 0) {
  console.log(`${baseline.size} core file(s) still build prose by concatenation`
    + ' (tests/core-prose.baseline — a countdown, not an exemption)');
}
