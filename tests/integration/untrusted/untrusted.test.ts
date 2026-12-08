import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api } from '../support/harness';

/**
 * The `untrusted` label — and why it cannot yet test what it is named for.
 *
 * @covers REQ-TST-020, REQ-TST-027
 *
 * REQ-TST-020 defines a configuration whose purpose is workspace trust, and WP-0.9 built
 * it: a separate user-data directory and its own fixture workspace. Running it for the
 * first time here shows it has never been able to do its job. `@vscode/test-electron`
 * appends `--disable-workspace-trust` to every launch, hardcoded in `runTest.js` before a
 * caller's `launchArgs` are added, and that flag makes *every* workspace trusted. There is
 * no counterpart flag, and no API to un-trust a workspace from inside the host.
 *
 * So REQ-ARC-041's real acceptance — that committing is refused when the user has not
 * trusted the workspace — cannot be asserted from tier 2 with this runner.
 *
 * Nor from tier 3, which was the standing assumption until it was checked:
 * `vscode-extension-tester` hardcodes the same flag, with no hook to reach it and no
 * setting that overrides it. `tests/ui/workspace-trust.test.js` is that runner's canary.
 * The requirement is blocked at every tier this project runs.
 *
 * REQ-TST-027 is the requirement that says so, and that this canary must exist. Note what
 * it does *not* say: a canary may not claim coverage of the requirement it is waiting on,
 * so nothing here is tagged REQ-ARC-041.
 *
 * What is here instead is a canary, not a placeholder. It asserts the limitation, so the
 * day the runner stops forcing trust this suite goes red and the real test can be written.
 * A test that says "trust is untested and here is why" is worth more than a green one that
 * implies otherwise.
 */
describe('IT-TST-020 — the untrusted configuration', function () {
  this.timeout(30_000);

  it('is forced trusted by the runner, which is the limitation', () => {
    assert.equal(
      vscode.workspace.isTrusted,
      true,
      'the runner no longer forces trust — write the real REQ-ARC-041 test and delete this',
    );
  });

  it('still exercises a second workspace shape: the extension activates and discovers it', async () => {
    const { repositories } = await api();
    assert.equal(repositories.all.length, 1, 'the fixture repository should be discovered');
  });
});
