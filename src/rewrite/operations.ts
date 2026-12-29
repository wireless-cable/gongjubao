import * as vscode from 'vscode';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, type Stats } from 'node:fs';
import { dirname, join } from 'node:path';
import { mayRewrite, REWRITE_ACTIONS, pushedWarning, submodulePointerStaged, notInCurrentBranch } from '../core/rewrite/guard';
import { trackedStatusArgs } from '../core/stash/stash';
import {
  snapshotArgs, parseSnapshot, movedRefs, restoreArgsFor, restoreRefused,
  moveCheckedOut, droppedByRestoreArgs, restoreConfirmation, restoreElsewhere, RESTORE_LISTED,
  RESTORE_ACTION, restoreOffer, type RecoveryPoint,
} from '../core/rewrite/recovery';
import {
  RESET_MODES, resetMode, resetArgs, priorHeadArgs, hardResetWarning, resetNotification,
  RESTORE_PRIOR_HEAD, type ResetMode,
} from '../core/rewrite/reset';
import { undoRefusal, undoArgs, undoNotification, undoBackupRef } from '../core/rewrite/undo';
import { commitLines } from '../core/sync/push';
import { dropStdin, DROP_ARGS, type KeptRef } from '../core/repository/kept-refs';
import {
  rewordPlan, rewordRefusal, messageArgs, rewordNotification, INITIAL_COMMIT_PROMPT,
  INITIAL_COMMIT_TITLE, REWORD_UNDO, REWORD_EDIT_AGAIN, type RewritePlan, type RewordContext, type Step,
} from '../core/rewrite/reword';
import {
  combinedMessage, fixupMessage, squashIntoMessage, validateSelection, squashPlan,
  SQUASH_MESSAGE_PROMPT, FOLD_TITLES, NON_CONTIGUOUS_FOLD,
  type CommitSummary,
} from '../core/rewrite/squash';
import {
  dropConfirmation, contiguousRange, dropRangeArgs, dropReachesRoot, dropNotification, dropMerge, firstParentLine, selectedMerge, type LineCommit,
  DROP_TITLE, DROP_CONFIRMATION_SETTING, NON_CONTIGUOUS, DROP_INCLUDES_ROOT,
} from '../core/rewrite/drop';
import { isProtected } from '../core/commit/amend';
import { parseTodo, buildTodo, rebaseArgs, verbShadowedBy, swallowedLine, NOOP_PROMPT, NOOP_TITLE } from '../core/rewrite/todo';
import { conflictedEntries } from '../core/repository/status';
import { MODIFY_TITLE, editFirst, modifyRoot, headMoved, nothingStaged, unstagedPrompt, emptyMessage, modifyDone, unstagedPaths, modifyRebaseArgs, amendCommitArgs, submodulePaths, submoduleLeftover, amendLeftovers } from '../core/rewrite/modify';
import { UPDATE_REFS_SINCE } from '../core/apply/rebase';
import { parseVersion } from '../core/git/pathspec';
import { CONTINUE_ENV } from '../core/repository/operation';
import type { RewriteMark, RewriteMarks } from './marks';
import {
  extractPlan, dropSelectedPlan, extractedMessage, EXTRACT_TITLE, DROP_SELECTED_TITLE,
  NOTHING_SELECTED, ALL_SELECTED, withChangesBelow, leadingDirectories, inTheWay, hiddenEdits,
} from '../core/rewrite/partial';
import { lastLine, progressLines, gitReason } from '../core/git/delimited';
import { commentMarkerRefusal } from '../core/commit/message';
import { readOnlyRefusal, UNTRUSTED_REFUSAL } from '../core/git/invocation';
import { abortOn, commentMarker, stashAll, putBackAside, readRebaseDirt, onCurrentBranch, type SetAside } from '../git/operations';
import { read, protectedBranchPatterns, folderScope } from '../settings';
import { localise } from '../l10n';
// Aliased: `message` is a local in several methods here, and the shadowing is a type
// error rather than a silent one only because those locals are strings.
import { message as phrase, type MessageArg } from '../core/l10n/message';
import type { Sequencer } from '../sequencer/sequencer';
import type { RebaseEditor } from './rebase-editor';
import type { Repository, RepositoryManager } from '../repository/manager';
import { resolveRepository } from '../git/operations';
import { gitProgress, safeWindow } from '../notify/messages';
import { askedIn, askEither, changedMeanwhile, onOneLine, type EitherQuestion } from '../notify/question';
import { branchNow, guard, refsNow, treeNow, unchanged } from '../commit/files-now';
import type { Asking } from '../core/question';
import { isFullOid, zeroOid } from '../core/git/object-id';
import { commitDiffRevisions, parseNameStatus } from '../core/log/files';
import { EXEMPT } from '../core/review/scope';
import { describeRewrite, rewriteStepTitle, type RewriteKind } from '../core/review/describe';
import { stdinOf, touchesOf, type PlanStep, type Ticket } from '../core/review/plan';
import { createNonce } from '../core/log/csp';
import { planHooks } from '../review/hooks';
import type { ReviewOption } from '../git/executor';
import { backArgs, type Restore } from '../core/rewrite/pivot';

/** One run of an action: the page that asks its questions, and whether what they are about is still so. */
interface Started {
  readonly page: Asking | undefined;
  /** Says it when it is not, unless `signal` is aborted: the action then ended at Cancel. For the job of the action's first command. */
  same(seen?: unknown, signal?: AbortSignal): Promise<boolean>;
}

/**
 * Undo Commit, Drop Commits and Reset (REQ-RWR-001…004, REQ-RWR-010…011).
 *
 * Revert Commit is deliberately not here. It adds an inverse commit rather than rewriting
 * anything, so it lives with merge and cherry-pick in `ApplyOperations` — which is exactly
 * the distinction REQ-RWR-001 refuses to let collapse.
 *
 * Every operation in this file goes through the same three steps, in this order: ask the
 * guard (REQ-RWR-060), take a recovery point (REQ-RWR-063), then run. The order is the
 * point — a recovery point taken after the operation records where it ended up.
 */
