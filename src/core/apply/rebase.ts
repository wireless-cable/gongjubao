/**
 * Rebase, the non-rewriting way in (REQ-APL-010…013).
 *
 * Pure. REQ-APL-010 is emphatic about one label — `--rebase-merges` is *Recreate commits
 * topology*, **not** "Preserve merges", which is what the old flag was called and what
 * everyone still writes. Getting that wrong would be quoting a name git itself retired.
 */

import { message, type Message } from '../l10n/message';
import type { GitVersion } from '../git/pathspec';
import { notOptions } from '../git/invocation';

interface RebaseOption {
  id: string;
  /** Empty for the one entry that is a dialog control rather than a flag. */
  flag: string;
  description: string;
}

/** REQ-APL-010's eight, in the requirement's order, with its verified descriptions. */
export const REBASE_OPTIONS: readonly RebaseOption[] = [
  { id: 'onto', flag: '--onto', description: 'Specify a new base for the rebased commits' },
  { id: 'interactive', flag: '--interactive', description: 'Edit commits before rebasing' },
  { id: 'updateRefs', flag: '--update-refs', description: 'Auto-update branches pointing to rebased commits' },
  { id: 'rebaseMerges', flag: '--rebase-merges', description: 'Recreate commits topology' },
  { id: 'switchBranch', flag: '', description: 'Select another branch to rebase' },
  { id: 'keepEmpty', flag: '--keep-empty', description: 'Do not remove empty commits during rebase' },
  { id: 'root', flag: '--root', description: 'Rebase all commits in the branch' },
  { id: 'autosquash', flag: '--autosquash', description: 'Auto-squash commits marked for fixup or squash' },
];

/** `--update-refs` arrived in git 2.38. */
export const UPDATE_REFS_SINCE = { major: 2, minor: 38 } as const;

/**
 * Why an option cannot run on this git, or `null` when it can.
 *
 * REQUIREMENTS.md's preamble: "a feature that needs a newer git is disabled with a stated
 * reason". The dialog offered `--update-refs` to every git, and on one older than 2.38 the rebase
 * then failed on an unknown option. An unknown version is not a reason: git says so itself.
 */
export function unavailableReason(option: RebaseOption, version: GitVersion | null): Message | null {
  if (option.id !== 'updateRefs' || version === null) return null;
  const { major, minor } = UPDATE_REFS_SINCE;
  const ok = version.major !== major ? version.major > major : version.minor >= minor;
  return ok ? null : message('Needs git {0}.{1} or later; this is git {2}.{3}.{4}.', major, minor, version.major, version.minor, version.patch);
}

/**
 * The rebase editor shows git's pick … update-ref rows, and `--rebase-merges` adds
 * `label`, `reset` and `merge` rows it cannot show — the plan written back would drop them,
 * and with them the merges the option exists to keep.
 */
export const EDITOR_CANNOT_SHOW_MERGES = message(
  'Edit commits before rebasing cannot be combined with Recreate commits topology: the rebase editor cannot show the merge rows it adds.',
);

export function editorCannotShowMerges(options: readonly string[]): boolean {
  return options.includes('interactive') && options.includes('rebaseMerges');
}

/**
 * REQ-APL-041: an options row. The sentence stays the label and the git option it passes is the
 * row's grey description; an option that takes a value shows it (`--onto <new base>`), the switch-branch
 * control the argument it stands for. A reason the option cannot run goes underneath.
 */
export function optionRow(option: { id: string; flag: string; description: string }, reason: string | null):
  { label: string; description: string; id: string; reason: string | null; detail?: string } {
  const shown = SHOWN_FLAG[option.id] ?? option.flag;
  return { label: option.description, description: shown, id: option.id, reason, ...(reason ? { detail: reason } : {}) };
}

/** The rows whose flag takes a value, or that stand for an argument rather than a flag. */
const SHOWN_FLAG: Readonly<Record<string, string>> = { onto: '--onto <new base>', switchBranch: '<branch>', message: '-m <message>' };

