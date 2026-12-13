/**
 * Specification tables and test helpers that only tests read.
 *
 * Each was exported from `src/` and called by nothing there — a requirement's verified
 * wording kept as an oracle for a test, or a helper that walks a production table. Kept in
 * `src/` they read as unused code; here they are what they are: the tests' side of the check.
 * Both tiers import this module: the unit tests through vitest, the integration tests compiled.
 */
import type { BlameOptions } from '../../../src/core/blame/blame';
import type { ChangeStatus } from '../../../src/core/changes/decoration';
import type { ExplorerGitRow } from '../../../src/core/commands/explorer-git';
import { encodeQuery, type DocumentRef } from '../../../src/core/diff/revision';
import type { FilePatch } from '../../../src/core/patch/parse';
import type { Selection } from '../../../src/core/patch/build';
import { discovery, type DiscoveryOptions, type DiscoveryResult, type FileSystemPort } from '../../../src/core/repository/discovery';

// From src/core/a11y/announce.ts.
/**
 * REQ-A11Y-004: every state carried by colour is also carried by text or a shape.
 *
 * File statuses are **not** listed here. They already carry a badge in
 * `core/changes/decoration`, and restating them would be a second copy that can disagree with
 * the first — the first draft of this list did exactly that, giving unversioned a `U` badge
 * when git and this project both use `?`, and conflicted a description when it has a badge.
 * The test asserts that source instead.
 *
 * What remains are the states with no such table of their own. Each entry names the
 * non-colour carrier, held as data so a test can assert none of them is empty — the failure
 * this prevents is a state added later whose only distinguishing mark is a colour.
 */
export const NON_COLOUR_CUES: ReadonlyArray<{ state: string; cue: string }> = [
  { state: 'ref: local branch', cue: 'glyph in the chip and an aria-label naming the kind' },
  { state: 'ref: remote branch', cue: 'glyph in the chip and an aria-label naming the kind' },
  { state: 'ref: tag', cue: 'glyph in the chip and an aria-label naming the kind' },
  { state: 'ref: HEAD', cue: 'glyph in the chip and an aria-label naming the kind' },
  { state: 'graph lane', cue: 'the drawn edge shape, and the row label naming the refs' },
  { state: 'diff: added line', cue: '+ prefix in the patch text' },
  { state: 'diff: removed line', cue: '- prefix in the patch text' },
  { state: 'merge: resolved chunk', cue: '"— resolved" in the chunk label' },
  { state: 'merge: ignored chunk', cue: '"— ignored" in the chunk label' },
  { state: 'commit: author differs from committer', cue: 'a marker after the author name' },
];

// From src/core/a11y/announce.ts.
/**
 * REQ-A11Y-006: the media query animations are suppressed under.
 *
 * Named here rather than written inline so a test can assert the stylesheet contains it —
 * a rule that exists in one file and is forgotten in the next is the whole failure mode.
 */
export const REDUCED_MOTION = '@media (prefers-reduced-motion: reduce)';

// From src/core/apply/pick.ts.
/**
 * REQ-APL-021: the trailer `-x` writes, verbatim.
 *
 * Measured on git 2.55 — `(cherry picked from commit <full 40-character sha>)`, on its own
 * line after a blank one. Recorded so a caller checking whether the trailer arrived
 * compares against what git actually writes.
 */
export function cherryPickTrailer(hash: string): string {
  return `(cherry picked from commit ${hash})`;
}

// From src/core/blame/blame.ts.
export const NO_BLAME_OPTIONS: BlameOptions = {
  ignoreWhitespace: false,
  detectMovesWithinFile: false,
  detectMovesAcrossFiles: false,
  ignoreRevsFile: null,
  hidden: [],
};

// From src/core/changes/decoration.ts.
/** Every status REQ-CMT-011 names, for a test to check nothing was dropped. */
export const REQUIRED_STATUSES: readonly ChangeStatus[] = [
  'modified', 'added', 'deleted', 'renamed', 'copied',
  'unversioned', 'ignored', 'conflicted', 'missing',
];

