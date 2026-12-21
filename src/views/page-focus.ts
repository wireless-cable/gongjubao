import * as vscode from 'vscode';
import { focusedAfter, isPageFocus } from '../core/page-focus';

let current = '';
const changed = new vscode.EventEmitter<string>();
/** The id of the view whose page has the keyboard focus, '' for none: the `gongjubao.focusedPage` context key. */
export const onDidChangeFocusedPage = changed.event;

function say(view: string, focused: boolean, shown: boolean): void {
  const next = focusedAfter(current, view, focused, shown);
  if (next === current) return;
  current = next;
  changed.fire(next);
}

/**
 * A view page's messages, without the ones that say whether it has the focus (REQ-CMD-031): those go to the context
 * key. A page that is hidden or closed is gone without a blur, so it has no focus then.
 */
export function onPageMessage(view: vscode.WebviewView, receive: (raw: unknown) => void): void {
  let closed = false;
  view.webview.onDidReceiveMessage((raw: unknown) => {
    if (isPageFocus(raw)) say(view.viewType, raw.focused, !closed && view.visible);
    else receive(raw);
  });
  view.onDidChangeVisibility(() => { if (!view.visible) say(view.viewType, false, false); });
  view.onDidDispose(() => {
    closed = true;
    say(view.viewType, false, false);
  });
}
