import * as vscode from 'vscode';
import { EXEMPT } from '../core/review/scope';
import {
  branchNameProblem, fixBranchName, nameBoxWrite, type NameBox, suggestPrefixes, createArgs, createTitle, unsetUpstreamArgs, overwriteDetail,
  type CreateRequest,
} from '../core/branches/create';
import { localise } from '../l10n';
import { sectionOf, type BranchRef } from '../core/branches/popup';
import { listBranchRefs } from '../git/operations';
import { gitReason } from '../core/git/delimited';
import type { Repository, RepositoryManager } from '../repository/manager';
import { safeWindow, shownMessage } from '../notify/messages';
import type { Asking } from '../core/question';
import { askEither, changedMeanwhile } from '../notify/question';
import { revisionNow, runUnchanged, unchanged, type Same } from '../commit/files-now';
import { keptRef } from '../core/repository/kept-refs';
import { notOptions } from '../core/git/invocation';

/**
 * Creating a branch (REQ-BRN-010…013).
 *
 * The validation is the requirement's centre: REQ-BRN-011 wants it live, before any git
 * command, with a distinct message per condition. `validateInput` is exactly that hook —
 * it runs on every keystroke and shows the message under the box, and nothing has been
 * spawned by the time it does.
 */
export class BranchCreator {
  constructor(private readonly repositories: RepositoryManager) {}

  private refsOf(repository: Repository): Promise<BranchRef[]> {
    return listBranchRefs(this.repositories.git, repository.root);
  }

  /** REQ-BRN-010: in a multi-root workspace, which root — including "All". */
  private async pickRoots(): Promise<Repository[] | undefined> {
    const all = this.repositories.all;
    if (all.length <= 1) return all.slice(0, 1);

    const ALL = 'All';
    const picked = await vscode.window.showQuickPick(
      [ALL, ...all.map((repository) => repository.identity.label)],
      { title: vscode.l10n.t('Create the branch in'), placeHolder: vscode.l10n.t('Select a root') },
    );
    if (!picked) return undefined;
    return picked === ALL ? [...all] : all.filter((repository) => repository.identity.label === picked);
  }

  /**
   * REQ-BRN-010 and REQ-BRN-013: the dialog, and where the branch starts from.
   *
   * `startPoint` is a branch, a tag or a hash — REQ-BRN-013 requires creation to be
   * invocable from any of them, and the title says which.
   */
  /**
   * `repository` widened to *several* for REQ-BRN-071.
   *
   * The multi-root path already existed — `pickRoots` returns a list and everything below
   * creates in each of them — and the only thing missing was a way for a caller to say which
   * roots without being asked. A selection in the changes tree spanning two repositories is
   * exactly that caller: it already knows, and being asked again would be the extension
   * pretending not to have been told.
   */
  async create(startPoint?: string, repository?: Repository | readonly Repository[], page?: Asking): Promise<void> {
    const given = repository === undefined ? undefined : Array.isArray(repository) ? repository : [repository];
    const roots = given && given.length > 0 ? given : given ? [] : await this.pickRoots();
    if (!roots || roots.length === 0) return;

    // Names are validated against the *first* root's refs. With "All" chosen, a name that
    // collides in one root and not another is caught when that root refuses — and git's
    // own message names the root, which is more use than a pre-emptive guess.
    const primary = roots[0] as Repository;
    const refs = await this.refsOf(primary);
    const existing = refs.filter((ref) => sectionOf(ref) === 'local' || ref.current).map((ref) => ref.name);
    const remotes = refs
      .filter((ref) => sectionOf(ref) === 'remote')
      .map((ref) => ref.name.slice(ref.name.indexOf('/') + 1));

    const name = await this.askName(startPoint, existing, remotes);
    if (name === undefined) return;

    const request = await this.askOptions(name, startPoint);
    if (!request) return;

    const done: string[] = [];
    for (const root of roots) {
      const overwrite = request.overwrite ? await this.mayOverwrite(root, request, page) : { old: null, same: async () => true };
      if (overwrite === null) continue;
      const result = overwrite === 'changed' ? null : await runUnchanged(this.repositories.git, createArgs(request), { cwd: root.root }, overwrite.same);
      if (result === null || overwrite === 'changed') {
        changedMeanwhile(vscode.l10n.t('Move Branch'), { repository: root.identity.label, done });
        break;
      }
      // Cancel on a root's review page stops the other roots too, and is not an error.
      if (result.cancelled) break;
      if (result.exitCode !== 0) {
        void safeWindow.showErrorMessage(
          vscode.l10n.t('Could not create {0} in {1}: {2}.', request.name, root.identity.label, gitReason(result)),
        );
        continue;
      }
      done.push(root.identity.label);
      if (request.track === false) {
        await this.repositories.git.run(unsetUpstreamArgs(request.name), { cwd: root.root, intent: 'mutate' });
      }
      if (overwrite.old !== null) void this.offerUndoMove(root, request.name, request.startPoint ?? 'HEAD', overwrite.old);
    }
    await this.repositories.rescan();
  }