// From src/core/changes/staging.ts.
/**
 * The specification's action ids, and the labels shown for them.
 *
 * **The ids are verified and two of the labels are not**, which this comment used to blur by
 * calling all of them verified. REQ-CMT-021 records `Git.Stage.Add`, `Git.Stage.Reset`,
 * `Git.Stage.Add.All` (*Stage All*) and `Git.Stage.Add.Tracked` (*Stage All Tracked*) — it
 * gives titles for the last two and **none for the first two**. So "Add to Index" and
 * "Remove from Index" are unrecorded: they may have been transcribed from the reference implementation's staging
 * area and may have been written here, and nothing in this repository can tell which.
 *
 * They are `Stage` and `Unstage` in the manifest now (REQ-CMT-026), because a reporter who
 * uses the reference implementation daily read them and asked *"what should these do?"*. The wording here stays
 * as the record of what was shown before, and the tension is real: this project's premise is
 * matching the specification's verified strings, and this is a deliberate step away from a string that
 * was never verified in the first place.
 */
export const STAGE_ACTIONS = {
  add: { id: 'Git.Stage.Add', title: 'Add to Index' },
  reset: { id: 'Git.Stage.Reset', title: 'Remove from Index' },
  addAll: { id: 'Git.Stage.Add.All', title: 'Stage All' },
  addTracked: { id: 'Git.Stage.Add.Tracked', title: 'Stage All Tracked' },
  revert: { id: 'Git.Stage.Revert', title: 'Revert' },
} as const;

// From src/core/commands/explorer-git.ts.
/**
 * The four rows of REQ-EDT-053's table this build cannot offer, and why.
 *
 * **The requirement's audit says "every one of them is a command this build already
 * registers", and that is wrong for these four** — counted against the 151 registered ids.
 * They are listed rather than dropped because REQ-LOG-121 settles what a menu does with a
 * command that does not exist: the row is **absent**, not greyed. Each of these is a feature
 * package, not a manifest line, and naming them here is what stops the next reader
 * re-discovering the gap.
 */
export const EXPLORER_GIT_ABSENT: ReadonlyArray<{ label: string; why: string }> = [
  {
    label: 'Commit File…',
    why: 'no command commits one path; `gongjubao.commit` is REQ-CMT-050\'s whole-selection commit',
  },
  {
    label: 'Show Current Revision',
    why: 'the single-sided views are Staged and Local (REQ-DIF-013); there is no HEAD-version command',
  },
  {
    label: 'Reset HEAD…',
    why: '`gongjubao.resetToHere` is REQ-RWR-010\'s reset *to a commit*, reached from the log, and takes one',
  },
  {
    label: 'Clone…',
    why: 'this extension has no clone command at all; the built-in `git.clone` is VS Code\'s',
  },
];

// From src/core/commands/explorer-git.ts.
/** Every command the submenu may run, for the gate that checks each is registered. */
export const explorerGitCommands = (): string[] => EXPLORER_GIT_MENU.map((row) => row.command);

// From src/core/commands/explorer-git.ts.
/**
 * The rows that need a repository worked out from the clicked file (REQ-EDT-054).
 *
 * Read by `UT-EDT-054` and by nothing else, deliberately: the adapter resolves the scope in
 * one place — `invokedOn`, which now reads a URI — rather than per command, so a list the
 * adapter *consulted* would be a second answer to the same question.
 */
export const repositoryScopedRows = (): ExplorerGitRow[] =>
  EXPLORER_GIT_MENU.filter((row) => row.scope === 'repository');

// From src/core/commit/rollback.ts.
/**
 * REQ-CMT-061 forbids a "don't ask again" for whole-file rollback.
 *
 * Stated as a value rather than an absence, so a future package adding suppression to
 * every other dialog cannot quietly add it here too.
 */
export const ROLLBACK_SUPPRESSIBLE = false;

// From src/core/diff/revision.ts.
/**
 * Two refs for the same revision and path produce the same URI, so VS Code reuses one
 * document rather than opening a second (REQ-DIF-002's acceptance).
 */
export function sameDocument(a: DocumentRef, b: DocumentRef): boolean {
  return encodeQuery(a) === encodeQuery(b) && a.path === b.path;
}

// From src/core/git/invocation.ts.
/** Subcommands whose path output must be NUL-delimited (REQ-GIT-021). */
export const NUL_REQUIRED = new Set(['status', 'ls-files', 'diff', 'diff-index', 'diff-tree']);

// From src/core/git/invocation.ts.
/**
 * Whether an argv that lists paths is safely parseable.
 *
 * Paths may contain newlines, so line-based parsing of `git status` output is not a
 * style preference — it is a correctness bug waiting for a file named `a\nb`.
 */
export function requiresNulDelimiter(args: readonly string[]): boolean {
  const subcommand = args.find((a) => !a.startsWith('-') && a !== '-c');
  if (!subcommand || !NUL_REQUIRED.has(subcommand)) return false;
  // `--name-status` and friends emit paths; `--stat` and `--shortstat` emit a summary.
  if (subcommand === 'diff' || subcommand === 'diff-index' || subcommand === 'diff-tree') {
    return args.some((a) => a === '--name-only' || a === '--name-status' || a === '--raw');
  }
  return true;
}

