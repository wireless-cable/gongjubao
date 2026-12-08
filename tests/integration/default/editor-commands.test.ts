import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, write, git, root, waitFor, quiesce, fileRows, shownTitles } from '../support/harness';

/**
 * The message toggles, the change-to-change navigation, and applying a patch.
 *
 * @covers REQ-CMT-044, REQ-CMT-045, REQ-EDT-003, REQ-SHV-021, REQ-TST-054
 *
 * Each of these resolved quietly when the probe invoked it on a clean repository. So each case
 * builds the state first and reads the answer off the document or off git — never off the
 * command's return, which is `undefined` whether it worked or not.
 */
/** @covers REQ-CMT-044, REQ-CMT-045, REQ-TST-054 */
describe('IT-CMT-080 — amend and sign-off are toggles on the message', function () {
  this.timeout(120_000);

  beforeEach(async () => {
    await reset();
  });

  const messageText = async (): Promise<string> => {
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the commit message editor did not open');
    return editor.document.getText();
  };

  const menu = (commands: string[]) => shownTitles('view/title', 'gongjubao.changes', commands);
  const SIGN = ['gongjubao.toggleSignOff', 'gongjubao.removeSignOff'];
  const AMEND = ['gongjubao.toggleAmend', 'gongjubao.stopAmending'];
  const same = async (commands: string[], expected: string[]) => JSON.stringify(await menu(commands)) === JSON.stringify(expected);

  it('offers Remove Sign-off for a sign-off already in the message when it opens, before Sign Off has run', async () => {
    // First in the block on purpose: the editor remembers the identity once Sign Off has run.
    const ident = /^(.+? <[^>]*>)/.exec(git('var', 'GIT_COMMITTER_IDENT').trim())?.[1];
    assert.ok(ident, 'the control: the fixture has a committer identity');
    await messageText();
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((edit) => edit.insert(editor.document.positionAt(editor.document.getText().length), `\nSigned-off-by: ${ident}\n`));
    await waitFor(() => same(SIGN, ['Remove Sign-off']), 'Remove Sign-off for the trailer typed by hand');
    await vscode.commands.executeCommand('gongjubao.removeSignOff');
    await waitFor(async () => !(await messageText()).includes('Signed-off-by:'), 'the trailer to go');
    await waitFor(() => same(SIGN, ['Add Sign-off']), 'Add Sign-off again');
  });

  it('signs off without writing the trailer into the message, and turns it off again', async () => {
    // REQ-CMT-044: the trailer is git's to add at commit time (`--signoff`); the message never shows it.
    assert.ok(!(await messageText()).includes('Signed-off-by:'), 'the control: no trailer yet');

    await waitFor(() => same(SIGN, ['Add Sign-off']), 'the control: Add Sign-off on a message without one');
    await vscode.commands.executeCommand('gongjubao.toggleSignOff');
    await waitFor(() => same(SIGN, ['Remove Sign-off']), 'Remove Sign-off once signed');
    assert.ok(!(await messageText()).includes('Signed-off-by:'), 'the message has no trailer');

    // Back, by the title shown now: a toggle that only goes one way is a button that works once.
    await vscode.commands.executeCommand('gongjubao.removeSignOff');
    await waitFor(() => same(SIGN, ['Add Sign-off']), 'Add Sign-off again');
  });

  it('loads the previous message when amend is turned on, and clears it again', async () => {
    // REQ-CMT-045. Amending means editing the commit that is already there, so the editor has
    // to start from *its* message — an empty box would invite the user to replace a message
    // they never meant to lose.
    const previous = git('log', '-1', '--format=%s').trim();
    assert.ok(previous.length > 0, 'the control: the fixture has a commit to amend');

    await waitFor(() => same(AMEND, ['Amend Last Commit']), 'the control: Amend Last Commit while not amending');
    await vscode.commands.executeCommand('gongjubao.toggleAmend');
    await waitFor(async () => (await messageText()).includes(previous), "HEAD's message");
    await waitFor(() => same(AMEND, ['Stop Amending']), 'Stop Amending while amending');

    await vscode.commands.executeCommand('gongjubao.stopAmending');
    await waitFor(async () => !(await messageText()).includes(previous), 'it to be cleared');
    await waitFor(() => same(AMEND, ['Amend Last Commit']), 'Amend Last Commit again');
  });
});

