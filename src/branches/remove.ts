import * as vscode from 'vscode';
import {
  restoreArgs, trackedBranchOf,
  deleteNotification, unmergedConfirmation, deleteManyConfirmation, deleteManyNotification,
  cleanupListArgs, mergedProbeArgs, cleanupCandidates, cleanupDetail,
  holdersArgs, holdersOf, lostCommitsArgs, deleteRefArgs, localConfigArgs, branchConfigOf, removeBranchSectionArgs, restoreConfigArgs, heldBranches,
  symbolicHeadsArgs, symbolicHeads, symbolicTargetArgs, aliasesOf, deleteSymbolicArgs, restoreSymbolicArgs, restorableName,
  type WorktreeState,
  reflogArgs, parseReflog, recoveryPoints, describeReflogEntry,
} from '../core/branches/remove';
import { deleteRemoteBranchArgs, remoteBranchMoved, remoteHeadArgs, remoteDefaultRefusal } from '../core/branches/manage';
import { localise } from '../l10n';
import { forceRefusal, parseOutgoing } from '../core/sync/push';
import { resolveRef } from '../git/operations';
import { failed, gitReason } from '../core/git/delimited';
import { nodeFileSystem } from '../repository/filesystem';
import type { Repository, RepositoryManager } from '../repository/manager';
import { resolveRepository } from '../git/operations';
import { safeWindow } from '../notify/messages';
import type { Asking } from '../core/question';
import { askEither, changedMeanwhile, titled } from '../notify/question';
import { remotesNow, runUnchanged, unchanged } from '../commit/files-now';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** What deleting a branch costs, read before the question. */
interface Facts {
  sha: string;
  upstream: { remote: string; branch: string } | null;
  tracking: string;
  /** Full hashes: compared with a second read just before the delete. */
  lost: { hash: string; subject: string }[];
  unmerged: boolean;
  /** The branch it points to, when it is a symbolic ref; deleting it then removes only the ref. */
  symbolic?: string;
  /** The symbolic branches pointing to it, left dangling by its delete. */
  aliases: string[];
}

/** A commit as the questions show it. */
const VIEW_COMMITS = 'View Commits';

/** REQ-BRN-030's View Commits: every lost commit in an editor, because ten in a dialog is a sample and this is the decision. */
async function viewCommits(commits: readonly { hash: string; subject: string }[]): Promise<void> {
  const document = await vscode.workspace.openTextDocument({
    content: commits.map(shortened).map((commit) => `${commit.hash}  ${commit.subject}`).join('\n'),
    language: 'plaintext',
  });
  await vscode.window.showTextDocument(document, { preview: true });
}

const shortened = (commit: { hash: string; subject: string }) => ({ hash: commit.hash.slice(0, 7), subject: commit.subject });

/**
 * The branches a worktree of this repository holds, from the files git reads for its own refusal: each git
 * directory's `HEAD`, `rebase-merge/head-name`, `rebase-apply/head-name` and `BISECT_START`. Read at each delete.
 */
async function heldBy(target: Repository): Promise<Map<string, string>> {
  const read = (path: string) => nodeFileSystem.readFile(path) ?? '';
  const records = join(target.commonDir, 'worktrees');
  const directories = [target.commonDir, ...(await readdir(records).catch(() => [] as string[])).map((id) => join(records, id))];
  const states: WorktreeState[] = await Promise.all(directories.map(async (directory) => ({
    // A linked worktree's `gitdir` names its `.git` file; the main worktree is the common directory's parent.
    path: dirname(directory === target.commonDir ? directory : (read(join(directory, 'gitdir'))).trim()),
    head: read(join(directory, 'HEAD')),
    rebasing: (read(join(directory, 'rebase-merge', 'head-name'))) || (read(join(directory, 'rebase-apply', 'head-name'))),
    bisecting: read(join(directory, 'BISECT_START')),
    updating: read(join(directory, 'rebase-merge', 'update-refs')),
  })));
  return heldBranches(states);
}

/**
 * Deleting a branch, undoing that, and finding what was lost (REQ-BRN-030…032).
 *
 * Nothing here is unrecoverable and the user is told how. The reflog view exists because
 * it is the most valuable recovery tool git has and the reference implementation does not expose it at all —
 * REQ-BRN-032 is a deliberate improvement on the reference implementation, not a copy.
 */
