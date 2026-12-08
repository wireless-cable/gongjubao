import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, git } from '../support/harness';

/**
 * IT-CMT-084 — the message view between Changes and History.
 *
 * @covers REQ-CMT-084
 *
 * The view is a webview; tier 2 cannot type into it, so the page's messages are sent to the
 * provider as the page sends them (`receive`) and what it would be told is read from what the
 * provider posts. The view and the message editor tab edit one message: each side's change is
 * checked from the other side.
 */
describe('IT-CMT-084 — the message view between Changes and History', function () {
  this.timeout(60_000);

  type Posted = { type: string; text?: string; amend?: boolean; signedOff?: boolean; subjectLength?: number };
  type View = { receive(message: unknown): Promise<void>; posted: Posted[] };
  // Read through a cast, so this file compiles before the view exists (shown failing first).
  const view = async (): Promise<View> => ((await api()) as unknown as { messageView: View }).messageView;
  const last = (posted: Posted[]): Posted | undefined => [...posted].reverse().find((each) => each.type === 'state');

  beforeEach(async () => {
    await reset();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await (await view()).receive({ type: 'edit', text: '' });
  });

  it('is contributed between Changes and History in the Commit container, as a webview', () => {
    const manifest = vscode.extensions.all.find((each) => each.packageJSON?.name === 'gongjubao')?.packageJSON;
    // A view never shown (`when: false`) is not one of the container's sections.
    const views = ((manifest?.contributes?.views?.['gongjubao-commit'] ?? []) as { id: string; type?: string; when?: string }[])
      .filter((each) => each.when !== 'false');
    // The Compare view (REQ-DIF-114) sits under Changes, shown only while a comparison is open.
    assert.deepEqual(views.map((each) => each.id), ['gongjubao.changes', 'gongjubao.compare', 'gongjubao.message', 'gongjubao.history']);
    assert.equal(views[2]?.type, 'webview');
  });

  it('keeps what is typed across a refresh, and the editor tab shows the same message', async () => {
    const message = await view();
    await vscode.commands.executeCommand('gongjubao.message.focus');
    await message.receive({ type: 'edit', text: 'Split the lexer\n\nThe tokens move.' });
    // A refresh: the repositories rescanned and the page reloaded, which asks for its state again.
    await (await api()).repositories.rescan();
    message.posted.length = 0;
    await message.receive({ type: 'ready' });
    const state = last(message.posted);
    assert.equal(state?.text, 'Split the lexer\n\nThe tokens move.', JSON.stringify(message.posted));
    assert.equal(state?.subjectLength, 15);
    // The tab opens on the same message, and its edits reach the view.
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.equal(editor?.document.getText(), 'Split the lexer\n\nThe tokens move.');
    await editor?.edit((builder) => builder.insert(new vscode.Position(0, 0), 'Now: '));
    await waitFor(() => last(message.posted)?.text === 'Now: Split the lexer\n\nThe tokens move.', `the view to follow the tab: ${JSON.stringify(last(message.posted))}`);
  });

  it('saves the tab no more often than typing in the tab does', async () => {
    // Typing in the tab saves on a debounce (400 ms, at most every 2 s): a save runs every save
    // participant there is, formatters and other extensions' onWillSave included. The view's
    // keystrokes reach the same document and must take the same debounce, not a save each.
    const message = await view();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const document = vscode.window.activeTextEditor?.document;
    assert.ok(document);
    let saves = 0;
    const counting = vscode.workspace.onDidSaveTextDocument((saved) => { if (saved === document) saves += 1; });
    try {
      let text = '';
      for (const key of 'Typed key by key') {
        text += key;
        await message.receive({ type: 'edit', text });
      }
      assert.equal(document.getText(), 'Typed key by key');
      assert.ok(saves <= 1, `${saves} saves for 16 keystrokes`);
      await waitFor(() => !document.isDirty, 'the debounced save leaves the document clean');
    } finally {
      counting.dispose();
    }
  });

  it('keeps Amend and Sign-off in step with their commands, both ways', async () => {
    const message = await view();
    await message.receive({ type: 'edit', text: 'draft' });
    await message.receive({ type: 'signOff' });
    await waitFor(() => last(message.posted)?.signedOff === true, `Sign-off on: ${JSON.stringify(last(message.posted))}`);
    assert.equal(last(message.posted)?.text, 'draft', 'the box ticked, the text as typed');
    await vscode.commands.executeCommand('gongjubao.removeSignOff');
    await waitFor(() => last(message.posted)?.signedOff === false, 'Remove Sign-off reaches the box');
    const head = git('log', '-1', '--format=%B').trim();
    await vscode.commands.executeCommand('gongjubao.toggleAmend');
    await waitFor(() => last(message.posted)?.amend === true, 'Amend reaches the box');
    assert.equal(last(message.posted)?.text, head, 'amending shows the last commit\'s message');
    await message.receive({ type: 'amend' });
    await waitFor(() => last(message.posted)?.amend === false, 'and the box turns it off');
    assert.equal(last(message.posted)?.text, 'draft', 'the draft comes back');
  });

  it('leaves the tab closed while typing in the view, its document still loaded', async () => {
    // VS Code opens every dirty file that has no editor, 800 ms after it turns dirty (its
    // TextFileEditorTracker). The tab's document outlives the tab (the model is kept), and the view's
    // keystrokes edited it, dirty until the debounced save: typing for more than 800 ms opened the tab.
    const message = await view();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const loaded = vscode.workspace.textDocuments.some((each) => each.uri.fsPath.endsWith('gongjubao/COMMIT_EDITMSG'));
    assert.ok(loaded, 'the control: the closed tab\'s document is still loaded');
    const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).map((tab) => tab.label);
    // A key on every poll (50 ms apart, inside the 400 ms debounce) for two seconds, or until a tab opens.
    let text = '';
    const start = Date.now();
    await waitFor(async () => {
      text += 'x';
      await message.receive({ type: 'edit', text });
      return tabs().length > 0 || Date.now() - start > 2_000;
    }, 'two seconds of typing');
    assert.deepEqual(tabs(), [], 'typing in the view opened the editor tab');
    assert.equal(last(message.posted)?.text, text);
  });

  it('commits with the message typed in it, without the editor tab', async () => {
    write('README.md', 'scratch\n\nfrom the message view\n');
    git('add', '--', 'README.md');
    await (await api()).repositories.rescan();
    const before = git('rev-parse', 'HEAD').trim();
    const message = await view();
    await message.receive({ type: 'edit', text: 'From the message view' });
    await message.receive({ type: 'commit' });
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'From the message view');
    // In grouped runs one tab can be there. Named in the message, should it happen again.
    const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs);
    assert.equal(tabs.length, 0, `no tab was opened: ${JSON.stringify(tabs.map((tab) => ({ label: tab.label, dirty: tab.isDirty, input: tab.input && (tab.input as { uri?: vscode.Uri; viewType?: string }).uri?.toString() || (tab.input as { viewType?: string })?.viewType })))}`);
    await waitFor(() => last(message.posted)?.text === '', 'the box empties after the commit');
  });
});