  /**
   * REQ-BRN-011, REQ-BRN-012: the name, in one box. What is typed is the branch
   * name, and Enter goes on with it; the prefixes this repository already uses are rows under it,
   * and one arrowed to and picked is put in front of the typed text. A prefix pick came first
   * before, and a name typed into it was a filter that matched no item, so Enter closed it without
   * a word.
   *
   * The rows never change while typing, and none can match the typed text (each label is an icon,
   * the text in the description): VS Code then keeps them in their order and focuses the first, the
   * typed name, after every key. Rows rebuilt per key raced the keys: an Enter or a Down reached a
   * list that the next rebuild replaced, and `fix` took `bugfix/`, `fea` Down Enter took `fea`
   * (E2E-BRN-012). REQ-BRN-011's check runs on every key and its message is the box's prompt; Enter
   * on a name it refuses keeps the box open. An existing name is said and goes on: the next step's
   * Overwrite is for it, and the input box before refused it, so Overwrite could not be reached.
   */
  private askName(startPoint: string | undefined, existing: readonly string[], remotes: readonly string[]): Promise<string | undefined> {
    interface Item extends vscode.QuickPickItem { readonly prefix?: string }
    const prefixes = suggestPrefixes(existing, '');
    const problem = (value: string): string | undefined => {
      const found = branchNameProblem(value, { existing, remotes });
      return found === null ? undefined : localise(found);
    };
    const refused = (value: string): boolean => problem(value) !== undefined && !existing.includes(value.trim());
    const ask = vscode.l10n.t('Branch Name');
    const picker = vscode.window.createQuickPick<Item>();
    picker.title = localise(createTitle(startPoint ?? null));
    picker.placeholder = prefixes.length > 0
      ? vscode.l10n.t('Type the branch name, or arrow down to a prefix to put in front of it')
      : vscode.l10n.t('Type the branch name');
    picker.prompt = shownMessage(ask);
    picker.items = [
      { label: '$(git-branch)', description: vscode.l10n.t('New branch with the name typed above'), alwaysShow: true },
      ...prefixes.map((prefix) => ({ label: '$(symbol-folder)', description: prefix, alwaysShow: true, prefix })),
    ];
    return new Promise<string | undefined>((resolve) => {
      // REQ-BRN-014: what git would refuse is rewritten in the box as it is typed; what
      // only a name still being typed breaks (`trail.`, `feature/`) waits for Enter, said in the prompt.
      // A rewrite lands a round trip after its key and replaces what the box holds then;
      // `nameBoxWrite` puts back the keys it replaced.
      const box: NameBox = { last: '', pending: null };
      picker.onDidChangeValue((typed) => {
        const value = fixBranchName(typed);
        const write = nameBoxWrite(box, typed);
        if (write !== undefined) picker.value = write;
        const accepted = fixBranchName(value, true);
        picker.prompt = shownMessage(value.trim() === '' ? ask : problem(accepted)
          ?? (accepted === value ? ask : vscode.l10n.t('Will be created as {0}', accepted)));
      });
      picker.onDidAccept(() => {
        const typed = fixBranchName(picker.value, true).trim();
        const prefix = picker.selectedItems[0]?.prefix;
        if (prefix !== undefined) {
          const rest = prefixes.find((each) => typed.startsWith(each));
          // ponytail: the prefix reaches the box a round trip after Enter; keys typed in that time are
          // lost (E2E-BRN-012 waits for it). Upgrade path: none in this API, short of no prefix rows.
          box.pending = null; // the prefix's write replaces any rewrite on its way
          picker.value = prefix + (rest === undefined ? typed : typed.slice(rest.length));
          picker.prompt = shownMessage(problem(picker.value) ?? ask);
          picker.activeItems = picker.items.slice(0, 1);
          return;
        }
        if (refused(typed)) {
          picker.prompt = shownMessage(problem(typed) ?? ask);
          return;
        }
        resolve(typed);
        picker.hide();
      });
      picker.onDidHide(() => {
        resolve(undefined);
        picker.dispose();
      });
      picker.show();
    });
  }

