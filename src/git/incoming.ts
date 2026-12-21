import * as vscode from 'vscode';
import { lstatSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';
import { INCOMING_FILE, parseMarks, incomingTest, takenMessages, type Taken } from '../core/changes/incoming';
import { GITLINK, parseUnmerged } from '../core/conflicts/unmerged';
import { gitReason, nulPaths, printable } from '../core/git/delimited';
import { chunkPaths } from '../core/git/pathspec';
import { keptRef } from '../core/repository/kept-refs';
import { findStash } from '../core/sync/update';
import { overwrittenPaths } from '../core/sync/pull';
import { stashDropArgs } from '../core/stash/stash';
import { readList } from './repository-list';
import type { GitExecutor, RunResult } from './executor';
import type { KeptBecause, PopResult } from './operations';
import type { Repository } from '../repository/manager';

type Read = (args: readonly string[]) => Promise<string | null>;
type Mutate = (args: readonly string[]) => Promise<RunResult>;

/** Set by `activate`: the log a kept copy is named in, and how one is opened beside the file. */
export const incomingCopies: { log?: (line: string) => void; open?: (root: string, path: string, rev: string) => Promise<void> } = {};
let copies = 0;

/** REQ-CMT-110: a repository's marks, read on every use. */
export function incomingMarksOf(repository: Repository): string[] {
  return parseMarks(readList(repository, INCOMING_FILE));
}

/**
 * Whether git refused to start (`stderr`) only because of marked files: those it lists as in the way or, for a rebase,
 * which wants a clean tree and lists none, every tracked change.
 */
export async function markedInTheWay(git: GitExecutor, repository: Repository, stderr: string): Promise<boolean> {
  const marks = incomingMarksOf(repository);
  if (marks.length === 0) return false;
  const paths = overwrittenPaths(stderr);
  if (paths.length > 0) return paths.every(incomingTest(marks));
  return /cannot (?:pull with )?rebase: /.test(stderr) && everyChangeMarked(git, repository);
}

/** Whether there are tracked changes and all of them are marked. */
export async function everyChangeMarked(git: GitExecutor, repository: Repository): Promise<boolean> {
  const marks = incomingMarksOf(repository);
  if (marks.length === 0) return false;
  const changed = nulPaths((await git.textOrNull(['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--'], { cwd: repository.root })) ?? '');
  return changed.length > 0 && changed.every(incomingTest(marks));
}

/** `paths` as `rev` has them: mode and object id by path. Null when git could not say. */
async function treeEntries(read: Read, rev: string, paths?: readonly string[]): Promise<Map<string, { mode: string; oid: string }> | null> {
  const args = ['ls-tree', '-r', '-z', '--full-tree', rev];
  const found = new Map<string, { mode: string; oid: string }>();
  for (const batch of paths ? chunkPaths(args, paths) : [[]]) {
    const out = await read(batch.length > 0 ? [...args, '--', ...batch] : args);
    if (out === null) return null;
    for (const record of nulPaths(out)) {
      const tab = record.indexOf('\t');
      const [mode = '', , oid = ''] = record.slice(0, tab).split(' ');
      found.set(record.slice(tab + 1), { mode, oid });
    }
  }
  return found;
}

/** What is at `path` itself; undefined also where a file stands for one of its folders (ENOTDIR). */
function statOf(path: string): Stats | undefined {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

/** The untracked files of the entry: `back` as it holds them, or tracked by HEAD now (`incoming`), or neither (`missing`). */
async function untrackedOf(read: Read, root: string, rev: string): Promise<{ incoming: string[]; missing: boolean } | null> {
  const held = await treeEntries(read, rev);
  const head = held && await treeEntries(read, 'HEAD', [...held.keys()]);
  if (!held || !head) return null;
  const incoming: string[] = [];
  const onDisk: string[] = [];
  let missing = false;
  for (const [path, entry] of held) {
    const now = head.get(path);
    if (now) {
      if (now.oid !== entry.oid) incoming.push(path);
      continue;
    }
    const stat = statOf(join(root, path));
    // `hash-object` follows a link, so one that is there counts as back; git has said when a file was in its way.
    if (entry.mode === '120000' ? !stat?.isSymbolicLink() : !stat?.isFile()) missing = true;
    else if (entry.mode !== '120000') onDisk.push(path);
  }
  for (const batch of chunkPaths(['hash-object', '--'], onDisk)) {
    const ids = ((await read(['hash-object', '--', ...batch])) ?? '').split('\n');
    if (batch.some((path, index) => held.get(path)?.oid !== ids[index])) missing = true;
  }
  return { incoming, missing };
}

/**
 * REQ-SYN-043, REQ-SYN-044: after git has put back the entry `sha` and could not combine all of it (`result`), the
 * marked files take the version HEAD has. Nothing is predicted: an unmerged entry is git's own word that it could not combine, and
 * there was none before. Runs in the queued job of the restore. Null when nothing was taken, and nothing was changed then.
 *
 * The order makes a loss impossible. A ref holds the whole entry first, so every local version, staged and untracked
 * ones too, stays readable; when that fails, nothing is done. Then the files are written, and the entry leaves the
 * stash list last, only when no other file is unmerged and nothing else of it is missing. `indexBack`: git had put the
 * staging back.
 *
 * Left as a normal conflict: a file that a rename is part of, and a submodule.
 */
export async function takeIncoming(
  read: Read, mutate: Mutate, repository: Repository, sha: string, marks: readonly string[], result: PopResult, indexBack: boolean,
): Promise<PopResult | null> {
  if (marks.length === 0) return null;
  const takes = incomingTest(marks);
  const listed = await read(['ls-files', '-u', '-z']);
  if (listed === null) return null;
  // Neither a conflict nor an untracked file in the way: git put nothing back, so there is nothing to repair.
  if (listed === '' && result.kept === undefined) return null;
  const unmerged = [...parseUnmerged(listed)].filter(([path]) => takes(path));
  const [, base, index, untracked] = ((await read(['rev-list', '--parents', '-n', '1', '--end-of-options', sha])) ?? '').trim().split(/\s+/);
  if (base === undefined || index === undefined) return null;
  const paths = unmerged.map(([path]) => path);
  const head = await treeEntries(read, 'HEAD', paths);
  const [mine, staged, before] = [await treeEntries(read, sha, paths), await treeEntries(read, index, paths), await treeEntries(read, base, paths)];
  if (!head || !mine || !staged || !before) return null;

  // git 2.25-2.29 stop at an untracked file before the tracked changes: then only an entry without any is complete.
  const trackedIn = async (rev: string) => nulPaths((await read(['diff-tree', '-r', '--no-renames', '--name-only', '-z', base, rev])) ?? '\0?\0');
  const stagedPaths = await trackedIn(index);
  if (result.kept === 'nothing' && (stagedPaths.length > 0 || (await trackedIn(sha)).length > 0)) return null;

  // Both sides are the file's own in HEAD and in the entry, or a rename is part of the conflict.
  const conflicts = unmerged.filter(([path, stages]) =>
    ![...Object.values(stages), head.get(path), mine.get(path)].some((each) => each?.mode === GITLINK)
    && stages[2]?.sha === head.get(path)?.oid && stages[3]?.sha === mine.get(path)?.oid).map(([path]) => path);
  const others = untracked === undefined ? { incoming: [], missing: false } : await untrackedOf(read, repository.root, untracked);
  if (others === null) return null;
  const inTheWay = others.incoming.filter((path) => takes(path) && !conflicts.includes(path));
  if (conflicts.length + inTheWay.length === 0) return null;

  copies += 1;
  const ref = keptRef('backup', Date.now(), `t${copies}`);
  // The empty old value: only a ref that does not exist yet.
  if ((await mutate(['update-ref', ref, sha, ''])).exitCode !== 0) return null;

  const run = async (args: readonly string[], on: readonly string[]): Promise<boolean> => {
    let done = true;
    for (const batch of chunkPaths(args, on)) if ((await mutate([...args, ...batch])).exitCode !== 0) done = false;
    return done;
  };
  const [back, gone] = [conflicts.filter((path) => head.has(path)), conflicts.filter((path) => !head.has(path))];
  const restored = await run(['restore', '--source=HEAD', '--staged', '--worktree', '--'], back);
  const removed = await run(['rm', '-f', '-q', '--'], gone);

  const after = await read(['ls-files', '-u', '-z']);
  const left = after === null ? new Set(conflicts) : new Set(parseUnmerged(after).keys());
  // A command that failed can have written some of its files: only those that are as HEAD has them now are taken.
  if (!restored) for (const batch of chunkPaths(['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--'], back)) {
    const differ = await read(['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', ...batch]);
    for (const path of differ === null ? batch : nulPaths(differ)) left.add(path);
  }
  if (!removed) for (const path of gone) if (statOf(join(repository.root, path))) left.add(path);
  const versions = (path: string): Taken['versions'] => {
    const [now, inIndex, was] = [mine.get(path), staged.get(path), before.get(path)];
    return [
      ...(now ? [{ rev: sha, staged: false }] : []),
      ...(inIndex && inIndex.oid !== now?.oid && inIndex.oid !== was?.oid ? [{ rev: `${sha}^2`, staged: true }] : []),
    ];
  };
  const taken: Taken[] = [
    ...conflicts.filter((path) => !left.has(path)).map((path) => ({ path, versions: versions(path) })),
    ...inTheWay.map((path) => ({ path, versions: [{ rev: `${sha}^3`, staged: false }] })),
  ];
  // The stash still has every version, so a ref that nothing was taken for is not needed.
  if (taken.length === 0 && findStash((await read(['stash', 'list', '--format=%gd %H'])) ?? '', sha)) {
    await mutate(['update-ref', '--no-deref', '-d', ref, sha]);
  }
  for (const each of taken) for (const { rev } of each.versions) {
    incomingCopies.log?.(`${repository.identity.label}: took the incoming version of ${printable(each.path)}; yours is held by ${ref} (git show ${ref}${rev.slice(sha.length)}:<path> prints it; git update-ref -d ${ref} lets it go).`);
  }
  if (after !== '' || left.size > 0) return { ...result, taken };

  if (conflicts.length > 0) {
    // git stages what it merged when it stops on a conflict; a clean apply leaves only the new files staged.
    const records = nulPaths((await read(['diff', '--cached', '--name-status', '--no-renames', '-z', 'HEAD', '--'])) ?? '');
    const unstage = records.filter((_, at) => at % 2 === 1 && records[at - 1] !== 'A');
    if (!(await run(['restore', '--staged', '--'], unstage))) return { ...result, taken };
  }
  const own = new Set(taken.map((each) => each.path));
  const stagingMissing = !(indexBack && listed === '') && stagedPaths.some((path) => !own.has(path));
  const untrackedMissing = others.missing || others.incoming.some((path) => !own.has(path));
  const { kept: _, ...rest } = result;
  if (stagingMissing || untrackedMissing) {
    const kept: KeptBecause = stagingMissing ? (untrackedMissing ? 'both' : 'staging') : 'untracked';
    return { ...rest, kept, taken };
  }
  const entry = findStash((await read(['stash', 'list', '--format=%gd %H'])) ?? '', sha);
  const dropped = entry ? await mutate(stashDropArgs(entry)) : null;
  if (dropped && dropped.exitCode !== 0) incomingCopies.log?.(`${repository.identity.label}: the stash ${sha} is back as a whole, but could not be dropped: ${gitReason(dropped)}`);
  return { ...rest, exitCode: 0, taken };
}

/** REQ-SYN-044: the message at the end: each file, and the copies one click away. It may stay open, so nothing waits for it. */
export async function sayTaken(repository: Repository, taken: readonly Taken[]): Promise<void> {
  const copied = taken.flatMap(({ path, versions }) => versions.map((version) => ({ path, ...version })));
  const first = copied[0];
  const show = copied.length > 1 ? vscode.l10n.t('Show Your Versions…') : vscode.l10n.t('Show Your Version');
  const { replaced, restored } = takenMessages(taken, repository.identity.label, printable);
  if (restored) void safeWindow.showInformationMessage(localise(restored));
  if (!replaced || !first || await safeWindow.showInformationMessage(localise(replaced), show) !== show) return;
  if (copied.length === 1) return incomingCopies.open?.(repository.root, first.path, first.rev);
  // Open again after each one, until Escape: the message is gone by now.
  for (;;) {
    const picked = await vscode.window.showQuickPick(
      copied.map((each) => ({ label: printable(each.path), ...(each.staged ? { description: vscode.l10n.t('the staged version') } : {}), each })),
      { title: vscode.l10n.t('Your Versions — {0}', repository.identity.label), placeHolder: vscode.l10n.t('Select a file to compare your version with the one taken'), ignoreFocusOut: true });
    if (!picked) return;
    await incomingCopies.open?.(repository.root, picked.each.path, picked.each.rev);
  }
}
