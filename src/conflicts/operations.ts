import * as vscode from 'vscode';
import { localise } from '../l10n';
import { message, type Message } from '../core/l10n/message';
import { readFileSync, lstatSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GITLINK, kindOfStages, parseUnmerged, withoutMarkerLabels, type Stage, type Unmerged } from '../core/conflicts/unmerged';
import { conflictKind, conflictLabel, actionsFor, resolveArgs, keepSide } from '../core/conflicts/types';
import { hasWork, submoduleWork, workLine, type SubmoduleWork } from './submodule-work';
import { sidesFor, columnTitles, type ConflictContext } from '../core/conflicts/sides';
import { framingFor, continueTooltip, canContinue, mergedWithConflicts, notedSource, sourceFraming, paneTitles, UNSTAGED_READ, unstagedPaths, refusedForUnstaged, continueNeedsStaged, unstagedRefusal, namedFiles, stageUnstagedArgs, stashUnstagedArgs, restoreDiffArgs, RESTORE_APPLY, restoreCommand, restorePatchName, operationNoun, sequenceOptions } from '../core/conflicts/framing';
import { markerSizeArgs } from '../core/conflicts/markers';
import { markerSizeAt } from './marker-size';
import { conflictedEntries } from '../core/repository/status';
import { describeOperation, continueArgs, CONTINUE_ENV, leftOutByContinue, rowsNeedingEditor } from '../core/repository/operation';
import { gitReason, printable } from '../core/git/delimited';
import { fanOut } from '../core/workspace/fanout';
import type { PasteLine } from '../core/review/quote';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { GitExecutor, RunResult } from '../git/executor';
import { keptRef, keptToDrop, listKeptArgs, dropStdin, DROP_ARGS } from '../core/repository/kept-refs';
import type { Asking } from '../core/question';
import { safeWindow } from '../notify/messages';
import { askEither, changedMeanwhile } from '../notify/question';
import { diskNow, onDisk, repositoryNow, unchanged } from '../commit/files-now';
import { refuseWhenUntrusted, resolveRef, stashAll, dropStashEntry, offerKeptStash, stashPushFailed, restoreAside, restoreAsideCommand, stashesBefore, takeStranded, waitingAsides, type SetAside } from '../git/operations';
import { stdinPaths } from '../core/review/fingerprint';
import { EXEMPT } from '../core/review/scope';
import { stashListArgs, parseStashList } from '../core/stash/stash';
import { modifyWaits } from '../core/rewrite/modify';
import { nodeFileSystem } from '../repository/filesystem';

/** A failure git's own output explains further, with the Git console one click away. */
function failed(text: string): void {
  const show = vscode.l10n.t('Show Git Console');
  void safeWindow.showErrorMessage(text, show).then((picked) => {
    if (picked === show) void vscode.commands.executeCommand('gongjubao.showConsole');
  });
}

/**
 * REQ-CNF-053: told when a continue's git starts, with a promise that ends with its rescan; what it answers
 * is waited for before the continue says anything (the progress it showed, taken down).
 */
export type Progress = (running: Promise<void>) => PromiseLike<unknown> | void;

/** What a Continue came to (`ConflictOperations.continueOperation`). */
export type Continued = false | 'finished' | 'reported';

let copies = 0;

/**
 * Save the files at `paths` into git's object store before they are replaced or discarded, and hold
 * each by a ref (`keepBlobs`), in two git runs whatever their number. Null when all are held, or the
 * path at which it failed; the caller then does nothing. Called only once the user has said go ahead (a copy
 * made before the question would be left behind by a Cancel), and let go after 30 days (`sweepKeptRefs`).
 */
export async function keepCopies(
  git: GitExecutor, cwd: string, paths: readonly string[], before: string, output: vscode.LogOutputChannel,
): Promise<string | null> {
  if (paths.length === 0) return null;
  let listed = '';
  const result = await git.run(['hash-object', '-w', '--stdin-paths'],
    { cwd, intent: 'mutate', stdin: stdinPaths(paths), onStdout: (chunk) => (listed += chunk), review: EXEMPT.backupRefs });
  const ids = listed.split('\n').filter(Boolean);
  // git stops at the first path it cannot read, after the ids of those before it.
  if (result.exitCode !== 0 || ids.length !== paths.length) return paths[ids.length] ?? paths[0] ?? '';
  const held = await keepBlobs(git, cwd, paths.map((path, index) => ({ blob: ids[index] ?? '', what: `${before}: ${path} saved as blob` })), output);
  return held ? null : paths[0] ?? '';
}

/** `keepCopies` for one file. False when it could not be kept. */
export async function keepCopy(
  git: GitExecutor, cwd: string, path: string, before: string, output: vscode.LogOutputChannel,
): Promise<boolean> {
  return (await keepCopies(git, cwd, [path], before, output)) === null;
}

/**
 * Hold blobs already in the object store (index entries about to be replaced, or the copies
 * `keepCopies` just wrote) by `refs/gongjubao/backup/<ms>-<n>`, all or none, each logged with the
 * restore command. False when an id is not one or the refs cannot be written.
 */
export async function keepBlobs(
  git: GitExecutor, cwd: string, blobs: ReadonlyArray<{ blob: string; what: string }>, output: vscode.LogOutputChannel,
): Promise<boolean> {
  if (blobs.length === 0) return true;
  if (blobs.some(({ blob }) => !/^[0-9a-f]{40,64}$/.test(blob))) return false;
  const now = Date.now();
  const kept = blobs.map((each) => ({ ...each, ref: keptRef('backup', now, String(copies += 1)) }));
  if ((await git.textOrNull([...DROP_ARGS], { cwd, intent: 'mutate', stdin: kept.map(({ ref, blob }) => `create ${ref} ${blob}\n`).join(''), review: EXEMPT.backupRefs })) === null) return false;
  for (const { ref, blob, what } of kept) {
    output.warn(`${printable(what)} ${blob}, held by ${ref} (git cat-file -p ${ref} > <file> restores it; git update-ref -d ${ref} lets it go).`);
  }
  return true;
}

/** `keepBlobs` for one blob. */
export async function keepBlob(
  git: GitExecutor, cwd: string, blob: string, what: string, output: vscode.LogOutputChannel,
): Promise<boolean> {
  return keepBlobs(git, cwd, [{ blob, what }], output);
}

/**
 * Once per repository and session, let go of the kept refs (`backup`, `pruned`,
 * `removed`) older than 30 days, in one `update-ref --stdin`, each named in the log. Refs from
 * before they carried a time are kept and counted.
 */