/**
 * REQ-APL-041: the rebase dialog's hint names the one option the rebase always passes. `--no-autostash`:
 * git's autostash gives the staging back unstaged, so a dirty tree is offered Stash and Continue instead.
 */
export const REBASE_PLACEHOLDER = message('Select none for the ordinary behaviour; it runs with --no-autostash, and uncommitted changes are offered Stash and Continue');

/** REQ-APL-040: what `origin/HEAD` points to (`origin/main`), quiet and empty when it is not set. */
export function remoteHeadArgs(): string[] {
  return ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'];
}

/**
 * REQ-APL-040: the new base Rebase proposes. The remote default branch, as `remoteHeadArgs`
 * answered it; else the upstream; else nothing. Never a local branch: an answer outside `origin/` is passed over.
 */
export function rebaseDefault(remoteHead: string | null, upstream: string | null): string {
  const head = remoteHead?.trim() ?? '';
  return head.startsWith('origin/') ? head : upstream ?? '';
}

interface RebaseRequest {
  /** The new base. */
  upstream?: string;
  /** `--onto <newBase>`, when the new base differs from the upstream. */
  onto?: string;
  /** The branch to rebase, when it is not the current one. */
  branch?: string;
  options?: readonly string[];
}

export function rebaseArgs(request: RebaseRequest): string[] {
  const chosen = new Set(request.options ?? []);
  // REQ-APL-041: whatever `rebase.autoStash` says; the dialog stashes itself, keeping the staging.
  const args = ['rebase', '--no-autostash'];

  for (const option of REBASE_OPTIONS) {
    // `onto` carries a value and `switchBranch` is a dialog control, not a flag.
    if (option.flag === '' || option.id === 'onto') continue;
    if (chosen.has(option.id)) args.push(option.flag);
  }
  if (request.onto) args.push('--onto', request.onto);

  args.push('--end-of-options');
  if (request.upstream) args.push(request.upstream);
  if (request.branch) args.push(request.branch);
  return args;
}

// REQ-APL-011's three actions are **not** here. WP-0.5 built them in
// `core/repository/operation.ts` — `describeOperation('rebase')` already returns
// `['continue', 'skip', 'abort']` with the verified labels Continue Rebase, Skip Commit
// and Abort Rebase, and `operationArgs` already produces the argv. The in-progress
// indicator is where the requirement says they must appear, and it consumes those.
// A second copy here would be two lists to keep in step for no gain.

/** REQ-APL-013's verified body, both sentences. */
export const PUBLISHED_REBASE_WARNING =
  'You are trying to rebase some commits already pushed to a protected branch. ' +
  'Rebasing them would duplicate commits, which is not recommended and most likely unwanted.';

export const PUBLISHED_REBASE_CHOICES = { proceed: 'Rebase Anyway', cancel: 'Cancel' } as const;

/**
 * REQ-APL-012: aborting where other roots already succeeded.
 *
 * The specification's verified question, with the roots named — an abort that silently leaves two
 * of three repositories rebased is a state nobody asked for and nobody can see.
 */
export function abortRollbackQuestion(aborting: string, succeeded: readonly string[]): Message {
  return succeeded.length === 1
    ? message('Do you want to rollback the successful rebase in {0}?', succeeded[0] as string)
    : message('Abort rebase in {0} only or also rollback rebase in {1}?', aborting, succeeded);
}

export const ABORT_ROLLBACK_CHOICES = { only: 'Abort Only', rollback: 'Abort and Rollback' } as const;

/**
 * Put a repository's branch back where it was before a multi-repository rebase moved it
 * (REQ-APL-012). `--keep`, not `--hard`: it refuses rather than overwriting a working-tree
 * change, and the user's uncommitted work is not part of what is being rolled back.
 */
export function rebaseRollbackArgs(before: string): string[] {
  return ['reset', '--keep', ...notOptions(before), '--'];
}
