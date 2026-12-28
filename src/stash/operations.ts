import * as vscode from 'vscode';
import { localise } from '../l10n';
import { message } from '../core/l10n/message';
import { shownText } from '../core/l10n/shown';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  stashListArgs, parseStashList, stashPushArgs, stashApplyArgs, stashBranchArgs,
  stashDropArgs, stashClearArgs, stashDiffArgs, trackedStatusArgs, unmerged, keptInTheWay, silentMessage, refOfStash,
  dropConfirmation, dropDetail, keptAfterConflict, DROP_BUTTON, CLEAR_TITLE, clearDetail, CLEAR_BUTTON,
  UNSTASH_TITLE, unstashTitleFor, type StashEntry, type StashDiffBase,
} from '../core/stash/stash';
import { commitDiffRevisions } from '../core/log/files';
import {
  createPatchArgs, commitPatchArgs, patchFileName, affectedFiles, includeArgs, patchFiles, patchReads, stripCandidates, applyArgs, rollbackArgs, planFrom, type PatchedFile,
  failureReport, ABORT_OR_SKIP, OFFER_ROLLBACK, ROLLBACK, SKIP,
} from '../core/patch/apply';
import { gitReason } from '../core/git/delimited';
import type { StashContent, StashFile } from '../core/stash/files';
import { pathsOf } from '../core/stash/partial';
import { applyStashedFiles, over } from './partial';
import { stashPathsArgs, stashedRow, stashedAll, localStashMessage, UNTRACKED_CHOICE, TRACKED_CHOICE } from '../core/stash/rows';
import { basename, join } from 'node:path';
import { hiddenOf, hiddenChangesOf } from '../commit/hidden';
import { isHidden, notStashed } from '../core/changes/hidden';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { RunResult } from '../git/executor';
import { resolveRepository, noteConflictSource, offerKeptStash, UNTRACKED_IN_THE_WAY } from '../git/operations';
import type { Asking } from '../core/question';
import { displayCommandLine, pasteLine } from '../core/review/quote';
import { copyCommands } from '../notify/copy-command';
import { safeWindow } from '../notify/messages';
import { askEither, changedMeanwhile } from '../notify/question';
import { diskNow, repositoryNow, unchanged } from '../commit/files-now';

/**
 * Stash and patches (REQ-SHV-001…007, REQ-SHV-020…022).
 *
 * The patch half is not a lesser stash: the specification calls it *"the supported way to set
 * a subset of work aside, in place of the shelf"*, and it is the only one of the two
 * that can carry part of a file.
 */
