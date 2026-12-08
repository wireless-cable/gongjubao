/**
 * Blame (REQ-BLM-001…006, REQ-BLM-010…015).
 *
 * `git blame --porcelain`, parsed. The porcelain format was measured on git 2.55 before
 * any of this was written, and one property of it shapes the parser: **a commit's metadata
 * is sent once**. The first line attributed to a commit carries `author`, `summary`, the
 * times and the rest; every later line attributed to the same commit is a bare
 * `<sha> <origLine> <finalLine>` followed by the content line and nothing else.
 *
 *     4bbc8dd… 1 1 1
 *     author Alice Anderson
 *     author-mail <a@a>
 *     author-time 1788434621
 *     …
 *     filename f.txt
 *     <TAB>alpha
 *     e0222ce… 3 3
 *     <TAB>gamma          ← same commit as line 2, so no metadata repeated
 *
 * A parser that expects metadata on every group silently attributes those lines to
 * nothing.
 */

import { message, type Message } from '../l10n/message';
import { OID_SOURCE } from '../git/object-id';
import { notOptions } from '../git/invocation';

/** REQ-GIT-050: a porcelain header, `<id> <orig> <final> [<count>]`, in either object format. */
const HEADER = new RegExp(`^(${OID_SOURCE}) (\\d+) (\\d+)(?: (\\d+))?$`);

export interface BlameCommit {
  readonly hash: string;
  readonly author: string;
  readonly authorEmail: string;
  /** Seconds since the epoch, as git reports it. */
  readonly authorTime: number;
  readonly committerTime: number;
  readonly summary: string;
  /** True where this is the first commit in the walk — nothing precedes it. */
  readonly boundary: boolean;
  /** The commit and path this line came from before, when git knows one. */
  readonly previous?: { readonly hash: string; readonly path: string };
  readonly filename: string;
}

export interface BlameLine {
  /** 1-based line in the file as it is now. */
  readonly line: number;
  /** 1-based line in the commit that introduced it. */
  readonly originalLine: number;
  readonly hash: string;
  /** The line's text as blame read it (a mismatch keeps the lines that still agree). */
  readonly text?: string;
}

export interface Blame {
  readonly lines: readonly BlameLine[];
  readonly commits: ReadonlyMap<string, BlameCommit>;
}

/**
 * `blame.detectMoves`: one choice, Off / Within file (`-M`) / Across files
 * (`-C`, which takes `-M` with it, as the two switches it replaced did when both were on). Anything else is Off.
 */
export function moveDetection(choice: string): Pick<BlameOptions, 'detectMovesWithinFile' | 'detectMovesAcrossFiles'> {
  return { detectMovesWithinFile: choice === 'withinFile' || choice === 'acrossFiles', detectMovesAcrossFiles: choice === 'acrossFiles' };
}

export interface BlameOptions {
  /** `-w` — the specification's `Ignore Whitespaces`. */
  readonly ignoreWhitespace: boolean;
  /** `-M` — `Detect Movements Within File`. */
  readonly detectMovesWithinFile: boolean;
  /** `-C` — `Detect Movements Across Files`. */
  readonly detectMovesAcrossFiles: boolean;
  /** Path to an ignore-revs file, or `null`. See `blameArgs` for why this is not a flag. */
  readonly ignoreRevsFile: string | null;
  /** Commits excluded for this session only (REQ-BLM-011). */
  readonly hidden: readonly string[];
}

/**
 * Build the command.
 *
 * `--ignore-revs-file` is passed **only when the file is known to exist**, which is why
 * this takes a resolved path rather than a boolean. Measured: pointing it at a missing
 * file is fatal — `fatal: could not open object name list: nosuch` — so auto-detecting
 * `.git-blame-ignore-revs` and passing it unconditionally would break blame entirely in
 * every repository that does not have one, which is most of them.
 *
 * Session-hidden revisions (REQ-BLM-011) use `--ignore-rev`, which takes one revision and
 * may be repeated. They are deliberately *not* written into the ignore-revs file:
 * persistent exclusion belongs there and is the repository's decision, not one window's.
 */
