/**
 * The branches popup (REQ-BRN-001…007).
 *
 * Pure: the sections and their order, the ref parser, prefix grouping, the action table
 * and its enablement, and the wording for ahead/behind. The picker itself is the
 * adapter's — what is here is everything that can be wrong without a UI to show it.
 */

import { remoteBranchOf } from './manage';
import { optionLikeOperand } from '../sync/operands';
import { message, type Message } from '../l10n/message';

import { UNIT_SEPARATOR } from '../git/delimited';

/** REQ-BRN-001, in the order the requirement fixes. Empty sections are omitted. */
export const BRANCH_SECTIONS = ['current', 'recent', 'favourites', 'local', 'remote', 'tags'] as const;
export type BranchSection = (typeof BRANCH_SECTIONS)[number];

export const SECTION_LABELS: Record<BranchSection, string> = {
  current: 'Current Branch',
  recent: 'Recent',
  favourites: 'Favourites',
  local: 'Local Branches',
  remote: 'Remote Branches',
  tags: 'Tags',
};

export interface BranchRef {
  /** `feature/a`, `origin/main`, `v1.0`. */
  name: string;
  /** The full ref, which is what says whether this is a head, a remote or a tag. */
  ref: string;
  upstream: string | null;
  hash: string;
  current: boolean;
  /** `%(upstream:track)` verbatim: `[ahead 1, behind 2]`, `[gone]`, or empty. */
  track: string;
}

export const FIELD = UNIT_SEPARATOR;

/**
 * `git for-each-ref` for everything the popup lists.
 *
 * A unit separator between fields and a NUL between records — but the NUL comes from
 * `%00` **inside the format**, not from `-z`.
 *
 * `git for-each-ref` has no `-z`. Measured on git 2.55:
 *
 *     $ git for-each-ref --format='%(refname)' -z refs/heads
 *     error: unknown switch `z'                                       exit 129
 *
 * It is not in `git for-each-ref -h` at all. `git log`, `status`, `diff` and `ls-files`
 * take it; this one does not, and with it the branches popup lists nothing, because
 * `GitExecutor.records` returns an empty list on a non-zero exit. The tests run
 * the argument list against git rather than asserting its contents.
 *
 * `%(upstream:track)` rather than `%(ahead-behind:…)`: the latter needs git 2.41 and this
 * project's floor is 2.25. Verified against 2.55 — `[ahead 1, behind 2]` for a diverged
 * branch, `[gone]` for one whose upstream was deleted, empty for in-sync *and* for no
 * upstream at all, which is why `%(upstream:short)` is read beside it.
 */
export function branchListArgs(): string[] {
  return [
    'for-each-ref',
    `--format=%(refname:short)${FIELD}%(refname)${FIELD}%(upstream:short)${FIELD}%(objectname:short)${FIELD}%(HEAD)${FIELD}%(upstream:track)%00`,
    'refs/heads',
    'refs/remotes',
    'refs/tags',
  ];
}

export function parseBranchRefs(records: readonly string[]): BranchRef[] {
  const refs: BranchRef[] = [];
  for (const raw of records) {
    // `for-each-ref` ends every line with a newline after the `%00`, so each record but the
    // first starts with one: the Log's cherry-pick source pick offered `\nsource`.
    const record = raw.startsWith('\n') ? raw.slice(1) : raw;
    if (record === '') continue;
    const [name, ref, upstream, hash, head, track] = record.split(FIELD);
    if (name === undefined || ref === undefined) continue;
    refs.push({
      name,
      ref,
      upstream: upstream ? upstream : null,
      hash: hash ?? '',
      current: (head ?? '').trim() === '*',
      track: track ?? '',
    });
  }
  return refs;
}

/** Which section a ref belongs to, before favourites and recency are applied. */
export function sectionOf(ref: BranchRef): Exclude<BranchSection, 'recent' | 'favourites'> {
  if (ref.current) return 'current';
  if (ref.ref.startsWith('refs/tags/')) return 'tags';
  if (ref.ref.startsWith('refs/remotes/')) return 'remote';
  return 'local';
}

