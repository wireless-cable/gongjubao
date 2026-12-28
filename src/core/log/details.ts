/**
 * The commit details pane (REQ-LOG-050, REQ-LOG-051, REQ-LOG-052, REQ-LOG-053).
 */

import { readRecords } from '../git/delimited';

/** The details record's values, in order. `body` is `%B`; `code`, `signer` and `key` are `%G?`, `%GS` and `%GK`. */
const DETAILS_FIELDS = [
  'hash', 'abbreviated', 'author', 'authorEmail', 'authorDate', 'committer', 'committerEmail', 'commitDate',
  'code', 'signer', 'key', 'body',
] as const;

/** One commit's details, in `RecordSplitter`'s form: a separator in a name cannot move the signature values. */
const DETAILS_FORMAT = '%x00%H%x00%h%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%G?%x00%GS%x00%GK%x00%B';

export function detailsArgs(hash: string): string[] {
  return ['show', '--no-patch', `--format=${DETAILS_FORMAT}`, '--end-of-options', hash];
}

/** What `detailsArgs` printed, or null when it is not one commit's record. */
export function parseDetails(stdout: string): Record<(typeof DETAILS_FIELDS)[number], string> | null {
  const [record] = readRecords(stdout, DETAILS_FIELDS.length, false);
  if (record === undefined) return null;
  return Object.fromEntries(DETAILS_FIELDS.map((name, index) => [name, record.head[index]])) as Record<(typeof DETAILS_FIELDS)[number], string>;
}

/**
 * Signature state, from `%G?` (REQ-LOG-050).
 *
 * Measured on git 2.55: an unsigned commit gives `N` with `%GS` and `%GK` both empty; a
 * good signature gives `G` with the signer and key filled in. The requirement is explicit
 * that an unsigned commit "shows nothing rather than a false negative" — so `N` maps to
 * `none` and the pane renders no row at all, rather than "unverified", which reads as a
 * failed check on a commit nobody ever tried to sign.
 *
 * The other codes are git's documented set. `E` is the one worth keeping distinct: it
 * means the signature could not be checked, usually a missing public key, and calling
 * that "bad" would accuse the committer of something the evidence does not support.
 */
export const SIGNATURE_STATES = {
  G: { state: 'good', label: 'Good signature' },
  U: { state: 'good-untrusted', label: 'Good signature, untrusted key' },
  X: { state: 'expired-signature', label: 'Good signature, expired' },
  Y: { state: 'expired-key', label: 'Good signature, key expired' },
  R: { state: 'revoked-key', label: 'Good signature, key revoked' },
  B: { state: 'bad', label: 'BAD signature' },
  E: { state: 'unknown', label: 'Signature could not be checked' },
  N: { state: 'none', label: '' },
} as const;

type SignatureState = (typeof SIGNATURE_STATES)[keyof typeof SIGNATURE_STATES]['state'];

interface Signature {
  readonly state: SignatureState;
  readonly label: string;
  readonly signer: string;
  readonly key: string;
}

export function parseSignature(code: string, signer: string, key: string): Signature | null {
  const known = SIGNATURE_STATES[code.trim() as keyof typeof SIGNATURE_STATES];
  // An unsigned commit, and an unrecognised code from a future git, both render nothing.
  // Inventing a state for a code we do not know would be a claim we cannot support.
  if (!known || known.state === 'none') return null;
  return { state: known.state, label: known.label, signer: signer.trim(), key: key.trim() };
}

/**
 * REQ-LOG-107: what Copy Signature puts on the clipboard, the
 * signer and the key on one line (`Robert Meier <…> key ABCD1234…`). It copied the pane's own
 * phrase and the signer, and never the key. An empty part is left out.
 */
export function signatureCopy(signature: { readonly signer: string; readonly key: string }): string {
  return [signature.signer, signature.key && `key ${signature.key}`].filter(Boolean).join(' ');
}