export class StashOperations {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly output: vscode.LogOutputChannel,
    /** REQ-NTF-021: the Stashes tab, which asks about its rows while it shows. */
    private readonly page?: Asking,
  ) {}

  /** REQ-EDT-054: the one that was named, or the one the user picks — never the first. */
  private target(repository?: Repository): Promise<Repository | undefined> {
    return resolveRepository(this.repositories, repository);
  }

  /** REQ-SHV-001. */
  async stashChanges(repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;

    const message = await safeWindow.showInputBox({
      title: vscode.l10n.t('Stash'),
      prompt: vscode.l10n.t('Message'),
      placeHolder: silentMessage(target.state.branch, new Date()),
    });
    if (message === undefined) return;

    // The reference implementation's two checkboxes, as a multi-pick; both off is git's own `git stash`. Untracked
    // files are stashed only when picked: the specification never asks for them always.
    const options = await vscode.window.showQuickPick(
      [
        {
          label: vscode.l10n.t('Keep index'),
          detail: vscode.l10n.t('If this checkbox is selected, all changes already added to the index are left intact'),
          option: 'keepIndex' as const,
        },
        {
          label: vscode.l10n.t('Include untracked files'),
          detail: vscode.l10n.t('Untracked files are stashed and removed from the working tree too'),
          option: 'includeUntracked' as const,
        },
      ],
      { title: vscode.l10n.t('Create Stash'), canPickMany: true },
    );
    if (!options) return;
    const chosen = new Set(options.map((item) => item.option));

    await this.push(target, { message, keepIndex: chosen.has('keepIndex'), includeUntracked: chosen.has('includeUntracked') });
  }

  /**
   * REQ-CMT-083: the files of a Changes row, per repository, as one stash each. A row holding an
   * untracked file stashes with `--include-untracked`, or git would refuse that path.
   */
  async stashRows(groups: readonly { repository: Repository; paths: readonly string[]; untracked: boolean; what: { file: string } | { count: number; place: string } }[], title?: string): Promise<void> {
    if (groups.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('There are no changes to stash.'));
      return;
    }
    const first = groups[0] as (typeof groups)[number];
    const typed = await this.askMessage(first.repository, title);
    if (typed === undefined) return;
    const each = groups.map((group) => ({ ...group, root: group.repository.root, changes: [{ kind: 'remove' as const, paths: group.paths }] }));
    await this.repositories.expected.inTurn(each, async (group) => {
      const pushed = await this.pushPaths(group.repository, { message: typed || localStashMessage(group.repository.state.branch, new Date()), paths: group.paths, includeUntracked: group.untracked });
      if (pushed) void safeWindow.showInformationMessage(localise(stashedRow(group.what, 'stash@{0}')));
      return pushed ? 'done' : 'stop';
    });
  }

  /** REQ-CMT-083: Stash All, every changed repository, with `--include-untracked` offered and named. */
  async stashAll(): Promise<void> {
    // What changed is read now: a file saved a moment ago may not have reached the model yet.
    await this.repositories.rescan();
    // REQ-CMT-082: hidden changes are left out, and said so.
    const shown = (repository: Repository) => {
      const hidden = hiddenOf(repository);
      return repository.state.status.entries.filter((entry) => entry.unstaged !== 'ignored' && !isHidden(entry.path, hidden));
    };
    const changed = this.repositories.all.filter((repository) => shown(repository).length > 0);
    if (changed.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('There are no changes to stash.'));
      return;
    }
    const typed = await this.askMessage(changed[0] as Repository, vscode.l10n.t('Stash All'));
    if (typed === undefined) return;
    const choice = await vscode.window.showQuickPick(
      [TRACKED_CHOICE, UNTRACKED_CHOICE].map((item) => ({ label: localise(item.label), description: item.description })),
      { title: vscode.l10n.t('Stash All') },
    );
    if (!choice) return;
    const includeUntracked = choice.description === UNTRACKED_CHOICE.description;
    if (!(await this.repositories.settled(vscode.l10n.t('Stash All')))) return;
    const targets = changed.map((repository) => this.repositories.atRoot(repository.root) ?? repository).filter((repository) => includeUntracked
      || shown(repository).some((entry) => entry.unstaged !== 'untracked'));
    const done: string[] = [];
    let left = 0;
    const each = targets.map((repository) => ({
      repository, root: repository.root,
      changes: [{ kind: 'remove' as const, paths: shown(repository).filter((entry) => includeUntracked || entry.unstaged !== 'untracked').map((entry) => entry.path) }],
    }));
    await this.repositories.expected.inTurn(each, async ({ repository }) => {
      const message = typed || localStashMessage(repository.state.branch, new Date());
      if (!await this.pushPaths(repository, { message, paths: [], includeUntracked, exclude: hiddenOf(repository) })) return 'stop';
      done.push(basename(repository.root));
      left += hiddenChangesOf(repository).length;
      return 'done';
    });
    if (done.length > 0) {
      void safeWindow.showInformationMessage(localise(left === 0 ? stashedAll(done) : message('{0} {1}', stashedAll(done), notStashed(left))));
    }
  }

  /** The message box of REQ-CMT-083's stashes: empty takes the default, Escape cancels. */
  private askMessage(repository: Repository, title = vscode.l10n.t('Stash')): Thenable<string | undefined> {
    return safeWindow.showInputBox({
      title,
      prompt: vscode.l10n.t('Stash message (leave empty for the default)'),
      placeHolder: localStashMessage(repository.state.branch, new Date()),
    });
  }

  private async pushPaths(target: Repository, options: { message: string; paths: readonly string[]; includeUntracked: boolean; exclude?: readonly string[] }): Promise<boolean> {
    const result = await this.repositories.git.run(stashPathsArgs(options), { cwd: target.root, intent: 'mutate' });
    if (result.exitCode !== 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Could not stash: {0}.', gitReason(result)));
      return false;
    }
    return true;
  }

  /** REQ-SHV-002: no prompt, and a message nobody had to think of. */
  async stashSilently(repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    await this.push(target, { message: silentMessage(target.state.branch, new Date()) }, 'silent');
  }

  private async push(
    target: Repository,
    options: { message?: string; keepIndex?: boolean; includeUntracked?: boolean },
    /** What makes it the same press again while it waits; the silent message has the time in it. */
    press = JSON.stringify(options),
  ): Promise<void> {
    await this.repositories.inOrder(vscode.l10n.t('Stash'), JSON.stringify(['push', target.root, press]), async () => {
      const { entries } = (this.repositories.atRoot(target.root) ?? target).state.status;
      const pathsWhere = (untracked: boolean) => entries.filter((entry) => (entry.unstaged === 'untracked') === untracked).map((entry) => entry.path);
      // Keep index: the tracked files are then as the index has them. An untracked file goes only when it is stashed too.
      const changes = [
        { kind: options.keepIndex === true ? 'revert' as const : 'remove' as const, paths: pathsWhere(false) },
        { kind: 'remove' as const, paths: options.includeUntracked === true ? pathsWhere(true) : [] },
      ];
      await this.repositories.expected.inTurn([{ root: target.root, changes }], async () => {
        const result = await this.repositories.git.run(
          stashPushArgs(options),
          { cwd: target.root, intent: 'mutate' },
        );
        if (result.exitCode === 0) return 'done';
        void safeWindow.showWarningMessage(vscode.l10n.t('Could not stash: {0}.', gitReason(result)));
        return 'failed';
      });
    });
  }

  /** REQ-SHV-003, REQ-SHV-004: the list, and everything that can be done from it. */
  async showStash(repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;

    const entries = await this.list(target);
    if (entries.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('There are no stashes.'));
      return;
    }

    const picked = await vscode.window.showQuickPick(
      entries.map((entry) => ({
        label: entry.message.split('\n')[0] ?? entry.ref,
        description: entry.ref,
        detail: [entry.branch ?? 'detached HEAD', entry.date.slice(0, 10)].join(' · '),
        entry,
      })),
      { title: vscode.l10n.t('Stashes'), placeHolder: vscode.l10n.t('Select a stash') },
    );
    if (!picked) return;
    await this.unstash(target, picked.entry, entries);
  }

  /** REQ-SHV-004's dialog, as a sequence of choices VS Code can actually present. */
  private async unstash(target: Repository, entry: StashEntry, all: readonly StashEntry[]): Promise<void> {
    const action = await vscode.window.showQuickPick(
      [
        { label: 'Apply Stash', id: 'apply' },
        { label: 'Pop Stash', detail: 'If selected the stash is dropped after it is applied', id: 'pop' },
        { label: 'Branch', detail: 'If non-empty name is entered, the stash is checked out as a new branch', id: 'branch' },
        // Both comparisons, where the `stash.diffBase` setting chose one.
        { label: 'Show Diff', detail: 'The stash\'s own changes, against the commit it was made on', id: 'diff' },
        { label: 'Compare with Local', detail: 'The stash against the files as they are now', id: 'local' },
        { label: 'Drop', id: 'drop' },
        { label: 'Clear', id: 'clear' },
      ],
      // Was `${UNSTASH_TITLE} — ${entry.ref}` — adapter prose the REQ-A11Y-020 lint cannot
      // see, because `showQuickPick` takes its options *second* and the rule reads argument
      // zero. The verified label stays an argument, as command titles do elsewhere.
      // With several repositories, the title says which one (the reference implementation's "Unstash Changes in
      // {0}"); `unstashTitleFor` had no caller, so the dialog never did.
      { title: localise(message('{0} — {1}',
        this.repositories.all.length > 1 ? unstashTitleFor(target.identity.label) : UNSTASH_TITLE, entry.ref)) },
    );
    if (!action) return;

    switch (action.id) {
      case 'diff':
      case 'local':
        await this.view(target, entry, action.id === 'diff' ? 'parent' : 'local');
        return;
      case 'drop':
        await this.drop(target, entry);
        return;
      case 'clear':
        await this.clear(target, all);
        return;
      case 'branch':
        await this.branch(target, entry);
        return;
      default: {
        const reinstate = await this.askIndex(action.label);
        if (reinstate !== undefined) await this.apply(target, entry, action.id === 'pop', reinstate);
      }
    }
  }

  /** REQ-SHV-004's question: whether to put back what was staged too; undefined when cancelled. */
  private async askIndex(title: string): Promise<boolean | undefined> {
    return (await vscode.window.showQuickPick(
      [
        { label: 'Working tree only', index: false },
        { label: 'Reinstate index', detail: 'Attempt to reinstate index as well as working tree changes', index: true },
      ],
      { title },
    ))?.index;
  }

  private async branch(target: Repository, entry: StashEntry): Promise<void> {
    const name = await safeWindow.showInputBox({ title: vscode.l10n.t('New Branch from Stash'), prompt: vscode.l10n.t('Branch name') });
    if (name === undefined || name === '') return;
    // Measured: `git stash branch` applies the stash *and drops it*, so nothing here
    // drops it again and Pop is not offered alongside.
    await this.reportFailure(await this.onStash(target, entry, (ref) => stashBranchArgs(name, ref)), vscode.l10n.t('make a branch from the stash {0}', entry.sha.slice(0, 12)));
    await this.repositories.rescan();
  }

  /** The listed stash with commit `sha`; null, said, when it is no longer there. */
  private async entryOf(target: Repository, sha: string): Promise<StashEntry | null> {
    const entry = (await this.list(target)).find((each) => each.sha === sha);
    if (!entry) this.sayGone(sha);
    return entry ?? null;
  }

  /** REQ-SHV-009: a stash row's other actions, each on the stash with commit `sha`, with the questions of `unstash`. */
  async run(action: 'drop' | 'branch' | 'diff' | 'local', target: Repository, sha: string): Promise<void> {
    const entry = await this.entryOf(target, sha);
    if (!entry) return;
    if (action === 'drop') await this.drop(target, entry);
    else if (action === 'branch') await this.branch(target, entry);
    else await this.view(target, entry, action === 'diff' ? 'parent' : 'local');
  }

  async clearStashes(target: Repository): Promise<void> {
    await this.clear(target, await this.list(target));
  }

  /**
   * REQ-SHV-009: the stash with commit `sha`, applied or popped from its row; the index is asked about only
   * when the stash holds staged files. True when it stopped on a conflict.
   */
  async applyStash(target: Repository, sha: string, pop = false): Promise<boolean> {
    const entry = await this.entryOf(target, sha);
    if (!entry) return false;
    const staged = await this.repositories.git.run(
      ['diff', '--quiet', '--end-of-options', `${sha}^1`, `${sha}^2`], { cwd: target.root, probe: true });
    const reinstate = staged.exitCode === 0 ? false : await this.askIndex(pop ? 'Pop Stash' : 'Apply Stash');
    return reinstate !== undefined && this.apply(target, entry, pop, reinstate);
  }

  /**
   * REQ-SHV-011: Apply Selected Files. The files of the stash merged into the local ones (`applyStashedFiles`); the stash
   * stays. True when there is a conflict to resolve.
   */
  async applyFiles(target: Repository, sha: string, content: StashContent, files: readonly StashFile[]): Promise<boolean> {
    const { git } = this.repositories;
    if (files.length === 0 || !await this.entryOf(target, sha)) return false;
    // A conflict takes the file's place in the index, so a version that is only there would go without a word. A file that has
    // a conflict now is not asked about: it is refused.
    const action = files.length === 1 ? vscode.l10n.t('Apply File') : vscode.l10n.t('Apply Selected Files');
    const paths = pathsOf(files);
    const names = async (...args: string[]): Promise<string[]> => {
      const diff = ['diff', '--name-only', '--no-renames', '-z', ...args, '--'];
      return ((await over((each) => git.text(each, { cwd: target.root }), diff, paths)) ?? '').split('\0').filter(Boolean);
    };
    const disk = diskNow(target.root, paths);
    const [unstaged, staged, removed] = [new Set(await names()), await names('--cached', '--diff-filter=u'), await names('--cached', '--diff-filter=D')];
    // Staged as deleted and still on disk: to git that file is not tracked, so it is not among the unstaged ones.
    const partly = staged.filter((path) => unstaged.has(path) || (removed.includes(path) && existsSync(join(target.root, path))));
    if (partly.length > 0) {
      const asked = await repositoryNow(git, target.root);
      const answer = await askEither(this.page, {
        repository: { git: this.repositories.git, root: target.root },
        message: vscode.l10n.t('Merge the stash into partly staged files?'),
        detail: vscode.l10n.t('Staged and unstaged changes are in: {0}. If the stash conflicts with a file, its staged version is lost from the index. The file on disk keeps your changes, with conflict markers.', partly.join(', ')), buttons: [action],
      });
      if (answer !== action) return false;
      if (diskNow(target.root, paths) !== disk || !unchanged(asked, await repositoryNow(git, target.root))) {
        changedMeanwhile(action);
        return false;
      }
    }
    const short = sha.slice(0, 12);
    const result = await applyStashedFiles(git, target.root, sha, content, files);
    await this.repositories.rescan();
    const warn = (text: string): false => {
      void safeWindow.showWarningMessage(text);
      return false;
    };
    switch (result.kind) {
      case 'applied':
        void vscode.window.setStatusBarMessage(localise(message('Applied {0} {0,choice,1#file|2#files} of the stash {1}. The stash stays in the list.', files.length, short)), 5000);
        return false;
      case 'conflict':
        noteConflictSource(this.repositories, target.root, { kind: 'unstash', stash: short });
        void safeWindow.showWarningMessage(localise(keptAfterConflict(short)));
        return true;
      case 'unindexed':
        return warn(result.conflicts.length > 0
          ? vscode.l10n.t('{0} left conflict markers in {1}, but could not list them as conflicts: {2}. The stash was kept.', action, result.conflicts.join(', '), gitReason(result.result))
          : vscode.l10n.t('{0} changed the files, but could not update the index: {1}. The stash was kept.', action, gitReason(result.result)));
      case 'unfinished':
        return warn(vscode.l10n.t('{0} did not finish: {1}. These files changed: {2}. The stash was kept.', action,
          result.result.cancelled ? vscode.l10n.t('it was stopped') : gitReason(result.result), result.paths.join(', ')));
      case 'unmerged':
        return warn(vscode.l10n.t('{0} was not started: {1} has a conflict. Nothing was changed. Resolve it first.', action, result.path));
      case 'submodule':
        return warn(vscode.l10n.t('{0} was not started: {1} is a submodule. Nothing was changed. Select files without it, or use Apply Stash.', action, result.path));
      case 'in-the-way':
        return warn(vscode.l10n.t('{0} was not started: {1} is in the way of a stashed file. Nothing was changed. Move it first.', action, result.path));
      case 'failed':
        return result.result.cancelled ? false : warn(vscode.l10n.t('Could not apply the stash {0}: {1}. The stash was kept.', short, gitReason(result.result)));
    }
  }

  private sayGone(sha: string): void {
    void safeWindow.showWarningMessage(vscode.l10n.t('The stash {0} is no longer in the list, so nothing was done.', sha.slice(0, 12)));
  }

  /**
   * REQ-SHV-006: a conflicting apply must not lose the stash.
   *
   * Measured, and git already behaves: a conflicting `git stash pop` exits 1 and leaves the
   * entry in `git stash list`. What was missing is saying so — from the outside a failed pop
   * looks exactly like a lost stash, which is why the notification names the survival rather
   * than only the failure. A refusal (local changes in the way) leaves the entry too, and no
   * conflict: it is said with git's reason, which names the files. True when it conflicted.
   */
  private async apply(target: Repository, entry: StashEntry, pop: boolean, reinstateIndex: boolean): Promise<boolean> {
    const before = await this.text(target, trackedStatusArgs());
    // Apply takes the commit itself; Pop drops by position, found again by the commit.
    const result = pop
      ? await this.onStash(target, entry, (ref) => stashApplyArgs(ref, { pop, reinstateIndex }))
      : await this.repositories.git.run(stashApplyArgs(entry.sha, { pop, reinstateIndex }), { cwd: target.root, intent: 'mutate' });
    await this.repositories.rescan();

    if (result === null || result.exitCode === 0) return false;

    const survived = (await this.list(target)).some((candidate) => candidate.sha === entry.sha);
    const after = await this.text(target, trackedStatusArgs());
    // Unmerged entries this apply left; git refuses to apply over those that were there before.
    if (survived && unmerged(after ?? '') && !unmerged(before ?? '')) {
      // REQ-CNF-030: git records nothing for a conflicting apply, so Resolve Conflicts would
      // otherwise open with the generic sentence the requirement forbids.
      noteConflictSource(this.repositories, target.root, { kind: 'unstash', stash: entry.sha.slice(0, 12) });
      void safeWindow.showWarningMessage(localise(keptAfterConflict(entry.sha.slice(0, 12))));
      return true;
    }
    const kept = survived && UNTRACKED_IN_THE_WAY.test(result.stderr) ? keptInTheWay(before, after, 'untracked') : undefined;
    if (kept) {
      void offerKeptStash(this.repositories.git, target, entry.sha, kept);
      return false;
    }
    void safeWindow.showWarningMessage(survived
      ? vscode.l10n.t('Could not apply the stash {0}: {1}. The stash was kept.', entry.sha.slice(0, 12), gitReason(result))
      : vscode.l10n.t('Could not apply {0}: {1}.', entry.ref, gitReason(result)));
    return false;
  }

  /** REQ-SHV-005: naming the stash and its message. */
  private async drop(target: Repository, entry: StashEntry): Promise<void> {
    const drop = localise(DROP_BUTTON);
    const confirmed = await askEither(this.page, {
      repository: { git: this.repositories.git, root: target.root },
      // By its commit: the position it was picked at is somebody else's once anything else stashes.
      message: localise(dropConfirmation(entry.sha.slice(0, 12))), detail: localise(dropDetail(entry.message.split('\n')[0] ?? '')), buttons: [drop],
    });
    if (confirmed !== drop) return;
    await this.reportFailure(await this.onStash(target, entry, stashDropArgs), vscode.l10n.t('drop the stash {0}', entry.sha.slice(0, 12)));
    await this.repositories.rescan();
  }

  private async reportFailure(result: RunResult | null, what: string): Promise<void> {
    if (result && result.exitCode !== 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Could not {0}: {1}.', what, gitReason(result)));
    }
  }

  /**
   * The picked stash's position *now*, found by its
   * commit. A stash made between the list and the action (another window, a hook, git itself)
   * moves every position, and acting on the old one drops or pops somebody else's work.
   * Null, said, when the stash is no longer listed.
   */
  private async onStash(target: Repository, entry: StashEntry, build: (ref: string) => string[]): Promise<RunResult | null> {
    let missing = false;
    // Found and acted on in one queued job, so nothing of ours runs between the two.
    const result = await this.repositories.git.runPlanned(target.root, 'stash', async (read) => {
      const listed = await read(stashListArgs());
      const ref = listed === null ? null : refOfStash(parseStashList(listed), entry.sha);
      if (ref === null) {
        missing = true;
        return { exitCode: 0, commandLine: '', stderr: '', cancelled: false, durationMs: 0 };
      }
      return { args: build(ref) };
    });
    if (missing) {
      this.sayGone(entry.sha);
      return null;
    }
    return result;
  }

  /** REQ-SHV-005: and saying that it cannot be undone. */
  private async clear(target: Repository, all: readonly StashEntry[]): Promise<void> {
    const clear = localise(CLEAR_BUTTON);
    if (await askEither(this.page, { repository: { git: this.repositories.git, root: target.root }, message: localise(CLEAR_TITLE), detail: localise(clearDetail(all.length)), buttons: [clear] }) !== clear) return;
    // The confirmation counted `all`; a stash made since would be cleared without being counted.
    // Compared and cleared in one queued job.
    let changed = false;
    const result = await this.repositories.git.runPlanned(target.root, 'stash clear', async (read) => {
      const listed = await read(stashListArgs());
      const now = listed === null ? null : parseStashList(listed).map((entry) => entry.sha);
      changed = now === null || now.length !== all.length || now.some((sha, index) => sha !== all[index]?.sha);
      return changed ? { exitCode: 0, commandLine: '', stderr: '', cancelled: false, durationMs: 0 } : { args: stashClearArgs() };
    });
    await this.repositories.rescan();
    if (changed) {
      void safeWindow.showWarningMessage(vscode.l10n.t('The stash list changed after it was shown, so nothing was cleared. Look at it again first.'));
      return;
    }
    await this.reportFailure(result, vscode.l10n.t('clear the stashes'));
  }

  /** REQ-SHV-003's diff preview, against the base the user picked (REQ-SHV-007: Show Diff or Compare with Local). */
  private async view(target: Repository, entry: StashEntry, base: StashDiffBase): Promise<void> {
    // `local` was `git stash show`, which is the stash against its parent again.
    const args = stashDiffArgs(entry.sha, base);
    const patch = await this.text(target, args);
    if (patch === null) return;
    const document = await vscode.workspace.openTextDocument({ content: patch, language: 'diff' });
    await vscode.window.showTextDocument(document, { preview: true });
  }

  /** The sides of `hash`'s own change, as Show Commit's: its first parent, or the empty tree for a root (rootsweep). */
  private async changeOf(target: Repository, hash: string): Promise<{ left: string; right: string }> {
    const line = await this.text(target, ['rev-list', '-1', '--parents', '--end-of-options', hash]);
    return commitDiffRevisions(hash, (line ?? '').trim().split(/\s+/).slice(1), target.formats.object);
  }

  /** REQ-SHV-020. */
  async createPatch(options: { toClipboard: boolean; commit?: string; paths?: readonly string[] }): Promise<void> {
    const target = await this.target();
    if (!target) return;

    const reverse = (await vscode.window.showQuickPick(
      [{ label: 'Normal', reverse: false }, { label: 'Reverse', reverse: true }],
      { title: vscode.l10n.t('Create Patch') },
    ))?.reverse;
    if (reverse === undefined) return;

    const bytes = await this.patchBytes(target, createPatchArgs({
      commit: options.commit === undefined ? null : await this.changeOf(target, options.commit),
      paths: options.paths ?? [],
      reverse,
      staged: options.commit === undefined,
    }));
    if (bytes === null || bytes.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('There is nothing to put in a patch.'));
      return;
    }
    const patch = bytes.toString('utf8');

    if (options.toClipboard) {
      if (this.refusesClipboard(patch)) return;
      await vscode.env.clipboard.writeText(patch);
      void safeWindow.showInformationMessage(localise(message('Copied a patch of {0} {0,choice,1#file|2#files}.', affectedFiles(patch).length)));
      return;
    }

    const destination = await vscode.window.showSaveDialog({
      filters: { Patch: ['patch', 'diff'] },
      defaultUri: vscode.Uri.file(`${target.root}/changes.patch`),
    });
    if (!destination) return;
    writeFileSync(destination.fsPath, bytes);
    void safeWindow.showInformationMessage(localise(message('Wrote {0} {0,choice,1#file|2#files} to {1}.',
        affectedFiles(patch).length, destination.fsPath)));
  }

  /**
   * REQ-SHV-020: *Save Patch…* on a commit, from the Log or a file's
   * History. Forward it is `git format-patch`, so `git am <file>` keeps the author and message;
   * `path` (a file's History) scopes it to that file. The success message repeats the command
   * that applies it, with Copy Command.
   */
  async saveCommitPatch(target: Repository, hash: string, path: string | null): Promise<void> {
    const reverse = (await vscode.window.showQuickPick(
      [{ label: vscode.l10n.t('Normal'), description: vscode.l10n.t('apply with git am, which keeps author and message'), reverse: false },
        { label: vscode.l10n.t('Reverse'), description: vscode.l10n.t('apply with git apply to undo the change'), reverse: true }],
      { title: vscode.l10n.t('Save Patch') },
    ))?.reverse;
    if (reverse === undefined) return;

    const patch = await this.patchBytes(target, commitPatchArgs(await this.changeOf(target, hash), path, reverse));
    if (patch === null || patch.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('There is nothing to put in a patch.'));
      return;
    }
    const subject = (await this.text(target, ['log', '-1', '--format=%s', '--end-of-options', hash]))?.trim() ?? '';
    const destination = await vscode.window.showSaveDialog({
      filters: { Patch: ['patch', 'diff'] },
      defaultUri: vscode.Uri.file(`${target.root}/${patchFileName(hash, subject)}`),
      title: vscode.l10n.t('Save Patch'),
    });
    if (!destination) return;
    writeFileSync(destination.fsPath, patch);
    // git reads `/` on Windows too, and there a `\\` is an escape in Git Bash.
    const file = process.platform === 'win32' ? destination.fsPath.replaceAll('\\', '/') : destination.fsPath;
    const argv = [reverse ? 'apply' : 'am', file];
    const copy = vscode.l10n.t('Copy Command');
    const picked = await safeWindow.showInformationMessage(
      vscode.l10n.t('Saved the patch to {0}. Apply it with: {1}', destination.fsPath, displayCommandLine('git', argv)), copy);
    if (picked === copy) await copyCommands(pasteLine([['git', ...argv]]));
  }

  /**
   * REQ-SHV-023: *Copy Diff* on a commit puts on the clipboard the text Save Patch… writes when
   * Normal is picked (`git format-patch`), with the same scope: `path` from a file's History, the whole
   * commit otherwise. However large, it is copied, and the status bar says how many lines and what takes them (the
   * explanation the menu item's tooltip gave: VS Code's menu has no tooltips).
   */
  async copyCommitPatch(target: Repository, hash: string, path: string | null): Promise<void> {
    const patch = (await this.patchBytes(target, commitPatchArgs(await this.changeOf(target, hash), path, false)))?.toString('utf8') ?? null;
    if (patch === null || patch.trim() === '') {
      void safeWindow.showInformationMessage(vscode.l10n.t('There is nothing to put in a patch.'));
      return;
    }
    if (this.refusesClipboard(patch)) return;
    await vscode.env.clipboard.writeText(patch);
    const lines = patch.split('\n').length - (patch.endsWith('\n') ? 1 : 0);
    void vscode.window.setStatusBarMessage(localise(message('Copied the diff of {0} ({1} {1,choice,1#line|2#lines}); paste it into git am or git apply', hash.slice(0, 8), lines)), 5000);
  }

  /** REQ-SHV-021, REQ-SHV-022. */
  async applyPatch(fromClipboard: boolean): Promise<void> {
    const target = await this.target();
    if (!target) return;

    const patch = fromClipboard
      ? await vscode.env.clipboard.readText()
      : await this.readPatchFile();
    if (!patch || patch.length === 0) return;

    // Which level works is a question only the working tree can answer, so each is offered to `git apply --check`
    // rather than guessed from the paths; none is null. Found before the preview, which names the files at that level.
    // Level 0 only when git finds no names at level 1: a patch made with `--no-prefix` for a file outside every folder.
    const first = await this.patchedFiles(target, patch, 1);
    const level = first === null ? 0 : 1;
    const plain = first ?? await this.patchedFiles(target, patch, 0);
    const strip = plain === null ? null : await this.findStrip(target, patch, level === 0 ? [0] : stripCandidates(plain.map((file) => file.path)));
    const files = strip === null || strip === level ? plain : await this.patchedFiles(target, patch, strip);
    if (files === null) {
      void safeWindow.showWarningMessage(vscode.l10n.t('That does not look like a patch.'));
      return;
    }

    if (!(await this.previewed(files, strip))) return;

    if (strip === null) {
      await this.reportPartial(target, patch, files, level);
      return;
    }

    const result = await this.repositories.git.run(applyArgs(strip, {}), {
      cwd: target.root, intent: 'mutate', stdin: patch,
    });
    await this.repositories.rescan();
    if (result.exitCode !== 0) {
      if (!result.cancelled) void safeWindow.showWarningMessage(vscode.l10n.t('Could not apply the patch: {0}.', gitReason(result)));
      return;
    }
    void safeWindow.showInformationMessage(localise(message('Applied {0} {0,choice,1#file|2#files}.', files.length)));
  }

  /**
   * REQ-SHV-021: the preview: every file that git will write, one row each, before anything is written. A row of a file
   * does nothing: the list comes again.
   */
  private async previewed(files: readonly PatchedFile[], strip: number | null): Promise<boolean> {
    const items: (vscode.QuickPickItem & { go?: boolean })[] = [
      { label: localise(message('Apply to {0} {0,choice,1#file|2#files}', files.length)), go: true },
      { label: vscode.l10n.t('Cancel'), go: false },
      { label: vscode.l10n.t('Files that the patch changes'), kind: vscode.QuickPickItemKind.Separator },
      ...files.map((file) => ({ label: shownText(file.path).replace(/\n/g, ' '), ...(file.what === null ? {} : { description: shownText(localise(file.what)).replace(/\n/g, ' ') }) })),
    ];
    const placeHolder = strip === null ? vscode.l10n.t('Select Apply to see which files the patch does not fit')
      : strip === 0 ? vscode.l10n.t('Select Apply to change these files. The patch has no a/ and b/ before its paths (-p0).')
      : strip === 1 ? vscode.l10n.t('Select Apply to change these files')
        : vscode.l10n.t('Select Apply to change these files. The patch fits only without the first {0} folders of its paths (-p{0}).', strip);
    for (;;) {
      const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Apply Patch'), placeHolder });
      if (picked === undefined || picked.go !== undefined) return picked?.go === true;
    }
  }

  /** The files that `git apply` writes at `strip`, or null when git reads no patch there. */
  private async patchedFiles(target: Repository, patch: string | Buffer, strip: number): Promise<PatchedFile[] | null> {
    const reads = patchReads(strip);
    const [now, before, summary] = await Promise.all([reads.now, reads.before, reads.summary]
      .map((args) => this.repositories.git.textOrNull(args, { cwd: target.root, stdin: patch })));
    if (now == null || before == null || summary == null) return null;
    const files = patchFiles(now, before, summary);
    return files.length === 0 ? null : files;
  }

  private async findStrip(target: Repository, patch: string | Buffer, levels: readonly number[]): Promise<number | null> {
    for (const strip of levels) {
      const check = await this.repositories.git.run(applyArgs(strip, { check: true }), {
        cwd: target.root, stdin: patch,
      });
      if (check.exitCode === 0) return strip;
    }
    return null;
  }

  /**
   * REQ-SHV-022: name the failures, and offer a way forward rather than a dead end.
   *
   * `git apply` is atomic by default — measured: a patch whose first file conflicts applies
   * *nothing* — so reaching here means nothing has been written yet. Skipping is therefore
   * offered as "apply the rest", and the rollback offer only appears once something has
   * actually been applied.
   */
  private async reportPartial(target: Repository, patch: string | Buffer, files: readonly PatchedFile[], level: number): Promise<void> {
    const results = new Map<string, boolean>();
    for (const { path } of files) {
      const single = await this.repositories.git.run(
        [...applyArgs(level, { check: true }), ...includeArgs([path])],
        { cwd: target.root, stdin: patch },
      );
      results.set(path, single.exitCode === 0);
    }
    const plan = planFrom(results);

    if (plan.appliable.length === 0) {
      void safeWindow.showWarningMessage(failureReport(plan));
      return;
    }

    // Nothing is written yet, so this is the reference implementation's abort-or-skip question, not its rollback
    // one: the modal's Cancel is the abort. It does not say the other changes "have been
    // applied" nor offer a Rollback, which would have nothing to undo.
    const picked = await safeWindow.showWarningMessage(
      failureReport(plan), { modal: true, detail: ABORT_OR_SKIP }, SKIP,
    );
    if (picked !== SKIP) return;

    const applied = await this.repositories.git.run(
      [...applyArgs(level, {}), ...includeArgs(plan.appliable)],
      { cwd: target.root, intent: 'mutate', stdin: patch },
    );
    await this.repositories.rescan();
    if (applied.exitCode !== 0) {
      if (!applied.cancelled) void safeWindow.showWarningMessage(vscode.l10n.t('Could not apply the rest: {0}.', gitReason(applied)));
      return;
    }
    void safeWindow.showInformationMessage(
      localise(message('Applied {0} {0,choice,1#file|2#files}; skipped {1}.',
          plan.appliable.length, plan.failing.length)),
      { detail: OFFER_ROLLBACK },
      ROLLBACK,
    ).then(async (action) => {
      if (action !== ROLLBACK) return;
      // Reversed, git knows a renamed file by its old name.
      const back = files.filter((file) => plan.appliable.includes(file.path)).map((file) => file.from);
      const undone = await this.repositories.git.run([...rollbackArgs(level), ...includeArgs(back)], { cwd: target.root, intent: 'mutate', stdin: patch });
      if (undone.exitCode !== 0 && !undone.cancelled) void safeWindow.showWarningMessage(vscode.l10n.t('Could not roll back the patch: {0}.', gitReason(undone)));
      await this.repositories.rescan();
    });
  }

  /** The bytes of the file: a patch of a file that is not UTF-8 has that file's bytes. */
  private async readPatchFile(): Promise<Buffer | null> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { Patch: ['patch', 'diff'] },
    });
    const file = picked?.[0];
    if (!file) return null;
    try {
      return readFileSync(file.fsPath);
    } catch (error) {
      this.output.warn(`Could not read ${file.fsPath}: ${String(error)}`);
      return null;
    }
  }

  private async list(target: Repository): Promise<StashEntry[]> {
    const out = await this.text(target, stashListArgs());
    return out === null ? [] : parseStashList(out);
  }

  /** A patch as git writes it: a file that is not UTF-8 has its own bytes in it, which a text would replace. */
  private async patchBytes(target: Repository, args: string[]): Promise<Buffer | null> {
    const chunks: Buffer[] = [];
    const result = await this.repositories.git.run(args, { cwd: target.root, onStdoutBytes: (chunk) => chunks.push(chunk) });
    return result.exitCode === 0 ? Buffer.concat(chunks) : null;
  }

  /** The clipboard holds text only: a patch with other bytes would be another patch. Said. */
  private refusesClipboard(patch: string): boolean {
    if (!patch.includes('\uFFFD')) return false;
    void safeWindow.showWarningMessage(vscode.l10n.t('The patch was not copied: it has text that is not UTF-8, which the clipboard would change. Save it as a patch file.'));
    return true;
  }

  private text(target: Repository, args: string[]): Promise<string | null> {
    return this.repositories.git.textOrNull(args, { cwd: target.root });
  }
}
