import * as vscode from 'vscode';
import { join } from 'node:path';
import type { ChangeStatus } from '../core/changes/decoration';
import type { ChangeEntry, TreeNode } from '../core/changes/tree';
import { filesIn, repositoryPathOf } from '../core/changes/tree';
import {
  NOTHING_TO_ROLL_BACK, nothingToRollBack, partlyStagedQuestion, planRollback, repositoryIn, repositoryRefusal, rollbackQuestion,
  unstagedOnlyDetail, writtenBy,
  type RollbackPlan, type RollbackTarget,
} from '../core/commit/rollback';
import type { Asking } from '../core/question';
import type { FileEntry } from '../core/repository/status';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { CommitRunner } from './execute';
import { filesNow, inTheWay, isFile, onDisk, rootsOf } from './files-now';

type Choice = 'none' | 'unstaged' | 'all';

/**
 * Rollback on rows of the Changes view (REQ-CMT-060, REQ-CMT-092): what each choice does to them, the question over the view
 * while it shows and in VS Code's popup otherwise, and before git runs, whether the files are still those of the question.
 */
export async function rollbackRows(rows: readonly TreeNode[], manager: RepositoryManager, page: Asking, runner: CommitRunner): Promise<void> {
  // One time each: with a folder's row and its files' rows selected, a file is in both.
  const entries = [...new Map(rows.flatMap((item) => filesIn(item)).map((file) => [file.id, file.entry])).values()]
    .filter((entry): entry is ChangeEntry => entry !== undefined);
  if (entries.length === 0) return;
  const reported = new Map(manager.all.map((repository) => [repository.workspacePath, new Map(repository.state.status.entries.map((each) => [each.path, each]))]));
  const statusOf = (entry: ChangeEntry) => reported.get(entry.repository)?.get(repositoryPathOf(entry));
  // The disk is read each time.
  const targetsFor = (choice: Choice) => entries.map((entry) => targetOf(entry, choice, statusOf(entry), manager));

  const partly = entries.filter((entry) => entry.partial !== undefined).length;
  const choices: Choice[] = partly > 0 ? ['unstaged', 'all'] : ['none'];
  const options = choices.map(targetsFor);
  const plan = planRollback(options[0]!);
  if (nothingToRollBack(plan)) {
    void safeWindow.showInformationMessage(localise(NOTHING_TO_ROLL_BACK));
    return;
  }
  if (refusedForRepository(options.flat())) return;

  const inPopup = async () => {
    const choice = partly === 0 ? 0 : await popupChoice(partly, plan);
    if (choice !== undefined) await runner.rollback(options[choice]!);
  };
  if (!page.canAsk) return inPopup();
  const [only] = rows.length === 1 ? rows : [];
  const subject = entries.length === 1 ? entries[0]!.path : only === undefined || only.kind === 'section' ? null : only.kind === 'repository' ? only.label : only.path;
  const asked = await filesNow(entries, manager);
  // The question is made from the status last read: one that git no longer gives is not asked about.
  const stale = entries.some((entry) => {
    const [then, now] = [statusOf(entry), asked?.get(entry)?.entry];
    return then?.staged !== now?.staged || then?.unstaged !== now?.unstaged;
  });
  if (!asked || stale) {
    refuse(entries, manager);
    return;
  }
  // Hidden while git read the files.
  if (!page.canAsk) return inPopup();
  const answer = await page.ask(rollbackQuestion(options, partly, subject, localise));
  if (answer === 'low') return inPopup();
  if (!answer) return;
  // Unlike a popup, the question leaves the editors usable. The untracked files count only when they go: with the check box,
  // or because a restore replaces them.
  const chosen = options[answer.choice]!;
  const stay = new Set(answer.checked ? [] : planRollback(chosen).deleteUntracked);
  const acted = entries.filter((entry, at) => entry.status !== 'ignored' && !stay.has(chosen[at]!));
  const now = await filesNow(acted, manager);
  // What a restore replaces belongs to no row, or to the row of an untracked file that is not selected.
  const same = JSON.stringify(targetsFor(choices[answer.choice]!)) === JSON.stringify(chosen);
  if (!now || !same || acted.some((entry) => now.get(entry)?.is !== asked.get(entry)?.is)) {
    refuse(acted, manager);
    return;
  }
  await runner.rollbackConfirmed(chosen, answer.checked);
}

/**
 * Rollback of one file from the Explorer or an editor, which has no row: both sides of it, in the popup. `path` is the
 * repository's; `undefined` for a file that git does not list.
 */
export async function rollbackFile(file: { repository: Repository; path: string; status: ChangeStatus } | undefined, runner: CommitRunner): Promise<void> {
  if (!file) {
    void safeWindow.showInformationMessage(localise(NOTHING_TO_ROLL_BACK));
    return;
  }
  const { repository, path, status } = file;
  // The repository that the caller found, not the resolver's answer for `path`, which is a repository path here; with the
  // folder below the root, `inner/x.ts` resolved to a nested repository the folder has at `inner`.
  const owner = repository.workspacePath;
  const recorded = repository.state.status.entries.find((entry) => entry.path === path)?.submodule?.recorded;
  const target = withReplaced({
    path: owner === '' ? path : `${owner}/${path}`, status, repositoryPath: path, owner, ...(recorded?.head ? { pointer: true } : {}),
  }, repository.root);
  if (!refusedForRepository([target])) await runner.rollback([target]);
}

