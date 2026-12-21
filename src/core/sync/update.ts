/**
 * Update Project (REQ-SYN-020…023).
 *
 * One command over every repository in the workspace, and the reporting that has to
 * follow it — which is most of the requirement. Pure: argument vectors, the stash entry's
 * name, and the summary. Progress, dialogs and the diff view are the adapter's.
 */

import { aggregate, failedRow, type Notification, type RepositoryOutcome } from '../notify/notification';
import { message, type Message, type MessageArg } from '../l10n/message';
import type { RepositoryState } from '../repository/state';

/** REQ-SYN-021, with the specification's verified labels and their own descriptions. */
export const UPDATE_METHODS = ['merge', 'rebase', 'branchDefault'] as const;
export type UpdateMethod = (typeof UPDATE_METHODS)[number];

/**
 * How the update reaches git (REQ-SYN-021).
 *
 * `branchDefault` says nothing, because saying nothing is exactly what defers to
 * `pull.rebase` and `branch.<name>.rebase`. Passing `--no-rebase` for it would silently
 * override a branch that had asked to rebase, which is the opposite of the default.
 */
export function methodArgs(method: UpdateMethod): string[] {
  switch (method) {
    case 'rebase':
      return ['--rebase'];
    case 'merge':
      return ['--no-rebase'];
    case 'branchDefault':
      return [];
  }
}

/**
 * `git pull` for an update of one repository: from the branch's own upstream, so no remote or
 * branch operand is passed. (A target operand was accepted and never used; `pull` forwards
 * operands to its fetch past `--end-of-options`, so it went rather than stay a way in.)
 */
export function updateArgs(method: UpdateMethod): string[] {
  return ['pull', '--progress', ...methodArgs(method)];
}

/**
 * The stash entry an update creates (REQ-SYN-022).
 *
 * Named, and named distinctively, because the requirement is about what happens when the
 * restore fails: the notification has to be able to say *which* entry holds the user's
 * work. "stash@{0}" is not an answer — by the time anyone reads it, it may be someone
 * else's stash at that index.
 */
export function stashMessage(label: string, at = new Date()): string {
  return `gongjubao: update ${label} ${at.toISOString().replace(/\.\d+Z$/, 'Z')}`;
}

/**
 * Where the stash with commit `sha` is in `git stash list --format=%gd %H` output, or null. The message we give an entry is not its identity: two entries
 * can carry it, and `stash@{n}` moves as soon as anything else stashes. Its commit is.
 */
export function findStash(list: string, sha: string): string | null {
  for (const line of list.split('\n')) {
    const separator = line.indexOf(' ');
    if (separator < 0) continue;
    if (line.slice(separator + 1).trim() === sha) return line.slice(0, separator);
  }
  return null;
}

export interface UpdateResult {
  label: string;
  root: string;
  /** Paths that arrived, for the Update Info summary. */
  changed: string[];
  /** Git's own message, when it failed. */
  error?: string;
  /** Set when the tree was stashed and the entry could not be restored. */
  strandedStash?: string;
  /** With `strandedStash`: the update ended with its merge open, as `--no-commit` asks. */
  uncommitted?: true;
  /** Cancelled (the progress's Cancel, or Cancel on the review page): not a failure, and not reported as one. */
  cancelled?: boolean;
  /** Pull All Repositories left it alone, and why (REQ-SYN-012): not a failure either. */
  skipped?: Message;
  /** Stopped in its rebase on a conflict, as one repository of a pull-with-rebase run (REQ-SYN-014). */
  conflicted?: boolean;
}

/**
 * REQ-SYN-012: why Pull All Repositories leaves a repository alone, or null to pull it.
 * A pull there would stop on git's own refusal; saying why up front is the row the user reads.
 */
export function pullSkipReason(state: Pick<RepositoryState, 'detached' | 'branch' | 'upstream' | 'operation'>): Message | null {
  if (state.operation !== 'none') return message('skipped: a {0} is in progress', state.operation);
  if (state.detached || state.branch === null) return message('skipped: detached HEAD');
  if (!state.upstream) return message('skipped: no upstream');
  return null;
}

