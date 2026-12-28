/**
 * What produced this conflict, said in the operation's own words (REQ-CNF-030, REQ-CNF-031).
 *
 * REQ-CNF-030 is unusually blunt: *"A generic 'there are conflicts' message is not
 * acceptable."* Every string below is the specification's, verified in §15.3, with its placeholders
 * filled from the repository rather than left as `{0}`.
 */

import { message, type Message } from '../l10n/message';

import { describeOperation, type OperationKind } from '../repository/operation';
import { displayArgument, pasteLine, type PasteLine } from '../review/quote';
import { visibleOnOneLine } from '../review/view';

interface FramingContext {
  readonly operation: OperationKind;
  /** The commit being applied, abbreviated, where the operation has one. */
  readonly commit: string | null;
  /** Its author, for the operations whose wording names them. */
  readonly author: string | null;
  /** The branch being rebased, or the stash being applied. */
  readonly subject: string | null;
  /** The other side: the branch merged, or where changes came from. */
  readonly other: string | null;
}

/**
 * The sentence shown above the conflict list.
 *
 * Each operation gets its own, because they answer genuinely different questions: a merge
 * conflict is about two branches, a cherry-pick conflict is about one commit somebody else
 * wrote, and an unstash conflict is about work that was never committed at all.
 */
export function framingFor(context: FramingContext): Message {
  switch (context.operation) {
    case 'merge':
      // "{0} Merged with Conflicts" is the dialog title; this is the description beneath it.
      return context.commit !== null && context.author !== null
        ? message('Conflicts during merge of commit {0} made by {1}', context.commit, context.author)
        : message('Merge conflicts detected. Resolve them before continuing the merge.');
    case 'cherry-pick':
      // Two patterns rather than one with an empty hole: `.trimEnd()` on a sentence with a
      // missing argument is a repair no translator can make, because in a language that
      // puts the hash first the trailing space is not at the end.
      return context.commit !== null
        ? message('Conflicts during cherry-picking commit {0}', context.commit)
        : message('Conflicts during cherry-picking');
    case 'revert':
      return context.commit !== null && context.author !== null
        ? message('Conflicts during revert of commit {0} made by {1}', context.commit, context.author)
        : message('Conflicts during revert');
    case 'rebase':
      return message('Merge conflicts detected. Resolve them before continuing rebase.');
    default:
      return message('Merge conflicts detected. Resolve them before continuing.');
  }
}

/** The unstash wording, which is not an `OperationKind` because git records no marker for it. */
export function unstashFraming(stash: string): Message {
  return message('Conflicts during unstashing {0}', stash);
}

export function uncommittedFraming(operation: string, source: string): Message {
  return message('Uncommitted changes that were saved before {0} have conflicts with files'
    + ' from {1}', operation, source);
}

/**
 * A conflict git keeps no marker for (REQ-CNF-030): a stash applied by Unstash, or the
 * uncommitted changes put back after an update or a checkout. Both are a stash apply, so
 * `state.operation` is `none` and nothing under `.git` says which. The extension knows what it
 * just ran, so it notes the source when the apply stops, with the paths it left conflicted.
 */
export type ConflictSource =
  | { readonly kind: 'unstash'; readonly stash: string }
  | { readonly kind: 'restore'; readonly operation: string; readonly from: string };

export interface ConflictNote {
  readonly source: ConflictSource;
  readonly paths: readonly string[];
}

/**
 * The noted source while every conflicted path is one that apply left; otherwise null — a
 * later conflict elsewhere (a patch applied with `-3`, say) is not that stash's.
 */
export function notedSource(note: ConflictNote | undefined, conflicted: readonly string[]): ConflictSource | null {
  if (!note || conflicted.length === 0) return null;
  return conflicted.every((path) => note.paths.includes(path)) ? note.source : null;
}

export function sourceFraming(source: ConflictSource): Message {
  return source.kind === 'unstash' ? unstashFraming(source.stash) : uncommittedFraming(source.operation, source.from);
}

/**
 * REQ-CNF-030's verified pane titles, as the merge view's two side headings. A side the
 * specification names nothing for is left out, and the view keeps REQ-CNF-010's heading.
 *
 * Keyed by git's side, not the reference implementation's left and right: this view always puts git's *ours* on
 * the left. During a rebase ours is what is already rebased and theirs is the commit being
 * replayed; when a stash is applied ours is the tree and theirs is the stash.
 */
