import * as assert from 'node:assert/strict';
import { chmodSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, askInPopup, closedDocument, git, reset, root, waitFor, withSideBySideStyle, withSaveParticipants, write, dropBackupRefs } from '../support/harness';

/**
 * The side-by-side comparison, through the real commands (REQ-DIF-070, REQ-DIF-072, REQ-DIF-073).
 *
 * What a tier-2 test can see: which tab opened, and what the host writes when the page asks —
 * the test stands in for the page through `sideBySide.receive`. The editing itself is E2E-DIF-072's.
 */

const sideBySideTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
  .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.sideBySideDiff'));
const activeInput = (): unknown => vscode.window.tabGroups.activeTabGroup.activeTab?.input;
const file = (name: string) => vscode.Uri.file(join(root(), name));

/** The backup refs (`refs/gongjubao/backup/`), each as `<object> <ref>`. */
const backups = (): string[] => git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean);
/** The backup refs made by `run`, removed again after reading; their objects. */
async function keptBy(run: () => Promise<void>): Promise<string[]> {
  const before = new Set(backups());
  await run();
  const made = backups().filter((line) => !before.has(line));
  for (const line of made) git('update-ref', '-d', line.split(' ')[1] ?? '');
  return made.map((line) => line.split(' ')[0] ?? '');
}

/**
 * `name`'s document read again from the file, with the file's time and size, as Revert File does (forced, also when the
 * document has no unsaved text). A case leaves f.txt's document open, and the reset and the next case write the file
 * several times in a few ms. VS Code can then hold the text `a\nB` with the time and size of an earlier file, so waiting
 * for the text proves nothing: text typed in it then, or a save from the diff, is refused as "File Modified Since" (a
 * newer file of another size; VS Code's own Save refuses it too).
 */
async function readAgain(name: string): Promise<void> {
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file(name)));
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
}

/**
 * `name`'s document left as git can leave it: the document holds the file's text, has no unsaved text, and has the
 * time and size of the file before git wrote the same text again with `\r\n` line ends (a newer file of another size). VS Code refuses a save when the
 * file is newer and its size differs from the size it read, so that save fails until VS Code reads the change. VS Code
 * does not read a change into a document with unsaved text, so the file is written while the document has some, and
 * Undo takes it away. A second file written after it, and seen, shows that the event for the first was delivered.
 */
async function makeStale(name: string): Promise<void> {
  const path = join(root(), name);
  const marker = join(root(), 'stale-marker.txt');
  const document = await vscode.workspace.openTextDocument(file(name));
  const editor = await vscode.window.showTextDocument(document);
  await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'x'));
  assert.ok(document.isDirty, 'the control: the document has unsaved text');
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root(), 'stale-marker.txt'));
  const seen = new Promise<void>((resolve) => { watcher.onDidCreate(() => resolve()); });
  try {
    writeFileSync(path, readFileSync(path, 'utf8').replace(/\r?\n/g, '\r\n'));
    writeFileSync(marker, '');
    await seen;
  } finally {
    watcher.dispose();
    rmSync(marker, { force: true });
  }
  await vscode.commands.executeCommand('undo');
  assert.ok(!document.isDirty, 'the control: Undo left unsaved text');
  assert.equal(document.getText(), readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), 'the control: the document holds the file\'s text');
  assert.equal(document.eol, vscode.EndOfLine.LF, 'the control: the document has not read the change');
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
}

async function closeAll(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  // Save and a staged block keep what they replace under refs/gongjubao/backup/.
  dropBackupRefs();
}

/**
 * IT-DIF-070 — every two-version comparison opens side-by-side unless the setting says native.
 *
 * @covers REQ-DIF-070
 */
