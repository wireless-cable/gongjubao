/**
 * What the status bar says (REQ-EDT-010…013).
 *
 * Pure: the text, the tooltip and whether an item appears at all are decided here, so
 * the phrasing can be tested without a window.
 */

import type { RepositoryState } from '../repository/state';
import { describeOperation, type OperationKind } from '../repository/operation';
import { message, type Message } from '../l10n/message';

export interface StatusBarItemModel {
  /** Codicons — `$(git-branch)` — are markup VS Code parses, not words to translate. */
  text: Message;
  /** One line per element; the adapter joins them, because a newline is not a language's. */
  tooltip: readonly Message[];
  command?: string;
  /** Prominent background, for a state the user must not miss (REQ-EDT-012). */
  warning?: boolean;
}

const shortHash = (oid: string | null): string => (oid ? oid.slice(0, 7) : '');

/** `↓2 ↑1` — absent when there is no upstream, which is not the same as zero. */
function trackingSuffix(state: RepositoryState): string {
  if (state.upstream === null) return '';
  if (state.ahead === 0 && state.behind === 0) return '';
  const parts: string[] = [];
  if (state.behind > 0) parts.push(`↓${state.behind}`);
  if (state.ahead > 0) parts.push(`↑${state.ahead}`);
  return ` ${parts.join(' ')}`;
}

export function relativeTime(then: number, now: number): Message {
  // Each unit is a whole sentence with its own agreement: appending an `s` is not a plural rule
  // outside English, and a noun phrase built *before* translation is out of a translator's reach.
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return message('just now');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return message('{0} {0,choice,1#minute|2#minutes} ago', minutes);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return message('{0} {0,choice,1#hour|2#hours} ago', hours);
  return message('{0} {0,choice,1#day|2#days} ago', Math.round(hours / 24));
}

/**
 * REQ-EDT-011's verified phrasing: *"{0} incoming commit(s)"*, *"{0} outgoing
 * commit(s)"*, *"Last fetch: {0}"*, distinguishing unknown from zero.
 */
export function branchTooltip(
  repository: string,
  state: RepositoryState,
  lastFetch: number | null,
  now: number,
): readonly Message[] {
  // The repository label is git data, carried by a pattern that is nothing but `{0}`.
  const lines: Message[] = [message('{0}', repository)];

  if (state.detached) lines.push(message('Detached HEAD — commits will not update any branch.'));
  else if (state.upstream === null) lines.push(message('No upstream branch — tracking is unknown.'));
  else {
    lines.push(message('Tracking {0}', state.upstream));
    // The `0#` alternative is not decoration. A choice form below every threshold takes the
    // *first* alternative, so `1#commit|2#commits` renders zero as "0 incoming commit" —
    // and zero is the case this tooltip exists to distinguish from "no upstream".
    lines.push(message(
      '{0} {0,choice,0#incoming commits|1#incoming commit|2#incoming commits}', state.behind));
    lines.push(message(
      '{0} {0,choice,0#outgoing commits|1#outgoing commit|2#outgoing commits}', state.ahead));
  }

  // "never this session" is prose, so it is nested rather than spliced in as English.
  lines.push(message('Last fetch: {0}',
    lastFetch === null ? message('never this session') : relativeTime(lastFetch, now)));
  return lines;
}

/**
 * The branch widget (REQ-EDT-010, REQ-EDT-011).
 *
 * In detached HEAD it shows the short hash with a detached indicator, because a branch
 * name would be a lie about where a commit would land.
 */
export function branchWidget(input: {
  repository: string;
  state: RepositoryState;
  /** Epoch ms of the last fetch, or null when this session has not fetched. */
  lastFetch?: number | null;
  now?: number;
}): StatusBarItemModel {
  const { state } = input;

  const name = state.detached
    ? `${shortHash(state.status.branch.oid)} (detached)`
    : (state.branch ?? state.unbornBranch ?? 'no branch');

  return {
    text: state.detached
      ? message('$(git-commit) {0}', name)
      : message('$(git-branch) {0}{1}', name, trackingSuffix(state)),
    tooltip: branchTooltip(input.repository, state, input.lastFetch ?? null, input.now ?? Date.now()),
    command: 'gongjubao.showBranches',
  };
}

const LABELS: Record<OperationKind, Message> = {
  none: message(''),
  merge: message('Merging'),
  rebase: message('Rebasing'),
  'cherry-pick': message('Cherry-picking'),
  revert: message('Reverting'),
  bisect: message('Bisecting'),
};

/**
 * The in-progress indicator (REQ-EDT-012).
 *
 * Returns null when nothing is in progress: an item that is always present but usually
 * empty is one the eye stops seeing, and this one must not be missable.
 */
export function operationWidget(input: {
  repository: string;
  operation: OperationKind;
  conflicts: number;
}): StatusBarItemModel | null {
  if (input.operation === 'none') return null;

  const descriptor = describeOperation(input.operation);
  const actions = descriptor.actions.map((action) => descriptor.labels[action]);

  return {
    // Two patterns rather than an optional tail: the conflict count agrees inside the
    // sentence it belongs to, and a `—` prefix is not a fragment a translator can move.
    text: input.conflicts > 0
      ? message('$(warning) {0} — {1} {1,choice,1#conflicted file|2#conflicted files}',
          LABELS[input.operation], input.conflicts)
      : message('$(warning) {0}', LABELS[input.operation]),
    tooltip: [
      // The operation is git's own word for what is in progress (REQ-A11Y-022).
      message('{0} is mid-{1}.', input.repository, input.operation),
      actions.length > 0
        // `·` is a separator this UI chose, not a list a language joins its own way, so the
        // labels are joined before they arrive. They come from `repository/operation.ts`,
        // which still holds them as plain strings.
        ? message('Available: {0}', actions.join(' · '))
        : message('No continue or abort action applies.'),
    ],
    command: 'gongjubao.showOperationActions',
    warning: true,
  };
}

