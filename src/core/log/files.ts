/**
 * The changed-files pane (REQ-LOG-060…063, REQ-LOG-070).
 */

import { emptyTree, isFullOid, type ObjectFormat } from '../git/object-id';

/** One changed file, as `--name-status -z` reports it. */
export interface ChangedFile {
  readonly status: string;
  readonly path: string;
  /** Present for a rename or copy, where git reports two paths. */
  readonly from?: string;
}

/** The files a commit changed. `-z` because a path may contain anything but NUL. */
/**
 * The files that differ **between two commits** (REQ-LOG-117).
 *
 * `git diff A B --name-status`, not `git show` on either of them: with two commits selected
 * the question is what changed from one to the other, and each commit's own changed files is
 * a different question with a different answer. `details()` took its file list from the
 * right-hand commit alone until WP-5.23, which showed one commit's files for a selection of
 * two — neither commit's answer to what was being asked.
 *
 * The two need not be ancestor and descendant. `git diff A B` compares the two trees, which
 * is well defined either way; what it is *not* is "the commits between them", and nothing
 * here presents it as that.
 */
export function rangeFilesArgs(left: string, right: string, ignore: readonly string[] = []): string[] {
  return ['diff', '--name-status', '-z', '-M', ...ignore, '--end-of-options', left, right];
}

/**
 * `ignore` is the whitespace policy's flags (REQ-DIF-020, `ignorePolicyArgs`). Measured on
 * git 2.55: under `-w` a reindentation-only file drops out of `--name-status` entirely,
 * which is the requirement's acceptance — the comparison's *content* changes.
 */
export function changedFilesArgs(hash: string, ignore: readonly string[] = []): string[] {
  return ['show', '--name-status', '-z', '-M', ...ignore, '--format=', '--end-of-options', hash];
}

/**
 * REQ-LOG-062: the diff against one parent of a merge, on its own.
 *
 * `<merge>^<n>` rather than `git show -m`. Measured on git 2.55: `show -m` does split a
 * merge into one section per parent, but the `%P` in its header lists **every** parent in
 * each section, so nothing in the output says which parent a section belongs to. Diffing
 * against `^1`, `^2`, `^3` in turn is unambiguous by construction, and asking for a parent
 * the commit does not have fails cleanly ("unknown revision") rather than returning
 * something plausible.
 *
 * `parent` is 1-based, matching git's own `^n` numbering, so a caller reading the
 * requirement's "one per parent" does not have to remember an off-by-one.
 */
export function parentDiffArgs(hash: string, parent: number): string[] {
  return ['diff', '--name-status', '-z', '-M', '--end-of-options', `${hash}^${parent}`, hash];
}

/**
 * Parse `--name-status -z`.
 *
 * The stream is status and path as separate NUL-delimited fields — measured: a one-file
 * commit gives `A\0one.txt\0`. A rename or copy carries a *third* field, because git emits
 * `R100\0old\0new\0`, and a parser that assumes pairs reads every subsequent file one
 * field out of step. That is the shape this loop exists to get right. Only a status with a score has the third
 * field: a merge's status has a letter for each parent, and `RM` comes with one path (measured on 2.25.0 and 2.56.1).
 */
export function parseNameStatus(stdout: string): ChangedFile[] {
  const fields = stdout.split('\0').filter((field) => field !== '');
  const files: ChangedFile[] = [];
  for (let index = 0; index < fields.length; ) {
    const status = fields[index]!;
    const renameLike = /^[RC]\d/.test(status);
    if (renameLike) {
      const from = fields[index + 1];
      const to = fields[index + 2];
      if (from === undefined || to === undefined) break;
      files.push({ status, path: to, from });
      index += 3;
    } else {
      const path = fields[index + 1];
      if (path === undefined) break;
      files.push({ status, path });
      index += 2;
    }
  }
  return files;
}


/**
 * The two sides of "what did this commit do to this file" (REQ-LOG-105).
 *
 * The left side is the commit's parent, and for a **root commit** it is the empty tree —
 * because `<root>^` does not exist: measured, `git rev-parse <root>^` is
 * `fatal: Needed a single revision`. Falling back to the empty tree makes a root commit's
 * files read as additions, which is what they are, rather than making the command fail on
 * the one commit every repository has.
 *
 * `parentIndex` is 0-based over the commit's own parent list. For a merge it selects which
 * parent the comparison is against, which is REQ-LOG-062's per-parent mode; the caller
 * passes the parent the pane is currently showing.
 */
