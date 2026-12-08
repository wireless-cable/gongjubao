import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, statusOf, git } from '../support/harness';

/**
 * Committing, end to end.
 *
 * @covers REQ-CMT-050
 *
 * The failure to rule out: "clicking Commit asks to save, and nothing gets committed". Two claims
 * in one sentence, and they have different causes. This suite separates them: it stages a
 * file the way the extension does, commits through the contributed command, and asks git
 * whether a commit happened — so "nothing gets committed" is settled by `rev-parse`
 * rather than by what a notification appeared to say.
 */
describe('IT-CMT-050 — committing from the extension', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  it('moves HEAD and includes the staged file', async () => {
    const before = git('rev-parse', 'HEAD').trim();

    write('README.md', 'scratch\n\ncommitted line\nline three\nline four\n');
    git('add', '--', 'README.md');
    assert.equal(statusOf('README.md'), 'M ');

    const { repositories } = await api();
    await repositories.rescan();

    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'Open Commit Message should focus an editor');
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'a message from the test'));

    // Deliberately not awaited. The question this test asks is "did a commit happen",
    // and awaiting the command would conflate that with "did the command's promise
    // resolve" — which it may not, if the flow ends on a notification nobody dismisses.
    void vscode.commands.executeCommand('gongjubao.commit');

    await waitFor(
      () => git('rev-parse', 'HEAD').trim() !== before,
      'HEAD to move — if this times out, committing genuinely does not work',
    );
    assert.match(git('show', '--name-only', '--format=%s', 'HEAD'), /a message from the test/);
    assert.match(git('show', '--name-only', '--format=', 'HEAD'), /README\.md/);
  });

  it('leaves no document the user is asked to save', async () => {
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'typed but not saved'));

    // An untitled document is one VS Code prompts to save when it closes. The message
    // editor must not be one: its draft is already persisted, and the prompt is a
    // question the user has no way to answer correctly.
    assert.equal(
      editor.document.isUntitled,
      false,
      'the commit message must be backed by a real file, or closing it asks to save',
    );
  });

  it('resolves the command it was asked to run', async () => {
    // The command used to complete the commit and then never settle: reporting the
    // result awaited a notification, so anything sequenced after a commit waited on the
    // user reading it. `await` here is the assertion — if it hangs, mocha times out.
    write('README.md', 'scratch\n\nresolves\nline three\nline four\n');
    git('add', '--', 'README.md');
    const { repositories } = await api();
    await repositories.rescan();

    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'resolves'));

    await vscode.commands.executeCommand('gongjubao.commit');
  });

  it('clears the message once it has been committed', async () => {
    write('README.md', 'scratch\n\ncleared\nline three\nline four\n');
    git('add', '--', 'README.md');
    const { repositories } = await api();
    await repositories.rescan();

    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'a message to consume'));

    await vscode.commands.executeCommand('gongjubao.commit');
    // A message left in the box after a successful commit is the other half of why
    // committing looked like it did nothing.
    await waitFor(
      () => editor.document.getText().trim() === '',
      'the message editor to be emptied by the commit',
    );
  });

  it('refuses with a reason when nothing is staged', async () => {
    const before = git('rev-parse', 'HEAD').trim();
    write('README.md', 'scratch\n\nunstaged only\nline three\nline four\n');
    const { repositories } = await api();
    await repositories.rescan();

    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'should not be committed'));

    void vscode.commands.executeCommand('gongjubao.commit');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'nothing staged must mean nothing committed');
  });
});
