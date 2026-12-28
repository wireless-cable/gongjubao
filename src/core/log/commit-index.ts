/**
 * The commit index (REQ-LOG-101, REQ-LOG-102, REQ-LOG-103).
 *
 * An on-disk record of every commit's message, author and touched paths, so that text and
 * path filters answer without walking history each time. The domain half is here: the
 * record format, the parser, the query and the rules about when the index may be used.
 * Reading and writing the file is the adapter's, because this layer has no I/O.
 *
 * **REQ-LOG-102 is the constraint everything here bends to: a stale or absent index must
 * degrade speed, never accuracy.** That is not a slogan — it decided the record format.
 * The specification describes indexing "commit subject, author and touched paths", and a
 * subject-only index would have been smaller. But `git log --grep` searches the **whole
 * message**, measured: a commit whose subject is `subject here` and whose body mentions
 * `FINDME` is returned by `--grep=FINDME`. A subject-only index would silently miss it, so
 * the indexed and unindexed paths would disagree — precisely what REQ-LOG-102 forbids. The
 * index stores the full message, and its answers are identical to git's.
 */

import { readable, RecordSplitter, type GitRecord } from '../git/delimited';
import { message, type Message } from '../l10n/message';

/** One indexed commit. */
export interface IndexRecord {
  readonly hash: string;
  readonly author: string;
  readonly authorEmail: string;
  readonly message: string;
  readonly paths: readonly string[];
}

/**
 * What `git log` is asked for, in `RecordSplitter`'s form.
 *
 * A merge commit lists **no** paths at all under `--name-only`, which matches what
 * `git log --name-only` shows a user, and is therefore the right thing for a path filter to
 * reproduce.
 */
const INDEX_FORMAT = '%x00%H%x00%an%x00%ae%x00%B';
const INDEX_VALUES = 4;

const indexRecord = ({ head, names }: GitRecord): IndexRecord => ({
  hash: head[0]!,
  author: head[1]!,
  authorEmail: head[2]!,
  message: head[3]!.trimEnd(),
  paths: names,
});

/**
 * The whole walk as one process, the tips on stdin instead of `--all`, so the set walked is
 * exactly the set the header records. `--skip` resumes after the records already on disk:
 * the same tips, flags and objects give the same order, which the resumed-equals-uninterrupted
 * test holds to. git still walks the skipped commits; only their output is saved.
 */
export function streamIndexArgs(skip = 0): string[] {
  return [
    'log', `--format=${INDEX_FORMAT}`, '--name-only', '-z', '--no-renames',
    ...(skip > 0 ? [`--skip=${skip}`] : []),
    '--stdin', '--end-of-options',
  ];
}

/**
 * Only what a moved ref brought, `log <new tips> ^<indexed tips>`. `--ignore-missing`: an
 * indexed tip git no longer has is skipped rather than failing the walk.
 */
export function extendIndexArgs(): string[] {
  return ['log', `--format=${INDEX_FORMAT}`, '--name-only', '-z', '--no-renames', '--ignore-missing', '--stdin', '--end-of-options'];
}

/** `extendIndexArgs`'s stdin: the current tips, and every indexed tip negated. */
export function extendIndexStdin(tips: readonly string[], indexed: readonly string[]): string {
  return `${[...tips, ...indexed.map((tip) => `^${tip}`)].join('\n')}\n`;
}

/**
 * The stdin of `rev-list --count --stdin` that counts the indexed commits no current tip reaches: the indexed tips
 * that are gone, minus the current ones. Null when no indexed tip is gone (a ref only moved forward or was added).
 * A count above 0, or a tip git no longer has (git fails), means indexed commits were dropped: rebuild.
 */
export function droppedTipsStdin(indexed: readonly string[], tips: readonly string[]): string | null {
  const current = new Set(tips);
  const gone = indexed.filter((tip) => !current.has(tip));
  return gone.length === 0 ? null : `${[...gone, ...tips.map((tip) => `^${tip}`)].join('\n')}\n`;
}

/**
 * The characters of the largest commit that is indexed: message, author and paths. A message of any size is a small
 * object in a pack, so without a limit one commit ends the extension host. The largest one seen in use, over a whole
 * vendored tree, has 80 million. Commits of 100 million need 0.8 GB while they are written, or 1.8 GB with characters
 * outside of Latin-1 (measured), of the 4 GB that the host has.
 */
