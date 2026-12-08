/**
 * Reset, its four modes, and the recovery information it must leave behind
 * (REQ-RWR-010, REQ-RWR-011).
 *
 * The consequence strings are the specification's, verified in §14.2, and they are held here
 * rather than in the dialog because REQ-RWR-010 requires every mode to state its
 * consequence *in the UI*: a mode added without one would be a mode whose effect the user
 * has to guess, and keeping the text beside the flag makes that omission a type error.
 */

import { message, type Message } from '../l10n/message';
import { notOptions } from '../git/invocation';

/** The four modes, in the specification's order. */
export type ResetMode = 'soft' | 'mixed' | 'hard' | 'keep';

interface ResetModeInfo {
  readonly id: ResetMode;
  readonly label: string;
  /** git's flag. */
  readonly flag: string;
  /** What it does to the index and working tree, shown beside the choice. */
  readonly consequence: string;
  /**
   * Destroys uncommitted work, so REQ-RWR-010 requires a second, explicit confirmation.
   * Only Hard: `--keep` refuses rather than discards, which is the whole point of it.
   */
  readonly destructive?: boolean;
}

export const RESET_MODES: readonly ResetModeInfo[] = [
  {
    id: 'soft',
    label: 'Soft',
    flag: '--soft',
    consequence: 'Soft leaves index and working tree, just moves head pointer',
  },
  {
    id: 'mixed',
    label: 'Mixed',
    flag: '--mixed',
    consequence: 'Mixed resets index but not working tree',
  },
  {
    id: 'hard',
    label: 'Hard',
    flag: '--hard',
    consequence: 'Hard resets index and working tree. Changes in the working tree will be lost',
    destructive: true,
  },
  {
    // The reference implementation offers Keep and git documents it, but §14.2 quotes no tooltip for it, so this
    // one is ours and says what was measured: `--keep` reset a branch with an unrelated
    // dirty file and left that file alone, and refused — exit 128, `error: Entry 'f' not
    // uptodate. Cannot merge.` — when the dirty file was inside the range being reset.
    id: 'keep',
    label: 'Keep',
    flag: '--keep',
    consequence: 'Keep resets index and working tree, but refuses rather than discard uncommitted changes to affected files',
  },
];

export function resetMode(id: ResetMode): ResetModeInfo {
  const found = RESET_MODES.find((mode) => mode.id === id);
  if (!found) throw new Error(`unknown reset mode: ${id}`);
  return found;
}

/**
 * REQ-RWR-010: Hard is the only mode that silently destroys work, so it is the only one
 * that must ask twice. The wording names what is lost rather than asking "are you sure",
 * which is a question nobody reads.
 */
export function hardResetWarning(target: string): Message {
  // `--hard` is git's flag and stays git's flag (REQ-A11Y-022), which is why it sits in the
  // pattern rather than being translated around.
  return message('Reset --hard to {0} will discard all uncommitted changes in the working'
    + ' tree. This cannot be undone.', target);
}

export function resetArgs(mode: ResetMode, target: string): string[] {
  return ['reset', resetMode(mode).flag, ...notOptions(target), '--'];
}

/**
 * REQ-RWR-011: the prior HEAD, read *before* the reset.
 *
 * `--verify` matters. `git rev-parse --end-of-options HEAD` echoes the flag on stdout and
 * exits 0, so the caller stores `--end-of-options` as a SHA and offers to restore to it.
 * That defect has been found twice in this project; the shape is asserted at tier 1.
 */
export function priorHeadArgs(): string[] {
  return ['rev-parse', '--verify', '--end-of-options', 'HEAD'];
}

/** REQ-RWR-011: the notification names the SHA, because the reflog is the only other copy. */
export const RESTORE_PRIOR_HEAD = 'Restore previous HEAD';

/**
 * The mode's name as it reads mid-sentence.
 *
 * Not `label.toLowerCase()`. Lowercasing a *translated* word is wrong in German, where the
 * noun keeps its capital, and unsafe in Turkish, where `I` lowercases to a dotless `ı`.
 * Four short messages cost nothing, and each is a word a translator can inflect for the
 * slot it lands in.
 */
const MODE_IN_SENTENCE: Record<ResetMode, Message> = {
  soft: message('soft'),
  mixed: message('mixed'),
  hard: message('hard'),
  keep: message('keep'),
};

export function resetNotification(mode: ResetMode, target: string, priorHead: string): Message {
  return message('Reset {0} to {1}. Previous HEAD was {2}.',
    MODE_IN_SENTENCE[mode], target, priorHead.slice(0, 8));
}