interface SectionInput {
  refs: readonly BranchRef[];
  favourites: readonly string[];
  /** Most recently checked out first, from the reflog. */
  recent: readonly string[];
  showRecent?: boolean;
  showTags?: boolean;
  favouritesOnly?: boolean;
}

interface BranchGroup {
  section: BranchSection;
  label: string;
  refs: BranchRef[];
}

/**
 * The sections, in order, with the empty ones left out (REQ-BRN-001).
 *
 * A branch appears once. Favourites and Recent are *promotions* out of Local, not copies
 * of it — a list showing `main` three times is a list nobody can count.
 */
export function sectionsFor(input: SectionInput): BranchGroup[] {
  const favourites = new Set(input.favourites);
  const claimed = new Set<string>();
  const groups: BranchGroup[] = [];

  const take = (section: BranchSection, refs: BranchRef[]): void => {
    const kept = refs.filter((ref) => !claimed.has(ref.name));
    if (kept.length === 0) return;
    for (const ref of kept) claimed.add(ref.name);
    groups.push({ section, label: SECTION_LABELS[section], refs: kept });
  };

  const byName = new Map(input.refs.map((ref) => [ref.name, ref]));
  const heads = input.refs.filter((ref) => sectionOf(ref) === 'local' || ref.current);

  take('current', input.refs.filter((ref) => ref.current));

  if (input.showRecent !== false) {
    const recent = input.recent
      .map((name) => byName.get(name))
      .filter((ref): ref is BranchRef => ref !== undefined);
    take('recent', recent);
  }

  take('favourites', heads.filter((ref) => favourites.has(ref.name)));

  // REQ-BRN-003's "Show Only Favorites": everything below is what that filter removes.
  if (input.favouritesOnly) return groups;

  take('local', heads);
  take('remote', input.refs.filter((ref) => sectionOf(ref) === 'remote'));
  if (input.showTags !== false) take('tags', input.refs.filter((ref) => sectionOf(ref) === 'tags'));

  return groups;
}

// --- Filtering (REQ-BRN-002) -----------------------------------------------------------

/**
 * A row's description: hash, the upstream it tracks, and its ahead/behind summary.
 *
 * The upstream is in the text the picker searches (`matchOnDescription`), because
 * "origin/main" is what people type when they mean the branch that tracks it (REQ-BRN-002).
 * A matcher written for that had no caller: the quick pick filters by its own rules, and
 * only on what the row says.
 */
export function rowDescription(ref: BranchRef, tracking: string): string {
  return [ref.hash, ref.upstream ? `→ ${ref.upstream}` : '', tracking].filter(Boolean).join('  ');
}

// --- Grouping by prefix (REQ-BRN-004) --------------------------------------------------

interface PrefixNode {
  /** `feature`, or empty for the root. */
  prefix: string;
  refs: BranchRef[];
  children: PrefixNode[];
}

/**
 * Collapse slash-separated names into a tree (REQ-BRN-004).
 *
 * `feature/a` and `feature/b` become one `feature` node. A prefix carrying a single branch
 * is *not* collapsed — a node you must expand to find one thing is a click for nothing.
 */
export function groupByPrefix(refs: readonly BranchRef[]): PrefixNode {
  const root: PrefixNode = { prefix: '', refs: [], children: [] };

  const byPrefix = new Map<string, BranchRef[]>();
  for (const ref of refs) {
    const slash = ref.name.indexOf('/');
    const prefix = slash > 0 ? ref.name.slice(0, slash) : '';
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), ref]);
  }

  for (const [prefix, group] of byPrefix) {
    if (prefix === '' || group.length < 2) {
      root.refs.push(...group);
      continue;
    }
    const inner = group.map((ref) => ({ ...ref, name: ref.name.slice(prefix.length + 1) }));
    const nested = groupByPrefix(inner);
    root.children.push({ prefix, refs: nested.refs, children: nested.children });
  }
  return root;
}

// --- The action set (REQ-BRN-005) ------------------------------------------------------

interface BranchAction {
  id: string;
  /** The specification's verified label, with a placeholder where the branch name goes. */
  label: string;
  /** Sections this action applies to; absent means every section. */
  only?: readonly BranchSection[];
}

