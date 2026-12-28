/**
 * The merge view's names and its *Resolve Automatically* rule (REQ-CNF-014,
 * REQ-CNF-040, REQ-CNF-042, REQ-CNF-043).
 *
 * Pure. The merge itself is `merge3.ts` and its decisions the page's editor state
 * (`webview/merge-state.ts`).
 */

import { message, type Message } from '../l10n/message';
import { visibleText } from '../l10n/shown';

function differsOnlyByWhitespace(chunk: { ours: readonly string[]; theirs: readonly string[] }): boolean {
  const strip = (lines: readonly string[]) =>
    lines.map((line) => line.replace(/\s+/g, '')).filter((line) => line !== '').join('\n');
  const ours = strip(chunk.ours);
  const theirs = strip(chunk.theirs);
  // Two empty sides are not "the same but for whitespace" in any useful sense; they are a
  // deletion on both sides, and resolving them silently would hide that.
  return ours !== '' && ours === theirs;
}

/**
 * REQ-CNF-014: what *Resolve Automatically* makes of one conflict's two sides — ours when they differ only in
 * whitespace — or `null` when it must stay a decision. Import conflicts are never unioned (REQ-CNF-015 withdrawn).
 * Narrow on purpose: no version of the text is preferred over another.
 */
export function autoResolution(ours: readonly string[], theirs: readonly string[]): { lines: string[]; order: ('ours' | 'theirs')[] } | null {
  return differsOnlyByWhitespace({ ours, theirs }) ? { lines: [...ours], order: ['ours'] } : null;
}

/**
 * Save and Stage on a text that still has conflict markers (typed, or carried in from a side)
 * asks first: staging them is how markers reach a commit.
 */
export const MARKERS_LEFT = 'The result still contains conflict markers.';
export const MARKERS_LEFT_PROMPT = 'Save the file and keep it in the conflicts list until they are resolved?';
export const SAVE_KEEP_CONFLICTED = 'Save and Keep Conflicted';
export const CONTINUE_MERGING = 'Continue';

/**
 * The question's detail: the stray marker lines named, the first five and the rest counted as one more
 * item of the list, so a long list does not read as the whole of it.
 */
export function strayMarkerDetail(lines: readonly number[], path: string): Message {
  const named = lines.slice(0, 5).map(String);
  const extra = lines.length - named.length;
  return message('{0,choice,1#Line|2#Lines} {1} of {2} {0,choice,1#starts|2#start} with a conflict marker.',
    lines.length, extra === 0 ? named : [...named.map((line) => message('{0}', line)), message('{0} more', extra)], path);
}

/** REQ-CNF-043's Cancel: the verified exit dialog. */
export const CANCEL_FILE_MERGE = 'Cancel File Merge';
export const EXIT_WITHOUT_APPLYING = 'Are you sure you want to exit without applying changes?';

/**
 * The panes' names. REQ-CNF-010's verified reference titles (*Your version*, *Changes from server*)
 * gave way to Yours / Theirs (DESIGN.md): *server* is wrong for a local branch.
 */
export const MERGE_PANES = {
  ours: 'Yours',
  base: 'Base version',
  theirs: 'Theirs',
  result: 'Result',
} as const;

export function mergeTitle(path: string): string {
  return `Merge ${visibleText(path)}`;
}

/** REQ-CNF-040: which column the incoming side takes; local takes the other. */
export type IncomingSide = 'left' | 'right';

/**
 * `gongjubao.merge.incomingSide`, read safely: anything but `left` is the default, `right`
 * (the current branch left, incoming right, as the merge view draws it).
 */
export function incomingSideOf(value: unknown): IncomingSide {
  return value === 'left' ? 'left' : 'right';
}

/**
 * What each side's take and deny controls say (REQ-CNF-042): the side by its role, Yours or
 * Theirs, wherever it sits (DESIGN.md); the position is in the arrow and its key.
 */
export function sideActions(side: 'ours' | 'theirs'): { take: string; deny: string; all: string; name: string } {
  const labels = SIDE_LABELS[side];
  return { take: labels.accept, deny: labels.deny, all: labels.all, name: labels.name };
}

/** Git's side in a column: incoming is `theirs`, local is `ours` (REQ-CNF-040). */
export function sideAt(position: 'left' | 'right', incoming: IncomingSide): 'ours' | 'theirs' {
  return (position === 'left') === (incoming === 'left') ? 'theirs' : 'ours';
}

/** Whole strings, never assembled from pieces (REQ-A11Y-020). */
const SIDE_LABELS = {
  ours: { name: 'Yours', accept: 'Accept Yours', deny: 'Deny Yours', all: 'Accept All Yours' },
  theirs: { name: 'Theirs', accept: 'Accept Theirs', deny: 'Deny Theirs', all: 'Accept All Theirs' },
} as const;
