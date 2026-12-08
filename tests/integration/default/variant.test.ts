import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';

/**
 * IT-DIF-076 — no proposed API, and staging by block or selection reachable without one.
 *
 * @covers REQ-DIF-076, REQ-PKG-026
 *
 * Was IT-TST-056, the stable half of a test of two build variants. The proposed-API variant
 * is retired: the side-by-side diff stages and discards by block in the stable
 * build. What this checked of the stable variant is what REQ-DIF-076 asks of the one build —
 * no proposal, no proposed menu id, and the staging commands registered without them.
 */
describe('IT-DIF-076 — the build uses no proposed API, and stages without one', function () {
  this.timeout(30_000);

  const extension = vscode.extensions.getExtension('wireless-cable.gongjubao');

  it('declares no API proposal (REQ-PKG-026)', () => {
    assert.equal(
      extension?.packageJSON.enabledApiProposals,
      undefined,
      'the manifest declares an API proposal, which REQ-PKG-026 forbids',
    );
  });

  it('contributes neither diff gutter toolbar, which are proposed ids', () => {
    const menus = extension?.packageJSON.contributes?.menus ?? {};
    for (const id of ['diffEditor/gutter/hunk', 'diffEditor/gutter/selection']) {
      assert.equal(
        menus[id],
        undefined,
        `${id} is a proposed id: in a build without the proposal VS Code drops it with an`
        + ' error the user sees and cannot act on',
      );
    }
  });

  it('reaches staging by selection with no toolbar to reach it from', async () => {
    const commands = await vscode.commands.getCommands(true);
    // REQ-DIF-049's gesture and the hunk it falls back to. If the only way to these were a
    // proposed toolbar, the parity rule would be broken and this is where it shows.
    for (const command of [
      'gongjubao.stageSelectedRanges',
      'gongjubao.stageChange',
      'gongjubao.rollbackChange',
    ]) {
      assert.ok(commands.includes(command), `${command} is not registered in the stable variant`);
    }

    // And a stable route to it exists in the manifest: the line-number context menu, which
    // needs no proposal. Asserting the command alone would pass for a command a user has no
    // way to invoke.
    //
    // Tightened by WP-5.42: it accepted either command until REQ-DIF-049 made the
    // *selection* the primary gesture, which the hunk command does not satisfy.
    const lineNumber = extension?.packageJSON.contributes?.menus?.['editor/lineNumber/context'] ?? [];
    assert.ok(
      lineNumber.some((item: { command?: string }) => item.command === 'gongjubao.stageSelectedRanges'),
      'no stable menu route reaches staging by selection — the capability would exist only'
      + ' from a proposed toolbar, which REQ-ARC-014 forbids',
    );
  });
});