describe('IT-DIF-070 — comparisons open side-by-side by default, in one reused tab', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await closeAll();
    await reset();
  });

  it('opens Compare with Staged Version in the side-by-side tab, reuses it for the next, and falls back for a binary', async () => {
    write('one.txt', 'one\n');
    write('two.txt', 'two\n');
    write('blob.bin', 'a\0b\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'three files');
    write('one.txt', 'one changed\n');
    write('two.txt', 'two changed\n');
    write('blob.bin', 'a\0c\n');

    const shown: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInformationMessage;
    window.showInformationMessage = async (text: string) => { shown.push(text); return undefined; };
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('one.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        assert.equal(sideBySideTabs()[0]?.label, 'one.txt (Staged ↔ Local)');
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('two.txt'));
        await waitFor(() => sideBySideTabs()[0]?.label === 'two.txt (Staged ↔ Local)', 'the same tab to show two.txt');
        assert.equal(sideBySideTabs().length, 1, 'one tab, reused');

        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('blob.bin'));
        await waitFor(() => activeInput() instanceof vscode.TabInputTextDiff, 'VS Code\'s own diff for the binary');
        assert.ok(shown.some((text) => /binary/i.test(text)), `it says why: ${shown.join(' | ')}`);
      });
    } finally {
      window.showInformationMessage = saved;
    }
  });

  it('does not read a comparison over diffEditor.maxFileSize until Diff Anyway, and refuses a save meanwhile', async () => {
    // 1.5 MB, against a 1 MB bound: the user's choice is VS Code's own setting.
    const big = `${'x'.repeat(99)}\n`.repeat(15_000);
    write('big.txt', big);
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'big');
    write('big.txt', `${big}one more line\n`);
    const diffEditor = vscode.workspace.getConfiguration('diffEditor');
    const extension = await api();
    try {
      await withSideBySideStyle(async () => {
        await diffEditor.update('maxFileSize', 0, vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('big.txt'));
        await waitFor(() => extension.sideBySide.texts.length === 2, 'the control: with no limit, both sides are read');
        await closeAll();

        await diffEditor.update('maxFileSize', 1, vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('big.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab, showing the notice');
        assert.deepEqual(extension.sideBySide.texts, [], 'neither side was read');

        // The page's columns are empty in this state; a save from it would empty the file.
        await extension.sideBySide.receive({ kind: 'save', text: '' });
        assert.equal(readFileSync(join(root(), 'big.txt'), 'utf8'), `${big}one more line\n`, 'the file is untouched');

        await extension.sideBySide.receive({ kind: 'diffAnyway' });
        assert.equal(extension.sideBySide.texts.length, 2, 'Diff Anyway reads both sides');
        assert.equal(extension.sideBySide.texts[1], `${big}one more line\n`);
      });
    } finally {
      await diffEditor.update('maxFileSize', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('opens VS Code\'s own diff editor with diff.viewer set to native (the control)', async () => {
    write('one.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'one');
    write('one.txt', 'changed\n');
    await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('one.txt'));
    await waitFor(() => activeInput() instanceof vscode.TabInputTextDiff, 'a native diff tab');
    assert.equal(sideBySideTabs().length, 0);
  });
});

/**
 * IT-DIF-073 — a block taken into the index goes through git, exactly, and keeps the file's mode.
 *
 * @covers REQ-DIF-073
 */
describe('IT-DIF-073 — block actions write the index through git, and only where there is an index', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await closeAll();
    await reset();
  });

  it('stages exactly the text the action produced, keeps an executable bit, and leaves the working tree', async () => {
    write('run.sh', 'echo one\necho two\necho three\n');
    chmodSync(join(root(), 'run.sh'), 0o755);
    git('add', '-A');
    // `core.fileMode` is off in the scratch repository, so the bit is put in the index outright.
    git('update-index', '--chmod=+x', '--', 'run.sh');
    assert.match(git('ls-files', '-s', '--', 'run.sh'), /^100755 /, 'the control: the index has it executable');
    git('commit', '-q', '--no-gpg-sign', '-m', 'script');
    write('run.sh', 'echo ONE\necho two\necho THREE\n');
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('run.sh'));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      // The page's right-to-left arrow on the first block: the index becomes this text.
      await extension.sideBySide.receive({ kind: 'setIndex', text: 'echo ONE\necho two\necho three\n' });
    });
    assert.equal(git('show', ':run.sh'), 'echo ONE\necho two\necho three\n', 'the index holds exactly the first block taken');
    assert.match(git('ls-files', '-s', '--', 'run.sh'), /^100755 /, 'the mode is kept');
    assert.equal(readFileSync(join(root(), 'run.sh'), 'utf8'), 'echo ONE\necho two\necho THREE\n', 'the working tree is untouched');
  });

  it('keeps a ref to the index entry it replaces, which reads back as the old blob', async () => {
    write('k.txt', 'one\ntwo\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'k');
    write('k.txt', 'ONE\ntwo\n');
    const old = git('rev-parse', ':k.txt').trim();
    const extension = await api();
    const kept = await keptBy(() => withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('k.txt'));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      await extension.sideBySide.receive({ kind: 'setIndex', text: 'ONE\ntwo\n' });
    }));
    console.log(`IT-DIF-073 kept: ${JSON.stringify({ old, kept })}`);
    assert.equal(git('show', ':k.txt'), 'ONE\ntwo\n', 'the control: the index was written');
    assert.deepEqual(kept, [old], 'no ref kept the index entry it replaced');
    assert.equal(git('cat-file', '-p', old), 'one\ntwo\n');
  });

  it('refuses to write the index from a comparison that has no index side', async () => {
    write('one.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'one');

    write('one.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two');
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showCommitDiffForFile', git('rev-parse', 'HEAD').trim(), file('one.txt').toString());
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      await extension.sideBySide.receive({ kind: 'setIndex', text: 'forged\n' });
      await extension.sideBySide.receive({ kind: 'save', text: 'forged\n' });
    });
    assert.equal(git('show', ':one.txt'), 'two\n', 'a commit-to-commit comparison writes nothing to the index');
    assert.equal(readFileSync(join(root(), 'one.txt'), 'utf8'), 'two\n', 'nor to the working tree');
  });
});

