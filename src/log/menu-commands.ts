/**
 * The Log's commit and ref-chip menus are VS Code's own (`webview/context`), so VS Code runs the row's
 * command with the row's `data-vscode-context` as its argument. `runFromLogMenu` turns that context into the
 * arguments the command takes, and asks the Log that lists the row whether the item may run, before running it.
 */

import * as vscode from 'vscode';
import { runFromLogMenu, type LogMenuOwner } from '../core/log/menu';
import { isHistoryMenuContext } from '../core/history/protocol';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';

export type { LogMenuOwner } from '../core/log/menu';

const owners = new Set<LogMenuOwner>();

export function addLogMenuOwner(owner: LogMenuOwner): vscode.Disposable {
  owners.add(owner);
  return new vscode.Disposable(() => owners.delete(owner));
}

/** Who runs an item of the History's row menu (VS Code's own), given the row's context. */
let historyMenu: ((id: string, context: Record<string, unknown>) => unknown) | null = null;

export function setHistoryMenu(run: (id: string, context: Record<string, unknown>) => unknown): vscode.Disposable {
  historyMenu = run;
  return new vscode.Disposable(() => { historyMenu = null; });
}

/** `registerCommand`, for a command the Log's or the History's menu runs. */
export function registerMenuCommand(id: string, run: (...args: any[]) => unknown): vscode.Disposable {
  return vscode.commands.registerCommand(id, (...args: unknown[]) => isHistoryMenuContext(args[0])
    ? historyMenu?.(id, args[0])
    : runFromLogMenu(id, args, run, {
    owners,
    warn: (text) => void safeWindow.showWarningMessage(typeof text === 'string' ? text : localise(text)),
    refused: (refused) => console.warn(`gongjubao: refused a Log menu context for ${refused}`),
  }));
}
