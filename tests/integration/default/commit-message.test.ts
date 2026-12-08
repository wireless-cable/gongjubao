import * as assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, git, root } from '../support/harness';

/**
 * The message a commit is refused for, and then committed with.
 *
 * @covers REQ-CMT-050
 *
 * Without the fix: click Commit with no message, get "A commit message is
 * required", type one, click Commit — and get the same refusal again. Click a third time
 * and it commits, with the message that had already been typed. So the text was there and
 * the commit could not see it: the refusal path reopens the editor, and what the user
 * types afterwards has to be what the next commit reads.
 */
describe('IT-CMT-050 — the message the refusal asked for', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  it('does the same after a commit has already happened in this session', async () => {
    // The reported session had committed before. A successful commit clears the message
    // and the draft, so the second cycle starts from a document that has already been
    // opened, emptied and reopened — a different path from the first.
    write('README.md', 'scratch\n\nfirst\nline three\nline four\n');
    git('add', '--', 'README.md');
    const { repositories } = await api();
    await repositories.rescan();

    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const first = vscode.window.activeTextEditor;
    assert.ok(first);
    await first.edit((builder) => builder.insert(new vscode.Position(0, 0), 'first commit'));
    await vscode.commands.executeCommand('gongjubao.commit');
    const afterFirst = git('rev-parse', 'HEAD').trim();

    // Now the reported cycle, in a session that has already committed once.
    write('README.md', 'scratch\n\nsecond\nline three\nline four\n');
    git('add', '--', 'README.md');
    await repositories.rescan();

    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('rev-parse', 'HEAD').trim(), afterFirst, 'an empty message must not commit');

    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the refusal should have opened the message editor');
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'asdf'));

    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(
      () => git('rev-parse', 'HEAD').trim() !== afterFirst,
      'the second attempt to commit, in a session that had already committed',
    );
  });

  it('commits on the attempt after the message is typed, not the one after that', async () => {
    const before = git('rev-parse', 'HEAD').trim();
    write('README.md', 'scratch\n\nsecond attempt\nline three\nline four\n');
    git('add', '--', 'README.md');
    const { repositories } = await api();
    await repositories.rescan();

    // 1 — commit with nothing typed. Refused, and the editor is opened for us.
    await vscode.commands.executeCommand('gongjubao.commit');
    if (git('rev-parse', 'HEAD').trim() !== before) {
      // Windows-only, and the message is what says why: either the draft from an earlier case
      // survived `reset()`, or the document is not empty for a reason that does not reach
      // Linux. Printed rather than guessed at — this cannot be reproduced here.
      console.log(`DIAG empty-commit subject=${JSON.stringify(git('log', '-1', '--format=%s').trim())}`
        + ` doc=${JSON.stringify(vscode.window.activeTextEditor?.document.getText())}`);
    }
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'an empty message must not commit');

    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the refusal should have opened the message editor');

    // 2 — type into the editor the refusal opened, exactly as a user would.
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'asdf'));
    assert.equal(editor.document.getText().trim(), 'asdf');

    // 3 — and this attempt must be the one that commits.
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(
      () => git('rev-parse', 'HEAD').trim() !== before,
      'the second attempt to commit — a third being needed is the defect',
    );
    assert.match(git('show', '--format=%s', '--name-only', 'HEAD'), /asdf/);
  });

  it('consumes the message although the editor refuses the first edit that empties it (sha256Reftable2)', async () => {
    // The gate's failure, made deterministic: the edit that empties the message after a commit is refused once,
    // because another edit reached the document first (a second `replace('')` raced it in sha256Reftable2). The
    // message used to be written beneath the now dirty document, which kept its text; the next save wrote that
    // back, its change event put it in the draft, and the next Commit committed it with nothing typed.
    write('README.md', 'scratch\n\nrefused edit\nline three\nline four\n');
    git('add', '--', 'README.md');
    const { repositories } = await api();
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'refused once'));
    assert.ok(editor.document.isDirty, 'the control: the message is unsaved when Commit runs');

    const workspace = vscode.workspace as unknown as { applyEdit: typeof vscode.workspace.applyEdit };
    const real = workspace.applyEdit;
    let refused = 0;
    // Refused the way a concurrent edit gets it refused: another edit lands on the document first.
    workspace.applyEdit = async (...args) => {
      if (refused++ > 0) return real(...args);
      const late = new vscode.WorkspaceEdit();
      late.insert(editor.document.uri, new vscode.Position(0, 0), 'late ');
      await real(late);
      return false;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
    } finally {
      workspace.applyEdit = real;
    }
    assert.ok(refused > 0, 'the control: the commit emptied the message through applyEdit');
    const committed = git('rev-parse', 'HEAD').trim();
    assert.match(git('log', '-1', '--format=%s'), /refused once/);

    write('README.md', 'scratch\n\nnothing typed\nline three\nline four\n');
    git('add', '--', 'README.md');
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('rev-parse', 'HEAD').trim(), committed, 'the message the last commit used was committed again');
  });

  /**
   * Commit with a save of the message started as the clear begins, held in its save participants as a slow save
   * is, and let go as the clear edits the message. The consumed message must be gone from the file, and the
   * next Commit, with nothing typed and the tab closed, must commit nothing.
   */
  async function commitWhileSaving(text: string, start: (editor: vscode.TextEditor, debounced: { trigger(): void; flush(): void }) => void): Promise<void> {
    write('README.md', `scratch\n\n${text}\nline three\nline four\n`);
    git('add', '--', 'README.md');
    const extension = await api();
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const uri = editor.document.uri.toString();
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), text));

    type Editor = { saveDraft(text: string): Promise<void>; save: { trigger(): void; flush(): void; cancel(): void } };
    const message = (extension as unknown as { messageView: { message: Editor } }).messageView.message;
    // The typing's timer is stopped, so under load it cannot save before the commit gets that far.
    message.save.cancel();
    let armed = false;
    let held = false;
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const participant = vscode.workspace.onWillSaveTextDocument((event) => {
      if (!armed || event.document.uri.toString() !== uri) return;
      armed = false;
      held = true;
      event.waitUntil(released);
    });
    const saveDraft = message.saveDraft;
    let dirtyAtClear: boolean | undefined;
    message.saveDraft = function (this: Editor, draft: string) {
      const stored = saveDraft.call(this, draft);
      if (draft === '' && dirtyAtClear === undefined) {
        dirtyAtClear = editor.document.isDirty;
        armed = true;
        start(editor, this.save);
      }
      return stored;
    };
    const workspace = vscode.workspace as unknown as { applyEdit: typeof vscode.workspace.applyEdit };
    const applyEdit = workspace.applyEdit;
    // Let go as the edit is sent, so the held save writes while the edit lands.
    workspace.applyEdit = (...args) => {
      release();
      return applyEdit(...args);
    };
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
    } finally {
      message.saveDraft = saveDraft;
      workspace.applyEdit = applyEdit;
      release();
      participant.dispose();
    }
    assert.equal(dirtyAtClear, true, 'the control: the message was still unsaved when the commit cleared it');
    assert.ok(held, 'the control: a save of the message was held while the commit cleared it');
    const committed = git('rev-parse', 'HEAD').trim();
    assert.match(git('log', '-1', '--format=%s'), new RegExp(text));
    await waitFor(() => !editor.document.isDirty, 'the emptied message to be saved');
    const file = editor.document.uri.fsPath;
    await waitFor(() => readFileSync(file, 'utf8') === '', () => `the consumed message to leave the file, which holds ${JSON.stringify(readFileSync(file, 'utf8'))}`);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    write('README.md', 'scratch\n\nnothing typed\nline three\nline four\n');
    git('add', '--', 'README.md');
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('rev-parse', 'HEAD').trim(), committed, 'the message the last commit used was committed again');
  }

  it('consumes the message although the typing\'s save is still running as the commit clears it', async () => {
    // The gate's failure under load: the typing's debounced save (400 ms) started as Commit cleared the message,
    // and the clear saved the document again while that save ran, then emptied it. VS Code called the emptied
    // document clean while its file kept the message; the next reload put the message back, its change event
    // put it in the draft, and the next Commit committed it with nothing typed.
    await commitWhileSaving('raced save', (_editor, debounced) => {
      debounced.trigger();
      debounced.flush();
    });
  });

  it('consumes the message although a save VS Code started is still running as the commit clears it', async () => {
    // The same with a save the extension did not start: Ctrl+S, or `files.autoSave`, just before Commit.
    await commitWhileSaving('raced own save', (editor) => {
      void editor.document.save();
    });
  });

  it('writes the message back to a stale file in the document\'s own encoding, its BOM kept', async () => {
    // The repair after a save writes what VS Code would have saved: the document's encoding, as
    // `files.encoding` or the file's BOM set it, not UTF-8 regardless. Called on a stand-in document, so
    // nothing reloads the file between the read and the write.
    type Repairs = { matchFile(document: Pick<vscode.TextDocument, 'uri' | 'isClosed' | 'isDirty' | 'encoding' | 'getText'>): Promise<void> };
    const extension = await api();
    const message = (extension as unknown as { messageView: { message: Repairs } }).messageView.message;
    const file = resolve(root(), git('rev-parse', '--git-path', 'gongjubao-encoding-probe').trim());
    const cases: Array<[string, Buffer]> = [
      ['utf8bom', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('kept é', 'utf8')])],
      ['iso88591', Buffer.from('kept é', 'latin1')],
      ['utf8', Buffer.from('kept é', 'utf8')],
    ];
    for (const [encoding, expected] of cases) {
      writeFileSync(file, 'stale');
      await message.matchFile({
        uri: vscode.Uri.file(file), isClosed: false, isDirty: false, encoding, getText: () => 'kept é',
      });
      assert.deepEqual([...readFileSync(file)], [...expected], `the file written as ${encoding}`);
    }
    rmSync(file, { force: true });
  });
  it('repairs the file only after this editor\'s own save of the message has finished', async () => {
    // E2E-CMT-043 under load: the editor held every key typed and the file only the first part of it. The repair
    // after a save (`matchFile`) ran beside the editor's next save of the message: it read the file before that save
    // wrote, found the document clean after it, and wrote the file itself. A write VS Code did not make, landing while
    // the message is dirty or after a newer save, leaves a prefix in the file or the next save refused as newer on disk.
    type Message = {
      save: { cancel(): void };
      saveDocument(): Promise<void>;
      matchFile(document: Pick<vscode.TextDocument, 'uri' | 'isClosed' | 'isDirty' | 'encoding' | 'getText'>): Promise<void>;
    };
    const extension = await api();
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const uri = editor.document.uri;
    const message = (extension as unknown as { messageView: { message: Message } }).messageView.message;
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'typed while saving'));
    message.save.cancel();
    let held = false;
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const participant = vscode.workspace.onWillSaveTextDocument((event) => {
      if (event.document.uri.toString() !== uri.toString()) return;
      held = true;
      event.waitUntil(released);
    });
    // The repair encodes the text just before it writes: when it does, the held save must have ended.
    type Encode = (content: string, options: { readonly encoding: string }) => Thenable<Uint8Array>;
    const workspace = vscode.workspace as unknown as { encode: Encode };
    const encode = workspace.encode;
    let saveEnded = false;
    const repairedWhile: boolean[] = [];
    workspace.encode = (content, options) => {
      repairedWhile.push(saveEnded);
      return encode.call(vscode.workspace, content, options);
    };
    try {
      const saving = message.saveDocument().finally(() => { saveEnded = true; });
      await waitFor(() => held, 'the control: the editor\'s save of the message to be held');
      // A stand-in that reads as clean with the editor's text: after the save the file holds that text, so a repair in
      // its place writes nothing.
      const repair = message.matchFile({ uri, isClosed: false, isDirty: false, encoding: editor.document.encoding, getText: () => editor.document.getText() });
      // A repair that does not wait gets to its encode while the save is held; one that waits never does before the
      // release, so this poll runs out (caught) and only costs its time.
      await waitFor(() => repairedWhile.length > 0, 'the repair to run while the save is held', 3_000).catch(() => undefined);
      release();
      await saving;
      await repair;
      // Each repair's encode (this one, and the one the save's own event starts) after the held save ended.
      assert.ok(repairedWhile.length > 0 && repairedWhile.every(Boolean),
        `the repair ran while this editor's save of the message was still running (save ended at each encode: ${JSON.stringify(repairedWhile)})`);
    } finally {
      workspace.encode = encode;
      release();
      participant.dispose();
    }
  });
  it('keeps an edit the document refused every time, and gives it to the document once it takes edits again', async () => {
    // E2E-CMT-084 under load: the subject count stopped short of the typing. An edit from the message view that the
    // document refused three times (`applyEdit` false: a version the host had not caught up with, a save participant's
    // edit) was dropped while the document was dirty, and the view's next state put the document's older text back
    // into the field: the user's typing was gone.
    type Message = { save: { cancel(): void }; setText(text: string): Promise<void>; readonly text: string };
    const extension = await api();
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const message = (extension as unknown as { messageView: { message: Message } }).messageView.message;
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'typed before'));
    message.save.cancel();
    assert.ok(editor.document.isDirty, 'the control: the message is unsaved, so nothing writes beneath it');
    const workspace = vscode.workspace as unknown as { applyEdit: typeof vscode.workspace.applyEdit };
    const applyEdit = workspace.applyEdit;
    let refused = 0;
    workspace.applyEdit = async () => { refused += 1; return false; };
    try {
      await message.setText('typed before, and in the view');
    } finally {
      workspace.applyEdit = applyEdit;
    }
    assert.ok(refused >= 3, `the control: the document refused the edit (${refused} times)`);
    assert.equal(message.text, 'typed before, and in the view', 'the refused edit was dropped: the message reads the older text');
    // The refusal's cause ends with a change or a save of the document; then the document takes the text.
    await editor.document.save();
    await waitFor(() => editor.document.getText() === 'typed before, and in the view',
      () => `the kept edit never reached the document, which holds ${JSON.stringify(editor.document.getText())}`);
  });

  /** The message editor with the document's edits refused while `setText(text)` runs: `text` is kept as unapplied. */
  type Held = { save: { cancel(): void }; setText(text: string): Promise<void>; open(): Promise<void>; readonly text: string };
  async function refusedEdit(text: string): Promise<{ message: Held; editor: vscode.TextEditor }> {
    const extension = await api();
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const message = (extension as unknown as { messageView: { message: Held } }).messageView.message;
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'typed before'));
    message.save.cancel();
    const workspace = vscode.workspace as unknown as { applyEdit: typeof vscode.workspace.applyEdit };
    const applyEdit = workspace.applyEdit;
    workspace.applyEdit = async () => false;
    try {
      await message.setText(text);
    } finally {
      workspace.applyEdit = applyEdit;
    }
    assert.equal(message.text, text, 'the control: the refused edit is kept as the message');
    return { message, editor };
  }

  it('keeps a keystroke typed in the tab after an edit the document refused: the newer typing wins', async () => {
    // Each change of the document tried the refused text again, which replaced the whole document: the
    // keystroke that caused the change was gone.
    const { message, editor } = await refusedEdit('typed before, and in the view');
    const typed = `${editor.document.getText()}!`;
    const end = editor.document.lineAt(editor.document.lineCount - 1).range.end;
    assert.ok(await editor.edit((builder) => builder.insert(end, '!')));
    // The edits the change events queued (the old code's retry among them), all settled.
    await (message as unknown as { editing: Promise<void> }).editing;
    assert.equal(editor.document.getText(), typed, 'the keystroke was replaced by the refused text');
    assert.equal(message.text, typed);
  });

  it('does not carry an edit the document refused into the next message document it opens', async () => {
    // Another repository's message is another file: its document must not take, or read as, the text the
    // first document refused.
    const { message } = await refusedEdit('for the first document only');
    const other = vscode.Uri.file(resolve(root(), '.git', 'OTHER_EDITMSG'));
    const editor = message as unknown as { fileFor(): vscode.Uri };
    const fileFor = editor.fileFor;
    editor.fileFor = () => other;
    try {
      await message.open();
    } finally {
      editor.fileFor = fileFor;
    }
    const opened = vscode.window.activeTextEditor;
    assert.equal(opened?.document.uri.toString(), other.toString(), 'the control: the other message document is open');
    // The edits the change events queued (the old code's retry among them), all settled.
    await (message as unknown as { editing: Promise<void> }).editing;
    assert.notEqual(message.text, 'for the first document only', 'the first document\'s refused text is read as the message');
    assert.notEqual(opened.document.getText(), 'for the first document only', 'the first document\'s refused text was written into the other');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  });
});