export async function sweepKeptRefs(git: GitExecutor, cwd: string, output: vscode.LogOutputChannel, now = Date.now()): Promise<void> {
  const listed = await git.textOrNull(listKeptArgs(), { cwd });
  if (listed === null) return;
  const { drop, undated, symrefs } = keptToDrop(listed, now);
  if (undated.length > 0) output.info(`${cwd}: ${undated.length} kept ref(s) under refs/gongjubao carry no date and are kept (git update-ref -d <ref> lets one go).`);
  if (symrefs.length > 0) output.warn(`${cwd}: ${symrefs.join(', ')} under refs/gongjubao are symbolic refs, which this extension never makes; left alone.`);
  if (drop.length === 0) return;
  if ((await git.textOrNull([...DROP_ARGS], { cwd, intent: 'mutate', stdin: dropStdin(drop), review: EXEMPT.backupRefs })) === null) {
    output.warn(`${cwd}: could not drop ${drop.length} kept ref(s) older than 30 days (one changed since it was listed?); nothing was dropped.`);
    return;
  }
  for (const { ref } of drop) output.info(`${cwd}: dropped ${ref}, kept more than 30 days.`);
}

/**
 * The conflict surface (REQ-CNF-001…005, REQ-CNF-030…031).
 *
 * Everything that decides anything lives in `core/conflicts`; this reads the repository and
 * runs the commands. The one thing it genuinely owns is *where the answers come from*: the
 * refs that name "Yours" and "Theirs" are in files under `.git`, and reading them is how
 * REQ-CNF-004's rebase inversion is got right rather than guessed.
 */
/**
 * A Stash and Continue entry: the rebase it belongs to (`rebaseId`), its commit and the files it set aside at a stop.
 * `before`: made before the rebase started instead, so all of it goes back, staging included (`restoreAside`).
 */
type Kept = { id: string; ref: string; paths: readonly string[]; before?: SetAside };

/**
 * The entries per repository root, in `workspaceState`, so the Continue that ends the rebase
 * restores them after a window reload too, as the stop's warning promises.
 */
class KeptStore {
  private static readonly KEY = 'gongjubao.conflicts.kept';
  constructor(private readonly state: vscode.Memento) {}
  private all(): Record<string, Kept[]> {
    return this.state.get<Record<string, Kept[]>>(KeptStore.KEY, {});
  }
  get(root: string): Kept[] | undefined {
    return this.all()[root];
  }
  set(root: string, kept: Kept[]): void {
    void this.state.update(KeptStore.KEY, { ...this.all(), [root]: kept });
  }
  delete(root: string): void {
    const rest = { ...this.all() };
    delete rest[root];
    void this.state.update(KeptStore.KEY, rest);
  }
}