/**
 * IT-DIF-072 — Save writes the working tree, as the file was written.
 *
 * @covers REQ-DIF-072
 */
describe('IT-DIF-072 — Save writes the working column to the file, and nothing else', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await closeAll();
    await reset();
  });

  it('saves the working column with the file\'s own line endings', async () => {
    writeFileSync(join(root(), 'crlf.txt'), 'a\r\nb\r\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'crlf');
    writeFileSync(join(root(), 'crlf.txt'), 'a\r\nB\r\n');
    const extension = await api();
    const before = statSync(join(root(), 'crlf.txt')).mtimeMs;
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('crlf.txt'));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      // The page's editor works in `\n`; the file was written with `\r\n`.
      await extension.sideBySide.receive({ kind: 'save', text: 'a\nB edited\n' });
    });
    assert.equal(readFileSync(join(root(), 'crlf.txt'), 'utf8'), 'a\r\nB edited\r\n');
    assert.ok(statSync(join(root(), 'crlf.txt')).mtimeMs >= before);
    assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'saving writes the file, not the index');
  });

  it('keeps a copy of the file it replaces, which reads back as the old text', async () => {
    write('s.txt', 'a\nb\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 's');
    write('s.txt', 'a\nB unsaved elsewhere\n');
    const extension = await api();
    const kept = await keptBy(() => withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('s.txt'));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      await extension.sideBySide.receive({ kind: 'save', text: 'a\nB saved\n' });
    }));
    console.log(`IT-DIF-072 kept: ${JSON.stringify(kept)}`);
    assert.equal(readFileSync(join(root(), 's.txt'), 'utf8'), 'a\nB saved\n', 'the control: Save wrote the file');
    assert.equal(kept.length, 1, 'no copy was kept');
    assert.equal(git('cat-file', '-p', kept[0] ?? ''), 'a\nB unsaved elsewhere\n');
  });

  it('asks before the reused tab drops unsaved edits, and keeps them unless told to discard', async () => {
    write('one.txt', 'one\n');
    write('two.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two files');
    write('one.txt', 'one changed\n');
    write('two.txt', 'two changed\n');
    const extension = await api();
    const asked: string[] = [];
    let answer: string | undefined;
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    window.showWarningMessage = async (text: string) => { asked.push(text); return answer; };
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('one.txt'));
        await waitFor(() => sideBySideTabs()[0]?.label === 'one.txt (Staged ↔ Local)', 'one.txt side-by-side');
        await askInPopup('sideBySide');
        // The page reports an edit it has not saved.
        await extension.sideBySide.receive({ kind: 'dirty', dirty: true });

        answer = undefined; // dismissed: keep editing
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('two.txt'));
        assert.equal(asked.length, 1, 'nobody was asked before the edits would be dropped');
        assert.equal(sideBySideTabs()[0]?.label, 'one.txt (Staged ↔ Local)', 'the edited file was replaced');
        assert.equal(sideBySideTabs().length, 1, 'keeping the edits opened another tab');

        answer = 'Discard Edits';
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('two.txt'));
        await waitFor(() => sideBySideTabs()[0]?.label === 'two.txt (Staged ↔ Local)', 'two.txt after the discard');
        assert.equal(asked.length, 2);
      });
    } finally {
      window.showWarningMessage = saved;
    }
  });
});