/** REQ-BRN-005's table, in its order, with the specification's verified labels. */
export const BRANCH_ACTIONS: readonly BranchAction[] = [
  { id: 'checkout', label: 'Checkout {0}' },
  { id: 'newBranch', label: 'New Branch from {0}…' },
  { id: 'checkoutAndRebase', label: 'Checkout and Rebase onto Current' },
  { id: 'compareWithCurrent', label: 'Compare with Current' },
  { id: 'diffWithWorkingTree', label: 'Show Diff with Working Tree' },
  { id: 'rebaseCurrentOnto', label: 'Rebase Current onto Selected' },
  { id: 'mergeIntoCurrent', label: 'Merge into Current' },
  { id: 'pullUsingMerge', label: 'Pull into {0} Using Merge' },
  { id: 'pullUsingRebase', label: 'Pull into {0} Using Rebase' },
  { id: 'rename', label: 'Rename Branch {0}', only: ['local', 'current', 'favourites', 'recent'] },
  { id: 'update', label: 'Update', only: ['local', 'current', 'favourites', 'recent'] },
  { id: 'delete', label: 'Delete' },
  { id: 'push', label: 'Push…', only: ['local', 'current', 'favourites', 'recent'] },
  { id: 'showInLog', label: 'Show in VCS Log' },
  { id: 'newWorktree', label: 'New Worktree…' },
];

/** The label with the branch name in it — never a bare "Selected" (REQ-BRN-005). */
export function actionLabel(action: BranchAction, branch: string, currentBranch?: string | null): string {
  // "Pull into {0}" names where the pull lands — the current branch — not the branch it
  // pulls from (REQ-BRN-005's table: "Pull into current using merge").
  const named = isPullInto(action.id) && currentBranch ? currentBranch : branch;
  return action.label.replace('{0}', named);
}

const isPullInto = (id: string): boolean => id === 'pullUsingMerge' || id === 'pullUsingRebase';

/** The remote branch a branch row pulls from: itself for a remote branch, else its upstream. */
export function pullSource(ref: { ref: string; name: string; upstream: string | null }): string | null {
  return ref.ref.startsWith('refs/remotes/') ? ref.name : ref.upstream;
}

/** The remote or branch of the row's pull source that `git pull` would read as an option. */
export function pullIntoOptionLike(ref: { ref: string; name: string; upstream: string | null }, remotes: readonly string[]): string | null {
  const source = pullSource(ref);
  const split = source === null ? null : remoteBranchOf(source, remotes);
  // The branch goes qualified (`refs/heads/…`), so only the remote can be read as an option.
  return split ? optionLikeOperand(split.remote) : null;
}

/**
 * REQ-BRN-005 "Pull into {current} Using Merge/Rebase": fetch the selected branch's remote
 * counterpart and integrate it into the branch that is checked out. It ran a bare `git pull`
 * before, which integrated the *current* branch's own upstream whatever row was picked.
 */
export function pullIntoArgs(ref: { ref: string; name: string; upstream: string | null }, rebase: boolean, remotes: readonly string[]): string[] | null {
  const source = pullSource(ref);
  // By the known remotes, longest first (`remoteBranchOf`): `team/a/main` is remote `team/a`.
  const split = source === null ? null : remoteBranchOf(source, remotes);
  // Null too for a remote or branch `git pull` would forward to its fetch as an option.
  if (!split || pullIntoOptionLike(ref, remotes) !== null) return null;
  // `refs/heads/<branch>`: neither `-` (an option to pull's fetch) nor `+` (a refspec's force mark,
  // which a remote can advertise as `refs/heads/+main`) can lead it.
  return ['pull', rebase ? '--rebase' : '--no-rebase', '--end-of-options', split.remote, `refs/heads/${split.branch}`];
}

/**
 * REQ-BRN-005 "Update": bring the selected local branch up to its upstream.
 *
 * The current branch is pulled fast-forward only. Any other branch is updated **without a
 * checkout**, as the reference implementation does: `git fetch <remote> <branch>:<local>` moves the local ref
 * only when that is a fast-forward and refuses otherwise, so a diverged branch is never
 * rewritten. It pulled the current branch before, whatever row was picked.
 */
