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
    type Repairs = { matchFile(document: Pick<vscode.TextDocument, 'uri' | 'isClosed' | 'isDirty' | 'encoding' | 'getText' | 'save'>): Promise<void> };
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
        uri: vscode.Uri.file(file), isClosed: false, isDirty: false, encoding, getText: () => 'kept é', save: async () => true,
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
      matchFile(document: Pick<vscode.TextDocument, 'uri' | 'isClosed' | 'isDirty' | 'encoding' | 'getText' | 'save'>): Promise<void>;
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
      const repair = message.matchFile({ uri, isClosed: false, isDirty: false, encoding: editor.document.encoding, getText: () => editor.document.getText(), save: async () => editor.document.save() });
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

  /** The message saved: the document clean and its file equal to its text. */
  const followed = (editor: vscode.TextEditor): boolean =>
    !editor.document.isDirty && readFileSync(editor.document.uri.fsPath, 'utf8') === editor.document.getText();

  /**
   * The message open, saved as `saved`, then `typed` added and not saved: VS Code holds unsaved typing. `told` is the
   * document as the extension host shows it when `typed` came while the save was still writing: VS Code reports the
   * save, and the host then calls the document clean until its next change, whatever was typed meanwhile.
   */
  type Repaired = Pick<vscode.TextDocument, 'uri' | 'isClosed' | 'isDirty' | 'encoding' | 'getText' | 'save'>;
  type Saver = { save: { cancel(): void }; setText(text: string): Promise<void>; saving: Promise<void>; matchFile(document: Repaired): Promise<void> };
  async function typedDuringSave(saved: string, typed: string): Promise<{ message: Saver; editor: vscode.TextEditor; told: Repaired; add(text: string): Promise<void>; state(): object }> {
    const extension = await api();
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const document = editor.document;
    const message = (extension as unknown as { messageView: { message: Saver } }).messageView.message;
    const add = async (text: string): Promise<void> => {
      assert.ok(await editor.edit((builder) => builder.insert(document.lineAt(document.lineCount - 1).range.end, text)));
    };
    const state = (): object => ({ dirty: document.isDirty, version: document.version, editor: document.getText(), file: readFileSync(document.uri.fsPath, 'utf8') });
    // An empty message to start from: a case before leaves its text in the draft, and VS Code may still be reloading
    // the document it had loaded, which refuses an edit.
    await waitFor(() => followed(editor), () => `the opened message to match its file: ${JSON.stringify(state())}`);
    await message.setText('');
    await waitFor(() => document.getText() === '' && followed(editor), () => `an empty message: ${JSON.stringify(state())}`);
    await add(saved);
    message.save.cancel();
    assert.ok(await document.save(), 'the control: the first save');
    await message.saving;
    await add(typed);
    message.save.cancel();
    assert.ok(document.isDirty, 'the control: VS Code holds typing it has not saved');
    const told: Repaired = {
      uri: document.uri, isClosed: false, isDirty: false, encoding: document.encoding,
      getText: () => document.getText(), save: async () => document.save(),
    };
    return { message, editor, told, add, state };
  }

  it('keeps saving the typing that follows a key typed while a save was writing', async () => {
    // E2E-CMT-043 under load: the repair after the save took the document for clean and wrote the file itself. VS Code
    // then refused each later save (its file "is newer"): the message stayed dirty, the file kept the repair's text.
    const { message, editor, told, add, state } = await typedDuringSave('Fix the parser ', 'so  two spaces sta');
    await message.matchFile(told);
    await add('y');
    // The typing's own debounced save.
    await waitFor(() => followed(editor), () => `the file to follow the editor: ${JSON.stringify(state())}`);
    assert.equal(editor.document.getText(), 'Fix the parser so  two spaces stay');
  });

  it('saves the last key typed when it came while a save was writing', async () => {
    // Nothing is typed after it, so no change event corrects the host's "clean" and no debounced save follows.
    const { message, editor, told, state } = await typedDuringSave('Fix the parse', 'r');
    await message.matchFile(told);
    await waitFor(() => followed(editor), () => `the file to follow the editor: ${JSON.stringify(state())}`);
  });

  it('leaves the file as VS Code saved it when a key came during the save that the repair asked for', async () => {
    // The repair read the text before that key. VS Code saved the key too, so the repair's text is old: written, it
    // took the key out of the file, and out of the editor with the reload.
    const { message, editor, told, add, state } = await typedDuringSave('Fix the pars', 'e');
    await message.matchFile({ ...told, save: async () => { await add('r'); return editor.document.save(); } });
    assert.equal(readFileSync(editor.document.uri.fsPath, 'utf8'), 'Fix the parser', `the repair wrote its old text: ${JSON.stringify(state())}`);
    await waitFor(() => followed(editor), () => `the file to follow the editor: ${JSON.stringify(state())}`);
    assert.equal(editor.document.getText(), 'Fix the parser');
  });

  for (const autoSave of ['off', 'afterDelay']) {
    it(`follows keys typed while real saves write (files.autoSave ${autoSave})`, async () => {
      // No stand-in: keys are typed during saves until one save's event calls the document clean with a key unsaved.
      // The key after it was the one that VS Code refused to save. The end state must hold whether or not that came.
      const files = vscode.workspace.getConfiguration('files');
      let falseClean = 0;
      let listener: vscode.Disposable | undefined;
      try {
        const { message, editor, state } = await typedDuringSave('Fix', ' ');
        // Only now: VS Code refuses a save() that meets its own auto save (3 of 500 at 20 ms), and the start asserts one.
        await files.update('autoSave', autoSave, vscode.ConfigurationTarget.Global);
        await files.update('autoSaveDelay', 20, vscode.ConfigurationTarget.Global);
        const document = editor.document;
        let typed = document.getText();
        const key = async (char: string): Promise<void> => {
          // An edit is refused when a save's own change reached the document first; a keyboard's key never is.
          for (let attempt = 0; attempt < 20; attempt += 1) {
            if (await editor.edit((builder) => builder.insert(document.lineAt(document.lineCount - 1).range.end, char))) {
              typed += char;
              return;
            }
          }
          assert.fail('the document took no key');
        };
        listener = vscode.workspace.onDidSaveTextDocument((saved) => {
          if (saved === document && !saved.isDirty && readFileSync(saved.uri.fsPath, 'utf8') !== saved.getText()) falseClean += 1;
        });
        for (let round = 0; round < 60 && falseClean === 0; round += 1) {
          await key('a');
          const saving = document.save();
          // The key comes later into the save each round, spaced by reads of the file, not by a timer.
          for (let read = 0; read < round * 2; read += 1) await vscode.workspace.fs.stat(document.uri);
          await key('.');
          await saving;
        }
        await message.saving;
        await key('z');
        await waitFor(() => followed(editor), () => `the file to follow the editor (false clean ${falseClean}): ${JSON.stringify(state())}`);
        assert.equal(document.getText(), typed);
        console.log(`IT-CMT-050 autoSave ${autoSave}: false clean ${falseClean}`);
      } finally {
        listener?.dispose();
        await files.update('autoSave', undefined, vscode.ConfigurationTarget.Global);
        await files.update('autoSaveDelay', undefined, vscode.ConfigurationTarget.Global);
      }
    });
  }

  it('takes the unsaved message a window reload restored, and writes nothing beneath it', async () => {
    // After a reload VS Code holds the document dirty and this editor does not know it yet: Open Commit Message wrote
    // the file beneath it, and VS Code refused each later save.
    const { message, editor, add, state } = await typedDuringSave('saved part', ', typed part');
    const internals = message as unknown as { document: vscode.TextDocument | undefined; open(): Promise<void> };
    internals.document = undefined;
    await internals.open();
    assert.equal(internals.document, editor.document, 'the control: the restored document is the message');
    await add('!');
    await waitFor(() => followed(editor), () => `the file to follow the editor: ${JSON.stringify(state())}`);
    assert.equal(editor.document.getText(), 'saved part, typed part!');
  });

  it('leaves git\'s own COMMIT_EDITMSG to VS Code\'s question: a save never overwrites what git wrote', async () => {
    // The same language id as this extension's message, so a default for `git-commit` files reaches it too.
    const file = resolve(root(), '.git', 'COMMIT_EDITMSG');
    writeFileSync(file, 'first commit\n');
    const document = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    try {
      assert.equal(document.languageId, 'git-commit', 'the control: git\'s file has the message\'s language');
      await waitFor(() => !document.isDirty && document.getText() === 'first commit\n', 'the control: the document as its file');
      assert.ok(await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'left over typing ')));
      write('second.txt', 'second\n');
      git('add', '--', 'second.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'second commit');
      assert.equal(readFileSync(file, 'utf8'), 'second commit\n', 'the control: git wrote its file');
      assert.equal(await document.save(), false, 'VS Code saved over a file that git had changed');
      assert.equal(readFileSync(file, 'utf8'), 'second commit\n');
    } finally {
      await vscode.window.showTextDocument(document, { preview: false });
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      rmSync(file, { force: true });
    }
  });

  it('writes no refused edit beneath a document VS Code still holds unsaved', async () => {
    // The same false "clean", met by the edit from the message view that the document refused every time.
    const { message, editor, told } = await typedDuringSave('saved', ' and typed');
    const internals = message as unknown as { document: unknown; editNow(text: string): Promise<void>; unapplied: string | undefined };
    const real = internals.document;
    const workspace = vscode.workspace as unknown as { applyEdit: typeof vscode.workspace.applyEdit };
    const applyEdit = workspace.applyEdit;
    workspace.applyEdit = async () => false;
    internals.document = { ...told, lineCount: 1, lineAt: () => editor.document.lineAt(0), save: async () => false };
    try {
      await internals.editNow('from the view');
      assert.equal(internals.unapplied, 'from the view', 'the control: the refused edit is kept');
    } finally {
      workspace.applyEdit = applyEdit;
      internals.document = real;
      internals.unapplied = undefined;
    }
    assert.equal(readFileSync(editor.document.uri.fsPath, 'utf8'), 'saved', 'the file was written beneath the unsaved document');
    await editor.document.save();
  });
});