/**
 * IT-CMT-040 — Insert Message from History puts the picked message in the editor.
 *
 * @covers REQ-CMT-040
 */
describe('IT-CMT-040 — a recent message, inserted', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const pick = window.showQuickPick;
  afterEach(() => { window.showQuickPick = pick; });

  it('replaces the message with the one picked, and leaves it when nothing is picked', async () => {
    await reset();
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'older subject', '-m', 'older body');
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'newer subject');
    await quiesce((await api()).repositories);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the commit message editor did not open');
    const before = editor.document.getText();

    window.showQuickPick = async () => undefined;
    await vscode.commands.executeCommand('gongjubao.insertMessageFromHistory');
    assert.equal(editor.document.getText(), before, 'the control: nothing picked, nothing changed');

    let offered: string[] = [];
    window.showQuickPick = async (items: readonly { label: string }[]) => {
      offered = (await items).map((item) => item.label);
      return (await items).find((item) => item.label === 'older subject');
    };
    await vscode.commands.executeCommand('gongjubao.insertMessageFromHistory');
    assert.deepEqual(offered.slice(0, 2), ['newer subject', 'older subject'], 'most recent first');
    await waitFor(() => editor.document.getText().startsWith('older subject'), 'the older message');
    assert.match(editor.document.getText(), /^older subject\n\nolder body\n?$/);
  });

  it('steps Up and Down in the message box through what was typed there, never committed too', async () => {
    await reset();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    type View = { receive(message: unknown): Promise<void>; posted: { type: string; text?: string }[] };
    const view = ((await api()) as unknown as { messageView: View }).messageView;
    const shown = (): string | undefined => [...view.posted].reverse().find((each) => each.type === 'state')?.text;
    const error = window.showErrorMessage;
    window.showErrorMessage = async () => undefined;
    try {
      // Commit with nothing staged is refused, so these two are typed and never committed.
      for (const text of ['typed first', 'typed second\n\nwith a body']) {
        await view.receive({ type: 'edit', text });
        await vscode.commands.executeCommand('gongjubao.commit');
      }
    } finally {
      window.showErrorMessage = error;
    }
    await view.receive({ type: 'edit', text: 'the draft' });
    await view.receive({ type: 'history', step: 'older' });
    await waitFor(() => shown() === 'typed second\n\nwith a body', `Up: the newest typed, shown ${JSON.stringify(shown())}`);
    await view.receive({ type: 'history', step: 'older' });
    await waitFor(() => shown() === 'typed first', `Up again: the one before, shown ${JSON.stringify(shown())}`);
    // Messages typed in earlier suites may be older still; past the oldest is UT-CMT-040's.
    await view.receive({ type: 'history', step: 'newer' });
    await view.receive({ type: 'history', step: 'newer' });
    await waitFor(() => shown() === 'the draft', `Down past the newest: the draft again, shown ${JSON.stringify(shown())}`);
    await view.receive({ type: 'edit', text: '' });
  });
});

/**
 * IT-CMT-047 — Show Signing Status reads git's own configuration.
 *
 * @covers REQ-CMT-047
 */
