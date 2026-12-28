import * as vscode from 'vscode';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import { refuseWhenUntrusted } from '../git/operations';
import { landing, READ_NO_FOLLOW, workingEntry, writeNoFollow } from '../git/working-tree';
import type { Asking } from '../core/question';
import { safeWindow } from '../notify/messages';
import { askEither, changedMeanwhile, onOneLine, titled } from '../notify/question';

/**
 * A file's text on disk as git sees it: a symbolic link's own text, never the file it points at. '' when there is
 * none, or when a link takes its folder out of the repository.
 */
export async function diskText(root: string, path: string): Promise<string> {
  const at = workingEntry(root, path);
  if (at === null) return '';
  return 'link' in at ? at.link : readFile(at.file, { encoding: 'utf8', flag: READ_NO_FOLLOW }).catch(() => '');
}

/** A file's size on disk, or `null` when it cannot be read (absent is not large). With `root`, as `diskText` reads it. */
export async function sizeOnDisk(file: string, root: string | null = null): Promise<number | null> {
  const at = root === null ? { file } : workingEntry(root, relative(root, file));
  if (at === null || 'link' in at) return null;
  return stat(file).then((info) => info.size, () => null);
}

/**
 * A file's text as the user has it: an open editor's unsaved edits, else the disk's. A document with no
 * unsaved edits is not asked: VS Code reloads it from disk some time after the file changes, and until then
 * it holds the old text (IT-DIF-103 showed `local`, which an earlier suite had
 * written to s.txt, for the file the test had just rewritten).
 *
 * `root`: the repository whose working tree the file is in, read as git sees it (`diskText`; an editor on a link shows
 * the file it points at, so it is not asked). Null: read as VS Code's own documents are, through a link.
 */
export async function localText(file: string, root: string | null): Promise<string> {
  const path = root === null ? '' : relative(root, file);
  const at = root === null ? { file } : workingEntry(root, path);
  const open = at !== null && 'file' in at
    ? vscode.workspace.textDocuments.find((document) => document.uri.scheme === 'file' && document.uri.fsPath === file) : undefined;
  if (open?.isDirty) return open.getText();
  return root === null ? readFile(file, 'utf8').catch(() => '') : diskText(root, path);
}

/**
 * How `saveAsVsCode`, the diff's handover and a conflict lens's action open a file's document, and how the save edits
 * it; a tier-2 test hands an old or closed document, or a refused edit, through it.
 */
export const documents = {
  open: (uri: vscode.Uri): Thenable<vscode.TextDocument> => vscode.workspace.openTextDocument(uri),
  apply: (edit: vscode.WorkspaceEdit): Thenable<boolean> => vscode.workspace.applyEdit(edit),
};

/** The text without a leading byte order mark and with `\n` line ends: what two texts of one file are compared as. */
const plain = (text: string): string => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

/** The user told that a save was not started, as a link took the place of the file (`name`) or of its folder meanwhile. */
export function saidMoved(name: string): void {
  void safeWindow.showWarningMessage(vscode.l10n.t('Saving was not started: {0} is no longer the file that was opened. A symbolic link is in its place or in the place of its folder. Nothing was written, and your text stays in the view.', name));
}

/**
 * REQ-DIF-120, REQ-CNF-054: `text` saved into `file` as VS Code's own Save does, through the file's
 * document, so the save participants the user's settings turn on run (`editor.formatOnSave` with its language overrides
 * and `formatOnSaveMode`, `editor.codeActionsOnSave`, `files.trimTrailingWhitespace`, `files.insertFinalNewline`,
 * `files.trimFinalNewlines`), with VS Code's own timeout for them (`files.participants.timeout`). A formatter that fails
 * does not stop the save. The document takes VS Code's line ends and byte order mark for the file, so a file with mixed
 * line ends gets one, as with Ctrl+S. A file that is not there is made empty first.
 *
 * `shown`: the file's text as the view showed it. Unsaved text of the document that differs from it (or, with no
 * `shown`, from `text`) is replaced only when the user says so; that question also comes when the text was typed while
 * the save waited for VS Code to read the file. `kept`: the user kept it, nothing was written. `failed`: VS Code did not
 * save; the document is shown, and the user is told that its text is not saved.
 *
 * `allowed`: whether the file is still one the caller may write. VS Code's save follows a symbolic link, and the waits
 * here (the question above lasts as long as the user takes) leave time for another program to put one there, so it is
 * asked again right before each write. No longer allowed: `kept`, with the reason said, or `failed` once the document
 * has the text.
 *
 * `over`: the page that the question is over, and whether what else the caller compared is the same after it; `at`: the repository of the file. The editors
 * are usable while it is open, so the answer counts only for the text that it was about.
 */