export class RewriteOperations {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly output: vscode.LogOutputChannel,
    private readonly sequencer?: Sequencer,
    private readonly editor?: RebaseEditor,
  ) {
    // Every action that can reach Stash and Continue puts the work back when it has finished.
    this.undoCommit = this.settling(this.undoCommit);
    this.dropCommits = this.settling(this.dropCommits);
    this.resetToHere = this.settling(this.resetToHere);
    this.editCommitMessage = this.settling(this.editCommitMessage);
    this.interactiveRebase = this.settling(this.interactiveRebase);
    this.squashCommits = this.settling(this.squashCommits);
    this.fixupTo = this.settling(this.fixupTo);
    this.squashInto = this.settling(this.squashInto);
    this.extractSelectedChanges = this.settling(this.extractSelectedChanges);
    this.dropSelectedChanges = this.settling(this.dropSelectedChanges);
    this.modifyCommit = this.settling(this.modifyCommit);
    this.amendModify = this.settling(this.amendModify);
  }

  /** REQ-RWR-005, REQ-CNF-035: which rebase is a Modify or a Drop of this extension's; set by `activate`. */
  marks: RewriteMarks | undefined;
  /** REQ-RWR-005: the commit message view's part of a Modify; set by `activate`. */
  modifyHooks: {
    /** Show the commit's message, Amend ticked and locked. */
    start(message: string): Promise<void>;
    /** The message as typed, comments stripped, and whether git adds the sign-off. */
    message(): { text: string; signOff: boolean };
    /** Amend unlocked and off, the draft back. */
    stop(): Promise<void>;
  } | undefined;

  /** The stash Stash and Continue made, until the action it was made for has finished. */
  private setAside: SetAside | undefined;
  private depth = 0;

  private settling<A extends unknown[], R>(body: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
    return async (...args: A) => {
      this.depth++;
      try {
        return await body.apply(this, args);
      } finally {
        if (--this.depth === 0) await this.putBack();
      }
    };
  }

  /** The stash goes back once the action is over (`putBackAside`). */
  private async putBack(): Promise<void> {
    const aside = this.setAside;
    if (!aside) return;
    this.setAside = undefined;
    await putBackAside(this.repositories, aside);
  }

  /** REQ-EDT-054: the one that was named, or the one the user picks — never the first. */
  private target(repository?: Repository): Promise<Repository | undefined> {
    return resolveRepository(this.repositories, repository);
  }

  /** To call before the first read for a question. `now`: another value when what the action is about changed. */
  private async started(target: Repository, what: string, page: Asking | undefined, now = () => branchNow(this.repositories.git, target.root)): Promise<Started> {
    const before = await now();
    return {
      page,
      same: async (_seen, signal) => {
        if (unchanged(before, await now())) return true;
        if (!signal?.aborted) changedMeanwhile(what);
        return false;
      },
    };
  }

  private ask(target: Repository, { page }: Started, question: Omit<EitherQuestion, 'repository'>): Promise<string | undefined> {
    return askEither(page, askedIn(this.repositories.all, target.root, { ...question, repository: { git: this.repositories.git, root: target.root } }));
  }

  /** REQ-RWR-002, REQ-RWR-003. */
  async undoCommit(hash: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    const started = await this.started(target, 'Undo Commit', page);

    const head = await this.text(target, ['rev-parse', '--verify', '--end-of-options', 'HEAD']);
    if (head === null) return;
    const parents = await this.parentCount(target, hash);
    if (parents === null) return;

    const refusal = undoRefusal({
      hash,
      abbreviated: abbreviate(hash),
      head,
      branch: target.state.branch,
      protectedPatterns: protectedBranchPatterns(folderScope(target)),
      pushed: await this.isPushed(target, hash),
      parents,
    });
    if (refusal !== null) {
      // REQ-RWR-003: never a bare refusal. The message names the obstacle and the operation
      // that works, and Revert is one click from the message rather than a search.
      const says = localise(refusal);
      const picked = await this.ask(target, started, { message: says, page: { title: vscode.l10n.t('This commit was not undone'), text: says }, buttons: ['Revert Commit'] });
      if (picked === 'Revert Commit') {
        await vscode.commands.executeCommand('gongjubao.revertCommit', hash, page);
      }
      return;
    }

    if (!(await this.guardAllows('undo', target, hash, started))) return;
    const point = await this.recordRecoveryPoint(target, 'Undo Commit');

    const now = Date.now();
    // Review mode: one page and one ticket; the root commit's three commands with it.
    if (!(await this.execute(target, { steps: undoArgs({ hash, parents }, now).map((args) => ({ args })), recovery: [] }, 'Undo Commit',
      { kind: 'undo', commit: abbreviate(hash) }, started.same))) return;
    // The root commit's kept ref goes once Restore has put the branch back.
    const kept = parents === 0 ? { ref: undoBackupRef(hash, now), oid: hash } : undefined;
    await this.announce(target, point, undoNotification(abbreviate(hash)), kept, false, page);
  }

  /** REQ-RWR-004. */
  async dropCommits(selected: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    // A hash passed twice (a command run with arguments) would count twice.
    const hashes = [...new Set(selected)];
    const target = await this.target(repository);
    if (!target || hashes.length === 0) return;
    const started = await this.started(target, DROP_TITLE, page);

    // A commit off the branch is said as the guard says it, not as a gap in the selection. Asked of all
    // of HEAD's history, not the first-parent line below: a commit that came in through a merge is on the branch.
    const reachable = (await this.text(target, ['rev-list', '--end-of-options', 'HEAD']))?.split('\n')
      .map((each) => each.trim()).filter(Boolean);
    if (!reachable) return;
    const off = hashes.find((hash) => !reachable.includes(hash));
    if (off !== undefined) {
      void safeWindow.showWarningMessage(localise(notInCurrentBranch(abbreviate(off))));
      return;
    }

    // The branch's own line, newest first, which is what `contiguousRange` reads.
    const line = await this.firstParentLine(target);
    if (!line) return;
    const merge = selectedMerge(line, hashes);
    if (merge !== undefined) {
      void safeWindow.showWarningMessage(localise(dropMerge(abbreviate(merge))));
      return;
    }

    const range = contiguousRange(line, hashes);
    if (range === null) {
      void safeWindow.showWarningMessage(NON_CONTIGUOUS);
      return;
    }
    const roots = (await this.text(target, ['rev-list', '--max-parents=0', '--end-of-options', 'HEAD']))
      ?.split('\n').map((line) => line.trim()).filter(Boolean) ?? [];
    if (dropReachesRoot(range, roots)) {
      void safeWindow.showWarningMessage(DROP_INCLUDES_ROOT);
      return;
    }
    // What the rebase removes is `<oldest>^..<newest>`; asked of git, so the count the confirmation names is
    // that set and nothing else runs when it is not exactly the selection.
    const removed = (await this.text(target, ['rev-list', '--end-of-options', `${range.oldest}^..${range.newest}`]))
      ?.split('\n').map((each) => each.trim()).filter(Boolean);
    if (!removed || removed.length !== hashes.length || !removed.every((each) => hashes.includes(each))) {
      void safeWindow.showWarningMessage(NON_CONTIGUOUS);
      return;
    }

    // What the guard refuses (a merge above the range) is said before the confirmation is asked.
    if (this.refusedClean('drop', await this.guardContext('drop', target, range.newest, range.oldest))) return;

    // REQ-RWR-004: detached HEAD gets its own sentence, because "from the null branch" is
    // not a sentence and "from the main branch" would be a lie.
    // On a pushed commit the guard's warning is the confirmation, asked even with the setting off.
    if (read<boolean>(DROP_CONFIRMATION_SETTING) && !(await this.isPushed(target, range.oldest))) {
      const confirmed = await this.ask(target, started, {
        message: localise(dropConfirmation(removed.length, target.state.detached ? null : target.state.branch)), buttons: [DROP_TITLE],
      });
      if (confirmed !== DROP_TITLE) return;
    }

    const allowed = await this.guardAllows('drop', target, range.newest, started, range.oldest);
    if (!allowed) return;
    const point = await this.recordRecoveryPoint(target, DROP_TITLE);

    const later = Number(await this.text(target, ['rev-list', '--count', '--end-of-options', `${range.newest}..HEAD`]));
    const subject = (await this.text(target, ['log', '-1', '--format=%s', '--end-of-options', range.newest])) ?? '';
    if (!(await this.execute(target, { steps: [{ args: dropRangeArgs(range, await this.updateRefsKnown(target)) }], recovery: [] }, DROP_TITLE,
      { kind: 'drop', commit: abbreviate(range.newest), count: hashes.length }, started.same))) {
      // REQ-CNF-035: a replay stopped on a conflict says it is this Drop's (marks set only while a rebase is there).
      await this.marks?.set(target.root, target.gitDir, { kind: 'drop', commit: range.newest, subject, later: Number.isInteger(later) ? later : 0 });
      return;
    }
    await this.announce(target, point, dropNotification(hashes.length), undefined, allowed === 'pushed', page);
  }

  /**
   * REQ-RWR-005: `rebase -i <commit>^` with git's own plan, its first row turned to `edit`, then
   * `reset --soft HEAD^`: HEAD on the parent with every change of the commit staged, the working tree as it was. The
   * message view then shows the commit's message with Amend locked on; `amendModify` finishes it.
   */
  async modifyCommit(hash: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target || !this.sequencer || !this.marks) return;
    const begun = await this.started(target, MODIFY_TITLE, page);
    const short = abbreviate(hash);
    // DESIGN.md §11.8: refused as Extract Selected Changes is; a root has no parent to stop on.
    if (target.state.detached) {
      void safeWindow.showWarningMessage(vscode.l10n.t(DETACHED_PARTIAL));
      return;
    }
    if ((await this.parentCount(target, hash)) === 0) {
      void safeWindow.showWarningMessage(localise(modifyRoot()));
      return;
    }
    const allowed = await this.guardAllows('modify', target, hash, begun);
    if (!allowed) return;
    // Stash and Continue's stash stays aside until the whole Modify has ended, not this command.
    const aside = this.setAside;
    this.setAside = undefined;
    const keepAside = () => { this.setAside = aside; };

    const full = await this.text(target, ['rev-parse', '--verify', '--end-of-options', `${hash}^{commit}`]);
    const parent = await this.text(target, ['rev-parse', '--verify', '--end-of-options', `${hash}^`]);
    const later = Number(await this.text(target, ['rev-list', '--count', '--end-of-options', `${hash}..HEAD`]));
    const body = await this.text(target, ['log', '-1', '--format=%B', '--end-of-options', hash]);
    const comment = await this.commentRefusal(target);
    if (full === null || parent === null || body === null || !Number.isInteger(later) || comment === null) return keepAside();

    const args = modifyRebaseArgs(parent, await this.updateRefsKnown(target));
    const todo = await this.captureTodo(target, args, 'Modify Commit');
    if (todo === null) return keepAside();
    const parsed = parseTodo(todo, comment);
    const rows = parsed.unrepresented.length === 0 ? editFirst(parsed.rows, full) : null;
    const planned = rows === null ? null : buildTodo(rows);
    if (planned === null || swallowedLine(planned, comment) !== null) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Modify Commit was not started: the rebase plan git made is not {0} followed by plain picks. Nothing was changed.', short));
      return keepAside();
    }

    const branch = target.state.branch;
    const prepared = this.sequencer.prepare(planned, []);
    const point = await this.recordRecoveryPoint(target, MODIFY_TITLE);
    let started: boolean;
    try {
      started = await this.execute(target, { steps: [{ args, env: prepared.env }], recovery: [['rebase', '--abort']] }, MODIFY_TITLE, { kind: 'modify', commit: short }, begun.same);
    } finally {
      prepared.dispose();
    }
    if (!started) return keepAside();
    // The soft reset only where git stopped at the commit's own `edit`.
    const stopped = existsSync(join(target.gitDir, 'rebase-merge'))
      && (await this.text(target, ['rev-parse', '--verify', '--end-of-options', 'HEAD'])) === full;
    if (!stopped) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Modify Commit stopped: git did not stop at {0}, so nothing was staged. If a rebase is in progress, Abort it from Changes.', short));
      await this.repositories.rescan();
      return keepAside();
    }
    if (!(await this.execute(target, { steps: [{ args: ['reset', '--soft', 'HEAD^'] }], recovery: [['rebase', '--abort']] }, MODIFY_TITLE, { kind: 'modifyStage', commit: short, branch }))) {
      // Refused, the recovery has aborted; cancelled at review, nothing ran, so the stopped rebase is aborted here. A
      // way out, `rebase --abort` has no page at any review level (`isReviewed`), so a cancel cannot strand it.
      if (existsSync(join(target.gitDir, 'rebase-merge'))) await this.run(target, ['rebase', '--abort'], MODIFY_TITLE);
      await this.repositories.rescan();
      return keepAside();
    }
    const subject = body.split('\n')[0] ?? '';
    await this.marks.set(target.root, target.gitDir, {
      kind: 'modify', commit: full, subject, later, parent, point, branch,
      ...(aside ? { asides: [aside.sha] } : {}), ...(allowed === 'pushed' ? { pushed: true } : {}),
    });
    await this.modifyHooks?.start(body);
    await this.repositories.rescan();
  }

  /** Whether this git has `--update-refs` (2.38), so `--no-update-refs` can be passed. */
  private async updateRefsKnown(target: Repository): Promise<boolean> {
    const version = parseVersion(await this.repositories.git.text(['--version'], { cwd: target.root }));
    const { major, minor } = UPDATE_REFS_SINCE;
    return version !== null && (version.major !== major ? version.major > major : version.minor >= minor);
  }

  /** The repository a Modify waits for Amend in, by its mark (not `all[0]`). */
  waitingModify(): Repository | undefined {
    return this.repositories.all.find((each) => {
      const mark = this.marks?.get(each.root, each.gitDir);
      return mark?.kind === 'modify' && !mark.amended;
    });
  }

  /** The roots whose Amend is running, which `settleModify` leaves to it. */
  private readonly finishing = new Set<string>();

  /**
   * REQ-RWR-005: Amend while a Modify waits: the staged changes committed in place of the commit (its author and
   * date, the view's message), then `rebase --continue`. Nothing staged offers to drop the commit; changes not
   * staged are set aside and put back once the replay ends. False when no Modify waits, so the caller
   * commits as usual.
   */
  async amendModify(repository?: Repository, page?: Asking): Promise<boolean> {
    const target = repository ?? this.waitingModify();
    const mark = target ? this.marks?.get(target.root, target.gitDir) : undefined;
    if (!target || !this.marks || !mark || mark.kind !== 'modify' || mark.amended || !mark.parent) return false;
    if (this.finishing.has(target.root)) return true;
    this.finishing.add(target.root);
    try {
      return await this.finishModify(target, mark as RewriteMark & { parent: string }, page);
    } finally {
      this.finishing.delete(target.root);
    }
  }

  private async finishModify(target: Repository, mark: RewriteMark & { parent: string }, page: Asking | undefined): Promise<boolean> {
    if (!this.marks) return false;
    const git = this.repositories.git;
    const cwd = target.root;
    const look = async () => ({
      staged: (await git.run(['diff', '--cached', '--quiet'], { cwd })).exitCode !== 0,
      status: (await git.textOrNull(['status', '--porcelain', '-z', '--untracked-files=all'], { cwd })) ?? '',
    });
    let started: Started = { page, same: async () => true };
    let seen = await look();
    // Something will be asked: what it is about is read first, and then what the question names. Without a question there is no wait.
    if (!seen.staged || unstagedPaths(seen.status).length > 0) {
      started = await this.started(target, vscode.l10n.t('Amend'), page, () => treeNow(git, cwd));
      seen = await look();
    }
    const { staged, status } = seen;
    const short = abbreviate(mark.commit);
    const branch = mark.branch ?? null;

    const head = await this.text(target, ['rev-parse', '--verify', '--end-of-options', 'HEAD']);
    if (head !== mark.parent) {
      void safeWindow.showWarningMessage(localise(headMoved(short, abbreviate(mark.parent))));
      return true;
    }
    const typed = this.modifyHooks?.message() ?? { text: '', signOff: false };
    if (!staged) {
      const drop = vscode.l10n.t('Drop Commit');
      if ((await this.ask(target, started, { message: localise(nothingStaged(short)), buttons: [drop] })) !== drop) return true;
    } else if (typed.text.trim() === '') {
      void safeWindow.showWarningMessage(localise(emptyMessage()));
      return true;
    }
    const changed = unstagedPaths(status);
    // A submodule's own changes stay out of it, as they stayed out of the start's probe;
    // What else of a submodule is left a stash cannot hold.
    const { loose, submodules } = amendLeftovers(status, changed.length > 0 ? submodulePaths((await git.textOrNull(['ls-files', '--stage', '-z', '--', ...changed], { cwd })) ?? '') : []);
    if (submodules.length > 0) {
      void safeWindow.showWarningMessage(localise(submoduleLeftover(submodules)));
      return true;
    }
    if (loose.length > 0) {
      const keep = vscode.l10n.t('Amend and Keep Them for Later');
      const asked = unstagedPrompt(loose, mark.later);
      if ((await this.ask(target, started, { message: onOneLine(localise(asked.text)), detail: localise(asked.detail), buttons: [keep] })) !== keep) return true;
    }

    if (staged) {
      const meta = (await this.text(target, ['log', '-1', '--format=%an%x00%ae%x00%ad', '--date=raw', '--end-of-options', mark.commit]))?.split('\0');
      if (!meta || meta.length !== 3) return true;
      const [name, email, date] = meta as [string, string, string];
      const committed = await this.execute(target, { steps: [{ args: amendCommitArgs(name, email, date, typed.signOff), stdin: typed.text }], recovery: [] },
        vscode.l10n.t('Amend'), { kind: 'modifyAmend', commit: short, branch }, started.same);
      if (!committed) return true;
    }
    let asides = mark.asides ?? [];
    if (loose.length > 0) {
      const first = staged ? undefined : guard(started.same);
      const { pushed, ref } = await stashAll(git, target, `GongJuBao: set aside while modifying ${short}`, undefined, undefined, first);
      if (first?.signal.aborted) return true;
      if (pushed.exitCode !== 0 || !ref) {
        // No half state. The amend commit is taken back onto the parent, its changes staged again, and
        // the Modify waits as before.
        if (staged && (await this.text(target, ['rev-parse', '--verify', '--end-of-options', 'HEAD^'])) === mark.parent) {
          await this.run(target, ['reset', '--soft', 'HEAD^'], MODIFY_TITLE);
        }
        await this.repositories.rescan();
        // In review mode the take-back is a page of its own (`reset` is reviewed, the stash is not);
        // declined, HEAD stays on the amend commit and Amend cannot run again, which is said rather than "still waits".
        if ((await this.text(target, ['rev-parse', '--verify', '--end-of-options', 'HEAD'])) !== mark.parent) {
          void safeWindow.showWarningMessage(vscode.l10n.t('Amend stopped half way: the changes were not set aside, and taking the amend commit back was not run. HEAD is that commit, on the parent of {0}; Abort the Modify from Changes to put {1} back as it was.', short, branch ?? 'HEAD'));
          return true;
        }
        void safeWindow.showWarningMessage(pushed.cancelled
          ? vscode.l10n.t('Amend was not run: setting the changes aside was cancelled. The Modify of {0} still waits.', short)
          : vscode.l10n.t('Amend was not run: setting the changes aside failed ({0}). The Modify of {1} still waits.', gitReason(pushed), short));
        return true;
      }
      asides = [...asides, ref];
    }
    // The stashes ride on the mark until the replay ends, whichever way.
    if (!staged && loose.length === 0 && !(await started.same())) return true;
    await this.marks.set(target.root, target.gitDir, { ...mark, amended: true, ...(asides.length > 0 ? { asides } : {}) });
    await this.modifyHooks?.stop();
    const replayed = await this.execute(target, { steps: [{ args: ['rebase', '--continue'], env: { ...CONTINUE_ENV }, quietOnConflict: true }], recovery: [] },
      MODIFY_TITLE, { kind: staged ? 'modifyContinue' : 'modifyDrop', commit: short, branch }, staged || loose.length > 0 ? undefined : started.same);
    await this.repositories.rescan();
    const now = this.repositories.atRoot(target.root) ?? target;
    // A conflicting replay keeps the mark for the header; Abort or the last Continue ends it (`settleModify`).
    if (!replayed || now.state.operation !== 'none') return true;
    await this.marks.clear(target.root);
    await this.putBackAsides(now, asides);
    await this.announce(now, mark.point ?? null, localise(modifyDone(short, mark.later, !staged)), undefined, mark.pushed === true, page);
    return true;
  }

  /**
   * REQ-RWR-005: a Modify whose rebase ended some other way (Abort, the last Continue of a conflicting replay): the
   * message view let go, and every stash kept across it put back.
   */
  async settleModify(): Promise<void> {
    // A root whose Amend is still running ends its own Modify (`amendModify`), stash and notification included.
    const ended = this.marks?.ended((root) => this.repositories.atRoot(root)?.gitDir, (root) => this.finishing.has(root)) ?? [];
    for (const mark of ended) {
      if (mark.kind !== 'modify') continue;
      if (!mark.amended) await this.modifyHooks?.stop();
      const target = this.repositories.atRoot(mark.root);
      if (target) await this.putBackAsides(target, mark.asides ?? []);
    }
  }

  /** The put-back for the stashes kept across a Modify, by their commits, the oldest first. */
  private async putBackAsides(target: Repository, shas: readonly string[]): Promise<void> {
    const pending = this.setAside;
    for (const sha of shas) {
      this.setAside = { root: target.root, sha, operation: 'Modify Commit', ended: true };
      await this.putBack();
    }
    this.setAside = pending;
  }

  /** REQ-RWR-010, REQ-RWR-011. */
  async resetToHere(hash?: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    const started = await this.started(target, vscode.l10n.t('Reset'), page);
    const commit = hash ?? 'HEAD';

    // REQ-RWR-010: every mode states its consequence beside itself, so the choice is made
    // with the effect in view rather than from the name alone.
    const picked = await vscode.window.showQuickPick(
      RESET_MODES.map((mode) => ({ label: mode.label, detail: mode.consequence, id: mode.id })),
      {
        title: vscode.l10n.t('Reset {0} to {1}', target.state.branch ?? 'HEAD', abbreviate(commit)),
        placeHolder: vscode.l10n.t('Select a reset type'),
      },
    );
    if (!picked) return;
    const mode = picked.id as ResetMode;

    // REQ-RWR-060 guards "Reset (non-soft)": Soft moves only HEAD and keeps every change
    // staged, so it is not refused. And the guard comes *before* Hard's confirmation, so
    // nobody confirms a reset that is then refused.
    if (mode !== 'soft' && !(await this.guardAllows('reset', target, commit, started))) return;

    // REQ-RWR-010: Hard is the only mode that silently destroys uncommitted work, so it is
    // the only one that asks twice — asking for all four would train the click away.
    let same = started.same;
    if (resetMode(mode).destructive) {
      // Read after Stash and Continue, which changes the working tree.
      const files = await this.started(target, vscode.l10n.t('Reset'), page, () => treeNow(this.repositories.git, target.root, commit));
      same = async (seen, signal) => (await started.same(seen, signal)) && files.same(seen, signal);
      const says = localise(hardResetWarning(abbreviate(commit)));
      const confirmed = await this.ask(target, started, {
        message: says, page: { title: vscode.l10n.t('Reset {0} to {1}?', target.state.branch ?? 'HEAD', abbreviate(commit)), text: says }, buttons: ['Reset Hard'],
      });
      if (confirmed !== 'Reset Hard') return;
    }

    // REQ-RWR-011: read *before* the reset. Afterwards the value is where we ended up. And the
    // ref HEAD is on, so Restore moves that one and refuses once HEAD is somewhere else.
    const priorHead = await this.text(target, priorHeadArgs());
    if (priorHead === null) return;
    const branchRef = (await this.text(target, ['symbolic-ref', '-q', 'HEAD'])) ?? 'HEAD';

    if (!(await this.run(target, resetArgs(mode, commit), `Reset ${resetMode(mode).label}`, { check: guard(same) }))) return;
    const after = await this.text(target, priorHeadArgs());

    // REQ-RWR-011: the reflog holds this too, but no VS Code UI shows the reflog.
    void safeWindow.showInformationMessage(
      localise(resetNotification(mode, abbreviate(commit), priorHead)), RESTORE_PRIOR_HEAD,
    ).then(async (action) => {
      if (action !== RESTORE_PRIOR_HEAD || after === null) return;
      await this.restoreCheckedOut(target, branchRef, after, priorHead, RESTORE_PRIOR_HEAD, page);
    });
  }

  /** REQ-RWR-020…023. */
  async editCommitMessage(hash: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    const started = await this.started(target, 'Edit Commit Message', page);

    const context = await this.rewordContext(target, hash);
    if (!context) return;

    const refusal = rewordRefusal(context, isProtected(target.state.branch, protectedBranchPatterns(folderScope(target))));
    if (refusal !== null) {
      void safeWindow.showWarningMessage(localise(refusal));
      return;
    }

    // REQ-RWR-023: the root commit gets its own confirmation, with the specification's wording.
    if (context.parents === 0) {
      const confirmed = await this.ask(target, started, {
        message: INITIAL_COMMIT_PROMPT, detail: INITIAL_COMMIT_TITLE, page: { title: INITIAL_COMMIT_TITLE, text: INITIAL_COMMIT_PROMPT }, buttons: ['Edit'],
      });
      if (confirmed !== 'Edit') return;
    }

    const previous = await this.text(target, messageArgs(hash));
    if (previous === null) return;

    const edited = await safeWindow.showInputBox({
      title: vscode.l10n.t('Edit Commit Message — {0}', context.abbreviated),
      value: previous,
      prompt: vscode.l10n.t('The message for this commit.'),
    });
    if (edited === undefined || edited === previous) return;

    await this.reword(target, context, edited, previous, started);
  }

  private async reword(
    target: Repository,
    context: RewordContext,
    message: string,
    previous: string,
    started: Started,
  ): Promise<void> {
    if (!(await this.guardAllows(context.hash === context.head ? 'rewordHead' : 'reword', target, context.hash, started))) return;
    const point = await this.recordRecoveryPoint(target, 'Edit Commit Message');
    if (!(await this.execute(target, rewordPlan(context, message, await this.updateRefsKnown(target)), 'Edit Commit Message', { kind: 'reword', commit: context.abbreviated }, started.same))) return;

    await this.repositories.rescan();

    // REQ-RWR-022: both of the specification's actions. The commit has a new hash now, so Undo and
    // Edit again use the one it got, found now: by the time the user clicks, the branch may have
    // moved, and a position counted from its tip then names another commit.
    const moved = await this.rewrittenAs(target, context, point);
    void safeWindow.showInformationMessage(
      localise(rewordNotification(abbreviate(context.hash))), REWORD_UNDO, REWORD_EDIT_AGAIN,
    ).then(this.settling(async (action: string | undefined) => {
      if (action === undefined || moved === null) return;
      const onBranch = await this.repositories.git.run(['merge-base', '--is-ancestor', '--end-of-options', moved, 'HEAD'], { cwd: target.root });
      const branch = await this.text(target, ['symbolic-ref', '-q', '--short', 'HEAD']);
      if ((branch?.trim() || null) !== context.branch || onBranch.exitCode !== 0) {
        void safeWindow.showWarningMessage(vscode.l10n.t('{0} is no longer on {1}, so there is nothing to {2}.', abbreviate(moved), context.branch ?? 'HEAD', action));
        return;
      }
      // The repository as the reword's rescan left it: `target` is the object held since before the
      // reword, whose last refresh may have read the detached HEAD of its middle step, and Undo then
      // planned `rebase --onto … null` and threw in the executor (the batch 1 gate of 57b9582b).
      const now = this.repositories.atRoot(target.root) ?? target;
      if (action === REWORD_UNDO) {
        const undoing = await this.started(now, REWORD_UNDO, started.page);
        const back = await this.rewordContext(now, moved);
        // The same guard as the reword: the branch may have moved onto a merge or a dirty tree.
        if (back && (await this.guardAllows(back.hash === back.head ? 'rewordHead' : 'reword', now, back.hash, undoing))) {
          await this.execute(now, rewordPlan(back, previous, await this.updateRefsKnown(now)), REWORD_UNDO, { kind: 'reword', commit: back.abbreviated }, undoing.same);
        }
        await this.repositories.rescan();
        return;
      }
      await this.editCommitMessage(moved, now, started.page);
    }));
  }

  /**
   * REQ-RWR-040…047: the interactive rebase, driven by git's own rebase.
   *
   * Two phases. The first asks git for the todo it *would* use and abandons the rebase —
   * measured: a sequence editor that exits non-zero leaves git at exit 1 with HEAD unchanged
   * and no rebase in progress. That is the only way to learn where git puts `update-ref`
   * rows, which REQ-RWR-041 requires and which cannot be derived from a commit list. The
   * second phase runs the plan the user built.
   */
  async interactiveRebase(hash: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target || !this.sequencer || !this.editor || this.editor.showOpen()) return;
    const started = await this.started(target, 'Interactive Rebase', page);
    if (!(await this.guardAllows('interactiveRebase', target, hash, started))) return;

    // REQ-RWR-040: "every commit above the selected one" — so the base is its parent, and a root has none.
    const base = (await this.parentCount(target, hash)) === 0 ? null : `${hash}^`;

    // `--update-refs` is deliberately not passed. `rebase.updateRefs` is a documented git
    // config key, and measured on 2.55, setting it makes git insert `update-ref` rows with
    // no CLI flag at all. Passing the flag ourselves would override a user who had turned it
    // off; passing it only when the config is on would be redundant. Because the editor shows
    // git's own todo, REQ-RWR-041's "only when `--update-refs` is in play" is satisfied by
    // git deciding, which is the one authority that cannot disagree with itself.

    const args = rebaseArgs(base);
    const prepared = await this.planRebase(target, args, abbreviate(hash), undefined, page);
    if (!prepared) return;
    const same: Started['same'] = async (seen, signal) => {
      if (!(await started.same(seen, signal))) return false;
      if (await prepared.same()) return true;
      if (!signal?.aborted) changedMeanwhile('Interactive Rebase');
      return false;
    };
    const point = await this.recordRecoveryPoint(target, 'Interactive Rebase');
    try {
      if (!(await this.execute(target, { steps: [{ args, env: prepared.env }], recovery: [] }, 'Interactive Rebase', { kind: 'rebase', commit: abbreviate(hash) }, same))) {
        return;
      }
    } finally {
      prepared.dispose();
    }
    await this.announce(target, point, 'Interactive rebase finished.', undefined, false, page);
  }

  /**
   * The first phase and the editor, for any `git rebase --interactive` argv: returns the
   * environment that runs the user's plan, or `undefined` when there is nothing to run. The
   * caller runs `args` with it and disposes it. Shared with the Rebase dialog's *Edit commits
   * before rebasing* (REQ-APL-010), which rebases onto a new base rather than above a commit.
   */
  async planRebase(
    target: Repository,
    args: readonly string[],
    title: string,
    /**
     * Review mode: for a caller that runs the rebase itself (the Rebase dialog), the rebase is
     * reviewed here as a one-step rewrite plan, after the editor, and `review` carries its ticket.
     */
    reviewOnto?: string,
    page?: Asking,
  ): Promise<{ env: Record<string, string>; dispose: () => void; same: () => Promise<boolean>; review?: ReviewOption } | undefined> {
    if (!this.sequencer || !this.editor) return undefined;
    const comment = await this.commentRefusal(target);
    if (comment === null) return undefined;
    const heads = () => refsNow(this.repositories.git, target.root, ['refs/heads']);
    const before = await heads();
    const todo = await this.captureTodo(target, args, 'Interactive Rebase');
    if (todo === null) return undefined;

    const parsed = parseTodo(todo, comment);

    // `label`, `reset`, `merge` (rebase.rebaseMerges) or `exec` rows have no place in the
    // editor, and writing the plan back without them would flatten or change the rebase.
    if (parsed.unrepresented.length > 0) {
      const verbs = [...new Set(parsed.unrepresented.map((line) => line.trim().split(/\s+/)[0]))].join(', ');
      void safeWindow.showWarningMessage(vscode.l10n.t('The rebase plan git made has rows this editor cannot show ({0}), so it was not started. Nothing was changed.', verbs));
      return undefined;
    }

    // REQ-RWR-046: git writes a literal `noop` line when there is nothing to rebase, and the
    // consequence — resetting the branch to the base — is not something to discover after.
    if (parsed.noop || parsed.rows.length === 0) {
      const picked = await askEither(page, askedIn(this.repositories.all, target.root, {
        message: NOOP_PROMPT, detail: NOOP_TITLE, page: { title: NOOP_TITLE, text: NOOP_PROMPT }, buttons: ['Continue'],
        repository: { git: this.repositories.git, root: target.root },
      }));
      if (picked !== 'Continue') return undefined;
    }

    const plan = await this.editor.edit(parsed.rows, title);
    if (!plan) return undefined;
    // The exact test, on the bytes git will read: any row that begins with the marker.
    const swallowed = swallowedLine(plan.todo, comment);
    if (swallowed !== null) {
      void safeWindow.showErrorMessage(vscode.l10n.t(
        'Not started: the plan row "{0}" begins with git\'s comment marker "{1}" (core.commentChar or core.commentString), so git would read it as a comment and drop its commit. Nothing was changed.',
        swallowed, comment));
      return undefined;
    }
    const prepared = this.sequencer.prepare(plan.todo, plan.messages);
    const sequencer = this.sequencer;
    let review: ReviewOption | undefined;
    if (reviewOnto !== undefined) {
      const ticket = await this.approve(target, { steps: [{ args: [...args], env: prepared.env }], recovery: [] }, { kind: 'rebaseOnto', commit: reviewOnto });
      if (ticket === 'cancel') {
        prepared.dispose();
        return undefined;
      }
      review = { ticket, step: 0 };
    }
    // Disposed by the caller once git returns. A rebase that stopped (a
    // conflict, an `edit`) keeps its plan, so Continue still applies the reworded messages.
    return {
      ...(review ? { review } : {}),
      env: prepared.env,
      // Whether each branch of an `update-ref` row is where the plan has it. git writes over a later commit of it.
      same: async () => {
        const now = await heads();
        const names = parsed.rows.flatMap((row) => (row.ref === null ? [] : [row.ref]));
        return before !== undefined && now !== undefined && names.every((name) => before[name] === now[name]);
      },
      dispose: () => {
        if (existsSync(join(target.gitDir, 'rebase-merge'))) sequencer.keep(target.root, target.gitDir, prepared, plan.todo);
        else prepared.dispose();
      },
    };
  }

  /** git's own plan for `args`, read by running it with the capturing helper; null (and said) when it could not be. */
  private async captureTodo(target: Repository, args: readonly string[], what: string): Promise<string | null> {
    if (!this.sequencer) return null;
    const capture = this.sequencer.capture();
    try {
      // A write command, so it goes through the mutate gate (the queue, the trust refusal: the
      // `pre-rebase` hook runs). Exempt from review: the helper fails, so git abandons the rebase,
      // and the rebase the user plans is reviewed when it runs.
      const captured = await this.repositories.git.run([...args], {
        cwd: target.root, env: capture.env, intent: 'mutate', review: EXEMPT.rebasePlanCapture,
      });
      // Now that the capture is a write, an untrusted workspace refuses it: say so in DESIGN.md's refusal shape,
      // rather than only in the log.
      if (captured.stderr === UNTRUSTED_REFUSAL || captured.stderr === readOnlyRefusal(target.root)) {
        void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started: {1}.', what, gitReason(captured)));
        return null;
      }
      return capture.read();
    } catch (error) {
      this.output.warn(`Could not read the rebase plan: ${String(error)}`);
      return null;
    } finally {
      capture.dispose();
    }
  }

  /**
   * Git tests a todo row for the comment marker before
   * its verb, so a marker a verb begins with (`core.commentChar=f` and `fixup`) makes the row a
   * comment and git drops that commit silently. The fold's own `rebase --onto` writes `pick` rows
   * internally too (measured: with `p` it stops, "nothing to do"). Refused before git runs; the
   * marker otherwise.
   */
  private async commentRefusal(target: Repository): Promise<string | null> {
    const comment = await commentMarker(this.repositories.git, target.root);
    if (comment === null) {
      void safeWindow.showErrorMessage(vscode.l10n.t(
        'Not started: the installed git\'s version could not be read, so whether it takes core.commentString or core.commentChar as the comment marker of a rebase plan is unknown, and a row could be read as a comment and its commit dropped. Nothing was changed.'));
      return null;
    }
    const shadowed = verbShadowedBy(comment);
    if (shadowed === null) {
      const refused = commentMarkerRefusal(`core.commentchar\n${comment}`);
      if (refused === null) return comment;
      void safeWindow.showErrorMessage(localise(refused));
      return null;
    }
    void safeWindow.showErrorMessage(vscode.l10n.t(
      'Not started: git\'s comment marker "{0}" (core.commentChar or core.commentString) is how a "{1}" row of a rebase plan begins, so git would read that row as a comment and drop its commit. Nothing was changed.',
      comment, shadowed));
    return null;
  }

  /** REQ-RWR-030: Squash Commits… — one commit, all the messages, editable first. */
  async squashCommits(hashes: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    await this.fold(hashes, 'squash', repository, page);
  }

  /** REQ-RWR-030: Fixup… — folds into the target and discards the folded messages. */
  async fixupTo(hashes: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    await this.fold(hashes, 'fixup', repository, page);
  }

  /** REQ-RWR-030: Squash Into… — folds into a chosen earlier commit, keeping both messages. */
  async squashInto(hashes: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    await this.fold(hashes, 'into', repository, page);
  }

  private async fold(
    selected: readonly string[],
    kind: 'squash' | 'fixup' | 'into',
    repository: Repository | undefined,
    page: Asking | undefined,
  ): Promise<void> {
    // As in dropCommits: a hash passed twice would be folded, counted and its message repeated twice.
    const hashes = [...new Set(selected)];
    const target = await this.target(repository);
    if (!target) return;
    const started = await this.started(target, FOLD_TITLES[kind], page);

    const ordered = await this.branchCommits(target);
    if (ordered === null) return;

    const summaries = await this.summaries(target, hashes, ordered);
    if (summaries === null) return;

    // REQ-RWR-031, before anything else: the specific failing commit, named.
    const invalid = validateSelection(summaries, target.state.branch);
    if (invalid !== null) {
      void safeWindow.showWarningMessage(localise(invalid));
      return;
    }

    // Contiguity on the branch's own line, not in `ordered`'s date order.
    const line = await this.firstParentLine(target);
    if (!line) return;
    const range = contiguousRange(line, hashes);
    if (range === null) {
      void safeWindow.showWarningMessage(NON_CONTIGUOUS_FOLD);
      return;
    }
    // A run from the root folds onto an orphan branch, as a partial rewrite of the root does (rootsweep).
    const fromRoot = dropReachesRoot(range, await this.roots(target));

    if ((await this.commentRefusal(target)) === null) return;

    // Oldest first, which is the order the messages were written in.
    const oldestFirst = [...summaries].reverse();
    const oldest = oldestFirst[0] as CommitSummary;
    const message = await this.foldMessage(kind, oldest, oldestFirst.slice(1));
    if (message === undefined) return;

    if (!(await this.guardAllows(kind === 'fixup' ? 'fixup' : 'squash', target, range.newest, started))) return;
    const point = await this.recordRecoveryPoint(target, FOLD_TITLES[kind]);

    const plan = squashPlan(range, target.state.branch as string, message,
      fromRoot ? await this.freeBranchName(target, `gongjubao-squash-${abbreviate(range.oldest)}`) : undefined,
      await this.updateRefsKnown(target));
    if (!(await this.execute(target, plan, FOLD_TITLES[kind], { kind, commit: abbreviate(range.newest), count: summaries.length }, started.same))) return;
    await this.announce(target, point, `${FOLD_TITLES[kind]}: ${summaries.length} commits became one.`, undefined, false, page);
  }

  private async foldMessage(
    kind: 'squash' | 'fixup' | 'into',
    oldest: CommitSummary,
    rest: readonly CommitSummary[],
  ): Promise<string | undefined> {
    // Fixup discards the folded messages without asking: REQ-RWR-030 says the result is the
    // target's message alone, so there is nothing to edit.
    if (kind === 'fixup') return fixupMessage(oldest);

    const value = kind === 'into' ? squashIntoMessage(oldest, rest) : combinedMessage([oldest, ...rest]);
    return safeWindow.showInputBox({ title: SQUASH_MESSAGE_PROMPT, value });
  }

  /**
   * Review mode: the whole rewrite on one page and one ticket, its recovery and the checkout
   * back to the branch included. One page per command let the checkout back be cancelled on its
   * own page, which left HEAD detached.
   */
  private async approve(
    target: Repository,
    plan: RewritePlan,
    described: { kind: RewriteKind; commit: string; count?: number; files?: readonly string[]; hash?: string; branch?: string | null },
  ): Promise<Ticket | 'cancel'> {
    // Mid-rebase HEAD is detached, so a Modify names the branch it was started on.
    const branch = described.branch !== undefined ? described.branch : target.state.branch;
    const git = this.repositories.git;
    // Without `--no-overwrite-ignore`: see `execute`, which runs it.
    const back = plan.returnTo ? backArgs(plan.returnTo) : null;
    const stepOf = (step: Step): PlanStep => ({
      title: rewriteStepTitle(step.args),
      executable: 'git',
      argv: [...step.args],
      cwd: target.root,
      ...(step.env ? { env: { ...step.env } } : {}),
      ...(step.stdin !== undefined ? { stdin: stdinOf(step.stdin, 'message') } : {}),
      network: false,
    });
    const steps = plan.steps.map(stepOf);
    return git.review({
      id: createNonce(),
      operation: 'rewrite',
      repository: { root: target.root, label: target.identity.label },
      steps,
      // A partial plan's restore between two tries of the way back, the order `execute` runs them in.
      recovery: [...plan.recovery, ...(back ? [back, ...(plan.restore ? [...plan.restore.steps, back] : [])] : [])].map((args) => stepOf({ args })),
      description: describeRewrite({ ...described, branch, replays: back !== null }),
      // The selected files a partial rewrite moves or drops; the others rewrite whole commits.
      touches: touchesOf(described.files ?? [], { ...(described.hash ? { change: await this.changeOf(target, described.hash) } : {}), refs: [branch ? `refs/heads/${branch}` : 'HEAD'], hooks: await planHooks(git, target.root, steps) }),
    });
  }

  /**
   * Run a plan, and put the repository back if a step fails part-way.
   *
   * The recovery commands are expected to fail harmlessly when there is nothing to undo —
   * `git rebase --abort` with no rebase in progress is fatal — so their exit codes are
   * ignored deliberately. A cleanup that throws would turn one failed step into a session
   * stranded on a detached HEAD.
   */
  private async execute(
    target: Repository,
    plan: RewritePlan,
    what: string,
    described: { kind: RewriteKind; commit: string; count?: number; files?: readonly string[]; hash?: string; branch?: string | null },
    /** Whether the plan may still start: asked in the job of its first step, once every question and the review page are answered. */
    may?: Started['same'],
  ): Promise<boolean> {
    const git = this.repositories.git;
    // No `--no-overwrite-ignore` here, on purpose: this checkout
    // runs only after a step failed, from a HEAD the plan detached, and cannot meet an ignored file of
    // the user's that the branch tracks. Such a file is tracked on the branch when the rewrite starts,
    // so it is not untracked; a local change to it, or an ignored file the pivot commit tracks, makes the
    // plan's first checkout (`pivotSteps`, `--no-overwrite-ignore`) refuse before anything else runs
    // (git 2.56: "Your local changes … would be overwritten"). What an untracked file it can meet holds
    // was put there by the plan's own `reset -- <paths>`, a copy of a commit's version that history
    // keeps; overwriting it restores the branch, where refusing would strand HEAD detached.
    const back = plan.returnTo ? { branch: plan.returnTo, args: backArgs(plan.returnTo) } : null;
    const ticket = await this.approve(target, plan, described);
    if (ticket === 'cancel') return false;
    const check = may && guard(may);

    for (const [index, step] of plan.steps.entries()) {
      const review = { ticket, step: index };
      const options = { review, ...(check && index === 0 ? { check } : {}), ...(step.stdin === undefined ? {} : { stdin: step.stdin }), ...(step.env ? { env: { ...step.env } } : {}), ...(step.quietOnConflict ? { quietOnConflict: true } : {}) };
      const ended = await this.attempt(target, step.args, what, options);
      if (ended === 'done') continue;
      // Nothing ran, and the recovery would abort what somebody else started meanwhile.
      if (ended === 'notStarted' && index === 0) return false;

      let next = plan.steps.length;
      for (const args of plan.recovery) {
        await git.run(args, { cwd: target.root, intent: 'mutate', review: { ticket, step: next } });
        next += 1;
      }
      const rebasing = () => ['rebase-merge', 'rebase-apply'].some((each) => existsSync(join(target.gitDir, each)));
      // Off the branch: detached, or on the orphan branch of a partial plan on a root commit.
      const stranded = async () => {
        const on = await this.text(target, ['symbolic-ref', '-q', 'HEAD']);
        return on === null || (plan.restore?.orphan !== undefined && on === `refs/heads/${plan.restore.orphan}`);
      };
      const goBack = async (args: string[]) => {
        const returned = await git.run(args, { cwd: target.root, intent: 'mutate', review: { ticket, step: next } });
        next += 1;
        return returned;
      };
      // Back on the branch only if HEAD is really detached, and never with `--force`: an
      // ordinary checkout that git refuses leaves the user's work where it is, and says so.
      if (back && (await stranded())) {
        let returned = await goBack(back.args);
        // A partial plan that failed between its pivot and its replay puts the commit it
        // started from back (`RewritePlan.restore`), and goes back again. In the approved order: back, restore, back.
        // None of it when the index outside the plan's paths was changed; only the mixed
        // reset, the restore's first step, when a file it would write over was (`restoreBlocked`); each step's exit read.
        const blocked = returned.exitCode !== 0 && plan.restore && !rebasing() && (await stranded()) ? await this.restoreBlocked(target, plan.restore.own) : null;
        if (plan.restore && blocked !== null) {
          const commit = abbreviate(plan.restore.own.commit);
          const list = (paths: readonly string[]) => (paths.length > 5 ? vscode.l10n.t('{0} and {1} more', paths.slice(0, 5).join(', '), paths.length - 5) : paths.join(', '));
          const why = lastLine(returned.stderr);
          let failed: { args: readonly string[]; stderr: string } | null = null;
          if (blocked.index.length === 0) {
            for (const args of blocked.files.length === 0 ? plan.restore.steps : plan.restore.steps.slice(0, 1)) {
              const ran = await git.run(args, { cwd: target.root, intent: 'mutate', review: { ticket, step: next } });
              next += 1;
              if (ran.exitCode !== 0) {
                failed = { args, stderr: ran.stderr };
                break;
              }
            }
          }
          // The way out, in words: the status bar's commit opens the branch list, which checks a branch out. On a
          // root commit the plan works on a temporary branch, not a detached HEAD, and it stays behind.
          const orphan = plan.restore.orphan;
          const where = orphan ? vscode.l10n.t('HEAD is on the temporary branch {0}', orphan) : vscode.l10n.t('HEAD is still detached');
          const wayOut = orphan
            ? vscode.l10n.t('To go back, click the commit in the status bar and choose {0}, once your files are as you want them; then the branch {1} can be deleted.', back.branch, orphan)
            : vscode.l10n.t('To go back, click the commit in the status bar and choose {0}, once your files are as you want them.', back.branch);
          // What the drop wrote is still on disk, so committing everything would commit the drop.
          const held = !plan.restore.own.writes
            ? ''
            : failed !== null
              ? vscode.l10n.t('The selected files the restore did not reach still hold the version before {0}, so committing everything here would commit that part of the drop.', commit)
              : vscode.l10n.t('The selected files now hold the version before {0}, as far as the drop got, so committing everything here would commit the drop.', commit);
          const tail = held === '' ? wayOut : `${held} ${wayOut}`;
          const stop = blocked.index.length > 0
            ? vscode.l10n.t('{0} stopped, and {6}: could not check {1} out again ({2}), and putting {3} back would unstage what was staged while it ran: {4}. Nothing was discarded; {1} is where it was, and your files and the index are as the stop left them. {5}', what, back.branch, why, commit, list(blocked.index), tail, where)
            : failed !== null
              ? vscode.l10n.t('{0} stopped, and {7}: could not check {1} out again ({2}), and putting {3} back stopped at git {4} ({5}). {1} is where it was, and nothing outside the selected files was written. {6}', what, back.branch, why, commit, failed.args[0] ?? '', lastLine(failed.stderr), tail, where)
              : blocked.files.length > 0
                ? vscode.l10n.t('{0} stopped, and {6} at {3}: could not check {1} out again ({2}), and putting {3}\'s files back would write over what changed while it ran: {4}. Nothing was discarded; {1} is where it was, and your files are as the stop left them, now unstaged. {5}', what, back.branch, why, commit, list(blocked.files), tail, where)
                : null;
          if (stop !== null) {
            void safeWindow.showWarningMessage(stop);
            await this.repositories.rescan();
            return false;
          }
          if ((await this.text(target, ['symbolic-ref', '-q', 'HEAD'])) === null) returned = await goBack(back.args);
          else if (!(await stranded())) returned = { ...returned, exitCode: 0 };
        }
        if (returned.exitCode !== 0) {
          // A `rebase --abort` that failed (a hook's untracked file in its way) leaves the replay in
          // progress, which is what the user has to deal with first, from the header in Changes.
          void safeWindow.showWarningMessage(rebasing()
            ? vscode.l10n.t('{0} stopped, and its rebase is still in progress: git could not abort it, so HEAD is still detached and {1} is where it was. Nothing was discarded. Continue or Abort the rebase from the header in Changes.', what, back.branch)
            : vscode.l10n.t('{0} stopped, and HEAD is still detached: could not check {1} out again ({2}). Nothing was discarded; {1} is where it was.', what, back.branch, lastLine(returned.stderr)));
        }
      }
      await this.repositories.rescan();
      return false;
    }
    return true;
  }

  private async rewordContext(target: Repository, hash: string): Promise<RewordContext | null> {
    const head = await this.text(target, ['rev-parse', '--verify', '--end-of-options', 'HEAD']);
    const parents = await this.parentCount(target, hash);
    if (head === null || parents === null) return null;
    return {
      hash,
      abbreviated: abbreviate(hash),
      head,
      branch: target.state.branch,
      protectedPatterns: protectedBranchPatterns(folderScope(target)),
      parents,
    };
  }

  /**
   * Where a rewritten commit ended up.
   *
   * A reword gives the commit a new hash, so Undo and Edit again cannot use the one the user
   * clicked. The position from the branch tip is stable across the rewrite — the commit is
   * still the same number of steps back — which is what makes this answerable at all.
   */
  private async rewrittenAs(
    target: Repository,
    context: RewordContext,
    point: RecoveryPoint | null,
  ): Promise<string | null> {
    if (point === null) return null;
    const before = await this.branchCommitsAt(target, point);
    const after = await this.branchCommits(target);
    if (before === null || after === null) return null;
    const index = before.indexOf(context.hash);
    if (index < 0 || index >= after.length) return null;
    return after[index] as string;
  }

  /** The branch's first-parent line with parent counts, newest first (`firstParentLine`). */
  private async firstParentLine(target: Repository): Promise<LineCommit[] | null> {
    const listed = await this.text(target, ['rev-list', '--first-parent', '--parents', '--end-of-options', 'HEAD']);
    return listed === null ? null : firstParentLine(listed);
  }

  private async branchCommits(target: Repository): Promise<string[] | null> {
    const listed = await this.text(target, ['rev-list', '--end-of-options', 'HEAD']);
    if (listed === null) return null;
    return listed.split('\n').map((line) => line.trim()).filter(Boolean);
  }

  private async branchCommitsAt(target: Repository, point: RecoveryPoint): Promise<string[] | null> {
    const checkedOut = point.refs.find((ref) => ref.checkedOut);
    if (!checkedOut) return null;
    const listed = await this.text(target, ['rev-list', '--end-of-options', checkedOut.sha]);
    if (listed === null) return null;
    return listed.split('\n').map((line) => line.trim()).filter(Boolean);
  }

  private async roots(target: Repository): Promise<string[]> {
    const listed = await this.text(target, ['rev-list', '--max-parents=0', '--end-of-options', 'HEAD']);
    return listed === null ? [] : listed.split('\n').map((line) => line.trim()).filter(Boolean);
  }

  /** One `git log` for the whole selection rather than one per commit. */
  private async summaries(
    target: Repository,
    hashes: readonly string[],
    ordered: readonly string[],
  ): Promise<CommitSummary[] | null> {
    const onBranch = new Set(ordered);
    const summaries: CommitSummary[] = [];
    for (const hash of hashes) {
      const line = await this.text(target, ['rev-list', '-1', '--parents', '--end-of-options', hash]);
      const message = await this.text(target, messageArgs(hash));
      if (line === null || message === null) return null;
      summaries.push({
        hash,
        abbreviated: abbreviate(hash),
        message,
        parents: Math.max(0, line.trim().split(/\s+/).length - 1),
        onCurrentBranch: onBranch.has(hash),
      });
    }
    // Newest first, matching `ordered`, so callers never have to ask which way round it is.
    return summaries.sort((a, b) => ordered.indexOf(a.hash) - ordered.indexOf(b.hash));
  }

  /** REQ-RWR-050: the selected files become their own commit, right after the original. */
  async extractSelectedChanges(commit: string, paths: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    const prepared = await this.preparePartial(commit, paths, repository, EXTRACT_TITLE, page);
    if (!prepared) return;
    const { target, branch, message, changed, orphan, may } = prepared;

    // Extracting everything would leave the original commit empty, which is a different
    // operation with a different name.
    if (paths.length >= changed.length) {
      void safeWindow.showWarningMessage(ALL_SELECTED);
      return;
    }

    const extracted = await safeWindow.showInputBox({
      title: EXTRACT_TITLE,
      value: extractedMessage(message, paths),
      prompt: vscode.l10n.t('The message for the extracted commit.'),
    });
    if (extracted === undefined) return;

    const point = await this.recordRecoveryPoint(target, EXTRACT_TITLE);
    const plan = extractPlan({ commit, branch, paths, orphan }, message, extracted, await this.updateRefsKnown(target));
    if (!(await this.execute(target, plan, EXTRACT_TITLE, { kind: 'extract', commit: abbreviate(commit), count: paths.length, files: paths, hash: commit }, may))) return;
    await this.announce(target, point, `${EXTRACT_TITLE}: ${paths.length} moved to a new commit.`, undefined, false, page);
  }

  /** REQ-RWR-051: the selected files' changes leave the commit entirely. */
  async dropSelectedChanges(commit: string, paths: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    const prepared = await this.preparePartial(commit, paths, repository, DROP_SELECTED_TITLE, page);
    if (!prepared) return;
    const { target, branch, message, changed, added, orphan, acted, missing, may, started } = prepared;

    if (acted.length >= changed.length && changed.every((path) => acted.includes(path))) {
      void safeWindow.showWarningMessage(ALL_SELECTED);
      return;
    }

    // The files `withChangesBelow` added are counted and named.
    const below = acted.filter((path) => !paths.includes(path));
    const named = below.length > 5 ? vscode.l10n.t('{0} and {1} more', below.slice(0, 5).join(', '), below.length - 5) : below.join(', ');
    const asked = below.length === 0
        ? localise(phrase('Remove {0} {0,choice,1#file\'s|2#files\'} changes from {1}? This rewrites the commit.', acted.length, abbreviate(commit)))
        : vscode.l10n.t('Remove {0} files\' changes from {1}? This rewrites the commit. Besides the selected files, this removes the commit\'s changes to {2}, under a selected path.', acted.length, abbreviate(commit), onOneLine(named));
    const confirmed = await this.ask(target, started, { message: asked, page: { title: DROP_SELECTED_TITLE, text: asked }, buttons: [DROP_SELECTED_TITLE] });
    if (confirmed !== DROP_SELECTED_TITLE) return;

    const point = await this.recordRecoveryPoint(target, DROP_SELECTED_TITLE);
    const plan = dropSelectedPlan({ commit, branch, paths: acted, orphan, added, missing }, message, await this.updateRefsKnown(target));
    if (!(await this.execute(target, plan, DROP_SELECTED_TITLE, { kind: 'dropSelected', commit: abbreviate(commit), count: acted.length, files: acted, hash: commit }, may))) return;
    await this.announce(target, point, below.length === 0
      ? `${DROP_SELECTED_TITLE}: ${acted.length} removed from ${abbreviate(commit)}.`
      : `${DROP_SELECTED_TITLE}: ${acted.length} removed from ${abbreviate(commit)} (${named}, under a selected path).`, undefined, false, page);
  }

  /** The checks and lookups both partial operations need before they can plan anything. */
  private async preparePartial(
    commit: string,
    paths: readonly string[],
    repository: Repository | undefined,
    title: typeof EXTRACT_TITLE | typeof DROP_SELECTED_TITLE,
    page: Asking | undefined,
  ): Promise<{ target: Repository; branch: string; message: string; changed: string[]; added: string[]; acted: string[]; missing: string[]; may: () => Promise<boolean>; started: Started; orphan?: string } | null> {
    const target = await this.target(repository);
    if (!target) return null;
    if (paths.length === 0) {
      void safeWindow.showWarningMessage(NOTHING_SELECTED);
      return null;
    }
    if (target.state.branch === null) {
      void safeWindow.showWarningMessage(DETACHED_PARTIAL);
      return null;
    }
    const started = await this.started(target, title, page);
    const message = await this.text(target, messageArgs(commit));
    // Not `this.text`, which trims: a first path that starts with a space would lose it. `--root`: without it a
    // root commit lists nothing, and the command said every file was selected (measured on git 2.56).
    // `--name-status`: Drop Selected Changes removes what the commit added and restores the rest.
    const listed = await this.repositories.git.textOrNull(
      ['diff-tree', '--root', '--no-commit-id', '--name-status', '--no-renames', '-r', '-z', '--end-of-options', commit], { cwd: target.root });
    if (message === null || listed === null) return null;
    const files = parseNameStatus(listed);
    const changed = files.map((file) => file.path);
    const added = files.filter((file) => file.status === 'A').map((file) => file.path);
    // Drop Selected Changes acts on what its `reset -- <paths>` resets. Extract's `add -- <paths>` takes the same.
    const acted = title === DROP_SELECTED_TITLE ? withChangesBelow(changed, paths) : [...paths];
    // Refused before the guard, whose Stash and Continue is the first thing that writes, and again right before the
    // first step (`refusedNow`).
    const written = title === DROP_SELECTED_TITLE ? acted.filter((path) => !added.includes(path)) : [];
    const refusedNow = () => this.refusedInTheWay(target, title, commit, acted, written);
    if (await refusedNow()) return null;
    // The paths the commit has no entry for, which a restore removes again rather than checks out.
    const inCommit = await this.repositories.git.textOrNull(['ls-tree', '-z', '--name-only', '--end-of-options', commit, '--', ...acted], { cwd: target.root });
    if (inCommit === null) return null;
    const present = new Set(inCommit.split('\0').filter(Boolean));
    if (!(await this.guardAllows('partial', target, commit, started))) return null;

    return {
      target,
      branch: target.state.branch,
      message,
      changed,
      added,
      acted,
      missing: acted.filter((path) => !present.has(path)),
      may: async () => (await started.same()) && !(await refusedNow()),
      started,
      // A root commit has no parent to pivot on: the plan starts on an orphan branch of a name no branch has.
      ...((await this.parentCount(target, commit)) === 0 ? { orphan: await this.freeBranchName(target, `gongjubao-partial-${abbreviate(commit)}`) } : {}),
    };
  }

  /**
   * Refused, naming them, when an untracked or
   * ignored file is where the plan writes or removes (`inTheWay`), or a repository of its own (a submodule's checkout,
   * which `ls-files` does not look into) is at or above a path its `checkout` writes. Drop Selected Changes wrote the
   * parent's version over them and said it finished; Extract Selected Changes committed them (`add -- <paths>`).
   * `written`: the paths `checkout` writes, whose directories must be directories; a submodule whose pointer the commit
   * only moved (a gitlink in the commit and in its parent) is written as a pointer, not into. Extract writes no file, and
   * its `add -- <path>` of a directory leaves the ignored files in it, so only untracked ones are in its way;
   * an empty directory holds nothing to lose, and the checkout replaces it.
   *
   * A file of the plan's flagged `--assume-unchanged` (`ls-files -v`
   * tag in lower case, every git) or `--skip-worktree` (`S`, also every path outside a sparse checkout's cone) hides its
   * local edit from git: Drop Selected Changes wrote over it on every git (assume-unchanged) and on 2.25 to 2.29
   * (skip-worktree) and said it finished, and Extract committed the edit. Refused, naming them.
   *
   * Run before the guard, and again by `execute` right before the first step, after every question and the review page.
   */
  private async refusedInTheWay(target: Repository, title: string, commit: string, paths: readonly string[], written: readonly string[]): Promise<boolean> {
    const git = this.repositories.git;
    const extract = title === EXTRACT_TITLE;
    const flags = await git.textOrNull(['ls-files', '-v', '-z', '--', ...paths], { cwd: target.root });
    const others = async (specs: readonly string[]) => (specs.length === 0 ? ''
      : git.textOrNull(['ls-files', '--others', '--directory', '--no-empty-directory', ...(extract ? ['--exclude-standard'] : []), '-z', '--', ...specs], { cwd: target.root }));
    const directories = [...new Set(written.flatMap(leadingDirectories))];
    const atPaths = await others(paths);
    const atDirectories = await others(directories);
    if (flags === null || atPaths === null || atDirectories === null) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started: git could not list the untracked files where it would write.', title));
      return true;
    }
    const split = (listed: string) => listed.split('\0').filter(Boolean);
    const named = (list: readonly string[]) => (list.length > 5 ? vscode.l10n.t('{0} and {1} more', list.slice(0, 5).join(', '), list.length - 5) : list.join(', '));
    const hidden = hiddenEdits(split(flags));
    if (hidden.length > 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started: git does not show local changes to {1} (marked assume-unchanged or skip-worktree, or outside the sparse checkout), and it would write over them or commit them. Clear the flag first (git update-index --no-assume-unchanged or --no-skip-worktree), or widen the sparse checkout.', title, named(hidden)));
      return true;
    }
    const hits = inTheWay(split(atPaths), split(atDirectories), directories);
    const repositories: string[] = [];
    for (const path of written) {
      for (const at of [...leadingDirectories(path), path]) {
        if (repositories.includes(at) || !existsSync(join(target.root, at, '.git'))) continue;
        // ls-tree of the parent and the commit: a pointer the commit only moved is put back as a pointer, nothing
        // written into it. A file the commit replaced by a submodule is written over the submodule's checkout.
        const pointer = async (rev: string) => (await this.text(target, ['ls-tree', '--end-of-options', rev, '--', path]))?.startsWith('160000 ') === true;
        if (at !== path || !(await pointer(`${commit}^`)) || !(await pointer(commit))) repositories.push(at);
      }
    }
    if (hits.length > 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started: untracked or ignored files that no commit keeps are where it would write or remove the commit\'s files: {1}. Move them out of the way first.', title, named(hits)));
      return true;
    }
    if (repositories.length > 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started: {1} is the checkout of a repository of its own (a submodule), and it would write the commit\'s files over it. Move it out of the way first.', title, named(repositories)));
      return true;
    }
    return false;
  }

  /**
   * What a partial plan's restore would write over, read before it runs. `index`: the
   * paths outside `own.paths` whose index entry differs from `own.commit` (`git diff --cached`), which its mixed reset
   * would unstage; with any, nothing of the restore runs. `files`, only when the restore `writes` (Drop Selected
   * Changes): the paths outside `own.paths` whose file differs from the commit, an untracked or ignored file at or
   * under one of `own.paths` that is not one of them (`ls-files --others`, which lists both), and each of `own.paths`
   * not on disk as the commit or its parent has it (`ownAt`); with any, only the mixed reset runs. A file saved while a
   * slow hook ran, a hook's own edit, a file saved in a directory the plan put back. Null when git could not tell.
   */
  private async restoreBlocked(target: Repository, own: Restore['own']): Promise<{ index: string[]; files: string[] } | null> {
    const git = this.repositories.git;
    const foreign = (listed: string) => [...new Set(listed.split('\0'))].filter((path) => path !== '' && !own.paths.includes(path));
    const diff = (cached: boolean) => git.textOrNull(['diff', ...(cached ? ['--cached'] : []), '--name-only', '-z', '--no-renames', '--ignore-submodules=all', '--end-of-options', own.commit, '--'], { cwd: target.root });
    const index = await diff(true);
    if (index === null) return null;
    if (!own.writes) return { index: foreign(index), files: [] };
    const tree = await diff(false);
    const others = await git.textOrNull(['ls-files', '--others', '-z', '--', ...own.paths], { cwd: target.root });
    // The executable bit is the user's even with `core.fileMode` off: the restore's checkout rewrites the file without
    // it. ponytail: Windows reports no executable bit, so there the mode is not compared.
    const fileMode = process.platform !== 'win32';
    if (tree === null || others === null) return null;
    const changed: string[] = [];
    for (const path of own.paths) {
      const fits = await this.ownAt(target, own, path, fileMode);
      if (fits === null) return null;
      if (!fits) changed.push(path);
    }
    return { index: foreign(index), files: [...new Set([...changed, ...foreign(tree), ...foreign(others)])] };
  }

  /**
   * Whether what is on disk at `path` is the restore's to replace: the commit's own version, or what the plan wrote
   * there, the parent's. A file or symlink matches byte for byte as git checks it out (`cat-file --filters`) and with
   * its executable bit (not on Windows), at exactly root/path (no symlinked directory on the way). Where the restore
   * checks out the commit's file or removes the path, a directory matches the parent's tree (what is in it is checked by
   * `ls-files --others`), and a submodule's directory only while it is empty or absent: the checkout of a file replaces
   * it, and `clean` would empty it. A directory where the commit has a tree is written into, and where it has a
   * submodule only its pointer is checked out (`--no-recurse-submodules`); a file there is checked against the parent. Null when git could not tell.
   */
  private async ownAt(target: Repository, own: Restore['own'], path: string, fileMode: boolean): Promise<boolean | null> {
    const git = this.repositories.git;
    const entryAt = async (rev: string | null): Promise<{ mode: string; oid: string } | null | undefined> => {
      if (rev === null) return null;
      const listed = await git.textOrNull(['ls-tree', '-z', '--end-of-options', rev, '--', path], { cwd: target.root });
      if (listed === null) return undefined;
      const [mode = '', , oid = ''] = (listed.split('\t')[0] ?? '').split(' ');
      return listed === '' ? null : { mode, oid };
    };
    const file = join(target.root, path);
    let stat: Stats | undefined;
    try {
      stat = lstatSync(file);
      if (realpathSync(dirname(file)) !== join(realpathSync(target.root), dirname(path))) return false;
    } catch {
      stat = undefined;
    }
    const empty = () => stat === undefined || (stat.isDirectory() && readdirSync(file).length === 0);
    const sameBlob = async (rev: string, entry: { mode: string; oid: string }): Promise<boolean | null> => {
      const blob: Buffer[] = [];
      const link = entry.mode === '120000';
      const read = await git.run(link ? ['cat-file', 'blob', entry.oid] : ['cat-file', '--filters', '--end-of-options', `${rev}:${path}`], { cwd: target.root, onStdoutBytes: (chunk) => blob.push(chunk) });
      if (read.exitCode !== 0) return null;
      if (link) return stat?.isSymbolicLink() === true && readlinkSync(file, { encoding: 'buffer' }).equals(Buffer.concat(blob));
      // MODE: a file whose executable bit the user changed is not the commit's.
      return stat?.isFile() === true && (!fileMode || ((stat.mode & 0o100) !== 0) === (entry.mode === '100755')) && readFileSync(file).equals(Buffer.concat(blob));
    };
    const ours = await entryAt(own.commit);
    if (ours === undefined) return null;
    // A file where the commit has a tree or a submodule is the parent's file the plan wrote, or the user's.
    const dir = ours?.mode === '040000' || ours?.mode === '160000';
    if (dir ? stat === undefined || stat.isDirectory() : ours === null ? stat === undefined : await sameBlob(own.commit, ours)) return true;
    const parent = await entryAt(own.parent);
    if (parent === undefined) return null;
    if (parent === null) return stat === undefined;
    if (parent.mode === '040000') return stat === undefined || stat.isDirectory();
    if (parent.mode === '160000') return empty();
    return sameBlob(own.parent as string, parent);
  }

  /**
   * REQ-RWR-060: the one predicate, consulted rather than reimplemented.
   *
   * `dirty` is read here because the guard is pure and cannot ask git
   * anything — which is what makes the rule testable without a repository.
   */
  /**
   * True, or `'pushed'` when the commit is on the upstream and the user went on after the pushed warning (Modify and Drop
   * only); false when refused or cancelled. `oldest`: a range's oldest commit, which is on the upstream before its
   * newest is.
   */
  private async guardAllows(
    action: keyof typeof REWRITE_ACTIONS,
    target: Repository,
    hash: string,
    started: Started,
    oldest = hash,
    /** Asked again after Stash and Continue made its entry: it is not offered a second time. */
    stashed = false,
  ): Promise<boolean | 'pushed'> {
    const context = await this.guardContext(action, target, hash, oldest);
    // Every refusal a clean tree would not clear comes before the dirty-tree offer, so nothing is
    // stashed and popped again only to be refused (a commit off the branch, a merge above it).
    if (this.refusedClean(action, context)) return false;
    const dirt = await this.dirty(target, 'viaRebase' in REWRITE_ACTIONS[action]);
    const verdict = mayRewrite(REWRITE_ACTIONS[action], { ...context, dirty: dirt.dirty });
    if (verdict.allowed && verdict.pushed && (action === 'modify' || action === 'drop')) {
      // Asked before anything runs; for Drop it is the confirmation (REQ-RWR-004).
      const later = Number(await this.text(target, ['rev-list', '--count', '--end-of-options', `${hash}..HEAD`]));
      const go = action === 'modify' ? vscode.l10n.t('Modify Anyway') : vscode.l10n.t('Drop Anyway');
      const warning = pushedWarning(action, abbreviate(oldest), target.state.upstream ?? '@{upstream}', Number.isInteger(later) ? later : 0);
      const picked = await this.ask(target, started, { message: localise(warning.text), detail: localise(warning.detail), buttons: [go] });
      if (picked !== go) return false;
      const tracking = await this.text(target, ['rev-parse', '--verify', '--end-of-options', '@{upstream}']);
      if (tracking !== null && target.state.branch !== null) await this.marks?.rewritingPushed(target.root, target.state.branch, tracking);
      return 'pushed';
    }
    if (verdict.allowed) return true;

    // REQ-RWR-062: the dirty tree is the one refusal we can offer to clear, and the
    // requirement is explicit that we offer rather than fail halfway.
    // A staged submodule pointer or a typechange is refused, not stashed: the rebase
    // would start and stop at its first pick, and a stash makes no entry for it.
    if (verdict.remedy === 'stash' && dirt.pointers.length > 0) {
      void safeWindow.showWarningMessage(localise(submodulePointerStaged(REWRITE_ACTIONS[action].title.replace(/…$/, ''), dirt.pointers)));
      return false;
    }
    // Offered once per action, and never while an entry is already set aside, which a
    // second one would replace and so never put back.
    if (verdict.remedy === 'stash' && !stashed && this.setAside === undefined) {
      const picked = await this.ask(target, started, { message: localise(verdict.reason), buttons: ['Stash and Continue'] });
      if (picked === 'Stash and Continue') {
        // Named, and remembered by its commit so the action's end puts it back.
        const operation = REWRITE_ACTIONS[action].title.replace(/…$/, '');
        const first = guard(started.same);
        const { pushed, ref } = await stashAll(this.repositories.git, target, `GongJuBao: set aside before ${operation}`, undefined, undefined, first);
        if (first.signal.aborted) return false;
        await this.repositories.rescan();
        if (ref) this.setAside = { root: target.root, sha: ref, operation, branch: target.state.branch };
        // A push that exits 0 can make no entry (only a submodule's own changes are dirty): the tree is as dirty
        // as before, and asking again would ask for ever.
        if (pushed.exitCode === 0 && !ref) {
          void safeWindow.showWarningMessage(vscode.l10n.t('Stash and Continue set nothing aside: git made no stash entry, as for changes inside a submodule. {0} was not started.', operation));
          return false;
        }
        // Asked again on the clean tree: the rules after the dirty one (the pushed warning) still apply.
        if (pushed.exitCode === 0) return this.guardAllows(action, target, hash, started, oldest, true);
        if (!pushed.cancelled) void safeWindow.showWarningMessage(vscode.l10n.t('{0} stopped: {1}.', 'Stashing', gitReason(pushed)));
        return false;
      }
      return false;
    }
    void safeWindow.showWarningMessage(localise(verdict.reason));
    return false;
  }

  /** What `mayRewrite` is asked about `hash`, but the dirty tree (`dirty`). */
  private async guardContext(action: keyof typeof REWRITE_ACTIONS, target: Repository, hash: string, oldest: string) {
    const parents = await this.parentCount(target, hash);
    return {
      abbreviated: abbreviate(hash),
      branch: target.state.branch,
      parents: parents ?? 1,
      onCurrentBranch: await onCurrentBranch(this.repositories.git, target, hash),
      pushed: await this.isPushed(target, oldest),
      protectedPatterns: protectedBranchPatterns(folderScope(target)),
      operation: target.state.operation,
      // An interactive rebase starts at the commit's parent, so the commit itself counts.
      mergesAbove: (await this.mergeCount(target, hash)) + (action === 'interactiveRebase' && (parents ?? 1) > 1 ? 1 : 0),
    };
  }

  /** The guard's refusal on a clean tree, said; true when there is one. */
  private refusedClean(action: keyof typeof REWRITE_ACTIONS, context: Omit<Parameters<typeof mayRewrite>[1], 'dirty'>): boolean {
    const verdict = mayRewrite(REWRITE_ACTIONS[action], { ...context, dirty: false });
    if (verdict.allowed) return false;
    void safeWindow.showWarningMessage(localise(verdict.reason));
    return true;
  }

  /** Merge commits between `hash` and HEAD; unreadable counts as one, which refuses. */
  private async mergeCount(target: Repository, hash: string): Promise<number> {
    const counted = await this.text(target, ['rev-list', '--count', '--merges', 'HEAD', '--not', '--end-of-options', hash]);
    return counted === null ? 1 : Number(counted);
  }

  /**
   * Whether tracked files have changes, from a status read now. The cached state is as old
   * as the last refresh and lists ignored files, which made a clean tree read as dirty.
   * Untracked files do not count: no plan here deletes one, and a checkout they are in the way of
   * is refused by git.
   */
  private async dirty(target: Repository, viaRebase: boolean): Promise<{ dirty: boolean; pointers: string[] }> {
    // A rebase's own clean-tree check leaves submodules out, and so does this for it, but for a staged pointer, a
    // typechange and `submodule.recurse` (`rebaseDirt`).
    if (viaRebase) return readRebaseDirt(this.repositories.git, target.root);
    const status = await this.repositories.git.textOrNull(trackedStatusArgs(), { cwd: target.root });
    return { dirty: status === null || status.length > 0, pointers: [] };
  }

  /**
   * Move the checked-out `ref` (or detached `HEAD`) from `from` back to `to`, after a
   * confirmation that names the commits leaving it, keeping uncommitted changes. Refused, said,
   * if HEAD is no longer on `ref`, or `ref` is no longer at `from`.
   */
  private async restoreCheckedOut(target: Repository, ref: string, from: string | null, to: string, what: string, page: Asking | undefined): Promise<boolean> {
    const started = await this.started(target, what, page);
    const now = await this.text(target, ['symbolic-ref', '-q', 'HEAD']);
    if ((now ?? 'HEAD') !== ref) {
      void safeWindow.showWarningMessage(localise(restoreElsewhere(ref, now)));
      return false;
    }
    const current = await this.repositories.git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', ref], { cwd: target.root }).then((out) => out?.trim() || null);
    if (current !== from) {
      void safeWindow.showWarningMessage(localise(restoreRefused(ref, from ?? to, current ?? '')));
      return false;
    }
    // A ref that is gone (an undone root commit) is recreated from the empty tree.
    let gone: { emptyTree: string; zero: string } | undefined;
    if (from === null) {
      // The empty tree's id in this repository's hash (`hash-object` writes nothing without -w).
      const emptyTree = (await this.repositories.git.textOrNull(['hash-object', '-t', 'tree', '--stdin'], { cwd: target.root, stdin: '' }))?.trim();
      if (!emptyTree) return false;
      gone = { emptyTree, zero: zeroOid(target.formats.object) };
    }
    const base = from ?? (gone as { emptyTree: string }).emptyTree;
    const dropped = from === null ? [] : commitLines((await this.text(target, droppedByRestoreArgs(from, to))) ?? '');
    const [title, ...rest] = localise(restoreConfirmation(ref, to, dropped)).split(/(?<=\?) /);
    const confirmed = await this.ask(target, started, {
      message: [title, ...rest].join(' '), page: { title: title!, text: rest.join(' ') },
      list: [...dropped.slice(0, RESTORE_LISTED), ...(dropped.length > RESTORE_LISTED ? ['…'] : [])], buttons: [what],
    });
    if (confirmed !== what) return false;
    const move = moveCheckedOut(ref, base, to, gone);
    const check = guard(started.same);
    const swapped = await this.attempt(target, move.steps[0] as string[], what, { check });
    if (swapped !== 'done') {
      if (swapped === 'notStarted') return false;
      // Name where the ref is now, and only call it moved if it did (a lock
      // refuses the swap too, and git's own reason has just been shown).
      const now = (await this.repositories.git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', ref], { cwd: target.root }))?.trim() || null;
      if (now !== from) void safeWindow.showWarningMessage(localise(restoreRefused(ref, from ?? to, now ?? '')));
      return false;
    }
    // Every file already holding `to`'s content (an Undo Commit leaves
    // the commit's own files there, untracked or modified) is staged first, so the merge takes it as
    // its own. Each adopted path's previous index entry is recorded, and if anything after the swap
    // fails, those entries go back (`update-index --index-info`, under git's own index.lock, so
    // another program's staging is kept) and the swap is undone. Nothing is deleted.
    const previous: string[] = [];
    let merged = false;
    try {
      await this.adoptOwn(target, base, to, previous);
      merged = await this.run(target, move.steps[1] as string[], what);
    } catch (error) {
      this.output.warn(`Restore failed before the merge: ${String(error)}`);
    }
    if (!merged) {
      const back = previous.length === 0 ? { exitCode: 0, stderr: '' }
        : await this.repositories.git.run(['update-index', '-z', '--index-info'], { cwd: target.root, intent: 'mutate', stdin: previous.join('') });
      const undone = await this.repositories.git.run(move.undo, { cwd: target.root, intent: 'mutate' });
      await this.repositories.rescan();
      const name = ref.replace(/^refs\/heads\//, '');
      // Say which part failed. With the ref back and only the index entries left, the
      // files the adoption staged are named, since that is all that differs from before.
      const staged = previous.map((entry) => entry.slice(entry.indexOf('\t') + 1).replace(/\0$/, ''));
      const shown = staged.slice(0, 5).join(', ') + (staged.length > 5 ? vscode.l10n.t(' and {0} more', staged.length - 5) : '');
      void safeWindow.showWarningMessage(undone.exitCode !== 0
        ? vscode.l10n.t('{0} stopped, and could not put {1} back either ({2}). Check {1} and the staged files before going on.', what, name, lastLine(undone.stderr))
        : back.exitCode !== 0
          ? vscode.l10n.t('{0} stopped. {1} is back where it was, but the index could not be put back ({2}): {3} stayed staged as the restored commit has them. Unstage them to return to where you were; your files are unchanged.', what, name, lastLine(back.stderr), shown)
          : vscode.l10n.t('{0} stopped. {1}, the index and your files are as they were.', what, name));
      return false;
    }
    return true;
  }

  /**
   * Stage each path `from`→`to` changes whose file is exactly
   * `to`'s content as git would check it out (`cat-file --filters`, byte for byte, so a lossy clean
   * filter cannot make local edits look equal), is a regular file at exactly root/path (no
   * symlinked directory on the way), and is untracked or still staged as `from` has it.
   */
  private async adoptOwn(target: Repository, from: string, to: string, previous: string[]): Promise<void> {
    const git = this.repositories.git;
    const changed = await git.textOrNull(['diff', '--name-only', '-z', '--no-renames', '--end-of-options', from, to, '--'], { cwd: target.root });
    const root = realpathSync(target.root);
    for (const path of (changed ?? '').split('\0').filter(Boolean)) {
      const file = join(target.root, path);
      try {
        if (!lstatSync(file).isFile() || realpathSync(file) !== join(root, path)) continue;
      } catch {
        continue;
      }
      const wanted: Buffer[] = [];
      const shown = await git.run(['cat-file', '--filters', '--end-of-options', `${to}:${path}`], { cwd: target.root, onStdoutBytes: (chunk) => wanted.push(chunk) });
      if (shown.exitCode !== 0 || !Buffer.concat(wanted).equals(readFileSync(file))) continue;
      const entry = (await git.textOrNull(['ls-files', '-s', '-z', '--', path], { cwd: target.root })) ?? '';
      const staged = entry.split(' ')[1] ?? '';
      const before = (await git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', `${from}:${path}`], { cwd: target.root }))?.trim() ?? '';
      if (staged !== before) continue;
      // What `update-index --index-info` needs to put it back: the entry as it was, or mode 0 to
      // remove one that was untracked.
      previous.push(entry !== '' ? entry : `0 ${zeroOid(target.formats.object)}\t${path}\0`);
      const added = await git.run(['update-index', '--add', '--', path], { cwd: target.root, intent: 'mutate' });
      if (added.exitCode !== 0) throw new Error(`update-index ${path}: ${lastLine(added.stderr)}`);
    }
  }

  /** REQ-RWR-063: where every branch was, before anything moved. */
  private async recordRecoveryPoint(target: Repository, action: string): Promise<RecoveryPoint | null> {
    const head = await this.text(target, ['symbolic-ref', '-q', 'HEAD']);
    const listed = await this.text(target, snapshotArgs());
    if (listed === null) return null;
    return { action, takenAt: Date.now(), refs: parseSnapshot(listed, head) };
  }

  /** REQ-RWR-063: the completion notification carries Restore, for this session. */
  private async announce(
    target: Repository,
    point: RecoveryPoint | null,
    // A `MessageArg`, not a `Message`: the operations that announce here are converted one
    // file at a time, and the ones still returning a plain string pass it through
    // untranslated until their turn comes.
    what: MessageArg,
    /** A kept ref to delete once every ref is restored (`delete <ref> <oid>`: only if unchanged). */
    kept?: KeptRef,
    /** A pushed commit was rewritten; the notification says so and offers Force Push…, never runs it. */
    forcePush = false,
    page?: Asking,
  ): Promise<void> {
    if (forcePush) {
      const branch = target.state.branch ?? 'HEAD';
      what = phrase('{0} {1}', what, phrase('{0} and {1} have diverged; publish with a force push.', branch, target.state.upstream ?? '@{upstream}'));
    }
    const offerForce = forcePush ? [vscode.l10n.t('Force Push…')] : [];
    const forced = (action: string | undefined) => {
      if (forcePush && action === offerForce[0]) void vscode.commands.executeCommand('gongjubao.forcePush', { root: target.root }, page);
    };
    if (point === null) {
      void safeWindow.showInformationMessage(localise(phrase('{0}', what)), ...offerForce).then(forced);
      return;
    }
    const listed = await this.text(target, snapshotArgs());
    const left = listed === null ? [] : parseSnapshot(listed, null);
    const moved = listed === null ? [] : movedRefs(point.refs, left);
    // Where the operation left each ref, so a commit made since stops the Restore.
    const leftAt = new Map(left.map((entry) => [entry.ref, entry.sha]));
    if (moved.length === 0) {
      void safeWindow.showInformationMessage(localise(phrase('{0}', what)), ...offerForce).then(forced);
      return;
    }

    void safeWindow.showInformationMessage(
      localise(phrase('{0} {1}', what, restoreOffer(point, moved))), ...offerForce, RESTORE_ACTION,
    ).then(async (action) => {
      forced(action);
      if (action !== RESTORE_ACTION) return;
      for (const snapshot of moved) {
        const after = leftAt.get(snapshot.ref) ?? null;
        // The checked-out branch goes through the confirmation and the keep-changes move,
        // also when the operation deleted it, and then only if it is still absent.
        if (snapshot.checkedOut) {
          if (!(await this.restoreCheckedOut(target, snapshot.ref, after, snapshot.sha, RESTORE_ACTION, page))) return;
          continue;
        }
        // Another ref: a compare-and-swap against where the operation left it (all zeros: absent).
        const expected = after ?? zeroOid(target.formats.object);
        if (!(await this.run(target, restoreArgsFor(snapshot, expected)[0] as string[], RESTORE_ACTION))) {
          const now = (await this.repositories.git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', snapshot.ref], { cwd: target.root }))?.trim() ?? '';
          // Moved, or refused for another reason (a lock) that git has just given.
          if (now !== (after ?? '')) void safeWindow.showWarningMessage(localise(restoreRefused(snapshot.ref, after ?? snapshot.sha, now)));
          return;
        }
      }
      // Letting its own kept ref go, as `sweepKeptRefs` does (reviewfix 3).
      if (kept) await this.repositories.git.run([...DROP_ARGS], { cwd: target.root, intent: 'mutate', stdin: dropStdin([kept]), review: EXEMPT.backupRefs });
    });
  }

  /** `base`, or `base-2`, `base-3`… : the first name no branch of `target` has yet. */
  private async freeBranchName(target: Repository, base: string): Promise<string> {
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      const taken = await this.repositories.git.run(['show-ref', '--verify', '--quiet', '--end-of-options', `refs/heads/${name}`], { cwd: target.root });
      if (taken.exitCode !== 0) return name;
    }
  }

  /** The sides of `hash`'s own change, as Show Commit's: its first parent, or the empty tree for a root. */
  private async changeOf(target: Repository, hash: string): Promise<{ left: string; right: string }> {
    const line = await this.text(target, ['rev-list', '-1', '--parents', '--end-of-options', hash]);
    return commitDiffRevisions(hash, (line ?? '').trim().split(/\s+/).slice(1), target.formats.object);
  }

  private async parentCount(target: Repository, hash: string): Promise<number | null> {
    const line = await this.text(target, ['rev-list', '-1', '--parents', '--end-of-options', hash]);
    if (line === null) return null;
    return Math.max(0, line.trim().split(/\s+/).length - 1);
  }

  /** Is this specific commit already on the upstream? */
  private async isPushed(target: Repository, hash: string): Promise<boolean> {
    if (target.state.upstream === null) return false;
    const result = await this.repositories.git.run(
      ['merge-base', '--is-ancestor', '--end-of-options', hash, '@{upstream}'],
      { cwd: target.root },
    );
    return result.exitCode === 0;
  }

  /**
   * Read a command's output, or `null` when it failed.
   *
   * Distinguishing the two matters: `.text()` returns `''` on a non-zero exit, and a caller
   * that took the empty string for an answer would read "no parents" or "HEAD is nothing"
   * out of a command that never ran.
   */
  private async text(target: Repository, args: string[]): Promise<string | null> {
    let out = '';
    const result = await this.repositories.git.run(args, {
      cwd: target.root,
      onStdout: (chunk) => (out += chunk),
    });
    if (result.exitCode !== 0) {
      this.output.warn(`${args[0]} failed in ${target.root}: ${lastLine(result.stderr)}`);
      return null;
    }
    return out.trim();
  }

  private async run(...args: Parameters<RewriteOperations['attempt']>): Promise<boolean> {
    return (await this.attempt(...args)) === 'done';
  }

  /** Runs one command. `notStarted`: a Cancel or its check came before git, so there is nothing of it to undo. */
  private async attempt(
    target: Repository,
    args: string[],
    what: string,
    options: { stdin?: string; env?: Record<string, string>; review?: ReviewOption; quietOnConflict?: boolean; check?: ReturnType<typeof guard> } = {},
  ): Promise<'done' | 'failed' | 'notStarted'> {
    const { quietOnConflict, check, ...gitOptions } = options;
    const result = await gitProgress(
      { title: what, cancellable: true },
      async (progress, token) =>
        this.repositories.git.run(args, {
          cwd: target.root,
          intent: 'mutate',
          signal: check ? AbortSignal.any([abortOn(token), check.signal]) : abortOn(token),
          ...(check ? { onStart: check.onStart } : {}),
          onStderr: progressLines((line) => progress.report({ message: line })),
          ...gitOptions,
        }),
    );
    await this.repositories.rescan();
    if (result.exitCode === 0) return 'done';
    if (result.notStarted) return 'notStarted';
    if (result.cancelled) return 'failed';
    // A replay stopped on conflicts is the header's to say.
    if (quietOnConflict && conflictedEntries((this.repositories.atRoot(target.root) ?? target).state.status).length > 0) return 'failed';

    void safeWindow.showWarningMessage(vscode.l10n.t('{0} stopped: {1}.', what, gitReason(result)), 'Show Git Console')
      .then((picked) => {
        if (picked) void vscode.commands.executeCommand('gongjubao.showConsole');
      });
    return 'failed';
  }
}

const DETACHED_PARTIAL =
  'Rewriting a commit replays the commits after it onto a branch, and HEAD is detached. Check out a branch first.';

const abbreviate = (hash: string) => (isFullOid(hash) ? hash.slice(0, 8) : hash);