describe('IT-CMT-047 — the signing status, from real config', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const info = window.showInformationMessage;
  afterEach(() => {
    window.showInformationMessage = info;
    // Unset every key, or the fixture's next commit would try to sign.
    for (const key of ['commit.gpgsign', 'gpg.format', 'user.signingkey']) {
      try {
        git('config', '--local', '--unset', key);
      } catch {
        // Not set.
      }
    }
  });

  const status = async (): Promise<{ text: string; buttons: string[] }> => {
    let seen = { text: '', buttons: [] as string[] };
    window.showInformationMessage = async (text: string, ...buttons: string[]) => {
      seen = { text, buttons };
      return undefined;
    };
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    await vscode.commands.executeCommand('gongjubao.showSigningStatus');
    return seen;
  };

  it('says signing is not configured, then names SSH and the key once git is told to sign', async () => {
    await reset();
    const off = await status();
    assert.equal(off.text, 'Commit signing with GPG key is not configured', 'the control');
    assert.deepEqual(off.buttons, ['Open .git/config (commit.gpgsign)']);

    git('config', '--local', 'commit.gpgsign', 'true');
    git('config', '--local', 'gpg.format', 'ssh');
    git('config', '--local', 'user.signingkey', '/keys/test.pub');
    const on = await status();
    assert.equal(on.text, 'Commits are signed with SSH key: /keys/test.pub');
    assert.deepEqual(on.buttons, ['Open .git/config (user.signingkey)']);
  });
});

/** @covers REQ-EDT-003, REQ-TST-054 */
describe('IT-EDT-003 — moving between changes in a file', function () {
  this.timeout(120_000);

  beforeEach(async () => reset());

  /** A file with two separate changed regions, far enough apart to be two hunks. */
  const twoChanges = async (): Promise<vscode.TextEditor> => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
    write('navigate.txt', `${lines.join('\n')}\n`);
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'forty lines');

    lines[4] = 'first change';
    lines[30] = 'second change';
    write('navigate.txt', `${lines.join('\n')}\n`);

    const extension = await api();
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
    await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.path === 'navigate.txt'),
      'the changed file', 30_000);

    return vscode.window.showTextDocument(
      await vscode.workspace.openTextDocument(vscode.Uri.file(join(root(), 'navigate.txt'))));
  };

  /**
   * Where git says the hunks start, as 0-based editor lines.
   *
   * **Asked of git rather than worked out here**, and the first version of this test did work
   * it out and was wrong: it expected the caret at line 5, the line that was edited, and the
   * caret went to line 2. Both are right — `git diff` opens a hunk three lines of context
   * *before* the change, so an edit on line 5 lives in a hunk that starts at line 2. Asserting
   * the edited line would have been asserting a number this project does not choose.
   */
  const hunkStarts = (): number[] =>
    [...git('diff', '--unified=3', '--', 'navigate.txt').matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)/gm)]
      .map((match) => Number(match[1]) - 1);

  it('goes to the next change, and back to the one before it', async () => {
    const editor = await twoChanges();
    const starts = hunkStarts();
    assert.equal(starts.length, 2, 'the control: the fixture really has two hunks');
    const [first, second] = starts as [number, number];

    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('gongjubao.nextChange');
    await waitFor(() => editor.selection.active.line === first, `the caret at line ${first + 1}`);

    await vscode.commands.executeCommand('gongjubao.nextChange');
    await waitFor(() => editor.selection.active.line === second, `the caret at line ${second + 1}`);

    // The control that makes the two above mean something: going back must return.
    await vscode.commands.executeCommand('gongjubao.previousChange');
    await waitFor(() => editor.selection.active.line === first, 'the caret back at the first');
  });
});

