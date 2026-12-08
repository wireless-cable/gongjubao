import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git } from '../support/harness';
import { operationsPopup } from '../../../src/core/commands/operations-popup';
import { findConflicts, parseBindings } from '../../../src/core/commands/keys';
import { parseStatus, conflictedEntries } from '../../../src/core/repository/status';

/**
 * The keybindings and the operations popup, in a running extension host.
 *
 * @covers REQ-CMD-020
 * @covers REQ-CMD-030
 * @covers REQ-CMD-031
 *
 * The manifest assertions live at tier 1; what can only be checked here is that the commands
 * every binding and popup row names are **actually registered** by this build, and that the
 * popup's contents follow a repository that really is mid-rebase.
 */
describe('IT-CMD-030 — the keymap and the popup, against a live build', function () {
  this.timeout(60_000);

  const quietly = (...args: string[]): void => {
    try {
      git(...args);
    } catch {
      // Nothing of that kind to undo.
    }
  };

  afterEach(() => {
    quietly('rebase', '--abort');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'topic');
  });

  it('registers every command the keymap binds', async () => {
    // A binding for a command the build does not register is a key the user presses to no
    // effect — and the manifest cannot tell, because it declares both halves itself.
    const extension = vscode.extensions.getExtension('wireless-cable.gongjubao');
    assert.ok(extension, 'the extension is installed');
    const bindings: Array<{ command: string; when?: string }> =
      extension.packageJSON.contributes.keybindings;
    const registered = new Set(await vscode.commands.getCommands(true));

    const missing = bindings
      .map((binding) => binding.command)
      .filter((command) => command.startsWith('gongjubao.') && !registered.has(command));
    assert.deepEqual(missing, [], 'every bound command exists');
  });

  it('scopes every binding to one of this extension\'s views or a free editor key, with no profile left', async () => {
    // REQ-CMD-031, read from the installed manifest rather than the source tree — this is the
    // copy VS Code actually loaded. The keymap profile is withdrawn (REQ-CMD-030), so a key
    // is allowed only inside this extension's own views.
    const extension = vscode.extensions.getExtension('wireless-cable.gongjubao');
    const bindings: Array<{ key: string; command: string; when?: string }> =
      extension!.packageJSON.contributes.keybindings;
    // Or an editor key measured free, which the case below holds to this VS Code's defaults.
    const unscoped = bindings.filter((binding) => !/\bfocusedView == gongjubao\.|\bactiveWebviewPanelId == '?gongjubao\./.test(binding.when ?? '')
      && !(['ctrl+alt+a', 'ctrl+alt+z', 'ctrl+alt+shift+a'].includes(binding.key) && (binding.when ?? '').startsWith('editorTextFocus')));
    assert.deepEqual(unscoped.map((binding) => binding.key), []);
    // The installed manifest declares no setting under `gongjubao.keymap.`.
    const contributed = [extension!.packageJSON.contributes.configuration].flat()
      .flatMap((section: { properties?: Record<string, unknown> }) => Object.keys(section.properties ?? {}));
    assert.ok(contributed.length > 0, 'the manifest declares settings');
    assert.deepEqual(contributed.filter((key) => key.startsWith('gongjubao.keymap.')), [], 'the profile setting is gone');
  });

  it('takes no editor key VS Code already uses, against the defaults this VS Code ships', async () => {
    // REQ-CMD-031: the editor keys are allowed only because they are free, as measured
    // (tools/keymap.test.mjs, FREE_IN_EDITOR). This holds the claim to the running
    // VS Code, so a release that takes one of them fails here rather than in a user's editor.
    // Against the defaults themselves: VS Code's own bindings rank below ours, so `conflicts()` (what the user is
    // told) leaves them out, but REQ-CMD-031's claim is that the editor keys are free, not merely that ours win.
    const keys = (await api()).keys;
    const defaults = await keys.defaults();
    assert.ok(defaults.length > 100, 'the control: the defaults were read');
    const ours = parseBindings(JSON.stringify((vscode.extensions.getExtension('wireless-cable.gongjubao')?.packageJSON as { contributes: { keybindings: unknown } }).contributes.keybindings));
    const clashes = findConflicts(ours, defaults)
      .filter((conflict) => conflict.ours.when?.startsWith('editorTextFocus'))
      .map((conflict) => `${conflict.ours.key} ${conflict.ours.command} / ${conflict.other.command}`);
    assert.deepEqual(clashes, []);
  });

  it('opens the operations popup from the palette, which is its only way in now', async () => {
    // Alt+\` went with the keymap profile (REQ-CMD-030 withdrawn), so the command is the way.
    // The picker is answered "dismissed" at once; what is asserted is that it was offered, with rows.
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    let offered = -1;
    window.showQuickPick = async (items: readonly unknown[] | Promise<readonly unknown[]>) => {
      offered = (await items).length;
      return undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.operationsPopup');
    } finally {
      window.showQuickPick = pick;
    }
    assert.ok(offered > 0, `the popup offered ${offered} rows`);
  });

  it('registers every command the popup can offer', async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    const everything = operationsPopup({
      operation: 'rebase', dirty: true, conflicted: true,
      hasFile: true, hasCommits: true, hasUpstream: true,
    });
    assert.ok(everything.length > 0, 'the control: the popup produced entries at all');
    for (const entry of everything) {
      assert.ok(registered.has(entry.command), `${entry.command} is registered`);
    }
  });

  it('puts the rebase first when the repository really is mid-rebase', async () => {
    // The acceptance's second half, driven by a conflict git actually produced rather than by
    // a hand-set flag.
    await reset();
    write('k.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'topic');
    write('k.txt', 'topic\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'topic');
    git('checkout', '-q', 'main');
    write('k.txt', 'main\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'main');
    git('checkout', '-q', 'topic');
    quietly('rebase', 'main');

    const status = parseStatus(git('status', '--porcelain=v2', '-z').split('\0').filter(Boolean));
    const conflicted = conflictedEntries(status).length;
    assert.ok(conflicted > 0, 'the control: the rebase really did stop on a conflict');

    const entries = operationsPopup({
      operation: 'rebase',
      dirty: true,
      conflicted: conflicted > 0,
      hasFile: false,
      hasCommits: true,
      hasUpstream: false,
    });
    assert.equal(entries[0]?.label, 'Continue Rebase');
    assert.equal(entries[1]?.label, 'Skip or Abort Rebase');
    assert.ok(entries.some((entry) => entry.label === 'Resolve Conflicts…'));
  });
});
