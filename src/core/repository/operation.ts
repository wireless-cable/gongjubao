/**
 * Detecting an in-progress operation and offering exactly the actions git will accept
 * (REQ-GIT-013).
 *
 * The action sets are the specification's verified ones (spec §29, group
 * `GitMergeRebaseWidgetGroup`): a paused merge offers Abort Merge and no Skip; a paused
 * rebase offers Continue, Skip and Abort. Offering an action git would reject is worse
 * than offering none, because the user learns the wrong model of what state they are in.
 */

import { withoutEndSlashes } from '../workspace/paths';

export type OperationKind = 'none' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';

type OperationAction =
  | 'continue' | 'abort' | 'skip';

interface OperationDescriptor {
  kind: OperationKind;
  /** The actions valid in this state, in the order the indicator shows them. */
  actions: OperationAction[];
  /** Verified labels, so the UI does not invent its own wording. */
  labels: Record<OperationAction, string>;
}

/**
 * Marker files inside the git directory, in precedence order.
 *
 * Rebase is checked first: a rebase that stops on a conflict can leave a
 * `CHERRY_PICK_HEAD` behind from the commit it was replaying, and reporting that as a
 * cherry-pick would offer the wrong three buttons.
 */
export const OPERATION_MARKERS: ReadonlyArray<{ kind: OperationKind; paths: readonly string[] }> = [
  // Not `REBASE_HEAD`: git leaves it behind when the last commit of a rebase conflicted and was
  // continued (measured, git 2.56), and a Continue Rebase stayed offered for a rebase that had ended.
  // The directories are what a rebase in progress has.
  { kind: 'rebase', paths: ['rebase-merge', 'rebase-apply'] },
  { kind: 'merge', paths: ['MERGE_HEAD'] },
  { kind: 'cherry-pick', paths: ['CHERRY_PICK_HEAD'] },
  { kind: 'revert', paths: ['REVERT_HEAD'] },
  { kind: 'bisect', paths: ['BISECT_LOG'] },
];

/**
 * REQ-GIT-050: the markers above that a reftable repository keeps as refs rather than files, so
 * they are asked of git there (`MERGE_HEAD` stays a file; measured on git 2.56).
 */
export const REFTABLE_MARKER_REFS: readonly string[] = ['CHERRY_PICK_HEAD', 'REVERT_HEAD'];

/**
 * `git am` keeps its state in `rebase-apply` too, with this file in it (the
 * apply backend of a rebase has `rebasing` instead; measured, git 2.56). An `am` is not a rebase
 * and none of the rebase actions apply to it, so it is reported as no operation.
 */
export const AM_MARKER = 'rebase-apply/applying';

const DESCRIPTORS: Record<OperationKind, OperationDescriptor> = {
  none: { kind: 'none', actions: [], labels: { continue: '', abort: '', skip: '' } },
  merge: {
    kind: 'merge',
    actions: ['abort'],
    labels: { continue: 'Continue Merge', abort: 'Abort Merge', skip: '' },
  },
  rebase: {
    kind: 'rebase',
    actions: ['continue', 'skip', 'abort'],
    labels: { continue: 'Continue Rebase', abort: 'Abort Rebase', skip: 'Skip Commit' },
  },
  'cherry-pick': {
    kind: 'cherry-pick',
    // Skip: a pick made empty stops below git 2.45 (no `--empty=drop` there), and Continue cannot end it.
    actions: ['continue', 'skip', 'abort'],
    labels: { continue: 'Continue Cherry-Pick', abort: 'Abort Cherry-Pick', skip: 'Skip Commit' },
  },
  revert: {
    kind: 'revert',
    actions: ['abort'],
    labels: { continue: 'Continue Revert', abort: 'Abort Revert', skip: '' },
  },
  bisect: {
    // The verified widget group offers no bisect actions, so the indicator states the
    // state without inventing buttons for it.
    kind: 'bisect',
    actions: [],
    labels: { continue: '', abort: '', skip: '' },
  },
};

/**
 * A cherry-pick or revert of several commits that is between picks — the one in hand already
 * committed — has no `CHERRY_PICK_HEAD` or `REVERT_HEAD`, only `sequencer/todo`. Its first command
 * says which (`revert <sha>`, `pick <sha>`); without it the operation vanishes from the UI while
 * git still has it in progress.
 */
export function sequencerKind(todo: string): OperationKind {
  return firstCommand(todo)?.startsWith('revert') ? 'revert' : 'cherry-pick';
}

const firstCommand = (todo: string): string | undefined =>
  todo.split('\n').map((line) => line.trim()).find((line) => line !== '' && !line.startsWith('#'));

/**
 * The commit that `--continue` of a cherry-pick or revert of several commits would leave out, or null. Asked only while
 * there is no `CHERRY_PICK_HEAD` or `REVERT_HEAD`: git then takes the first command of its todo as done. It is not done
 * when git stopped before it applied that commit (another program held the index lock, an untracked file was in the
 * way). `sequencer/abort-safety` holds the commit git itself made last, so HEAD is still there then; a resolution the
 * user committed has moved HEAD on. Measured on git 2.56, with both ref formats.
 *
 * A `git cherry-pick <commit>` typed in this state writes `abort-safety` too, so the commit is named also after it was
 * applied by hand. `--skip` is right in both cases while nothing is staged: it goes on with the next commit and leaves
 * HEAD's commits alone. It runs `reset --merge`, which also deletes a staged new file from the disk.
 */
