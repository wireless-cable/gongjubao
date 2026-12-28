import * as vscode from 'vscode';
import { localise } from '../l10n';
import { safeWindow, shownMessage } from '../notify/messages';
import { incomingMarksOf } from '../git/incoming';
import { editList, ListWatch, listFileOf } from '../git/repository-list';
import { INCOMING_FILE, marksCovering, pathMark, patternMarks, wideMarksRemoved, withMark, withoutMark } from '../core/changes/incoming';
import { printable } from '../core/git/delimited';
import type { Repository, RepositoryManager } from '../repository/manager';

/** REQ-CMT-110: Always Take Incoming on the rows of the Changes view. Paths are repository paths, a folder's ending in `/`. */
export class IncomingMarks {
  private readonly list: ListWatch;
  readonly onDidChange: vscode.Event<void>;

  constructor(private readonly repositories: RepositoryManager) {
    this.list = new ListWatch(repositories, INCOMING_FILE);
    this.onDidChange = this.list.onDidChange;
  }

  private edit(repository: Repository, change: (text: string) => string): boolean {
    const done = editList(repository, INCOMING_FILE, vscode.l10n.t('Always Take Incoming'), change, (path) =>
      vscode.l10n.t('The marks were not changed: {0} is a symbolic link or lies behind one, and they would be written into the file it points at.', path), this.repositories.git);
    if (done) this.list.fire();
    return done;
  }

  mark(repository: Repository, paths: readonly string[]): void {
    const unnamed = paths.filter((path) => pathMark(path) === null);
    if (unnamed.length > 0) void safeWindow.showWarningMessage(vscode.l10n.t('Not marked: {0}. A name with a line break cannot be in the list.', unnamed.map(printable).join(', ')));
    const marks = paths.flatMap((path) => pathMark(path) ?? []);
    if (marks.length > 0) this.edit(repository, (text) => marks.reduce(withMark, text));
  }

  /** Takes off every mark that covers one of `paths`, and says which of them covered more than that. */
  unmark(repository: Repository, paths: readonly string[]): void {
    const marks = incomingMarksOf(repository);
    const off = [...new Set(paths.flatMap((path) => marksCovering(path, marks)))];
    const own = new Set(paths.map(pathMark));
    if (!this.edit(repository, (text) => off.reduce(withoutMark, text))) return;
    const wide = off.filter((mark) => !own.has(mark));
    if (wide.length > 0) void safeWindow.showInformationMessage(localise(wideMarksRemoved(wide)));
  }

  /** A pattern, typed in one input; its button opens the list, where a mark with no file in the view now can be taken off. */
  async markPattern(repository: Repository, suggestion: string): Promise<void> {
    const input = vscode.window.createInputBox();
    input.title = vscode.l10n.t('Always Take Incoming — {0}', repository.identity.label);
    input.prompt = shownMessage(vscode.l10n.t('Files that match take the incoming version when it conflicts with your uncommitted changes. Example: *.lock, or gen/** from the repository root. Case matters.'));
    input.value = suggestion;
    input.buttons = [{ iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: vscode.l10n.t('Open the List File') }];
    input.onDidAccept(() => {
      const marks = patternMarks(input.value);
      if (!marks || marks.length === 0) {
        input.validationMessage = shownMessage(marks ? vscode.l10n.t('Enter a pattern.') : vscode.l10n.t('A pattern cannot have a line break.'));
        return;
      }
      this.edit(repository, (text) => marks.reduce(withMark, text));
      input.hide();
    });
    input.onDidChangeValue(() => { input.validationMessage = undefined; });
    input.onDidTriggerButton(() => {
      input.hide();
      // Made when there is none yet, so there is a file to open.
      if (this.edit(repository, (text) => text)) void vscode.window.showTextDocument(vscode.Uri.file(listFileOf(repository, INCOMING_FILE)));
    });
    const done = new Promise<void>((resolve) => { input.onDidHide(() => resolve()); });
    input.show();
    await done;
    input.dispose();
  }

  dispose(): void {
    this.list.dispose();
  }
}