export async function saveAsVsCode(file: string, text: string, shown: string | undefined, allowed: () => boolean,
  over: { page?: Asking | undefined; same?: () => Promise<boolean>; at?: Parameters<typeof refuseWhenUntrusted>[2] } = {}): Promise<'saved' | 'kept' | 'failed'> {
  // REQ-ARC-041: the callers ask first; asked here too, as every write outside git is.
  if (refuseWhenUntrusted('Saving', undefined, over.at)) return 'kept';
  const uri = vscode.Uri.file(file);
  const name = vscode.workspace.asRelativePath(file);
  const moved = (): 'kept' => {
    saidMoved(name);
    return 'kept';
  };
  // Checked and written with no wait between; false when nothing was written.
  const write = (content: string): boolean => {
    const real = allowed() ? landing(file) : null;
    if (real === null) return false;
    writeNoFollow(real, content);
    return true;
  };
  if (!allowed() || (!existsSync(file) && !write(''))) return moved();
  let document = await liveDocument(await documents.open(uri));
  // A document with no unsaved text can still hold the file as it was before another program (git) changed it: VS Code
  // reloads it some time after the change, and a save before that fails as "modified since". Wait for the reload; a
  // document that does not come to the disk's text in 3 s is passed over, and the file written directly, with no
  // participants.
  if (!document.isDirty) {
    const current = await reloaded(document, file);
    if (!current) return write(text) ? 'saved' : moved();
    document = current;
  }
  // The document's text before the edit below, when it had no unsaved text: then it is the file's text (`reloaded`).
  const before = document.isDirty ? undefined : document.getText();
  if (document.isDirty && plain(document.getText()) !== plain(shown ?? text)) {
    const replace = vscode.l10n.t('Save and Replace');
    const onDisk = () => readFile(file, 'latin1').catch(() => null);
    const [version, bytes] = [document.version, await onDisk()];
    const picked = await askEither(over.page, {
      ...titled(vscode.l10n.t('{0} has unsaved changes in its editor.', onOneLine(name)),
        vscode.l10n.t('This comparison does not show them. If you continue, the save replaces them. To get them back, use Undo in that editor.')),
      buttons: [replace], repository: over.at ?? null,
    });
    if (picked !== replace) return 'kept';
    if (!allowed()) return moved();
    const unchanged = await onDisk() === bytes && (await over.same?.() ?? true);
    // Last, with no wait after it: the user can type in the editor at any moment.
    if (!unchanged || document.isClosed || document.version !== version) {
      changedMeanwhile(replace);
      return 'kept';
    }
  }
  if (!allowed()) return moved();
  // The document writes the file's own byte order mark; one in the text would be a second.
  const body = text.replace(/^\uFEFF/, '');
  if (document.getText() !== body) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), body);
    // A refused edit saves nothing: a save now would write the editor's own text, and the view would lose its text.
    if (!(await documents.apply(edit))) return failed(document, name);
  }
  // The edit keeps the document open (VS Code closes no document with unsaved text), unless it closed before the edit.
  const saving = await liveDocument(document);
  if (!saving.isDirty) return 'saved';
  if (!allowed()) return failed(saving, name);
  if (await saving.save()) return 'saved';
  // The refused save ran the participants on our edit: this version is that text, and a later one has other edits.
  if (before !== undefined && await savedAfterReadingAgain(saving, file, body, before, saving.version, allowed)) return 'saved';
  return failed(saving, name);
}

