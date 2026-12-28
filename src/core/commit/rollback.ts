/**
 * Discarding local changes (REQ-CMT-060, REQ-CMT-061).
 *
 * The specification's own rationale: this is the most common irreversible data loss in a
 * Git UI. So the confirmation is unconditional, states the count, and — unlike every
 * other warning in this extension — offers no way to stop asking.
 */

import { message, type Message } from '../l10n/message';
import type { ExpectedChange } from '../changes/expected';

import { decorate, type ChangeStatus } from '../changes/decoration';
import { shownText } from '../l10n/shown';
import type { Question, QuestionFile } from '../question';

export interface RollbackTarget {
  /** Workspace-relative. */
  path: string;
  status: ChangeStatus;
  /** Repository-relative, as git needs it. */
  repositoryPath: string;
  /**
   * The owning repository's workspace root, when it is not the innermost repository at `path`:
   * a submodule pointer belongs to its host.
   */
  owner?: string;
  /** A submodule pointer: Rollback resets the recorded commit, not the submodule's checkout. */
  pointer?: boolean;
  /**
   * The row's section, when the selection came from one (REQ-CMT-023): an Unstaged row rolls
   * back the working tree to the index and leaves the staged change alone. Absent (an editor's
   * file, no row): both, as before.
   */
  side?: 'staged' | 'unstaged';
  /** A staged rename's old path, repository-relative: rolling the rename back restores it there. */
  originalRepositoryPath?: string;
  /**
   * The Staged row of a file that also has an unstaged change (`MM`): its section is the index,
   * so the index goes back to HEAD and the working tree keeps its change (REQ-CMT-023).
   */
  stagedOnly?: boolean;
  /** An Unstaged row whose file also has a staged change, which stays: only then does the question in the view say so. */
  alsoStaged?: boolean;
  /** What else is on disk where git writes the file (`writtenBy`): git replaces it, so the confirmation names it. */
  overwrites?: Replaced;
  /** An added file that is not on disk. `git clean` of its path would delete what a folder there holds. */
  noFile?: true;
}

/** Something on disk in the place of a file that a restore writes, or of one of its folders. */
export interface Replaced {
  /** Workspace-relative. */
  path: string;
  /** git removes a folder with everything in it. */
  folder: boolean;
  /** Another value when it, or something in it, changed. */
  is: string;
  /** The folder of a git repository in it, workspace-relative: a restore would delete its commits. */
  repository?: string;
}

/** What a rollback resets of a tracked file (REQ-CMT-023): the working tree to the index, the index to HEAD, or both. */
const partOf = ({ side, stagedOnly }: RollbackTarget): 'worktree' | 'index' | 'whole' =>
  side === 'unstaged' ? 'worktree' : stagedOnly === true ? 'index' : 'whole';

/**
 * The file that a rollback of `target` writes to disk, repository-relative; null for none. The version it restores has to
 * have the file: HEAD has the old path of a rename, and neither its new path nor an added or copied file.
 */
export function writtenBy(target: RollbackTarget): string | null {
  const { status, repositoryPath, originalRepositoryPath } = target;
  if (['unversioned', 'ignored', 'added'].includes(status) || partOf(target) === 'index') return null;
  if (partOf(target) === 'worktree') return repositoryPath;
  return status === 'renamed' ? originalRepositoryPath ?? null : status === 'copied' ? null : repositoryPath;
}

/** The folder of a git repository that a rollback of these would delete. */
export const repositoryIn = (targets: readonly RollbackTarget[]): string | undefined =>
  targets.map(({ overwrites }) => overwrites?.repository).find((path) => path !== undefined);

export const repositoryRefusal = (folder: string): Message =>
  message('Rollback was not started: it would delete the Git repository in the folder {0}. Nothing was changed.', namedPath(folder));

export interface RollbackPlan {
  /** Tracked files whose changes are reverted. */
  revert: RollbackTarget[];
  /** Untracked files, deleted only if the user opts in (REQ-CMT-060). */
  deleteUntracked: RollbackTarget[];
  /** Staged changes that must be unstaged before the working tree can be restored. */
  unstageFirst: RollbackTarget[];
}