const MAX_COMMIT_CHARS = 96 * 1024 * 1024;

/**
 * Records out of the walk's stream as it arrives. `end` gives the last one, only once git has exited
 * cleanly, since a cancelled walk's tail can be half a record.
 */
export class IndexStreamSplitter {
  private records = new RecordSplitter(INDEX_VALUES, true);
  private tooLarge = false;

  // No parameter property: the tests load this file into a plain Node worker, which takes types away and nothing more.
  private readonly limit: number;

  constructor(limit = MAX_COMMIT_CHARS) {
    this.limit = limit;
  }

  push(chunk: string): IndexRecord[] {
    if (this.tooLarge) return [];
    const records = readable(this.records.push(chunk)).map(indexRecord);
    if (this.records.unfinished > this.limit) {
      this.tooLarge = true;
      // Nothing after it is of use, as the index is not whole: what was kept of it goes now.
      this.records = new RecordSplitter(INDEX_VALUES, true);
    }
    return records;
  }

  end(): IndexRecord[] {
    return readable(this.records.end()).map(indexRecord);
  }

  /** Whether every commit so far was readable and not too large: an index without one of them would answer a filter without it. */
  get whole(): boolean {
    return !this.tooLarge && this.records.refused === 0;
  }
}

/** What a saved index says about itself, without its records. */
export interface IndexHeader {
  readonly tips: string[];
  readonly complete: boolean;
}

/**
 * The version of the index file, raised when the records of an older file cannot be trusted. Version 2: a file
 * without a version was read from a stream in which a file name could start a record of its own.
 */
const INDEX_VERSION = 2;

/** The header in `line`, or null for anything else, also a file of another version: it is built again. */
export function parseIndexHeader(line: string): IndexHeader | null {
  let parsed: { version?: unknown; tips?: unknown; complete?: unknown } | null;
  try {
    parsed = JSON.parse(line) as typeof parsed;
  } catch {
    return null;
  }
  if (parsed?.version !== INDEX_VERSION) return null;
  return {
    tips: Array.isArray(parsed.tips) ? parsed.tips.filter((tip): tip is string => typeof tip === 'string') : [],
    complete: parsed.complete === true,
  };
}

/**
 * The index file's first line (REQ-LOG-101). The finished header is the same length as the
 * unfinished one — `"complete":true }` against `"complete":false}` — so a build can mark itself
 * complete by rewriting byte 0 onward in place, with no sibling file and no copy.
 */
export function indexHeaderLine(tips: readonly string[], complete: boolean): string {
  const json = JSON.stringify({ version: INDEX_VERSION, tips, complete });
  return `${complete ? json.replace(/\}$/, ' }') : json}\n`;
}

/** One record per line, so an interrupted write loses only its last line (REQ-LOG-101). */
export function serialiseIndex(records: readonly IndexRecord[]): string {
  return records.map((record) => JSON.stringify(record)).join('\n') + (records.length > 0 ? '\n' : '');
}

/**
 * Read an index back, skipping anything unreadable.
 *
 * Indexing is cancellable and resumable, so a half-written final line is an expected
 * state rather than corruption. Dropping it and re-indexing from the last good record is
 * the recovery, and it is why the format is one self-contained record per line.
 */
export function parseIndex(text: string): IndexRecord[] {
  const records: IndexRecord[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = JSON.parse(line) as IndexRecord;
      if (typeof parsed?.hash === 'string' && parsed.hash !== '') records.push(parsed);
    } catch {
      // A truncated last line, or a file from a future format. Neither is a reason to
      // fail: the index is an optimisation, and REQ-LOG-102 says losing it costs speed.
    }
  }
  return records;
}

/** The filter dimensions the index can answer exactly. */
export interface IndexableFilters {
  readonly users: readonly string[];
  readonly paths: readonly string[];
  readonly text: string;
  readonly regex: boolean;
  readonly matchCase: boolean;
  readonly since: string | null;
  readonly until: string | null;
  readonly branches: readonly string[];
  readonly excluded: readonly string[];
}