export function updateArgs(ref: { name: string; current: boolean }, tracked: string): string[] | { local: string } | null {
  if (ref.current) return ['pull', '--ff-only'];
  // `tracked` is `%(upstream:remotename)\t%(upstream:remoteref)`,
  // git's own split, which a fetch refspec can make differ from `%(upstream:short)` split by name.
  const [remote = '', remoteRef = ''] = tracked.trim().split('\t');
  if (!remoteRef.startsWith('refs/heads/') || remoteRef === 'refs/heads/') return null;
  if (remote === '.') return { local: remoteRef.slice('refs/heads/'.length) };
  if (remote === '') return null;
  return ['fetch', '--end-of-options', remote, `${remoteRef}:refs/heads/${ref.name}`];
}

/** Update on a branch whose upstream is a local branch, said rather than nothing. */
export function localUpstreamRefusal(branch: string, upstream: string): Message {
  return message('{0} tracks the local branch {1}, so Update has nothing to fetch. Merge or rebase onto {1} instead.', branch, upstream);
}

export interface BranchContext {
  /** The ref the action would act on. */
  branch: string;
  section: BranchSection;
  /** The branch currently checked out, or null in detached HEAD. */
  currentBranch: string | null;
  upstream: string | null;
  /** The worktree that has this branch checked out, when it is not this one. */
  checkedOutInWorktree?: string | null;
  protectedBranch?: boolean;
}

interface Enablement {
  enabled: boolean;
  /** Why not, in the spirit of the specification's verified messages (REQ-BRN-006). */
  reason?: Message;
}

/**
 * Whether an action can run, and why not (REQ-BRN-006).
 *
 * Disabled with a reason, never hidden and never offered-then-refused: a menu that greys
 * an item and says why teaches the state; one that hides it teaches nothing, and one that
 * fails afterwards wastes the click.
 */
export function enablementOf(action: BranchAction, context: BranchContext): Enablement {
  const detached = context.currentBranch === null;

  if (action.only && !action.only.includes(context.section)) {
    return {
      enabled: false,
      reason: message('{0} applies to local branches only', actionLabel(action, context.branch)),
    };
  }

  switch (action.id) {
    case 'checkout':
    case 'newBranch':
      if (context.checkedOutInWorktree) {
        return {
          enabled: false,
          reason: message('Branch cannot be checked out, as it is checked out in worktree {0}',
            context.checkedOutInWorktree),
        };
      }
      return { enabled: true };

    case 'rebaseCurrentOnto':
    case 'checkoutAndRebase':
      if (detached) {
        return { enabled: false, reason: message('Rebase is not possible in the detached HEAD state') };
      }
      if (context.branch === context.currentBranch) {
        return { enabled: false, reason: message('Rebase is not possible onto the branch you are on') };
      }
      return { enabled: true };

    case 'mergeIntoCurrent':
      if (detached) {
        return { enabled: false, reason: message('Merge is not possible in the detached HEAD state') };
      }
      if (context.branch === context.currentBranch) {
        return { enabled: false, reason: message('A branch cannot be merged into itself') };
      }
      return { enabled: true };

    case 'pullUsingMerge':
    case 'pullUsingRebase':
      if (detached) {
        return { enabled: false, reason: message('Pull is not possible in the detached HEAD state') };
      }
      if ((context.section === 'remote' ? context.branch : context.upstream) === null) {
        return {
          enabled: false,
          reason: message('Tracked branch is not configured for {0}', context.branch),
        };
      }
      return { enabled: true };

    case 'update':
      if (context.upstream === null) {
        return {
          enabled: false,
          reason: message('Tracked branch is not configured for {0}', context.branch),
        };
      }
      if (context.checkedOutInWorktree) {
        return {
          enabled: false,
          reason: message('{0} is checked out in another worktree ({1}), so Update cannot move it here.',
            context.branch, context.checkedOutInWorktree),
        };
      }
      return { enabled: true };

    case 'delete':
      if (context.branch === context.currentBranch) {
        return { enabled: false, reason: message('The branch you are on cannot be deleted') };
      }
      if (context.protectedBranch) {
        // The setting key is not translated (REQ-A11Y-022): it is what the user types.
        return {
          enabled: false,
          reason: message('{0} is protected by {1}', context.branch, 'gongjubao.protectedBranches'),
        };
      }
      return { enabled: true };

    case 'rename':
      if (context.protectedBranch) {
        // The setting key is not translated (REQ-A11Y-022): it is what the user types.
        return {
          enabled: false,
          reason: message('{0} is protected by {1}', context.branch, 'gongjubao.protectedBranches'),
        };
      }
      return { enabled: true };

    default:
      return { enabled: true };
  }
}

