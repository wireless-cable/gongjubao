/**
 * Blame in the columns of a comparison (REQ-BLM-030/031): what a column
 * blames, and the rows its annotation gutter draws.
 *
 * The rows follow the editor's Annotate: one annotation per run (REQ-BLM-021), name and date with
 * the hash and the time when asked for (REQ-BLM-023/026), the colour mode's colours
 * (`blame.colorMode`), and a line with no blame — older than the merge base in the since-base
 * variant, or not committed — left blank. Pure, so tier 1 holds the rules and every view draws the
 * same rows.
 */
import { ageFraction, formatAuthor, type ColourMode, type NameFormat } from './blame';
import { authorColour, authorColours, columnAnnotation, MAX_COLUMN, type AnnotationColumns } from './presentation';
import type { BlameSource, LineBlame } from './revision';
import { message, type Message } from '../l10n/message';

export interface BlameColumnOptions {
  readonly mode: ColourMode;
  readonly format: NameFormat;
  /** `blame.useCommitterTime`: the date shown and the age shade are the committer's. */
  readonly useCommitterTime: boolean;
  readonly columns: AnnotationColumns;
}

/**
 * One line of the gutter, short-keyed because a long file sends one per line: `t` the annotation
 * (a run's first line; empty after), `c` the author's colour id in Colour by Author
 * (`gongjubao.blameAuthorN`), `s` the age shade in Colour by Order (0 oldest … 1 newest; -1 no
 * blame), `h` the hover, `k` the commit a click shows ('' for none), `u` a line not committed yet
 * (REQ-BLM-033: the page words it, *Not Committed Yet*, in the right column only).
 */
export interface BlameRow {
  readonly t: string;
  readonly c: string | null;
  readonly s: number;
  readonly h: string;
  readonly k: string;
  readonly u?: true;
}

/**
 * A column's gutter as the page draws it, or why the column has none (the toggle's tooltip). `note`:
 * why some of its lines are left unannotated, said in the tooltip too (a shallow clone).
 */
export type BlameColumn =
  | { readonly width: number; readonly rows: readonly BlameRow[]; readonly note?: string }
  | { readonly why: string };

/**
 * A blame moment in local time, as every blame date is drawn: the
 * date `YYYY-MM-DD`, and the time of day `HH:MM` for where it is shown (REQ-BLM-023's showTime, the hover).
 */
