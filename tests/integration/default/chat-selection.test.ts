import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * IT-DIF-106 — Add Selection to Chat attaches the working-tree file at the selected lines.
 *
 * @covers REQ-DIF-106
 *
 * The side-by-side view is a webview, so chat's automatic chip cannot see its selection; the command hands it over through
 * `workbench.action.chat.open`'s `attachFiles`. Stubbed here for that one command (every other command runs), so what
 * is asserted is the call: the working-tree file's URI and a plain 1-based IRange, which a probe found is the shape
 * that gives the chip `README.md:2-5`. The page's selection is posted as the page posts it.
 */
describe('IT-DIF-106 — Add Selection to Chat attaches the working-tree file at the selected lines', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => reset());

  const sideBySideTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.sideBySideDiff'));

  /** The chat command's calls, with the real `executeCommand` for everything else. */
  const stubChat = () => {
    const commands = vscode.commands as unknown as { executeCommand: (command: string, ...rest: unknown[]) => Thenable<unknown> };
    const real = commands.executeCommand;
    const calls: unknown[][] = [];
    commands.executeCommand = (command: string, ...rest: unknown[]) => {
      if (command === 'workbench.action.chat.open') { calls.push(rest); return Promise.resolve(undefined); }
      return real.call(vscode.commands, command, ...rest);
    };
    return { calls, restore: () => { commands.executeCommand = real; } };
  };

  it('a working-tree selection: that file, its lines, a plain 1-based range; a selection on the other side: the lines it maps to', async () => {
    write('chat.txt', 'one\ntwo\nthree\nfour\nfive\nsix\n');
    git('add', 'chat.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'chat: a file');
    // The working tree inserts a line at the top: the staged line 2 (as HEAD's) is working-tree line 3.
    write('chat.txt', 'zero\none\ntwo\nthree\nfour\nfive\nsix\n');
    const extension = await api();
    const chat = stubChat();
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', vscode.Uri.file(join(root(), 'chat.txt')));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        // Lines 2–5 (0-based 1–4) of the working-tree column, the right one.
        await extension.sideBySide.receive({ kind: 'selection', pane: 1, from: 1, to: 4 });
        await vscode.commands.executeCommand('gongjubao.diffView.addSelectionToChat');
        await waitFor(() => chat.calls.length === 1, 'the chat command');
        const [args] = chat.calls[0] as [{ attachFiles: { uri: vscode.Uri; range?: Record<string, number> }[] }];
        assert.equal(args.attachFiles.length, 1);
        const [attached] = args.attachFiles;
        assert.equal(attached?.uri.fsPath, join(root(), 'chat.txt'), 'the working-tree file');
        // Line 5 is "four": past its last character is column 5.
        assert.deepEqual(attached?.range, { startLineNumber: 2, startColumn: 1, endLineNumber: 5, endColumn: 5 });
        assert.equal(Object.getPrototypeOf(attached?.range), Object.prototype, 'a plain object, not a vscode.Range');

        // The staged column's lines 2–3 (0-based 1–2) are the working tree's 3–4.
        await extension.sideBySide.receive({ kind: 'selection', pane: 0, from: 1, to: 2 });
        await vscode.commands.executeCommand('gongjubao.diffView.addSelectionToChat');
        await waitFor(() => chat.calls.length === 2, 'the second call');
        const [second] = chat.calls[1] as [{ attachFiles: { uri: vscode.Uri; range?: Record<string, number> }[] }];
        assert.deepEqual(second.attachFiles[0]?.range, { startLineNumber: 3, startColumn: 1, endLineNumber: 4, endColumn: 6 });
      });
    } finally {
      chat.restore();
    }
  });

  it('binds a key no default binding takes', async () => {
    const ours = (vscode.extensions.getExtension('wireless-cable.gongjubao')?.packageJSON as { contributes: { keybindings: { key: string; mac?: string; command: string }[] } })
      .contributes.keybindings.find((binding) => binding.command === 'gongjubao.diffView.addSelectionToChat');
    assert.ok(ours, 'no keybinding for Add Selection to Chat');
    const defaults = (await vscode.workspace.openTextDocument(vscode.Uri.parse('vscode://defaultsettings/keybindings.json'))).getText();
    // The control: the defaults were read (Open Chat's own key is in them).
    assert.match(defaults, /"command": "workbench\.action\.chat\.open"/);
    const taken = [...defaults.matchAll(/"key": "([^"]+)",\s*"command": "([^"]+)"/g)].filter((match) => match[1] === ours.key);
    assert.deepEqual(taken.map((match) => match[2]), [], `${ours.key} is also bound by default`);
  });
});
