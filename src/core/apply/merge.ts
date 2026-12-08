/**
 * Merge (REQ-APL-001…003).
 *
 * Pure. The options are the part worth pinning: REQ-APL-001 requires each to be labelled
 * with its effect rather than its flag, and the specification's wording is verified — so the table
 * below is the requirement, and the test reads it back.
 */

import { message, type Message } from '../l10n/message';

interface MergeOption {
  id: string;
  flag: string;
  /** The specification's verified description, which is what the user reads. */
  description: string;
  conflictsWith?: readonly string[];
}

/** REQ-APL-001's seven, in the requirement's order, with its verified descriptions. */
export const MERGE_OPTIONS: readonly MergeOption[] = [
  { id: 'noFf', flag: '--no-ff', description: 'Create a merge commit even if it can be fast-forwarded', conflictsWith: ['ffOnly', 'squash'] },
  { id: 'ffOnly', flag: '--ff-only', description: 'Merge only if it can be fast-forwarded', conflictsWith: ['noFf', 'squash'] },
  { id: 'squash', flag: '--squash', description: 'Create a single commit for all merged changes', conflictsWith: ['noFf', 'ffOnly'] },
  { id: 'message', flag: '-m', description: 'Specify a message for the merge commit' },
  { id: 'noCommit', flag: '--no-commit', description: 'Do not commit the merge result' },
  { id: 'noVerify', flag: '--no-verify', description: 'Bypass the pre-merge and commit message hooks' },
  { id: 'allowUnrelated', flag: '--allow-unrelated-histories', description: 'Allow merging histories that do not share a common ancestor.' },
];

interface MergeRequest {
  branch: string;
  options?: readonly string[];
  /** Used only when the `message` option is chosen. */
  message?: string;
}

export function mergeArgs(request: MergeRequest): string[] {
  const chosen = new Set(request.options ?? []);
  const args = ['merge'];

  for (const option of MERGE_OPTIONS) {
    if (!chosen.has(option.id)) continue;
    if (option.id === 'message') {
      // `-m` takes its value as the next argument, so it is emitted as a pair or not at all.
      if (request.message !== undefined && request.message.trim() !== '') args.push('-m', request.message);
      continue;
    }
    args.push(option.flag);
  }

  args.push('--end-of-options', request.branch);
  return args;
}

/** Options that contradict each other, as pairs, so a dialog can name both. */
export function conflictingMergeOptions(chosen: readonly string[]): Array<[string, string]> {
  const set = new Set(chosen);
  const pairs: Array<[string, string]> = [];
  for (const option of MERGE_OPTIONS) {
    if (!set.has(option.id)) continue;
    for (const other of option.conflictsWith ?? []) {
      if (set.has(other) && option.id < other) pairs.push([option.id, other]);
    }
  }
  return pairs;
}

/** `git merge-base --is-ancestor <branch> HEAD` — exit 0 means already merged. */
export function alreadyMergedProbeArgs(branch: string): string[] {
  return ['merge-base', '--is-ancestor', '--end-of-options', branch, 'HEAD'];
}

/** REQ-APL-002's verified wording. */
export function alreadyMergedMessage(branch: string): Message {
  return message("Branch '{0}' is already merged", branch);
}