export function localMoment(seconds: number): { date: string; time: string } {
  const when = new Date(seconds * 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  return { date: `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`, time: `${two(when.getHours())}:${two(when.getMinutes())}` };
}

/** One commit's annotation as two halves: the identity, flush left; the moment, flush right. */
export function annotationParts(line: LineBlame, format: NameFormat, columns: AnnotationColumns, useCommitterTime = false): { left: string; right: string } {
  const { date, time } = localMoment(useCommitterTime ? line.committerTime : line.time);
  return {
    left: [columns.hash ? line.commit.slice(0, 8) : '', formatAuthor(line.author, line.authorEmail, format)].filter(Boolean).join(' '),
    right: [date, columns.time ? time : ''].filter(Boolean).join(' '),
  };
}

/** Every line's row, and the column's width in characters (the narrowest that fits, capped). */
export function blameRows(lines: readonly (LineBlame | null)[], options: BlameColumnOptions): { width: number; rows: BlameRow[] } {
  const parts = lines.map((line) => (line && !line.uncommitted ? annotationParts(line, options.format, options.columns, options.useCommitterTime) : null));
  const natural = parts.reduce((widest, part) => (part ? Math.max(widest, [...part.left].length + 1 + [...part.right].length) : widest), 1);
  const width = Math.min(natural, MAX_COLUMN);
  const when = (line: LineBlame): number => (options.useCommitterTime ? line.committerTime : line.time);
  const committed = lines.filter((line): line is LineBlame => line !== null && !line.uncommitted);
  const times = committed.map(when);
  const oldest = Math.min(...times);
  const newest = Math.max(...times);
  const colours = authorColours(committed.map((line) => line.authorEmail));
  const rows = lines.map((line, index): BlameRow => {
    const part = parts[index];
    if (line?.uncommitted) return { t: '', c: null, s: -1, h: '', k: '', u: true };
    if (!line || !part) return { t: '', c: null, s: -1, h: '', k: '' };
    // A run: the same commit as the line above, which shows the annotation once (REQ-BLM-021).
    const continues = index > 0 && lines[index - 1]?.commit === line.commit;
    const { date, time } = localMoment(when(line));
    return {
      t: continues ? '' : columnAnnotation(part, width),
      c: options.mode === 'author'
        ? (colours.get(line.authorEmail.trim().toLowerCase()) ?? authorColour(line.authorEmail)).replace('graphLane', 'blameAuthor')
        : null,
      s: options.mode === 'order' ? ageFraction(when(line), oldest, newest) : 0,
      h: `${line.commit}\n${line.author} <${line.authorEmail}>\n${date} ${time}\n${line.summary}`,
      k: line.commit,
    };
  });
  return { width, rows };
}

/**
 * What a comparison's column blames (REQ-BLM-030): a revision column its revision; the
 * working-tree and the index (Staged) column the text they show, against HEAD, their own lines not
 * committed yet; and nothing for the merge result, a conflict stage or an empty side
 * (an added file). `rev` as the core blame takes it: an object id or an operation head.
 */
export type ColumnSource = { readonly blame: BlameSource } | { readonly why: Message };

/** Why a column shows no blame, said in the toggle's tooltip: never wrong names instead. */
export const NO_BLAME = {
  stage: message('A conflict stage holds no single commit, so it has no blame'),
  empty: message('This side is empty (the file is added or deleted here), so it has no blame'),
  outside: message('This column is not a file in a repository, so it has no blame'),
  untracked: message('This file is not in git yet, so it has no blame'),
  merged: message('The merged text is being edited and holds no commit, so it has no blame'),
  unknown: message('This column\'s revision is not a commit git knows here, so it has no blame'),
  failed: message('git could not blame this column (its commit may be outside this clone\'s history, as in a shallow clone)'),
  renamed: message('This side\'s commit has no file at this path (renamed or moved on that side), so it has no blame'),
  notItsCommit: message('This side\'s text is not its commit\'s version of the file (a revert, or a change the operation made), so it has no blame'),
  noIncoming: message('No incoming commit made this side (a stash or a patch), so it has no blame'),
  shallow: message('This clone is shallow and the two sides have no merge base in it, so who changed what since the base is not known here'),
  noBase: message('No commit is known to hold this base (a stash or a patch made the conflict), so it has no blame'),
  virtualBase: message('The merge base is one git made by merging several (a criss-cross merge), so it has no commit to blame'),
} as const;

/** A column of a shallow clone: its lines older than the clone's depth would carry the shallow tip's name. */
export const SHALLOW_CUT = message('Shallow clone: lines older than the clone\'s oldest commit have no blame, because that history was not fetched. Unshallow Repository fetches it.');

/**
 * A comparison column's source from its revision: `commit` (with `rev`), `working` or `index` (both
 * blamed on the column's text, `git blame --contents -`), or anything else (a conflict stage).
 */
export function columnSource(revision: { readonly kind: string; readonly rev?: string } | null): ColumnSource {
  if (revision === null) return { why: NO_BLAME.outside };
  if (revision.kind === 'working' || revision.kind === 'index') return { blame: { rev: null } };
  if (revision.kind === 'commit' && typeof revision.rev === 'string' && !revision.rev.startsWith(':')) return { blame: { rev: revision.rev } };
  return { why: NO_BLAME.stage };
}

/**
 * A three-pane column's source from the revision string it shows: `null` the file on disk, `''` or
 * `:0` the index, `:1`-`:3` a conflict stage (none), anything else a commit.
 */
export function paneSource(revision: string | null): ColumnSource {
  return columnSource(revision === null ? { kind: 'working' } : revision === '' || revision === ':0' ? { kind: 'index' } : { kind: 'commit', rev: revision });
}