export function blameArgs(path: string, options: BlameOptions, revision?: string): string[] {
  const args = ['blame', '--porcelain'];
  if (options.ignoreWhitespace) args.push('-w');
  if (options.detectMovesWithinFile) args.push('-M');
  if (options.detectMovesAcrossFiles) args.push('-C');
  if (options.ignoreRevsFile) args.push(`--ignore-revs-file=${options.ignoreRevsFile}`);
  for (const hash of options.hidden) args.push(`--ignore-rev=${hash}`);

  // No `--end-of-options` at all (piv): on git 2.25 to 2.29 blame refuses it in either place below
  // (`--end-of-options -- <path>` is "fatal: bad revision '<path>'", `<rev> --end-of-options -- <path>` a usage
  // error, exit 128/129; measured on 2.25.0, 2.26.0 and 2.29.0, accepted on 2.44.4 and later). The `--` keeps
  // the path a path on every version, and `notOptions` refuses a revision that begins with `-`.
  //
  // What was measured on 2.55 before that, kept for the next who reaches for the terminator: `git blame` does
  // not accept the spelling every other command here uses:
  //
  //   git blame --porcelain --end-of-options <rev> -- <path>
  //   fatal: bad revision '<path>'
  //
  // With `--end-of-options` ahead of the revision, blame reads the `--` and then takes the
  // path as a second revision. `<rev> --end-of-options -- <path>` works, and so does
  // `--end-of-options -- <path>` when there is no revision. `--end-of-options` is not in
  // `git blame -h` at all, which is the clue that it is handled by the generic option
  // parser rather than by blame's own.
  //
  // A caller passing a revision from anywhere untrusted still shape-checks it first — which
  // `isCommitHash` does at every boundary that reaches this.
  if (revision) args.push(...notOptions(revision));
  args.push('--', path);
  return args;
}

/** Parse `--porcelain` output. */
export function parseBlame(stdout: string): Blame {
  const commits = new Map<string, BlameCommit>();
  const lines: BlameLine[] = [];
  // A mutable accumulator: `BlameCommit`'s fields are readonly, which is right for the
  // parsed result and wrong for the thing being built up line by line.
  type Accumulator = {
    -readonly [K in keyof BlameCommit]?: BlameCommit[K];
  };
  let current: Accumulator = {};
  let hash = '';

  for (const raw of stdout.split('\n')) {
    if (raw.startsWith('\t')) {
      const last = lines.at(-1);
      if (last && last.text === undefined) lines[lines.length - 1] = { ...last, text: raw.slice(1) };
      // The content line closes a group. Whatever metadata accumulated belongs to `hash`,
      // and a group with none is a commit already described earlier in the stream.
      if (hash !== '' && !commits.has(hash) && current.author !== undefined) {
        commits.set(hash, {
          hash,
          author: current.author ?? '',
          authorEmail: current.authorEmail ?? '',
          authorTime: current.authorTime ?? 0,
          committerTime: current.committerTime ?? 0,
          summary: current.summary ?? '',
          boundary: current.boundary ?? false,
          filename: current.filename ?? '',
          ...(current.previous ? { previous: current.previous } : {}),
        });
      }
      current = {};
      continue;
    }

    const header = HEADER.exec(raw);
    if (header) {
      hash = header[1] as string;
      lines.push({
        originalLine: Number.parseInt(header[2] as string, 10),
        line: Number.parseInt(header[3] as string, 10),
        hash,
      });
      continue;
    }

    const space = raw.indexOf(' ');
    const key = space < 0 ? raw : raw.slice(0, space);
    const value = space < 0 ? '' : raw.slice(space + 1);
    switch (key) {
      case 'author': current.author = value; break;
      // `<a@a>` — the angle brackets are git's, not part of the address.
      case 'author-mail': current.authorEmail = value.replace(/^<|>$/g, ''); break;
      case 'author-time': current.authorTime = Number.parseInt(value, 10) || 0; break;
      case 'committer-time': current.committerTime = Number.parseInt(value, 10) || 0; break;
      case 'summary': current.summary = value; break;
      case 'boundary': current.boundary = true; break;
      case 'filename': current.filename = value; break;
      case 'previous': {
        const [previousHash = '', ...rest] = value.split(' ');
        current.previous = { hash: previousHash, path: rest.join(' ') };
        break;
      }
      default: break;
    }
  }

  return { lines, commits };
}

/** REQ-BLM-004: the specification's five author formats, verified. */
export const NAME_FORMATS = ['full', 'first', 'last', 'initials', 'email'] as const;
export type NameFormat = (typeof NAME_FORMATS)[number];

export function formatAuthor(name: string, email: string, format: NameFormat): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  switch (format) {
    case 'email': return email;
    case 'first': return parts[0] ?? name;
    // The last *word*, not "the second": many names have three parts, and some have one.
    case 'last': return parts.at(-1) ?? name;
    case 'initials': return parts.map((part) => [...part][0] ?? '').join('').toUpperCase();
    case 'full': return name;
  }
}