/**
 * A document with no unsaved text can hold the file's text (compared as `plain`) while VS Code still has the time and
 * size of an older file: another program (git) wrote the text again with other line ends or a byte order mark, or
 * wrote twice while VS Code read it, and VS Code has not read the change yet. VS Code refuses that save as "File
 * Modified Since" (a newer file of another size), though the text on disk is the same. When the file still holds
 * `before` (the document's text before the edit) and the document holds only that edit (`version`, the version the
 * refused save left), the document is read again (Revert File, forced), the edit made again, and the document saved. Revert File works on the active editor,
 * so the document is shown, as the failed save shows it.
 */
async function savedAfterReadingAgain(document: vscode.TextDocument, file: string, body: string, before: string, version: number, allowed: () => boolean): Promise<boolean> {
  const bytes = await readFile(file).catch(() => undefined);
  if (bytes === undefined || plain(await vscode.workspace.decode(bytes, { encoding: document.encoding })) !== plain(before)) return false;
  const editor = await vscode.window.showTextDocument(document, { preview: false }).then((shown) => shown, () => undefined);
  if (!editor) return false;
  // Only our own edit is discarded: the document's version, read with no wait before the revert, is still the one the
  // refused save left (our edit, changed by the save participants); after any other edit (typed meanwhile) the text is
  // kept, and the save fails.
  if (document.version !== version) return false;
  // Revert File reverts the active editor when the command runs, so the active editor is checked last, with no wait
  // before the command.
  // ponytail: the command runs in the window after this check reaches it, so text typed, or another editor made active,
  // in those few ms is not seen here: the typing is discarded, or the other editor reverted. Acceptable: the user has
  // just pressed Save in the page, so no editor had the focus. If VS Code exposes a forced save (overwrite), a revert
  // of one URI, or the document's file time, use that and drop the revert.
  if (vscode.window.activeTextEditor?.document !== document) return false;
  await vscode.commands.executeCommand('workbench.action.files.revert');
  if (document.isDirty) return false;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), body);
  return await documents.apply(edit) && allowed() && document.save();
}

/**
 * The file's open document. VS Code closes a document an extension opened once no editor shows it, 3 minutes after it
 * was opened or when about 60 more were opened, and the object it handed out keeps the state it had: no unsaved text.
 * An edit through the file's URI then goes into a new document, and a save of the closed one writes nothing.
 */
export async function liveDocument(document: vscode.TextDocument): Promise<vscode.TextDocument> {
  return document.isClosed ? vscode.workspace.openTextDocument(document.uri) : document;
}

/** The document shown, and the user told that its text is not saved. */
async function failed(document: vscode.TextDocument, name: string): Promise<'failed'> {
  await vscode.window.showTextDocument(document, { preview: false }).then(undefined, () => undefined);
  void safeWindow.showErrorMessage(vscode.l10n.t('Could not save {0}. The text is in the editor of {0}. It is not saved. Save it in that editor or close it without saving.', name));
  return 'failed';
}

/**
 * The file's open document once it holds the text on disk (read in the document's encoding) or unsaved text, polled
 * for up to 3 s; undefined when it does not. Taken again on each poll (`liveDocument`): a document VS Code closed
 * meanwhile keeps its old text, and would be waited for to the end.
 */
export async function reloaded(given: vscode.TextDocument, file: string): Promise<vscode.TextDocument | undefined> {
  // The file is read and decoded again only when its size or time, or the document, changed since the last poll.
  let compared = '';
  for (let waited = 0; ; waited += 50) {
    const document = given = await liveDocument(given);
    if (document.isDirty) return document;
    const info = await stat(file).catch(() => undefined);
    const key = `${info?.size ?? -1}:${info?.mtimeMs ?? -1}:${document.version}`;
    if (key !== compared) {
      compared = key;
      const bytes = await readFile(file).catch(() => undefined);
      const disk = bytes === undefined ? '' : await vscode.workspace.decode(bytes, { encoding: document.encoding });
      if (document.isDirty || plain(document.getText()) === plain(disk)) return document;
    }
    if (waited >= 3000) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