/**
 * IT-DIF-120 — Save in the diff is VS Code's Save, with the save participants the settings turn on.
 *
 * @covers REQ-DIF-120
 */
describe('IT-DIF-120 — Save formats and tidies the file as VS Code\'s own Save does', function () {
  this.timeout(60_000);
  beforeEach(async () => {
    await reset();
    write('f.txt', 'a\nb\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'f');
    // No newline at the end: Save keeps the file's own (REQ-DIF-072), so only insertFinalNewline adds one.
    write('f.txt', 'a\nB');
    await readAgain('f.txt');
  });
  afterEach(async () => {
    await closeAll();
    await reset();
  });

  /**
   * The page's Save of `text`, and what the save said and how it ended, for an assertion's message: a save that writes
   * nothing has several quiet ends (a refused press, a question, a refused VS Code save), and the message names which.
   */
  async function saveFromDiff(text: string): Promise<string> {
    const extension = await api();
    const said: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const [warn, error] = [window.showWarningMessage, window.showErrorMessage];
    window.showWarningMessage = async (message: string) => { said.push(`warning: ${message}`); return undefined; };
    window.showErrorMessage = async (message: string) => { said.push(`error: ${message}`); return undefined; };
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('f.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        const document = vscode.workspace.textDocuments.find((each) => each.uri.fsPath === file('f.txt').fsPath);
        said.push(`before: page ${JSON.stringify(extension.sideBySide.texts[1])}, document ${document ? JSON.stringify({ dirty: document.isDirty, closed: document.isClosed, text: document.getText() }) : 'not open'}`);
        const posts = extension.sideBySide.busyPosts;
        const last = posts[posts.length - 1];
        await extension.sideBySide.receive({ kind: 'save', text });
        said.push(`busy posts since: ${JSON.stringify(posts.slice(last === undefined ? 0 : posts.lastIndexOf(last) + 1))}`);
        const after = vscode.workspace.textDocuments.find((each) => each.uri.fsPath === file('f.txt').fsPath);
        said.push(`after: the document found before is ${document === undefined ? 'none' : document.isClosed ? 'closed' : 'open'}, document ${after ? JSON.stringify({ same: after === document, dirty: after.isDirty, text: after.getText() }) : 'not open'}`);
      });
    } finally {
      window.showWarningMessage = warn;
      window.showErrorMessage = error;
    }
    return said.join('; ');
  }
  const onDisk = () => readFileSync(join(root(), 'f.txt'), 'utf8');

  it('runs formatOnSave ([plaintext]), trimTrailingWhitespace and insertFinalNewline, and shows the saved text', async () => {
    const said = await withSaveParticipants(() => saveFromDiff('  a  \n  B edited'));
    assert.equal(onDisk(), 'a\nB edited\n', said);
    assert.equal((await api()).sideBySide.texts[1], 'a\nB edited\n', 'the working column shows the file as saved');
  });

  it('writes the text as it is with the settings off (the control)', async () => {
    const said = await saveFromDiff('  a  \n  B edited');
    assert.equal(onDisk(), '  a  \n  B edited', said);
  });

  it('still saves, with the other participants, when the formatter fails', async () => {
    const said = await withSaveParticipants(() => saveFromDiff('  a  \n  B edited'), () => {
      throw new Error('the formatter failed');
    });
    assert.equal(onDisk(), '  a\n  B edited\n', said);
  });

  it('takes along the unsaved text of the file\'s editor, and leaves that editor saved', async () => {
    const document = await vscode.workspace.openTextDocument(file('f.txt'));
    // A document an earlier case read can still hold that case's text until VS Code reloads it.
    await waitFor(() => document.getText() === 'a\nB', 'the document to hold the file');
    const editor = await vscode.window.showTextDocument(document);
    await editor.edit((edit) => edit.insert(new vscode.Position(1, 1), '\ntyped'));
    assert.ok(document.isDirty, 'the control: the editor has unsaved text');
    const said = await withSaveParticipants(() => saveFromDiff('a\nB\ntyped   \n  saved'));
    assert.equal(onDisk(), 'a\nB\ntyped\nsaved\n', said);
    assert.equal(document.isDirty, false, 'the editor still has unsaved text');
    assert.equal(document.getText(), onDisk());
  });

  it('asks before it replaces unsaved text of the file\'s editor that the diff does not show, and keeps it when not told to', async () => {
    const extension = await api();
    const document = await vscode.workspace.openTextDocument(file('f.txt'));
    await waitFor(() => document.getText() === 'a\nB', 'the document to hold the file');
    const asked: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    window.showWarningMessage = async (text: string) => { asked.push(text); return undefined; };
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('f.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        await waitFor(() => extension.sideBySide.texts[1] === 'a\nB', 'the page to show the file');
        await askInPopup('sideBySide');
        // The save names the texts the page built it on. The page draws text typed in the editor 250 ms after it
        // is typed (REQ-DIF-092); a save pressed on the page before that draw reached it was built without the typed
        // text, though the host had already sent it. Under load that draw came before this save (the full `default`
        // run: no question, the typed text written over). It is made to come here, every time.
        const revision = extension.sideBySide.revision;
        const editor = await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.Beside });
        await editor.edit((edit) => edit.insert(new vscode.Position(1, 1), '\ntyped elsewhere'));
        await extension.sideBySide.refresh();
        assert.equal(extension.sideBySide.texts[1], 'a\nB\ntyped elsewhere', 'the control: the host sent the typed text to the page');
        await extension.sideBySide.receive({ kind: 'save', text: 'a\nB from the diff', revision });
      });
    } finally {
      window.showWarningMessage = warn;
    }
    assert.match(asked.join('\n'), /f\.txt has unsaved changes in its editor\. This comparison does not show them\. If you continue, the save replaces them\. To get them back, use Undo in that editor\./);
    assert.equal(onDisk(), 'a\nB', 'Save wrote over the unsaved text without asking');
    assert.ok(document.isDirty && document.getText().includes('typed elsewhere'), 'the unsaved text is gone');
  });

  // The document VS Code has not reloaded yet is waited for; text typed in
  // its editor meanwhile is not replaced without the question. VS Code reads a change on disk within milliseconds, so
  // no write the test can make keeps the document old (tried: the same size and time, a hard link inside and outside
  // the workspace, `files.watcherExclude`). The save is handed (`sideBySide.documents.open`) a view of the document that holds
  // the old text until it has unsaved text, as a document VS Code has not yet reloaded does.
  it('asks when the editor gets unsaved text while the save waits for VS Code to read the file', async () => {
    const extension = await api();
    const asked: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const documents = extension.sideBySide.documents as { open(uri: vscode.Uri): Thenable<vscode.TextDocument> };
    const open = documents.open;
    window.showWarningMessage = async (text: string) => { asked.push(text); return undefined; };
    const document = await vscode.workspace.openTextDocument(file('f.txt'));
    let waited = false;
    try {
      await waitFor(() => document.getText() === 'a\nB', 'the document to hold the file');
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('f.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        await askInPopup('sideBySide');
        documents.open = async (uri: vscode.Uri) => {
          const opened = await open(uri);
          if (opened.uri.fsPath !== file('f.txt').fsPath) return opened;
          // A TextDocument is frozen, so the view is an object of its own with what the save reads.
          return {
            uri: opened.uri,
            get isDirty() { return opened.isDirty; },
            get lineCount() { return opened.lineCount; },
            get encoding() { return opened.encoding; },
            save: () => opened.save(),
            getText: (range?: vscode.Range) => {
              if (opened.isDirty || range) return opened.getText(range);
              waited = true;
              return 'a\nOld text VS Code still holds';
            },
          } as unknown as vscode.TextDocument;
        };
        const saving = extension.sideBySide.receive({ kind: 'save', text: 'a\nB from the diff' });
        await waitFor(() => waited, 'the save to wait for the document');
        const edit = new vscode.WorkspaceEdit();
        edit.insert(document.uri, new vscode.Position(1, 1), '\ntyped while it waited');
        await vscode.workspace.applyEdit(edit);
        await saving;
      });
      assert.match(asked.join('\n'), /f\.txt has unsaved changes in its editor/, 'no question');
      assert.equal(onDisk(), 'a\nB', 'Save wrote the file');
      assert.ok(document.isDirty && document.getText().includes('typed while it waited'), 'the typed text is gone');
    } finally {
      documents.open = open;
      window.showWarningMessage = warn;
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
  });

  // Item 3: a file with a byte order mark is saved at once, that is through VS Code's save and not by the plain write
  // after the 3 s wait, which runs no participants. The formatter having run proves that path, whatever the machine's
  // speed; a time bound on the whole flow (open, save, rescan, redraw) does not, as a loaded run overran it.
  // The file keeps one mark.
  it('saves a file with a byte order mark at once, through the participants, with one mark', async () => {
    write('f.txt', '\uFEFFa\nB');
    await readAgain('f.txt');
    let formatted = 0;
    const said = await withSaveParticipants(() => saveFromDiff('\uFEFF  a  \n  B edited'), (text) => {
      formatted++;
      return text.replace(/^[ \t]+/gm, '');
    });
    assert.ok(formatted > 0, 'the formatter did not run: the file was written directly');
    assert.equal(onDisk(), '\uFEFFa\nB edited\n', said);
  });

  // VS Code closes a document an extension opened once nothing holds it (`closedDocument`), and the object keeps its
  // state, so an edit made through the file's URI goes into a new document that the closed one does not show. The
  // save is handed a closed document, or the document closes just before the edit (the race a full run met).
  for (const when of ['before the save', 'just before the edit'] as const) {
    it(`saves through the open document when the one it has closed ${when}`, async () => {
      const extension = await api();
      const seams = extension.sideBySide.documents as {
        open(uri: vscode.Uri): Thenable<vscode.TextDocument>;
        apply(edit: vscode.WorkspaceEdit): Thenable<boolean>;
      };
      const [open, apply] = [seams.open, seams.apply];
      const closed = when === 'before the save' ? await closedDocument(file('f.txt')) : undefined;
      if (closed) seams.open = async (uri: vscode.Uri) => (uri.fsPath === file('f.txt').fsPath ? closed : open(uri));
      else seams.apply = async (edit: vscode.WorkspaceEdit) => { await closedDocument(file('f.txt')); return apply(edit); };
      let said: string;
      try {
        said = await withSaveParticipants(() => saveFromDiff('  a  \n  B edited'));
      } finally {
        [seams.open, seams.apply] = [open, apply];
      }
      assert.equal(onDisk(), 'a\nB edited\n', said);
      const document = vscode.workspace.textDocuments.find((each) => each.uri.fsPath === file('f.txt').fsPath);
      // No document of the file is left with unsaved text (one saved and shown by no editor can be closed already).
      assert.ok(!document?.isDirty, `the edit is left unsaved in the open document: ${JSON.stringify(document?.getText())}; ${said}`);
    });
  }

  // Git wrote the same text again with other line ends, and VS Code has not read that change into the document yet
  // (`makeStale`): the save is refused until the document is read again.
  it('saves when the document holds the file\'s text with the time and size of an older file', async () => {
    await makeStale('f.txt');
    const said = await withSaveParticipants(() => saveFromDiff('  a  \n  B edited'));
    assert.doesNotMatch(said, /error: /, 'the save was refused');
    assert.equal(onDisk(), 'a\r\nB edited\r\n', said);
  });

  // An edit VS Code refuses saves nothing, not the editor's own text.
  it('saves nothing when VS Code refuses the edit, shows the document and says so', async () => {
    const extension = await api();
    const document = await vscode.workspace.openTextDocument(file('f.txt'));
    await waitFor(() => document.getText() === 'a\nB', 'the document to hold the file');
    const editor = await vscode.window.showTextDocument(document);
    await editor.edit((edit) => edit.insert(new vscode.Position(1, 1), '\ntyped'));
    const documents = extension.sideBySide.documents as { apply(edit: vscode.WorkspaceEdit): Thenable<boolean> };
    const apply = documents.apply;
    const errors: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const error = window.showErrorMessage;
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('f.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        await waitFor(() => extension.sideBySide.texts[1] === 'a\nB\ntyped', 'the page to show the unsaved text');
        documents.apply = async () => false;
        await extension.sideBySide.receive({ kind: 'save', text: 'a\nB\ntyped\nsaved' });
      });
    } finally {
      documents.apply = apply;
      window.showErrorMessage = error;
    }
    const shown = vscode.window.activeTextEditor?.document.uri.fsPath;
    const dirty = document.isDirty;
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    assert.equal(onDisk(), 'a\nB', 'the editor\'s own text was saved');
    assert.ok(dirty, 'the editor\'s text was saved');
    assert.ok(errors.some((text) => text.startsWith('Could not save f.txt. The text is in the editor of f.txt.')), JSON.stringify(errors));
    assert.equal(shown, file('f.txt').fsPath, 'the document is not shown');
  });

  // Item 5: a save that VS Code refuses (the file changed on disk under unsaved text) shows the document and says where the text is.
  it('shows the document and says so when VS Code does not save it', async () => {
    const extension = await api();
    const document = await vscode.workspace.openTextDocument(file('f.txt'));
    await waitFor(() => document.getText() === 'a\nB', 'the document to hold the file');
    const editor = await vscode.window.showTextDocument(document);
    await editor.edit((edit) => edit.insert(new vscode.Position(1, 1), '\ntyped'));
    const errors: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const error = window.showErrorMessage;
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('f.txt'));
        await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
        await waitFor(() => extension.sideBySide.texts[1] === 'a\nB\ntyped', 'the page to show the unsaved text');
        // VS Code checks the file's time and size when it saves: no wait for the watcher is needed.
        writeFileSync(join(root(), 'f.txt'), 'a\nB changed on disk, longer');
        await extension.sideBySide.receive({ kind: 'save', text: 'a\nB\ntyped\nsaved' });
      });
    } finally {
      window.showErrorMessage = error;
    }
    const shown = vscode.window.activeTextEditor?.document.uri.fsPath;
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    assert.ok(errors.some((text) => text === 'Could not save f.txt. The text is in the editor of f.txt. It is not saved. Save it in that editor or close it without saving.'), JSON.stringify(errors));
    assert.equal(shown, file('f.txt').fsPath, 'the document is not shown');
  });
});