/** REQ-LOG-132: the status colour of a changed file's box. */
export type FileTone = 'modified' | 'added' | 'deleted' | 'renamed';

/**
 * How the details pane draws a changed file: its status letter (never git's score, `R100` is R), the
 * colour of its box, and a rename's or copy's old name (a box of its own, before the new one).
 */
export function fileBadge(file: ChangedFile): { readonly letter: string; readonly tone: FileTone; readonly from: string | null } {
  const letter = file.status.charAt(0);
  const tone: FileTone = letter === 'A' || letter === 'C' ? 'added' : letter === 'D' ? 'deleted' : letter === 'R' ? 'renamed' : 'modified';
  return { letter, tone, from: file.from ?? null };
}

export function commitDiffRevisions(
  hash: string,
  parents: readonly string[],
  format: ObjectFormat,
  parentIndex = 0,
): { left: string; right: string } {
  const parent = parents[parentIndex] ?? parents[0];
  // REQ-GIT-050: the empty tree's id is the repository's format's (`emptyTree`).
  return { left: parent ?? emptyTree(format), right: hash };
}

/** REQ-LOG-060: a tree grouped by directory, or a flat list. */
export const GROUPINGS = ['directory', 'flat'] as const;
type Grouping = (typeof GROUPINGS)[number];

interface FileNode {
  readonly kind: 'file';
  readonly name: string;
  readonly file: ChangedFile;
}

interface DirectoryNode {
  readonly kind: 'directory';
  readonly name: string;
  readonly children: (DirectoryNode | FileNode)[];
}

type FileTreeNode = DirectoryNode | FileNode;

/**
 * Build the pane's tree.
 *
 * Flat is not "the tree with one level" — it is the full path on every row, which is what
 * makes it useful for a commit touching one file in each of twenty directories.
 */
export function groupFiles(files: readonly ChangedFile[], grouping: Grouping): FileTreeNode[] {
  if (grouping === 'flat') {
    return files.map((file) => ({ kind: 'file', name: file.path, file }));
  }

  const root: DirectoryNode = { kind: 'directory', name: '', children: [] };
  for (const file of files) {
    const segments = file.path.split('/');
    const leaf = segments.pop();
    if (leaf === undefined) continue;
    let node = root;
    for (const segment of segments) {
      let next = node.children.find(
        (child): child is DirectoryNode => child.kind === 'directory' && child.name === segment,
      );
      if (!next) {
        next = { kind: 'directory', name: segment, children: [] };
        node.children.push(next);
      }
      node = next;
    }
    node.children.push({ kind: 'file', name: leaf, file });
  }
  return root.children;
}

/**
 * REQ-LOG-061: the per-file actions, and when each is meaningful.
 *
 * The requirement names eight and adds an acceptance with teeth: every one present, and
 * enabled only when it makes sense — "Compare with Local is disabled for a file deleted in
 * the working tree". An action that is present but does nothing teaches the user to
 * distrust the menu.
 */
export const FILE_ACTIONS = [
  // The History's row menu's words for the same action, one title per action.
  { id: 'showDiff', title: 'Show Diff for This Commit' },
  { id: 'compareWithLocal', title: 'Compare with Local' },
  { id: 'openAtRevision', title: 'Show File at Revision' },
  { id: 'showHistory', title: 'Show History' },
  { id: 'annotate', title: 'Blame Revision' },
  { id: 'copyPath', title: 'Copy Path' },
  // The id is the requirement's (REQ-LOG-061, the reference implementation's Create Patch); the act is the History's file-only Save Patch.
  { id: 'createPatch', title: 'Save Patch for This File…' },
  { id: 'revertFile', title: "Revert This File's Changes" },
  // REQ-APL-024: the same patch, forwards — a commit from another branch, one file of it.
  { id: 'applyFileChanges', title: "Apply This File's Changes" },
] as const;

