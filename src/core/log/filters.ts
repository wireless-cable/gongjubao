/**
 * Log filters (REQ-LOG-030, REQ-LOG-031, REQ-LOG-032, REQ-LOG-036).
 *
 * Five dimensions, combining conjunctively, each shown as a removable chip using
 * The verified phrasing — which the specification records verbatim, so the strings here
 * are transcribed rather than invented.
 */

import { message, type Message } from '../l10n/message';
import { readRecords } from '../git/delimited';
import { STASH_REF } from './refs';

export interface LogFilters {
  /** Refs whose history to show. Empty means every ref. */
  readonly branches: readonly string[];
  /** Refs whose history to exclude (REQ-LOG-034). */
  readonly excluded: readonly string[];
  readonly users: readonly string[];
  readonly since: string | null;
  readonly until: string | null;
  readonly paths: readonly string[];
  readonly text: string;
  readonly regex: boolean;
  readonly matchCase: boolean;
  /**
   * Signature states to show, empty meaning all (REQ-LOG-118).
   *
   * **The one dimension git cannot answer.** Every other filter here becomes an argument —
   * `--author`, `--since`, `--grep` — and `git log` has no signature predicate at all:
   * `--show-signature` is output, `%G?` is a format, and neither filters. Checked against git
   * 2.55 rather than assumed. So this one is applied to the commits a page returned, which is
   * why it lives beside the others in the model and nowhere near `filterArgs`.
   */
  readonly signatures: readonly SignatureFilter[];
}

/**
 * Verified, or not (REQ-LOG-118, REQ-LOG-115).
 *
 * `%G?` answers six ways and REQ-LOG-115 keeps them apart on the row, because collapsing a
 * **bad** signature into "unsigned" renders a claim that failed as the ordinary state of
 * nearly every commit. A *filter* is a coarser question — "verified-non-verified" — so only
 * `G`, a good signature, is verified here, and the row's own
 * badge still says which of the other five a commit is.
 */
export type SignatureFilter = 'verified' | 'unverified';

/**
 * `badge` is REQ-LOG-115's four-way reading of `%G?`, which is what a parsed row carries.
 *
 * **Only `signed` counts as verified**, and `untrusted` deliberately does not: that is a good
 * signature made with a key this machine has no reason to trust, and calling it verified would
 * claim something nobody checked. It is the same line a host draws — GitHub shows such a
 * commit as unverified — which matters because host-side verification is the sequel to this.
 */
export function matchesSignature(
  badge: 'signed' | 'untrusted' | 'invalid' | 'unknown' | null,
  wanted: readonly SignatureFilter[],
): boolean {
  if (wanted.length === 0) return true;
  return wanted.includes(badge === 'signed' ? 'verified' : 'unverified');
}

export const NO_FILTERS: LogFilters = {
  branches: [], excluded: [], users: [], since: null, until: null,
  paths: [], text: '', regex: false, matchCase: false, signatures: [],
};

export function hasAnyFilter(filters: LogFilters): boolean {
  return (
    filters.branches.length > 0 || filters.excluded.length > 0 || filters.users.length > 0 ||
    filters.since !== null || filters.until !== null || filters.paths.length > 0 ||
    filters.text.trim() !== '' || filters.signatures.length > 0
  );
}

/** One removable chip. */
interface FilterChip {
  readonly dimension: 'branch' | 'user' | 'date' | 'path' | 'text' | 'signature';
  readonly label: Message;
}

/**
 * The chips for a filter set (REQ-LOG-030).
 *
 * The phrasing is verified and recorded in the specification: `on {0}`,
 * `by {0}`, `made between {0} and {1}` / `made since {0}` / `made until {0}`, `for {0}`,
 * `containing {0}`. Kept because a user moving between the two tools should read the same
 * sentence, and because inventing a third phrasing helps nobody.
 */