/** A restore deletes a repository in the place of a tracked file with its commits: not even the other files are rolled back. */
function refusedForRepository(targets: readonly RollbackTarget[]): boolean {
  const folder = repositoryIn(targets);
  if (folder !== undefined) void safeWindow.showWarningMessage(localise(repositoryRefusal(folder)));
  return folder !== undefined;
}

/** Says so, and reads the status again: the rows can be older than the files. */
function refuse(entries: readonly ChangeEntry[], manager: RepositoryManager): void {
  for (const root of rootsOf(entries, manager)) void manager.refresh(root);
  void safeWindow.showWarningMessage(vscode.l10n.t('Rollback was not started: the files changed, or git could not read them. Nothing was changed.'));
}

/** REQ-CMT-092: in the popup, the index of what to discard, the part not staged first; undefined when it was dismissed. */
async function popupChoice(partly: number, plan: RollbackPlan): Promise<0 | 1 | undefined> {
  const [first, all] = [vscode.l10n.t('Discard Unstaged Changes Only'), vscode.l10n.t('Discard All Changes')];
  const detail = unstagedOnlyDetail(plan).map(localise).join(' ');
  const answer = await safeWindow.showWarningMessage(localise(partlyStagedQuestion(partly, plan.revert.length)), { modal: true, detail }, first, all);
  return answer === first ? 0 : answer === all ? 1 : undefined;
}

/** What Rollback does to a row's file under this choice; `status` is what git said last of it. */
function targetOf(row: ChangeEntry, choice: Choice, status: FileEntry | undefined, manager: RepositoryManager): RollbackTarget {
  // REQ-CMT-092: the part not staged only.
  const { partial, ...rest } = row;
  const entry: ChangeEntry = choice === 'unstaged' && partial !== undefined ? { ...rest, side: 'unstaged', status: partial } : row;
  const changed = (letter: FileEntry['staged'] | undefined) => letter !== undefined && !['unmodified', 'untracked', 'ignored'].includes(letter);
  const unstagedSide = entry.side === 'unstaged' || entry.side === 'conflicts';
  const renamedFrom = entry.side === 'staged' && entry.status === 'renamed' ? entry.originalPath : undefined;
  // A repository in the place of a tracked file has a submodule's record too, but the version restored is the file.
  const { recorded } = entry.submodule ?? {};
  return withReplaced({
    path: entry.path,
    status: entry.status,
    repositoryPath: repositoryPathOf(entry),
    // A submodule pointer is rolled back in its host, never inside the submodule.
    ...(entry.submodule !== undefined ? { owner: entry.repository } : {}),
    ...((unstagedSide ? recorded?.index : recorded?.head) ? { pointer: true } : {}),
    // REQ-CMT-023: the row's own section; a staged rename's old path goes back with it.
    // A conflict row (REQ-CNF-034) rolls back as the Unstaged row it was before it had a section of its own.
    ...(entry.side === 'staged' ? { side: 'staged' as const } : unstagedSide ? { side: 'unstaged' as const } : {}),
    ...(entry.side !== 'staged' && changed(status?.staged) ? { alsoStaged: true } : {}),
    // Renames only: a copy's source is a file of its own, with its own row;
    // with the containing repository's offset.
    ...(renamedFrom !== undefined ? { originalRepositoryPath: repositoryPathOf({ ...entry, path: renamedFrom }) } : {}),
    // REQ-CMT-023: a Staged row whose file also has an unstaged change resets the index only.
    // REQ-CMT-092: unless the – row was asked to discard all its changes.
    ...(entry.side === 'staged' && choice !== 'all' && changed(status?.unstaged) ? { stagedOnly: true } : {}),
  }, manager.absoluteRoot(entry.repository), renamedFrom);
}

/** The target with what the disk has in its way; `original` is the workspace path of a rename's old path. */
function withReplaced(target: RollbackTarget, root: string | undefined, original?: string): RollbackTarget {
  if (root === undefined) return target;
  if (target.status === 'added') return isFile(onDisk(join(root, target.repositoryPath))) ? target : { ...target, noFile: true };
  const path = writtenBy(target);
  if (path === null) return target;
  const old = path === target.originalRepositoryPath;
  const own = !old && target.status !== 'deleted' && target.status !== 'missing';
  const found = inTheWay(root, path, own, target.pointer === true);
  if (!found) return target;
  // The rows' paths, and those of a repository above the folder, have the same end.
  const shown = (old ? original! : target.path).split('/').slice(0, found.up === 0 ? undefined : -found.up).join('/');
  const { folder, is, repository } = found;
  return { ...target, overwrites: { path: shown, folder, is, ...(repository === undefined ? {} : { repository: `${shown}${repository}` }) } };
}