/**
 * REQ-LOG-051: which branches and tags contain a commit, computed on demand.
 *
 * `--contains` walks history from every ref, so it is far too expensive to run per row —
 * the requirement says on demand, and means it. `for-each-ref` rather than `git branch --all`:
 * the pane names tags too, and `git branch` lists none. Measured on git
 * 2.55, this prints full refnames for all three namespaces.
 *
 * `--contains=<hash>` is one token. `git branch --contains` takes the *next* token as its
 * commit, and an earlier form with the format after it failed with "malformed object name
 * --format=%(refname)" (exit 129); one token leaves nothing to come between them.
 */
export function containedRefsArgs(hash: string): string[] {
  return ['for-each-ref', '--format=%(refname)', `--contains=${hash}`, 'refs/heads', 'refs/remotes', 'refs/tags'];
}

export function parseContainedRefs(stdout: string): string[] {
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    // A detached HEAD is listed as `(HEAD detached at …)`, which is a state, not a ref, and
    // `refs/remotes/origin/HEAD` is a pointer to a branch already listed.
    .filter((line) => line.startsWith('refs/') && !line.endsWith('/HEAD'))
    .map((line) => line.replace(/^refs\/(heads|remotes|tags)\//, ''));
}

/** REQ-LOG-051: collapse past six behind a "Show All". */
export const CONTAINED_LIMIT = 6;

export function collapseContained(
  refs: readonly string[],
  expanded: boolean,
): { shown: readonly string[]; hidden: number } {
  if (expanded || refs.length <= CONTAINED_LIMIT) return { shown: [...refs], hidden: 0 };
  return { shown: refs.slice(0, CONTAINED_LIMIT), hidden: refs.length - CONTAINED_LIMIT };
}

/** One linkified span of a commit message (REQ-LOG-052). */
interface MessageLink {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly kind: 'commit' | 'issue';
  /** For an issue, the resolved URL. For a commit, the hash to navigate to. */
  readonly target: string;
}

/**
 * A hash mentioned in a message.
 *
 * Seven to forty hex characters, which is git's own abbreviation range. Bounded at both
 * ends so a longer hex-looking word is not half-matched — and case-insensitively,
 * because `git log` abbreviations are lowercase but people paste both.
 */
const HASH = /\b[0-9a-f]{7,64}\b/gi;

/**
 * Find the links in a commit message.
 *
 * Ranges rather than rendered HTML: this module has no idea whether it is feeding a
 * webview, a hover or a terminal, and returning markup would decide that for the caller —
 * and would be the obvious place for an injection bug to enter.
 *
 * Issue matches win over hash matches where they overlap. An issue key like `ABC-1234`
 * cannot be a hash, but a bare numeric id inside a pattern could sit next to one, and the
 * configured pattern is the more specific statement of intent.
 */
/** How much of a commit message the issue pattern is matched against (webharden). */
const ISSUE_SCAN_LIMIT = 4096;

export function linkifyMessage(
  message: string,
  options: {
    issuePattern?: string;
    issueUrl?: string;
    /** The matcher (`issueMatches` in log/issue-match.ts): injected so this module stays loadable in a webview. */
    match?: (pattern: string, text: string) => { matches: ReadonlyArray<readonly [number, string, string | null]>; timedOut: boolean };
    onTimeout?: () => void;
  } = {},
): MessageLink[] {
  const links: MessageLink[] = [];

  // The setting's value is whatever the settings file holds: an array would stringify to a pattern.
  if (typeof options.issuePattern === 'string' && options.issuePattern && typeof options.issueUrl === 'string' && options.issueUrl && options.match) {
    // webharden: only the head of a message is searched; webfollow: under a hard time limit, so a
    // catastrophic pattern costs at most ISSUE_TIME_LIMIT_MS and gives no links. A pattern that
    // does not compile disables issue links rather than breaking the pane.
    const found = options.match(options.issuePattern, message.slice(0, ISSUE_SCAN_LIMIT));
    if (found.timedOut) options.onTimeout?.();
    for (const [index, text, group] of found.matches) {
      links.push({
        start: index,
        end: index + text.length,
        text,
        kind: 'issue',
        target: options.issueUrl.replaceAll('{id}', group ?? text),
      });
    }
  }

  // Only an issue link can overlap a hash: two matches of one pattern never do.
  const issues = [...links];
  for (const match of message.matchAll(HASH)) {
    if (match.index === undefined) continue;
    const start = match.index;
    const end = start + match[0].length;
    if (issues.some((link) => start < link.end && end > link.start)) continue;
    links.push({ start, end, text: match[0], kind: 'commit', target: match[0].toLowerCase() });
  }

  return links.sort((a, b) => a.start - b.start);
}

/**
 * What the details pane does with a selection (REQ-LOG-053).
 *
 * The reference implementation enables Compare Versions on exactly two. The requirement adds what more than
 * two must do — a summary count and the union of changed files — and, explicitly, that
 * Compare Versions must **not** be offered there. Comparing three revisions is not a
 * thing git can do, and an enabled action that cannot work is worse than an absent one.
 */
type SelectionMode =
  | { readonly kind: 'none' }
  | { readonly kind: 'single'; readonly hash: string }
  | { readonly kind: 'compare'; readonly left: string; readonly right: string }
  | { readonly kind: 'many'; readonly count: number; readonly hashes: readonly string[] };

export function selectionMode(selected: readonly string[]): SelectionMode {
  const hashes = [...new Set(selected.filter(Boolean))];
  if (hashes.length === 0) return { kind: 'none' };
  if (hashes.length === 1) return { kind: 'single', hash: hashes[0]! };
  if (hashes.length === 2) return { kind: 'compare', left: hashes[1]!, right: hashes[0]! };
  return { kind: 'many', count: hashes.length, hashes };
}

/**
 * Which of two selected commits is the *before* side (REQ-LOG-117).
 *
 * `selectionMode` reads its list back to front — `left` is `hashes[1]`, `right` is
 * `hashes[0]` — so the pair's direction follows the order the user happened to click in.
 * That is the wrong way round for a person: they click the older commit, then the newer, and
 * mean "what changed from this one to that one".
 *
 * So the direction comes from the **log** instead. `order` is the hashes as the log shows
 * them, newest first, so the commit with the larger index is the older one and becomes
 * `left`. Click order stops mattering, which is what makes the answer the same whichever way
 * the two were picked.
 *
 * A hash the log is not showing has no position to compare, so the mode's own direction
 * stands — that is the honest fallback rather than guessing at an order.
 */
export function comparePair(
  mode: SelectionMode,
  order: { indexOf(hash: string): number },
): { left: string; right: string } | null {
  if (mode.kind !== 'compare') return null;
  const at = (hash: string): number => order.indexOf(hash);
  const [left, right] = [at(mode.left), at(mode.right)];
  if (left < 0 || right < 0) return { left: mode.left, right: mode.right };
  return left > right
    ? { left: mode.left, right: mode.right }
    : { left: mode.right, right: mode.left };
}

/**
 * What a signature is worth showing as, in a row (REQ-LOG-115).
 *
 * **`%G?` reports six outcomes and this keeps them apart**, which is the whole reason it is a
 * function rather than a boolean. Collapsing them into signed-or-not would render a **bad**
 * signature as merely unsigned — the one case where saying nothing is dangerous, because an
 * unsigned commit is the ordinary state of nearly every commit everywhere and a bad one is a
 * claim that failed.
 *
 * Measured on git 2.55, and `parseSignature` above already reads the first five: `G` good,
 * `B` bad, `U` good with unknown validity, `E` could not be checked, `N` unsigned. `X`, `Y`
 * and `R` — good signature with an expired signature, an expired key, and a revoked key — it
 * does not, and returns `null` for them, which is exactly the "renders as unsigned" failure
 * this requirement forbids. They are handled here.
 */
export type SignatureBadge = 'signed' | 'untrusted' | 'invalid' | 'unknown';

export function signatureBadge(code: string): SignatureBadge | null {
  switch (code) {
    case 'G': return 'signed';
    // Good, but the key is not one this machine trusts. A lock would overstate it; nothing
    // would understate it.
    case 'U': return 'untrusted';
    // A signature that *failed*, in four different ways. None of them is "unsigned".
    case 'B': case 'X': case 'Y': case 'R': return 'invalid';
    // Usually a missing public key. Calling that bad accuses the committer of something the
    // evidence does not support — the rule `parseSignature` already applies.
    case 'E': return 'unknown';
    // `N`, and anything a future git adds. Unsigned is the ordinary case and gets no mark.
    default: return null;
  }
}