/**
 * REQ-BLM-002: one uniform width, so the annotations read as a column.
 *
 * The requirement is explicit that this is an approximation — a `before` attachment scrolls
 * with the text and is not a pinned gutter — and that the documentation must say so. What
 * this function can do is make every annotation the same width, which is what makes the
 * left edge of the code line up.
 *
 * Width is counted in code points, not UTF-16 units: a name containing an emoji or a
 * surrogate pair would otherwise be padded as though it were twice as long. That is still
 * an approximation — it does not know the font's advance width for CJK — and calling it
 * anything better would be overclaiming.
 */
export function annotationWidth(annotations: readonly string[]): number {
  return annotations.reduce((widest, text) => Math.max(widest, [...text].length), 0);
}

/**
 * Pad to `width` — **with non-breaking spaces**, and that is the whole of REQ-BLM-002 working.
 *
 * A decoration's `contentText` is rendered as HTML, and a run of ordinary spaces collapses to
 * one. So padding with `' '` produced annotations that *were* the same length and *rendered*
 * at whatever width their own text happened to take: the first line of a run showed the full
 * name and date and started the code far to the right, while every continuation line under it
 * showed a one-character mark and started the code near the margin.
 *
 * The ask: *"the code should be right from
 * all of it, not in the same area"*. Measured in that window — line 1's code began at x=690
 * and line 2's at x=465, in a file where every line is attributed to the same commit.
 *
 * `\u00a0` does not collapse, so the column is as wide as it says it is.
 */
export function padAnnotation(text: string, width: number): string {
  const length = [...text].length;
  return length >= width ? text : text + '\u00a0'.repeat(width - length);
}

/** REQ-BLM-003: the specification's three colour modes, verified. */
export const COLOUR_MODES = ['order', 'author', 'hide'] as const;
export type ColourMode = (typeof COLOUR_MODES)[number];

/**
 * How old this commit is, as a fraction, for Order mode.
 *
 * `0` is the oldest commit in the file and `1` the newest. Computed across the blame's own
 * range rather than against "now", because a file whose last change was five years ago
 * should still show its own oldest and newest lines distinguishably — which is exactly
 * what REQ-BLM-003's acceptance asks for.
 */
export function ageFraction(time: number, oldest: number, newest: number): number {
  if (newest <= oldest) return 1;
  return Math.min(1, Math.max(0, (time - oldest) / (newest - oldest)));
}

export function timeRange(commits: ReadonlyMap<string, BlameCommit>, useCommitterTime: boolean) {
  const times = [...commits.values()].map((commit) =>
    useCommitterTime ? commit.committerTime : commit.authorTime);
  return { oldest: Math.min(...times, Infinity), newest: Math.max(...times, -Infinity) };
}

/**
 * REQ-BLM-013: a line-count mismatch is reported, never rendered.
 *
 * The specification's verified wording, kept because it names the two things that actually cause it.
 * Rendering annotations that are off by one is worse than rendering none: every line then
 * carries a confident attribution to the wrong commit, and nothing about the display says
 * it is wrong.
 */
/**
 * How many lines `git blame` reports for a document VS Code says has `lineCount` lines.
 *
 * They are not the same number, and the difference is not an edge case — it is **every
 * file that ends with a newline**, which is nearly all of them. A 5 000-line file has
 * `lineCount` 5 001, because VS Code counts the empty line after the final terminator;
 * `git blame` annotates content and reports 5 000. Comparing the two directly made
 * `lineCountMismatch` fire on every ordinary file, so REQ-BLM-001 discarded the annotation
 * and showed REQ-BLM-013's warning instead of ever rendering.
 *
 * Measured in a running host on the `large` reference repository — `lineCount=5001
 * blamed=5000` — after the annotation refused to appear. It had shipped since WP-3.8 with
 * every gate green, because the tier-2 blame test parses `git blame` output directly and
 * never puts a real `TextDocument` beside it: the only two things that disagree here.
 *
 * An empty document is `lineCount` 1 with an empty last line and blames to nothing, which
 * this returns 0 for — the one case where the subtraction is also the right answer.
 */
export function blamedLineCount(lineCount: number, lastLineText: string): number {
  return lastLineText === '' ? lineCount - 1 : lineCount;
}

/**
 * REQ-BLM-013: a mismatch keeps the lines that still agree. A blamed line keeps its
 * commit when the document has a line of that number with the same text (a trailing `\r` aside,
 * which is the line-separator half of the diagnosis); every other document line is unattributed,
 * which the column draws as an empty band.
 */
export function agreeingLines(lines: readonly BlameLine[], document: readonly string[]): BlameLine[] {
  const byLine = new Map(lines.map((line) => [line.line, line]));
  const plain = (text: string) => text.replace(/\r$/, '');
  return document.map((text, index) => {
    const blamed = byLine.get(index + 1);
    return blamed && blamed.text !== undefined && plain(blamed.text) === plain(text)
      ? blamed
      : { line: index + 1, originalLine: index + 1, hash: '' };
  });
}

