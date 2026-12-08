/**
 * Progress reporting and what cancellation leaves behind
 * (REQ-NTF-010, REQ-NTF-011, REQ-NTF-012).
 */

import { message, type Message, type MessageArg } from '../l10n/message';

/**
 * The phrasing shape REQ-NTF-011 verifies:
 * *"Cherry-Picking '{0}' ({1}/{2})"*.
 */
export function determinateTitle(
  operation: MessageArg,
  item: string,
  index: number,
  total: number,
): Message {
  return message("{0} '{1}' ({2}/{3})", operation, item, index, total);
}

export function percentComplete(index: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.round((index / total) * 100));
}

/**
 * REQ-NTF-012: cancelling must report what state the repository was left in.
 *
 * A partially-applied multi-step operation is the dangerous case — the user needs to
 * know that stopping did not undo what already landed.
 */
export function cancellationReport(input: {
  operation: MessageArg;
  repository: string;
  applied: number;
  total: number;
}): Message {
  if (input.applied === 0) {
    return message('{0} cancelled in {1}. Nothing was applied.', input.operation, input.repository);
  }
  if (input.applied >= input.total) {
    // "after all 1 steps had been applied" — a real defect this conversion surfaced, and a
    // one-word fix now that the pattern can agree with its own count.
    return message('{0} cancelled in {1} after all {2} {2,choice,1#step|2#steps} had been'
      + ' applied.', input.operation, input.repository, input.total);
  }
  // Both halves agree in number, and both agreements are now the *pattern's* to make: one
  // step is "That one is", several are "Those are". Picking the word here would hand a
  // translator two fragments and no way to agree them in a language that inflects more.
  return message(
    '{0} cancelled in {1} after {2} of {3} {3,choice,1#step|2#steps}.'
    + ' {2,choice,1#That one is|2#Those are} still applied.',
    input.operation, input.repository, input.applied, input.total);
}

