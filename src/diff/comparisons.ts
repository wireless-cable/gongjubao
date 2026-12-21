import * as vscode from 'vscode';
import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { HEAD, INDEX, WORKING, isOptionLike, type Revision } from '../core/diff/revision';
import {
  DEFAULT_LEFT, invocationOf, isWholeCommit, leftSideFor, missingTargetMessage, type Invocation,
} from '../core/diff/target';
import { END_OF_OPTIONS } from '../core/diff/revision';
import { COMPARISON_COMMANDS } from '../core/diff/commands';
import { ancestryArgs, olderFirst } from '../core/diff/hunk-direction';
import { localise } from '../l10n';
import type { DiffProvider } from './content';
import type { RepositoryManager } from '../repository/manager';
import { commitDiffRevisions } from '../core/log/files';
import type { Comparisons } from '../compare/comparisons';
import type { ComparePage } from '../compare/compare-page';
import { safeWindow } from '../notify/messages';
import { registerMenuCommand } from '../log/menu-commands';
import { repositoryRootOf } from '../core/workspace/scope';
import { remoteChoices } from '../core/sync/remote-choices';
import { comparisonId } from '../core/compare/stack';
import { otherWorktrees, parseWorktrees, worktreeDescription, worktreeListArgs, type Worktree } from '../core/branches/manage';
import { WorktreeListingError } from '../core/compare/worktree';
import { failureNotification } from '../core/notify/notification';
import { message } from '../core/l10n/message';
import { present as notify } from '../notify/present';
import type { GitConsole } from '../console/git-console';
import { gitVersionAt } from '../branches/worktree-create';

/**
 * The comparison command set (REQ-DIF-010, REQ-DIF-011).
 *
 * The registrations. The mapping to the specification's verified action ids lives in
 * `core/diff/commands.ts`, where tier 1 can read it.
 */

interface Context {
  manager: RepositoryManager;
  diffs: DiffProvider;
  /** Resolve the acting file: the tree selection, or the active editor. */
  locate: (node?: unknown) => { root: string; path: string } | undefined;
  /** REQ-DIF-040: the repository whose history the log is showing, for a `(hash, path)` call. */
  logRepositoryRoot: () => string | undefined;
  /** REQ-DIF-114: where a comparison of a ref lists its files, and the view that draws them. */
  compare: Comparisons;
  comparePage: ComparePage;
  /**
   * REQ-DIF-114: the folder a command was handed (an Explorer folder, a Changes folder or section), as its repository
   * and a repository-relative folder, absent for the repository itself; undefined when it was not handed a folder.
   */
  locateFolder: (node?: unknown) => Promise<{ root: string; folder?: string } | undefined>;
  /** Where a failure's git output is, for its notification's Show details in console. */
  console: GitConsole;
  /** The selected row of the Changes view while it shows, which a command with no argument acts on (`locate`). */
  changesRow: () => unknown;
}

/**
 * The file the command should act on (REQ-DIF-040).
 *
 * Three shapes, in the order that puts the most specific first: a commit and a path — what the
 * log and the history view send — then a tree node or URI, then the active editor. Checked
 * in another order, the revision shape falls past every branch and lands on the editor, and
 * the log's comparisons compare the wrong file, or nothing at all.
 */
function activeFile(
  context: Context,
  invocation: Invocation,
): { root: string; path: string } | undefined {
  if (invocation.kind === 'revision') {
    // The log shows one repository's history at a time and sends a repository-relative path;
    // the scope's first repository is the one it is showing.
    const root = context.logRepositoryRoot();
    return root ? { root, path: invocation.path } : undefined;
  }

  const fromTree = context.locate(invocation.kind === 'node' ? invocation.node : undefined);
  if (fromTree) return fromTree;

  const document = vscode.window.activeTextEditor?.document;
  if (!document || document.uri.scheme !== 'file') return undefined;

  // `locate` rather than the resolver: it owns the conversion out of `fsPath`, and every
  // surface that did it here instead got it wrong.
  const target = context.manager.locate(document.uri);
  return target ? { root: target.root, path: target.path } : undefined;
}