export function lineCountMismatch(annotated: number, inDocument: number, path: string): Message | null {
  if (annotated === inDocument) return null;
  return message('Number of lines annotated by {0} is not equal to number of lines in the file.'
    + ' Check file encoding and line separators.', path);
}

/**
 * Why a blame did not run (REQ-BLM-028).
 *
 * **Two reasons, and telling them apart is the whole of the requirement.** `annotate` opened
 * with `if (!target) return` — the command completed successfully having done nothing, and the
 * progress indicator it runs inside appeared and vanished within a frame. Reported against
 * v0.5.0 on a workspace that takes minutes to walk: *"when loading the Repos (which takes
 * time) requesting annotate with GongJuBao does nothing … and here it's just stuck, nothing
 * happens"*.
 *
 * One of the two is worth waiting out and the other is not, which is why a single "cannot
 * annotate this file" would not answer the report.
 */
export function blameUnavailable(scanning: boolean): Message {
  return scanning
    ? message('GongJuBao is still looking for repositories in this workspace.'
      + ' Run Blame again in a moment.')
    : message('That file is not in a repository this window knows about.');
}

/** REQ-BLM-010: the annotation's own actions, in the specification's verified wording. */
export const ANNOTATION_ACTIONS = [
  { id: 'gongjubao.showCommitDetails', title: 'Show Commit Details' },
  { id: 'gongjubao.showCommitDiffForFile', title: 'Show Diff for This Commit' },
  { id: 'gongjubao.copyRevisionNumber', title: 'Copy Revision Number' },
  { id: 'gongjubao.annotateRevision', title: 'Blame Revision' },
  { id: 'gongjubao.annotatePreviousRevision', title: 'Blame Previous Revision' },
  { id: 'gongjubao.selectInLog', title: 'Show in Log' },
  { id: 'gongjubao.showHistoryForSelection', title: 'Show History for This Line' },
  // REQ-EDT-056.
  { id: 'gongjubao.openCommitOnRemote', title: 'Open Commit on Remote' },
  { id: 'gongjubao.copyCommitLink', title: 'Copy Commit Link' },
  // REQ-EDT-057.
  { id: 'gongjubao.openPullRequest', title: 'Open Pull Request' },
] as const;

/** One of an annotation's actions, as a link the hover can carry. */
interface AnnotationLink {
  readonly id: string;
  readonly title: string;
  /** `command:<id>?<encoded JSON arguments>`, the form a trusted markdown link runs. */
  readonly href: string;
}

/**
 * REQ-BLM-010: the annotation actions, for the annotated line's commit, as hover links.
 *
 * Each command gets what it needs to act on *that* line rather than on the caret: the commit,
 * the file for the diff, the line for its history.
 */
export function annotationActionLinks(hash: string, file: string, line: number): AnnotationLink[] {
  const argsFor = (id: string): unknown[] => {
    switch (id) {
      case 'gongjubao.showCommitDiffForFile':
      case 'gongjubao.openCommitOnRemote':
      case 'gongjubao.copyCommitLink':
      case 'gongjubao.openPullRequest': return [hash, file];
      case 'gongjubao.annotateRevision':
      case 'gongjubao.annotatePreviousRevision': return [file, hash];
      case 'gongjubao.showHistoryForSelection': return [file, line];
      default: return [hash];
    }
  };
  return ANNOTATION_ACTIONS.map(({ id, title }) => ({
    id, title, href: `command:${id}?${encodeURIComponent(JSON.stringify(argsFor(id)))}`,
  }));
}

/**
 * Whether a line's attribution came through a merge.
 *
 * `git blame` normally attributes to the commit that introduced the content, not to the
 * merge — but with `-C`/`-M` and in criss-cross histories a merge commit can end up
 * holding the attribution. REQ-BLM-012 requires offering the sources rather than
 * presenting the merge as the author, so the caller needs to know which lines to offer it
 * on: those whose commit has more than one parent.
 */
export function attributedToMerge(hash: string, parentCounts: ReadonlyMap<string, number>): boolean {
  return (parentCounts.get(hash) ?? 1) > 1;
}

/**
 * `blame.ignoreRevsFile` from `git config --get-all`, as git blame applies it: `undefined` when unset, `false` when every
 * value is empty (git's way to turn the file off), else the last value that names a file. git applies each
 * value that names one, so a local `""` beside a global file does not turn it off (measured on git 2.25 to 2.56).
 */
export function configuredIgnoreRevs(values: readonly string[]): string | false | undefined {
  if (values.length === 0) return undefined;
  return values.filter((value) => value !== '').at(-1) ?? false;
}
