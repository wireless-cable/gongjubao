/**
 * File and directory history (REQ-HIS-001…007, REQ-HIS-020, REQ-HIS-021).
 */

import { readable, RecordSplitter, type GitRecord } from '../git/delimited';
import { message, type Message } from '../l10n/message';

/** In `RecordSplitter`'s form, so neither a subject nor a file name can start a revision. */
const HISTORY_FORMAT = '%x00%H%x00%an%x00%ae%x00%aI%x00%s';
const HISTORY_VALUES = 5;

export interface HistoryEntry {
  readonly hash: string;
  readonly author: string;
  readonly authorEmail: string;
  readonly date: string;
  readonly subject: string;
  /** Every path this commit touched, for REQ-HIS-005. */
  readonly paths: readonly { readonly status: string; readonly path: string; readonly from?: string }[];
  /** Set where this commit renamed the followed file (REQ-HIS-002). */
  readonly rename?: { readonly from: string; readonly to: string };
}

export type HistoryScope = 'currentBranch' | 'allBranches';

/**
 * Build the history command.
 *
 * `--follow` is on by default, which REQ-HIS-002 requires. Measured on git 2.55: with
 * `--name-status -z` it reports a rename as `R100` followed by **two** paths, old then
 * new, and it does span every lifetime of the file — a twice-renamed file gave all four
 * commits including the original creation.
 *
 * The real constraint on `--follow` is **exactly one pathspec**, measured — with two, or
 * with none, git says `fatal: --follow requires exactly one pathspec`. A *directory* is
 * accepted perfectly happily; an earlier version of this comment claimed otherwise and was
 * wrong. Directory history (REQ-HIS-006) still drops `--follow`, but for a truthful reason:
 * following a directory's renames is not what the requirement asks for — it asks for
 * commits touching anything beneath it, which is a plain pathspec walk.
 */
export function historyArgs(
  path: string,
  scope: HistoryScope,
  options: { directory?: boolean; limit?: number; until?: string } = {},
): string[] {
  const args = ['log', `--format=${HISTORY_FORMAT}`, '--name-status', '-z'];
  if (!options.directory) args.push('--follow');
  if (options.limit) args.push(`--max-count=${options.limit}`);
  // REQ-HIS-003: the current branch by default, every branch on request.
  if (scope === 'allBranches') args.push('--all');

  args.push('--end-of-options');
  // REQ-HIS-007's "History Up to Here" is this same command bounded above by a commit.
  if (options.until) args.push(options.until);
  args.push('--', path);
  return args;
}

/**
 * How many revisions the first screen asks for (REQ-PERF-012).
 *
 * **Unbounded until WP-5.20**:
 * `historyArgs` has always accepted a `limit` and `HistoryView.load` never passed one, so
 * every file history was `git log --follow` over the whole repository. Measured on
 * `torvalds/linux` — 1 482 131 commits — asking for `MAINTAINERS`, **with the arguments this
 * view actually sends**:
 *
 *     unbounded          17 197-18 246 ms   (12 786 revisions, 1.97 MB)
 *     --max-count=2000        2 153 ms
 *     --max-count=1000        1 222 ms
 *     --max-count=500           664 ms
 *     --max-count=250           379 ms
 *
 * Roughly 1.2 ms a revision, so the bound is a straight choice of how long the first screen
 * may take. **500**, because REQ-PERF-012's acceptance says under a second and 1 000 is 1 222
 * ms — and because a first screen shows about thirty rows, so five hundred is already far
 * more than anyone scrolls before asking for more.
 *
 * A number quoted in the first draft of this — 338 ms for a thousand, "52x" — was measured
 * with a **different command**: `git log --max-count=1000 -- MAINTAINERS`, with no `--follow`
 * and no `--name-status`. `--follow` is most of the cost and this view always passes it. The
 * figures above are the command as sent.
 *
 * One more than the limit is requested so "exactly five hundred" can be told from "five
 * hundred and there are more", which is what REQ-LOG-102's rule needs: a partial answer must
 * never be presented as a whole one.
 */
export const FIRST_PAGE = 500;

/**
 * The revisions of a history as git prints them (REQ-PERF-012, REQ-PERF-008).
 *
 * Each chunk costs its own size: only what is not yet whole is kept between chunks. Parsing the text so
 * far again with each chunk made a 1.97 MB stream in 64 KB chunks 32 MB of parsing, on the
 * extension-host main thread, which is the thread the webview's own messages arrive on.
 */
export class HistoryStream {
  readonly entries: HistoryEntry[] = [];
  private readonly records = new RecordSplitter(HISTORY_VALUES, true);

  /** How many revisions git printed that could not be read: not rows, but part of what the limit counts. */
  get refused(): number {
    return this.records.refused;
  }

  push(chunk: string): void {
    for (const record of readable(this.records.push(chunk))) this.entries.push(historyEntry(record));
  }

  /** The last revision has none after it to end it, so it is read when git has exited. */
  end(): HistoryEntry[] {
    for (const record of readable(this.records.end())) this.entries.push(historyEntry(record));
    return this.entries;
  }
}

/**
 * One revision. A rename carries three names, the `R<score>` status and two paths, and a parser
 * assuming pairs reads everything after it one name out of step.
 *
 * No filtering by the requested path: `--follow` already selected these commits, and filtering again
 * would drop the very rename commits REQ-HIS-002 requires be shown, which touch the *old* name.
 */