/**
 * Split a selection by what rolling it back actually does.
 *
 * An untracked file is not "reverted" — there is nothing to revert to, so the only
 * possible action is deleting it. That is a different and more destructive thing, which
 * is why REQ-CMT-060 makes it a separate opt-in rather than part of the same action.
 */
export function planRollback(targets: readonly RollbackTarget[]): RollbackPlan {
  const revert: RollbackTarget[] = [];
  const deleteUntracked: RollbackTarget[] = [];
  const unstageFirst: RollbackTarget[] = [];

  for (const target of targets) {
    if (target.status === 'unversioned') {
      deleteUntracked.push(target);
      continue;
    }
    if (target.status === 'ignored') continue;

    revert.push(target);
    // An added file has no HEAD version; restoring the working tree needs the index
    // cleared first, or `git restore` has nothing to restore from.
    // A Staged row of an `AM` file is reset by `restore --staged` below, keeping its working tree
    // (`rm --cached` refused it, "staged content different").
    if (target.status === 'added' && target.stagedOnly !== true) unstageFirst.push(target);
  }

  // An untracked file that a restore replaces neither stays nor is there to delete.
  const replaced = new Set(revert.flatMap(({ overwrites }) => overwrites?.path ?? []));
  const stays = ({ path }: RollbackTarget) => !path.split('/').some((_, at, parts) => replaced.has(parts.slice(0, at + 1).join('/')));
  return { revert, deleteUntracked: replaced.size === 0 ? deleteUntracked : deleteUntracked.filter(stays), unstageFirst };
}

/** The staged added files that the option for untracked files deletes too. */
const addedOnDisk = ({ unstageFirst }: RollbackPlan): RollbackTarget[] => unstageFirst.filter(({ noFile }) => noFile !== true);

/** The file that a message names: on one line, and a long path cut in the middle, so that the file's name stays. */
export function namedPath(path: string, max = 80): string {
  const shown = shownText(path).replace(/\n/g, ' ');
  const head = Math.floor(max / 4);
  return shown.length > max ? `${shown.slice(0, head)}…${shown.slice(head + 1 - max)}` : shown;
}

/** A Staged row that loses its staged change; an added file only leaves the index. */
const stagedWhole = (target: RollbackTarget): boolean => partOf(target) === 'whole' && target.side === 'staged' && target.status !== 'added';

/** What *Discard Unstaged Changes Only* keeps, and the staged changes it does not keep: those of the files staged whole. */
export function unstagedOnlyDetail({ revert }: RollbackPlan): Message[] {
  const staged = revert.filter(stagedWhole).length;
  return [
    message('Discard Unstaged Changes Only keeps the staged part of a partly staged file.'),
    ...(staged > 0 ? [message('Both buttons discard the staged changes to {0} other {0,choice,1#file|2#files}.', staged)] : []),
  ];
}

