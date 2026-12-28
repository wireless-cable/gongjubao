/**
 * REQ-BRN-021's dialog for local changes in the way, for Checkout and Pull alike.
 *
 * The dialog stays a modal, and its file list is clickable and
 * expandable. A modal's text cannot hold either, so a fourth button, **Show Files (N)…**, opens every
 * file in a list that stays open while each opens its diff; Back or Escape returns to the same modal.
 */

import * as vscode from 'vscode';
import { localise } from '../l10n';
import { choiceFromButton, type localChangePrompt, type LocalChangeChoice } from '../core/sync/pull';
import type { Asking } from '../core/question';
import { askEither, type EitherQuestion } from '../notify/question';
import type { GitExecutor } from './executor';

/** Opens `path`'s diff, `against` on the left and the working tree on the right; set by `extension.ts`. */
export const localChangeDiffs: { open?: (root: string, path: string, against: string) => Promise<void> } = {};

/** The modal, as often as the user comes back from the file list; the choice made. */
export async function askLocalChanges(
  operation: string,
  prompt: ReturnType<typeof localChangePrompt>,
  files: readonly string[],
  git: GitExecutor,
  root: string,
  against: string,
  /** REQ-BRN-025: a branch switch's Show Files (N)… opens this page instead of the list; its Apply or Cancel ends the modal. */
  page?: () => Promise<void>,
  /** The view where the action started. */
  view?: Asking,
  /** Adds to the question what the caller knows: its repository, when there are several. */
  named = (asked: EitherQuestion): EitherQuestion => asked,
): Promise<LocalChangeChoice | 'page'> {
  const showFiles = vscode.l10n.t('Show Files ({0})…', files.length);
  for (;;) {
    const [smart, force] = prompt.buttons;
    const picked = await askEither(view, named({
      repository: { git, root },
      message: localise(prompt.message), detail: localise(prompt.detail),
      page: { title: localise(prompt.message), text: localise(prompt.commands), list: files },
      buttons: [smart, force, showFiles], safe: smart, sign: 'question',
    }));
    if (picked !== showFiles) return choiceFromButton(operation, picked);
    if (page) {
      await page();
      return 'page';
    }
    await showFileList(files, root, against);
  }
}

type Item = vscode.QuickPickItem & { path?: string };

/** Every file, each opening its diff and leaving the list open; resolves once the list is closed. */
function showFileList(files: readonly string[], root: string, against: string): Promise<void> {
  const picker = vscode.window.createQuickPick<Item>();
  picker.title = vscode.l10n.t('Local changes in the way — {0} against your files', against);
  picker.placeholder = vscode.l10n.t('Select a file to open its diff; Escape goes back to the question');
  picker.matchOnDescription = true;
  // Stays up while a diff opens beside it, so the next file is one click away.
  picker.ignoreFocusOut = true;
  picker.items = [
    { label: `$(arrow-left) ${vscode.l10n.t('Back')}` },
    ...files.map((path): Item => {
      const slash = path.lastIndexOf('/');
      return { label: path.slice(slash + 1), description: slash < 0 ? '' : path.slice(0, slash), path, iconPath: vscode.ThemeIcon.File, resourceUri: vscode.Uri.file(`${root}/${path}`) };
    }),
  ];
  return new Promise((resolve) => {
    picker.onDidAccept(() => {
      const [chosen] = picker.selectedItems;
      if (chosen?.path === undefined) {
        picker.hide();
        return;
      }
      void localChangeDiffs.open?.(root, chosen.path, against);
    });
    picker.onDidHide(() => {
      picker.dispose();
      resolve();
    });
    picker.show();
  });
}
