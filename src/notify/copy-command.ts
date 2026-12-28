import * as vscode from 'vscode';
import type { PasteLine } from '../core/review/quote';
import { safeWindow } from './messages';

/**
 * Puts command lines on the clipboard, one on each line; false when nothing was copied. A word with no form that is
 * safe in each shell is named instead: the user can type the command, and nothing that a paste could run is copied. So is
 * a word with a hidden secret, without which the command is not complete.
 */
export async function copyCommands(...lines: readonly PasteLine[]): Promise<boolean> {
  const unsafe = lines.flatMap((each) => ('unsafe' in each ? [each.unsafe] : []))[0];
  if (unsafe !== undefined) {
    void safeWindow.showWarningMessage(vscode.l10n.t('The command was not copied: PowerShell, cmd and Git Bash do not all read {0} as plain text. Type the command, and quote it for your shell.', JSON.stringify(unsafe)));
    return false;
  }
  const hidden = lines.flatMap((each) => ('hidden' in each ? [each.hidden] : []))[0];
  if (hidden !== undefined) {
    void safeWindow.showWarningMessage(vscode.l10n.t('The commands were not copied: {0} has a secret, which the copy would not have. Type the command with the full text.', JSON.stringify(hidden)));
    return false;
  }
  await vscode.env.clipboard.writeText(lines.map((each) => (each as { line: string }).line).join('\n'));
  return true;
}
