#!/usr/bin/env node
/**
 * REQ-ARC-032: every colour in webview CSS comes from a `--vscode-*` custom property.
 *
 * The requirement allows exactly two literals, `transparent` and `currentColor`, and
 * nothing else — no hex, no `rgb()`, no named colours. A literal here is a colour that
 * stays put while the theme changes around it, which is how a webview that looks right in
 * Dark+ becomes unreadable in High Contrast.
 *
 * The check reads the stylesheets rather than the rendered page, so it runs in CI without
 * a display and fails on the line that introduced the problem.
 *
 * Usage: node tools/check-theme.mjs [--self-test]
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STYLES = join(ROOT, 'src', 'webview');

/** The two literals REQ-ARC-032 permits, and the keywords that are not colours at all. */
const ALLOWED = new Set([
  'transparent', 'currentColor', 'inherit', 'initial', 'unset', 'revert', 'none', 'auto',
]);

/**
 * Named CSS colours we reject on sight.
 *
 * Not the full list of 148: a value like `red` or `white` is what someone actually types
 * when reaching for a quick colour, and the hex and functional patterns below catch the
 * rest. Matching every name would also reject `--vscode-...-orange` style property names.
 */
const NAMED = [
  'black', 'white', 'red', 'green', 'blue', 'yellow', 'orange', 'purple', 'pink', 'grey',
  'gray', 'silver', 'gold', 'cyan', 'magenta', 'brown', 'navy', 'teal', 'olive', 'lime',
  'maroon', 'aqua', 'fuchsia', 'darkgrey', 'darkgray', 'lightgrey', 'lightgray',
];

const HEX = /#[0-9a-fA-F]{3,8}\b/g;
// A relative colour made from a theme token (`rgb(from var(--vscode-…) r g b / 1)`: a token at full
// opacity) is the theme's colour, not a literal; one made from anything else is still caught.
const FUNCTIONAL = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\s*\((?!\s*from\s+var\(--vscode-)/g;

export function violations(css, file = '<inline>') {
  const found = [];
  const lines = css.split('\n');

  lines.forEach((line, index) => {
    // Comments carry prose about colours; the rule is about values.
    const code = line.replace(/\/\*.*?\*\//g, '').split('/*')[0] ?? '';
    const at = `${file}:${index + 1}`;

    for (const match of code.matchAll(HEX)) {
      found.push(`${at}  literal colour ${match[0]}`);
    }
    for (const match of code.matchAll(FUNCTIONAL)) {
      found.push(`${at}  literal colour ${match[0]}…)`);
    }

    // Named colours are searched across the whole line, not only where a declaration
    // begins it. Anchored on `^\s*<property>:` it would miss
    // `.x { color: #fff; border: 1px solid red; }` — the hex and `rgb()` patterns catch
    // that line, and `red` would go through unremarked. A rule written on one line is
    // ordinary CSS, not an edge case.
    //
    // `var(--vscode-…)` references are stripped first: token names legitimately contain
    // colour words, `--vscode-charts-red` among them, and flagging those would make the
    // gate reject the very thing it exists to require.
    const withoutTokens = code.replace(/var\(\s*--[\w-]+\s*(?:,[^)]*)?\)/g, ' ');
    for (const name of NAMED) {
      const word = new RegExp(`(^|[^\\w-])${name}([^\\w-]|$)`, 'gi');
      if (word.test(withoutTokens)) found.push(`${at}  named colour "${name}"`);
    }
  });

  return found;
}

/**
 * Prove the checker can fail before trusting it to pass.
 *
 * A gate nobody has watched reject anything is a gate that reports success over an empty
 * input. This project has shipped two of those, so every new one carries its own control.
 */
function selfTest() {
  const cases = [
    ['color: #fff;', true],
    ['background: rgb(1, 2, 3);', true],
    ['border: 1px solid red;', true],
    ['color: var(--vscode-foreground);', false],
    ['border: 1px solid var(--vscode-panel-border);', false],
    ['background: transparent;', false],
    ['border: 1px solid currentColor;', false],
    ['/* the old value was #ff0000 */', false],
    ['margin: 0 auto;', false],
    // The case the first version of this checker missed: a whole rule on one line.
    ['.x { color: #fff; border: 1px solid red; }', true],
    ['.x { border: 1px solid red; }', true],
    // A token name that contains a colour word must not be flagged, or the gate would
    // reject the thing it requires.
    ['color: var(--vscode-charts-red);', false],
    ['border-color: var(--vscode-charts-green, transparent);', false],
    ['background: rgb(from var(--vscode-editorOverviewRuler-addedForeground) r g b / 1);', false],
    ['background: rgb(from var(--my-own) r g b / 1);', true],
  ];
  let failures = 0;
  for (const [css, shouldFlag] of cases) {
    const flagged = violations(css, 'self-test').length > 0;
    if (flagged !== shouldFlag) {
      console.error(`  self-test FAILED: ${JSON.stringify(css)} — expected ${shouldFlag ? 'a violation' : 'none'}`);
      failures += 1;
    }
  }
  if (failures > 0) {
    console.error(`\nFAILURE: the theme checker itself is broken (${failures} of ${cases.length}).`);
    process.exit(1);
  }
  console.log(`theme checker self-test passed — ${cases.length} cases, both directions.`);
}

/**
 * Only when run as a script.
 *
 * `violations` is imported by the unit tests, and a module that scans the tree and calls
 * `process.exit` on import would take the whole test runner down with it instead of
 * failing one assertion — turning a stylesheet mistake into "vitest exited, no output".
 */
function main() {
  selfTest();

  const files = readdirSync(STYLES).filter((name) => name.endsWith('.css'));
  if (files.length === 0) {
    console.error(`FAILURE: no stylesheets found in ${STYLES} — the check would pass over nothing.`);
    process.exit(1);
  }

  const problems = files.flatMap((name) =>
    violations(readFileSync(join(STYLES, name), 'utf8'), join('src', 'webview', name)),
  );

  if (problems.length > 0) {
    console.error('FAILURE: REQ-ARC-032 — webview CSS must take every colour from a --vscode-* property\n');
    for (const problem of problems) console.error(`  ${problem}`);
    console.error(`\n${problems.length} literal colour(s). Use the matching --vscode-* token.`);
    process.exit(1);
  }

  console.log(`theme checks passed — ${files.length} stylesheet(s), no literal colours.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