/**
 * Whether the index may answer this filter set (REQ-LOG-102).
 *
 * Only the three dimensions it actually holds. Date bounds need commit timestamps and
 * branch selection needs reachability — neither is in the record, and answering them from
 * the index would mean guessing. A filter the index cannot answer exactly goes to git,
 * which is slower and right.
 */
export function indexAnswers(filters: IndexableFilters): boolean {
  // Something to narrow. An *unfiltered* view is every commit in history, and answering it
  // from the index means paging a list the index has to be complete to hold — while the walk
  // git does for it is the cheap case, not the expensive one. Measured: with this missing, an
  // unfiltered log over 250 000 commits stopped at 35 000, because the index was still being
  // built and its length was read as the end of history.
  const narrows = filters.text.trim() !== ''
    || filters.users.length > 0
    || filters.paths.length > 0;
  return (
    narrows &&
    filters.since === null && filters.until === null &&
    filters.branches.length === 0 && filters.excluded.length === 0
  );
}

/**
 * Which indexed commits match, **without building the ones that cannot** (REQ-PERF-006).
 *
 * `parseIndex` allocates one object per record, and on the 250 000-commit reference
 * repository that is the bulk of the filter's cost — measured at **544 ms** to read and parse
 * a 45 MB index for an answer of one commit. Almost every line is thrown away immediately, so
 * this looks at the raw text first and parses only what could possibly match.
 *
 * **The pre-filter is a superset, never a decision.** A line contains the needle if the
 * *message* does, and also if the hash, author or a path happens to — so candidates are then
 * put through `queryIndex` unchanged, which is the same matcher and the same answer. It
 * applies only to a literal search: an anchored pattern like `^fix` would match at the start
 * of the JSON rather than the start of the message, so a regex filter parses everything and
 * pays the full price for an exact answer.
 */
export function queryIndexText(body: string, filters: IndexableFilters): string[] {
  const needle = filters.text.trim();
  if (needle === '' || filters.regex) return queryIndex(parseIndex(body), filters);

  // **Searched, not split.** Splitting a 45 MB index into 250 000 line strings is most of
  // what remains once the parsing is gone, and a search that finds three commits should not
  // build a quarter of a million strings to do it. `indexOf` walks the body once and each hit
  // is expanded to the line that contains it.
  //
  // Case-insensitively without a lower-cased copy of the body (85 ms and +45 MB for the
  // 46.9 MB index, against 29 ms and nothing with a `RegExp`). The candidates must stay a
  // superset of what `queryIndex`'s `toLowerCase().includes` accepts, and `/iu` folds case
  // differently from `toLowerCase` in a few places: `İ` lower-cases to `i̇`, which contains
  // `i`, but does not fold to it. So the `RegExp` is used for an ASCII needle in a body with
  // no `İ`, and anything else keeps the copy.
  const next = filters.matchCase
    ? (from: number) => body.indexOf(needle, from)
    : /^[\x20-\x7e]*$/.test(needle) && !body.includes('\u0130')
      ? (() => {
        const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
        return (from: number) => { pattern.lastIndex = from; return pattern.exec(body)?.index ?? -1; };
      })()
      : (() => {
        const lower = body.toLowerCase();
        const wanted = needle.toLowerCase();
        return (from: number) => lower.indexOf(wanted, from);
      })();
  const candidates: string[] = [];
  for (let at = next(0); at >= 0; at = next(at)) {
    // A needle in nearly every line (`fix` against "Fixture Author") makes the scan a slower
    // parse of everything; past this many, parse everything.
    if (candidates.length >= MAX_CANDIDATES) return queryIndex(parseIndex(body), filters);
    const start = body.lastIndexOf('\n', at) + 1;
    let end = body.indexOf('\n', at);
    if (end < 0) end = body.length;
    candidates.push(body.slice(start, end));
    // Past this line: a second occurrence inside it is the same record.
    at = end + 1;
  }
  return queryIndex(parseIndex(candidates.join('\n')), filters);
}

/** How many candidate lines the scan collects before a full parse is the cheaper route. */
const MAX_CANDIDATES = 20_000;