export function paneTitles(context: {
  readonly operation: OperationKind;
  readonly subject: string | null;
  readonly other: string | null;
  readonly source: ConflictSource | null;
}): { ours?: Message; theirs?: Message } {
  const { source } = context;
  if (source?.kind === 'unstash') return { ours: message('Local changes'), theirs: message('Changes from stash') };
  if (source?.kind === 'restore') {
    return source.operation === 'pull'
      ? { ours: message('Changes from remote'), theirs: message('Your uncommitted changes') }
      : { theirs: message('Your uncommitted changes') };
  }
  if (context.operation === 'rebase') {
    // Four patterns, chosen by which parts are known, rather than one with empty holes
    // squeezed out afterwards. Collapsing whitespace is a repair that only works in a
    // language whose word order happens to put the holes at the end.
    const { subject, other } = context;
    const theirs = subject !== null && other !== null
      ? message('Rebasing {0} from {1}', subject, other)
      : subject !== null ? message('Rebasing {0}', subject)
        : other !== null ? message('Rebasing from {0}', other)
          : message('Rebasing');
    return { ours: message('Already rebased commits'), theirs };
  }
  return {};
}

/** The specification's operation-name template, verified. */
export function mergedWithConflicts(operation: string): Message {
  return message('{0} Merged with Conflicts', operation);
}

/**
 * REQ-CNF-031: Continue is disabled while anything is unresolved, and says how much.
 *
 * The count is the point. "Resolve the conflicts first" leaves the user hunting; naming the
 * number tells them whether they have missed one file or nine.
 */
export function continueTooltip(unresolved: number): Message | null {
  if (unresolved === 0) return null;
  return message('{0} unresolved {0,choice,1#file|2#files}', unresolved);
}

export function canContinue(unresolved: number): boolean {
  return unresolved === 0;
}

/**
 * `git rebase --continue` refuses while any tracked file has changes that are not
 * staged, an unrelated file as much as a resolved one edited again, with "You must edit all merge
 * conflicts and then mark them as resolved using git add", which names no file (git 2.56, measured).
 * `merge`, `cherry-pick` and `revert --continue` go through in the same state, and untracked files
 * stop nothing. Submodules are left out as git's own check leaves them out.
 *
 * Read with `status`, not `diff --name-only` (measured on git
 * 2.56, 2.29 and 2.25): with `diff.autoRefreshIndex=false` a file only touched was listed while git
 * continued; with `core.autocrlf=true` set after an LF commit and the file rewritten with CRLF none
 * was listed while git refused; and `git diff` rewrote the index's stat data even under
 * `GIT_OPTIONAL_LOCKS=0`, which `status` does not. The status list matched git's refusal in all 108
 * runs.
 */
export const UNSTAGED_READ = ['status', '--porcelain=v2', '-z', '--untracked-files=no', '--ignore-submodules=all'] as const;

/**
 * The paths `UNSTAGED_READ` reports changed in the working tree: ordinary (`1`), renamed or copied
 * (`2`, whose original path follows as its own NUL-terminated field) and unmerged (`u`) entries
 * whose working-tree column (`Y` of `XY`) is not `.`. A path may hold spaces, so it is everything
 * after the record's fixed fields.
 */
export function unstagedPaths(output: string): string[] {
  const fields = output.split('\0');
  const paths: string[] = [];
  for (let at = 0; at < fields.length; at += 1) {
    const record = fields[at] as string;
    const kind = record[0];
    const fixed = kind === '1' ? 8 : kind === '2' ? 9 : kind === 'u' ? 10 : 0;
    if (fixed === 0) continue;
    // A rename's original path is the next field, not a record.
    if (kind === '2') at += 1;
    const parts = record.split(' ');
    if (parts.length <= fixed || (parts[1] ?? '').length !== 2 || parts[1]?.[1] === '.') continue;
    paths.push(parts.slice(fixed).join(' '));
  }
  return paths;
}

/**
 * Each path as a literal pathspec, for `stash push`, which the executor runs with pathspec magic on
 * (`pathspecEnvFor`): a `*`, `:` or leading `-` in a name is the name, never magic or an option.
 */
const literal = (paths: readonly string[]): string[] => paths.map((path) => `:(literal)${path}`);

/**
 * REQ-CNF-050, *Stage and Continue*: the refused files staged as they are, so they go into
 * the commit being replayed. A deleted file's deletion is staged (git 2.x `add`). The paths as they
 * are: the executor runs `add` with `GIT_LITERAL_PATHSPECS=1`, which reads `:(literal)` as part of
 * the name (tier 2: "pathspec ':(literal)d.txt' did not match any files").
 */
export function stageUnstagedArgs(paths: readonly string[]): string[] {
  return ['add', '--', ...paths];
}

