import * as vscode from 'vscode';
import type { GitExecutor } from '../git/executor';
import { parseBlame, type BlameOptions } from '../core/blame/blame';
import { join } from 'node:path';
import { blameOptions } from './ignore-revs';
import { nodeFileSystem } from '../repository/filesystem';
import { lineBlames, revisionBlameArgs, type BlameSource, type LineBlame } from '../core/blame/revision';
import { blameRows, NO_BLAME, SHALLOW_CUT, type BlameColumn, type ColumnSource } from '../core/blame/columns';
import { isCommitHash } from '../core/log/menu';
import { BoundedCache } from '../core/cache/bounded';
import { isFullOid } from '../core/git/object-id';
import { localise } from '../l10n';
import { annotationOptions } from './annotations';

/**
 * Per-line blame of `path` in the repository at `root`, at a revision or in the working tree,
 * optionally since the merge base(s) (REQ-BLM-030/031). Null when the source is
 * refused or git fails (an unknown revision, a path the revision lacks).
 *
 * `contents`, for the working tree or the index: the text the column shows — the editor's, unsaved edits
 * included — blamed as `git blame --contents -` with it on stdin, so the rows match its lines
 * rather than the file on disk's. Its own lines come back not committed.
 */
export async function blameOfRevision(git: GitExecutor, root: string, path: string, source: BlameSource, contents?: string): Promise<Array<LineBlame | null> | null> {
  return (await blameLines(git, root, path, source, contents))?.lines ?? null;
}

/**
 * `blameOfRevision`, and whether a shallow clone cut it short. In a shallow clone plain blame
 * gives every line older than the clone's depth to the shallow tip, marked `boundary` (measured,
 * git 2.56) — a wrong name — so there those lines are left unannotated, as the since-base variant
 * leaves its own boundary's. The shallow probe runs only when a boundary commit is in the output.
 */
async function blameLines(git: GitExecutor, root: string, path: string, source: BlameSource, contents?: string): Promise<{ lines: Array<LineBlame | null>; shallowCut: boolean } | null> {
  // REQ-BLM-034: the editor's options, the ignore-revs file and the session list included.
  const options = await blameOptions(git, root);
  const args = revisionBlameArgs(path, source, options);
  if (args === null) return null;
  const key = cacheKey(root, path, source, options, await ignoredText(root, options.ignoreRevsFile));
  const cached = key === null ? undefined : revisionBlames.get(key);
  if (cached) return { lines: cached, shallowCut: false };
  const piped = contents !== undefined && source.rev === null;
  if (piped) args.splice(2, 0, '--contents', '-');
  let stdout = '';
  const result = await git.run(args, { cwd: root, ...(piped ? { stdin: contents } : {}), onStdout: (chunk) => { stdout += chunk; } });
  if (result.exitCode !== 0) return null;
  const blame = parseBlame(stdout);
  const sinceBase = source.base !== undefined;
  const shallowCut = !sinceBase && [...blame.commits.values()].some((commit) => commit.boundary)
    && (await git.textOrNull(['rev-parse', '--is-shallow-repository'], { cwd: root }))?.trim() === 'true';
  const lines = lineBlames(blame, sinceBase || shallowCut);
  // A shallow clone's cut answer is not kept: unshallowing would change it.
  if (key !== null && !shallowCut) revisionBlames.set(key, lines);
  return { lines, shallowCut };
}

/**
 * A revision's blame, by repository, path, commit and bases. A the side-by-side view redraw (a pause in typing,
 * a save) re-blamed both columns, and a revision's blame never changes: on a 5 000-line file with
 * 2 000 commits each column's `git blame` is about 870 ms (measured, git 2.56). Only object ids are
 * keys, never `HEAD` or another name that moves; the working tree's column is always asked again.
 * Bounded (REQ-PERF-010): the least recently used goes past `REVISION_BLAMES`, and the extension
 * clears it when the set of repositories changes.
 */
const REVISION_BLAMES = 16;
export const revisionBlames = new BoundedCache<string, Array<LineBlame | null>>(REVISION_BLAMES);

function cacheKey(root: string, path: string, source: BlameSource, options: BlameOptions, ignored: string): string | null {
  const bases = source.base === undefined ? [] : typeof source.base === 'string' ? [source.base] : [...source.base];
  const ids = [source.rev, ...bases];
  // The options and the ignore-revs file's text are part of the answer: an edit of the file, by hand
  // or by Add to Ignore-Revs File, is a different blame (REQ-BLM-034).
  return ids.every((id) => typeof id === 'string' && isFullOid(id)) ? JSON.stringify([root, path, ...ids, options, ignored]) : null;
}

/** The ignore-revs file's text, for the cache key; empty when there is none or it cannot be read. */
async function ignoredText(root: string, file: string | null): Promise<string> {
  return file === null ? '' : nodeFileSystem.readFile(join(root, file)) ?? '';
}

/**
 * `rev` as the commit's object id, or null when it names none. Any spelling a comparison carries
 * (`<sha>~1`, `HEAD~1`, a branch or a tag) resolves here, so the blame command is given an id
 * only; `--end-of-options` keeps it from being read as an option.
 */
export async function commitOf(git: GitExecutor, root: string, rev: string): Promise<string | null> {
  const id = (await git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`], { cwd: root }))?.trim();
  return id && isCommitHash(id) ? id : null;
}

/** A gutter of `count` lines with no annotation: a side that changed nothing since the base. */
export function blankColumn(count: number): BlameColumn {
  return blameRows(Array.from({ length: count }, () => null), annotationOptions());
}

/**
 * A comparison column's gutter (REQ-BLM-030/031): its rows in the editor column's colours and
 * name format (`blame.*` settings), or why it has none.
 */
export async function blameColumn(git: GitExecutor, root: string, path: string, source: ColumnSource, contents?: string): Promise<BlameColumn> {
  if ('why' in source) return { why: localise(source.why) };
  const rev = source.blame.rev === null ? null : await commitOf(git, root, source.blame.rev);
  if (source.blame.rev !== null && rev === null) return { why: localise(NO_BLAME.unknown) };
  const blamed = await blameLines(git, root, path, { ...source.blame, rev }, contents);
  if (blamed === null) {
    // A working-tree file git does not track has no history at all: say that, not "shallow".
    const tracked = rev !== null || (await git.textOrNull(['ls-files', '--', path], { cwd: root }))?.trim();
    return { why: localise(tracked ? NO_BLAME.failed : NO_BLAME.untracked) };
  }
  const column = blameRows(blamed.lines, annotationOptions());
  return blamed.shallowCut ? { ...column, note: localise(SHALLOW_CUT) } : column;
}

/**
 * A click on an annotation (REQ-BLM-031): Show Commit Details on that commit. The page's value is
 * data: only an object id runs anything.
 */
export async function showCommitFromPage(commit: unknown): Promise<void> {
  if (isCommitHash(commit)) await vscode.commands.executeCommand('gongjubao.showCommitDetails', commit);
}