// From src/core/git/invocation.ts.
export function hasNulFlag(args: readonly string[]): boolean {
  return args.includes('-z') || args.includes('--null');
}

// From src/core/gutter/hunks.ts.
/**
 * REQ-EDT-002's actions, with the wording the specification records.
 *
 * Each acts on one hunk only, which is what makes the popup useful rather than a
 * duplicate of the file-level menu.
 */
export const CHANGE_ACTIONS = [
  { id: 'rollbackChange', title: 'Rollback This Change' },
  { id: 'showDiffForChange', title: 'Show Diff for This Change' },
  { id: 'copyPreviousContent', title: 'Copy Previous Content' },
  { id: 'stageChange', title: 'Stage This Change' },
] as const;

// From src/core/stash/stash.ts.
/** REQ-SHV-003's verified operation labels. */
export const STASH_ACTIONS = ['Pop', 'Apply', 'Unstash…', 'Drop', 'Clear'] as const;

// From src/core/repository/discovery.ts.
/**
 * The walk, run to completion without pausing.
 *
 * Every test of the walk itself calls this, because "what did it find" is a question about the
 * answer rather than about the pacing.
 */
export function discover(fs: FileSystemPort, root: string, options: DiscoveryOptions): DiscoveryResult {
  const run = discovery(fs, root, options);
  let step = run.next();
  while (!step.done) step = run.next();
  return step.value;
}

// From src/core/commands/explorer-git.ts.
/**
 * REQ-EDT-053's table, in its groups and its order.
 *
 * The last two groups are not in the requirement's table and are kept: it says "at least the
 * following", and Add to `.gitignore`, Add to exclude, Open on Remote and Copy Link to
 * Remote were the submenu's original five.
 */
export const EXPLORER_GIT_MENU: readonly ExplorerGitRow[] = [
  { command: 'gongjubao.stage', group: '1_file@1', scope: 'file' },

  { command: 'gongjubao.annotate', group: '2_inspect@1', scope: 'file' },
  { command: 'gongjubao.showDiff', group: '2_inspect@2', scope: 'file' },
  { command: 'gongjubao.compareWithRevision', group: '2_inspect@3', scope: 'file' },
  { command: 'gongjubao.compareWithBranch', group: '2_inspect@4', scope: 'file' },
  // REQ-DIF-124, beside Compare with Branch or Tag….
  { command: 'gongjubao.compareWithWorktree', group: '2_inspect@5', scope: 'file' },
  { command: 'gongjubao.showHistory', group: '2_inspect@6', scope: 'file' },

  { command: 'gongjubao.rollback', group: '3_undo@1', scope: 'file' },

  { command: 'gongjubao.push', group: '4_sync@1', scope: 'repository' },
  { command: 'gongjubao.pull', group: '4_sync@2', scope: 'repository' },
  { command: 'gongjubao.fetch', group: '4_sync@3', scope: 'repository' },

  { command: 'gongjubao.merge', group: '5_apply@1', scope: 'repository' },
  { command: 'gongjubao.rebase', group: '5_apply@2', scope: 'repository' },

  { command: 'gongjubao.showBranches', group: '6_refs@1', scope: 'repository' },
  { command: 'gongjubao.createBranch', group: '6_refs@2', scope: 'repository' },
  { command: 'gongjubao.createTag', group: '6_refs@3', scope: 'repository' },

  { command: 'gongjubao.stashChanges', group: '7_stash@1', scope: 'repository' },
  { command: 'gongjubao.showStash', group: '7_stash@2', scope: 'repository' },

  { command: 'gongjubao.manageRemotes', group: '8_remotes@1', scope: 'repository' },
  { command: 'gongjubao.openOnRemote', group: '8_remotes@2', scope: 'file' },
  { command: 'gongjubao.copyLinkToRemote', group: '8_remotes@3', scope: 'file' },

  { command: 'gongjubao.addToGitignore', group: '9_ignore@1', scope: 'file' },
  { command: 'gongjubao.addToExclude', group: '9_ignore@2', scope: 'file' },
];

// From src/core/patch/build.ts: a selection of every hunk, which the patch tests build from.
export function wholeFile(file: FilePatch): Selection {
  return { hunks: new Set(file.hunks.map((hunk) => hunk.index)) };
}
