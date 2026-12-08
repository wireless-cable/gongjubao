#!/usr/bin/env node
/**
 * DESIGN.md §12, the rules a script can check: E15, every styled `button` selector
 * resolves to one of the four button kinds of DESIGN.md §7.2; and E10 and E12, on the
 * `view/title` menus of `package.json`, per view: no codicon on two commands of its title bar's
 * `navigation` group (rule E10: one codicon per action), and no two of them on the same `@` order (rule E12:
 * that leaves their order undefined), except a toggle's two titles, whose `when` clauses differ
 * only by one key and its negation, so one of them is shown at a time.
 *
 * A button rule's colours (`color`, `background`, `border`) name the variables of exactly one kind:
 *
 * | kind      | variables (`--vscode-…`)                                                            |
 * |-----------|--------------------------------------------------------------------------------------|
 * | secondary | `button-secondaryForeground/Background/HoverBackground/Border`                        |
 * | primary   | `button-foreground/background/hoverBackground/border`                                 |
 * | pressed   | `inputOption-activeForeground/Background/Border`                                      |
 * | link      | `textLink-foreground/activeForeground`                                                |
 *
 * and besides: a selector on `[aria-pressed='true']` is the pressed kind, and a secondary rule
 * that sets the background (not a `:hover`/`:focus`/… state rule) sets the border from `button-secondaryBorder` — in the default dark theme it
 * is the only edge the button has. A rule with no theme colour (layout only, `transparent`,
 * `inherit`) is not a kind and is not checked. A fallback inside `var(a, var(b))` is not counted.
 *
 * Read: `src/webview/*.css` and every `<style>` block in `src/**\/*.ts` (the host pages). Sites still
 * to fix are listed in `tests/design.baseline` as `<rule> <file>|<selector>`; an entry that passes now
 * fails the check until it is removed, so the list only shrinks.
 *
 * Usage: node tools/check-design.mjs [--self-test]
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const KINDS = {
  secondary: ['button-secondaryForeground', 'button-secondaryBackground', 'button-secondaryHoverBackground', 'button-secondaryBorder'],
  primary: ['button-foreground', 'button-background', 'button-hoverBackground', 'button-border'],
  pressed: ['inputOption-activeForeground', 'inputOption-activeBackground', 'inputOption-activeBorder'],
  link: ['textLink-foreground', 'textLink-activeForeground'],
};

const COLOUR = /^(color|background|background-color|border|border-color|border-(top|right|bottom|left)(-color)?)$/;
const BUTTON = /\bbutton\b|\.side-by-side-arrow\b/;

/** E15 findings in one stylesheet's text: `{ line, selector, reason }`. */
export function e15(css) {
  const found = [];
  const code = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  for (const match of code.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    if (!BUTTON.test(selector) || selector.startsWith('@')) continue;
    const line = code.slice(0, match.index + match[0].length - match[0].trimStart().length).split('\n').length;
    const vars = new Set();
    let background = false;
    let border = '';
    for (const declaration of match[2].split(';')) {
      const [property, ...rest] = declaration.split(':');
      const name = property?.trim();
      if (!name || !COLOUR.test(name)) continue;
      const value = rest.join(':').replace(/,\s*var\([^()]*\)/g, '');
      for (const each of value.matchAll(/var\(\s*--vscode-([\w-]+)/g)) vars.add(each[1]);
      if (name.startsWith('background')) background = true;
      if (name.startsWith('border')) border += value;
    }
    if (vars.size === 0) continue;
    const kind = Object.entries(KINDS).find(([, names]) => [...vars].every((each) => names.includes(each)))?.[0];
    if (!kind) {
      found.push({ line, selector, reason: `not one of the four button kinds: ${[...vars].join(', ')}` });
      continue;
    }
    if (/aria-pressed='?"?true/.test(selector) && kind !== 'pressed') {
      found.push({ line, selector, reason: `a pressed toggle drawn as ${kind}, not with inputOption-active*` });
    }
    // A state rule (`:hover`, `:focus`, …) changes the fill and keeps the base rule's border.
    const state = selector.split(',').every((each) => /:(hover|focus|focus-visible|active|disabled)\b/.test(each));
    if (kind === 'secondary' && background && !state && !border.includes('button-secondaryBorder')) {
      found.push({ line, selector, reason: 'a secondary button without button-secondaryBorder, its only edge in the default dark theme' });
    }
  }
  return found;
}

/** Whether two `when` clauses (terms joined by `&&`) differ only in one key, negated in one of them. */
function exclusive(a, b) {
  const terms = (when) => new Set(when.split('&&').map((term) => term.trim()).filter(Boolean));
  const [x, y] = [terms(a), terms(b)];
  const onlyX = [...x].filter((term) => !y.has(term));
  const onlyY = [...y].filter((term) => !x.has(term));
  return onlyX.length === 1 && onlyY.length === 1 && (onlyX[0] === `!${onlyY[0]}` || onlyY[0] === `!${onlyX[0]}`);
}

/** E10 and E12 findings in a manifest: `{ rule, key, reason }`, keyed by view. */
export function titleBar(manifest) {
  const icons = new Map(manifest.contributes.commands.map((command) => [command.command, command.icon]));
  const byView = new Map();
  for (const item of manifest.contributes.menus?.['view/title'] ?? []) {
    const view = /\bview\s*==\s*([\w.-]+)/.exec(item.when ?? '')?.[1];
    const [group, order] = (item.group ?? '').split('@');
    if (!view || group !== 'navigation') continue;
    if (!byView.has(view)) byView.set(view, []);
    byView.get(view).push({ command: item.command, order: order ?? '', icon: icons.get(item.command), when: item.when ?? '' });
  }
  const found = [];
  for (const [view, items] of byView) {
    const repeated = (values) => [...new Set(values.filter((value, index) => value && values.indexOf(value) !== index))];
    for (const icon of repeated(items.map((item) => item.icon))) {
      found.push({ rule: 'E10', key: `${view} ${icon}`, reason: `${icon} on ${items.filter((item) => item.icon === icon).map((item) => item.command).join(', ')}` });
    }
    for (const order of repeated(items.map((item) => item.order || '(none)'))) {
      const sharing = items.filter((item) => (item.order || '(none)') === order);
      // A toggle's two titles share one place: only one of them is ever shown.
      if (sharing.length === 2 && exclusive(sharing[0].when, sharing[1].when)) continue;
      found.push({ rule: 'E12', key: `${view} navigation@${order}`, reason: `shared by ${items.filter((item) => (item.order || '(none)') === order).map((item) => item.command).join(', ')}` });
    }
  }
  return found;
}

function sources() {
  const out = [];
  const webview = join(ROOT, 'src', 'webview');
  for (const name of readdirSync(webview).filter((each) => each.endsWith('.css')).sort()) {
    out.push({ file: `src/webview/${name}`, css: readFileSync(join(webview, name), 'utf8') });
  }
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) {
        const text = readFileSync(path, 'utf8');
        for (const block of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
          // Keep the line numbers of the file: pad with the lines before the block.
          const before = text.slice(0, block.index + block[0].indexOf('>') + 1).split('\n').length - 1;
          out.push({ file: relative(ROOT, path).split('\\').join('/'), css: '\n'.repeat(before) + block[1] });
        }
      }
    }
  };
  walk(join(ROOT, 'src'));
  return out;
}