// --- Incoming and outgoing (REQ-BRN-007) -----------------------------------------------

export interface Tracking {
  ahead: number;
  behind: number;
  /** The upstream is configured but no longer exists. */
  gone: boolean;
  /** No upstream is configured at all. */
  untracked: boolean;
}

/** Read `%(upstream:track)`: `[ahead 1, behind 2]`, `[gone]`, or empty. */
export function parseTrack(track: string, upstream: string | null): Tracking {
  if (upstream === null) return { ahead: 0, behind: 0, gone: false, untracked: true };
  if (track.includes('gone')) return { ahead: 0, behind: 0, gone: true, untracked: false };
  const ahead = /ahead (\d+)/.exec(track);
  const behind = /behind (\d+)/.exec(track);
  return {
    ahead: ahead ? Number(ahead[1]) : 0,
    behind: behind ? Number(behind[1]) : 0,
    gone: false,
    untracked: false,
  };
}

/**
 * What a row says about incoming and outgoing commits (REQ-BRN-007).
 *
 * The requirement's acceptance is that a never-fetched branch shows the not-fetched state
 * and **not "0"** — and it must, because `%(upstream:track)` compares against the
 * remote-tracking ref, which is only as current as the last fetch. Zero incoming and
 * never-looked are the same number and different facts.
 */
export function describeTracking(tracking: Tracking, everFetched: boolean): Message | null {
  if (tracking.untracked) return null;
  if (tracking.gone) return message('upstream is gone');

  // Each count is a phrase of its own, and the adapter joins them: "2 incoming, 1 outgoing"
  // is a list, and a list is the reader's language's business.
  const parts: Message[] = [];
  if (tracking.behind > 0) parts.push(message('{0} incoming', tracking.behind));
  if (tracking.ahead > 0) parts.push(message('{0} outgoing', tracking.ahead));

  if (!everFetched) {
    return parts.length > 0
      ? message('{0} — some incoming commits may not be fetched', parts)
      : message('never fetched, so incoming commits are unknown');
  }
  return parts.length > 0 ? message('{0}', parts) : message('up to date');
}

/**
 * The specification's verified "Last fetch: {0}" line, for the picker's footer.
 *
 * The timestamp stays ISO-8601 and is not localised. It is a machine-readable instant the
 * user may want to compare with `git reflog` or a CI log, and REQ-A11Y-022's principle
 * applies: the sentence around it is prose, the value inside it is data.
 */
export function lastFetchLabel(at: Date | null): Message {
  return at === null
    ? message('Last fetch: never')
    : message('Last fetch: {0}', at.toISOString().replace(/\.\d+Z$/, 'Z'));
}

/**
 * Whether the picker should offer to create the branch the user has typed (REQ-TW-017).
 *
 * A control that switches to an existing branch or creates a typed one. A `TreeItem` cannot host a combo
 * box — it has a label, a description, an icon, a tooltip and one command, checked against
 * the typings — so the control is a quick pick, which is the workbench's own answer to the
 * same need.
 *
 * The offer appears only when the typed text is a name that does not already exist and that
 * git would accept. Offering "create `feature/x`" when `feature/x` is in the list would give
 * two entries that do different things under one name, and offering to create `..` would put
 * the failure after the click instead of before it.
 */
export function createOffer(
  typed: string,
  existing: readonly string[],
  isValid: (name: string) => boolean,
): string | null {
  const name = typed.trim();
  if (name === '') return null;
  if (existing.includes(name)) return null;
  return isValid(name) ? name : null;
}

/** The refs a branch switcher offers: local and remote branches, never tags. */
export function switchableRefs(refs: readonly BranchRef[]): BranchRef[] {
  // Tags are excluded because checking one out detaches HEAD, which is not "switch branch"
  // — REQ-BRN-022 has its own flow for that, with the warning it needs.
  return refs.filter((ref) => sectionOf(ref) !== 'tags');
}
