/**
 * Staging, unstaging, and the comparisons around the index (REQ-CMT-020…022).
 *
 * The index is the model. Checking a file in the commit view stages it; unchecking
 * unstages it. There is no inclusion set kept beside git, because any grouping the
 * extension invented would be state that can be lost independently of the user's work —
 * and REQ-CMT-020 requires every inclusion decision to be visible to `git status` run
 * externally.
 */

import { chunkPaths, planDelivery, DEFAULT_LIMIT, PATHSPEC_FROM_FILE_SINCE, RM_PATHSPEC_FROM_FILE_SINCE, type GitVersion } from '../git/pathspec';

/** The six comparisons REQ-CMT-022 requires, with the specification's verified labels. */
export const COMPARISONS = {
  threeVersions: { id: 'Git.Stage.Compare.Three.Versions', title: 'Compare HEAD, Staged and Local Version' },
  showStaged: { id: 'Git.Stage.Show.Staged', title: 'Show Staged Version' },
  showLocal: { id: 'Git.Stage.Show.Local', title: 'Show Local Version' },
  localVsStaged: { id: 'Git.Stage.Compare.Local.Staged', title: 'Compare with Staged Version' },
  stagedVsHead: { id: 'Git.Stage.Compare.Staged.Head', title: 'Compare with HEAD Version' },
  stagedVsLocal: { id: 'Git.Stage.Compare.Staged.Local', title: 'Compare with Local Version' },
} as const;

export type ComparisonId = keyof typeof COMPARISONS;

/** Which two sides a comparison shows. `three` is the three-way view. */
type Side = 'head' | 'staged' | 'local';

export const COMPARISON_SIDES: Record<ComparisonId, [Side, Side] | 'three'> = {
  threeVersions: 'three',
  // The "show" commands open one side; the pair records which, with itself as the other.
  showStaged: ['staged', 'staged'],
  showLocal: ['local', 'local'],
  localVsStaged: ['staged', 'local'],
  stagedVsHead: ['head', 'staged'],
  stagedVsLocal: ['staged', 'local'],
};

interface StagePlan {
  /** One invocation per batch, already bounded by the platform's argument limit. */
  batches: string[][];
  /** When set, the paths go through `--pathspec-from-file=-` on stdin instead. */
  pathspecFile?: readonly string[];
}

/** Stage paths (REQ-CMT-021), bounded per REQ-GIT-022. */
export function stageArgs(paths: readonly string[], version: GitVersion | null): StagePlan {
  return plan(['add', '--'], paths, version, ['add', '--pathspec-from-file=-', '--pathspec-file-nul']);
}

/** Unstage paths, keeping the working tree untouched. */
export function unstageArgs(paths: readonly string[], version: GitVersion | null): StagePlan {
  return plan(['restore', '--staged', '--'], paths, version, ['restore', '--staged', '--pathspec-from-file=-', '--pathspec-file-nul']);
}

/**
 * Unstaging in a repository with no commits.
 *
 * `git restore --staged` needs a HEAD to restore from; before the first commit there is
 * none, and `git rm --cached` is the only way back.
 */
export function unstageArgsUnborn(paths: readonly string[], version: GitVersion | null, limit = DEFAULT_LIMIT): StagePlan {
  // Older git: `rm --pathspec-from-file` is git 2.26; on 2.25 it is chunked like any older git.
  return plan(['rm', '--cached', '-r', '--'], paths, version, ['rm', '--cached', '-r', '--pathspec-from-file=-', '--pathspec-file-nul'], limit, RM_PATHSPEC_FROM_FILE_SINCE);
}

function plan(
  prefix: readonly string[],
  paths: readonly string[],
  version: GitVersion | null,
  fromFilePrefix: readonly string[],
  limit = DEFAULT_LIMIT,
  since: { readonly major: number; readonly minor: number } = PATHSPEC_FROM_FILE_SINCE,
): StagePlan {
  const delivery = planDelivery(prefix, paths, version, limit, since);
  if (delivery.kind === 'pathspec-file') {
    return { batches: [[...fromFilePrefix]], pathspecFile: delivery.paths };
  }
  return { batches: delivery.batches.map((batch) => [...prefix, ...batch]) };
}

/**
 * REQ-CMT-021's Stage All: everything, including files git does not yet track.
 *
 * `nested` names repositories inside this one's working tree, repository-relative. They
 * must be excluded, because a bare `git add --all` stages a nested repository as a
 * gitlink — git even warns about it — and REQ-GIT-032 forbids a nested working tree
 * appearing as content of its host at all. Observed against git 2.55 on the `nested`
 * fixture, where `git add -A` in the host staged `vendor/sdk`.
 */
export function stageAllArgs(nested: readonly string[] = []): string[] {
  return ['add', '--all', '--', '.', ...nested.map((path) => `:(exclude,literal)${path}`)];
}

/**
 * REQ-CMT-021's Stage All Tracked: updates what git already knows about.
 *
 * `--update` deliberately excludes untracked files, which is the whole difference from
 * Stage All and the reason both exist (REQ-CMT-013 keeps untracked files opt-in).
 */
export function stageAllTrackedArgs(nested: readonly string[] = []): string[] {
  return ['add', '--update', '--', '.', ...nested.map((path) => `:(exclude,literal)${path}`)];
}

export { chunkPaths };