/**
 * REQ-CNF-050, *Stash and Continue*: the refused files set aside, the index kept, so the
 * staged resolutions stay staged and go into the commit (`--keep-index`; without it `stash push --
 * <path>` put a resolved file's index entry back to HEAD, measured on git 2.56). Untracked files are
 * not taken: they do not stop a rebase. The entry records the whole index too, and its worktree tree
 * is built on it, so it is never popped: a pop replayed the staged resolutions over the commits the
 * continue made after them. `restoreDiffArgs` restores it.
 */
export function stashUnstagedArgs(stashMessage: string, paths: readonly string[]): string[] {
  return ['stash', 'push', '--keep-index', '-m', stashMessage, '--', ...literal(paths)];
}

/**
 * The named files' unstaged changes as the stash entry `entry` holds them, as a patch: its index
 * (`^2`) to its worktree tree, which differ only in those files. Applied to the working tree with
 * `RESTORE_APPLY`, it brings back exactly those changes over whatever the continue committed, and
 * touches no other file; a deletion comes back unstaged (git 2.56). The
 * prefixes and switches are spelled out so no `diff.*` setting (`noprefix`, `external`, a textconv,
 * renames) changes the patch; the paths as they are, under the executor's literal pathspecs.
 */
export function restoreDiffArgs(entry: string, paths: readonly string[]): string[] {
  return ['diff', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3', '--src-prefix=a/', '--dst-prefix=b/',
    '--end-of-options', `${entry}^2`, entry, '--', ...paths];
}

/** `git apply` of `restoreDiffArgs`' patch on stdin: the working tree only, all or nothing. */
export const RESTORE_APPLY = ['apply', '--whitespace=nowarn'] as const;

/**
 * The commands Copy Restore Command gives for restoring the entry by hand: what the code runs
 * (`restoreDiffArgs`, `RESTORE_APPLY`), so no `diff.*` setting changes the patch, with no paths (the
 * entry's two trees differ only in the named files). Both halves run at the repository's root (`-C`): run from a
 * subdirectory, `diff` lists only the files under it and `apply` skips the rest, exiting 0, so a
 * Drop Stash after it lost the other files' changes.
 *
 * The patch goes through a file and not a pipe: Windows PowerShell 5.1 reads a pipe between two programs as lines of text,
 * and writes them with CRLF and in ASCII. That shell has no `&&` either, so the second line also runs after a first one
 * that failed. The name of the file has the whole hash of the entry, which alone decides the patch, so what an earlier
 * paste left for another entry is never applied. In a terminal `git diff` opens its pager also when it writes to a file, and
 * a pager that waits takes the second line as its keys.
 */
export function restoreCommand(entry: string, root: string, gitDir: string, platform: string = process.platform): PasteLine[] {
  const file = `${gitDir}/${restorePatchName(entry)}`;
  const [diff, ...args] = restoreDiffArgs(entry, []).filter((arg) => arg !== '--end-of-options' && arg !== '--');
  return [
    pasteLine([['git', '-C', root, '--no-pager', diff as string, `--output=${file}`, ...args]], platform),
    pasteLine([['git', '-C', root, ...RESTORE_APPLY, file]], platform),
  ];
}

/** The file that the lines of `restoreCommand` leave in the git directory. */
export const restorePatchName = (entry: string): string => `gongjubao-restore-${entry}.patch`;

/** `sequencer/opts`' settings that change what one commit becomes, as the option of `git cherry-pick` and `git revert`. */
const SEQUENCE_OPTIONS: Readonly<Record<string, string>> = {
  'options.record-origin': '-x', 'options.signoff': '-s', 'options.allow-empty': '--allow-empty',
  'options.allow-empty-message': '--allow-empty-message', 'options.keep-redundant-commits': '--keep-redundant-commits',
  'options.drop-redundant-commits': '--empty=drop',
  'options.mainline': '-m ', 'options.strategy': '--strategy=', 'options.strategy-option': '-X', 'options.gpg-sign': '-S',
};

/**
 * The options a cherry-pick or revert of several commits was started with, for the command that does one of its commits
 * by hand. `records` is `git config --null --list` of `sequencer/opts`: a key, a newline and the value.
 */
export function sequenceOptions(records: readonly string[], platform?: string): { noCommit: boolean; words: string[] } {
  const set = records.map((record): [string, string] => {
    const at = record.indexOf('\n');
    return at < 0 ? [record, 'true'] : [record.slice(0, at), record.slice(at + 1)];
  });
  const words = set.flatMap(([key, value]) => {
    const option = SEQUENCE_OPTIONS[key];
    if (option === undefined || value === 'false') return [];
    return [option + (value === 'true' ? '' : /^[\w.=,-]*$/.test(value) ? value : displayArgument(value, platform))];
  });
  return { noCommit: set.some(([key, value]) => key === 'options.no-commit' && value === 'true'), words };
}