/** REQ-DIF-127: a file's row of the Changes view, not a file of the Explorer, an editor or the palette. */
const fromChangesRow = (node: unknown): boolean =>
  typeof node === 'object' && node !== null && 'entry' in node && 'section' in node && node.section !== 'compared';

/** REQ-DIF-041: the title this extension shows for a command, for the message it must give. */
function titleOf(command: string): string {
  return COMPARISON_COMMANDS.find((entry) => entry.id === `gongjubao.${command}`)?.title
    ?? command;
}

/**
 * Resolve a command's target, or say what it wanted (REQ-DIF-041).
 *
 * The one place a comparison may give up, and it is never silent. A command that writes
 * `if (!target) return;` looks as if it *"does nothing"* — a command that fails visibly is a bug report, and one that returns is a user who concludes the
 * extension is broken.
 */
function requireFile(
  context: Context,
  command: string,
  invocation: Invocation,
): { root: string; path: string } | undefined {
  const target = activeFile(context, invocation);
  if (!target) {
    void safeWindow.showWarningMessage(localise(missingTargetMessage(titleOf(command))));
  }
  return target;
}

/**
 * Ask for a revision: a branch, a tag, or anything `git rev-parse` accepts.
 *
 * Narrower than `Revision` on purpose — a picked revision is always a commit — so a caller
 * that needs the ref itself has one without narrowing a union that cannot widen.
 */
async function pickRevision(
  context: Context, root: string, title: string,
): Promise<{ kind: 'commit'; rev: string } | undefined> {
  const out = await context.manager.git.text(
    ['for-each-ref', '--format=%(refname:short)%09%(objecttype)', 'refs/heads', 'refs/tags', 'refs/remotes'],
    { cwd: root },
  );

  const refs = out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, type] = line.split('\t');
      const item: vscode.QuickPickItem = { label: name ?? '' };
      if (type === 'tag') item.description = 'tag';
      // A ref beginning with `-` is one git would read as an option wherever the value
      // is passed. Every call site terminates its options (END_OF_OPTIONS), so this is
      // the second layer rather than the only one — but a repository that ships such a
      // ref is doing it on purpose, and offering it in a picker as though it were an
      // ordinary branch is the part a user cannot see through.
      if (isOptionLike(item.label)) item.description = 'refused: begins with "-"';
      return item;
    })
    .filter((item) => !isOptionLike(item.label));

  const picked = await vscode.window.showQuickPick(
    [{ label: '$(edit) Enter a revision…', description: 'a hash, or anything git rev-parse accepts' }, ...refs],
    { title, placeHolder: vscode.l10n.t('Select what to compare against') },
  );
  if (!picked) return undefined;

  if (picked.label.startsWith('$(edit)')) {
    const typed = await vscode.window.showInputBox({
      title,
      prompt: vscode.l10n.t('Revision'),
      validateInput: (value) => (value.trim() === '' ? 'Enter a revision' : null),
    });
    const rev = typed?.trim();
    if (rev !== undefined && isOptionLike(rev)) {
      void safeWindow.showWarningMessage(
        vscode.l10n.t('"{0}" begins with "-", which git reads as an option rather than a revision.', rev),
      );
      return undefined;
    }
    return rev ? { kind: 'commit', rev } : undefined;
  }
  return { kind: 'commit', rev: picked.label };
}

