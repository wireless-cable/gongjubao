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
import { isAsking, type Asking } from '../core/question';

export type { LogMenuOwner } from '../core/log/menu';

const owners = new Set<LogMenuOwner>();

/** The Log of the panel, whose selected commit a command without arguments takes. */
const LOG_VIEW = 'gongjubao.graph';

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
  return registerPageCommand(id, (_page, ...args) => run(...args));
}

/**
 * As `registerMenuCommand`, for a command that asks: `page` is where it was started, so its questions go over that page
 * (REQ-NTF-021). That is the Log or the History whose menu it is on, and the Log for a key, which acts on the commit that the Log
 * has selected. The two views run a command with their own questions as its last argument. Without a page it asks in the modal dialog.
 */
export function registerPageCommand(id: string, run: (page: Asking | undefined, ...args: any[]) => unknown): vscode.Disposable {
  return vscode.commands.registerCommand(id, (...args: unknown[]) => {
    if (isHistoryMenuContext(args[0])) return historyMenu?.(id, args[0]);
    let page: Asking | undefined;
    const last = args.at(-1);
    if (isAsking(last)) {
      page = last;
      args.pop();
    }
    else if (args.length === 0) page = [...owners].find((each) => each.webviewId === LOG_VIEW)?.questions;
    return runFromLogMenu(id, args, (...given) => run(page, ...given), {
      owners,
      warn: (text) => void safeWindow.showWarningMessage(typeof text === 'string' ? text : localise(text)),
      refused: (refused) => console.warn(`gongjubao: refused a Log menu context for ${refused}`),
      from: (owner) => { page = owner?.questions; },
    });
  });
}