/** @covers REQ-SHV-021, REQ-TST-054 */
describe('IT-SHV-021 — applying a patch from the clipboard', function () {
  this.timeout(120_000);

  beforeEach(async () => reset());

  it('writes nothing until the preview is answered', async () => {
    // **REQ-SHV-021 is what this asserts, and it is why the happy path is not here.** The
    // command shows a quick pick naming the affected files *before* anything is written, and a
    // headless run cannot answer one — the first version of this case put a valid patch on the
    // clipboard and hung for the full two minutes waiting on it.
    //
    // Left unanswered is itself the interesting case: a preview that could be dismissed while
    // the write went ahead would be a preview in name only.
    write('patched.txt', 'before\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a file to patch');

    // A real patch, produced by git rather than written by hand — a hand-written one tests
    // whether this project can spell a diff, which is not what the command is about.
    write('patched.txt', 'after\n');
    const patch = git('diff', '--', 'patched.txt');
    git('checkout', '--', 'patched.txt');
    assert.equal(readFileSync(join(root(), 'patched.txt'), 'utf8'), 'before\n', 'the control');

    await vscode.env.clipboard.writeText(patch);
    void vscode.commands.executeCommand('gongjubao.applyPatchFromClipboard');
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');

    assert.equal(readFileSync(join(root(), 'patched.txt'), 'utf8'), 'before\n',
      'the patch was applied without the preview being answered');
  });

  it('refuses something that is not a patch, before offering to apply it', async () => {
    // The refusal comes *before* the preview, so this half is drivable — and it is the half
    // that matters: `affectedFiles` finding nothing means the clipboard held prose, and
    // handing that to `git apply` would produce an error naming a line number in the user's
    // own notes.
    await vscode.env.clipboard.writeText('this is a shopping list, not a patch\n');
    await vscode.commands.executeCommand('gongjubao.applyPatchFromClipboard');
    assert.equal(git('status', '--porcelain').trim(), '');
  });
});

/**
 * IT-CMT-043 — a save while typing leaves the message as typed.
 *
 * @covers REQ-CMT-043
 *
 * The message document is saved as it is typed, and every save runs the user's save
 * participants. With `files.trimTrailingWhitespace` on, the save that landed after
 * "Fix the " took the space away, and the next word was glued on; trimming the final
 * newlines took the blank line the user had just made with Enter. The settings are the
 * user's own (global, not language-specific), the most common place for them.
 */
describe('IT-CMT-043 — typing survives the save that follows it', function () {
  this.timeout(60_000);

  const SAVE_SETTINGS: [string, string, unknown][] = [
    ['files', 'trimTrailingWhitespace', true],
    ['files', 'trimFinalNewlines', true],
    ['files', 'insertFinalNewline', true],
    ['editor', 'formatOnSave', true],
  ];

  afterEach(async () => {
    for (const [section, key] of SAVE_SETTINGS) {
      await vscode.workspace.getConfiguration(section).update(key, undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('keeps a trailing space and trailing blank lines through the debounced save', async () => {
    await reset();
    for (const [section, key, value] of SAVE_SETTINGS) {
      await vscode.workspace.getConfiguration(section).update(key, value, vscode.ConfigurationTarget.Global);
    }
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the commit message editor did not open');
    const document = editor.document;
    assert.equal(document.languageId, 'git-commit', 'the message is a git-commit document');

    await editor.edit((edit) => edit.delete(new vscode.Range(0, 0, document.lineCount, 0)));

    const typed = 'Fix the \n\n';
    await editor.edit((edit) => edit.insert(document.lineAt(document.lineCount - 1).range.end, typed));
    // The control: the edit reached the document and left it unsaved, so a save is to come.
    assert.equal(document.getText(), typed);
    assert.ok(document.isDirty, 'the control: the typing is not saved yet');

    // The debounce saves within 2 s of the first keystroke (maxWait); once it has, the text is read.
    await waitFor(() => !document.isDirty, 'the save that follows typing');
    assert.equal(document.getText(), typed, 'the save changed what was typed');
    assert.equal(readFileSync(document.uri.fsPath, 'utf8'), typed, 'the file on disk');

    // Why, measured after the behaviour: the user's global value is on, and for git-commit
    // documents the extension's `[git-commit]` default reads off.
    for (const [section, key, value] of SAVE_SETTINGS) {
      assert.equal(vscode.workspace.getConfiguration(section).get(key), value, `the control: ${section}.${key} is on for the user`);
      assert.equal(vscode.workspace.getConfiguration(section, { languageId: 'git-commit' }).get(key), false,
        `${section}.${key} for git-commit`);
    }
  });
});
