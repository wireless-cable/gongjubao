import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, fileRows, git, quiesce } from '../support/harness';

/**
 * Every comparison the Changes menu offers, invoked the way the menu invokes it.
 *
 * @covers REQ-CMT-022, REQ-CMT-025, REQ-DIF-001
 *
 * The failure to rule out: "Show Diff" and "Show Staged Version" failing with an unexpected
 * error, with every diff option of the right-click menu failing except Compare with Branch,
 * Tag or Revision. Every command here opens what it should, across eight routes: one argument
 * and two, with the file already open, and with nothing closed between commands so a document
 * collision would have somewhere to happen.
 *
 * This pins what each *command* opens. The click itself is `E2E-CMT-022`'s job.
 */
describe('IT-CMT-022 — the comparison menu opens what it says', function () {
  this.timeout(60_000);

  /** The tabs on screen, as the pair of revisions each one is showing. */
  const opened = (): string[] => vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.map((tab) => {
      const input = tab.input as { original?: vscode.Uri; modified?: vscode.Uri; uri?: vscode.Uri };
      const side = (uri: vscode.Uri): string =>
        uri.scheme === 'file' ? 'working' : new URLSearchParams(uri.query).get('rev') ?? 'index';
      if (input?.original && input?.modified) return `${side(input.original)}↔${side(input.modified)}`;
      if (input?.uri) return side(input.uri);
      return `other:${tab.label}`;
    }));

  /**
   * What each command must put on screen. `HEAD` and `index` are this extension's own
   * documents; `working` is the file itself.
   */
  const EXPECTED: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['gongjubao.showDiff', ['index↔working']],
    // One three-pane tab (REQ-DIF-030, section 8.5), not two diffs.
    ['gongjubao.compareThreeVersions', ['other:Three versions of README.md']],
    ['gongjubao.compareWithStaged', ['index↔working']],
    ['gongjubao.compareStagedWithHead', ['HEAD↔index']],
    ['gongjubao.compareStagedWithLocal', ['index↔working']],
    ['gongjubao.showStagedVersion', ['index']],
    ['gongjubao.showLocalVersion', ['working']],
  ];

  const changedFile = async (): Promise<unknown> => {
    const extension = await api();
    write('README.md', '# changed, so there is something to compare\n');
    await waitFor(() => fileRows(extension.changes).length > 0, 'the changed file', 30_000);
    return fileRows(extension.changes).find((row) => row.entry?.path?.endsWith('README.md'));
  };

  beforeEach(async () => reset());

  it('opens the right pair of versions for each entry, from an unstaged row', async () => {
    const node = await changedFile();
    for (const [command, expected] of EXPECTED) {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      // Two arguments, because that is what a tree context menu passes: the item, and the
      // selection it belongs to. A command reading the second as a list of revisions would
      // resolve a different target than the one the user right-clicked.
      await vscode.commands.executeCommand(command, node, [node]);
      // A webview tab joins the tab list a beat after the command returns; a diff is there at once.
      await waitFor(() => opened().length > 0, `${command} to open something`);
      assert.deepEqual(opened(), expected, command);
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('opens the same pairs from a staged row', async () => {
    const node = await changedFile();
    const extension = await api();
    await vscode.commands.executeCommand('gongjubao.stage', node);
    await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.side === 'staged'),
      'the staged row', 30_000);
    const staged = fileRows(extension.changes).find((row) => row.entry?.side === 'staged');

    // The same comparisons, because the *file* has the same three versions either way. A
    // command that resolved its sides from the row's section rather than from the file would
    // differ here, and nothing said which it did.
    for (const [command, expected] of EXPECTED) {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand(command, staged, [staged]);
      await waitFor(() => opened().length > 0, `${command} to open something`);
      assert.deepEqual(opened(), expected, `${command} (staged row)`);
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('opens the diff when a row is clicked, and which diff depends on the section', async () => {
    // REQ-CMT-025: a file selected in the commit window goes directly to the diff, where changes
    // and lines can be chosen to stage.
    // The row's `command` was `vscode.open`, so a click opened the source and the diff was one
    // more click away — past the only thing the Commit window exists to reach.
    //
    // Driven through the tree item rather than by naming a command, because *which* command
    // the row carries is the thing under test.
    const extension = await api();
    await changedFile();
    const unstaged = fileRows(extension.changes).find((row) => row.entry?.side === 'unstaged')!;
    const item = extension.changes.getTreeItem(unstaged);
    assert.equal(item.command?.command, 'gongjubao.showDiff',
      'an unstaged row must open index ↔ working');

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
    assert.deepEqual(opened(), ['index↔working']);

    await vscode.commands.executeCommand('gongjubao.stage', unstaged);
    await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.side === 'staged'),
      'the staged row', 30_000);
    const staged = fileRows(extension.changes).find((row) => row.entry?.side === 'staged')!;
    const stagedItem = extension.changes.getTreeItem(staged);
    // A staged row's two interesting versions are HEAD and the index — the change that is
    // about to be committed — not the edit that has not been staged.
    assert.equal(stagedItem.command?.command, 'gongjubao.compareStagedWithHead');

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand(
      stagedItem.command!.command, ...(stagedItem.command!.arguments ?? []));
    assert.deepEqual(opened(), ['HEAD↔index']);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('opens a comparison whose document is already an editor', async () => {
    // The collision route: a click on the file — which opens it — and only then
    // asked for the diff, so the working-tree side was already on screen. Every earlier
    // attempt at this closed the editors first, which is exactly what hides it.
    const node = await changedFile();
    await vscode.window.showTextDocument(vscode.Uri.file(`${(await api()).repositories.all[0]!.root}/README.md`));
    await vscode.commands.executeCommand('gongjubao.showDiff', node, [node]);
    assert.deepEqual(opened(), ['index↔working']);

    // And again with the *index* side already open, which `Show Staged Version` leaves behind.
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('gongjubao.showStagedVersion', node, [node]);
    await vscode.commands.executeCommand('gongjubao.showDiff', node, [node]);
    assert.ok(opened().includes('index↔working'), `after Show Staged Version: ${opened().join(', ')}`);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('opens a conflicted row in the merge view, from a click and from the three-way entry', async () => {
    // Without the fix a click on a conflicted row opened a diff, and Compare HEAD, Staged and
    // Local Version opened a garbled three columns with the markers in Local. Both must reach
    // the three-way merge resolver (REQ-CNF-010) instead.
    const ours = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    write('both.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'n2-other');
    write('both.txt', 'other\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'other');
    git('checkout', '-q', ours);
    write('both.txt', 'mine\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'mine');
    try { git('merge', 'n2-other'); } catch { /* conflicting is the point */ }
    const extension = await api();
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
    await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.status === 'conflicted'),
      'the conflicted row', 30_000);
    const row = fileRows(extension.changes).find((r) => r.entry?.status === 'conflicted')!;

    // Closing the merge view asks *Exit without applying?*; the test host refuses dialogs, and an
    // unanswered one reopens the view, so the answer is given here.
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    window.showWarningMessage = async () => 'Exit';
    try {
      const item = extension.changes.getTreeItem(row);
      assert.equal(item.command?.command, 'gongjubao.openMergeEditor', 'a conflicted row must open the merge view');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
      await waitFor(() => opened().length > 0, 'the merge view');
      assert.deepEqual(opened(), ['other:Merge both.txt']);

      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('gongjubao.compareThreeVersions', row, [row]);
      await waitFor(() => opened().length > 0, 'the merge view from the three-way entry');
      assert.deepEqual(opened(), ['other:Merge both.txt']);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    } finally {
      window.showWarningMessage = warn;
      for (const args of [['merge', '--abort'], ['branch', '-D', 'n2-other']]) {
        try { git(...args); } catch { /* already so */ }
      }
    }
  });
});
