import * as vscode from 'vscode';
import { EXEMPT } from '../core/review/scope';
import {
  createTagArgs, deleteTagArgs, deleteRemoteTagArgs, pushTagArgs, tagListArgs, parseTags,
  remoteBranchOf, deleteRemoteBranchArgs, isRemoteDefaultBranch, remoteHeadArgs,
  remoteDefaultRefusal, remoteDeletePrompt, remoteDeleteManyPrompt, orphanedBy, remoteRefFor, noRemoteHeadDetail,
  remoteBranchMoved, remoteTagMoved, replaceTagArgs, parseRemotes, remotePickItem, addRemoteArgs, renameRemoteArgs, setRemoteUrlArgs, removeRemoteArgs,
  pruneDryRunArgs, pruneArgs, parsePruneDryRun,
  worktreeListArgs, parseWorktrees, removeWorktreeArgs, pruneWorktreesArgs, worktreeLosses, keptWorktreeRef,
  worktreeRemovalProblem, nestedKind, nestedCandidates, nestedLine, nestedRefusal, nestedKeptLine, lossySubmoduleLine, unpushedArgs,
  type Worktree, type NestedRepository,
} from '../core/branches/manage';
import { editedUrl, redactUrls } from '../core/git/redact';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { resolveGitdirPointer } from '../core/repository/gitdir';
import { branchListArgs, parseBranchRefs } from '../core/branches/popup';
import { localise } from '../l10n';
import { message, type Message } from '../core/l10n/message';
import { forceRefusal } from '../core/sync/push';
import { gitReason } from '../core/git/delimited';
import type { WorktreePage } from './worktree-page';
import { gitVersionAt } from './worktree-create';
import { fillSubmodules, isInterrupted, submodulesToFill } from './submodules';
import { gitlinks } from '../core/branches/submodules';
import { defaultPath, nestedAddArgs, shown } from '../core/branches/worktree-create';
import { resolveAt } from '../core/repository/discovery';
import { nodeFileSystem } from '../repository/filesystem';
import type { Repository, RepositoryManager } from '../repository/manager';
import { abortOn, refuseWhenUntrusted, resolveRepository } from '../git/operations';
import { gitProgress, safeWindow, viewProgress } from '../notify/messages';
import type { Asking } from '../core/question';
import { askEither, changedMeanwhile, onOneLine, titled } from '../notify/question';
import { changedPaths, contentsNow, headNow, remotesNow, runUnchanged, unchanged, type Same } from '../commit/files-now';
import { isFullOid } from '../core/git/object-id';
import { keptRef } from '../core/repository/kept-refs';
import { refusedTransport } from '../core/git/new-repository';
import { refusedCloneUrl } from '../core/git/scalar';
import { isWithin } from '../core/workspace/paths';

const DELETE_ON_REMOTE = 'Delete on Remote';
const DELETE_WORKTREE = 'Delete Worktree';

/**
 * Tags, remotes, worktrees and all-roots operations (REQ-BRN-040…041, 050…051, 060…063, 070).
 *
 * The theme, again, is that a destructive act names what it will destroy first: a tag
 * deleted on a remote is a separate confirmation naming the remote, a prune lists what it
 * would remove before removing it, and the worktree this window has open is refused rather
 * than attempted.
 */
/** The path with its symbolic links resolved, or as given when it does not exist (a gone worktree). */
const real = (path: string): Promise<string> => realpath(path).catch(() => path);

/** The worktree that a record of the common directory names, its links resolved when it is there; '' when it names none. */
async function worktreeOf(record: string): Promise<string> {
  // With `--relative-paths` (git 2.48 and later) the file is relative to the record.
  const written = (nodeFileSystem.readFile(join(record, 'gitdir')) ?? '').trim();
  return written === '' ? '' : real(resolve(record, written).replace(/\/\.git$/, ''));
}

/** What deleting a worktree costs, and what its question or its refusal says. */
interface Removal {
  worktree: Worktree;
  nested: NestedRepository[];
  /** Another window fills it, or a fill of it stopped before its end. */
  held: boolean;
  /** Its submodules whose checkout stopped half way. */
  halfFilled: ReadonlySet<string>;
  /** Its checkout never finished: no file is in it. */
  unfinished: boolean;
  /** It has changes that git does not delete. */
  dirty: boolean;
  /** The ignored files in its submodules and its nested worktrees, which its own status does not list. */
  ignored: string[];
  status: string;
  stops: NestedRepository[];
  stores: string[];
  unreachable: string | null;
  /** All of this as one value, to compare after the answer. */
  whole: string;
  /** The same without the lock and without what is at these nested worktrees, which go first. */
  without(worktrees: readonly string[]): string;
}