/**
 * IT-DIF-090 — a diff another extension opens is shown side-by-side.
 *
 * @covers REQ-DIF-090
 *
 * The test is the other extension: it calls `vscode.diff` itself, as VS Code's Source Control
 * view and the built-in Git extension do. The binary case of IT-DIF-070 is the other half: a
 * native diff this extension opened on purpose is not taken.
 */
describe('IT-DIF-090 — a diff anything else opens is replaced by the side-by-side view', function () {
  this.timeout(60_000);
  const everywhere = (value: boolean | undefined) =>
    vscode.workspace.getConfiguration('gongjubao.diff').update('everywhere', value, vscode.ConfigurationTarget.Global);
  beforeEach(async () => reset());
  afterEach(async () => {
    await everywhere(undefined);
    await closeAll();
    await reset();
  });

  const textDiffTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputTextDiff);

  async function compareTwoFiles(): Promise<void> {
    write('left.txt', 'one\ntwo\n');
    write('right.txt', 'one\nTWO\n');
    await vscode.commands.executeCommand('vscode.diff', file('left.txt'), file('right.txt'), 'left ↔ right (someone else)');
  }

  it('closes the text diff and shows both documents side-by-side, the file on disk editable', async () => {
    await withSideBySideStyle(async () => {
      await compareTwoFiles();
      await waitFor(() => sideBySideTabs().length === 1 && textDiffTabs().length === 0, 'the side-by-side tab in place of the text diff');
      assert.equal(sideBySideTabs()[0]?.label, 'left ↔ right (someone else)');
      // The right column is the file on disk: a save from the page writes it.
      await (await api()).sideBySide.receive({ kind: 'save', text: 'one\nTWO saved\n' });
    });
    assert.equal(readFileSync(join(root(), 'right.txt'), 'utf8'), 'one\nTWO saved\n');
  });

  it('leaves it alone with diff.everywhere off (the control)', async () => {
    await everywhere(false);
    await withSideBySideStyle(async () => {
      await compareTwoFiles();
      await waitFor(() => textDiffTabs().length === 1, 'the text diff');
    });
    assert.equal(sideBySideTabs().length, 0);
  });
});

