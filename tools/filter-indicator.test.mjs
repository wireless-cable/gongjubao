/**
 * UT-TW-033 — a filtered view says so: a tinted header, and in the Log a colour per filter type.
 *
 * @covers REQ-TW-033
 *
 * A filtered view shows a colour tint over its whole header, and the Log a different colour per filter type. The colours are contributed theme colours with defaults for every theme
 * kind (DESIGN.md §5, REQ-ARC-032); the Log's header takes the one filter type's colour, or the generic filtered colour
 * for several types; the pages tint with them and say the filter state in words too.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { FILTER_COLOURS, FILTERED_COLOUR, filterTint, filterChips, NO_FILTERS } from '../src/core/log/filters.ts';
import { emptyState } from '../src/core/changes/rows.ts';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const colours = Object.fromEntries(manifest.contributes.colors.map((colour) => [colour.id, colour]));
const css = (name) => readFileSync(new URL(`../src/webview/${name}`, import.meta.url), 'utf8');
const variable = (id) => `--vscode-${id.replace('.', '-')}`;

describe('UT-TW-033 — a filtered view\'s header tint, and the Log\'s colour per filter type', () => {
  it('contributes the filtered colour and one colour per Log filter type, each with all four theme kinds', () => {
    const ids = [FILTERED_COLOUR, ...Object.values(FILTER_COLOURS)];
    expect(Object.keys(FILTER_COLOURS).sort()).toEqual(['branch', 'date', 'path', 'signature', 'text', 'user']);
    for (const id of ids) {
      expect([id, Object.keys(colours[id]?.defaults ?? {}).sort()]).toEqual([id, ['dark', 'highContrast', 'highContrastLight', 'light']]);
      expect([id, colours[id].description.length > 0]).toEqual([id, true]);
    }
    // Seven colours a person can tell apart, in each theme kind.
    for (const kind of ['dark', 'light', 'highContrast', 'highContrastLight']) {
      expect([kind, new Set(ids.map((id) => colours[id].defaults[kind])).size]).toEqual([kind, ids.length]);
    }
  });

  it('tints the Log\'s header with the one filter type\'s colour, the filtered colour for several, nothing unfiltered', () => {
    expect(filterTint([])).toBe(null);
    expect(filterTint(filterChips({ ...NO_FILTERS, users: ['robert.meier'] }))).toBe(FILTER_COLOURS.user);
    expect(filterTint(filterChips({ ...NO_FILTERS, branches: ['refs/heads/main'] }))).toBe(FILTER_COLOURS.branch);
    expect(filterTint(filterChips({ ...NO_FILTERS, users: ['a'], paths: ['src'] }))).toBe(FILTERED_COLOUR);
  });

  it('draws the tint and the chip colours from those variables, the tints as DESIGN.md §5 mixes them', () => {
    const graph = css('graph.css');
    expect(graph).toMatch(/body\[data-filtered\] (#toolbar|\.toolbar)[^{]*\{[^}]*color-mix\(in srgb, var\(--ij-filter-tint\) 22%, transparent\)/);
    expect(graph).toMatch(/body\[data-filtered\] #columns[^{]*\{[^}]*color-mix\(in srgb, var\(--ij-filter-tint\) 22%, transparent\)/);
    expect(css('base.css')).toMatch(/\.filter-chip\[data-dimension\][^{]*\{[^}]*var\(--ij-filter\)/);
    expect(css('tree.css')).toMatch(/\.filtered[^{]*\{[^}]*color-mix\(in srgb, var\(--vscode-gongjubao-filteredView\) 22%, transparent\)/);
    expect(variable(FILTERED_COLOUR)).toBe('--vscode-gongjubao-filteredView');
  });

  it('says on an empty Changes page that the conflicted-files filter hides changes, with a way to clear it', () => {
    const text = (state) => ({ text: state.text.message, args: state.text.args ?? [], links: state.links.map((link) => [link.label.message, link.command]) });
    expect(text(emptyState(false, true, 3))).toEqual({ text: 'No conflicted files. The filter hides {0} changed files.', args: [3],
      links: [['Show All Changes', 'gongjubao.filterByConflicted']] });
    expect(text(emptyState(false, true, 1)).text).toBe('No conflicted files. The filter hides 1 changed file.');
    // Nothing hidden: the page still says there are no changes.
    expect(text(emptyState(false, true, 0)).text).toBe('There are no changes: every file matches the last commit.');
  });
});
