/**
 * Amend mode (REQ-CMT-045, REQ-CMT-046).
 *
 * The part that is easy to get wrong is turning it *off*: the message the user had typed
 * must come back, not be discarded. So the draft is kept beside the amended message
 * rather than overwritten by it.
 */

import { wild } from '../changes/path-filter';
import { message, type Message, type MessageArg } from '../l10n/message';

export interface AmendState {
  enabled: boolean;
  /** What the user had typed before amend was switched on. */
  draft: string;
  /** HEAD's message, loaded when amend was switched on. */
  headMessage: string;
}

export const NOT_AMENDING: AmendState = { enabled: false, draft: '', headMessage: '' };

/** Switch amend on, keeping the current text so it can be restored. */
export function enableAmend(current: string, headMessage: string): AmendState {
  return { enabled: true, draft: current, headMessage };
}

/**
 * Switch amend off, restoring what was typed before (REQ-CMT-045's acceptance).
 *
 * Typing text, enabling Amend, then disabling it must give the text back.
 */
export function disableAmend(state: AmendState): { state: AmendState; message: string } {
  return { state: NOT_AMENDING, message: state.draft };
}

/** The text the editor should show for a given state. */
export function messageFor(state: AmendState, typed: string): string {
  return state.enabled ? (typed === '' ? state.headMessage : typed) : typed;
}

/** `--amend` is the whole difference in the commit invocation. */
export function commitArgsFor(state: AmendState, base: readonly string[]): string[] {
  return state.enabled ? [...base, '--amend'] : [...base];
}

// --- The warning (REQ-CMT-046) ------------------------------------------------------

export interface PublishedCheck {
  branch: string | null;
  /** The branch matches `gongjubao.protectedBranches`. */
  protectedBranch: boolean;
  /** HEAD is an ancestor of, or equal to, the upstream — so it has been pushed. */
  pushed: boolean;
  upstream: string | null;
}

/**
 * Whether amending HEAD would rewrite something other people may already have
 * (REQ-CMT-046).
 *
 * Both conditions matter and for different reasons: a protected branch is a policy, and
 * a pushed commit is a fact. Either one earns the warning.
 */
export function amendWarning(check: PublishedCheck): Message | null {
  if (!check.protectedBranch && !check.pushed) return null;

  // The unnamed case is a message, not the string "this branch". It reaches the reader
  // through the same translation as the sentence quoting it, which a bare English fallback
  // spliced in as an argument never would.
  const branch: MessageArg = check.branch ?? message('this branch');

  const reasons: Message[] = [];
  if (check.protectedBranch) reasons.push(message('{0} is a protected branch', branch));
  if (check.pushed) {
    reasons.push(
      check.upstream
        ? message('this commit has already been pushed to {0}', check.upstream)
        : message('this commit has already been published'),
    );
  }

  // The reasons are a list the adapter joins with `Intl.ListFormat` — ", and " is English's
  // answer and not every language's, and joining here is the concatenation REQ-A11Y-020
  // forbids besides.
  return message('Amending will rewrite the commit at the tip of {0} — {1}.'
    + ' Publishing the result needs a force push, which overwrites what the remote has and'
    + ' breaks anyone who has already pulled it.', branch, reasons);
}

/** `git merge-base --is-ancestor HEAD @{upstream}` — pushed if it exits zero. */
export function pushedProbeArgs(): string[] {
  return ['merge-base', '--is-ancestor', 'HEAD', '@{upstream}'];
}

/** Glob match for `gongjubao.protectedBranches`, e.g. `release/*`. */
export function isProtected(branch: string | null, patterns: readonly string[]): boolean {
  if (branch === null) return false;
  // A star stays in its segment. Not a regular expression: a folder's own `*a*a*a…b` kept it busy for hours.
  const names = branch.split('/');
  return patterns.some((pattern) => {
    const parts = pattern.split('/');
    return parts.length === names.length
      && parts.every((part, at) => wild([...part], [...names[at]!], (char) => char === '*', (char, own) => char === own));
  });
}