export type FileActionId = (typeof FILE_ACTIONS)[number]['id'];

/**
 * The changed-files pane's menu is VS Code's own, `webview/context` contributions over the file's
 * `data-vscode-context` (`fileContext`). One entry per `FILE_ACTIONS` row, in its order, nothing lost: the
 * extension's own command where one says the same thing (its title is the row's), and where the History's row menu
 * runs the same action, the History's command (I43: one word per action; Show Diff for This Commit, Blame Revision and
 * Save Patch for This File… are its, the item is routed by the context it is clicked on, `fileMenuMessage`). `when` hides what the file makes meaningless, where
 * the drawn menu switched it off: Compare with Local and Revert need the file in the working tree, which the
 * page took as "not deleted by the commit"; Open and Blame have nothing to show for a file the commit deleted. UT-LOG-061 holds the manifest to this table.
 */
export const FILE_SECTION = 'logFile';

export const FILE_MENU: readonly { readonly command: string; readonly action: FileActionId; readonly group: string; readonly when?: string }[] = [
  { command: 'gongjubao.showCommitDiffForFile', action: 'showDiff', group: '1_show' },
  { command: 'gongjubao.compareWithLocal', action: 'compareWithLocal', group: '1_show', when: '!logFileDeleted' },
  { command: 'gongjubao.showFileAtRevision', action: 'openAtRevision', group: '1_show', when: '!logFileDeleted' },
  { command: 'gongjubao.showHistory', action: 'showHistory', group: '1_show' },
  { command: 'gongjubao.historyBlameRevision', action: 'annotate', group: '1_show', when: '!logFileDeleted' },
  { command: 'gongjubao.copyPath', action: 'copyPath', group: '2_copy' },
  { command: 'gongjubao.historySaveFilePatch', action: 'createPatch', group: '2_copy' },
  { command: 'gongjubao.revertFile', action: 'revertFile', group: '3_apply', when: '!logFileDeleted' },
  { command: 'gongjubao.applyFileChanges', action: 'applyFileChanges', group: '3_apply' },
];

/** What a changed file hands VS Code's menu, set when it is right-clicked: `logFileDeleted` for the `when` clauses. */
export function fileContext(file: { hash: string; path: string; status: string; parent?: number | undefined }): Record<string, unknown> {
  return {
    webviewSection: FILE_SECTION, preventDefaultContextMenuItems: true, hash: file.hash, path: file.path,
    logFileDeleted: file.status.startsWith('D'), ...(file.parent ? { parent: file.parent } : {}),
  };
}

/** The page message a clicked entry stands for, as the drawn menu posted it, or null to refuse it (REQ-ARC-031). */
export function fileMenuMessage(command: string, context: unknown):
  | { kind: 'fileAction'; action: FileActionId; hash: string; path: string }
  | { kind: 'openFileDiff'; hash: string; path: string; parent?: number }
  | null {
  if (typeof context !== 'object' || context === null) return null;
  const { webviewSection, hash, path, parent } = context as Record<string, unknown>;
  const entry = FILE_MENU.find((each) => each.command === command);
  if (webviewSection !== FILE_SECTION || !entry || typeof hash !== 'string' || !isFullOid(hash) || typeof path !== 'string' || path === '') return null;
  if (parent !== undefined && !(Number.isInteger(parent) && (parent as number) >= 1)) return null;
  if (entry.action !== 'showDiff') return { kind: 'fileAction', action: entry.action, hash, path };
  return { kind: 'openFileDiff', hash, path, ...(parent === undefined ? {} : { parent: parent as number }) };
}

/**
 * REQ-LOG-063: restrict the pane to the paths the log is filtered by.
 *
 * When the log itself is filtered to a set of paths, the changed-files pane showing every
 * file in the commit answers a question nobody asked. An empty filter means no filter —
 * not "show nothing", which would leave the pane blank and look broken.
 */
export function onlyAffected(
  files: readonly ChangedFile[],
  paths: readonly string[],
): ChangedFile[] {
  if (paths.length === 0) return [...files];
  return files.filter((file) =>
    paths.some((path) => file.path === path || file.path.startsWith(`${path}/`)),
  );
}