export class BranchManagement {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly output: vscode.LogOutputChannel,
    /** REQ-BRN-064: Create Worktree's page. */
    private readonly worktreePage: WorktreePage,
  ) {}

  /** REQ-EDT-054: the one that was named, or the one the user picks — never the first. */
  private target(repository?: Repository): Promise<Repository | undefined> {
    return resolveRepository(this.repositories, repository);
  }

  /** `asked`: the question before it, whose answer counts only while `same` holds; `changed` says that it does not. */
  private async mutate(
    repository: Repository, args: string[], what: string, review?: typeof EXEMPT.backupRefs,
    /** `moved`: said when git refused because the ref on the remote is not at the commit that the command names. */
    asked?: { same: Same; changed: () => void; moved?: Message },
  ): Promise<boolean> {
    const result = await runUnchanged(this.repositories.git, args, { cwd: repository.root, ...(review ? { review } : {}) }, asked?.same ?? (async () => true));
    await this.repositories.rescan();
    if (result === null) {
      asked?.changed();
      return false;
    }
    if (result.exitCode === 0) return true;
    if (!result.cancelled) {
      void safeWindow.showErrorMessage(asked?.moved && forceRefusal(result.stderr) ? localise(asked.moved) : vscode.l10n.t('Could not {0}: {1}.', what, gitReason(result)));
    }
    return false;
  }

  // --- Tags (REQ-BRN-040, REQ-BRN-041) -------------------------------------------------

  /** REQ-BRN-040: the message is what makes it annotated, as git and the dialog both say. */
  async createTag(commit?: string, repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;

    const name = await safeWindow.showInputBox({
      title: vscode.l10n.t('New Tag'),
      prompt: vscode.l10n.t('Tag Name'),
      validateInput: (value) => (value.trim() === '' ? 'A tag name is required' : undefined),
    });
    if (!name) return;

    const message = await safeWindow.showInputBox({
      title: vscode.l10n.t('New Tag {0}', name.trim()),
      prompt: vscode.l10n.t('Message — if this is not empty, an annotated tag is created'),
      placeHolder: vscode.l10n.t('Leave empty for a lightweight tag'),
    });
    if (message === undefined) return;

    const request = { name: name.trim(), ...(commit ? { commit } : {}), ...(message.trim() ? { message } : {}) };
    if (await this.mutate(target, createTagArgs(request), vscode.l10n.t('create the tag {0}', name.trim()))) {
      this.output.info(`Created ${message.trim() ? 'annotated' : 'lightweight'} tag ${name.trim()}.`);
    }
  }

  /** REQ-BRN-041: local and remote deletion are separate acts with separate confirmations. */
  async manageTags(repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;

    const listed = await this.repositories.git.records(tagListArgs(), { cwd: target.root });
    if (listed.exitCode !== 0) {
      void safeWindow.showErrorMessage(
        vscode.l10n.t('Could not list tags: {0}.', gitReason(listed)),
      );
      return;
    }
    const tags = parseTags(listed.records);
    if (tags.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('This repository has no tags.'));
      return;
    }

    const picked = await vscode.window.showQuickPick(
      tags.map((tag) => {
        const item: vscode.QuickPickItem & { tag: typeof tag } = {
          label: tag.name,
          description: tag.annotated ? 'annotated' : 'lightweight',
          tag,
        };
        if (tag.message) item.detail = tag.message;
        return item;
      }),
      {
        title: vscode.l10n.t('Tags — {0}', target.identity.label),
        placeHolder: vscode.l10n.t('Select a tag'),
      },
    );
    if (!picked) return;

    const DELETE = 'Delete Locally';
    const DELETE_REMOTE = 'Delete on a Remote';
    const PUSH = 'Push to a Remote';
    const action = await vscode.window.showQuickPick([PUSH, DELETE, DELETE_REMOTE], {
      title: picked.tag.name,
    });
    if (!action) return;

    if (action === DELETE) {
      // Local only. The acceptance is explicit that this does not touch the remote.
      await this.deleteTagKept(target, picked.tag.name);
      return;
    }

    const remote = await this.pickRemote(target);
    if (!remote) return;

    if (action === PUSH) {
      await this.pushTagAsking(target, remote, picked.tag.name, page);
      return;
    }

    const ref = `refs/tags/${picked.tag.name}`;
    const now = () => remotesNow(this.repositories.git, target.root, [ref]);
    const asked = await now();
    const confirmed = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      ...titled(vscode.l10n.t('Delete tag {0} on {1}?', picked.tag.name, remote), vscode.l10n.t('Everyone who has fetched it keeps their copy, and everyone who has not will never see it.')),
      buttons: [DELETE_ON_REMOTE],
    });
    if (confirmed !== DELETE_ON_REMOTE) return;
    await this.mutate(target, deleteRemoteTagArgs(remote, picked.tag.name, asked?.[ref] ?? ''), vscode.l10n.t('delete the tag {0} on {1}', picked.tag.name, remote), undefined,
      { same: async () => unchanged(asked, await now()), changed: () => changedMeanwhile(DELETE_ON_REMOTE), moved: remoteTagMoved(remote, picked.tag.name) });
  }

  /**
   * REQ-LOG-121: the tag chip's two rows, acting on the tag they were opened on.
   *
   * `manageTags` is the picker; these are the same two operations with the question already
   * answered. The delete is local, as REQ-BRN-041's acceptance requires — deleting it on a
   * remote is the third row of `manageTags` and stays a separate act.
   */
  async deleteTag(name: string, repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    await this.deleteTagKept(target, name);
  }

  async pushTag(name: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    const remote = await this.pickRemote(target);
    if (!remote) return;
    await this.pushTagAsking(target, remote, name, page);
  }

  private async revParse(target: Repository, ...args: string[]): Promise<string | null> {
    return (await this.repositories.git.textOrNull(['rev-parse', '--verify', '-q', ...args], { cwd: target.root }))?.trim() || null;
  }

  /**
   * No question, but the tag's object is kept
   * under refs/gongjubao/tag/ first, so Undo puts the same tag back, annotation and all.
   */
  private async deleteTagKept(target: Repository, name: string): Promise<void> {
    const object = await this.revParse(target, '--end-of-options', `refs/tags/${name}`);
    if (object === null) {
      // Gone meanwhile: git says so.
      await this.mutate(target, deleteTagArgs(name), vscode.l10n.t('delete the tag {0}', name));
      return;
    }
    const short = await this.revParse(target, '--short', '--end-of-options', `${object}^{commit}`) ?? object.slice(0, 12);
    // The copy under refs/gongjubao/ is unattended, as conflicts' backups are (reviewfix 3): the delete after it is reviewed.
    if (!(await this.mutate(target, ['update-ref', '--end-of-options', keptRef('tag', Date.now(), object), object], vscode.l10n.t('keep the tag {0}', name), EXEMPT.backupRefs))) return;
    if (!(await this.mutate(target, deleteTagArgs(name), vscode.l10n.t('delete the tag {0}', name)))) return;
    const undo = vscode.l10n.t('Undo');
    void safeWindow.showInformationMessage(vscode.l10n.t('Deleted the tag {0} ({1}).', name, short), undo).then(async (picked) => {
      if (picked !== undo) return;
      // Only if no tag of that name was made since: said, and the write checks
      // it again, since update-ref's empty old value means "must not exist".
      if (await this.revParse(target, '--end-of-options', `refs/tags/${name}`) !== null) {
        void safeWindow.showWarningMessage(vscode.l10n.t('A tag {0} was made since, so the deleted one was not restored.', name));
        return;
      }
      await this.mutate(target, ['update-ref', '--end-of-options', `refs/tags/${name}`, object, ''], vscode.l10n.t('restore the tag {0}', name));
    });
  }

  /**
   * A push that would replace the remote's tag asks first, naming both commits, and then
   * replaces only the tag it was shown (a lease on its object, measured on git 2.56: a stale lease
   * is refused). A tag the remote lacks, or already has, is pushed without a question or a force.
   */
  private async pushTagAsking(target: Repository, remote: string, name: string, page: Asking | undefined): Promise<void> {
    const pushed = () => remotesNow(this.repositories.git, target.root, [`refs/tags/${name}`]);
    const asked = await pushed();
    const local = await this.revParse(target, '--end-of-options', `refs/tags/${name}`);
    const listed = await this.repositories.git.textOrNull(['ls-remote', '--tags', '--end-of-options', remote, `refs/tags/${name}`, `refs/tags/${name}^{}`], { cwd: target.root });
    const lines = (listed ?? '').split('\n').map((line) => line.split('\t'));
    const there = lines.find((line) => line[1] === `refs/tags/${name}`)?.[0];
    if (local === null || listed === null || there === undefined || there === local) {
      await this.mutate(target, pushTagArgs(remote, name), vscode.l10n.t('push the tag {0}', name));
      return;
    }
    const thereCommit = lines.find((line) => line[1] === `refs/tags/${name}^{}`)?.[0] ?? there;
    // The remote's commit may not be here: then its own abbreviation.
    const old = await this.revParse(target, '--short', '--end-of-options', thereCommit) ?? thereCommit.slice(0, 12);
    const now = await this.revParse(target, '--short', '--end-of-options', `${local}^{commit}`) ?? local.slice(0, 12);
    const REPLACE = vscode.l10n.t('Replace Tag');
    const picked = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      message: vscode.l10n.t('Replace the tag {0} on {1}?', name, remote), detail: vscode.l10n.t('It points to {0} there and will point to {1}.', old, now), buttons: [REPLACE],
    });
    if (picked !== REPLACE) return;
    await this.mutate(target, replaceTagArgs(remote, name, there), vscode.l10n.t('push the tag {0}', name), undefined,
      { same: async (seen) => unchanged(asked, await pushed(), seen), changed: () => changedMeanwhile(REPLACE) });
  }

  // --- Deleting a remote branch (REQ-BRN-033) ------------------------------------------

  /**
   * Delete a branch **on the remote**, which REQ-BRN-031 had no way to reach.
   *
   * REQ-BRN-031 offers remote deletion only as a follow-up to deleting the local branch, so
   * a remote branch with no local counterpart — which is every remote branch the user has
   * not checked out — could not be deleted at all. This is that gap, and it is deliberately
   * louder than the local delete: there is no restore behind it.
   */
  async deleteRemoteBranch(name: string, repository?: Repository, page?: Asking): Promise<void> {
    return this.deleteRemoteBranches([name], repository, page);
  }

  /**
   * Several remote branches, one question listing them all. A name that is no remote's
   * branch, or is its remote's default, is refused by name before the question and left out of it.
   */
  async deleteRemoteBranches(names: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target || names.length === 0) return;

    const remotes = (await this.remotesOf(target)).map((remote) => remote.name);
    const locals = async () => parseBranchRefs((await this.repositories.git.records(branchListArgs(), { cwd: target.root })).records)
      .filter((ref) => ref.ref.startsWith('refs/heads/'))
      .map((ref) => ({ name: ref.name, upstream: ref.upstream }));

    const doomed: { name: string; branch: { remote: string; branch: string }; orphaned: string[]; headless: boolean; expected: string; same: Same }[] = [];
    for (const name of names) {
      const split = remoteBranchOf(name, remotes);
      // The remote's own branch, by inverting remote.<r>.fetch; the split name is only the
      // remote-tracking ref's, and under another refspec the two differ.
      const fetch = split ? (await this.repositories.git.textOrNull(['config', '--get-all', '--end-of-options', `remote.${split.remote}.fetch`], { cwd: target.root })) ?? '' : '';
      const mapped = split ? remoteRefFor(`refs/remotes/${name}`, fetch) : null;
      if (!split || !mapped) {
        void safeWindow.showErrorMessage(
          vscode.l10n.t('{0} does not name a branch on any of this repository\'s remotes.', name));
        continue;
      }
      const branch = { remote: split.remote, branch: mapped.slice('refs/heads/'.length) };

      // REQ-BRN-033's constraint, checked before the network call. The server refuses it too —
      // "refusing to delete the current branch: refs/heads/main" — and that is a raw error
      // where this is a sentence.
      let head = '';
      const symbolic = await this.repositories.git.run(remoteHeadArgs(branch.remote), {
        cwd: target.root,
        // A remote with no recorded HEAD is the ordinary case, not a failure: `git remote
        // set-head` is what writes it and nothing runs it for the user.
        probe: true,
        onStdout: (chunk) => (head += chunk),
      });
      const headTarget = symbolic.exitCode === 0 && head.trim() !== '' ? head.trim() : null;
      if (isRemoteDefaultBranch(split, headTarget)) {
        void safeWindow.showErrorMessage(localise(remoteDefaultRefusal(branch)));
        continue;
      }
      // The branches that the question names are read with what is compared: one that tracks this branch later is a change too.
      const now = async () => {
        const orphaned = orphanedBy(split, await locals());
        const is = await remotesNow(this.repositories.git, target.root, [`refs/remotes/${name}`, ...orphaned.map((each) => `refs/heads/${each}`)]);
        return { orphaned, is };
      };
      const asked = await now();
      doomed.push({ name, branch, orphaned: asked.orphaned, headless: headTarget === null, expected: asked.is?.[`refs/remotes/${name}`] ?? '', same: async () => unchanged(asked.is, (await now()).is) });
    }
    if (doomed.length === 0) return;

    const headless = [...new Set(doomed.filter((each) => each.headless).map((each) => each.branch.remote))];
    const many = doomed.length > 1 ? remoteDeleteManyPrompt(doomed.map((each) => ({ target: each.branch, orphaned: each.orphaned }))) : null;
    const detail = [...(many?.detail ?? []), ...headless.map(noRemoteHeadDetail)].map(localise);
    const { title, text } = many ?? remoteDeletePrompt(doomed[0]!.branch, doomed[0]!.orphaned);
    const { message: says } = titled(localise(title), localise(text));
    const confirmed = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      message: says, detail: detail.join(many ? '\n' : '\n\n'),
      page: { title: localise(title), text: [localise(text), ...(many ? [] : detail)].join('\n\n'), list: many ? detail : [] },
      buttons: [DELETE_ON_REMOTE],
    });
    if (confirmed !== DELETE_ON_REMOTE) return;

    // One command each. Measured: it takes the remote-tracking ref with it, so no prune follows —
    // a second command here would be one more chance to fail after the destructive half had
    // already succeeded.
    for (const { name, branch, expected, same } of doomed) {
      const changed = () => void safeWindow.showErrorMessage(vscode.l10n.t('{0} was not deleted: it changed after the question. Delete it again to see what it is now.', name));
      if (await this.mutate(target, deleteRemoteBranchArgs(branch, expected), vscode.l10n.t('delete the remote branch {0}', name), undefined, { same, changed, moved: remoteBranchMoved(branch) })) {
        this.output.info(`Deleted ${branch.branch} on ${branch.remote}.`);
      }
    }
  }

  // --- Remotes (REQ-BRN-050, REQ-BRN-051) ----------------------------------------------

  private async remotesOf(repository: Repository): Promise<ReturnType<typeof parseRemotes>> {
    return parseRemotes(await this.repositories.git.text(['remote', '-v'], { cwd: repository.root }));
  }

  private async pickRemote(repository: Repository): Promise<string | undefined> {
    const remotes = await this.remotesOf(repository);
    if (remotes.length === 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} has no remotes.', repository.identity.label));
      return undefined;
    }
    if (remotes.length === 1) return remotes[0]?.name;
    return vscode.window.showQuickPick(remotes.map((remote) => remote.name), { title: vscode.l10n.t('Remote') });
  }

  /** REQ-BRN-050: list with both URLs, and add, rename, edit or remove. */
  async manageRemotes(repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;

    const remotes = await this.remotesOf(target);
    const ADD = '$(add) Add a remote…';
    const picked = await vscode.window.showQuickPick(
      [
        { label: ADD },
        ...remotes.map((remote): vscode.QuickPickItem => remotePickItem(remote)),
      ],
      { title: vscode.l10n.t('Git Remotes — {0}', target.identity.label) },
    );
    if (!picked) return;

    if (picked.label === ADD) {
      const name = await safeWindow.showInputBox({ title: vscode.l10n.t('Add a remote'), prompt: vscode.l10n.t('Name'), value: 'origin' });
      if (!name) return;
      const url = await safeWindow.showInputBox({ title: vscode.l10n.t('Add {0}', name.trim()), prompt: vscode.l10n.t('URL') });
      if (!url || refusedRemoteUrl(url.trim())) return;
      await this.mutate(target, addRemoteArgs(name.trim(), url.trim()), vscode.l10n.t('add the remote {0}', name.trim()));
      return;
    }

    const name = picked.label;
    const RENAME = 'Rename';
    const EDIT = 'Edit URL';
    const EDIT_PUSH = 'Edit push URL';
    const REMOVE = 'Remove Remote';
    const action = await vscode.window.showQuickPick([EDIT, EDIT_PUSH, RENAME, REMOVE], { title: name });
    if (!action) return;

    if (action === RENAME) {
      const to = await safeWindow.showInputBox({ title: vscode.l10n.t('Rename {0}', name), value: name });
      if (to && to.trim() !== name) await this.mutate(target, renameRemoteArgs(name, to.trim()), vscode.l10n.t('rename the remote {0}', name));
      return;
    }
    if (action === EDIT || action === EDIT_PUSH) {
      const current = remotes.find((remote) => remote.name === name);
      const was = (action === EDIT ? current?.fetchUrl : current?.pushUrl) ?? '';
      const url = await safeWindow.showInputBox({
        title: vscode.l10n.t('{0} for {1}', action, name),
        value: redactUrls(was),
      });
      const to = url ? editedUrl(url.trim(), was) : '';
      if (to === null) void safeWindow.showWarningMessage(vscode.l10n.t('The URL was not changed: *** stands for a password or a token. Type the whole URL.'));
      else if (to && !refusedRemoteUrl(to)) await this.mutate(target, setRemoteUrlArgs(name, to, action === EDIT_PUSH), vscode.l10n.t('change the URL of the remote {0}', name));
      return;
    }

    const confirmed = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      ...titled(vscode.l10n.t('Remove the remote {0}?', name), vscode.l10n.t('Branches tracking it lose their upstream.')), buttons: [REMOVE],
    });
    const same = async () => JSON.stringify(await this.remotesOf(target)) === JSON.stringify(remotes);
    if (confirmed === REMOVE) await this.mutate(target, removeRemoteArgs(name), vscode.l10n.t('remove the remote {0}', name), undefined, { same, changed: () => changedMeanwhile(REMOVE) });
  }

  /** REQ-BRN-051: list what would go before anything goes. */
  async pruneRemote(repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    const remote = await this.pickRemote(target);
    if (!remote) return;

    const read = async () => parsePruneDryRun(await this.repositories.git.text(pruneDryRunArgs(remote), { cwd: target.root }));
    const stale = await read();
    if (stale.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Nothing to prune on {0}.', remote));
      return;
    }

    const confirmed = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      message: localise(message('Remove {0} remote-tracking {0,choice,1#branch|2#branches} that no longer exist on {1}?', stale.length, remote)), list: stale, buttons: ['Prune'],
    });
    const same = async () => JSON.stringify(await read()) === JSON.stringify(stale);
    if (confirmed === 'Prune') await this.mutate(target, pruneArgs(remote), vscode.l10n.t('prune {0}', remote), undefined, { same, changed: () => changedMeanwhile('Prune') });
  }

  // --- Worktrees (REQ-BRN-060…063) -----------------------------------------------------

  async worktreesOf(repository: Repository): Promise<Worktree[]> {
    const { git } = this.repositories;
    return parseWorktrees(await git.text(worktreeListArgs(await gitVersionAt(git, repository.root)), { cwd: repository.root }));
  }

  /** REQ-BRN-061: from a branch, to a location, with an offer to open it. */
  async createWorktree(branch?: string, repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    return this.worktreePage.open(target, branch);
  }

  /**
   * REQ-HIS-020: a detached worktree at `commit`, opened in a new window. It stands beside the main checkout, also when
   * `repository` is a linked worktree, as `<name>-<first 8 of the commit>`, with `-2`, `-3`, … while a name is taken.
   *
   * A worktree under one of these names is opened again only while its HEAD is the commit. One that stands on another
   * commit holds work that its user did there: it is left alone and the next name is made. So is one that git still
   * checks out, or never finished: its HEAD is the commit before its files are there.
   */
  async openCommit(repository: Repository, commit: string): Promise<void> {
    const hash = (await this.repositories.git.textOrNull(
      ['rev-parse', '--verify', '--quiet', '--end-of-options', `${commit}^{commit}`], { cwd: repository.root }))?.trim();
    if (!hash) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Cannot check out {0}: it is not a branch, tag or commit.', commit));
      return;
    }
    // Only a linked worktree takes the place from its common directory. In a main checkout that directory can be
    // anywhere (a submodule's, a separate one), and one that git reads otherwise than discovery did names no place.
    const store = await this.commonDirOf(repository.root);
    const main = repository.gitDir !== repository.commonDir && basename(repository.commonDir) === '.git'
      && store === await real(repository.commonDir) ? dirname(repository.commonDir) : repository.root;
    const first = defaultPath(main, hash.slice(0, 8));
    const parent = await real(dirname(first));
    const taken = new Set<string>();
    for (const { path, lockReason } of await this.worktreesOf(repository)) {
      const name = basename(path);
      if (!name.startsWith(basename(first)) || await real(dirname(path)) !== parent) continue;
      if (/^(-\d+)?$/.test(name.slice(basename(first).length)) && lockReason !== 'initializing'
        && store !== null && await this.standsAt(store, path, hash)) return this.openFolder(path);
      taken.add(name);
    }
    let path = first;
    // Whatever is there takes the name, also an empty folder, which git itself would put the worktree in.
    for (let next = 2; taken.has(basename(path)) || await lstat(path).then(() => true, () => false); next += 1) path = `${first}-${next}`;
    const made = this.mutate(repository, nestedAddArgs(path, hash, 'detached'), vscode.l10n.t('create the worktree at {0}', path));
    if (!(await viewProgress(['gongjubao.graph'], made))) return;
    if (await this.fillSubmodules(repository, path)) await this.openFolder(path);
  }

  /** The submodules of the new worktree at `path`, as `repository` has them; one that stays empty is named and stops
   * nothing. False after Cancel: the worktree, which this run made and no window has shown, is removed again. */
  private async fillSubmodules(repository: Repository, path: string): Promise<boolean> {
    const { git } = this.repositories;
    if ((await submodulesToFill(git, path, repository.commonDir)).length === 0) return true;
    let cancelled = false;
    // As git holds a worktree that it still checks out: no second run opens the folder half filled.
    const held = (await git.run(['worktree', 'lock', '--reason', 'initializing', '--end-of-options', path], { cwd: repository.root, intent: 'mutate' })).exitCode === 0;
    const filling = gitProgress({ title: vscode.l10n.t('Filling the submodules of {0}', basename(path)), cancellable: true },
      async (progress, token) => {
        const signal = abortOn(token);
        const left = await fillSubmodules(git, path, [repository.gitDir, repository.commonDir], signal, (at) => progress.say(at));
        cancelled = signal.aborted;
        return left;
      });
    const empty = await Promise.resolve(filling).finally(() => held ? this.unlock(repository, path) : undefined);
    if (cancelled) {
      // Forced, because git refuses a worktree with submodules otherwise; there is no work in it yet.
      if (await this.mutate(repository, removeWorktreeArgs(path, true), vscode.l10n.t('delete the worktree'))) {
        void safeWindow.showInformationMessage(vscode.l10n.t('Cancelled. The new worktree {0} was removed again.', path));
      }
      return false;
    }
    if (empty.length === 0) return true;
    void safeWindow.showWarningMessage(vscode.l10n.t('These submodules of {0} are empty: {1}.', path,
      empty.map((each) => `${each.path} (${typeof each.reason === 'string' ? each.reason : localise(each.reason)})`).join(', ')));
    return true;
  }

  /** The git directory that the checkout at `path` shares with its linked worktrees, as git reads it; null when git refuses. */
  private async commonDirOf(path: string): Promise<string | null> {
    const said = await this.repositories.git.textOrNull(['rev-parse', '--git-common-dir'], { cwd: path });
    return said === null ? null : real(resolve(path, said.replace(/\r?\n$/, '')));
  }

  /** Whether `path` is the top of a worktree of the repository at `store` with its HEAD at `hash`, asked in the folder itself. */
  private async standsAt(store: string, path: string, hash: string): Promise<boolean> {
    if (!(await lstat(join(path, '.git')).then(() => true, () => false))) return false;
    const head = await this.repositories.git.textOrNull(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: path });
    return head?.trim() === hash && await this.commonDirOf(path) === store;
  }

  /** Ends the hold of a fill; says it, with the command, when the worktree stays locked. */
  private async unlock(repository: Repository, path: string): Promise<void> {
    const args = ['worktree', 'unlock', '--end-of-options', path];
    if ((await this.repositories.git.run(args, { cwd: repository.root, intent: 'mutate' })).exitCode === 0) return;
    // Somebody else can have unlocked it: git refuses that too.
    const place = await real(path);
    let locked = false;
    for (const each of await this.worktreesOf(repository)) if (each.locked && await real(each.path) === place) locked = true;
    if (!locked) return;
    void safeWindow.showWarningMessage(vscode.l10n.t('The worktree {0} is still locked. To unlock it, run `{1}`.', path,
      shown({ cwd: repository.root, args, note: message('') }, '')));
  }

  private async openFolder(path: string): Promise<void> {
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), { forceNewWindow: true });
  }

  /**
   * Read at the delete, and again after its question. `unread` is git's reason when it could not read the worktree: that
   * is no worktree without changes, and a forced delete would take them. A folder that is gone has nothing to read.
   */
  private async removalOf(target: Repository, row: Worktree): Promise<Removal | { unread: string }> {
    const { git } = this.repositories;
    // The row can be old: its branch, its commit and its lock are what git says now.
    const place = await real(row.path);
    let worktree = row;
    for (const each of await this.worktreesOf(target)) if (await real(each.path) === place) worktree = { ...each, path: row.path };

    const gone = await lstat(worktree.path).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT' || error.code === 'ENOTDIR');
    let status = '';
    if (!gone) {
      const read = await git.run(['status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all'],
        { cwd: worktree.path, onStdout: (chunk) => (status += chunk) });
      if (read.exitCode !== 0) return { unread: gitReason(read) };
    }
    // deletenest: the repositories inside it, each named with what it would lose.
    const nested = gone ? [] : await this.nestedRepositories(worktree.path, status, true);
    if (nested === null) return { unread: vscode.l10n.t('its files could not be listed') };
    // Git refuses a worktree with modified or untracked files (measured on git 2.56; only
    // ignored ones are deleted with it), so a delete it would refuse is not offered.
    // A checkout Create stopped before (a failure or Cancel after `--no-checkout`) has an
    // empty index, so status calls every file a staged deletion; nothing in it is lost, so it is removed forced.
    // One held as `initializing` was not finished: the checkout of a submodule can have stopped half way, which loses
    // nothing. Any other change in a submodule stops the delete: the user can have worked in the folder since.
    const held = worktree.locked && worktree.lockReason === 'initializing';
    const halfFilled = new Set<string>();
    for (const each of held ? nested : []) {
      if (each.kind === 'submodule' && each.changes > 0 && await isInterrupted(git, join(worktree.path, each.path))) halfFilled.add(` M ${each.path.replace(/\/$/, '')}`);
    }
    const all = status.split('\0').filter((record) => record !== '');
    const records = all.filter((record) => !record.startsWith('!! ') && !halfFilled.has(record));
    const unfinished = records.length > 0 && records.every((record) => record.startsWith('D  '))
      && (await git.textOrNull(['ls-files', '-s'], { cwd: worktree.path }))?.trim() === '';
    const stops = nestedRefusal(nested).filter((each) => !(halfFilled.has(` M ${each.path.replace(/\/$/, '')}`) && !each.unreadable && each.unpushed === 0 && !each.stashes));
    // Its record keeps the submodules' repositories, a submodule's own ones too, and goes with the worktree;
    // those with a checkout here were read through it.
    const record = gone ? await this.recordOf(target, place)
      : (await git.textOrNull(['rev-parse', '--path-format=absolute', '--git-dir'], { cwd: worktree.path }))?.trim();
    if (!record) return { unread: vscode.l10n.t('its record could not be found') };
    const stores = await this.storeLosses(target.root, join(record, 'modules'),
      nested.flatMap((each) => each.kind === 'submodule' && each.gitdir ? [each.gitdir] : []));
    const unreachable = await this.unreachableHead(target.root, worktree);
    const inSubmodules = gone ? [] : await this.ignoredInSubmodules(worktree.path);
    if (inSubmodules === null) return { unread: vscode.l10n.t('the ignored files of a submodule could not be read') };
    const head = gone ? '' : await headNow(git, worktree.path);
    if (head === undefined) return { unread: vscode.l10n.t('its HEAD could not be read') };
    // Read one time, here: the value from before the question must not have a file as it is after it. What is in a nested
    // worktree is in its own `state`.
    const disk = await contentsNow(worktree.path, [...all.filter((each) => !each.startsWith('D  ')).map((each) => each.slice(3)), ...inSubmodules],
      nested.filter((each) => each.kind === 'worktree').map((each) => each.path));
    const ignored = [...inSubmodules, ...nested.flatMap((each) => (each.ignored ?? []).map((path) => `${each.path}${path}`))];
    const without = (worktrees: readonly string[]): string => {
      // Each path of a nested worktree ends with a slash, and so does a folder of the status.
      const at = (path: string) => worktrees.some((each) => (path.endsWith('/') && each.startsWith(path)) || path.startsWith(each));
      return JSON.stringify([gone, head, worktree.branch, worktree.head, all.filter((each) => !at(each.slice(3))), disk, inSubmodules,
        nested.filter((each) => !worktrees.includes(each.path)), stores, unreachable]);
    };
    return {
      worktree, nested, held, halfFilled, unfinished, dirty: records.length > 0 && !unfinished, ignored, status, stops, stores, unreachable, without,
      whole: JSON.stringify([without([]), worktree.locked, worktree.lockReason]),
    };
  }

  /** REQ-BRN-062: the one this window has open is refused, not attempted. */
  async removeWorktree(row: Worktree, repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;
    // The list of a repository can name any folder, also one of a repository that is not trusted.
    if (!this.repositories.git.trusts(row.path) && await lstat(row.path).then(() => true, () => false)) {
      if (!vscode.workspace.isTrusted || resolveAt(this.repositories.trust.files, row.path)) {
        refuseWhenUntrusted('Delete Worktree', undefined, { git: this.repositories.git, root: row.path });
        return;
      }
      // No repository is there to trust, and git would take one of a folder above: it does not run there.
      void safeWindow.showErrorMessage(vscode.l10n.t('The worktree at {0} was not deleted, because git could not read its changes: {1}.', row.path, vscode.l10n.t('it has no .git that names a repository')));
      return;
    }
    const found = await this.removalOf(target, row);
    const { path } = row;
    const problem = worktreeRemovalProblem('unread' in found ? row : found.worktree, target.root);
    if (problem !== null) {
      void safeWindow.showWarningMessage(localise(problem));
      return;
    }
    if ('unread' in found) {
      void safeWindow.showErrorMessage(vscode.l10n.t('The worktree at {0} was not deleted, because git could not read its changes: {1}.', path, found.unread));
      return;
    }
    const { held, halfFilled, unfinished, unreachable } = found;
    const nested = found.nested.map((each) => each.unreachable ? { ...each, kept: keptWorktreeRef('removed', each.unreachable, Date.now()) } : each);
    const refuse = async (says: string, list: readonly string[]) => {
      await askEither(page, { repository: null, message: says, page: { title: vscode.l10n.t('This worktree was not deleted'), text: says }, list, buttons: [] });
    };
    if (found.dirty) {
      const says = vscode.l10n.t('The worktree at {0} has uncommitted changes or untracked files, so git will not delete it. Commit, stash or remove them first.', onOneLine(path));
      if (nested.length === 0) void safeWindow.showWarningMessage(says);
      else await refuse(says, nested.map((each) => localise(nestedLine(each))));
      return;
    }
    if (found.stops.length > 0 || found.stores.length > 0) {
      await refuse(vscode.l10n.t('The worktree at {0} holds repositories whose work would be lost with it, so it is not deleted. Commit, push or remove their changes first.', onOneLine(path)),
        [...found.stops.map((each) => localise(nestedLine(each))), ...found.stores]);
      return;
    }
    // A nested worktree is removed by git in its own repository, which can be one that is not trusted.
    for (const each of nested) {
      if (each.kind === 'worktree' && refuseWhenUntrusted('Delete Worktree', undefined, { git: this.repositories.git, root: join(path, each.path).replace(/[\\/]$/, '') })) return;
    }
    const kept = unreachable ? keptWorktreeRef('removed', unreachable, Date.now()) : undefined;
    const lines = worktreeLosses(found.status + found.ignored.map((each) => `!! ${each}\0`).join(''), unreachable, kept, nested);
    const losses = [...(held ? [vscode.l10n.t('It is not finished: another window still fills it, or stopped before the end.')] : []),
      // A file that the stopped checkout wrote and one edited since look the same: both are only "not in the index".
      ...(halfFilled.size > 0 ? [vscode.l10n.t('The checkout of a submodule in it did not end. Edits in that submodule are deleted too.')] : []),
      ...(unfinished ? [vscode.l10n.t('Its checkout never finished: no file is in it.')] : []),
      ...lines.flatMap((line) => typeof line === 'string' ? [] : [onOneLine(localise(line))])];
    // The names of the ignored files, which come last.
    const files = lines.flatMap((line) => typeof line === 'string' ? [onOneLine(line)] : []);
    const confirmed = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      message: vscode.l10n.t('Delete the worktree at {0}?', onOneLine(path)), detail: [...losses, ...files].join('\n'),
      page: { title: vscode.l10n.t('Delete this worktree?'), text: [onOneLine(path), ...losses].join('\n\n'), list: files },
      buttons: [DELETE_WORKTREE],
    });
    if (confirmed !== DELETE_WORKTREE) return;
    const worktrees = nested.filter((each) => each.kind === 'worktree').map((each) => each.path);
    // The steps before git's own delete change these worktrees, so all is compared before them.
    if (worktrees.length > 0) {
      const now = await this.removalOf(target, row);
      if ('unread' in now || now.whole !== found.whole) return changedMeanwhile(DELETE_WORKTREE);
    }
    // A nested worktree first, in its own repository: git refuses there if it has changes, and its record goes
    // with it rather than being left prunable. A refusal stops the delete, the outer worktree untouched.
    const done: string[] = [];
    for (const repository of nested.filter((each) => each.kind === 'worktree')) {
      const at = join(path, repository.path);
      // Its detached commit kept in its own repository first, as the outer worktree's is.
      if (repository.unreachable && repository.kept) {
        const keep = await this.repositories.git.run(['update-ref', '--end-of-options', repository.kept, repository.unreachable], { cwd: at, intent: 'mutate', review: EXEMPT.backupRefs });
        if (keep.exitCode !== 0) {
          if (!keep.cancelled) void safeWindow.showErrorMessage(vscode.l10n.t('Could not {0}: {1}.', vscode.l10n.t('keep the worktree\'s commit'), gitReason(keep)));
          return;
        }
      }
      // Compared in its own job: the review page of this command can have been open for long.
      const result = await runUnchanged(this.repositories.git, removeWorktreeArgs(at), { cwd: at },
        async () => repository.state !== undefined && (await this.nestedWorktree(at, true)).state === repository.state);
      if (result === null || result.exitCode !== 0) {
        if (result === null) changedMeanwhile(DELETE_WORKTREE, { repository: at, done });
        else if (!result.cancelled) void safeWindow.showErrorMessage(vscode.l10n.t('Could not {0}: {1}.', vscode.l10n.t('delete the worktree at {0}', at), gitReason(result)));
        if (repository.unreachable && repository.kept) await this.unkeepIfListed(repository.owner ?? at, at, repository.kept, repository.unreachable);
        await this.repositories.rescan();
        return;
      }
      done.push(at);
    }
    if (unreachable && kept && !(await this.keep(target, kept, unreachable))) return;
    // A submodule: git removes the worktree only forced, and `nestedRefusal` let it through only when no
    // repository inside has changes or commits on no remote.
    const forced = unfinished || nested.some((repository) => repository.kind === 'submodule');
    // One that is not finished keeps its lock to the end: git removes it with the lock, so no window can take it for a
    // complete one while a review page is open or after a delete that failed.
    const removed = await this.mutate(target, removeWorktreeArgs(path, forced, held), vscode.l10n.t('delete the worktree'), undefined, {
      same: async () => {
        const now = await this.removalOf(target, row);
        return !('unread' in now) && now.worktree.locked === found.worktree.locked && now.worktree.lockReason === found.worktree.lockReason
          && now.without(worktrees) === found.without(worktrees);
      },
      changed: () => changedMeanwhile(DELETE_WORKTREE, { repository: path, done }),
    });
    if (removed && unreachable && kept) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Deleted the worktree. Its commit {0} is kept as {1}; `git branch <name> {0}` brings it back.', unreachable.slice(0, 12), kept));
    } else if (!removed && unreachable && kept) {
      await this.unkeepIfListed(target.root, path, kept, unreachable);
    }
  }

  /**
   * After a delete that failed: the ref kept for a worktree's commit goes again only while git still lists the
   * worktree, so its commit is still held by it (never through a symref, only if it is
   * still ours). Measured on git 2.56: `worktree remove` deletes the worktree's record even
   * when deleting its files fails part way (a folder it may not write), and exits 255; the commit is then held by
   * the kept ref alone, so the ref stays and the user is told where.
   */
  private async unkeepIfListed(cwd: string, path: string, kept: string, sha: string): Promise<void> {
    const listed = await this.repositories.git.textOrNull(['worktree', 'list', '--porcelain', '-z'], { cwd });
    if (listed !== null && listed.split('\0').includes(`worktree ${path}`)) {
      await this.repositories.git.run(['update-ref', '--no-deref', '-d', '--end-of-options', kept, sha], { cwd, intent: 'mutate', review: EXEMPT.backupRefs });
      return;
    }
    void safeWindow.showWarningMessage(vscode.l10n.t('Git did not delete the worktree at {0} completely, but its record is gone. Its commit {1} is kept as {2}; `git branch <name> {1}` brings it back.', path, sha.slice(0, 12), kept));
  }

  /**
   * deletenest: the repositories inside a worktree — submodules (gitlinks with a `.git`), and any `.git` in a
   * directory the status names whole (ignored, or untracked: git does not descend into a repository).
   */
  /** REQ-BRN-064: the repositories inside a main checkout, for the Create Worktree page. */
  async nestedIn(root: string): Promise<{ path: string; kind: 'submodule' | 'plain' }[]> {
    const status = await this.repositories.git.text(['status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all'], { cwd: root });
    return (await this.nestedRepositories(root, status, false) ?? [])
      .map((each) => ({ path: each.path.replace(/\/$/, ''), kind: each.kind === 'submodule' ? 'submodule' as const : 'plain' as const }));
  }

  /** `compared`: with the `state` of each, which reads all their changed and ignored files on disk. */
  private async nestedRepositories(root: string, status: string, compared: boolean): Promise<NestedRepository[] | null> {
    const exists = async (path: string) => lstat(path).then(() => true, () => false);
    const index = await this.repositories.git.textOrNull(['ls-files', '--stage', '-z'], { cwd: root });
    if (index === null) return null;
    const gitlinks = index.split('\0').filter((record) => record.startsWith('160000 ')).map((record) => `${record.slice(record.indexOf('\t') + 1)}/`);
    const found: string[] = [];
    // ponytail: walks every directory of an ignored tree (node_modules included) once per Delete; a bound or a
    // `git ls-files --others --ignored --directory` per level if that is ever slow.
    const walk = async (relative: string): Promise<void> => {
      if (await exists(join(root, relative, '.git'))) { found.push(relative); return; }
      const entries = await readdir(join(root, relative), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) if (entry.isDirectory()) await walk(`${relative}${entry.name}/`);
    };
    for (const candidate of nestedCandidates(status)) await walk(candidate);
    for (const link of gitlinks) if (await exists(join(root, link, '.git'))) found.push(link);
    const quiet = async (args: string[], cwd: string) => (await this.repositories.git.textOrNull(args, { cwd })) ?? '';
    return Promise.all([...new Set(found)].map(async (path) => {
      const at = join(root, path);
      const dotGit = join(at, '.git');
      const pointer = (await lstat(dotGit)).isFile() ? resolveGitdirPointer(at, nodeFileSystem.readFile(dotGit) ?? '') : null;
      const kind = nestedKind(pointer, gitlinks.includes(path));
      if (kind === 'worktree') {
        const common = (await quiet(['rev-parse', '--path-format=absolute', '--git-common-dir'], at)).trim();
        // Detached, its commit may be on no branch or tag of its repository, as the outer one's.
        const head = (await quiet(['rev-parse', '--verify', '-q', 'HEAD'], at)).trim();
        const branch = (await quiet(['symbolic-ref', '-q', 'HEAD'], at)).trim();
        const unreachable = await this.unreachableHead(at, { branch: branch === '' ? null : branch, head });
        return { path, kind, ...await this.nestedWorktree(at, compared), unpushed: 0, owner: common.replace(/\/\.git\/?$/, ''), ...(unreachable ? { unreachable } : {}) };
      }
      // Said here, so that no configuration hides a change: a forced delete takes it.
      const status = await this.repositories.git.textOrNull(['status', '--porcelain', '-z', '--untracked-files=normal', '--ignore-submodules=none'], { cwd: at });
      const files = changedPaths(status ?? '');
      const state = compared ? { state: JSON.stringify([await quiet(['rev-parse', '--verify', '-q', 'HEAD'], at), status, await contentsNow(at, files)]) } : {};
      const read = await this.unpushedIn(at);
      const [unpushed, stashes] = read ?? [0, 0];
      return { path, kind, changes: files.length, unpushed, stashes, ...state, ...(pointer ? { gitdir: pointer } : {}), ...(read === null || status === null ? { unreadable: true } : {}) };
    }));
  }

  /** What a nested worktree would lose. `compared` and without a `state`: git could not read it. */
  private async nestedWorktree(at: string, compared: boolean): Promise<Pick<NestedRepository, 'changes' | 'ignored' | 'state' | 'unreadable'>> {
    const { git } = this.repositories;
    const status = await git.textOrNull(['status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all', '--ignore-submodules=none'], { cwd: at });
    const head = await headNow(git, at);
    if (status === null || head === undefined) return { changes: 0, unreadable: true };
    const ignored = status.split('\0').filter((record) => record.startsWith('!! ')).map((record) => record.slice(3));
    const files = changedPaths(status);
    return { changes: files.length, ignored, ...(compared ? { state: JSON.stringify([head, status, await contentsNow(at, [...files, ...ignored])]) } : {}) };
  }

  /**
   * The ignored files in the submodules of the checkout at `at`, nested ones too, by their path under it: the status of `at` does
   * not list them. Null when git could not read one: unknown, never "none".
   */
  private async ignoredInSubmodules(at: string): Promise<string[] | null> {
    const { git } = this.repositories;
    const index = await git.textOrNull(['ls-files', '-t', '--stage', '-z'], { cwd: at });
    if (index === null) return null;
    const found = await Promise.all(gitlinks(index).map(async ({ path }) => {
      const folder = join(at, path);
      if (!(await lstat(join(folder, '.git')).then(() => true, () => false))) return [];
      const status = await git.textOrNull(['status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all'], { cwd: folder });
      const inside = await this.ignoredInSubmodules(folder);
      if (status === null || inside === null) return null;
      const ignored = status.split('\0').filter((record) => record.startsWith('!! ')).map((record) => record.slice(3));
      return [...ignored, ...inside].map((each) => `${path}/${each}`);
    }));
    return found.some((each) => each === null) ? null : found.flatMap((each) => each ?? []);
  }

  /** A ref that keeps `sha` reachable; false, said, when it could not be written. */
  private async keep(target: Repository, ref: string, sha: string): Promise<boolean> {
    return this.mutate(target, ['update-ref', '--end-of-options', ref, sha], vscode.l10n.t('keep the worktree\'s commit'), EXEMPT.backupRefs);
  }

  /** A detached worktree's HEAD when no branch or tag of the repository at `root` contains it: what is lost with the worktree. */
  private async unreachableHead(root: string, worktree: Pick<Worktree, 'branch' | 'head'>): Promise<string | null> {
    if (worktree.branch !== null || !isFullOid(worktree.head)) return null;
    const holders = await this.repositories.git.text(
      ['for-each-ref', '--count=1', '--format=%(refname)', '--contains', worktree.head, 'refs/heads', 'refs/tags'], { cwd: root });
    return holders.trim() === '' ? worktree.head : null;
  }

  /**
   * Commits on no remote and stashes of the repository at `cwd`; `where` is `--git-dir=… --work-tree=…` for a
   * submodule store whose worktree is gone (git 2.56 refuses with `cannot chdir` to the gone core.worktree otherwise).
   * Null when git could not read either: unknown, never "nothing".
   */
  private async unpushedIn(cwd: string, where: string[] = []): Promise<[number, number] | null> {
    const count = await this.repositories.git.textOrNull([...where, ...unpushedArgs], { cwd });
    const stashes = await this.repositories.git.textOrNull([...where, 'stash', 'list'], { cwd });
    if (count === null || stashes === null || !/^\d+$/.test(count.trim())) return null;
    return [Number(count.trim()), stashes.split('\n').filter((line) => line !== '').length];
  }

  /**
   * The submodule repositories a worktree record keeps under `modules`
   * (`<common>/worktrees/<id>/modules/<name>`, a submodule's own ones under its `modules/`), which go with the
   * record. Those holding commits on no remote or stashes, or that git cannot read, each as a line; `skip`
   * is the stores already read through a checkout, by the path its `.git` points to: a store is named by the
   * submodule's .gitmodules name, which need not be its path (G); their own submodules are still read.
   */
  private async storeLosses(cwd: string, modules: string, skip: readonly string[] = []): Promise<string[]> {
    const stores: string[] = [];
    const isStore = async (dir: string) => (await lstat(join(dir, 'HEAD')).then(() => true, () => false))
      || lstat(join(dir, 'objects')).then(() => true, () => false);
    // A name may have slashes (`modules/lib/proto`); inside a repository only its own `modules/` holds more.
    const walk = async (dir: string): Promise<void> => {
      if (await isStore(dir)) {
        stores.push(dir);
        await walk(join(dir, 'modules'));
        return;
      }
      for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (entry.isDirectory()) await walk(join(dir, entry.name));
      }
    };
    await walk(modules);
    const lines: string[] = [];
    const read = new Set(await Promise.all(skip.map(real)));
    for (const store of stores) {
      const name = store.slice(modules.length + 1).replace(/\/modules\//g, '/');
      if (read.has(await real(store))) continue;
      const counts = await this.unpushedIn(cwd, [`--git-dir=${store}`, `--work-tree=${store}`]);
      if (counts !== null && counts[0] === 0 && counts[1] === 0) continue;
      lines.push(localise(lossySubmoduleLine(name, store, counts?.[0] ?? null, counts?.[1] ?? null)));
    }
    return lines;
  }

  /** The record in the common directory of the worktree at `place`, whose folder can be gone: git finds it only from the folder. */
  private async recordOf(target: Repository, place: string): Promise<string | undefined> {
    const records = join(target.commonDir, 'worktrees');
    for (const id of await readdir(records).catch(() => [] as string[])) if (await worktreeOf(join(records, id)) === place) return join(records, id);
    return undefined;
  }

  /**
   * What `worktree prune` deletes beyond the gone worktrees' records: their submodule repositories with work,
   * by record (a gone worktree's path, or the record itself when git lists no worktree for it: its `gitdir`
   * file is missing or names no worktree), and the records git lists no worktree for. Only a record of a live
   * worktree (or a locked one, which prune keeps) is left out.
   */
  private async lossySubmodules(target: Repository, worktrees: readonly Worktree[]): Promise<{ lossy: Map<string, string[]>; unlisted: string[] }> {
    const lossy = new Map<string, string[]>();
    const unlisted: string[] = [];
    const records = join(target.commonDir, 'worktrees');
    const listed = await Promise.all(worktrees.map(async (each) => ({ each, at: await real(each.path) })));
    for (const id of await readdir(records).catch(() => [] as string[])) {
      const record = join(records, id);
      // git keeps a locked record, its gitdir file there or not (D).
      if (await lstat(join(record, 'locked')).then(() => true, () => false)) continue;
      const pointer = await worktreeOf(record);
      const worktree = pointer === '' ? undefined : listed.find(({ at }) => at === pointer)?.each;
      if (worktree && worktree.prunable === null) continue;
      const label = worktree?.path ?? record;
      if (!worktree) unlisted.push(label);
      const lines = await this.storeLosses(target.root, join(record, 'modules'));
      if (lines.length > 0) lossy.set(label, lines);
    }
    return { lossy, unlisted };
  }

  /** What Prune does, in words and as the commits to keep; `is` is another value when any of it changed. */
  private async pruning(target: Repository) {
    const worktrees = await this.worktreesOf(target);
    const gone = worktrees.filter((worktree) => worktree.prunable !== null);
    const details: string[] = [];
    const keeps: { sha: string; ref: string }[] = [];
    for (const worktree of gone) {
      const unreachable = await this.unreachableHead(target.root, worktree);
      const kept = unreachable ? keptWorktreeRef('pruned', unreachable, Date.now()) : undefined;
      if (unreachable && kept) keeps.push({ sha: unreachable, ref: kept });
      details.push(`${worktree.path} — ${worktree.prunable}`,
        ...worktreeLosses('', unreachable, kept).map((line) => `  ${typeof line === 'string' ? line : localise(line)}`));
    }
    // A gone worktree's submodule repositories go with its record; with work in them, no Prune.
    const { lossy, unlisted } = await this.lossySubmodules(target, worktrees);
    // REQ-BRN-065: the nested repositories' records of worktrees Create made inside the gone ones.
    const nestedGone: { root: string; paths: string[]; keeps: { sha: string; ref: string }[] }[] = [];
    for (const nested of gone.length === 0 ? [] : (await this.nestedIn(target.root)).filter((each) => each.kind === 'plain')) {
      const root = join(target.root, nested.path);
      const { git } = this.repositories;
      const records = parseWorktrees((await git.textOrNull(worktreeListArgs(await gitVersionAt(git, root)), { cwd: root })) ?? '')
        .filter((each) => each.prunable !== null && gone.some((worktree) => each.path !== worktree.path && isWithin(worktree.path, each.path)));
      // A detached one's commit on no branch or tag of its repository is kept there, as the outer one's.
      const keepsHere: { sha: string; ref: string }[] = [];
      for (const record of records) {
        const unreachable = await this.unreachableHead(root, record);
        if (unreachable) keepsHere.push({ sha: unreachable, ref: keptWorktreeRef('pruned', unreachable, Date.now()) });
      }
      if (records.length > 0) nestedGone.push({ root, paths: records.map((each) => each.path), keeps: keepsHere });
    }
    for (const { root, paths, keeps: keepsHere } of nestedGone) {
      details.push(...paths.map((path) => vscode.l10n.t('{0} — the record in the nested repository {1}', path, root)));
      details.push(...keepsHere.map(({ sha, ref }) => `  ${localise(nestedKeptLine(root, sha, ref))}`));
    }
    details.push(...unlisted.map((record) => vscode.l10n.t('{0} — a record git lists no worktree for; Prune deletes it too', record)));
    const commits = (each: readonly { sha: string }[]) => each.map(({ sha }) => sha);
    return {
      gone, details, keeps, lossy, nestedGone,
      is: JSON.stringify([gone, commits(keeps), [...lossy], unlisted, nestedGone.map((each) => [each.root, each.paths, commits(each.keeps)])]),
    };
  }

  /** REQ-BRN-063: list the records for directories that are gone, then remove them. */
  async pruneWorktrees(repository?: Repository, page?: Asking): Promise<void> {
    const target = await this.target(repository);
    if (!target) return;

    const { gone, details, keeps, lossy, nestedGone, is } = await this.pruning(target);
    if (gone.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('No worktree records to prune.'));
      return;
    }
    if (lossy.size > 0) {
      const says = vscode.l10n.t('Not pruned: the records of worktrees that no longer exist hold their submodules\' repositories, and some have work on no remote that Prune would delete. Push it or copy it out first.');
      await askEither(page, {
        repository: null,
        message: says, page: { title: vscode.l10n.t('The worktrees were not pruned'), text: says },
        list: [...lossy].flatMap(([path, lines]) => [path, ...lines.map((line) => `  ${line}`)]), buttons: [],
      });
      return;
    }
    const confirmed = await askEither(page, {
      repository: { git: this.repositories.git, root: target.root },
      message: localise(message('Remove git\'s records for {0} worktree {0,choice,1#directory|2#directories} that no longer exist?', gone.length)), list: details, buttons: ['Prune'],
    });
    if (confirmed !== 'Prune') return;
    if ((await this.pruning(target)).is !== is) return changedMeanwhile('Prune');
    for (const { sha, ref } of keeps) if (!(await this.keep(target, ref, sha))) return;
    const same = async () => JSON.stringify((await this.worktreesOf(target)).filter((each) => each.prunable !== null)) === JSON.stringify(gone);
    if (!(await this.mutate(target, pruneWorktreesArgs(), vscode.l10n.t('prune the worktrees'), undefined, { same, changed: () => changedMeanwhile('Prune') }))) return;
    // Each record by its path, so another gone record of that repository stays its own business:
    // git 2.56 takes `worktree remove --force` on a path that is gone and drops only that record (measured).
    for (const { root, paths, keeps: keepsHere } of nestedGone) {
      const kept = await Promise.all(keepsHere.map(async ({ sha, ref }) =>
        (await this.repositories.git.run(['update-ref', '--end-of-options', ref, sha], { cwd: root, intent: 'mutate', review: EXEMPT.backupRefs })).exitCode === 0));
      if (kept.includes(false)) {
        void safeWindow.showErrorMessage(vscode.l10n.t('Could not {0}: {1}.', vscode.l10n.t('prune the worktrees of {0}', root), vscode.l10n.t('a commit only its worktree had could not be kept')));
        continue;
      }
      for (const path of paths) {
        const result = await this.repositories.git.run(removeWorktreeArgs(path, true), { cwd: root, intent: 'mutate' });
        if (result.exitCode !== 0) void safeWindow.showErrorMessage(vscode.l10n.t('Could not {0}: {1}.', vscode.l10n.t('prune the worktrees of {0}', root), gitReason(result)));
      }
    }
    if (keeps.length > 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Pruned. The commits only those worktrees had are kept: {0}.', keeps.map((each) => each.ref).join(', ')));
    }
  }
}

/**
 * A typed remote URL gets Clone's two refusals, in Clone's words.
 * `--end-of-options` already keeps a leading `-` from being an option to `remote`, but a fetch or
 * push later passes the URL to the transport. `ext::` is not refused here: git refuses it unless
 * `protocol.ext.allow` says otherwise (measured, git 2.56), and that setting is the user's choice.
 */
function refusedRemoteUrl(url: string): boolean {
  if (refusedCloneUrl(url)) {
    void safeWindow.showErrorMessage(vscode.l10n.t('A repository URL cannot start with "-": git would read it as an option.'));
    return true;
  }
  if (refusedTransport(url)) {
    void safeWindow.showErrorMessage(vscode.l10n.t('The fd:: transport is not offered: it talks to file descriptors this window never opened.'));
    return true;
  }
  return false;
}