export class ConflictOperations {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly output: vscode.LogOutputChannel,
    private readonly state: vscode.Memento,
  ) {
    this.stashed = new KeptStore(state);
    waitingAsides.remember = (target, aside) => {
      const id = rebaseId(target);
      if (id !== '') this.remember(target, { id, ref: aside.sha, paths: [], before: aside });
      return id !== '';
    };
  }

  /** Keep `entry` for the Continue that ends its rebase. Entries of another rebase belong to one that is gone: forgotten. */
  private remember(target: Repository, entry: Kept): void {
    this.stashed.set(target.root, [...(this.stashed.get(target.root) ?? []).filter((each) => each.id === entry.id), entry]);
  }

  /**
   * The entries Stash and Continue made, per repository root, each with
   * the rebase it belongs to (`rebaseId`) and the files it set aside; restored when a Continue ends
   * that rebase, named when an Abort does. Kept across a window reload; forgotten once the
   * rebase they belong to is gone or they are no longer in the stash list.
   */
  private stashed: KeptStore;

  /** Tier 2: the store made again, as a window reload makes it. */
  reloadForTest(): void {
    this.stashed = new KeptStore(this.state);
  }

  /** The plan a rebase planned in the rebase editor continues with, if this is its rebase. Set by the extension. */
  plannedRebase: (repository: Repository) => { env: Record<string, string>; todo: string } | undefined = () => undefined;
  /** REQ-RWR-005: the commit, abbreviated, of a Modify in `repository` that waits for Amend; set by `activate`. */
  modifyWaiting: (repository: Repository) => string | null = () => null;

  /**
   * While a Modify waits, git's Continue would commit the staged changes as a commit
   * of their own, and Skip would throw them away; Amend is how it goes on. Said, and true when refused.
   */
  refusedForModify(repository: Repository): boolean {
    const waiting = this.modifyWaiting(repository);
    if (waiting === null) return false;
    void safeWindow.showWarningMessage(localise(modifyWaits(waiting)));
    return true;
  }

  /** The repository to act on, as the last rescan left it. */
  private target(repository?: Repository): Repository | undefined {
    if (repository) return this.now(repository);
    return this.repositories.all.find((candidate) => conflictedEntries(candidate.state.status).length > 0) ?? this.repositories.all[0];
  }

  /** `target` as the last rescan left it: a rescan makes new `Repository` objects, so one held from before is stale. */
  private now(target: Repository): Repository {
    return this.repositories.atRoot(target.root) ?? target;
  }

  /** REQ-CNF-001: the list, with a type and the actions that apply to it per file. */
  async resolveConflicts(repository?: Repository): Promise<void> {
    const target = this.target(repository);
    if (!target) return;

    const conflicts = conflictedEntries(target.state.status);
    if (conflicts.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('There are no conflicted files.'));
      return;
    }

    const context = await this.contextFor(target);
    const sides = sidesFor(context);
    const titles = columnTitles(sides);
    const source = context.operation === 'none'
      ? notedSource(this.repositories.conflictNotes.get(target.root), conflicts.map((entry) => entry.path))
      : null;

    const picked = await vscode.window.showQuickPick(
      conflicts.map((entry) => {
        const kind = conflictKind(entry.conflict ?? '');
        return {
          label: entry.path,
          // REQ-CNF-002: the type, in the specification's vocabulary, on every row.
          description: conflictLabel(entry.conflict ?? ''),
          detail: describeActions(kind, titles),
          path: entry.path,
          // Not `kind`: VS Code's own `QuickPickItem.kind` is the separator marker, and a
          // conflict type in that field is a type error at best and a broken list at worst.
          conflict: kind,
        };
      }),
      {
        // REQ-CNF-030: which operation produced this, in that operation's own words.
        title: localise(mergedWithConflicts(operationTitle(source ? sourceOperation(source) : context.operation))),
        placeHolder: localise(source ? sourceFraming(source) : framingFor({
          operation: context.operation,
          commit: context.incoming,
          author: context.author,
          subject: sides.theirs,
          other: sides.yours,
        })),
        canPickMany: true,
      },
    );
    if (!picked || picked.length === 0) return;

    const kinds = new Set(picked.map((entry) => entry.conflict));
    const first = picked[0] as { conflict: ReturnType<typeof conflictKind> };
    const actions = actionsFor(first.conflict);
    // A mixed selection has no single pair of labels that is true of all of it.
    // `action — pane title`: two labels this layer already has, joined for display. Both
    // halves are localised where they are built, so what is placed here is finished text.
    const labels = kinds.size === 1
      ? [`${actions.yours} — ${titles.yours}`, `${actions.theirs} — ${titles.theirs}`]
      : [`${vscode.l10n.t('Accept Yours')} — ${titles.yours}`,
        `${vscode.l10n.t('Accept Theirs')} — ${titles.theirs}`];
    if (kinds.size === 1 && actions.merge !== null) labels.push(actions.merge);

    const choice = await vscode.window.showQuickPick(labels, {
      title: localise(message('{0} {0,choice,1#file|2#files}', picked.length)),
    });
    if (!choice) return;

    if (choice === actions.merge) {
      // the merge view, on a Uri: `entry.path` is repository-relative, and a
      // string reaches a command that takes a Uri or a tree node and opens nothing at all. The view holds one file, so a multi-file pick opens the first; the
      // list is there again for the next.
      const [first] = picked;
      if (first) {
        await vscode.commands.executeCommand('gongjubao.openMergeEditor',
          vscode.Uri.file(join(target.root, first.path)));
      }
      return;
    }

    await this.accept(target, choice.startsWith(actions.yours) || choice.startsWith('Accept Yours') ? 'yours' : 'theirs',
      picked.map((entry) => entry.path));
  }

  /** REQ-CNF-003: works on a multi-selection, taking one side wholesale. */
  async acceptYours(paths: readonly string[], page?: Asking): Promise<void> {
    await this.acceptSide('yours', paths, page);
  }

  async acceptTheirs(paths: readonly string[], page?: Asking): Promise<void> {
    await this.acceptSide('theirs', paths, page);
  }

  /** REQ-CNF-034: a delete/modify conflict's two outcomes, on a multi-selection; each file's side from its kind. */
  async keepModified(paths: readonly string[], page?: Asking): Promise<void> {
    await this.acceptSide('modified', paths, page);
  }

  async keepDeleted(paths: readonly string[], page?: Asking): Promise<void> {
    await this.acceptSide('deleted', paths, page);
  }

  /**
   * `paths` are the selected rows' workspace paths. Each goes to the repository that owns it,
   * as the path git expects there (REQ-GIT-034). Matched as they are against git's
   * repository-relative paths in the first repository with any conflict, with the folder
   * below its repository's root, Accept on `x.ts` would resolve the root's `x.ts`.
   */
  private async acceptSide(side: Choice, paths: readonly string[], page?: Asking): Promise<void> {
    // A submodule pointer's path is also the submodule's root; its conflict is the host's.
    const pointers = new Map(this.repositories.all.flatMap((repository) => repository.state.status.entries
      .filter((entry) => entry.submodule !== undefined)
      .map((entry) => [repository.workspacePath === '' ? entry.path : `${repository.workspacePath}/${entry.path}`, repository.workspacePath] as const)));
    const done: string[] = [];
    for (const batch of fanOut(this.repositories.resolver, paths, pointers).batches) {
      const target = this.repositories.all.find((candidate) => candidate.workspacePath === batch.repository.root);
      // Cancel in one repository, on its question or its review page, stops the others' too.
      if (target && !(await this.accept(target, side, batch.repositoryPaths, page, done))) break;
    }
  }

  /**
   * Resolve, grouping by conflict kind.
   *
   * Grouped because the commands differ: the side that *deleted* the file has nothing to
   * check out — measured, `git checkout --ours` on a `DU` path is
   * `error: path '<p>' does not have our version` — so those paths are removed instead.
   *
   * Safety:
   * - The paths are checked against the index **now** (`ls-files -u`), not the status snapshot
   *   behind the rows: a path resolved and staged since, and edited again, is no longer a
   *   conflict, and taking a side would overwrite that work. Such paths are left as they are.
   * - The kind comes from the stages git holds, which is what git goes by.
   * - A working file that is not what git wrote for the conflict (edited by hand) is saved into
   *   git's object store first (`hash-object -w`, its id logged), and the user is asked before
   *   it is replaced: Accept Yours/Theirs, Keep Deleted and the Resolve Conflicts list all
   *   replaced or deleted such files without a word, and nothing kept a copy.
   * - A submodule pointer (mode 160000) is staged by id: `checkout --theirs` cannot take a
   *   gitlink from a stage, and staged ours instead, silently.
   *
   * False on Cancel, in an untrusted workspace, or when the files changed while the question was open: the caller goes on to
   * no other repository.
   * `done` has the repositories where it resolved something before; this one is added when it does.
   */
  private async accept(target: Repository, choice: Choice, paths: readonly string[], page?: Asking, done: string[] = []): Promise<boolean> {
    // Git's own refusal comes only with the first command that writes, after the question below.
    if (refuseWhenUntrusted(CHOICE_TITLES[choice], undefined, { git: this.repositories.git, root: target.root })) return false;
    // Read before all that the question says, for the comparison after its answer.
    const disk = diskNow(target.root, paths);
    const found = await this.unmergedNow(target, paths);
    if (found === null) return true;
    // REQ-CNF-034: Keep Modified and Keep Deleted take each file's side from the stages git holds now; a file the
    // keep does not apply to (no deleted side) is left as it is, and said.
    const sideOf = (stages: Readonly<Partial<Record<1 | 2 | 3, Stage>>>) =>
      choice === 'yours' || choice === 'theirs' ? choice : keepSide(choice, kindOfStages(stages));
    const unmerged: Unmerged = new Map([...found].filter(([, stages]) => sideOf(stages) !== null));
    const notApplicable = [...found.keys()].filter((path) => !unmerged.has(path));
    if (notApplicable.length > 0) {
      void safeWindow.showInformationMessage(localise(message(
        '{0} {0,choice,1#file has|2#files have} no deleted side and {0,choice,1#was|2#were} left as {0,choice,1#it is|2#they are}: {1}',
        notApplicable.length, notApplicable)));
    }
    const stale = paths.filter((path) => !found.has(path));
    if (stale.length > 0) {
      void safeWindow.showInformationMessage(localise(message(
        '{0} {0,choice,1#file is|2#files are} no longer conflicted and {0,choice,1#was|2#were} left as {0,choice,1#it is|2#they are}: {1}',
        stale.length, stale)));
    }
    if (unmerged.size === 0) {
      await this.repositories.rescan();
      return true;
    }

    // Where the chosen side has no submodule, git deletes its folder with all in it, and keeps no copy: `rm -f` for no
    // file, and `checkout` to write a file there, which deletes a plain folder too.
    const chosenOf = (stages: Readonly<Partial<Record<1 | 2 | 3, Stage>>>) => stages[sideOf(stages) === 'yours' ? 2 : 3];
    const submodules = [...unmerged].filter(([path, stages]) => chosenOf(stages)?.mode !== GITLINK
      && (Object.values(stages).some((stage) => stage.mode === GITLINK) || onDisk(join(target.root, path)) === 'folder')).map(([path]) => path);
    const work = await this.workIn(target, submodules);
    if (work === null) return true;
    // `git rm` moves the submodule's own repository into `modules` first; `checkout` deletes it with the folder.
    const goes = (path: string) => work.get(path)?.own === true && chosenOf(unmerged.get(path) ?? {}) !== undefined;
    const held = submodules.filter((path) => goes(path) || hasWork(work.get(path) as SubmoduleWork));
    if (held.length > 0) {
      const asked = await repositoryNow(this.repositories.git, target.root);
      const remove = vscode.l10n.t('Delete');
      const picked = await askEither(page, {
        repository: { git: this.repositories.git, root: target.root },
        message: localise(message('{0} deletes {1,choice,1#a folder|2#{1} folders} with all that is in {1,choice,1#it|2#them}.', CHOICE_TITLES[choice], held.length)),
        list: held.map((path) => localise(workLine(path, work.get(path) as SubmoduleWork))),
        detail: held.some(goes)
          ? vscode.l10n.t('The files are lost, and so are the commits and the stashes of a repository that is in the folder itself: no copy is kept. Push the commits first to keep them.')
          : vscode.l10n.t('The changed and the ignored files are lost: no copy is kept. The commits and the stashes stay in the git directory of this repository, under modules.'),
        buttons: [remove],
      });
      if (picked !== remove) {
        this.cancelledAt(target, choice, done);
        return false;
      }
      if (diskNow(target.root, paths) !== disk || !unchanged(asked, await repositoryNow(this.repositories.git, target.root))) {
        changedMeanwhile(CHOICE_TITLES[choice], { repository: target.identity.label, done });
        await this.repositories.rescan();
        return false;
      }
    }

    // What was changed by hand since git wrote it, saved once the user says replace it.
    const edited: { path: string }[] = [];
    for (const [path, stages] of unmerged) {
      if (!(await this.asGitWrote(target, path, stages))) edited.push({ path });
    }
    if (edited.length > 0) {
      const asked = await repositoryNow(this.repositories.git, target.root);
      const replace = vscode.l10n.t('Replace');
      const copies = vscode.l10n.t('A copy of each is kept in git\'s object store; the GongJuBao log names it.');
      const picked = await askEither(page, {
        repository: { git: this.repositories.git, root: target.root },
        message: localise(message('{0} {0,choice,1#file has|2#files have} changes made after the conflict, which taking a side replaces: {1}',
          edited.length, edited.map((each) => each.path))),
        page: {
          title: localise(message('Replace the changes made after the conflict?')),
          text: `${localise(message('{0} {0,choice,1#file has|2#files have} changes made after the conflict, which taking a side replaces.', edited.length))}\n\n${copies}`,
          list: edited.map((each) => each.path),
        },
        detail: copies, buttons: [replace],
      });
      if (picked !== replace) {
        this.cancelledAt(target, choice, done);
        return false;
      }
      if (diskNow(target.root, paths) !== disk || !unchanged(asked, await repositoryNow(this.repositories.git, target.root))) {
        changedMeanwhile(CHOICE_TITLES[choice], { repository: target.identity.label, done });
        await this.repositories.rescan();
        return false;
      }
      for (const { path } of edited) {
        if (!(await keepCopy(this.repositories.git, target.root, path,
          `Before ${CHOICE_TITLES[choice]}, changed after the conflict`, this.output))) {
          void safeWindow.showErrorMessage(vscode.l10n.t('Could not keep a copy of {0}; nothing was resolved.', path));
          return true;
        }
      }
    }

    // Read again as late as possible: a question was open, and a submodule's files are in no comparison above.
    if (submodules.length > 0) {
      const now = await this.workIn(target, submodules);
      if (now === null) return true;
      if (submodules.some((path) => now.get(path)?.seen !== work.get(path)?.seen)) {
        changedMeanwhile(CHOICE_TITLES[choice], { repository: target.identity.label, done });
        await this.repositories.rescan();
        return false;
      }
    }

    const pointers: string[][] = [];
    const bySide = new Map<string, string[]>();
    for (const [path, stages] of unmerged) {
      const side = sideOf(stages) as 'yours' | 'theirs';
      const chosen = chosenOf(stages);
      // A gitlink is staged by its id.
      if (chosen?.mode === GITLINK) {
        pointers.push(['update-index', '--cacheinfo', `${GITLINK},${chosen.sha},${path}`]);
        continue;
      }
      const key = `${kindOfStages(stages)}\0${side}`;
      bySide.set(key, [...(bySide.get(key) ?? []), path]);
    }

    for (const args of [...pointers, ...[...bySide].flatMap(([key, group]) => {
      const [kind, side] = key.split('\0') as [ReturnType<typeof conflictKind>, 'yours' | 'theirs'];
      return resolveArgs(kind, side, group);
    })]) {
      const result = await this.repositories.git.run(args, { cwd: target.root, intent: 'mutate' });
      if (result.exitCode !== 0) {
        // Cancel on a group's review page stops the rest, and is not an error.
        if (!result.cancelled) {
          void safeWindow.showWarningMessage(vscode.l10n.t('Could not resolve: {0}.', gitReason(result)));
          this.output.warn(`${args.join(' ')} failed: ${result.stderr}`);
        }
        await this.repositories.rescan();
        return !result.cancelled;
      }
      if (!done.includes(target.identity.label)) done.push(target.identity.label);
    }
    await this.repositories.rescan();
    return true;
  }

  /** The work in each of these submodules; null, said, when one could not be read. */
  private async workIn(target: Repository, submodules: readonly string[]): Promise<Map<string, SubmoduleWork> | null> {
    const found = new Map<string, SubmoduleWork>();
    for (const path of submodules) {
      const work = await submoduleWork(this.repositories.git, target.root, path);
      if (work === null) {
        void safeWindow.showErrorMessage(vscode.l10n.t('The submodule {0} could not be read, so what would be lost with it is unknown. Nothing was resolved.', path));
        return null;
      }
      if ('repository' in work) {
        void safeWindow.showErrorMessage(vscode.l10n.t('{0} would be deleted with the git repository {1}, and no copy is kept of its commits. Nothing was resolved. Move the repository to another place first.', path, work.repository));
        return null;
      }
      found.set(path, work);
    }
    return found;
  }

  /** Says where a choice over several repositories stopped, when it was done in one before. */
  private cancelledAt(target: Repository, choice: Choice, done: readonly string[]): void {
    if (done.length === 0) return;
    void safeWindow.showInformationMessage(localise(message('{0} was cancelled at the repository {1}. {0} was already done in {2}.', CHOICE_TITLES[choice], target.identity.label, done)));
  }

  /** The index's unmerged stages for these paths, now; null when git could not say. */
  private async unmergedNow(target: Repository, paths: readonly string[]): Promise<Unmerged | null> {
    const listed = await this.repositories.git.textOrNull(['ls-files', '-u', '-z', '--', ...paths], { cwd: target.root });
    if (listed === null) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not read the conflicts from the index; nothing was resolved.'));
      return null;
    }
    return parseUnmerged(listed);
  }

  /**
   * Whether the working file is what git wrote for this conflict: absent, a link or directory
   * (nothing of the user's to lose here), one of its stages, or — for a content conflict — the
   * merge of its stages with markers, labels aside (`git merge-file`, which reads the
   * repository's `merge.conflictStyle`). Anything else was changed by hand. Errs towards "changed":
   * a false alarm asks a question, a miss loses work.
   */
  private async asGitWrote(target: Repository, path: string, stages: Readonly<Partial<Record<1 | 2 | 3, Stage>>>): Promise<boolean> {
    const full = join(target.root, path);
    let status;
    try {
      status = lstatSync(full);
    } catch {
      return true;
    }
    if (!status.isFile()) return true;
    const sha = (await this.repositories.git.textOrNull(['hash-object', '--', path], { cwd: target.root }))?.trim();
    if (!sha) return false;
    if ([stages[1], stages[2], stages[3]].some((stage) => stage?.sha === sha)) return true;
    // A content conflict with a base: git's merge of the three blobs (`--object-id`, git 2.43+;
    // an older git, or an add/add with no base, counts as changed — it only asks a question).
    if (!stages[1] || !stages[2] || !stages[3]) return false;
    // merge-file exits with the number of conflicts, so its output is read whatever the code (`text`).
    // At the file's conflict-marker-size, which git's merge wrote; merge-file alone writes 7.
    const size = await markerSizeAt(this.repositories.git, target.root, path);
    const output = await this.repositories.git.text(
      ['merge-file', '-p', '--object-id', ...markerSizeArgs(size), '-L', 'ours', '-L', 'base', '-L', 'theirs', stages[2].sha, stages[1].sha, stages[3].sha],
      { cwd: target.root });
    if (output === '') return false;
    // Compared as git stores them: with `core.autocrlf` or `eol=crlf` the file on disk
    // has CRLF and merge-file's output, a blob, has LF, so the raw bytes never matched. The file's
    // text goes through its own clean filters (`--path`), the merge output through none.
    const hash = async (text: string, filters: string[]) =>
      (await this.repositories.git.textOrNull(['hash-object', ...filters, '--stdin'], { cwd: target.root, stdin: text }))?.trim();
    const mine = await hash(withoutMarkerLabels(readFileSync(full, 'utf8')), [`--path=${path}`]);
    return mine !== undefined && mine === await hash(withoutMarkerLabels(output), ['--no-filters']);
  }

  /** A cherry-pick or revert that git stopped before a commit: its Continue would drop that commit and end with 0. */
  private async refusedToLeaveOut(target: Repository): Promise<boolean> {
    const { operation } = target.state;
    if (operation !== 'cherry-pick' && operation !== 'revert') return false;
    const label = describeOperation(operation).labels.continue;
    // Before a command for a terminal is named: git would run it there with the configuration of this repository.
    if (refuseWhenUntrusted(label, undefined, { git: this.repositories.git, root: target.root })) return true;
    const state = (name: string): string => nodeFileSystem.readFile(join(target.gitDir, 'sequencer', name)) ?? '';
    const git = this.repositories.git;
    const left = leftOutByContinue(state('todo'), state('abort-safety'), await resolveRef(git, target.root, 'HEAD'));
    // The heads are asked of git: a reftable repository has no files for them.
    if (!left || await resolveRef(git, target.root, 'CHERRY_PICK_HEAD') !== '' || await resolveRef(git, target.root, 'REVERT_HEAD') !== '') return false;
    const options = sequenceOptions((await git.records(['config', '--file', join(target.gitDir, 'sequencer', 'opts'), '--null', '--list'], { cwd: target.root })).records);
    // With `--no-commit` HEAD never moves and a conflict writes no head: this can be any stop, and git's own answer holds.
    if (options.noCommit) return false;
    // A skip runs `reset --merge`, which deletes a staged new file from the disk too: no way on is named until nothing is
    // staged. Git's own answer here, "commit your changes", would move HEAD and hide the commit that is left out.
    if ((await git.run(['diff', '--cached', '--quiet', '--ignore-submodules=none', 'HEAD', '--'], { cwd: target.root })).exitCode !== 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started: git stopped at {1} "{2}", and would now go on with the commit after it. There are staged changes, which can be lost on the way to go on. Unstage or stash them first, then choose {0} again.', label, left.id, left.subject));
      return true;
    }
    const command = ['git', operation, ...options.words, left.id].join(' ');
    void safeWindow.showWarningMessage(operation === 'cherry-pick'
      ? vscode.l10n.t('{0} was not started: git stopped at {1} "{2}", and would now go on with the commit after it. To apply {1}, run {3} in a terminal, and when that succeeded, choose Skip Commit. To leave {1} out, choose only Skip Commit.', label, left.id, left.subject, command)
      : vscode.l10n.t('{0} was not started: git stopped at {1} "{2}", and would now go on with the commit after it. To revert {1}, run {3} in a terminal, and when that succeeded, run git revert --skip. To leave {1} out, run only git revert --skip.', label, left.id, left.subject, command));
    return true;
  }

  /**
   * REQ-CNF-031: Continue is offered only when nothing is unresolved.
   *
   * A conflict counts as resolved once it is staged, which is what makes the unmerged entry
   * disappear from `git status`. Offering Continue earlier means offering an action git will
   * refuse, which REQ-GIT-013 already rules out for the same reason.
   *
   * `false` when the operation has not finished; `'finished'` when it has and nothing said so;
   * `'reported'` when it has and a message about it was shown (the automatic
   * Continue's status bar message is for `'finished'` only).
   */
  async continueOperation(repository?: Repository, progress?: Progress): Promise<Continued> {
    const target = this.target(repository);
    if (!target || target.state.operation === 'none') return false;
    if (this.refusedForModify(target)) return false;

    const unresolved = conflictedEntries(target.state.status).length;
    if (!canContinue(unresolved)) {
      // The reason is a message nested inside the sentence reporting it, so both halves are
      // translated. `?? message('')` is unreachable: `continueTooltip` returns null exactly
      // when there are no unresolved files, which is the branch `canContinue` has already
      // excluded — the compiler cannot see that through two functions, and a non-null
      // assertion would hide the day one of them changes.
      void safeWindow.showWarningMessage(
        localise(message('{0} is unavailable: {1}.',
          describeOperation(target.state.operation).labels.continue,
          continueTooltip(unresolved) ?? message(''))),
        vscode.l10n.t('Resolve Conflicts…'),
      ).then((picked) => {
        if (picked) void this.resolveConflicts(target);
      });
      return false;
    }

    const args = continueArgs(target.state.operation);
    if (!args) return false;
    if (await this.refusedToLeaveOut(target)) return false;
    // A rebase planned in this extension's editor continues with its own plan
    // (its reworded messages), and only that rebase; a reword or squash no plan answers (a rebase
    // started elsewhere, or a row added since with --edit-todo) is not continued here.
    const planned = target.state.operation === 'rebase' ? this.plannedRebase(target) : undefined;
    if (target.state.operation === 'rebase') {
      const rebaseFile = (name: string): string => nodeFileSystem.readFile(join(target.gitDir, 'rebase-merge', name)) ?? '';
      const rows = rowsNeedingEditor(rebaseFile('done'), rebaseFile('git-rebase-todo'), planned?.todo);
      if (rows.length > 0) {
        void safeWindow.showWarningMessage(
          vscode.l10n.t('Continue Rebase was not started: git asks for a commit message in an editor for {0}, which this window cannot show. Continue the rebase in a terminal with git rebase --continue. Nothing was changed.', rows.join('; ')));
        return false;
      }
    }
    // Git refuses this Continue while a file has unstaged changes, in words that name
    // none of them; the files are named here instead, and git is not run.
    const label = describeOperation(target.state.operation).labels.continue;
    const unstaged = async (): Promise<string[]> =>
      unstagedPaths((await this.repositories.git.textOrNull(UNSTAGED_READ, { cwd: target.root })) ?? '');
    if (continueNeedsStaged(target.state.operation)) {
      const paths = await unstaged();
      if (paths.length > 0) return this.refusedUnstaged(target, label, paths, progress);
    }
    // Read before git ends the rebase and removes what it is read from.
    const id = rebaseId(target);
    const noun = operationNoun(target.state.operation);
    // git writes that refusal to stdout, not stderr (measured): kept, so it is recognised below.
    let stdout = '';
    // REQ-CNF-053: `progress` is told when git starts (after a review page, never during one); the promise
    // it gets ends with the rescan, and what it answers (its progress taken down) is waited for before anything below
    // says something or asks the user.
    let ran = (): void => undefined;
    const running = new Promise<void>((resolve) => { ran = resolve; });
    let ended: PromiseLike<unknown> | void = undefined;
    let told = false;
    let result: RunResult;
    const before = await stashesBefore(this.repositories.git, target);
    try {
      result = await this.repositories.git.run(args, {
        cwd: target.root, intent: 'mutate', env: { ...(planned?.env ?? CONTINUE_ENV) }, onStdout: (chunk) => (stdout += chunk),
        onSpawn: () => { if (!told) { told = true; ended = progress?.(running); } },
      });
      // The Continue that ends a rebase is where git puts its own autostash back.
      await takeStranded(this.repositories.git, target, before);
      await this.repositories.rescan();
    } finally {
      ran();
    }
    await ended;
    // Declined on its review page: nothing ran, and that is no failure.
    if (result.cancelled) return false;
    // Read after the rescan: a rebase can exit 0 at an `edit` stop. Asked of this rebase: an operation that began
    // before it (a bisect) or since is still in progress when it has ended, and its entries are handled all the same.
    if (result.exitCode === 0) {
      if (id === '' ? this.now(target).state.operation !== 'none' : rebaseId(target) === id) return false;
      return (await this.restoreRemembered(target, id, noun)) ? 'reported' : 'finished';
    }
    // The next commit's conflict is where a sequence stops,
    // not a failure — said as a stop; anything else is the `Could not …` failure shape.
    if (conflictedEntries(this.now(target).state.status).length > 0) {
      const resolve = vscode.l10n.t('Resolve Conflicts');
      void safeWindow.showWarningMessage(vscode.l10n.t('Continued, and stopped at the next conflict in {0}: {1}.', target.identity.label, gitReason(result)), resolve)
        .then((picked) => (picked === resolve ? this.resolveConflicts(this.now(target)) : undefined));
      return false;
    }
    // Refused for unstaged changes after all (a file changed since the check, or an operation the
    // check does not cover): the files, not git's line, which says to resolve what is resolved.
    const paths = refusedForUnstaged({ stdout, stderr: result.stderr }) ? await unstaged() : [];
    if (paths.length > 0) return this.refusedUnstaged(target, label, paths, progress);
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not continue in {0}: {1}.', target.identity.label, gitReason(result)));
    return false;
  }

  /**
   * REQ-CNF-050: the refusal names the files and offers the three ways on. Awaited, so the
   * command ends when the chosen way has; as `continueOperation`.
   */
  private async refusedUnstaged(target: Repository, label: string, paths: readonly string[], progress?: Progress): Promise<Continued> {
    const stage = vscode.l10n.t('Stage and Continue');
    const show = vscode.l10n.t('Show Changes');
    const stash = vscode.l10n.t('Stash and Continue');
    const noun = operationNoun(target.state.operation);
    const picked = await safeWindow.showWarningMessage(localise(unstagedRefusal(label, paths)), stage, show, stash);
    if (picked === show) {
      // ponytail: focuses the Changes tree, where the files are listed, without selecting them; selecting
      // each needs `TreeView.reveal`, which needs `getParent` on the Changes provider.
      await vscode.commands.executeCommand('gongjubao.changes.focus');
      return false;
    }
    if (picked === stage) {
      // They go into the commit being replayed; the check runs again before git does.
      const added = await this.repositories.git.run(stageUnstagedArgs(paths), { cwd: target.root, intent: 'mutate' });
      await this.repositories.rescan();
      if (added.cancelled) return false;
      if (added.exitCode !== 0) {
        failed(localise(message('Could not stage {0}: {1}.', namedFiles(paths), gitReason(added))));
        return false;
      }
      if (!(await this.continueOperation(target, progress))) return false;
      void safeWindow.showInformationMessage(localise(message('Staged your changes to {0} and continued {1}.', namedFiles(paths), noun)));
      return 'reported';
    }
    if (picked !== stash) return false;
    const named = `gongjubao: continue ${target.identity.label} ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}`;
    const { pushed, ref } = await stashAll(this.repositories.git, target, named, undefined, stashUnstagedArgs(named, paths));
    await this.repositories.rescan();
    if (pushed.cancelled) return false;
    if (pushed.exitCode !== 0) {
      // Old git can fail after it has made the entry.
      void stashPushFailed(target, ref
        ? vscode.l10n.t('Could not stash your changes: {0}. The stash {1} was made all the same and may hold your changes staged; check the stash and the staged files before you continue.', gitReason(pushed), ref.slice(0, 12))
        : vscode.l10n.t('Could not stash your changes: {0}.', gitReason(pushed)), ref);
      return false;
    }
    if (ref === null) return this.continueOperation(target, progress);
    const short = ref.slice(0, 12);
    // Remembered, so the Continue that ends this rebase, now or after a later stop, restores it.
    this.remember(target, { id: rebaseId(target), ref, paths });
    // The entry one click away, as every other message that keeps one.
    const kept = (): void => void offerKeptStash(this.repositories.git, target, ref, {
      text: localise(message('Your changes are in the stash {0}: {1} stopped before its end. They are restored when {1} finishes with Continue; if it ends another way, Copy Restore Command gives the command that restores only them.', short, noun)),
      ...restoring(target, ref),
    });
    let finished: Continued;
    try {
      finished = await this.continueOperation(target, progress);
    } catch (error) {
      // The changes are stashed: whatever went wrong, the user is told where they are.
      kept();
      throw error;
    }
    if (!finished) {
      // A stop (the next conflict, a refusal), a decline or a failure: restoring them now would mix them in.
      kept();
      return false;
    }
    // The Continue that finished restored them, and said so.
    return finished;
  }

  /**
   * After a Continue that ended the rebase `id`, the entries remembered for it put
   * back, oldest first, each all or nothing (`restoreStashed`), the one made before the rebase
   * as a whole with its staging (`restoreAside`, which says so itself); entries of another operation are
   * forgotten, and an entry no longer in the stash list (dropped or popped since) is passed over in
   * silence: its commit can still be read, and restoring it would bring back what the user threw away.
   * True when anything was said.
   */
  private async restoreRemembered(target: Repository, id: string, noun: Message): Promise<boolean> {
    const held = await this.listedFor(target, id);
    // One message for every entry restored; one that could not be says so on its own.
    const restored: string[] = [];
    for (const { ref, paths, before } of held) {
      if (before) await this.restoreBefore(before);
      else if (await this.restoreStashed(target, ref, paths, noun)) restored.push(...paths);
    }
    if (restored.length > 0) {
      void safeWindow.showInformationMessage(localise(message('Continued {0} in {1} and restored your changes to {2}.', noun, target.identity.label, namedFiles([...new Set(restored)].sort()))));
    }
    return held.length > 0;
  }

  /**
   * The entry made before a rebase that has ended, back as a whole, or kept and named. `ended`: a rebase in progress
   * by now is another one, which the entry does not wait for. The message may stay open, so it is not waited for.
   */
  private async restoreBefore(before: SetAside): Promise<void> {
    const { said } = await restoreAside(this.repositories, { ...before, ended: true });
    said?.catch((error: unknown) => this.output.error(`The message about the stash ${before.sha} failed: ${String(error)}`));
  }

  /**
   * The entries remembered for the rebase `id` that are still in the stash list. With `forget`,
   * every entry of `target` is forgotten once the list was read; a list git could not give keeps
   * them and answers none.
   */
  private async listedFor(target: Repository, id: string, forget = true): Promise<Kept[]> {
    const held = (this.stashed.get(target.root) ?? []).filter((each) => each.id === id);
    const list = held.length === 0 ? '' : await this.repositories.git.textOrNull(stashListArgs(), { cwd: target.root });
    if (list === null) return [];
    const listed = new Set(parseStashList(list).map((each) => each.sha));
    const still = held.filter((each) => listed.has(each.ref));
    // What is no longer in the stash list, or belongs to another rebase, is not kept for later.
    if (forget || held.length === 0) this.stashed.delete(target.root);
    else this.stashed.set(target.root, still);
    return still;
  }

  /** The entries made at the stops of the rebase in progress, which an Abort leaves in the stash, by short commit. */
  async keptByAbort(target: Repository): Promise<string[]> {
    return (await this.listedFor(target, rebaseId(target), false)).filter((each) => !each.before).map((each) => each.ref.slice(0, 12));
  }

  /**
   * Before an Abort, or a Skip: what to say once it has run. The rebase it
   * aborts went back to where it started, so the changes set aside at its stops are not put back
   * over that, and a Skip that ends it is not the Continue they wait for; each entry still in the
   * stash is named, with the restore to copy. The entry made before the rebase goes back after an
   * Abort, when HEAD is at the commit it was made on. Nothing when the rebase is still on.
   */
  aborting(target: Repository, action: 'abort' | 'skip' = 'abort'): () => Promise<void> {
    const id = rebaseId(target);
    const noun = operationNoun(target.state.operation);
    return async () => {
      if (id !== '' && rebaseId(target) === id) return;
      for (const { ref, before } of await this.listedFor(target, id)) {
        const short = ref.slice(0, 12);
        if (before && action === 'abort') {
          const [head, base] = [await this.text(target, ['rev-parse', '--verify', '--end-of-options', 'HEAD']), await this.text(target, ['rev-parse', '--verify', '--end-of-options', `${ref}^1`])];
          if (head !== null && head === base) {
            await this.restoreBefore(before);
            continue;
          }
        }
        if (before) {
          void offerKeptStash(this.repositories.git, target, ref, {
            text: localise(action === 'abort'
              ? message('Aborted {1} in {2}, but HEAD is not at the commit your changes were set aside on, so they were not put back: they are still in the stash {0}. Copy Restore Command gives the command that restores them.', short, noun, target.identity.label)
              : message('The rebase in {1} ended after a Skip, so your changes set aside before it were not put back: they are still in the stash {0}. Copy Restore Command gives the command that restores them.', short, target.identity.label)),
            copy: restoreAsideCommand(target.root, ref),
            drop: false,
          });
          continue;
        }
        void offerKeptStash(this.repositories.git, target, ref, {
          text: localise(action === 'abort'
            ? message('Aborted {1} in {2}, so your changes were not restored: they are still in the stash {0}. Copy Restore Command gives the command that restores only them.', short, noun, target.identity.label)
            : message('The rebase in {1} ended after a Skip, so your changes were not restored: they are still in the stash {0}. Copy Restore Command gives the command that restores only them.', short, target.identity.label)),
          ...restoring(target, ref),
          // HEAD is back at the start (or past the resolved commits, after a Skip), so the list's Pop and Apply conflict on every resolved file.
          show: false,
        });
      }
    };
  }

  /**
   * The named files' unstaged changes back from the entry `ref`, then the entry dropped; `true`
   * when both were done; kept and named while another operation is in progress. Never a pop of the entry: its worktree
   * tree is built on the whole index, and a pop replayed the staged resolutions over the new commits.
   */
  private async restoreStashed(target: Repository, ref: string, paths: readonly string[], noun: Message): Promise<boolean> {
    const short = ref.slice(0, 12);
    if (this.now(target).state.operation !== 'none') {
      void offerKeptStash(this.repositories.git, target, ref, {
        text: localise(message('Continued {1} in {2}, but another operation is in progress, so your changes were not restored: they are still in the stash {0}. Once that operation has ended, Copy Restore Command gives the command that restores only them.', short, noun, target.identity.label)),
        ...restoring(target, ref),
      });
      return false;
    }
    const patch: Buffer[] = [];
    const read = await this.repositories.git.run(restoreDiffArgs(ref, paths), { cwd: target.root, onStdoutBytes: (chunk) => patch.push(chunk) });
    const bytes = Buffer.concat(patch);
    // An empty patch (nothing left to restore) is no failure; `apply` would refuse it.
    const applied = read.exitCode !== 0 || bytes.length === 0 ? read : await this.repositories.git.run([...RESTORE_APPLY], { cwd: target.root, intent: 'mutate', stdin: bytes });
    await this.repositories.rescan();
    if (applied.exitCode !== 0) {
      // Kept, all of it: `apply` changes nothing when any hunk does not fit.
      void offerKeptStash(this.repositories.git, target, ref, {
        text: localise(message('Continued {1} in {2}, but your changes could not be restored over the new commits: they are still in the stash {0}. Once the files allow it, Copy Restore Command gives the command that restores only them.', short, noun, target.identity.label)),
        ...restoring(target, ref),
      });
      return false;
    }
    const dropped = await dropStashEntry(this.repositories.git, target, ref);
    // Never declined: stash commands are not reviewed (scope.ts).
    if (dropped.exitCode !== 0) {
      failed(vscode.l10n.t('Restored your changes, but could not drop the stash {0} that held them: {1}.', short, gitReason(dropped)));
    }
    return dropped.exitCode === 0;
  }

  /**
   * REQ-CNF-030: the merge view's side headings for what produced this conflict, finished
   * text; a side with nothing specific is absent and the view keeps its own heading.
   */
  async paneTitlesFor(target: Repository): Promise<{ ours?: string; theirs?: string; oursCommit?: string; theirsCommit?: string; incoming?: string }> {
    const context = await this.contextFor(target);
    const sides = sidesFor(context);
    const conflicted = conflictedEntries(target.state.status).map((entry) => entry.path);
    const titles = paneTitles({
      operation: context.operation,
      subject: sides.theirs,
      other: sides.yours,
      source: context.operation === 'none' ? notedSource(this.repositories.conflictNotes.get(target.root), conflicted) : null,
    });
    // REQ-CNF-040: each side's heading names its ref and commit, `<ref> · <short>` (mockup
    // merge-narrow) — ours is HEAD (the commit replayed onto, in a rebase), theirs the
    // operation's incoming head.
    const oursSha = await this.text(target, ['rev-parse', '--short', 'HEAD']);
    const theirsSha = context.incomingSha?.slice(0, oursSha?.length ?? 7) ?? null;
    const commit = (sha: string | null, ref: string | null): string | undefined => (sha ? (ref ? `${ref} · ${sha}` : sha) : undefined);
    const oursCommit = commit(oursSha, context.operation === 'rebase' ? context.rebaseOnto : context.branch);
    const theirsCommit = commit(theirsSha, context.operation === 'rebase' ? context.rebaseHeadName?.replace(/^refs\/heads\//, '') ?? null : context.incoming);
    return {
      ...(titles.ours ? { ours: localise(titles.ours) } : {}),
      ...(titles.theirs ? { theirs: localise(titles.theirs) } : {}),
      ...(oursCommit ? { oursCommit } : {}),
      ...(theirsCommit ? { theirsCommit } : {}),
      // REQ-BLM-031: the incoming head in full, which the merge view's right-hand blame names.
      ...(context.incomingSha ? { incoming: context.incomingSha } : {}),
    };
  }

  /**
   * Where "Yours" and "Theirs" come from (REQ-CNF-004).
   *
   * Read from `.git`, not inferred. During a rebase HEAD is detached, so "the branch I am
   * on" is not merely the wrong answer — it does not exist. `rebase-merge/head-name` is the
   * branch being rebased, which is the *theirs* side, and `onto` is what it is being replayed
   * onto, which is *yours*.
   */
  private async contextFor(target: Repository): Promise<ConflictContext & { author: string | null; incomingSha: string | null }> {
    // `gitDir`, not `<root>/.git`: in a linked worktree `.git` is a file naming the real one.
    const gitDir = target.gitDir;
    const readIf = (relative: string): string | null => nodeFileSystem.readFile(join(gitDir, relative))?.trim() ?? null;

    const onto = readIf('rebase-merge/onto');
    // REQ-GIT-050: through git, since a reftable repository keeps all but MERGE_HEAD as refs.
    let incomingSha: string | null = null;
    for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD']) {
      incomingSha = (await this.repositories.git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', name], { cwd: target.root }))?.trim() || null;
      if (incomingSha !== null) break;
    }

    return {
      operation: target.state.operation,
      branch: target.state.branch,
      rebaseHeadName: readIf('rebase-merge/head-name'),
      rebaseOnto: onto === null ? null : await this.describeRef(target, onto),
      incoming: incomingSha === null ? null : await this.describeRef(target, incomingSha),
      author: incomingSha === null ? null : await this.authorOf(target, incomingSha),
      // The operation's incoming head, read once here for the side headings too.
      incomingSha,
    };
  }

  /** A branch name if one points here, otherwise the abbreviated hash. */
  private async describeRef(target: Repository, sha: string): Promise<string> {
    const named = await this.text(target, ['name-rev', '--name-only', '--refs=refs/heads/*', '--end-of-options', sha]);
    if (named !== null && named !== '' && named !== 'undefined') return named;
    return sha.slice(0, 8);
  }

  private async authorOf(target: Repository, sha: string): Promise<string | null> {
    return this.text(target, ['log', '-1', '--format=%an', '--end-of-options', sha]);
  }

  private async text(target: Repository, args: string[]): Promise<string | null> {
    return (await this.repositories.git.textOrNull(args, { cwd: target.root }))?.trim() ?? null;
  }
}

/** What a resolve takes: one side wholesale, or a delete/modify's outcome (REQ-CNF-034). */
type Choice = 'yours' | 'theirs' | 'modified' | 'deleted';
const CHOICE_TITLES: Record<Choice, string> = { yours: 'Accept Yours', theirs: 'Accept Theirs', modified: 'Keep Modified', deleted: 'Keep Deleted' };

function describeActions(
  kind: ReturnType<typeof conflictKind>,
  titles: { yours: string; theirs: string },
): string {
  const actions = actionsFor(kind);
  const parts = [`${actions.yours} (${titles.yours})`, `${actions.theirs} (${titles.theirs})`];
  if (actions.merge !== null) parts.push(actions.merge);
  return parts.join(' · ');
}

function sourceOperation(source: NonNullable<ReturnType<typeof notedSource>>): string {
  return source.kind === 'unstash' ? 'unstash' : source.operation;
}

function operationTitle(operation: string): string {
  return operation === 'cherry-pick' ? 'Cherry-Pick' : operation.charAt(0).toUpperCase() + operation.slice(1);
}

/** The restore of the named files from the entry `ref`, for a message that keeps the entry. */
const restoring = (target: Repository, ref: string): { copy: PasteLine[]; leaves: string } =>
  ({ copy: restoreCommand(ref, target.root, target.gitDir), leaves: restorePatchName(ref) });

/**
 * Which rebase is in progress in `target`: where it started and what it replays onto, as git keeps
 * them for as long as it runs, and when it started (`onto`'s time, written once at the start and
 * kept by every continue, measured): the same rebase aborted in a terminal and started again is
 * another one. '' when none is. A Stash and Continue entry belongs to that rebase only.
 * ponytail: a file system with coarse times gives a restart in the same tick the same id.
 */
function rebaseId(target: Repository): string {
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    try {
      const onto = join(target.gitDir, dir, 'onto');
      const heads = ['orig-head', 'onto'].map((name) => nodeFileSystem.readFile(join(target.gitDir, dir, name))?.trim());
      if (heads.includes(undefined)) continue;
      return [...heads, String(statSync(onto, { bigint: true }).mtimeNs)].join(' ');
    } catch {
      // Not this one.
    }
  }
  return '';
}