/** REQ-SYN-023's verified tool-window title. */
export function updateTitle(label: string): Message {
  return message('Update Project ({0})', label);
}

/** REQ-SYN-023's verified failure title, used when some roots updated and others did not. */
export const PARTIAL_FAILURE_TITLE = 'Project Partially Updated';

export function updateRow(result: UpdateResult): RepositoryOutcome {
  if (result.skipped !== undefined) return { repository: result.label, ok: true, summary: result.skipped };
  // Only Pull All Repositories lists them (REQ-SYN-012); Update Project leaves them out.
  if (result.cancelled) return { repository: result.label, ok: true, summary: message('not pulled: cancelled') };
  // By its commit, short as in the message about it.
  const stash = result.strandedStash?.slice(0, 12);
  if (result.error !== undefined) {
    const row = failedRow(result.label, result.error);
    return stash === undefined ? row
      : { ...row, summary: message('{0} — your changes are in {1} and were not restored', row.summary, stash) };
  }
  // Five sentences rather than one built from a stem and an optional tail. The stranded
  // stash is the half that matters most and it read as an afterthought spliced on the end;
  // written out, each one is a sentence a translator can move the clauses of.
  const count = result.changed.length;
  const summary = stash === undefined
    ? (count === 0
        ? message('already up to date')
        : message('{0} {0,choice,1#file|2#files}', count))
    : result.uncommitted ? message('the merge is not committed — your changes are in {0} and were not restored', stash)
    : (count === 0
        ? message('already up to date — your changes are in {0} and were not restored', stash)
        : message('{0} {0,choice,1#file|2#files} — your changes are in {1} and were not restored',
            count, stash));
  return { repository: result.label, ok: stash === undefined, summary };
}

/**
 * One notification for the whole update (REQ-SYN-023, REQ-NTF-004).
 *
 * A partial failure is named as such, because "Updated in 3 repositories" over two
 * successes and a failure is a lie of aggregation — the user has to know which root is
 * not where they think it is.
 */
/** The title when no repository could be updated. */
export const UPDATE_FAILED_TITLE = 'Update Failed';

/** The three titles of a summary: nothing failed, some failed, every one failed. */
export interface SummaryTitles { done: MessageArg; partial: MessageArg; failed: MessageArg }
export const UPDATE_TITLES: SummaryTitles = { done: 'Updated', partial: PARTIAL_FAILURE_TITLE, failed: UPDATE_FAILED_TITLE };
/** REQ-SYN-012's titles. */
export const PULL_ALL_TITLES: SummaryTitles = { done: message('Pulled'), partial: message('Partially Pulled'), failed: message('Pull Failed') };

export function summariseUpdate(
  results: readonly UpdateResult[],
  actions: Notification['actions'] = [],
  titles: SummaryTitles = UPDATE_TITLES,
): Notification {
  const failures = results.filter((result) => result.error !== undefined);
  const partial = failures.length > 0 && failures.length < results.length;
  // Every one failed: "Updated — …" over git's error was how a failed update read.
  const failed = failures.length > 0 && failures.length === results.length;
  return aggregate({
    operation: failed ? titles.failed : partial ? titles.partial : titles.done,
    outcomes: results.map(updateRow),
    actions,
  });
}

/**
 * The paths in `git diff --name-status -z` output.
 *
 * Records are status then path, and a rename or copy carries two paths — the new one is
 * what arrived, so that is what is listed. Same record shape `formerPath` reads for
 * REQ-DIF-012, from the same flag.
 */
export function changedPaths(records: readonly string[]): string[] {
  const paths: string[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const status = records[i];
    if (status === undefined || status === '') continue;
    if (/^[RC]\d*$/.test(status)) {
      // status, old path, new path.
      const to = records[i + 2];
      if (to !== undefined) paths.push(to);
      i += 2;
      continue;
    }
    const path = records[i + 1];
    if (path !== undefined) paths.push(path);
    i += 1;
  }
  return paths;
}