/**
 * IT-DIF-091 — VS Code's merge editor, opened by anything, becomes this extension's merge view.
 *
 * @covers REQ-DIF-091
 *
 * The test opens it the way the built-in Git extension does (`_open.mergeEditor`). It is also
 * the canary for the measured shape the takeover recognises: if VS Code changes what a merge
 * editor tab's input looks like, the first case goes red.
 */
describe('IT-DIF-091 — a merge editor anything opens is replaced by the merge view', function () {
  this.timeout(60_000);
  const everywhere = (value: boolean | undefined) =>
    vscode.workspace.getConfiguration('gongjubao.merge').update('everywhere', value, vscode.ConfigurationTarget.Global);
  const mergeViews = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.mergeEditor'));
  const mergeEditors = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => typeof tab.input === 'object' && tab.input !== null && 'result' in tab.input && 'input1' in tab.input);

  beforeEach(async () => reset());
  afterEach(async () => {
    await everywhere(undefined);
    while (mergeEditors().some((tab) => tab.isActive)) await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    // Closing the merge view unsaved asks REQ-CNF-017's "exit without applying changes?";
    // the test answers Exit, as tier 2 refuses dialogs.
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    window.showWarningMessage = async () => 'Exit';
    try {
      await closeAll();
      await waitFor(() => mergeViews().length === 0, 'the merge view to close');
    } finally {
      window.showWarningMessage = saved;
    }
    try { git('merge', '--abort'); } catch { /* none */ }
    try { git('branch', '-D', 'merge-other'); } catch { /* none */ }
    await reset();
  });

  async function conflict(): Promise<void> {
    write('m.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'merge-other');
    write('m.txt', 'other\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'other');
    git('checkout', '-q', 'main');
    write('m.txt', 'mine\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'mine');
    try { git('merge', 'merge-other'); } catch { /* the conflict is the point */ }
    await (await api()).repositories.rescan();
  }

  async function openMergeEditor(): Promise<void> {
    await vscode.commands.executeCommand('_open.mergeEditor', {
      base: file('m.txt').with({ scheme: 'untitled', path: '/base' }),
      input1: { uri: file('m.txt'), title: 'Yours' },
      input2: { uri: file('m.txt'), title: 'Theirs' },
      output: file('m.txt'),
    });
  }

  it('closes the merge editor, keeps nothing it changed, and opens the merge view on the file', async () => {
    await conflict();
    const before = readFileSync(join(root(), 'm.txt'), 'utf8');
    assert.match(before, /<<<<<<</, 'the control: the file is conflicted');
    await openMergeEditor();
    await waitFor(() => mergeViews().length === 1 && mergeEditors().length === 0, 'the merge view in place of the merge editor');
    assert.equal(readFileSync(join(root(), 'm.txt'), 'utf8'), before, 'the file on disk is as git left it');
  });

  it('leaves the merge editor with merge.everywhere off (the control)', async () => {
    await everywhere(false);
    await conflict();
    await openMergeEditor();
    await waitFor(() => mergeEditors().length === 1, 'the merge editor');
    assert.equal(mergeViews().length, 0);
  });
});
