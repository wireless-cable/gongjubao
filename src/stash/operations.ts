import * as vscode from 'vscode';
import { expandChoices } from '../core/l10n/plural';
import { localise } from '../l10n';
import { message } from '../core/l10n/message';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  stashListArgs, parseStashList, stashPushArgs, stashApplyArgs, stashBranchArgs,
  stashDropArgs, stashClearArgs, stashDiffArgs, silentMessage, refOfStash,
  dropConfirmation, dropDetail, keptAfterConflict, DROP_BUTTON, CLEAR_TITLE, clearDetail, CLEAR_BUTTON,
  UNSTASH_TITLE, unstashTitleFor, type StashEntry, type StashDiffBase,
} from '../core/stash/stash';
import { commitDiffRevisions } from '../core/log/files';
import {
  createPatchArgs, commitPatchArgs, patchFileName, affectedFiles, stripCandidates, applyArgs, rollbackArgs, planFrom,
  failureReport, ABORT_OR_SKIP, OFFER_ROLLBACK, ROLLBACK, SKIP,
} from '../core/patch/apply';
import { gitReason } from '../core/git/delimited';
import { stashPathsArgs, stashedRow, stashedAll, localStashMessage, UNTRACKED_CHOICE, TRACKED_CHOICE } from '../core/stash/rows';
import { basename } from 'node:path';
import { hiddenOf, hiddenChangesOf } from '../commit/hidden';
import { isHidden, notStashed } from '../core/changes/hidden';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { RunResult } from '../git/executor';
import { resolveRepository, noteConflictSource } from '../git/operations';
import { safeWindow } from '../notify/messages';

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
  ) {}

  /** REQ-EDT-054: the one that was named, or the one the user picks — never the first. */
  private target(repository?: Repository): Promise<Repository | undefined> {
    return resolveRepository(this.repositories, repository);
  }

  /** REQ-SHV-001. */
  async stashChanges(repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;

    const message = await vscode.window.showInputBox({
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
  async stashRows(groups: readonly { repository: Repository; paths: readonly string[]; untracked: boolean; what: { file: string } | { count: number; place: string } }[]): Promise<void> {
    if (groups.length === 0) return;
    const first = groups[0] as (typeof groups)[number];
    const typed = await this.askMessage(first.repository);
    if (typed === undefined) return;
    for (const group of groups) {
      const pushed = await this.pushPaths(group.repository, { message: typed || localStashMessage(group.repository.state.branch, new Date()), paths: group.paths, includeUntracked: group.untracked });
      if (!pushed) return;
      void safeWindow.showInformationMessage(localise(stashedRow(group.what, 'stash@{0}')));
    }
    await this.repositories.rescan();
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
    const typed = await this.askMessage(changed[0] as Repository);
    if (typed === undefined) return;
    const choice = await vscode.window.showQuickPick(
      [TRACKED_CHOICE, UNTRACKED_CHOICE].map((item) => ({ label: localise(item.label), description: item.description })),
      { title: vscode.l10n.t('Stash All') },
    );
    if (!choice) return;
    const includeUntracked = choice.description === UNTRACKED_CHOICE.description;
    const targets = changed.filter((repository) => includeUntracked
      || shown(repository).some((entry) => entry.unstaged !== 'untracked'));
    const done: string[] = [];
    let left = 0;
    for (const repository of targets) {
      const message = typed || localStashMessage(repository.state.branch, new Date());
      if (!await this.pushPaths(repository, { message, paths: [], includeUntracked, exclude: hiddenOf(repository) })) break;
      done.push(basename(repository.root));
      left += hiddenChangesOf(repository).length;
    }
    if (done.length > 0) {
      void safeWindow.showInformationMessage(localise(left === 0 ? stashedAll(done) : message('{0} {1}', stashedAll(done), notStashed(left))));
    }
    await this.repositories.rescan();
  }

  /** The message box of REQ-CMT-083's stashes: empty takes the default, Escape cancels. */
  private askMessage(repository: Repository): Thenable<string | undefined> {
    return vscode.window.showInputBox({
      title: vscode.l10n.t('Stash'),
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
    await this.push(target, { message: silentMessage(target.state.branch, new Date()) });
  }

  private async push(
    target: Repository,
    options: { message?: string; keepIndex?: boolean; includeUntracked?: boolean },
  ): Promise<void> {
    const result = await this.repositories.git.run(
      stashPushArgs(options),
      { cwd: target.root, intent: 'mutate' },
    );
    if (result.exitCode !== 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Could not stash: {0}.', gitReason(result)));
      return;
    }
    await this.repositories.rescan();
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
      case 'branch': {
        const name = await vscode.window.showInputBox({ title: vscode.l10n.t('As new branch'), prompt: vscode.l10n.t('Branch name') });
        if (name === undefined || name === '') return;
        // Measured: `git stash branch` applies the stash *and drops it*, so nothing here
        // drops it again and Pop is not offered alongside.
        await this.reportFailure(await this.onStash(target, entry, (ref) => stashBranchArgs(name, ref)), vscode.l10n.t('make a branch from the stash {0}', entry.sha.slice(0, 12)));
        await this.repositories.rescan();
        return;
      }
      default: {
        const reinstate = await vscode.window.showQuickPick(
          [
            { label: 'Working tree only', index: false },
            { label: 'Reinstate index', detail: 'Attempt to reinstate index as well as working tree changes', index: true },
          ],
          { title: action.label },
        );
        if (!reinstate) return;
        await this.apply(target, entry, action.id === 'pop', reinstate.index);
      }
    }
  }

  /**
   * REQ-SHV-006: a conflicting apply must not lose the stash.
   *
   * Measured, and git already behaves: a conflicting `git stash pop` exits 1 and leaves the
   * entry in `git stash list`. What was missing is saying so — from the outside a failed pop
   * looks exactly like a lost stash, which is why the notification names the survival rather
   * than only the failure.
   */
  private async apply(target: Repository, entry: StashEntry, pop: boolean, reinstateIndex: boolean): Promise<void> {
    // Apply takes the commit itself; Pop drops by position, found again by the commit.
    const result = pop
      ? await this.onStash(target, entry, (ref) => stashApplyArgs(ref, { pop, reinstateIndex }))
      : await this.repositories.git.run(stashApplyArgs(entry.sha, { pop, reinstateIndex }), { cwd: target.root, intent: 'mutate' });
    await this.repositories.rescan();

    if (result === null || result.exitCode === 0) return;

    const survived = (await this.list(target)).some((candidate) => candidate.sha === entry.sha);
    if (survived) {
      // REQ-CNF-030: git records nothing for a conflicting apply, so Resolve Conflicts would
      // otherwise open with the generic sentence the requirement forbids.
      noteConflictSource(this.repositories, target.root, { kind: 'unstash', stash: entry.sha.slice(0, 12) });
      void safeWindow.showWarningMessage(localise(keptAfterConflict(entry.sha.slice(0, 12))));
      return;
    }
    void safeWindow.showWarningMessage(vscode.l10n.t('Could not apply {0}: {1}.', entry.ref, gitReason(result)));
  }

  /** REQ-SHV-005: naming the stash and its message. */
  private async drop(target: Repository, entry: StashEntry): Promise<void> {
    const confirmed = await safeWindow.showWarningMessage(
      // By its commit: the position it was picked at is somebody else's once anything else stashes.
      localise(dropConfirmation(entry.sha.slice(0, 12))), { modal: true, detail: localise(dropDetail(entry.message.split('\n')[0] ?? '')) }, localise(DROP_BUTTON),
    );
    if (confirmed !== localise(DROP_BUTTON)) return;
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
      void safeWindow.showWarningMessage(vscode.l10n.t('The stash {0} is no longer in the list, so nothing was done.', entry.sha.slice(0, 12)));
      return null;
    }
    return result;
  }

  /** REQ-SHV-005: and saying that it cannot be undone. */
  private async clear(target: Repository, all: readonly StashEntry[]): Promise<void> {
    const confirmed = await safeWindow.showWarningMessage(
      localise(CLEAR_TITLE), { modal: true, detail: localise(clearDetail(all.length)) }, localise(CLEAR_BUTTON),
    );
    if (confirmed !== localise(CLEAR_BUTTON)) return;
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

    const patch = await this.text(target, createPatchArgs({
      commit: options.commit === undefined ? null : await this.changeOf(target, options.commit),
      paths: options.paths ?? [],
      reverse,
      staged: options.commit === undefined,
    }));
    if (patch === null || patch === '') {
      void safeWindow.showInformationMessage(vscode.l10n.t('There is nothing to put in a patch.'));
      return;
    }

    if (options.toClipboard) {
      await vscode.env.clipboard.writeText(patch);
      void safeWindow.showInformationMessage(expandChoices(
        vscode.l10n.t('Copied a patch of {0} {0,choice,1#file|2#files}.', affectedFiles(patch).length),
        [affectedFiles(patch).length]));
      return;
    }

    const destination = await vscode.window.showSaveDialog({
      filters: { Patch: ['patch', 'diff'] },
      defaultUri: vscode.Uri.file(`${target.root}/changes.patch`),
    });
    if (!destination) return;
    writeFileSync(destination.fsPath, patch, 'utf8');
    void safeWindow.showInformationMessage(expandChoices(
      vscode.l10n.t('Wrote {0} {0,choice,1#file|2#files} to {1}.',
        affectedFiles(patch).length, destination.fsPath),
      [affectedFiles(patch).length]));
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

    const patch = await this.text(target, commitPatchArgs(await this.changeOf(target, hash), path, reverse));
    if (patch === null || patch.trim() === '') {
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
    writeFileSync(destination.fsPath, patch, 'utf8');
    const command = `${reverse ? 'git apply' : 'git am'} '${destination.fsPath.replace(/'/g, `'\\''`)}'`;
    const copy = vscode.l10n.t('Copy Command');
    const picked = await safeWindow.showInformationMessage(
      vscode.l10n.t('Saved the patch to {0}. Apply it with: {1}', destination.fsPath, command), copy);
    if (picked === copy) await vscode.env.clipboard.writeText(command);
  }

  /**
   * REQ-SHV-023: *Copy Diff* on a commit puts on the clipboard the text Save Patch… writes when
   * Normal is picked (`git format-patch`), with the same scope: `path` from a file's History, the whole
   * commit otherwise. However large, it is copied, and the status bar says how many lines and what takes them (the
   * explanation the menu item's tooltip gave: VS Code's menu has no tooltips).
   */
  async copyCommitPatch(target: Repository, hash: string, path: string | null): Promise<void> {
    const patch = await this.text(target, commitPatchArgs(await this.changeOf(target, hash), path, false));
    if (patch === null || patch.trim() === '') {
      void safeWindow.showInformationMessage(vscode.l10n.t('There is nothing to put in a patch.'));
      return;
    }
    await vscode.env.clipboard.writeText(patch);
    const lines = patch.split('\n').length - (patch.endsWith('\n') ? 1 : 0);
    void vscode.window.setStatusBarMessage(expandChoices(
      vscode.l10n.t('Copied the diff of {0} ({1} {1,choice,1#line|2#lines}); paste it into git am or git apply', hash.slice(0, 8), lines), [hash.slice(0, 8), lines]), 5000);
  }

  /** REQ-SHV-021, REQ-SHV-022. */
  async applyPatch(fromClipboard: boolean): Promise<void> {
    const target = await this.target();
    if (!target) return;

    const patch = fromClipboard
      ? await vscode.env.clipboard.readText()
      : await this.readPatchFile();
    if (!patch) return;

    const files = affectedFiles(patch);
    if (files.length === 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('That does not look like a patch.'));
      return;
    }

    // REQ-SHV-021: a preview of the affected files, before anything is written.
    const proceed = await vscode.window.showQuickPick(
      [{ label: expandChoices(
        vscode.l10n.t('Apply to {0} {0,choice,1#file|2#files}', files.length), [files.length]),
        go: true },
      { label: vscode.l10n.t('Cancel'), go: false }],
      { title: vscode.l10n.t('Apply Patch'), placeHolder: files.slice(0, 5).join(', ') },
    );
    if (!proceed?.go) return;

    // REQ-SHV-021's acceptance: an extra leading directory is stripped. Which level works is
    // a question only the working tree can answer, so each is offered to `git apply --check`
    // rather than guessed from the paths.
    const strip = await this.findStrip(target, patch);
    if (strip === null) {
      await this.reportPartial(target, patch);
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
    void safeWindow.showInformationMessage(expandChoices(vscode.l10n.t('Applied {0} {0,choice,1#file|2#files}.', files.length), [files.length]));
  }

  private async findStrip(target: Repository, patch: string): Promise<number | null> {
    for (const strip of stripCandidates(patch)) {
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
  private async reportPartial(target: Repository, patch: string): Promise<void> {
    const results = new Map<string, boolean>();
    for (const file of affectedFiles(patch)) {
      const single = await this.repositories.git.run(
        [...applyArgs(1, { check: true }), '--include', file],
        { cwd: target.root, stdin: patch },
      );
      results.set(file, single.exitCode === 0);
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
      [...applyArgs(1, {}), ...plan.appliable.flatMap((file) => ['--include', file])],
      { cwd: target.root, intent: 'mutate', stdin: patch },
    );
    await this.repositories.rescan();
    if (applied.exitCode !== 0) {
      if (!applied.cancelled) void safeWindow.showWarningMessage(vscode.l10n.t('Could not apply the rest: {0}.', gitReason(applied)));
      return;
    }
    void safeWindow.showInformationMessage(
      expandChoices(
        vscode.l10n.t('Applied {0} {0,choice,1#file|2#files}; skipped {1}.',
          plan.appliable.length, plan.failing.length),
        [plan.appliable.length]),
      { detail: OFFER_ROLLBACK },
      ROLLBACK,
    ).then(async (action) => {
      if (action !== ROLLBACK) return;
      await this.repositories.git.run(
        [...rollbackArgs(1), ...plan.appliable.flatMap((file) => ['--include', file])],
        { cwd: target.root, intent: 'mutate', stdin: patch },
      );
      await this.repositories.rescan();
    });
  }

  private async readPatchFile(): Promise<string | null> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { Patch: ['patch', 'diff'] },
    });
    const file = picked?.[0];
    if (!file) return null;
    try {
      return readFileSync(file.fsPath, 'utf8');
    } catch (error) {
      this.output.warn(`Could not read ${file.fsPath}: ${String(error)}`);
      return null;
    }
  }

  private async list(target: Repository): Promise<StashEntry[]> {
    const out = await this.text(target, stashListArgs());
    return out === null ? [] : parseStashList(out);
  }

  private text(target: Repository, args: string[]): Promise<string | null> {
    return this.repositories.git.textOrNull(args, { cwd: target.root });
  }
}
