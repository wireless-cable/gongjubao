/**
 * The code map (REQ-TST-060): generated from `src/`, one directory file per directory, an index,
 * and a check that fails when the map is stale.
 */

import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeFile, renderMap, mapProblems } from './map.mjs';

const A = `/**
 * Orders the graph (REQ-LOG-009). A second sentence that must not appear.
 */
import { x } from './b';

/** Build the argument vector. */
export function graphArgs(query: GraphQuery, limit = 500): string[] { return []; }
export const PAGE: number = read<number>('log.pageSize');
export interface GraphQuery { readonly skip?: number }
export type Order = 'date' | 'topo';
export class Pager { next(): void {} private reset(): void {} }
function hidden(): void {}
`;
const B = `import * as vscode from 'vscode';
/** The adapter: imports first, the header after them. */
export const config = vscode.workspace.getConfiguration('gongjubao.log');
`;

/** @covers REQ-TST-060 */
describe('UT-TST-060 — the code map says which file holds which export', () => {
  it('describes a file: header sentence, exports with signatures and doc lines, settings, requirement ids', () => {
    const entry = describeFile('src/core/log/order.ts', A);
    expect(entry.header).toBe('Orders the graph (REQ-LOG-009).');
    expect(entry.exports.map((e) => e.text)).toEqual([
      'graphArgs(query: GraphQuery, limit = 500): string[]',
      'PAGE: number',
      'interface GraphQuery',
      'type Order',
      'class Pager { next }',
    ]);
    expect(entry.exports[0].doc).toBe('Build the argument vector.');
    expect(entry.exports.some((e) => e.name === 'hidden')).toBe(false);
    expect(entry.settings).toEqual(['log.pageSize']);
    expect(entry.requirements).toEqual(['REQ-LOG-009']);
  });

  it('takes the first doc block as the header when imports come first', () => {
    expect(describeFile('src/log/view.ts', B).header).toBe('The adapter: imports first, the header after them.');
    expect(describeFile('src/log/view.ts', B).settings).toEqual(['gongjubao.log']);
  });

  it('renders one index line per directory and one section per file, deterministically', () => {
    const files = new Map([['src/log/view.ts', B], ['src/core/log/order.ts', A]]);
    const rendered = renderMap(files);
    expect(Object.keys(rendered).sort()).toEqual(['INDEX.md', 'src-core-log.md', 'src-log.md']);
    expect(rendered['INDEX.md']).toContain('| [src/core/log](src-core-log.md) | 1 | Orders the graph (REQ-LOG-009). |');
    expect(rendered['src-core-log.md']).toContain('## order.ts');
    expect(rendered['src-core-log.md']).toContain('- `graphArgs(query: GraphQuery, limit = 500): string[]` — Build the argument vector.');
    expect(rendered['src-core-log.md']).toContain('Settings read: `log.pageSize`');
    expect(renderMap(new Map([...files].reverse()))).toEqual(rendered);
  });

  it('fails a stale, a missing and an extra map file, and passes a current map', () => {
    const dir = mkdtempSync(join(tmpdir(), 'map-'));
    try {
      const rendered = renderMap(new Map([['src/core/log/order.ts', A]]));
      expect(mapProblems(rendered, dir)).toEqual(['INDEX.md is missing — run npm run map', 'src-core-log.md is missing — run npm run map']);
      for (const [name, text] of Object.entries(rendered)) writeFileSync(join(dir, name), text);
      expect(mapProblems(rendered, dir)).toEqual([]);
      writeFileSync(join(dir, 'src-core-log.md'), rendered['src-core-log.md'] + 'edited\n');
      writeFileSync(join(dir, 'src-gone.md'), '# src/gone\n');
      expect(mapProblems(rendered, dir)).toEqual([
        'src-core-log.md is stale — run npm run map',
        'src-gone.md describes no directory of src/ any more — run npm run map',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