export function registerComparisons(context: Context): vscode.Disposable[] {
  const { diffs } = context;

  /**
   * A comparison against the working tree, from wherever it was invoked (REQ-DIF-040).
   *
   * `leftSideFor` is what makes the log's menu mean the log's commit: `compareWithLocal` and
   * `compareBeforeWithLocal` take the revision in hand when there is one, and their old
   * HEAD-relative default everywhere else. Every other command names its own left side and is
   * unaffected — `compareWithLatest` is HEAD by definition, whoever asks.
   */
  /**
   * REQ-DIF-114 (DESIGN §11.6): a comparison of a ref opens a root of its own in the Compare view, newest
   * on top, and the view comes forward with that root selected. It replaced REQ-DIF-042's Compared section of the
   * Changes view, which listed one comparison, once; the root is listed again on every refresh. From a ref
   * (`fromRef`: the Log, Compare with Current, Compare with Remote) REQ-DIF-042's rules stay: nothing differing says
   * so, one file opens its diff (a root of one row is a worse answer than the diff), and several open the first in
   * tree order beside their root. A folder or the repository asked for is always a root, and nothing opens by itself.
   */
  const reviewCommit = async (
    command: string, left: Revision, right: Revision, listing: [Revision, Revision] | undefined,
    root = context.logRepositoryRoot(), folder?: string, fromRef = true,
  ): Promise<void> => {
    const rev = (revision: Revision): string | undefined => (revision.kind === 'commit' ? revision.rev : undefined);
    const ref = rev(left);
    if (!root || ref === undefined) {
      void safeWindow.showWarningMessage(localise(missingTargetMessage(titleOf(command))));
      return;
    }
    const pair = listing && rev(listing[0]) !== undefined && rev(listing[1]) !== undefined ? [rev(listing[0])!, rev(listing[1])!] as const : undefined;
    const options = {
      ...(folder ? { folder } : {}), ...(rev(right) !== undefined ? { right: rev(right)! } : {}), ...(pair ? { listing: pair } : {}),
    };
    const files = await context.compare.list({ root, ref, ...options });
    if (fromRef && files.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Nothing differs between these versions.'));
      return;
    }
    if (fromRef && files.length === 1) {
      await diffs.openDiff({ repositoryRoot: root, path: files[0]!.path, left, right });
      return;
    }
    await context.compare.open(root, ref, options, files);
    await showFocused();
    if (!fromRef) return;
    const first = (nodes: ReturnType<Comparisons['getChildren']>): ReturnType<Comparisons['getChildren']>[number] | undefined => {
      const [head] = nodes;
      return head === undefined || (head.kind === 'row' && head.node.kind === 'file') ? head : first(context.compare.getChildren(head));
    };
    const focused = context.compare.getChildren().find((each) => each.id === context.compare.focus);
    const file = context.compare.fileOf(focused && first(context.compare.getChildren(focused)));
    if (file) await diffs.openDiff(file);
  };

  /** The Compare view forward, its focused root selected. */
  const showFocused = async (): Promise<void> => {
    await vscode.commands.executeCommand(`${context.comparePage.viewId}.focus`);
    const focus = context.compare.focus;
    const node = focus !== undefined ? context.compare.getChildren().find((each) => each.id === focus) : undefined;
    if (!node) return;
    context.comparePage.showOnly(node.id);
    await context.comparePage.reveal(node, { select: true, focus: true });
  };

  /** The root a Compare view command acts on: the row it was handed (any row of a root), else the selected one. */
  const rootOf = (node?: unknown): string | undefined => {
    const row = context.comparePage.rowOf(node);
    return row ? comparisonId(row.comparison) : undefined;
  };

  const ownChange = async (hash: string): Promise<[Revision, Revision]> => {
    const root = context.logRepositoryRoot();
    const line = root ? await context.manager.git.textOrNull(['rev-list', '-1', '--parents', END_OF_OPTIONS, hash], { cwd: root }) : null;
    const format = (root && context.manager.atRoot(root)?.formats.object) || 'sha1';
    const { left, right } = commitDiffRevisions(hash, (line ?? '').trim().split(/\s+/).slice(1), format);
    return [{ kind: 'commit', rev: left }, { kind: 'commit', rev: right }];
  };

  const compareAgainst = async (
    command: string,
    invocation: Invocation,
    fallback: Revision,
    right: Revision = WORKING,
  ): Promise<void> => {
    const left = leftSideFor(command, invocation, fallback);
    if (isWholeCommit(invocation)) {
      const rightSide = invocation.kind === 'commits'
        ? { kind: 'commit' as const, rev: invocation.right }
        : right;
      // **The list is what the commit *touched*, which is not what differs from the working
      // tree.** Compare the newest commit with a clean tree and `git diff <hash>` is empty,
      // so a window listing "what differs" would be empty for the commonest case of all —
      // and the report asked for *"the files affected"*, which is the commit's own list.
      // Each row still diffs the two sides, so a file the commit touched and the tree has
      // since restored appears with no changes rather than not appearing.
      // A commit's own change, as Show Commit's: its first parent, or the empty tree for a root (rootsweep).
      const listing = invocation.kind === 'commit' ? await ownChange(invocation.hash) : undefined;
      await reviewCommit(command, left, rightSide, listing);
      return;
    }
    const target = requireFile(context, command, invocation);
    if (!target) return;
    await diffs.openDiff({ repositoryRoot: target.root, path: target.path, left, right });
  };

  const present = async (path: string) => lstat(path).then(() => true, () => false);
  // Regular files only, symbolic links followed: a FIFO or a device would block or never end when read.
  const isFile = async (path: string) => stat(path).then((each) => each.isFile(), () => false);

  /**
   * REQ-DIF-124: a worktree of `root`'s repository other than its own, picked by the user; undefined when there is
   * none (said), when git cannot list them (said) or when the pick is dismissed.
   */
  /** A git failure as every operation reports it (REQ-NTF-002): what failed where, git's words, the console. */
  const gitFailed = (operation: string, where: string, result: { stderr: string; exitCode: number }): void => {
    const notification = failureNotification({ operation, repository: where, stderr: result.stderr, exitCode: result.exitCode });
    const entry = context.console.lastEntryId;
    if (entry !== undefined) notification.consoleEntryId = entry;
    void notify(notification, context.console);
  };

  /**
   * REQ-DIF-125: a worktree comparison of `root` against the worktree `label` that could not be listed, said: a
   * side over the limit as a warning, a failing `ls-files` as a git failure. Anything else is not this, and rethrown.
   */
  const listingFailed = (error: unknown, root: string, label: string): void => {
    if (!(error instanceof WorktreeListingError)) throw error;
    const where = error.side === root ? vscode.l10n.t('this working tree') : label;
    if ('count' in error.failure) {
      void safeWindow.showWarningMessage(localise(message(
        'Compare with Worktree was not started: {0} has {1} files, more than {2}. Compare a smaller folder.', where, error.failure.count, error.failure.limit)));
      return;
    }
    gitFailed(vscode.l10n.t('list the files'), where, error.failure);
  };

  const pickWorktree = async (root: string, title: string): Promise<{ worktree: Worktree; label: string } | undefined> => {
    const { git } = context.manager;
    let listed = '';
    const result = await git.run(worktreeListArgs(await gitVersionAt(git, root)), { cwd: root, onStdout: (chunk) => (listed += chunk) });
    if (result.exitCode !== 0) {
      gitFailed(vscode.l10n.t('list the worktrees'), basename(root), result);
      return undefined;
    }
    const worktrees = parseWorktrees(listed);
    const here = await realpath(root).catch(() => root);
    const checkedOut = new Set((await Promise.all(worktrees.map(async (each) => ((await present(join(each.path, '.git'))) ? each.path : null))))
      .filter((path): path is string => path !== null));
    const others = otherWorktrees(worktrees, [root, here], (path) => checkedOut.has(path));
    if (others.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('This repository has no other worktree to compare with.'));
      return undefined;
    }
    const picked = await vscode.window.showQuickPick(
      others.map((worktree) => ({ label: basename(worktree.path), description: localise(worktreeDescription(worktree, false)), detail: worktree.path, worktree })),
      { title, placeHolder: vscode.l10n.t('Select the worktree to compare with'), matchOnDetail: true });
    return picked ? { worktree: picked.worktree, label: picked.label } : undefined;
  };

  /**
   * REQ-DIF-124: `path` in the worktree `picked` (read-only, left) against this one's (right). From a Compare view row
   * (`row`, REQ-DIF-125) a side the file is not on is empty; from the command both must be there.
   */
  const openWorktreeFile = async (root: string, picked: { worktree: { path: string }; label: string }, path: string, row: boolean): Promise<void> => {
    const theirs = join(picked.worktree.path, path);
    const ours = join(root, path);
    const [left, right] = [await isFile(theirs), await isFile(ours)];
    const missing = !await present(join(picked.worktree.path, '.git'))
      ? vscode.l10n.t('The worktree {0} no longer exists at {1}.', picked.label, picked.worktree.path)
      : !left && (!row || !right) ? vscode.l10n.t('The worktree {0} has no file {1}.', picked.label, path)
        : !right && !row ? vscode.l10n.t('This working tree has no file {0}.', path) : undefined;
    if (missing) {
      void safeWindow.showInformationMessage(missing);
      return;
    }
    const name = path.split('/').at(-1) ?? path;
    await diffs.openFiles({ left: left ? theirs : null, leftRoot: picked.worktree.path, root, path, right, title: `${name} (${picked.label} ↔ Local)` });
  };

  return [
    // REQ-LOG-133: HEAD against a remote branch, always asked, the upstream first (preselected);
    // the repository the row belongs to, else the log's.
    vscode.commands.registerCommand('gongjubao.compareWithRemote', async (row?: unknown) => {
      const root = repositoryRootOf(row, context.manager.all.map((each) => each.root)) ?? context.logRepositoryRoot();
      if (!root) return;
      const git = context.manager.git;
      const refs = await git.text(['for-each-ref', '--format=%(refname)', 'refs/remotes'], { cwd: root });
      const upstream = (await git.textOrNull(['rev-parse', '--abbrev-ref', '@{upstream}'], { cwd: root, probe: true }))?.trim() || null;
      const choices = remoteChoices(refs.split('\n'), upstream);
      if (choices.length === 0) {
        void safeWindow.showInformationMessage(vscode.l10n.t('This repository has no remote branches.'));
        return;
      }
      const chosen = await vscode.window.showQuickPick(
        choices.map((name): vscode.QuickPickItem => (name === upstream ? { label: name, description: vscode.l10n.t('upstream') } : { label: name })),
        { title: vscode.l10n.t('Compare with Remote'), placeHolder: vscode.l10n.t('Select the remote branch to compare HEAD with') });
      if (!chosen) return;
      const remote: Revision = { kind: 'commit', rev: chosen.label };
      await reviewCommit('compareWithRemote', remote, HEAD, undefined, root);
    }),

    // REQ-DIF-114: the Compare view's rows and roots, and its title bar.
    vscode.commands.registerCommand('gongjubao.openComparedFile', async (node?: unknown) => {
      const file = context.compare.fileOf(context.comparePage.rowOf(node));
      if (file?.worktree) await openWorktreeFile(file.repositoryRoot, { worktree: { path: file.worktree.path }, label: file.worktree.label }, file.path, true);
      else if (file) await diffs.openDiff(file);
    }),
    vscode.commands.registerCommand('gongjubao.closeComparison', (node?: unknown) => {
      const id = rootOf(node);
      if (id !== undefined) context.compare.close(id);
    }),
    vscode.commands.registerCommand('gongjubao.compare.changeRef', async (node?: unknown) => {
      const id = rootOf(node);
      const comparison = id !== undefined ? context.compare.find(id) : undefined;
      if (!id || !comparison) return;
      const revision = await pickRevision(context, comparison.root, vscode.l10n.t('Change Ref'));
      if (!revision) return;
      await context.compare.changeRef(id, revision.rev);
      await showFocused();
    }),
    vscode.commands.registerCommand('gongjubao.compare.widen', async (node?: unknown) => {
      const id = rootOf(node);
      const comparison = id !== undefined ? context.compare.find(id) : undefined;
      if (id === undefined || !comparison) return;
      try {
        await context.compare.widen(id);
      } catch (error) {
        listingFailed(error, comparison.root, comparison.ref);
        return;
      }
      await showFocused();
    }),
    vscode.commands.registerCommand('gongjubao.compare.closeAll', () => context.compare.closeAll()),
    vscode.commands.registerCommand('gongjubao.compare.collapseAll', () => context.comparePage.collapseAll()),

    // Show Diff — the working tree against the index, which is what `Ctrl+D` shows on a
    // changed file.
    vscode.commands.registerCommand('gongjubao.showDiff', async (a?: unknown, b?: unknown) => {
      const target = requireFile(context, 'showDiff', invocationOf(a, b));
      if (!target) return;
      // REQ-DIF-103: HEAD ↔ working tree, staged by checkbox, in the side-by-side view.
      await diffs.openDiff({ repositoryRoot: target.root, path: target.path, left: INDEX, right: WORKING, stage: true, list: fromChangesRow(a ?? context.changesRow()) });
    }),

    // REQ-DIF-042: from a ref's menu this compares whole trees, so it opens the review
    // window; from a file it stays one diff.
    vscode.commands.registerCommand('gongjubao.compareWithBranch', async (a?: unknown, b?: unknown) => {
      const invocation = invocationOf(a, b);
      // REQ-DIF-114: a folder (or the repository) is a root of the Compare view, narrowed to it; a file stays one diff.
      const folder = invocation.kind === 'node' ? await context.locateFolder(invocation.node) : undefined;
      if (folder) {
        const revision = await pickRevision(context, folder.root, 'Compare with Branch or Tag');
        if (revision) await reviewCommit('compareWithBranch', revision, WORKING, undefined, folder.root, folder.folder, false);
        return;
      }
      const root = isWholeCommit(invocation)
        ? context.logRepositoryRoot()
        : requireFile(context, 'compareWithBranch', invocation)?.root;
      if (!root) return;
      const revision = await pickRevision(context, root, 'Compare with Branch or Tag');
      if (revision) await compareAgainst('compareWithBranch', invocation, revision);
    }),

    // REQ-DIF-124: the file as it is on disk in another worktree of its repository, uncommitted changes included,
    // against this one's working file. One file only: a working tree against a working tree has no ref to list by.
    vscode.commands.registerCommand('gongjubao.compareWithWorktree', async (a?: unknown, b?: unknown) => {
      const invocation = invocationOf(a, b);
      const title = titleOf('compareWithWorktree');
      if (isWholeCommit(invocation)) {
        void safeWindow.showWarningMessage(localise(missingTargetMessage(title)));
        return;
      }
      // REQ-DIF-125: a folder (or the repository) is a root of the Compare view against that worktree's folder.
      const folder = invocation.kind === 'node' ? await context.locateFolder(invocation.node) : undefined;
      const target = folder ? undefined : requireFile(context, 'compareWithWorktree', invocation);
      const root = folder?.root ?? target?.root;
      if (root === undefined) return;
      const picked = await pickWorktree(root, title);
      if (!picked) return;
      if (target) {
        await openWorktreeFile(root, picked, target.path, false);
        return;
      }
      if (!await present(join(picked.worktree.path, '.git'))) {
        void safeWindow.showInformationMessage(vscode.l10n.t('The worktree {0} no longer exists at {1}.', picked.label, picked.worktree.path));
        return;
      }
      try {
        await context.compare.open(root, picked.label, { ...(folder?.folder ? { folder: folder.folder } : {}), worktree: picked.worktree.path });
      } catch (error) {
        listingFailed(error, root, picked.label);
        return;
      }
      await showFocused();
    }),

    vscode.commands.registerCommand('gongjubao.compareWithRevision', async (a?: unknown, b?: unknown) => {
      const invocation = invocationOf(a, b);
      const root = isWholeCommit(invocation)
        ? context.logRepositoryRoot()
        : requireFile(context, 'compareWithRevision', invocation)?.root;
      if (!root) return;
      const revision = await pickRevision(context, root, 'Compare with Revision');
      if (revision) await compareAgainst('compareWithRevision', invocation, revision);
    }),

    // The latest committed version of this file, which is HEAD.
    vscode.commands.registerCommand('gongjubao.compareWithLatest', (a?: unknown, b?: unknown) =>
      compareAgainst('compareWithLatest', invocationOf(a, b), HEAD),
    ),

    registerMenuCommand('gongjubao.compareWithLocal', (a?: unknown, b?: unknown) =>
      compareAgainst('compareWithLocal', invocationOf(a, b), DEFAULT_LEFT.compareWithLocal ?? HEAD),
    ),

    // "Before" is the parent of the revision in hand — from the log that is the commit's own
    // parent, and for a file in the working tree the commit before HEAD.
    vscode.commands.registerCommand('gongjubao.compareBeforeWithLocal', (a?: unknown, b?: unknown) =>
      compareAgainst('compareBeforeWithLocal', invocationOf(a, b),
        DEFAULT_LEFT.compareBeforeWithLocal ?? HEAD),
    ),

    // Two commits, from the log's selection. The log is WP-3.x; until then the command
    // asks for both revisions rather than not existing.
    registerMenuCommand('gongjubao.compareVersions', async (a?: unknown, b?: unknown) => {
      const invocation = invocationOf(a, b);
      // REQ-DIF-042: two commits from the log's selection compare two whole trees.
      if (invocation.kind === 'commits') {
        await compareAgainst('compareVersions', invocation, HEAD);
        return;
      }
      const target = requireFile(context, 'compareVersions', invocation);
      if (!target) return;
      const first = await pickRevision(context, target.root, 'Compare Versions — first revision');
      if (!first) return;
      const second = await pickRevision(context, target.root, 'Compare Versions — second revision');
      if (!second) return;
      // **Oldest on the left, not pick order.** REQ-DIF-045 reads the right-hand side as the
      // side the green lines come from and asks whether it is already in HEAD's history —
      // which only means what the requirement says when the pair runs oldest → newest. Every
      // other route already does: the log sends `comparePair`'s log order and a commit diffs
      // against its own parent. This one and the history view's took the order they were
      // clicked in, so picking the newer revision first offered *Apply* for content the tree
      // already held. `olderFirst` is the history view's rule, shared rather than repeated.
      const ancestor = await context.manager.git.run(
        ancestryArgs(second.rev, first.rev), { cwd: target.root, intent: 'read' },
      );
      const [left, right] = olderFirst(first, second, ancestor.exitCode === 0);
      await diffs.openDiff({ repositoryRoot: target.root, path: target.path, left, right });
    }),

    registerMenuCommand('gongjubao.showDiffInNewWindow', async (a?: unknown, b?: unknown) => {
      const target = requireFile(context, 'showDiffInNewWindow', invocationOf(a, b));
      if (!target) return;
      // A new editor group is the closest stable equivalent to a standalone diff window.
      await vscode.commands.executeCommand('workbench.action.splitEditor');
      // The staging view, as Show Diff opens it.
      await diffs.openDiff({ repositoryRoot: target.root, path: target.path, left: INDEX, right: WORKING, stage: true, list: fromChangesRow(a ?? context.changesRow()) });
    }),

    // REQ-DIF-011: the active file, or the selection, against the clipboard.
    vscode.commands.registerCommand('gongjubao.compareWithClipboard', async () => {
      // REQ-DIF-041 applies here too, and this one really does need an *editor*: it compares
      // the selection, which nothing else has.
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        void safeWindow.showWarningMessage(
          vscode.l10n.t('Compare with Clipboard needs an open editor to compare against.'));
        return;
      }
      const clipboard = await vscode.env.clipboard.readText();
      const selection = editor.selection.isEmpty
        ? editor.document.getText()
        : editor.document.getText(editor.selection);

      const left = await vscode.workspace.openTextDocument({
        content: clipboard,
        language: editor.document.languageId,
      });
      const right = await vscode.workspace.openTextDocument({
        content: selection,
        language: editor.document.languageId,
      });
      await vscode.commands.executeCommand(
        'vscode.diff',
        left.uri,
        right.uri,
        `Clipboard ↔ ${editor.document.fileName.split('/').at(-1)}`,
      );
    }),
  ];
}