/** What goes and what stays, each in a clause with its count; `plain`: whole changes to that many files and nothing else. */
function clausesOf(plan: RollbackPlan, deleteUntracked: boolean): { parts: Message[]; plain: number } {
  const parts: Message[] = [];

  // REQ-CMT-023: what is reset, by section, so "cannot be undone" names exactly what goes.
  const count = (test: (target: RollbackTarget) => boolean) => plan.revert.filter(test).length;
  const added = new Set(plan.unstageFirst);
  const partly = count((target) => partOf(target) === 'worktree' && target.alsoStaged === true);
  const index = count((target) => partOf(target) === 'index');
  // Beside files that keep what is staged, a file with staged changes only loses them: said on its own.
  const staged = partly === 0 ? 0 : count(stagedWhole);
  const whole = plan.revert.length - added.size - partly - index - staged;
  if (whole > 0) {
    parts.push(message('discard changes to {0} {0,choice,1#file|2#files}', whole));
  }
  if (staged > 0) {
    parts.push(message('discard the staged changes to {0} {0,choice,1#file|2#files}', staged));
  }
  if (partly > 0) {
    parts.push(message('discard the unstaged changes to {0} partly staged {0,choice,1#file|2#files}, keeping the staged part', partly));
  }
  if (index > 0) {
    parts.push(message('reset the staged changes to {0} {0,choice,1#file|2#files} to HEAD, keeping the working tree', index));
  }
  // Several deleted files can be under one path that is a file now.
  const replaced = (test: (target: RollbackTarget, by: Replaced) => boolean) =>
    [...new Set(plan.revert.flatMap((target) => (target.overwrites && test(target, target.overwrites) ? [namedPath(target.overwrites.path)] : [])))];
  const folders = replaced((_, { folder }) => folder);
  const committed = replaced((target, { folder }) => !folder && partOf(target) === 'whole');
  const fromIndex = replaced((target, { folder }) => !folder && partOf(target) === 'worktree');
  if (committed.length > 0) parts.push(message('overwrite {0} on disk with the committed version', committed));
  if (fromIndex.length > 0) parts.push(message('overwrite {0} on disk with the staged version', fromIndex));
  if (folders.length > 0) {
    parts.push(message('replace the {0,choice,1#folder|2#folders} {1} and everything in {0,choice,1#it|2#them}', folders.length, folders));
  }
  // `rollbackSteps` takes these out of the index; unstaged they are untracked, so it deletes them only with the others.
  const deleted = deleteUntracked ? addedOnDisk(plan).length : 0;
  if (deleted > 0) parts.push(message('delete {0} added {0,choice,1#file|2#files} from disk', deleted));
  if (added.size > deleted) {
    parts.push(message('unstage {0} added {0,choice,1#file|2#files} and leave what is on disk', added.size - deleted));
  }
  if (plan.deleteUntracked.length > 0) {
    parts.push(
      deleteUntracked
        ? message('delete {0} untracked {0,choice,1#file|2#files}', plan.deleteUntracked.length)
        : message('leave {0} untracked {0,choice,1#file|2#files} alone', plan.deleteUntracked.length),
    );
  }
  return { parts, plain: parts.length === 1 ? whole : 0 };
}

/** Whether a rollback of these would change nothing: there are ignored files only. */
export const nothingToRollBack = (plan: RollbackPlan): boolean => plan.revert.length === 0 && plan.deleteUntracked.length === 0;

export const NOTHING_TO_ROLL_BACK = message('Nothing in the selection can be rolled back.');

/**
 * The confirmation (REQ-CMT-061).
 *
 * States the count, because "discard changes?" without a number is how a user discards
 * forty files believing they discarded one.
 */
export function confirmationMessage(plan: RollbackPlan, deleteUntracked: boolean): Message {
  const { parts } = clausesOf(plan, deleteUntracked);
  if (parts.length === 0) return NOTHING_TO_ROLL_BACK;
  // The clauses are a list the adapter joins. Each is a whole phrase a translator can
  // reorder; ", and " is English's way of joining them and not every language's.
  return message('Rollback will {0}. This cannot be undone.', parts);
}

/** REQ-CMT-092: how many of the files are partly staged, and the question about them. */
export function partlyStagedQuestion(partly: number, files: number): Message {
  if (files === 1) return message('The file is partly staged. Which changes should Rollback discard?');
  if (partly === files) return message('{0} files are partly staged. Which changes should Rollback discard?', partly);
  return message('{0} of the {1} files {0,choice,1#is|2#are} partly staged. Which changes should Rollback discard?', partly, files);
}

/** The files a confirmation should list, so the user sees what they are losing. */
export function affectedPaths(plan: RollbackPlan, deleteUntracked: boolean): string[] {
  return affectedFiles(plan, deleteUntracked).map(({ path }) => path);
}

