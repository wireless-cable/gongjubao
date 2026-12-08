import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * IT-DIF-107 — Toggle Word Wrap: a session override for the diff and merge tabs that never writes the setting.
 * 
 *
 * @covers REQ-DIF-107
 *
 * The side-by-side tab's posts are watched by wrapping its `postWrap`; the page is not needed for what the host
 * decides. Alt+Z's command turns the tab the other way and back, writes no `editor.wordWrap` at any scope, a
 * change to `editor.wordWrapColumn` drops the override (the tab is told the setting again), a `[plaintext]` setting
 * reaches a `.txt` file, and the startup notice finds no conflict for Alt+Z: VS Code's own Toggle Word Wrap, whose
 * default binding has no `when`, is the one ours stands in for.
 */
describe('IT-DIF-107 — Toggle Word Wrap is a session override that never writes editor.wordWrap', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    const editor = vscode.workspace.getConfiguration('editor');
    await editor.update('wordWrapColumn', undefined, vscode.ConfigurationTarget.Global);
    await vscode.workspace.getConfiguration('editor', { languageId: 'plaintext' }).update('wordWrap', undefined, vscode.ConfigurationTarget.Global, true);
    await reset();
  });

  const sideBySideTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.sideBySideDiff'));
  const written = () => {
    const inspected = vscode.workspace.getConfiguration('editor').inspect('wordWrap');
    return [inspected?.globalValue, inspected?.workspaceValue, inspected?.workspaceFolderValue].filter((value) => value !== undefined);
  };

  it('turns the tab the other way and back, writes nothing, and a settings change or a [plaintext] setting takes over', async () => {
    write('wrap.txt', 'one\ntwo\n');
    git('add', 'wrap.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'wrap: a file');
    write('wrap.txt', 'one\nTWO\n');
    const extension = await api();
    const posts: { mode: string; column: number }[] = [];
    const real = extension.sideBySide.postWrap.bind(extension.sideBySide);
    extension.sideBySide.postWrap = (wrap) => { posts.push(wrap); real(wrap); };
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', vscode.Uri.file(join(root(), 'wrap.txt')));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        // The control: the setting is off where this runs, and nothing was written before.
        assert.equal(vscode.workspace.getConfiguration('editor').get('wordWrap'), 'off');
        assert.deepEqual(written(), []);
        const toggle = async (count: number) => {
          await vscode.commands.executeCommand('gongjubao.diffView.toggleWordWrap');
          await waitFor(() => posts.length >= count, `post ${count}`);
          return posts[count - 1];
        };
        let at = posts.length;
        assert.deepEqual(await toggle(++at), { mode: 'on', column: 80 }, 'Alt+Z did not wrap an unwrapped tab');
        assert.deepEqual(await toggle(++at), { mode: 'off', column: 80 }, 'Alt+Z again did not unwrap it');
        assert.deepEqual(await toggle(++at), { mode: 'on', column: 80 });
        assert.deepEqual(written(), [], 'Toggle Word Wrap wrote editor.wordWrap');
        // A change to either setting drops the override: the tab is told the setting, off, at the new column.
        await vscode.workspace.getConfiguration('editor').update('wordWrapColumn', 33, vscode.ConfigurationTarget.Global);
        await waitFor(() => posts.length > at && posts.at(-1)?.column === 33, 'the post after the setting changed');
        assert.deepEqual(posts.at(-1), { mode: 'off', column: 33 }, 'the override outlived a change to the setting');
        at = posts.length;
        // The file's language decides, `[plaintext]` here.
        await vscode.workspace.getConfiguration('editor', { languageId: 'plaintext' }).update('wordWrap', 'bounded', vscode.ConfigurationTarget.Global, true);
        await waitFor(() => posts.length > at && posts.at(-1)?.mode === 'bounded', 'the [plaintext] setting to reach the .txt tab');
        assert.deepEqual(posts.at(-1), { mode: 'bounded', column: 33 });
        // Alt+Z on a file whose setting wraps turns it off, then back to the setting's own mode.
        at = posts.length;
        assert.deepEqual(await toggle(++at), { mode: 'off', column: 33 });
        assert.deepEqual(await toggle(++at), { mode: 'bounded', column: 33 });
      });
    } finally {
      extension.sideBySide.postWrap = real;
    }
  });

  it('binds Alt+Z in the three tabs only, where no default binding takes it', async () => {
    const bindings = (vscode.extensions.getExtension('wireless-cable.gongjubao')?.packageJSON as { contributes: { keybindings: { key: string; command: string; when?: string }[] } })
      .contributes.keybindings.filter((binding) => binding.command === 'gongjubao.diffView.toggleWordWrap');
    assert.deepEqual(bindings.map((binding) => [binding.key, binding.when]), [
      ['alt+z', "activeWebviewPanelId == 'gongjubao.sideBySideDiff'"],
      ['alt+z', "activeWebviewPanelId == 'gongjubao.threeWay'"],
      ['alt+z', "activeWebviewPanelId == 'gongjubao.mergeEditor'"],
    ]);
    const extension = await api();
    // The control: VS Code's own Alt+Z (Toggle Word Wrap in a text editor, with no `when`) is among the defaults read;
    // it ranks below an extension's binding, so in our tabs ours runs and it is no conflict (REQ-DIF-055).
    assert.ok((await extension.keys.defaults()).some((binding) => binding.key === 'alt+z' && binding.command === 'editor.action.toggleWordWrap'),
      'the defaults hold no alt+z for editor.action.toggleWordWrap');
    const clashes = (await extension.keys.conflicts()).filter((conflict) => conflict.ours.command === 'gongjubao.diffView.toggleWordWrap');
    assert.deepEqual(clashes.map((conflict) => conflict.other.command), [], 'Alt+Z is taken by a default binding in our tabs');
  });
});