export function leftOutByContinue(todo: string, abortSafety: string, head: string): { id: string; subject: string } | null {
  if (head === '' || abortSafety.trim() !== head) return null;
  const first = /^(?:pick|revert) ([0-9a-f]+) ?(.*)$/.exec(firstCommand(todo) ?? '');
  return first ? { id: first[1] as string, subject: first[2] as string } : null;
}

/** Which operation the marker files present in the git directory indicate. */
export function detectOperation(presentPaths: readonly string[]): OperationKind {
  const present = new Set(presentPaths.map((path) => withoutEndSlashes(path)));
  if (present.has(AM_MARKER)) present.delete('rebase-apply');
  for (const marker of OPERATION_MARKERS) {
    if (marker.paths.some((path) => present.has(path))) return marker.kind;
  }
  return 'none';
}

export function describeOperation(kind: OperationKind): OperationDescriptor {
  return DESCRIPTORS[kind];
}

/**
 * The git arguments for an action of the in-progress indicator (REQ-GIT-013), so nothing can
 * offer a button with no command. Continue itself goes through `continueArgs`.
 */
export function operationArgs(kind: OperationKind, action: OperationAction): string[] | null {
  const descriptor = DESCRIPTORS[kind];
  if (!descriptor.actions.includes(action)) return null;
  switch (kind) {
    case 'merge':
      return action === 'abort' ? ['merge', '--abort'] : null;
    case 'rebase':
      return ['rebase', `--${action}`];
    case 'cherry-pick':
      return ['cherry-pick', `--${action}`];
    case 'revert':
      return action === 'abort' ? ['revert', '--abort'] : null;
    default:
      return null;
  }
}

/**
 * REQ-CNF-033: how git finishes an operation once nothing is left unresolved. `operationArgs` is
 * the in-progress indicator's list (REQ-GIT-013), which offers no Continue for a merge or a
 * revert; both have one all the same, and Continue (the row, the palette) runs it.
 */
export function continueArgs(kind: OperationKind): string[] | null {
  if (kind === 'merge' || kind === 'revert') return [kind, '--continue'];
  return operationArgs(kind, 'continue');
}

/**
 * REQ-CNF-033: the environment every Continue runs with. git opens an
 * editor on the commit message whenever it would in a terminal (`rebase --continue` after a
 * conflict, `merge --continue`, an `edit` stop): with no terminal that fails ("Terminal is dumb")
 * or, with `TERM` set, waits in vi for ever. `:` accepts git's message as written, and git's
 * default cleanup still runs, so a merge commit loses the `# Conflicts:` lines.
 */
export const CONTINUE_ENV: Readonly<Record<string, string>> = { GIT_EDITOR: ':' };

/**
 * The rows of a stopped rebase, the one being carried out (`done`'s last)
 * and those still to come (`git-rebase-todo`), for which git asks for a message in an editor:
 * `reword`, `squash`, `fixup -c` and `merge -c` (`fixup -C` and `merge -C` take the
 * message as it is). With `GIT_EDITOR=:` a reword would be skipped and a squash message accepted
 * unseen, so Continue is refused while one is left that no plan answers. `edit`, `exec`, `pick`
 * and a plain `fixup` need no editor.
 *
 * `planned`: the todo of the rebase editor's plan held for this rebase. A row that
 * was in it is the plan's own and continues as the uninterrupted rebase would have; one added
 * since (`git rebase --edit-todo`) is not, and still counts.
 */
export function rowsNeedingEditor(done: string, todo: string, planned = ''): string[] {
  const asks = /^(?:reword|r|squash|s)\s|^(?:fixup|f|merge|m)\s+-c\s/;
  const key = (line: string): string | null => {
    const match = /^(reword|r|squash|s|fixup|f|merge|m)\s+(?:-[cC]\s+)?([0-9a-f]{4,64})\b/.exec(line);
    if (!match) return null;
    const verb = { r: 'reword', s: 'squash', f: 'fixup', m: 'merge' }[match[1] as string] ?? match[1];
    return `${verb} ${match[2]}`;
  };
  const ours = planned.split('\n').map((line) => key(line.trim())).filter((each): each is string => each !== null);
  const inPlan = (line: string): boolean => {
    const mine = key(line);
    if (mine === null) return false;
    const [verb, hash] = mine.split(' ') as [string, string];
    return ours.some((each) => {
      const [planVerb, planHash] = each.split(' ') as [string, string];
      return planVerb === verb && (planHash.startsWith(hash) || hash.startsWith(planHash));
    });
  };
  const current = done.trimEnd().split('\n').pop() ?? '';
  return [current, ...todo.split('\n')].map((line) => line.trim()).filter((line) => asks.test(line) && !inPlan(line));
}

/**
 * The present-participle form shown on the indicator.
 *
 * Spelled out rather than derived: appending "ing" to the kind gives "Rebaseing" and
 * "Mergeing". The `DisabledState` mockup's bar reads "Rebasing".
 */
const PROGRESSIVE: Record<OperationKind, string> = {
  none: '',
  merge: 'Merging',
  rebase: 'Rebasing',
  'cherry-pick': 'Cherry-picking',
  revert: 'Reverting',
  bisect: 'Bisecting',
};

/** A one-line summary for the indicator, naming the repository (REQ-GIT-035). */
export function operationSummary(kind: OperationKind, repository: string, detail?: string): string {
  if (kind === 'none') return '';
  const name = PROGRESSIVE[kind];
  return detail ? `${name} ${repository} — ${detail}` : `${name} ${repository}`;
}