/** Whether a line of the message matches. No `split`: this runs for each commit of the index. */
function anyLine(message: string, pattern: RegExp): boolean {
  let from = 0;
  do {
    const end = message.indexOf('\n', from);
    if (pattern.test(end < 0 ? message.slice(from) : message.slice(from, end))) return true;
    from = end + 1;
  } while (from > 0 && from < message.length);
  return false;
}

/**
 * Which indexed commits match.
 *
 * The text comparison mirrors git's: `--grep` searches the whole message and is
 * case-sensitive unless `-i`, and `--fixed-strings` makes the pattern literal. An
 * uncompilable pattern matches nothing here rather than throwing — the caller validated
 * it first (REQ-LOG-031), and this is the second line of defence, not the first.
 */
export function queryIndex(records: readonly IndexRecord[], filters: IndexableFilters): string[] {
  let matcher: (message: string) => boolean = () => true;
  const needle = filters.text.trim();
  if (needle !== '') {
    if (filters.regex) {
      let pattern: RegExp | null = null;
      try {
        pattern = new RegExp(filters.text, filters.matchCase ? 's' : 'si');
      } catch {
        pattern = null;
      }
      // Each line on its own, as git does: `^` and `$` are the ends of a line, and `[^a]` or `\\s` never takes a line break.
      // For git the empty line in front of the message is one of its lines: a pattern that takes nothing matches each commit.
      const always = pattern?.test('');
      matcher = pattern ? (message) => always || anyLine(message, pattern) : () => false;
    } else {
      const literal = filters.matchCase ? filters.text : filters.text.toLowerCase();
      matcher = (message) =>
        (filters.matchCase ? message : message.toLowerCase()).includes(literal);
    }
  }

  return records
    .filter((record) => {
      if (!matcher(record.message)) return false;
      if (filters.users.length > 0) {
        // Measured on git 2.55: `--author` is a **substring** match, and it searches the
        // email as well as the name — `--author=ali` matched `alice`, and `--author=b@b`
        // matched `bob <b@b>`. Matching only the name would make the index disagree with
        // git, which REQ-LOG-102 forbids.
        const identity = `${record.author} <${record.authorEmail}>`.toLowerCase();
        if (!filters.users.some((user) => identity.includes(user.toLowerCase()))) return false;
      }
      if (filters.paths.length > 0) {
        const touched = record.paths.some((path) =>
          filters.paths.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)),
        );
        if (!touched) return false;
      }
      return true;
    })
    .map((record) => record.hash);
}

/**
 * REQ-LOG-103: indexing is off by default past a threshold.
 *
 * Returns why it is disabled, or `null` when it should run. A reason rather than a
 * boolean, because the command that lists these repositories has to say which rule caught
 * each one — "indexing is off" with no cause is not something a user can act on.
 */
export function indexingDisabledReason(
  commitCount: number,
  threshold: number,
  enabled: boolean,
): Message | null {
  if (!enabled) return message('Indexing is switched off for this repository.');
  if (commitCount > threshold) {
    // Both counts travel as numbers. `toLocaleString('en')` here hardcoded English digit
    // grouping into a sentence a French reader reads as six; the renderer groups them in
    // the display language instead.
    return message('This repository has {0} commits, above the {1} threshold.',
      commitCount, threshold);
  }
  return null;
}

/** How much of the index is still to build, for the progress report (REQ-LOG-101). */
export function indexProgress(indexed: number, total: number): { done: number; percent: number } {
  const done = Math.min(indexed, total);
  return { done, percent: total === 0 ? 100 : Math.round((done / total) * 100) };
}

/**
 * Whether the index is still current.
 *
 * Keyed on the set of ref tips: if none has moved, nothing has been added that the index
 * could be missing. A moved tip re-indexes rather than invalidating everything, which is
 * what makes REQ-LOG-101's "incremental" real.
 */
export function indexIsStale(indexedTips: readonly string[], currentTips: readonly string[]): boolean {
  if (indexedTips.length !== currentTips.length) return true;
  // As lists, not one way as a set: two refs at one commit after a reset ([x, x]) differ from [x, y].
  const [indexed, current] = [[...indexedTips].sort(), [...currentTips].sort()];
  return current.some((tip, at) => tip !== indexed[at]);
}