export class BranchRemover {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  /**
   * REQ-BRN-030 and REQ-BRN-031: delete, having said what it costs and how to undo it.
   *
   * Four jobs: read what the branch is worth, ask if that is more than nothing, delete, then offer the way back.
   * The delete is `removeBranch`'s, shared with several branches: it deletes only the commit the user was shown.
   */
  async delete(branch: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;

    const fact = await this.factsFor(target, branch);
    if (!fact) return;
    // Symbolic branches pointing to it would dangle: the several-branch question names them.
    if (fact.aliases.length > 0) return this.deleteListed(target, [branch], page);
    if (fact.unmerged && !(await this.confirmUnmerged(target, branch, fact.lost, page))) return;

    const saved = await this.removeBranch(target, branch, fact);
    await this.repositories.rescan();
    if (!saved) return;
    await this.offerUndo(target, { branch, sha: fact.sha, upstream: fact.symbolic ? null : fact.upstream, unmerged: fact.unmerged,
      ...(fact.symbolic ? { symbolic: fact.symbolic } : {}) }, fact.tracking, saved, page);
  }

  /**
   * Several branches, one question listing them all with the unmerged ones marked, and
   * one Restore for the lot. One branch is `delete`'s own path. REQ-BRN-031's Delete Tracked Branch is not offered
   * here: Delete on Remote on the selected remote rows is that, with its own single question.
   */
  async deleteMany(branches: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    if (branches.length === 1) return this.delete(branches[0]!, repository, page);
    const target = await resolveRepository(this.repositories, repository);
    if (!target || branches.length === 0) return;
    return this.deleteListed(target, branches, page);
  }

  /**
   * REQ-BRN-052: Delete Merged and Gone Branches. A pick of the local branches whose upstream is gone
   * or that are merged into the current branch, the safe merged ones ticked already; then one question for
   * what was picked, even for one branch, and one Restore for the lot.
   */
  async cleanUp(repository?: Repository, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;
    const { git } = this.repositories;
    const current = target.state.branch ?? null;
    const into = current ?? 'HEAD';
    // `run`, not `text`: a failed read must not look like "nothing to clean up" (`text` gives '' for both).
    const out = { listing: '', merged: '' };
    const listing = await git.run(cleanupListArgs(), { cwd: target.root, onStdout: (chunk) => (out.listing += chunk) });
    const merged = await git.run(mergedProbeArgs(current), { cwd: target.root, onStdout: (chunk) => (out.merged += chunk) });
    if (failed(listing) || failed(merged)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not list the branches: {0}.', gitReason(failed(listing) ? listing : merged)));
      return;
    }
    const defaultName = (await git.text(['config', '--get', 'init.defaultBranch'], { cwd: target.root })).trim();
    const candidates = cleanupCandidates(out.listing, out.merged, { detached: current === null, ...(defaultName ? { defaultName } : {}) });
    if (candidates.length === 0) {
      void safeWindow.showInformationMessage(current === null
        ? vscode.l10n.t('No local branch is merged into the detached HEAD or has a gone upstream.')
        : vscode.l10n.t('No local branch is merged into {0} or has a gone upstream.', into));
      return;
    }
    const picked = await vscode.window.showQuickPick(
      candidates.map((candidate) => ({
        label: candidate.branch,
        description: candidate.sha.slice(0, 8),
        detail: localise(cleanupDetail(candidate, current)),
        picked: candidate.picked,
        candidate,
      })),
      {
        canPickMany: true,
        title: vscode.l10n.t('Delete Merged and Gone Branches — {0}', target.identity.label),
        placeHolder: vscode.l10n.t('Select the branches to delete. You confirm the list next.'),
      },
    );
    if (!picked || picked.length === 0) return;
    return this.deleteListed(target, picked.map((item) => item.candidate.branch), page);
  }