function historyEntry({ head, names }: GitRecord): HistoryEntry {
  const paths: { status: string; path: string; from?: string }[] = [];
  for (let index = 0; index < names.length; ) {
    const status = names[index]!;
    // With a score, as in `parseNameStatus`: a merge's `RM` has one path.
    if (/^[RC]\d/.test(status)) {
      const from = names[index + 1];
      const to = names[index + 2];
      if (from === undefined || to === undefined) break;
      paths.push({ status, path: to, from });
      index += 3;
    } else {
      const path = names[index + 1];
      if (path === undefined) break;
      paths.push({ status, path });
      index += 2;
    }
  }
  const entry = { hash: head[0]!, author: head[1]!, authorEmail: head[2]!, date: head[3]!, subject: head[4]!.trimEnd(), paths };
  const renamed = paths.find((each) => each.from !== undefined);
  return renamed ? { ...entry, rename: { from: renamed.from as string, to: renamed.path } } : entry;
}

/** REQ-HIS-003's verified empty-state strings. */
export const outsideScope = (commit: string, path: string): Message =>
  message('{0} does not exist in history for {1} in selected branches', commit, path);
export const WIDEN_SCOPE_ACTION = 'View and show all branches';

/** REQ-HIS-005: the dialog's verified title. */
export const affectedPathsTitle = (commit: string): Message =>
  message('Paths Affected by Commit {0}', commit);

/**
 * REQ-HIS-021: the confirmation before overwriting a working-tree file.
 *
 * Names **both** the file and the revision, because the acceptance says so and because
 * this is a destructive act on uncommitted work — the user's answer depends entirely on
 * knowing which revision is about to land on top of it.
 */
export const getVersionConfirmation = (path: string, revision: string): Message =>
  message('Overwrite {0} in the working tree with its content at {1}?', path, revision);

/** REQ-HIS-004: one file's content at a revision. */
export function showFileAtRevisionArgs(revision: string, path: string): string[] {
  return ['show', '--end-of-options', `${revision}:${path}`];
}

/**
 * REQ-HIS-021's write, through git rather than `fs`.
 *
 * `git restore` refuses `.git/…` ("invalid path") and will not write beyond a symlink, which
 * a plain `fs` write of `root/path` happily does — measured, both ways. `--worktree` alone
 * leaves the index as it was, which is what Get Version promises. `--overlay` because `restore` alone deletes the file,
 * with exit 0, when the revision has none. `revision` is a hash
 * `isCommitHash` has passed, so `--source=` cannot carry an option.
 */
export function restoreFileAtRevisionArgs(revision: string, path: string): string[] {
  return ['restore', `--source=${revision}`, '--worktree', '--overlay', '--', path];
}

/**
 * A repository root, encoded to survive a URI authority (REQ-HIS-020, REQ-HIS-026).
 *
 * **Hex, because an authority is case-insensitive.** RFC 3986 says so and VS Code acts on it:
 * it lower-cases the authority when it parses a URI. The first version of this encoded the
 * root as `base64url`, whose alphabet is mixed case, so the value came back folded and decoded
 * to noise — and every revision URI this extension minted then failed to resolve. Clicking a
 * row in the History view produced *"Unable to resolve nonexistent file"*, which reads like a
 * missing file and was a mangled repository path.
 *
 * Hex costs about half again the length of base64url and is immune, because it is already
 * lower-case. The decoder folds the case itself as well, so a caller that builds the URI by
 * hand cannot reintroduce the defect.
 */
export function encodeRepositoryRoot(root: string): string {
  return Buffer.from(root).toString('hex');
}

export function decodeRepositoryRoot(authority: string): string {
  return Buffer.from(authority.toLowerCase(), 'hex').toString();
}

/**
 * A commit that did not touch the file the History view is following (REQ-HIS-032).
 *
 * A state, not a failure: a rename walked past, or a range history whose trail crossed a
 * commit that moved other files. Saying so beats an empty panel that looks like a bug.
 */
export function nothingChangedHere(path: string, hash: string): Message {
  return { message: '{0} was not changed by {1}.', args: [path, hash] };
}

/**
 * Which repository a path belongs to, without asking the disk (REQ-HIS-025, REQ-HIS-028).
 *
 * `RepositoryManager.locate` answers `undefined` for any URI whose scheme is not `file`, and
 * for any path its resolver does not own — which includes a **deleted** file and every
 * revision URI this extension itself mints. That is the whole of REQ-HIS-025's report:
 * *"show history … fails with 'the file is not in a repository the window knows about'. I
 * expect to see the file's history, even if it doesn't exist locally anymore."*
 *
 * Resolution here is by prefix over the known roots, longest first, so a repository nested
 * inside another's working tree wins over its parent — the same rule `PathResolver` applies to
 * files that do exist, applied to a path that need not.
 */
export function repositoryForPath(
  absolutePath: string,
  roots: readonly string[],
): { root: string; path: string } | null {
  const candidates = [...roots].sort((left, right) => right.length - left.length);
  for (const root of candidates) {
    const prefix = root.endsWith('/') ? root : `${root}/`;
    if (absolutePath === root) return { root, path: '' };
    if (absolutePath.startsWith(prefix)) {
      return { root, path: absolutePath.slice(prefix.length) };
    }
  }
  return null;
}

/**
 * The repository a command should act on (REQ-HIS-028).
 *
 * *"No command may assume the first repository. The repository MUST come from the surface the
 * command was invoked from."* `preferred` is what the surface supplied — a root read off a
 * revision URI, a log row's repository, a tree node's owner. The fallback is the *only*
 * repository when there is exactly one, and `null` when there are several: in a multi-root
 * workspace "the first one" is a guess, and a guess that writes is worse than a refusal.
 */
export function repositoryForCommand(
  preferred: string | null | undefined,
  roots: readonly string[],
): string | null {
  if (preferred && roots.includes(preferred)) return preferred;
  return roots.length === 1 ? roots[0]! : null;
}
