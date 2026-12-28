import * as vscode from 'vscode';
import {
  sectionsFor, sectionOf,
  BRANCH_ACTIONS, actionLabel, enablementOf, parseTrack, describeTracking, lastFetchLabel,
  groupByPrefix, pullIntoArgs, pullIntoOptionLike, pullSource, updateArgs, localUpstreamRefusal,
  type BranchRef, type BranchSection, type BranchContext,
  rowDescription,
} from '../core/branches/popup';
import { checkoutArgs, worktreeHolding } from '../core/branches/checkout';
import { localise } from '../l10n';
import { optionLikeRefusal } from '../core/sync/operands';
import { samePath } from '../core/repository/discovery';
import { gitReason } from '../core/git/delimited';
import { isProtected } from '../core/commit/amend';
import { protectedBranchPatterns, folderScope } from '../settings';
import { resolveRepository, resolveRef, listBranchRefs, runTaking } from '../git/operations';
import type { Repository, RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';
import type { Asking } from '../core/question';

/** Per repository, so a favourite in one project is not one in another (REQ-BRN-003). */
const FAVOURITES_KEY = 'gongjubao.favouriteBranches';

/** The branches starred in the popup, by name, per repository (REQ-BRN-003; the Log's picker reads them too). */
export function favouriteBranches(storage: vscode.Memento, root: string): string[] {
  return storage.get<string[]>(`${FAVOURITES_KEY}:${root}`, []);
}

/**
 * The ten branches most recently checked out (REQ-BRN-001's Recent section; the Log's picker reads them too).
 *
 * From the reflog, because "recent" means recently *used*, not recently committed to —
 * a branch someone checked out to look at is recent, and its newest commit may be old.
 */
export async function recentBranches(git: RepositoryManager['git'], root: string): Promise<string[]> {
  const out = await git.text(['reflog', 'show', '--format=%gs', '-z', '-n', '80', '--end-of-options', 'HEAD'], { cwd: root });
  const seen: string[] = [];
  for (const line of out.split('\0')) {
    const moved = /^checkout: moving from (.+) to (.+)$/.exec(line.trim());
    if (!moved) continue;
    const to = moved[2] as string;
    if (!seen.includes(to)) seen.push(to);
    if (seen.length >= 10) break;
  }
  return seen;
}

interface BranchItem extends vscode.QuickPickItem {
  ref?: BranchRef;
  section?: BranchSection;
  command?: 'toggleFavouritesOnly' | 'toggleGrouping' | 'toggleTags';
}

/**
 * The branches popup (REQ-BRN-001…007).
 *
 * A `QuickPick` rather than a webview: it filters as you type, it groups with separators,
 * and its per-item buttons are what favourites want. A webview
 * would not earn its cost here.
 */
export class BranchesPopup {
  private favouritesOnly = false;
  private grouped = false;
  private showTags = true;

  private readonly star = new vscode.ThemeIcon('star-full');
  private readonly unstar = new vscode.ThemeIcon('star-empty');

  /**
   * The actions WP-2.5 owns (REQ-BRN-021, REQ-BRN-030).
   *
   * Injected rather than reimplemented: this package's `checkout`, `newBranch` and
   * `delete` were deliberately plain, and these replace those call sites. A second set of
   * branch actions beside the first is how two behaviours for one word start.
   */
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly storage: vscode.Memento,
    private readonly output: vscode.LogOutputChannel,
    private readonly actions: {
      checkout: (ref: string, repository: Repository, page?: Asking) => Promise<void>;
      create: (startPoint: string, repository: Repository, page?: Asking) => Promise<void>;
      remove: (branch: string, repository: Repository, page?: Asking) => Promise<void>;
      merge: (branch: string, repository: Repository, page?: Asking) => Promise<void>;
      rebase: (upstream: string, repository: Repository, page?: Asking) => Promise<void>;
    },
  ) {}

  private favouritesOf(repository: Repository): string[] {
    return favouriteBranches(this.storage, repository.root);
  }

  private async setFavourites(repository: Repository, names: readonly string[]): Promise<void> {
    await this.storage.update(`${FAVOURITES_KEY}:${repository.root}`, [...new Set(names)]);
  }

  /** Every ref the popup lists, in one invocation. */
  private refsOf(repository: Repository): Promise<BranchRef[]> {
    return listBranchRefs(this.repositories.git, repository.root);
  }

  /**
   * Recently checked-out branches, most recent first (REQ-BRN-001).
   *
   * From the reflog, because "recent" means recently *used*, not recently committed to —
   * a branch someone checked out to look at is recent, and its newest commit may be old.
   */
  private recentOf(repository: Repository): Promise<string[]> {
    return recentBranches(this.repositories.git, repository.root);
  }

  /** When this repository last fetched, from `FETCH_HEAD` (REQ-BRN-007). */
  private async lastFetch(repository: Repository): Promise<Date | null> {
    try {
      const stat = await vscode.workspace.fs.stat(vscode.Uri.file(`${repository.gitDir}/FETCH_HEAD`));
      return new Date(stat.mtime);
    } catch {
      return null;
    }
  }

  /** One row, with its indicator and its favourite button. */
  private itemFor(ref: BranchRef, favourites: readonly string[], everFetched: boolean, indent = ''): BranchItem {
    // `null` when the branch has no upstream — nothing to say, rather than an empty
    // sentence to filter out afterwards.
    const summary = describeTracking(parseTrack(ref.track, ref.upstream), everFetched);
    const tracking = summary === null ? '' : localise(summary);
    const favourite = favourites.includes(ref.name);
    const item: BranchItem = {
      label: `${indent}${ref.current ? '$(check) ' : ''}${ref.name}`,
      description: rowDescription(ref, tracking),
      buttons: sectionOf(ref) === 'local' || ref.current
        ? [{
          iconPath: favourite ? this.star : this.unstar,
          tooltip: favourite ? vscode.l10n.t('Remove from favourites') : vscode.l10n.t('Add to favourites'),
        }]
        : [],
      ref,
      section: sectionOf(ref),
    };
    if (ref.upstream) item.detail = `tracks ${ref.upstream}`;
    return item;
  }

  private buildItems(
    refs: readonly BranchRef[],
    favourites: readonly string[],
    recent: readonly string[],
    everFetched: boolean,
  ): BranchItem[] {
    const groups = sectionsFor({
      refs,
      favourites,
      recent,
      showTags: this.showTags,
      favouritesOnly: this.favouritesOnly,
    });

    const items: BranchItem[] = [];
    for (const group of groups) {
      items.push({ label: group.label, kind: vscode.QuickPickItemKind.Separator });

      // REQ-BRN-004: prefix grouping applies within a section, not across them.
      if (this.grouped && (group.section === 'local' || group.section === 'remote')) {
        const tree = groupByPrefix(group.refs);
        for (const ref of tree.refs) items.push(this.itemFor(ref, favourites, everFetched));
        for (const node of tree.children) {
          items.push({ label: `${node.prefix}/`, kind: vscode.QuickPickItemKind.Separator });
          for (const ref of group.refs.filter((candidate) => candidate.name.startsWith(`${node.prefix}/`))) {
            items.push(this.itemFor(ref, favourites, everFetched, '    '));
          }
        }
        continue;
      }
      for (const ref of group.refs) items.push(this.itemFor(ref, favourites, everFetched));
    }
    return items;
  }

  /** REQ-BRN-001: the popup itself. */
  async show(repository?: Repository, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;

    const [refs, recent, fetchedAt] = await Promise.all([
      this.refsOf(target),
      this.recentOf(target),
      this.lastFetch(target),
    ]);

    const picker = vscode.window.createQuickPick<BranchItem>();
    picker.title = `Branches — ${target.identity.label}`;
    picker.placeholder = localise(lastFetchLabel(fetchedAt));
    picker.matchOnDescription = true;
    picker.matchOnDetail = true;

    const toggles = (): vscode.QuickInputButton[] => [
      {
        iconPath: new vscode.ThemeIcon(this.favouritesOnly ? 'star-full' : 'star-empty'),
        tooltip: this.favouritesOnly ? 'Show all branches' : 'Show only favourites',
      },
      {
        iconPath: new vscode.ThemeIcon(this.grouped ? 'list-tree' : 'list-flat'),
        tooltip: this.grouped ? 'Do not group by prefix' : 'Group by prefix',
      },
      {
        // Always the tag; `close` read as "remove". The list itself shows whether tags are in it.
        iconPath: new vscode.ThemeIcon('tag'),
        tooltip: this.showTags ? 'Hide tags' : 'Show tags',
      },
    ];

    const refresh = (): void => {
      picker.buttons = toggles();
      picker.items = this.buildItems(refs, this.favouritesOf(target), recent, fetchedAt !== null);
    };
    refresh();

    picker.onDidTriggerButton((button) => {
      const tooltip = button.tooltip ?? '';
      if (tooltip.includes('favourites')) this.favouritesOnly = !this.favouritesOnly;
      else if (tooltip.includes('prefix')) this.grouped = !this.grouped;
      else if (tooltip.includes('tags')) this.showTags = !this.showTags;
      refresh();
    });

    picker.onDidTriggerItemButton(async (event) => {
      const name = event.item.ref?.name;
      if (!name) return;
      const favourites = this.favouritesOf(target);
      await this.setFavourites(
        target,
        favourites.includes(name) ? favourites.filter((candidate) => candidate !== name) : [...favourites, name],
      );
      refresh();
    });

    const chosen = await new Promise<BranchItem | undefined>((resolve) => {
      picker.onDidAccept(() => resolve(picker.selectedItems[0]));
      picker.onDidHide(() => resolve(undefined));
      picker.show();
    });
    picker.dispose();

    if (chosen?.ref) await this.showActions(target, chosen.ref, page);
  }

  /** REQ-BRN-005 and REQ-BRN-006: the actions, with the reasons the disabled ones give. */
  private async showActions(repository: Repository, ref: BranchRef, page: Asking | undefined): Promise<void> {
    const context: BranchContext = {
      branch: ref.name,
      section: sectionOf(ref),
      currentBranch: repository.state.branch,
      upstream: ref.upstream,
      protectedBranch: isProtected(ref.name, protectedBranchPatterns(folderScope(repository))),
      // Another worktree holding a local branch disables Update.
      checkedOutInWorktree: sectionOf(ref) === 'local' ? await this.heldElsewhere(repository, ref.name) : null,
    };

    const items = BRANCH_ACTIONS
      // REQ-CMD-010: an action nothing implements yet is omitted, not shown disabled.
      // `showInLog` needs the log.
      .filter((action) => action.id !== 'showInLog')
      .map((action) => {
        const enablement = enablementOf(action, context);
        const item: vscode.QuickPickItem & { id: string; enabled: boolean } = {
          label: enablement.enabled
            ? actionLabel(action, ref.name, repository.state.branch)
            : `$(circle-slash) ${actionLabel(action, ref.name, repository.state.branch)}`,
          id: action.id,
          enabled: enablement.enabled,
        };
        // REQ-BRN-006: the reason travels with the row, so a disabled item teaches the
        // state rather than merely refusing.
        if (enablement.reason !== undefined) item.detail = localise(enablement.reason);
        return item;
      });

    const picked = await vscode.window.showQuickPick(items, {
      title: ref.name,
      placeHolder: vscode.l10n.t('Select a branch action'),
    });
    if (!picked) return;
    if (!picked.enabled) {
      void safeWindow.showWarningMessage(picked.detail ?? 'That action is not available here.');
      return;
    }
    await this.run(repository, ref, picked.id, page);
  }

  /** The other worktree that has `branch` checked out, or null (this one holding it is not another). */
  private async heldElsewhere(repository: Repository, branch: string): Promise<string | null> {
    const holder = worktreeHolding(await this.repositories.git.text(['worktree', 'list', '--porcelain'], { cwd: repository.root }), branch);
    return holder === null || samePath(holder, repository.root) ? null : holder;
  }

  private async git(repository: Repository, args: string[], what: string): Promise<boolean> {
    const run = () => this.repositories.git.run(args, { cwd: repository.root, intent: 'mutate' });
    const result = args[0] === 'pull' || args[0] === 'rebase' ? await runTaking(this.repositories, repository, what, run) : await run();
    await this.repositories.rescan();
    if (result.exitCode === 0) return true;
    // REQ-GIT-025: git's own words; a cancelled review page says nothing.
    if (!result.cancelled) void safeWindow.showErrorMessage(vscode.l10n.t('Could not {0}: {1}.', what, gitReason(result)));
    return false;
  }

  /**
   * REQ-LOG-121: the ref chips reach this, not a second copy of it.
   *
   * Public: the ten chip rows are thin commands over this one method, so
   * *Delete* from a chip is REQ-BRN-031's delete — unmerged detection, the commits, and the
   * offer to restore — rather than a `git branch -D` that looks the same until it matters.
   */
  async runAction(ref: BranchRef, id: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;
    await this.run(target, ref, id, page);
  }

  private async run(repository: Repository, ref: BranchRef, id: string, page: Asking | undefined): Promise<void> {
    const name = ref.name;
    switch (id) {
      case 'checkout':
        // REQ-BRN-020…024: tracking branches, diverged locals, detached HEAD, worktree
        // conflicts and a dirty tree are all this call's business now.
        await this.actions.checkout(name, repository, page);
        return;

      case 'newBranch':
        // REQ-BRN-010…013: the dialog with its six controls and live validation.
        await this.actions.create(name, repository, page);
        return;

      case 'checkoutAndRebase': {
        // What is current is asked of git, before the checkout. `repository.state` is the
        // last refresh's answer, and a refresh can land late, with the branch the user had out a moment before,
        // or after the checkout, with the picked one: then the rebase went onto the branch itself, a no-op that
        // said nothing (IT-BRN-005, sha256Reftable under load). A detached HEAD goes by its commit.
        const ask = async (args: string[]) => (await this.repositories.git.text(args, { cwd: repository.root })).trim();
        const onto = (await ask(['symbolic-ref', '--quiet', '--short', 'HEAD'])) || (await ask(['rev-parse', '--verify', 'HEAD']));
        // The dash refusal Checkout makes: `checkoutArgs` throws on one, as `notOptions`.
        if (name.startsWith('-')) {
          void safeWindow.showErrorMessage(vscode.l10n.t('Cannot check out {0}: it begins with "-", so git would read it as an option.', name));
          return;
        }
        // A local branch is switched to; a remote one is still checked out (detached).
        // `checkoutArgs`, so `--no-overwrite-ignore`: its own argv overwrote an ignored file the branch tracks.
        if (!(await this.git(repository, checkoutArgs({ ref: name, branch: ref.ref.startsWith('refs/heads/') }), vscode.l10n.t('check out {0}', name)))) return;
        await this.git(repository, ['rebase', '--end-of-options', onto], vscode.l10n.t('rebase {0} onto {1}', name, onto));
        return;
      }

      case 'rebaseCurrentOnto':
        // REQ-APL-010…013: the options, the published-commit guard, and the in-progress
        // indicator's continue/skip/abort behind it. WP-2.4 left this deliberately plain.
        await this.actions.rebase(name, repository, page);
        return;

      case 'mergeIntoCurrent':
        // REQ-APL-001…003: the seven options, already-merged detection, and abort.
        await this.actions.merge(name, repository, page);
        return;

      case 'pullUsingMerge':
      case 'pullUsingRebase': {
        const remotes = await this.repositories.git.remoteNames(repository.root);
        const args = pullIntoArgs(ref, id === 'pullUsingRebase', remotes);
        if (args) await this.git(repository, args, vscode.l10n.t('pull {0} into {1}', pullSource(ref) ?? name, repository.state.branch ?? 'HEAD'));
        // Refused because a name would reach git's fetch as an option; say which.
        else {
          const named = pullIntoOptionLike(ref, remotes);
          if (named !== null) void safeWindow.showErrorMessage(localise(optionLikeRefusal(named)));
        }
        return;
      }

      case 'update': {
        const tracked = await this.repositories.git.text(
          ['for-each-ref', '--format=%(upstream:remotename)%09%(upstream:remoteref)', '--end-of-options', `refs/heads/${name}`],
          { cwd: repository.root });
        const args = updateArgs(ref, tracked);
        if (Array.isArray(args)) await this.git(repository, args, vscode.l10n.t('update {0}', name));
        else if (args) void safeWindow.showErrorMessage(localise(localUpstreamRefusal(name, args.local)));
        return;
      }

      case 'rename': {
        const renamed = await safeWindow.showInputBox({
          title: vscode.l10n.t('Rename Branch {0}', name),
          value: name,
          validateInput: (value) => (value.trim() === '' ? 'A name is required' : undefined),
        });
        if (!renamed || renamed.trim() === name) return;
        await this.git(repository, ['branch', '-m', '--end-of-options', name, renamed.trim()], vscode.l10n.t('rename {0}', name));
        return;
      }

      case 'delete':
        // REQ-BRN-030…031: unmerged detection, the commits, and the offer to restore.
        await this.actions.remove(name, repository, page);
        return;

      case 'push':
        // The row's ref and repository are passed on, so the push is this local branch's, in this
        // repository (REQ-BRN-005; `pushedBranch`). Offered on local sections only (`BRANCH_ACTIONS`).
        await vscode.commands.executeCommand('gongjubao.push', { ...ref, root: repository.root }, page);
        return;

      /**
       * REQ-BRN-005.
       *
       * Both reached `gongjubao.compareWithBranch`, which compares **one file** with a
       * branch and takes an invocation rather than a ref — so from a branch row it fell
       * through to the active editor and then asked which branch was meant. What the action
       * means is the two branches, whole: REQ-DIF-042's multi-file review window, which
       * `compareVersions` already opens for two commits.
       *
       * Resolved to hashes here because that command reads two *hashes* as "compare these
       * two trees"; a branch name reaches its file path instead. `resolveRef` is the shared
       * one, so a ref that does not exist comes back empty and nothing is opened.
       */
      case 'compareWithCurrent': {
        const current = repository.state.branch ?? 'HEAD';
        const [left, right] = await Promise.all([
          resolveRef(this.repositories.git, repository.root, name),
          resolveRef(this.repositories.git, repository.root, current),
        ]);
        if (left === '' || right === '') {
          void safeWindow.showErrorMessage(
            vscode.l10n.t('Could not resolve {0} or {1} to compare them.', name, current));
          return;
        }
        if (left === right) {
          void safeWindow.showInformationMessage(
            vscode.l10n.t('{0} and {1} are the same commit, so there is nothing to compare.', name, current));
          return;
        }
        await vscode.commands.executeCommand('gongjubao.compareVersions', left, right);
        return;
      }

      case 'diffWithWorkingTree':
        // ponytail: still the file-versus-branch command, and still asks. The working tree is
        // not a commit, so REQ-DIF-042's two-commit review window does not take it — this
        // wants a review surface over `git diff <branch>` that nothing here builds yet, and
        // inventing one from a menu row is how a second diff path gets born.
        await vscode.commands.executeCommand('gongjubao.compareWithBranch', name);
        return;

      case 'newWorktree': {
        const path = await safeWindow.showInputBox({
          title: vscode.l10n.t('New Worktree from {0}', name),
          prompt: vscode.l10n.t('Path for the new worktree'),
          validateInput: (value) => (value.trim() === '' ? 'A path is required' : undefined),
        });
        if (!path) return;
        await this.git(repository, ['worktree', 'add', '--end-of-options', path.trim(), name], vscode.l10n.t('create the worktree'));
        return;
      }

      default:
        this.output.warn(`No handler for branch action ${id}.`);
    }
  }
}