  /** The several-branch question, the deletes and the one Restore for the lot. */
  private async deleteListed(target: Repository, branches: readonly string[], page: Asking | undefined): Promise<void> {
    const facts: (Facts & { branch: string })[] = [];
    for (const branch of branches) {
      const fact = await this.factsFor(target, branch);
      if (!fact) return;
      facts.push({ branch, ...fact });
    }
    const question = deleteManyConfirmation(facts.map((fact) => ({ ...fact, lost: fact.lost.map(shortened) })));
    const lost = facts.filter((fact) => fact.unmerged);
    // REQ-BRN-030's View Commits on every path that loses a commit.
    const detail = question.detail.map(localise);
    const answer = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      message: localise(question.message), detail: detail.join('\n'),
      page: { title: localise(question.title), text: question.text === null ? '' : localise(question.text), list: detail.filter((line) => line !== '') },
      buttons: [...(lost.length > 0 ? [VIEW_COMMITS] : []), question.action], primary: question.action,
    });
    if (answer === VIEW_COMMITS) {
      await viewCommits(lost.length === 1 ? lost[0]!.lost
        : lost.flatMap((fact) => fact.lost.map((commit) => ({ hash: commit.hash, subject: `${fact.branch}: ${commit.subject}` }))));
      return;
    }
    if (answer !== question.action) return;

    const deleted: { branch: string; sha: string; saved: [string, string][]; symbolic?: string }[] = [];
    for (const fact of facts) {
      const saved = await this.removeBranch(target, fact.branch, fact);
      if (saved) deleted.push({ branch: fact.branch, sha: fact.sha, saved, ...(fact.symbolic ? { symbolic: fact.symbolic } : {}) });
    }
    await this.repositories.rescan();
    if (deleted.length === 0) return;

    // One branch: the single delete's message and its Restore.
    const only = deleted.length === 1 ? deleted[0]! : undefined;
    const notification = only
      ? deleteNotification({ branch: only.branch, sha: only.sha, upstream: null, unmerged: false, ...(only.symbolic ? { symbolic: only.symbolic } : {}) })
      : deleteManyNotification(deleted);
    const [restore] = notification.actions;
    if (await safeWindow.showInformationMessage(localise(notification.message), ...notification.actions) !== restore) return;
    for (const { branch, sha, saved, symbolic } of deleted) await this.restoreBranch(target, branch, sha, saved, symbolic);
    await this.repositories.rescan();
  }

  /**
   * What deleting this branch would cost: its SHA, its upstream, and the commits that become unreachable (no other
   * branch, tag or remote-tracking branch has them). Null, with the reason said, when any of it cannot be read: this
   * gates a destructive action, and a failed read must not look like "nothing lost".
   */
  private async factsFor(target: Repository, branch: string): Promise<Facts | null> {
    const git = this.repositories.git;
    // The branch's own ref: `rev-parse <name>` takes a tag of the same name first.
    const sha = await resolveRef(git, target.root, `refs/heads/${branch}`);
    const heads = await this.symbolicHeads(target);
    if (!heads) return null;
    const symbolic = await this.symbolicTarget(target, branch);
    // A symbolic branch whose target is gone has no commit, and is still deleted as a ref.
    if (sha === '' && !symbolic) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not read the branch {0}.', branch));
      return null;
    }
    // The third field, the remote-tracking ref, is for the default-branch check after the delete.
    const line = await this.upstreamLine(target, branch);
    // A symbolic branch keeps no commit of its own; deleting it removes only the ref.
    const lost = symbolic ? [] : await this.lostCommits(target, branch, sha);
    if (!lost) return null;
    return { sha, upstream: trackedBranchOf(line), tracking: line.trim().split('\t')[2] ?? '', lost, unmerged: lost.length > 0,
      aliases: symbolic ? [] : aliasesOf(heads, branch), ...(symbolic ? { symbolic } : {}) };
  }

  /** The remote, the branch there and the remote-tracking ref of `branch`'s upstream, with tabs between them. */
  private upstreamLine(target: Repository, branch: string): Promise<string> {
    return this.repositories.git.text(
      ['for-each-ref', '--format=%(upstream:remotename)%09%(upstream:remoteref)%09%(upstream)', '--end-of-options', `refs/heads/${branch}`],
      { cwd: target.root },
    );
  }

  /** Where `branch` points when it is a symbolic ref, its target gone or not; undefined when it is not one. */
  private async symbolicTarget(target: Repository, branch: string): Promise<string | undefined> {
    let out = '';
    const result = await this.repositories.git.run(symbolicTargetArgs(branch), { cwd: target.root, probe: true, onStdout: (chunk) => (out += chunk) });
    const ref = out.trim();
    return result.exitCode === 0 && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;
  }

  /** The symbolic local branches and where they point; null, said, when git failed. */
  private async symbolicHeads(target: Repository): Promise<Map<string, string> | null> {
    let out = '';
    const result = await this.repositories.git.run(symbolicHeadsArgs(), { cwd: target.root, onStdout: (chunk) => (out += chunk) });
    if (failed(result)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not list the branches: {0}.', gitReason(result)));
      return null;
    }
    return symbolicHeads(out);
  }

  /** `lostCommitsArgs`' commits, full hashes; null, said, when git failed. */
  private async lostCommits(target: Repository, branch: string, sha: string): Promise<{ hash: string; subject: string }[] | null> {
    const { git } = this.repositories;
    let refs = '';
    const listed = await git.run(holdersArgs(), { cwd: target.root, onStdout: (chunk) => (refs += chunk) });
    if (failed(listed)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not check which commits deleting {0} loses: {1}.', branch, gitReason(listed)));
      return null;
    }
    let out = '';
    const result = await git.run(lostCommitsArgs(sha), { cwd: target.root, stdin: holdersOf(refs, branch), onStdout: (chunk) => (out += chunk) });
    if (failed(result)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not check which commits deleting {0} loses: {1}.', branch, gitReason(result)));
      return null;
    }
    return parseOutgoing(out.split('\0'));
  }

  /**
   * Delete the branch the user was shown, or nothing. Refused, and said,
   * when a worktree holds it (checked out, being rebased or bisected: git's own refusals), when it moved since it
   * was read, or when it would now lose a commit the question did not name. The delete compares and swaps
   * (`update-ref -d <ref> <sha>`); its `branch.<name>.*` configuration is kept for Restore and then removed, as
   * `git branch -d` removes it. Returns the kept configuration, or null when nothing was deleted.
   */
  private async removeBranch(target: Repository, branch: string, fact: Facts): Promise<[string, string][] | null> {
    const { git } = this.repositories;
    const refuse = (text: string): null => {
      void safeWindow.showErrorMessage(text);
      return null;
    };
    // A name `git branch` cannot make again would have no Restore.
    if (!restorableName(branch)) {
      return refuse(vscode.l10n.t('{0} was not deleted: git branch cannot create a branch of that name again, so it could not be restored. Delete it with git update-ref -d refs/heads/{0} if you mean to.', branch));
    }
    /** Whether the branch is still what the user was shown; else false, and why is said. */
    const same = async (): Promise<boolean> => {
      const heads = await this.symbolicHeads(target);
      if (!heads) return false;
      // A worktree on a symbolic branch pointing here holds it too: its HEAD would dangle.
      const held = await heldBy(target);
      const holder = [branch, ...aliasesOf(heads, branch)].map((name) => held.get(`refs/heads/${name}`)).find((path) => path !== undefined);
      if (holder !== undefined) {
        refuse(vscode.l10n.t('{0} was not deleted: the worktree at {1} has it checked out, or a rebase or bisect there uses it. Switch that worktree to another branch, or end the rebase or bisect, and then delete again.', branch, holder));
        return false;
      }
      const now = await resolveRef(git, target.root, `refs/heads/${branch}`);
      if (now !== fact.sha) {
        refuse(now === ''
          ? vscode.l10n.t('{0} was not deleted: it is gone already.', branch)
          : vscode.l10n.t('{0} was not deleted: it moved to {1} after the question. Delete it again to see its new commits.', branch, now.slice(0, 7)));
        return false;
      }
      if ((await this.symbolicTarget(target, branch)) !== fact.symbolic || ((await this.upstreamLine(target, branch)).trim().split('\t')[2] ?? '') !== fact.tracking) {
        refuse(vscode.l10n.t('{0} was not deleted: it changed after the question. Delete it again to see what it is now.', branch));
        return false;
      }
      const lost = fact.symbolic ? [] : await this.lostCommits(target, branch, fact.sha);
      if (!lost) return false;
      const named = new Set(fact.lost.map((commit) => commit.hash));
      if (lost.every((commit) => named.has(commit.hash))) return true;
      refuse(vscode.l10n.t('{0} was not deleted: it would now make commits unreachable that you were not shown. Delete it again to see its new commits.', branch));
      return false;
    };
    // Here too: a review page is not opened for a delete that will not run.
    if (!(await same())) return null;
    let config = '';
    const read = await git.run(localConfigArgs(), { cwd: target.root, onStdout: (chunk) => (config += chunk) });
    if (failed(read)) return refuse(vscode.l10n.t('{0} was not deleted: its configuration could not be read: {1}.', branch, gitReason(read)));
    const saved = branchConfigOf(config, branch);

    // A command of ours that was ahead in the queue, or another program while the review page was open, can have changed it since.
    const result = await runUnchanged(git, fact.symbolic ? deleteSymbolicArgs(branch) : deleteRefArgs(branch, fact.sha), { cwd: target.root }, same);
    if (result === null) return null;
    if (result.exitCode !== 0) {
      return result.cancelled ? null : refuse(vscode.l10n.t('Could not delete {0}: {1}.', branch, gitReason(result)));
    }
    if (saved.length > 0) {
      const removed = await git.run(removeBranchSectionArgs(branch), { cwd: target.root, intent: 'mutate' });
      if (failed(removed)) this.output.warn(`Deleted ${branch}; its configuration section stayed: ${gitReason(removed)}`);
    }
    return saved;
  }

  /** REQ-BRN-031: the branch back at its exact commit, and then its saved configuration (upstream, description). */
  private async restoreBranch(target: Repository, branch: string, sha: string, saved: readonly [string, string][], symbolic?: string): Promise<void> {
    const { git } = this.repositories;
    if (symbolic) {
      // `symbolic-ref` overwrites; so only where nothing of that name is now.
      const taken = (await resolveRef(git, target.root, `refs/heads/${branch}`)) !== '' || (await this.symbolicHeads(target))?.has(branch) !== false;
      if (taken) {
        void safeWindow.showErrorMessage(vscode.l10n.t('Could not restore {0}: a branch of that name exists now.', branch));
        return;
      }
    }
    const restored = await git.run(symbolic ? restoreSymbolicArgs(branch, symbolic) : restoreArgs(branch, sha), { cwd: target.root, intent: 'mutate' });
    if (failed(restored)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not restore {0}: {1}.', branch, gitReason(restored)));
      return;
    }
    for (const [key, value] of saved) {
      const written = await git.run(restoreConfigArgs(key, value), { cwd: target.root, intent: 'mutate' });
      if (failed(written)) void safeWindow.showErrorMessage(vscode.l10n.t('Restored {0}, but not its setting {1}: {2}.', branch, key, gitReason(written)));
    }
  }

  /** REQ-BRN-030's confirmation: what would be lost, and the chance to read it in full. */
  private async confirmUnmerged(target: Repository, branch: string, lost: readonly { hash: string; subject: string }[], page: Asking | undefined): Promise<boolean> {
    const commits = lost.map(shortened).map((commit) => `${commit.hash}  ${commit.subject}`);
    const message = localise(unmergedConfirmation(branch, commits.length));
    const picked = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      message, list: commits.slice(0, 10), page: { title: vscode.l10n.t('Delete {0}?', branch), text: message, list: commits },
      buttons: [VIEW_COMMITS, 'Delete Anyway'], primary: 'Delete Anyway',
    });
    if (picked === VIEW_COMMITS) {
      await viewCommits(lost);
      return false;
    }
    return picked === 'Delete Anyway';
  }

  /**
   * REQ-BRN-031: the offer to undo, and the SHA in the message so it survives dismissal.
   *
   * "Delete Tracked Branch" is here rather than in `delete` because it is a *second*,
   * louder action against a different repository — everyone else loses the branch too —
   * and it gets its own confirmation for that reason.
   */
  private async offerUndo(
    target: Repository,
    input: { branch: string; sha: string; upstream: { remote: string; branch: string } | null; unmerged: boolean; symbolic?: string },
    tracking: string,
    saved: readonly [string, string][],
    page: Asking | undefined,
  ): Promise<void> {
    const { branch, sha, upstream } = input;
    const notification = deleteNotification(input);
    const picked = await safeWindow.showInformationMessage(
      localise(notification.message), ...notification.actions);

    if (picked === 'Restore') {
      await this.restoreBranch(target, branch, sha, saved, input.symbolic);
      await this.repositories.rescan();
      return;
    }

    if (picked === 'Delete Tracked Branch' && upstream) {
      const { remote, branch: remoteBranch } = upstream;
      // Delete Branch on Remote's refusal of the remote's
      // default branch (REQ-BRN-033), which this second way to the same push skipped.
      let head = '';
      await this.repositories.git.run(remoteHeadArgs(remote), { cwd: target.root, probe: true, onStdout: (chunk) => (head += chunk) });
      if (tracking !== '' && head.trim() === tracking) {
        void safeWindow.showErrorMessage(localise(remoteDefaultRefusal(upstream)));
        return;
      }
      const { git } = this.repositories;
      const ref = tracking || `refs/remotes/${remote}/${remoteBranch}`;
      const now = () => remotesNow(git, target.root, [ref]);
      const asked = await now();
      const confirmed = await askEither(page, {
        repository: { git: this.repositories.git, root: target.root },
        ...titled(vscode.l10n.t('Delete {0} from {1}?', remoteBranch, remote), vscode.l10n.t('Everyone else loses it too.')), buttons: ['Delete on Remote'],
      });
      if (confirmed !== 'Delete on Remote') return;
      const pushed = await runUnchanged(git, deleteRemoteBranchArgs(upstream, asked?.[ref] ?? ''), { cwd: target.root }, async () => unchanged(asked, await now()));
      if (pushed === null) return changedMeanwhile(confirmed);
      if (failed(pushed)) {
        void safeWindow.showErrorMessage(forceRefusal(pushed.stderr) ? localise(remoteBranchMoved(upstream))
          : vscode.l10n.t('Could not delete {0}: {1}.', `${remote}/${remoteBranch}`, gitReason(pushed)));
      }
      await this.repositories.rescan();
    }
  }

  /**
   * REQ-BRN-032: the recovery view the reference implementation does not have.
   *
   * Ordered so the entries people come here for — the tip before a reset, a rebase or an
   * amend — are first, with the checkouts still listed below rather than filtered away.
   */
  async recover(repository?: Repository): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;

    const entries = recoveryPoints(parseReflog((await this.repositories.git.records(reflogArgs(), { cwd: target.root })).records));
    if (entries.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('This repository has no reflog entries yet.'));
      return;
    }

    const picked = await vscode.window.showQuickPick(
      entries.map((entry) => ({
        label: describeReflogEntry(entry),
        description: entry.selector,
        entry,
      })),
      {
        title: vscode.l10n.t('Recover lost commits — {0}', target.identity.label),
        placeHolder: vscode.l10n.t('Select a point to create a branch at'),
        matchOnDescription: true,
      },
    );
    if (!picked) return;

    const name = await safeWindow.showInputBox({
      title: vscode.l10n.t('Create a branch at {0}', picked.entry.hash.slice(0, 7)),
      prompt: vscode.l10n.t('{0}', picked.entry.message),
      validateInput: (value) => (value.trim() === '' ? 'A name is required' : undefined),
    });
    if (!name) return;

    const result = await this.repositories.git.run(restoreArgs(name.trim(), picked.entry.hash), {
      cwd: target.root,
      intent: 'mutate',
    });
    await this.repositories.rescan();
    if (result.exitCode !== 0) {
      if (!result.cancelled) void safeWindow.showErrorMessage(vscode.l10n.t('Could not create {0}: {1}.', name, gitReason(result)));
      return;
    }
    this.output.info(`Recovered ${picked.entry.hash.slice(0, 7)} as ${name.trim()}.`);
    void safeWindow.showInformationMessage(vscode.l10n.t('{0} now points at {1}.', name.trim(), picked.entry.hash.slice(0, 7)));
  }
}
