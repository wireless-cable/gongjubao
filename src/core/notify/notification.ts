/**
 * What a notification says and offers (REQ-NTF-001…004, REQ-TW-011).
 *
 * Pure: building the message and choosing the actions is decided here, so the rules can
 * be tested without a running window.
 */

import { message, type Message, type MessageArg } from '../l10n/message';

type Severity = 'info' | 'warning' | 'error';

interface NotificationAction {
  /** Stable id the adapter dispatches on. */
  id: string;
  /** The specification's verified label where one exists. */
  title: string;
}

export interface Notification {
  severity: Severity;
  message: Message;
  /**
   * The lines under the headline, one per element.
   *
   * A list rather than one string with newlines in it: the aggregate's detail is a row per
   * repository, and joining them here would hand a translator one block containing N
   * sentences. The presenter shows the first line and the console has the rest.
   */
  detail?: readonly Message[];
  actions: NotificationAction[];
  /** The console entry this refers to, for "Show details in console" (REQ-TW-011). */
  consoleEntryId?: number;
}

/**
 * The follow-up actions REQ-NTF-001 names as verified balloon links.
 *
 * Kept in one place so every operation uses the same wording — a user who learns
 * "Restore" on a deleted branch should not meet "Undelete" somewhere else.
 */
export const ACTIONS = {
  showDetails: { id: 'showDetails', title: 'Show details in console' },
  viewCommits: { id: 'viewCommits', title: 'View Commits' },
  restore: { id: 'restore', title: 'Restore' },
  deleteTrackedBranch: { id: 'deleteTrackedBranch', title: 'Delete Tracked Branch' },
  resolve: { id: 'resolve', title: 'Resolve…' },
  undo: { id: 'undo', title: 'Undo' },
  editAgain: { id: 'editAgain', title: 'Edit again' },
  forcePushAnyway: { id: 'forcePushAnyway', title: 'Force push anyway' },
  updateForcePushedBranch: { id: 'updateForcePushedBranch', title: 'Update Force-Pushed Branch' },
} as const satisfies Record<string, NotificationAction>;

/**
 * A failure notification: the operation, the repository, git's own message, and the way
 * to the console (REQ-NTF-002).
 */
export function failureNotification(input: {
  operation: string;
  repository: string;
  stderr: string;
  exitCode: number;
  consoleEntryId?: number;
  extraActions?: NotificationAction[];
}): Notification {
  // A line git redrew with `\r` (`Rebasing (1/1)\rerror: …`) reads as its last drawing,
  // the way the terminal it was written for shows it.
  const git = input.stderr.split('\n').map((line) => line.slice(line.lastIndexOf('\r') + 1)).join('\n').trim();
  const notification: Notification = {
    severity: 'error',
    message: message('Could not {0} in {1}.', input.operation, input.repository),
    // Git's own words, never a paraphrase (REQ-GIT-025) — which is why the whole of stderr
    // is the *argument* to a pattern that is nothing but `{0}`. Translating that pattern is
    // the identity, so the diagnostic reaches the reader exactly as git wrote it.
    detail: [git === '' ? message('git exited with {0}.', input.exitCode) : message('{0}', git)],
    actions: [...(input.extraActions ?? []), ACTIONS.showDetails],
  };
  if (input.consoleEntryId !== undefined) notification.consoleEntryId = input.consoleEntryId;
  return notification;
}

/** What an operation did to one repository. */
export interface RepositoryOutcome {
  repository: string;
  ok: boolean;
  /** A short phrase: `2 files`, `up to date`, `rejected`. */
  summary: Message;
}

/**
 * A repository whose step failed: git's own first line, carried as a value rather than as text to
 * translate (REQ-GIT-025). Multi-root commit and Update Project both use it.
 */
export function failedRow(repository: string, error: string): RepositoryOutcome {
  return { repository, ok: false, summary: message('{0}', error.split('\n')[0] ?? 'failed') };
}

/**
 * REQ-NTF-004: one notification for N repositories, listing each outcome.
 *
 * N notifications for one user action is the same information delivered N times, and the
 * user has to dismiss all of them.
 */
export function aggregate(input: {
  /**
   * What was done — "Committed", "Updated". A `MessageArg` so a caller that has localised
   * it can pass a `Message`; a caller still holding an English string passes that, and it
   * reaches the reader untranslated until that caller is converted too.
   */
  operation: MessageArg;
  outcomes: readonly RepositoryOutcome[];
  actions?: NotificationAction[];
  consoleEntryId?: number;
}): Notification {
  const failures = input.outcomes.filter((outcome) => !outcome.ok);
  const severity: Severity = failures.length === 0 ? 'info' : failures.length === input.outcomes.length ? 'error' : 'warning';

  const count = input.outcomes.length;
  const headline =
    count === 1
      ? message('{0} — {1}', input.operation, input.outcomes[0]?.repository ?? '')
      : message('{0} in {1} repositories', input.operation, count);

  const notification: Notification = {
    severity,
    message: headline,
    // The headline names the only repository; its row does not repeat it.
    detail: input.outcomes.map((outcome) => count === 1 ? outcome.summary : message('{0}: {1}', outcome.repository, outcome.summary)),
    actions: [...(input.actions ?? []), ...(failures.length > 0 ? [ACTIONS.showDetails] : [])],
  };
  if (input.consoleEntryId !== undefined) notification.consoleEntryId = input.consoleEntryId;
  return notification;
}
