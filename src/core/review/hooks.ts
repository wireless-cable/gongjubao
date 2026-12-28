/**
 * Review mode: the hooks git can run for a command, so the page
 * names every one this repository has. From githooks(5) and measured (`post-index-change` in every pull and stash, `post-commit` in a rebase pull). Fails
 * closed: a command not in the table may run any hook.
 */

import { optionWords, subcommandOf } from './describe';

/** Every hook githooks(5) names that a command of ours can set off. */
export const ALL_HOOKS = [
  'applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg',
  'commit-msg', 'post-commit', 'pre-rebase', 'post-checkout', 'post-merge', 'pre-push', 'reference-transaction',
  'post-rewrite', 'pre-auto-gc', 'post-index-change', 'sendemail-validate', 'fsmonitor-watchman',
] as const;

/** What writes refs, what writes the index, and what may start `gc --auto`. */
const REFS = ['reference-transaction'];
const INDEX = ['post-index-change'];
const GC = ['pre-auto-gc'];
const COMMIT = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'];
const MERGE = ['pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-merge', 'post-checkout'];
const REBASE = ['pre-rebase', 'post-checkout', 'post-rewrite', 'prepare-commit-msg', 'commit-msg', 'post-commit'];

const TABLE: Readonly<Record<string, readonly string[]>> = {
  commit: [...COMMIT, ...INDEX, ...REFS, ...GC],
  merge: [...MERGE, ...INDEX, ...REFS, ...GC],
  rebase: [...REBASE, ...INDEX, ...REFS, ...GC],
  pull: [...MERGE, ...REBASE, ...INDEX, ...REFS, ...GC],
  fetch: [...REFS, ...GC],
  push: ['pre-push', ...REFS],
  'cherry-pick': [...COMMIT, ...INDEX, ...REFS, ...GC],
  revert: [...COMMIT, ...INDEX, ...REFS, ...GC],
  checkout: ['post-checkout', ...INDEX, ...REFS],
  switch: ['post-checkout', ...INDEX, ...REFS],
  reset: [...INDEX, ...REFS],
  // Measured: `--worktree`, `--staged` and both run post-checkout.
  restore: ['post-checkout', ...INDEX],
  rm: [...INDEX],
  add: [...INDEX],
  'update-index': [...INDEX],
  apply: [...INDEX],
  clean: [],
  stash: [...INDEX, ...REFS],
  branch: [...REFS],
  tag: [...REFS],
  'update-ref': [...REFS],
  worktree: ['post-checkout', ...INDEX, ...REFS],
  am: ['applypatch-msg', 'pre-applypatch', 'post-applypatch', ...COMMIT, ...INDEX, ...REFS, ...GC],
};

/** The hooks a command may run; `--no-verify` leaves out the ones it skips. */
export function hooksFor(argv: readonly string[]): readonly string[] {
  const sub = subcommandOf(argv);
  const listed = (sub !== null && TABLE[sub]) || ALL_HOOKS;
  // Measured: `commit --amend` runs post-rewrite.
  const hooks = sub === 'commit' && optionWords(argv).includes('--amend') ? [...listed, 'post-rewrite'] : listed;
  const skipped = optionWords(argv).includes('--no-verify') ? new Set(['pre-commit', 'commit-msg', 'pre-merge-commit', 'pre-push']) : new Set<string>();
  return [...new Set(hooks)].filter((hook) => !skipped.has(hook));
}