  /**
   * Moving an existing branch asks first,
   * naming its tip and the commits only it holds, and keeps the tip under refs/gongjubao/branch/.
   * No branch of that name here, or one already at the start point: nothing to ask. Null is Cancel, or no copy of the tip.
   */
  private async mayOverwrite(root: Repository, request: CreateRequest, page: Asking | undefined): Promise<{ old: string | null; same: Same } | 'changed' | null> {
    const git = this.repositories.git;
    const answer = async (...args: string[]) => (await git.textOrNull(args, { cwd: root.root }))?.trim() || null;
    const ref = `refs/heads/${request.name}`;
    const start = request.startPoint ?? 'HEAD';
    const tips = () => Promise.all([ref, `${start}^{commit}`].map((each) => answer('rev-parse', '--verify', '-q', '--end-of-options', each)));
    const target = await revisionNow(git, root.root, start);
    const [old = null, onto = null] = await tips();
    // The old tip is compared without what the page named: the copy that is kept, and Undo, have this one. A branch that is at the
    // start point gets no copy, so for it the start point is compared in this way too.
    const same: Same = async (seen) => await answer('rev-parse', '--verify', '-q', '--end-of-options', ref) === old && unchanged(target, await revisionNow(git, root.root, start), old !== null && old === onto ? undefined : seen);
    if (old === null || old === onto) return { old: null, same };
    const short = await answer('rev-parse', '--short', old) ?? old.slice(0, 12);
    const subject = await answer('log', '-1', '--format=%s', old) ?? '';
    // `--exclude` is relative to refs/heads/ for --branches (measured: the full name excluded nothing),
    // and a branch name cannot hold a glob character, so it matches only itself.
    const lost = ((await git.textOrNull(['log', '--format=%s', '-z', old, '--not', `--exclude=${request.name}`, '--branches', '--end-of-options', start], { cwd: root.root })) ?? '')
      .split('\0').filter((subject) => subject !== '');
    const MOVE = vscode.l10n.t('Move Branch');
    const picked = await askEither(page, {
      repository: { git, root: root.root },
      message: vscode.l10n.t('Move the branch {0} to {1}?', request.name, start),
      detail: localise(overwriteDetail(short, subject, lost)), buttons: [MOVE],
    });
    if (picked !== MOVE) return null;
    if (!(await same())) return 'changed';
    // The copy under refs/gongjubao/ is unattended, as conflicts' backups are (reviewfix 3): the move after it is reviewed.
    const kept = await git.run(['update-ref', '--end-of-options', keptRef('branch', Date.now(), old), old], { cwd: root.root, intent: 'mutate', review: EXEMPT.backupRefs });
    if (kept.exitCode !== 0 && !kept.cancelled) void safeWindow.showErrorMessage(vscode.l10n.t('Could not {0}: {1}.', vscode.l10n.t('keep the tip of {0}', request.name), gitReason(kept)));
    return kept.exitCode === 0 ? { old, same } : null;
  }

  /**
   * The move said, with Undo, like Delete Tag. Undo puts the old tip back
   * only while the branch is still where the move put it; the current branch by `reset --keep`, so its
   * tree follows (and git refuses over a local change in the way); another by `branch --force`, which
   * refuses a branch checked out in another worktree.
   *
   * ponytail: the "still where it was moved" check is a read before the write, not an old-value check
   * in the write; a move in the instant between them is not seen.
   */
  private async offerUndoMove(root: Repository, name: string, start: string, old: string): Promise<void> {
    const git = this.repositories.git;
    const answer = async (...args: string[]) => (await git.textOrNull(args, { cwd: root.root }))?.trim() || null;
    const moved = await answer('rev-parse', '--verify', '-q', '--end-of-options', `refs/heads/${name}`);
    const undo = vscode.l10n.t('Undo');
    const picked = await safeWindow.showInformationMessage(vscode.l10n.t('Moved the branch {0} to {1}.', name, start), undo);
    if (picked !== undo || moved === null) return;
    if (await answer('rev-parse', '--verify', '-q', '--end-of-options', `refs/heads/${name}`) !== moved) {
      void safeWindow.showWarningMessage(vscode.l10n.t('The branch {0} has moved since, so it was not put back.', name));
      return;
    }
    const current = await answer('symbolic-ref', '-q', 'HEAD') === `refs/heads/${name}`;
    const result = await git.run(current ? ['reset', '--keep', ...notOptions(old), '--'] : ['branch', '--force', '--end-of-options', name, old], { cwd: root.root, intent: 'mutate' });
    await this.repositories.rescan();
    if (result.exitCode !== 0 && !result.cancelled) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not {0}: {1}.', vscode.l10n.t('put back the branch {0}', name), gitReason(result)));
    }
  }

  /** REQ-BRN-010's remaining four controls. */
  private async askOptions(name: string, startPoint?: string): Promise<CreateRequest | undefined> {
    const CHECKOUT = 'Check out after creating';
    const TRACK = 'Set tracking branch';
    const UNSET = 'Unset upstream branch';
    const OVERWRITE = 'Overwrite an existing branch of this name';

    const picked = await vscode.window.showQuickPick(
      [
        { label: CHECKOUT, picked: true, detail: 'Switch to the new branch once it exists' },
        { label: TRACK, detail: `Track ${startPoint ?? 'the current branch'}` },
        { label: UNSET, detail: 'Create it with no upstream, whatever it would inherit' },
        { label: OVERWRITE, detail: 'Move an existing branch of this name instead of refusing' },
      ],
      {
        title: vscode.l10n.t('New Branch {0}', name),
        canPickMany: true,
        placeHolder: vscode.l10n.t('Select options'),
      },
    );
    if (!picked) return undefined;

    const chosen = new Set(picked.map((item) => item.label));
    if (chosen.has(TRACK) && chosen.has(UNSET)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Set tracking branch and Unset upstream branch contradict each other.'));
      return undefined;
    }

    const request: CreateRequest = { name };
    if (startPoint) request.startPoint = startPoint;
    if (chosen.has(CHECKOUT)) request.checkout = true;
    if (chosen.has(TRACK)) request.track = true;
    if (chosen.has(UNSET)) request.track = false;
    if (chosen.has(OVERWRITE)) request.overwrite = true;
    return request;
  }
}
