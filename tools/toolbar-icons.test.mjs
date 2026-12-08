/**
 * UT-DIF-101 — every webview toolbar draws icons only (REQ-DIF-101).
 *
 * @covers REQ-DIF-101
 *
 * The rule is one line of three-way.css: inside `.tw-toolbar` a button's text is not drawn (the name stays in its
 * tooltip and aria-label, icons.ts). This checks the rule is there and that each page with a toolbar (the
 * two-column diff, the three-pane view, the merge view, the review and rebase plan page) loads three-way.css,
 * directly or through its own stylesheet's @import. E2E-DIF-101 sees the result in a window.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const css = (name) => readFileSync(new URL(`../src/webview/${name}`, import.meta.url), 'utf8');
/** The stylesheets `name` loads, itself first, following @import. */
const loaded = (name) => [name, ...[...css(name).matchAll(/@import '\.\/([\w-]+\.css)';/g)].flatMap(([, next]) => loaded(next))];

describe('UT-DIF-101 — every webview toolbar draws icons only', () => {
  it('hides a toolbar button\'s text in three-way.css', () => {
    expect(css('three-way.css')).toMatch(/\.tw-toolbar button\.view-button > span \{ display: none; \}/);
  });

  it('loads that stylesheet on every page with a toolbar', () => {
    for (const page of ['side-by-side.css', 'three-way.css', 'merge.css', 'review.css']) {
      expect([page, loaded(page).includes('three-way.css')]).toEqual([page, true]);
    }
  });

  it('shows a pressed icon toggle by a bar under it, keeping its icon; only text toggles get the check', () => {
    // focusBorder outside high contrast (inputOption-activeBorder is about the pressed fill
    // there); in high contrast inputOption-activeBorder, else contrastBorder.
    expect(css('three-way.css')).toMatch(/\n\.tw-toolbar button\[aria-pressed='true'\] \{ box-shadow: inset 0 -2px 0 var\(--vscode-focusBorder\); \}/);
    expect(css('three-way.css')).toMatch(/body\[data-vscode-theme-kind\^='vscode-high-contrast'\] \.tw-toolbar button\[aria-pressed='true'\] \{\s*box-shadow: inset 0 -2px 0 var\(--vscode-inputOption-activeBorder, var\(--vscode-contrastBorder\)\);/);
    const icons = readFileSync(new URL('../src/webview/icons.ts', import.meta.url), 'utf8');
    const body = icons.slice(icons.indexOf('export function setPressed'), icons.indexOf('export function openMenu'));
    expect(body).toMatch(/if \(name\) return;/);
  });

  it('lines the merge view\'s Base | Merged group up with the other buttons', () => {
    expect(css('merge.css')).toMatch(/\.mg-toggle \{[^}]*display: flex;[^}]*align-items: center;/);
  });

  it('names every icon button by aria-label, its text or else its tooltip', () => {
    expect(readFileSync(new URL('../src/webview/icons.ts', import.meta.url), 'utf8')).toMatch(/element\.setAttribute\('aria-label', text \|\| title\);/);
  });
});
