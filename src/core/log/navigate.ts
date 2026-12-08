/**
 * The branch picker, the highlighters and navigation
 * (REQ-LOG-033, REQ-LOG-034, REQ-LOG-040, REQ-LOG-080, REQ-LOG-081).
 */

import type { RefKind } from './protocol';
import { message, type Message } from '../l10n/message';

// --- The branch visibility picker (REQ-LOG-033, REQ-LOG-034) ---------------------------

export const PICKER_SECTIONS = [
  'favourites', 'head', 'localBranches', 'remoteBranches', 'tags', 'recent',
] as const;
type PickerSection = (typeof PICKER_SECTIONS)[number];

/** The section headings, verified and recorded in the specification. */
export const SECTION_LABELS: Readonly<Record<PickerSection, string>> = {
  favourites: 'Favourites',
  head: 'HEAD',
  localBranches: 'Local Branches',
  remoteBranches: 'Remote Branches',
  tags: 'Tags',
  recent: 'Recent',
};

export interface PickerRef {
  readonly name: string;
  readonly kind: RefKind;
  readonly favourite?: boolean;
  readonly recent?: boolean;
}

/**
 * A ref belongs to every section it qualifies for, not just one.
 *
 * A favourite branch is still a local branch, and hiding it from Local Branches because it
 * is also starred would make the picker's sections disagree with the user's mental model
 * of what "local branches" contains.
 */
export function sectionsFor(ref: PickerRef): PickerSection[] {
  const sections: PickerSection[] = [];
  if (ref.favourite) sections.push('favourites');
  if (ref.kind === 'head') sections.push('head');
  if (ref.kind === 'localBranch') sections.push('localBranches');
  if (ref.kind === 'remoteBranch') sections.push('remoteBranches');
  if (ref.kind === 'tag') sections.push('tags');
  if (ref.recent) sections.push('recent');
  return sections;
}

export function groupForPicker(refs: readonly PickerRef[]): Map<PickerSection, PickerRef[]> {
  const grouped = new Map<PickerSection, PickerRef[]>();
  for (const section of PICKER_SECTIONS) grouped.set(section, []);
  for (const ref of refs) {
    for (const section of sectionsFor(ref)) grouped.get(section)?.push(ref);
  }
  for (const section of PICKER_SECTIONS) {
    if (grouped.get(section)?.length === 0) grouped.delete(section);
  }
  return grouped;
}

// --- Highlighters (REQ-LOG-040) --------------------------------------------------------

export const HIGHLIGHTERS = [
  { id: 'myCommits', title: 'My Commits', style: 'bold' },
  { id: 'mergeCommits', title: 'Merge Commits', style: 'dimmed' },
  { id: 'currentBranch', title: 'Current Branch', style: 'background' },
  { id: 'notCherryPicked', title: 'Not Cherry-Picked Commits', style: 'dimmed' },
] as const;

export type HighlighterId = (typeof HIGHLIGHTERS)[number]['id'];

/**
 * Which commits `git cherry` says are already in the source branch (REQ-LOG-040).
 *
 * Measured on git 2.55: `git cherry <upstream> <head>` prints one line per commit, `+`
 * for a commit with no equivalent in the upstream and `-` for one already there. The
 * highlighter greys the `-` lines, which is what the acceptance asks for — "greys commits
 * already present there".
 *
 * The first probe of this was confounded and would have been read backwards: every commit
 * in the fixture was `--allow-empty`, so they all shared one patch-id and `git cherry`
 * called an unrelated commit equivalent. Commits with real content give the clean answer.
 */
export function cherryArgs(upstream: string, head: string): string[] {
  return ['cherry', '--end-of-options', upstream, head];
}

export function parseCherry(stdout: string): { alreadyThere: string[]; notYet: string[] } {
  const alreadyThere: string[] = [];
  const notYet: string[] = [];
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    const hash = trimmed.slice(2).trim();
    if (hash === '') continue;
    if (trimmed.startsWith('- ')) alreadyThere.push(hash);
    else if (trimmed.startsWith('+ ')) notYet.push(hash);
  }
  return { alreadyThere, notYet };
}