function selfTest() {
  const cases = [
    ['.t button { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-secondaryBorder, transparent); }', 0],
    ['.t button { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: none; }', 1],
    ['.t button { background: var(--vscode-button-secondaryBackground); }', 1],
    ['.t button[aria-pressed=\'true\'] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }', 1],
    ['.t button[aria-pressed=\'true\'] { color: var(--vscode-inputOption-activeForeground); border-color: var(--vscode-inputOption-activeBorder, transparent); }', 0],
    ['.menu button:hover { background: var(--vscode-menu-selectionBackground); }', 1],
    ['.p button { color: var(--vscode-button-foreground); background: var(--vscode-button-secondaryBackground); }', 1],
    ['.link-button { color: var(--vscode-textLink-foreground); background: transparent; }', 0],
    ['.a button { border: 1px solid var(--vscode-button-secondaryBorder, var(--vscode-panel-border)); background: var(--vscode-button-secondaryBackground); }', 0],
    ['#columns button { color: inherit; background: transparent; border: 0; }', 0],
    ['.row { background: var(--vscode-list-hoverBackground); }', 0],
    ['.t button:hover { background: var(--vscode-button-secondaryHoverBackground); }', 0],
    ['/* .x button { color: var(--vscode-menu-foreground); } */', 0],
  ];
  let failures = 0;
  for (const [css, expected] of cases) {
    const got = e15(css).length;
    if (got !== expected) {
      console.error(`  self-test FAILED: ${css} — expected ${expected} finding(s), got ${got}`);
      failures += 1;
    }
  }
  const menu = (items, commands) => ({ contributes: { commands, menus: { 'view/title': items } } });
  const a = { command: 'a', icon: '$(add)' };
  const b = { command: 'b', icon: '$(add)' };
  const c = { command: 'c', icon: '$(sync)' };
  const nav = (command, order, view = 'v') => ({ command, when: `view == ${view}`, group: `navigation@${order}` });
  const menuCases = [
    [menu([nav('a', 1), nav('c', 2)], [a, c]), 0],
    [menu([nav('a', 1), nav('b', 2)], [a, b]), 1],
    [menu([nav('a', 1), nav('c', 1)], [a, c]), 1],
    [menu([nav('a', 1), nav('b', 1, 'w')], [a, b]), 0],
    [menu([nav('a', 1), { command: 'b', when: 'view == v', group: '1_more@1' }], [a, b]), 0],
    [menu([nav('a', 1), { command: 'c', when: 'view == v && x', group: 'navigation@1' }], [a, c]), 1],
    // A toggle's two titles on one place, one shown at a time; not when the keys differ.
    [menu([{ command: 'a', when: 'view == v && !x', group: 'navigation@1' }, { command: 'c', when: 'view == v && x', group: 'navigation@1' }], [a, c]), 0],
    [menu([{ command: 'a', when: 'view == v && !x', group: 'navigation@1' }, { command: 'c', when: 'view == v && y', group: 'navigation@1' }], [a, c]), 1],
  ];
  for (const [manifest, expected] of menuCases) {
    const got = titleBar(manifest).length;
    if (got !== expected) {
      console.error(`  self-test FAILED: ${JSON.stringify(manifest.contributes.menus)} — expected ${expected} finding(s), got ${got}`);
      failures += 1;
    }
  }
  if (failures > 0) {
    console.error(`\nFAILURE: the design checker itself is broken (${failures} of ${cases.length + menuCases.length}).`);
    process.exit(1);
  }
  console.log(`design checker self-test passed — ${cases.length + menuCases.length} cases, both directions.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  selfTest();
  if (process.argv.includes('--self-test')) process.exit(0);
  const baselinePath = join(ROOT, 'tests', 'design.baseline');
  const baseline = new Set(readFileSync(baselinePath, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')));
  const problems = [];
  const seen = new Set();
  for (const { file, css } of sources()) {
    for (const finding of e15(css)) {
      const key = `E15 ${file}|${finding.selector}`;
      seen.add(key);
      if (!baseline.has(key)) problems.push(`  E15  ${file}:${finding.line}  ${finding.selector} — ${finding.reason}`);
    }
  }
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  for (const finding of titleBar(manifest)) {
    const key = `${finding.rule} package.json|${finding.key}`;
    seen.add(key);
    if (!baseline.has(key)) problems.push(`  ${finding.rule}  package.json  ${finding.key} — ${finding.reason}`);
  }
  for (const key of baseline) {
    if (!seen.has(key)) problems.push(`  ${key} passes now — remove it from tests/design.baseline`);
  }
  if (problems.length > 0) {
    console.error(`FAILURE: ${problems.length} design problem(s) (DESIGN.md §12)\n\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`design check passed — E10, E12, E15; ${baseline.size} site(s) still to fix (tests/design.baseline, a countdown, not an exemption).`);
}
