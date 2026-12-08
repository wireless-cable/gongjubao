/**
 * The packaged extension carries no proposed API — UT-PKG-028, UT-DIF-076.
 *
 * @covers REQ-PKG-028, REQ-PKG-026, REQ-DIF-076
 *
 * There is no proposed-API variant (REQ-DIF-076); what is checked is the one artifact there is.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { PROPOSAL, PROPOSED_MENU_IDS, stableProblems } from './variant.mjs';
import { checkMenuContributions } from './manifest.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const committed = JSON.parse(read('package.json'));

describe('UT-PKG-028 — the artifact carries no proposed API', () => {
  it('rejects a manifest carrying the proposal', () => {
    expect(stableProblems({ ...committed, enabledApiProposals: [PROPOSAL] }))
      .toEqual([`enabledApiProposals is present (REQ-PKG-026): ["${PROPOSAL}"]`]);
  });

  it('rejects a manifest carrying a proposed menu id, even an empty one', () => {
    // The **empty** array is the case worth writing down: an id contributing nothing is still
    // the id in the manifest, and VS Code still rejects it with an error against the extension.
    for (const items of [[], [{ command: 'x' }]]) {
      const smuggled = {
        ...committed,
        contributes: { ...committed.contributes, menus: { ...committed.contributes.menus, 'diffEditor/gutter/hunk': items } },
      };
      expect(stableProblems(smuggled)).toEqual(['menu "diffEditor/gutter/hunk" is a proposed id (REQ-PKG-028)']);
      expect(checkMenuContributions({ manifest: smuggled }).map(([rule]) => rule)).toContain('REQ-PKG-028');
    }
  });

  it('accepts the committed manifest', () => {
    expect(stableProblems(committed)).toEqual([]);
    for (const id of PROPOSED_MENU_IDS) expect(committed.contributes.menus[id]).toBeUndefined();
  });
});

describe('UT-DIF-076 — no proposed API, and nothing left that builds one', () => {
  it('has no script, runner label or release step for a proposed-API variant', () => {
    const scripts = Object.keys(committed.scripts);
    expect(scripts.filter((name) => /proposed|variants/.test(name))).toEqual([]);
    expect(read('.vscode-test.mjs')).not.toMatch(/label: 'proposed'|--enable-proposed-api/);
    expect(read('tools/release-local.mjs')).not.toMatch(/test:proposed/);
    expect(existsSync(new URL('../tools/package-proposed.mjs', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../tests/integration/proposed', import.meta.url))).toBe(false);
  });
});