function affectedFiles(plan: RollbackPlan, deleteUntracked: boolean): { path: string; status: ChangeStatus }[] {
  const rows = new Set(plan.revert.map(({ path }) => path));
  const replaced = new Map(plan.revert.flatMap(({ overwrites, status }) => (overwrites ? [[overwrites.path, status] as const] : [])));
  return [
    ...plan.revert,
    // The file the restore would overwrite is listed too.
    ...[...replaced].filter(([path]) => !rows.has(path)).map(([path, status]) => ({ path, status })),
    ...(deleteUntracked ? plan.deleteUntracked : []),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** For a submodule pointer, what Rollback does to it: `restore` resets the commit the host records, in the index and HEAD's tree. */
export const POINTER_NOTE = message('For a submodule, only the commit the repository records for it is reset; the submodule\'s checkout and its changes are not changed.');

/**
 * The confirmation as a question inside the Changes view (REQ-NTF-021): the one that `confirmationMessage` and, for partly staged
 * files, the choice before it ask in two popups. `options` are the targets of each choice: one, or for partly staged
 * files the unstaged changes only (first, so the default) and all changes; the answer's `choice` is the index in it, and its
 * `checked` is the `deleteUntracked` of `rollbackSteps`. `subject` names the row when it is one file, folder or repository.
 */
export function rollbackQuestion(options: readonly (readonly RollbackTarget[])[], partly: number, subject: string | null, say: (text: Message) => string): Question {
  const plans = options.map((targets) => ({ plan: planRollback(targets), pointer: targets.some((target) => target.pointer) }));
  const { plan } = plans[0]!;
  const files = (listed: readonly { path: string; status: ChangeStatus }[]): QuestionFile[] => listed.map(({ path, status }) => {
    const { badge, colour, label } = decorate(status);
    return { path: shownText(path).replace(/\n/g, ' '), badge, colour, status: label };
  });
  const words = [
    { label: message('Unstaged changes only'), hint: message('Keeps the staged part of {0} partly staged {0,choice,1#file|2#files}.', partly) },
    { label: message('All changes'), hint: message('Staged and unstaged.') },
  ];
  return {
    title: say(subject !== null ? message('Roll back {0}?', namedPath(subject))
      : message('Roll back {0} {0,choice,1#file|2#files}?', plan.revert.length || plan.deleteUntracked.length)),
    lead: say(partlyStagedQuestion(partly, plan.revert.length)),
    options: plans.map(({ plan: each, pointer }, index) => {
      const text = (deleteUntracked: boolean) => [questionText(each, deleteUntracked), ...(pointer ? [POINTER_NOTE] : [])].map(say).join('\n\n');
      return { label: say(words[index]!.label), hint: say(words[index]!.hint), text: { off: text(false), on: text(true) }, files: files(affectedFiles(each, false)) };
    }),
    ...(plans.some((each) => each.plan.deleteUntracked.length > 0) ? {
      check: { labels: plans.map((each) => say(deleteLabel(each.plan))), files: plans.map((each) => files(affectedFiles({ ...each.plan, revert: [] }, true))) },
    } : {}),
    cancel: say(message('Cancel')),
    confirm: say(message('Rollback')),
  };
}

/**
 * The popup's button that also deletes, which counts as the check box does, and the popup's text with it:
 * `confirmationMessage` says what Rollback leaves on disk, so a sentence more says how this button differs.
 */
export function deleteButton(plan: RollbackPlan): { label: Message; text: Message } {
  const [untracked, added] = [plan.deleteUntracked.length, addedOnDisk(plan).length];
  const label = added === 0 ? message('Delete {0} untracked {0,choice,1#file|2#files}', untracked)
    : message('Delete {0} files: {1} untracked, {2} added', untracked + added, untracked, added);
  const differs = added === 0 ? message('"{0}" does the same, but deletes the untracked {1,choice,1#file|2#files} from disk.', label, untracked)
    : message('"{0}" does the same, but deletes the untracked and the added files from disk.', label);
  return { label, text: message('{0} {1}', confirmationMessage(plan, false), differs) };
}

/** The check box counts each file that it deletes: `rollbackSteps` deletes the staged added files with the untracked ones. */
function deleteLabel(plan: RollbackPlan): Message {
  const [untracked, added] = [plan.deleteUntracked.length, addedOnDisk(plan).length];
  if (untracked + added === 0) return message('No untracked file is left to delete');
  return added === 0 ? message('Also delete {0} untracked {0,choice,1#file|2#files}', untracked)
    : message('Also delete {0} files: {1} untracked, {2} added', untracked + added, untracked, added);
}

/** `confirmationMessage` for the question, shorter when all of the changes to each file go and nothing else happens. */
function questionText(plan: RollbackPlan, deleteUntracked: boolean): Message {
  const { plain } = clausesOf(plan, deleteUntracked);
  return plain > 0 ? message('Your changes to {0} {0,choice,1#file|2#files} will be discarded. This cannot be undone.', plain)
    : confirmationMessage(plan, deleteUntracked);
}

/** What `rollbackSteps` leaves of the files, for their rows while git works. */
export function rollbackChanges(plan: RollbackPlan, deleteUntracked: boolean): ExpectedChange[] {
  const paths = (kind: ExpectedChange['kind'], targets: readonly RollbackTarget[]): ExpectedChange => ({ kind, paths: targets.map((target) => target.repositoryPath) });
  const added = new Set(plan.unstageFirst);
  const part = (kind: ReturnType<typeof partOf>) => plan.revert.filter((target) => !added.has(target) && partOf(target) === kind);
  return [
    paths('unstage', [...part('index'), ...(deleteUntracked ? [] : addedOnDisk(plan))]),
    paths('revert', part('worktree')),
    paths('remove', [...part('whole'), ...plan.unstageFirst.filter(({ noFile }) => noFile), ...(deleteUntracked ? [...addedOnDisk(plan), ...plan.deleteUntracked] : [])]),
  ];
}

/**
 * The git invocations, in order.
 *
 * `restore --staged --worktree` puts both sides back to HEAD in one step for a tracked
 * file. An added file is unstaged first, leaving it untracked, and then deleted only if
 * the user asked for that.
 */
export function rollbackSteps(plan: RollbackPlan, deleteUntracked: boolean): string[][] {
  const steps: string[][] = [];

  const tracked = plan.revert.filter((target) => target.status !== 'added' || target.stagedOnly === true);
  // REQ-CMT-023: an Unstaged row's working tree back to the index; the staged change stays.
  const worktreeOnly = tracked.filter((target) => partOf(target) === 'worktree').map((t) => t.repositoryPath);
  if (worktreeOnly.length > 0) steps.push(['restore', '--worktree', '--', ...worktreeOnly]);
  // REQ-CMT-023: the Staged row of an `MM` file, the index back to HEAD and the working tree kept.
  // A rename's old path with it, or `D old` stays staged (`RM`).
  const indexOnly = tracked.filter((target) => partOf(target) === 'index')
    .flatMap((t) => (t.originalRepositoryPath === undefined ? [t.repositoryPath] : [t.repositoryPath, t.originalRepositoryPath]));
  if (indexOnly.length > 0) steps.push(['restore', '--staged', '--', ...indexOnly]);
  // Index and working tree back to HEAD; a rename's old path with it, so `git mv` is undone
  // whole (the new path is not in HEAD and goes, the old one comes back).
  const both = tracked.filter((target) => partOf(target) === 'whole')
    .flatMap((t) => (t.originalRepositoryPath === undefined ? [t.repositoryPath] : [t.repositoryPath, t.originalRepositoryPath]));
  if (both.length > 0) steps.push(['restore', '--staged', '--worktree', '--', ...both]);

  const added = plan.unstageFirst.map((target) => target.repositoryPath);
  if (added.length > 0) steps.push(['rm', '--cached', '-r', '--', ...added]);

  if (deleteUntracked) {
    const untracked = [
      ...plan.deleteUntracked.map((target) => target.repositoryPath),
      ...addedOnDisk(plan).map((target) => target.repositoryPath),
    ];
    // `clean -f --` with explicit paths, never a bare `clean -fd` over the repository.
    if (untracked.length > 0) steps.push(['clean', '-f', '-q', '--', ...untracked]);
  }

  return steps;
}

