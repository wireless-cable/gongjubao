import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { git } from '../support/harness';
import { fixBranchName } from '../../../src/core/branches/create';

/**
 * IT-BRN-014: git itself takes every name the New Branch box makes.
 *
 * @covers REQ-BRN-014
 *
 * UT-BRN-014 holds `fixBranchName` to a table; tier 1 may not spawn git, so this is where git is asked
 * about that table: each accepted name passes `git check-ref-format --branch`, and the control, each typed
 * text the function changes is one git refuses, so no row rewrites a name git would have taken.
 */
describe('IT-BRN-014 — git takes every fixed branch name', () => {
  const table = resolve(__dirname, '..', '..', '..', '..', '..', 'tools', 'fixtures', 'branch-name-fixes.json');
  const rows = JSON.parse(readFileSync(table, 'utf8')) as [string, string, string][];
  const takes = (name: string): boolean => {
    try { git('check-ref-format', '--branch', name); return true; } catch { return false; }
  };

  it('takes each accepted name, and refused each typed text that was changed', () => {
    assert.ok(rows.length > 20, `the table at ${table} was read`);
    for (const [typed, , accepted] of rows) {
      assert.equal(fixBranchName(typed, true), accepted, `the table's answer for ${JSON.stringify(typed)}`);
      assert.ok(takes(accepted), `git refuses ${JSON.stringify(accepted)}`);
      if (typed !== accepted) assert.ok(!takes(typed), `git takes ${JSON.stringify(typed)} as it is, so it needs no fixing`);
    }
  });
});