/** Whether git refuses this operation's Continue while files have unstaged changes. */
export function continueNeedsStaged(kind: OperationKind): boolean {
  return kind === 'rebase';
}

/**
 * Whether a Continue that failed was git's refusal for unstaged changes, so a refusal the check
 * above did not foresee is still recognised. git 2.56 writes that line to stdout, not stderr
 * (measured): reading stderr alone, the refusal said only "git exited 1".
 */
export function refusedForUnstaged(output: { stdout: string; stderr: string }): boolean {
  return /mark them as resolved using git add/.test(`${output.stderr}\n${output.stdout}`);
}

/**
 * What a Continue git refuses over unstaged changes says (DESIGN.md's "not started"
 * shape): the files, three named and the rest counted as one more item of the same list, and what to
 * do. A path is git data: each control, format or line-separator character in it is shown escaped
 * (`visibleOnOneLine`), so a newline or a bidi override cannot break or reorder the sentence.
 */
export function unstagedRefusal(continueLabel: string, paths: readonly string[]): Message {
  if (paths.length === 1) {
    return message('{0} was not started: git needs every change staged, and {1} has changes that are not. Stage and Continue adds them to the commit; Stash and Continue sets them aside and puts them back afterwards. Nothing was changed.',
      continueLabel, visibleOnOneLine(paths[0] as string));
  }
  return message('{0} was not started: git needs every change staged, and these files have changes that are not: {1}. Stage and Continue adds them to the commit; Stash and Continue sets them aside and puts them back afterwards. Nothing was changed.',
    continueLabel, namedFiles(paths));
}

/** The operation inside a sentence ("the rebase"), for the messages that follow its Continue. */
export function operationNoun(kind: OperationKind): Message {
  if (kind === 'merge') return message('the merge');
  if (kind === 'cherry-pick') return message('the cherry-pick');
  if (kind === 'revert') return message('the revert');
  return message('the rebase');
}

/** Three paths named, escaped, and the rest counted as one more item of the same list. */
export function namedFiles(paths: readonly string[]): string[] | Message[] {
  const shown = paths.map(visibleOnOneLine);
  const named = shown.slice(0, 3);
  const extra = shown.length - named.length;
  return extra === 0 ? named : [...named.map((path) => message('{0}', path)), message('{0} more', extra)];
}

/**
 * REQ-CNF-036: Stage on a conflicted file whose text still has conflict blocks
 * (`parseConflicts`, the merge view's own test) asks first. `files` are those with at least one.
 */
export function markersLeftQuestion(files: readonly { path: string; count: number }[]): Message {
  if (files.length === 1) {
    const [only] = files as [{ path: string; count: number }];
    return message('{0} still has {1} {1,choice,1#conflict|2#conflicts}. Stage it anyway?', visibleOnOneLine(only.path), only.count);
  }
  return message('{0} files still have conflicts: {1}. Stage them anyway?', files.length, namedFiles(files.map((file) => file.path)));
}

/** `markersLeftQuestion` over the Changes page, in two parts: its question as the title, what it is about below. */
export function markersLeftParts(files: readonly { path: string; count: number }[]): { title: Message; text: Message } {
  if (files.length === 1) {
    const [only] = files as [{ path: string; count: number }];
    return { title: message('Stage it anyway?'), text: message('{0} still has {1} {1,choice,1#conflict|2#conflicts}.', visibleOnOneLine(only.path), only.count) };
  }
  return { title: message('Stage them anyway?'), text: message('{0} files still have conflicts: {1}.', files.length, namedFiles(files.map((file) => file.path))) };
}

/**
 * REQ-CNF-032, REQ-CNF-033: the first row of the Changes tree for one repository. While a file
 * is conflicted it is *Resolve Conflicts — N files*; once none is left in an operation git can
 * continue, it is that operation's Continue (the indicator's own label); otherwise there is none.
 */
export function actionRow(operation: OperationKind, conflicted: number):
  { readonly kind: 'resolve'; readonly label: Message } | { readonly kind: 'continue'; readonly label: string } | null {
  if (conflicted > 0) return { kind: 'resolve', label: message('Resolve Conflicts — {0} {0,choice,1#file|2#files}', conflicted) };
  const label = describeOperation(operation).labels.continue;
  return label === '' ? null : { kind: 'continue', label };
}