export function filterChips(filters: LogFilters): FilterChip[] {
  const chips: FilterChip[] = [];
  // The refs, users and paths go in as **lists**, which is what the specification's `on {0}` always
  // was: joined with `, ` here they would reach a translator as one opaque string, and
  // `, ` is not the separator every language uses.
  // Short names, as the Branches view shows them; the filter keeps the full refs.
  // ponytail: a local branch named like a remote one (`origin/x`) reads the same as it; say which if that ever bites.
  const short = (ref: string): string => ref.replace(/^refs\/(heads|remotes|tags)\//, '');
  const branches = [...filters.branches.map(short), ...filters.excluded.map((ref) => `-${short(ref)}`)];
  if (branches.length > 0) chips.push({ dimension: 'branch', label: message('on {0}', branches) });
  if (filters.users.length > 0) chips.push({ dimension: 'user', label: message('by {0}', filters.users) });

  if (filters.since && filters.until) {
    chips.push({ dimension: 'date', label: message('made between {0} and {1}', filters.since, filters.until) });
  } else if (filters.since) {
    chips.push({ dimension: 'date', label: message('made since {0}', filters.since) });
  } else if (filters.until) {
    chips.push({ dimension: 'date', label: message('made until {0}', filters.until) });
  }

  if (filters.paths.length > 0) chips.push({ dimension: 'path', label: message('for {0}', filters.paths) });
  if (filters.text.trim() !== '') chips.push({ dimension: 'text', label: message('containing {0}', filters.text) });
  if (filters.signatures.length > 0) {
    chips.push({
      dimension: 'signature',
      label: filters.signatures.length === 1 && filters.signatures[0] === 'verified'
        ? message('signed and verified')
        : filters.signatures.length === 1
          ? message('not verified')
          : message('signed or not'),
    });
  }
  return chips;
}

/**
 * REQ-TW-033: each Log filter type's colour, a contributed theme colour (`package.json`), so a chip says
 * its type by colour as well as by its words (*on*, *by*, *made*, *for*, *containing*).
 */
export const FILTER_COLOURS: Readonly<Record<FilterChip['dimension'], string>> = {
  branch: 'gongjubao.logFilterBranch',
  user: 'gongjubao.logFilterUser',
  date: 'gongjubao.logFilterDate',
  path: 'gongjubao.logFilterPath',
  text: 'gongjubao.logFilterText',
  signature: 'gongjubao.logFilterSignature',
};

/** REQ-TW-033: a filtered view's header tint, and the Log's when it is filtered in more than one way. */
export const FILTERED_COLOUR = 'gongjubao.filteredView';

/** REQ-TW-033: the Log header's tint: the one filter type's colour, the filtered colour for several, null unfiltered. */
export function filterTint(chips: readonly Pick<FilterChip, 'dimension'>[]): string | null {
  const types = new Set(chips.map((chip) => chip.dimension));
  if (types.size === 0) return null;
  return types.size === 1 ? FILTER_COLOURS[[...types][0]!] : FILTERED_COLOUR;
}

/** Remove one dimension, for a chip's close button. */
export function withoutDimension(filters: LogFilters, dimension: FilterChip['dimension']): LogFilters {
  switch (dimension) {
    case 'branch': return { ...filters, branches: [], excluded: [] };
    case 'user': return { ...filters, users: [] };
    case 'date': return { ...filters, since: null, until: null };
    case 'path': return { ...filters, paths: [] };
    case 'text': return { ...filters, text: '' };
    case 'signature': return { ...filters, signatures: [] };
  }
}

/**
 * REQ-LOG-138: whether `after` lists every commit `before` listed, because every condition of `after`
 * was already a condition of `before`: a bound or the text removed, an excluded ref taken out, or a union widened
 * (`git log --author=a --author=b` lists both authors' commits, measured; refs, paths and signature states are unions
 * too). Taking a value out of a union narrows it, and is not a removal.
 */
export function onlyClears(before: LogFilters, after: LogFilters): boolean {
  // A union: none (no condition), or every value it had.
  const union = (was: readonly string[], now: readonly string[]): boolean =>
    now.length === 0 || (was.length > 0 && was.every((value) => now.includes(value)));
  const bound = (was: string | null, now: string | null): boolean => now === null || now === was;
  return union(before.branches, after.branches)
    && after.excluded.every((ref) => before.excluded.includes(ref))
    && union(before.users, after.users)
    && bound(before.since, after.since) && bound(before.until, after.until)
    && union(before.paths, after.paths)
    && (after.text.trim() === ''
      || (after.text === before.text && after.regex === before.regex && after.matchCase === before.matchCase))
    && union(before.signatures, after.signatures);
}

/**
 * Validate the text filter (REQ-LOG-031).
 *
 * The requirement is precise: an invalid regex "MUST show an inline validation message and
 * MUST NOT clear results". So the pattern is compiled *here*, before any command runs —
 * because git does not fail politely. Measured on 2.55:
 *
 *   $ git log --grep='['
 *   fatal: command line, '[': Invalid regular expression
 *
 * A non-zero exit with no output is indistinguishable from "nothing matched", which is
 * exactly the "clear the results" failure the requirement forbids.
 *
 * JavaScript's regex engine is not git's (`gitPattern`), so this
 * catches the common mistakes rather than every difference. That is stated rather than
 * implied: it is a validation, not a compiler.
 */
export function textFilterError(text: string, regex: boolean): string | null {
  if (!regex || text === '') return null;
  try {
    new RegExp(text);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Invalid regular expression';
  }
}

/** How git reads a `--grep`: `--perl-regexp`, which git has only when it was built with it, or `--extended-regexp`. */
export type GrepSyntax = 'perl' | 'extended';

/**
 * The patterns that each syntax reads as JavaScript does, piece by piece. Left out is what git takes for something else
 * and does not refuse: `\h` or `\Q`, `[[:alpha:]]`, an empty `[]`, `{,3}`, `\1` (a group that matched nothing is empty text
 * in JavaScript, and no match in git), and in the extended syntax a lazy `+?`, a `(?…)`, `\b` and a `\` in brackets. git reads
 * bytes, because it runs with `LC_ALL=C`: a letter outside of ASCII is not one character for it in brackets or before a `+`, and
 * `\xe9` is one byte.
 */
const LETTER = String.raw`[\x80-\uffff](?![?*+{])`;
const TIMES = String.raw`\{\d+(?:,\d*)?\}`;
const READ_ALIKE: Record<GrepSyntax, RegExp> = {
  perl: new RegExp(String.raw`^(?:[^\\[{\x80-\uffff]|${LETTER}|\\(?:[bBdDsSwWtnrf_]|[!-/:-@[-^{-~ ]|x[0-7][0-9A-Fa-f])|${TIMES}|\{(?![\d, ])`
    + String.raw`|\[(?!\^?\])\^?(?:[^\\\][\x80-\uffff]|\\(?:[bdDsSwWtnrf_]|[!-/:-@[-^{-~ ]|x[0-7][0-9A-Fa-f])|\[(?![:.=]))+\])*$`),
  extended: new RegExp(String.raw`^(?:[^\\[{(?*+\x80-\uffff]|${LETTER}|\((?!\?)|[?*+](?![?*+])|\\(?:[dDsSwW]|[!-&(-/:;=?@[-^{-~])|${TIMES}(?!\?)`
    + String.raw`|\[(?!\^?\])\^?[^\\\][\x80-\uffff]+\])*$`),
};
const CLASSES: Record<string, string> = {
  d: '[0-9]', D: '[^0-9]', w: '[A-Za-z0-9_]', W: '[^A-Za-z0-9_]', s: '[[:space:]]', S: '[^[:space:]]',
};

/** The pattern of the text filter as `syntax` spells it, or null when git would read another pattern in it. */
export function gitPattern(text: string, syntax: GrepSyntax): string | null {
  if (!READ_ALIKE[syntax].test(text)) return null;
  return syntax === 'perl' ? text : text.replace(/\\(.)/g, (written, char: string) => CLASSES[char] ?? written);
}

const grepArgs = (text: string, syntax: GrepSyntax): string[] => [
  `--${syntax}-regexp`, `--grep=${gitPattern(text, syntax) ?? text}`,
];

/** Asks git, without a walk, whether it has `syntax` and can read the pattern: it fails when not. */
export const grepProbeArgs = (text: string, syntax: GrepSyntax): string[] => ['log', '--max-count=0', ...grepArgs(text, syntax), '--all'];

/** Whether the probe failed for the pattern or the syntax itself, and not because git could not run or read the repository. */
export const patternRefused = (stderr: string): boolean => /^fatal: (?:command line, |cannot use Perl-compatible regexes)/m.test(stderr);

/** Why a regex filter shows nothing when only git can answer it and `gitPattern` has no form for it. */
export const notReadByGit = (): Message => message('git cannot read this regular expression as it is written here. Change the filter, or turn Regex off.');

/**
 * REQ-LOG-136: VS Code's agent host (1.133 and later) keeps a checkpoint of every chat turn as
 * `refs/agents/<session>/checkpoints/turn/<n>`, or `refs/agents/chats/<key>/checkpoints/turn/<n>` for a peer chat:
 * `git commit-tree` commits, from a parentless *baseline checkpoint* through a *turn N start* and a *turn N* commit per
 * turn, that no branch reaches (`agentHostCheckpointService.ts` and `agentHostGitService.ts` in microsoft/vscode). The
 * chat extension before it wrote `refs/sessions/<id>/checkpoints/turn/<n>`, which the agent host adopts and deletes;
 * those are hidden too. `--all` walks them all. `--exclude=` before `--all` drops them as tips only,
 * so a commit a shown ref also reaches stays. Measured on git 2.56: the `*` crosses `/` (`chats/…` and
 * `refs/sessions/a/b/checkpoints/…` go too), `refs/agents/` without a glob excluded nothing, and
 * `refs/sessions/*\/checkpoints/*` leaves `refs/sessions/x`, `refs/sessions/abc/other` and `refs/sessions/checkpoints`.
 */
export const HIDDEN_REFS = ['refs/agents/*', 'refs/sessions/*/checkpoints/*'] as const;

/**
 * A Pull All Repositories run holds each repository's uncommitted changes, a `git stash create` snapshot,
 * by `refs/gongjubao/run/<ms>-<n>` while it runs or stays stopped. The snapshot is no history of the user's, so it is
 * never a tip of the Log, whatever `log.showAgentCheckpoints` says.
 *
 * Nor is `refs/stash` (REQ-LOG-141): the Stashes tab lists the stashes. Without it git does not reach the entry's own
 * commits either, "index on …" and "untracked files on …". A commit that another ref reaches stays.
 */
export const NEVER_WALKED_REFS = ['refs/gongjubao/run/*', STASH_REF] as const;

/** REQ-LOG-136: what goes before `--all` so that the agent checkpoint refs, and always the run refs and the stash, are no tips. */
export function hiddenRefArgs(showAgentCheckpoints: boolean): string[] {
  return [...NEVER_WALKED_REFS, ...(showAgentCheckpoints ? [] : HIDDEN_REFS)].map((glob) => `--exclude=${glob}`);
}

/** A glob as git's `--exclude` reads it: `*` is any run of characters, `/` included. */
const patternOf = (glob: string) => new RegExp(`^${glob.split('*').map((part) => part.replace(/[.^$+?()[\]{}|\\]/g, '\\$&')).join('.*')}$`);
const HIDDEN_PATTERNS = HIDDEN_REFS.map(patternOf);
const NEVER_WALKED_PATTERNS = NEVER_WALKED_REFS.map(patternOf);

/** REQ-LOG-136: whether `hiddenRefArgs` leaves this ref out of the walk; the commit index's tips and the Log's use it. */
export function isHiddenRef(refName: string, showAgentCheckpoints = false): boolean {
  return NEVER_WALKED_PATTERNS.some((pattern) => pattern.test(refName))
    || (!showAgentCheckpoints && HIDDEN_PATTERNS.some((pattern) => pattern.test(refName)));
}

/**
 * Build the `git log` arguments for a filter set (REQ-LOG-030).
 *
 * Conjunctive by construction: git ANDs `--grep`, `--author` and the date bounds, and
 * intersects them with the revision range and the pathspec. Measured — `--grep=fix -i
 * --author=alice` returned only commits satisfying both.
 *
 * **Exclusion uses the `^ref` sigil, not `--not`.** Measured: with `--end-of-options`
 * before the refs, `git log --end-of-options main --not feature` fails with
 * "option '--not' must come before non-option arguments". `^ref` is positional and works
 * wherever the refs do.
 */
export function filterArgs(filters: LogFilters, showAgentCheckpoints = false, syntax: GrepSyntax = 'extended'): string[] {
  const args: string[] = [];

  const text = filters.text.trim() !== '';
  const regex = text && filters.regex;
  // An author is text, not a pattern, and git reads both in one way: with a regex its special characters are escaped.
  for (const user of filters.users) args.push(`--author=${regex ? user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : user}`);
  if (filters.since) args.push(`--since=${filters.since}`);
  if (filters.until) args.push(`--until=${filters.until}`);

  if (regex) args.push(...grepArgs(filters.text, syntax));
  else if (text) args.push(`--grep=${filters.text}`);
  if (text || filters.users.length > 0) {
    // Match Case *on* is git's default; off adds `-i`. Regex off is `--fixed-strings`,
    // which is what makes a search for `[bracket]` find the literal text — measured.
    // An author without a text matches in either case, as in the index.
    if (!text || !filters.matchCase) args.push('-i');
    if (!regex) args.push('--fixed-strings');
  }

  // `--all` goes **before** `--end-of-options`, and that is not cosmetic. Measured on
  // git 2.55:
  //
  //   $ git log --end-of-options --all
  //   fatal: option '--all' must come before non-option arguments
  //
  // Everything after the terminator is a revision, so `--all` there is read as a ref by
  // that name, and the *unfiltered* graph — the default view — would fail to load.
  // `UT-LOG-100` runs git with the argument list, so it fails on that ordering.
  const everyRef = filters.branches.length === 0;
  if (everyRef) args.push(...hiddenRefArgs(showAgentCheckpoints), '--all');

  args.push('--end-of-options');

  // Several refs are a union: `git log main feature` lists commits reachable from either
  // (REQ-LOG-033's acceptance), measured. `^ref` excludes, and is positional, so unlike
  // `--not` it is legal after the terminator.
  if (!everyRef) args.push(...filters.branches);
  for (const ref of filters.excluded) args.push(`^${ref}`);

  if (filters.paths.length > 0) args.push('--', ...filters.paths);
  return args;
}

export const RESET_FILTERS_ACTION = 'Reset filters';

/**
 * REQ-LOG-036: a restored filter must be visible.
 *
 * The requirement's reason is the whole point: a filter restored silently makes an empty
 * log look like an empty repository, and the user goes looking for a bug in their clone.
 */
export function restoredNotice(filters: LogFilters): Message | null {
  const chips = filterChips(filters);
  if (chips.length === 0) return null;
  // A list of messages: each chip is translated, then joined the way the reader's language
  // joins a list; a spliced-in `; ` is neither.
  return message('Filters restored from your last session: {0}',
    chips.map((chip) => chip.label));
}

/**
 * The authors to offer, from a sample of the history (REQ-LOG-118).
 *
 * **A sample, and the picker says so.** `git shortlog -sne` is the exact answer and walks the
 * whole history to give it; on the 250 000-commit reference repository a bounded
 * `git log --format=<name and email> --max-count=10000` is **57 ms**, against 262 ms at 50 000 and
 * 16 ms at 2 000. Ten thousand is the knee: wide enough that anyone active appears, cheap
 * enough to open a picker with.
 *
 * Deduplicated by **email**, because one person committing as `J. Smith` and `Jane Smith` is
 * one person to filter by, and `--author` matches either spelling against the same address.
 * The name kept is the first seen, which is the most recent — people change their spelling
 * forwards.
 *
 * Sorted by name, `localeCompare`, because users look names up alphabetically and because
 * a picker ordered by commit count buries anyone who has not committed this week.
 */
interface LogAuthor {
  readonly name: string;
  readonly email: string;
}

export function authorSampleArgs(count: number): string[] {
  return ['log', '-z', `--max-count=${count}`, '--format=%x00%H%x00%aN%x00%aE'];
}

/** `authorSampleArgs`' output, read by position (`RecordSplitter`): a name cannot move into the email. */
export function authorsFrom(stdout: string): LogAuthor[] {
  const byEmail = new Map<string, LogAuthor>();
  for (const { head } of readRecords(stdout, 3, false)) {
    const name = head[1]!.trim();
    const email = head[2]!.trim();
    if (email === '' || byEmail.has(email)) continue;
    byEmail.set(email, { name: name === '' ? email : name, email });
  }
  return [...byEmail.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * A date bound as the user typed it, or `null` (REQ-LOG-118).
 *
 * **There is no date-time picker in the VS Code API**, so a range is two input boxes — and
 * rather than impose a format on them, what git accepts is accepted: `2026-01-31`,
 * `2 weeks ago`, `yesterday`, `last month`. Anything else git rejects when the page is asked
 * for, which is a better answer than this file inventing a grammar and disagreeing with it.
 *
 * Trimmed, because a trailing space in `--since=2 weeks ago ` is git's problem otherwise, and
 * emptied to `null` so a cleared box removes the bound rather than filtering on nothing.
 */
export function dateBound(typed: string | undefined): string | null {
  const trimmed = (typed ?? '').trim();
  return trimmed === '' ? null : trimmed;
}