interface HighlightInput {
  readonly commit: { readonly hash: string; readonly authorEmail: string; readonly parents: readonly string[] };
  readonly myEmail: string;
  readonly currentBranchCommits: ReadonlySet<string>;
  readonly alreadyCherryPicked: ReadonlySet<string>;
}

export function highlightersFor(
  input: HighlightInput,
  enabled: readonly HighlighterId[],
): HighlighterId[] {
  const on = new Set(enabled);
  const applied: HighlighterId[] = [];
  if (on.has('myCommits') && input.myEmail !== '' &&
      input.commit.authorEmail.toLowerCase() === input.myEmail.toLowerCase()) {
    applied.push('myCommits');
  }
  if (on.has('mergeCommits') && input.commit.parents.length > 1) applied.push('mergeCommits');
  if (on.has('currentBranch') && input.currentBranchCommits.has(input.commit.hash)) {
    applied.push('currentBranch');
  }
  if (on.has('notCherryPicked') && input.alreadyCherryPicked.has(input.commit.hash)) {
    applied.push('notCherryPicked');
  }
  return applied;
}

// --- Navigation (REQ-LOG-080, REQ-LOG-081) ---------------------------------------------

/** The specification's verified strings, so the two tools say the same thing. */
export const GO_TO_PROMPT = 'Enter hash or branch/tag name:';
export const notAHash = (entry: string): Message =>
  message("'{0}' does not look like a commit hash", entry);
export const doesNotMatchFilters = (entry: string): Message =>
  message("{0} doesn't match the filters", entry);
export const VIEW_AND_RESET = 'View and reset filters';

/**
 * What a "go to" entry turned out to be.
 *
 * `filtered` is the case REQ-LOG-080 exists for: the target is real but the current
 * filters exclude it. Reporting "not found" there is a lie the user cannot debug — they
 * can see the branch in the picker — so it is a distinct outcome carrying the reset offer.
 */
type GoToResult =
  | { readonly kind: 'found'; readonly hash: string }
  | { readonly kind: 'filtered'; readonly hash: string; readonly message: Message; readonly action: string }
  | { readonly kind: 'notLoaded'; readonly hash: string }
  | { readonly kind: 'unknown'; readonly message: Message };

export function resolveGoTo(
  entry: string,
  resolved: string | null,
  loaded: { has(hash: string): boolean },
  reachableUnfiltered: boolean,
): GoToResult {
  const target = entry.trim();
  if (target === '') return { kind: 'unknown', message: notAHash(target) };
  if (resolved === null) return { kind: 'unknown', message: notAHash(target) };
  if (loaded.has(resolved)) return { kind: 'found', hash: resolved };
  if (reachableUnfiltered) {
    return {
      kind: 'filtered',
      hash: resolved,
      message: doesNotMatchFilters(target),
      action: VIEW_AND_RESET,
    };
  }
  // Real, and simply not paged in yet — the caller loads more rather than reporting a
  // failure the user would rightly disbelieve.
  return { kind: 'notLoaded', hash: resolved };
}

/**
 * REQ-LOG-081: move to the parent, or to the child.
 *
 * Git records parents, never children, so children are derived from the loaded page.
 * Where a commit has several children the requirement forbids an arbitrary pick — the
 * user is offered the choice, because guessing which branch they meant is exactly the
 * kind of quiet wrong answer that makes a tool untrustworthy.
 */
/** What `navigate` needs of the loaded commits; the Log's `LogModel` answers both. */
export interface CommitRelations {
  parentsOf(hash: string): readonly string[];
  childrenOf(hash: string): readonly string[];
}

type Navigation =
  | { readonly kind: 'move'; readonly hash: string }
  | { readonly kind: 'choose'; readonly hashes: readonly string[] }
  | { readonly kind: 'none' };

export function navigate(
  commits: CommitRelations,
  hash: string,
  direction: 'parent' | 'child',
): Navigation {
  const targets = direction === 'parent' ? commits.parentsOf(hash) : commits.childrenOf(hash);
  if (targets.length === 0) return { kind: 'none' };
  if (targets.length === 1) return { kind: 'move', hash: targets[0]! };
  return { kind: 'choose', hashes: targets };
}
