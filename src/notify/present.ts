import type { Notification } from '../core/notify/notification';
import { ACTIONS } from '../core/notify/notification';
import type { GitConsole } from '../console/git-console';
import { localise } from '../l10n';
import { message } from '../core/l10n/message';
import { safeWindow } from './messages';

/**
 * Shows a notification and dispatches the action the user picked (REQ-NTF-001…002).
 *
 * "Show details in console" is handled here, because every failure carries it and no
 * caller should have to remember to wire it up.
 */
export async function present(
  notification: Notification,
  console: GitConsole,
  handlers: Record<string, () => void | Promise<void>> = {},
): Promise<string | undefined> {
  // The first detail line only: a failure's detail is the whole of git's stderr, and a
  // balloon carrying all of it is a balloon nobody can dismiss. The rest is in the console,
  // which is what "Show details in console" is for.
  const first = notification.detail?.[0];
  const head = localise(notification.message);
  const line = first === undefined ? '' : localise(first).split('\n')[0] ?? '';
  // A headline that is a sentence (a failure, with its period) is followed by git's line as
  // the next sentence; a headline that is a label (an aggregate's "Committed in 2 repositories") by
  // a dash.
  const headline = first === undefined ? head
    : localise(/[.?!]$/.test(head) ? message('{0} {1}', head, line) : message('{0} — {1}', head, line));
  const titles = notification.actions.map((action) => action.title);

  const show =
    notification.severity === 'error'
      ? safeWindow.showErrorMessage
      : notification.severity === 'warning'
        ? safeWindow.showWarningMessage
        : safeWindow.showInformationMessage;

  const picked = await show(headline, ...titles);
  if (picked === undefined) return undefined;

  const action = notification.actions.find((candidate) => candidate.title === picked);
  if (!action) return undefined;

  if (action.id === ACTIONS.showDetails.id) {
    console.reveal(notification.consoleEntryId);
    return action.id;
  }

  await handlers[action.id]?.();
  return action.id;
}
