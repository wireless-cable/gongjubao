/**
 * What the blame column shows, and how much of it (REQ-BLM-021…023).
 *
 * All three pull the same way: the annotation
 * column is subtracted from the width of the code beside it, so everything in it is paid for
 * by the text the user came to read. A hash nobody reads costs eight characters on every
 * line; the same name repeated down two hundred consecutive lines costs two hundred rows of
 * noise to say one thing.
 *
 * Pure, and separate from the decorations, because the interesting parts — where a run stops,
 * which colour an author keeps, what survives into the hover — are answers a test can check
 * without an editor.
 */

import { LANE_COLOUR_IDS } from '../log/lane-colours';
import type { BlameCommit, BlameLine } from './blame';
import { message, type Message } from '../l10n/message';

/**
 * One unbroken stretch of lines attributed to the same commit.
 *
 * `from` and `to` are 1-based document lines, inclusive, as `BlameLine.line` is.
 */
interface BlameRun {
  readonly hash: string;
  readonly from: number;
  readonly to: number;
}

/**
 * Group the blamed lines into runs (REQ-BLM-021).
 *
 * **Keyed on the commit, not on the annotation text.** Two commits by the same author on the
 * same day render identically and are still two runs — collapsing them would hide the one
 * boundary in the file that carries information, which is where one commit's work stops and
 * another's starts.
 *
 * The lines are taken in the order given, which is the order `git blame --porcelain` reports
 * them: ascending. A gap in the numbering ends a run, because two stretches separated by
 * somebody else's line are two stretches.
 */
export function runsOf(lines: readonly BlameLine[]): BlameRun[] {
  const runs: BlameRun[] = [];
  for (const line of lines) {
    const last = runs.at(-1);
    if (last && last.hash === line.hash && line.line === last.to + 1) {
      runs[runs.length - 1] = { ...last, to: line.line };
    } else {
      runs.push({ hash: line.hash, from: line.line, to: line.line });
    }
  }
  return runs;
}

/**
 * What a run's later lines carry.
 *
 * **In the column, nothing** (REQ-BLM-021): the column's
 * band — its background, padded to the column's width — is the continuation, in the run's one
 * colour, and the next annotation is where the run ends. The strokes it replaced were grey,
 * one per line, with a gap between each.
 *
 * **In the pane, the strokes** (REQ-BLM-025): a pane is a text document, where no band can be
 * drawn, so a vertical stroke marks the inside of a run and a half-stroke its last line. One
 * character each, so `REQ-BLM-002`'s uniform width is unaffected.
 */
export const RUN_BAND = '';
export const RUN_CONTINUES = '│';
export const RUN_ENDS = '╵';

/** Which optional columns the annotation carries (REQ-BLM-023). */
export interface AnnotationColumns {
  readonly hash: boolean;
  readonly time: boolean;
}

export const DEFAULT_COLUMNS: AnnotationColumns = { hash: false, time: false };

/**
 * The annotation for one commit.
 *
 * Author and date, and **not** the hash or the time of day unless asked for. The report was
 * *"in the GongJuBao blame, don't show the hash by default … Same with the time"*, and the
 * reason is the width: eight characters of hash on every line of a file, to show something
 * nobody reads off a gutter and everybody copies from the hover.
 *
 * `date` arrives already formatted, because how a date is written is
 * [REQ-LOG-023](#18-the-log)'s answer and not a second one here.
 */
export function annotationFor(
  commit: BlameCommit,
  parts: { name: string; date: string; time?: string },
  columns: AnnotationColumns = DEFAULT_COLUMNS,
): string {
  return [
    columns.hash ? commit.hash.slice(0, 8) : '',
    parts.name,
    parts.date,
    columns.time ? parts.time ?? '' : '',
  ].filter(Boolean).join(' ');
}

/**
 * Every line of a file's annotation column, runs collapsed (REQ-BLM-021).
 *
 * Returns one entry per blamed line, in the order given: the first line of each run carries
 * its annotation and the rest carry `RUN_BAND` (the column) or the strokes (`marks`, the pane).
 */
export function annotationLines(
  lines: readonly BlameLine[],
  annotation: (hash: string) => string,
  marks = false,
): string[] {
  const starts = new Set<number>();
  const ends = new Set<number>();
  for (const run of runsOf(lines)) {
    starts.add(run.from);
    if (run.to > run.from) ends.add(run.to);
  }
  return lines.map((line) => {
    if (starts.has(line.line)) return annotation(line.hash);
    if (!marks) return RUN_BAND;
    return ends.has(line.line) ? RUN_ENDS : RUN_CONTINUES;
  });
}

/**
 * The colour an author keeps (REQ-BLM-022).
 *
 * *"each Author name shall be a different color, use theme color palletes for this. each
 * Author with the same name shall be the same color."*
 *
 * A pure function of the identity, so nothing is stored and two windows agree without
 * talking. The palette is `LANE_COLOUR_IDS` — six **contributed colour ids**, already in the
 * manifest and already themed — rather than a second palette beside it, which
 * [REQ-A11Y-010](#21-accessibility-theming-and-localisation) would forbid anyway since it
 * allows no literal colours.
 *
 * **More authors than colours is the normal case and this collides by design.** It collides
 * *stably*: the same author always lands on the same id, and nothing reassigns. Two authors
 * sharing a colour is not a claim that they are one person — the name is written out in full
 * beside it, which is what [REQ-A11Y-004](#21-accessibility-theming-and-localisation)
 * requires of anything colour is used for.
 *
 * The address is lower-cased first: somebody who recapitalises their identity is not a
 * different person, which is the rule `authorDiffers` already applies in the log.
 */
export function authorColour(email: string): string {
  let hash = 0;
  for (const character of email.trim().toLowerCase()) {
    hash = (Math.imul(hash, 31) + (character.codePointAt(0) ?? 0)) | 0;
  }
  return LANE_COLOUR_IDS[Math.abs(hash) % LANE_COLOUR_IDS.length] as string;
}

/**
 * The widest an annotation column may be, in characters (REQ-BLM-026).
 *
 * The ask: *"the name is left aligned, and the date/time should
 * be right aligned with a maximum width of 40 characters"*. The number is the one asked for, and
 * it is a *maximum* rather than a width: a file whose authors and dates fit in less gets less,
 * because the column is subtracted from the code beside it.
 */
export const MAX_COLUMN = 40;

/**
 * One annotation, laid out as a column rather than as a sentence (REQ-BLM-026).
 *
 * `left` is the identity — the author, and the hash before it when that column is on — and
 * `right` is the moment, the date and optionally the time. The filler between them is what
 * makes the dates line up under each other instead of trailing whatever length a name happened
 * to be, which is the whole of the request.
 *
 * **Non-breaking spaces**, for the reason `padAnnotation` learned the hard way: a decoration's
 * `contentText` is HTML and a run of ordinary spaces collapses to one, so a column padded with
 * them is a column only in the arithmetic.
 *
 * When the two halves cannot both fit, the **name** gives way and the date does not. A date is
 * fixed-width and readable only whole; a name truncated at a word boundary is still a name, and
 * the hover carries it in full either way (REQ-BLM-023).
 */
export function columnAnnotation(
  parts: { left: string; right: string },
  width: number = MAX_COLUMN,
): string {
  const cap = Math.max(2, Math.floor(width));
  // One filler at least, so a long name never runs into the date — and taken out of the
  // **cap**, not added to it: added, a date that fills the width on its own returns a column
  // one character wider than the maximum it was given, which is the one thing a maximum means.
  const right = [...parts.right].slice(0, cap - 1).join('');
  const room = cap - [...right].length;
  const left = [...parts.left].slice(0, room - 1).join('');
  const gap = room - [...left].length;
  return `${left}${'\u00a0'.repeat(gap)}${right}`;
}

/**
 * A colour per author, **distinct within this file** (REQ-BLM-022, REQ-BLM-026).
 *
 * Two asks pull on this, and they are not the same. The first:
 * *"each Author with the same name shall be the same color"* — stable, so a face keeps its
 * colour wherever you meet it. The second: *"Each user should have a nice
 * bright and different color assigned for each file"* — distinct, so two people in front of you
 * never share one.
 *
 * A stable hash alone cannot promise the second: six colours and seven authors in a file means
 * a collision, and the two who collide are exactly the two being compared. So the hash is the
 * *seed* and the file resolves the ties: an author whose colour is already taken by someone
 * else in this file moves to the next free one, in order of first appearance. Stable where it
 * can be, distinct where it must be, and the palette is still the theme's.
 *
 * Past `LANE_COLOUR_IDS.length` authors in one file there is nothing left to give, and the
 * wheel turns — the name is written beside the colour, which is what REQ-A11Y-004 requires of
 * anything colour is used for.
 */
export function authorColours(emails: readonly string[]): Map<string, string> {
  const assigned = new Map<string, string>();
  const taken = new Set<string>();
  for (const email of emails) {
    const key = email.trim().toLowerCase();
    if (assigned.has(key)) continue;
    const preferred = authorColour(key);
    let colour = preferred;
    if (taken.has(colour)) {
      const from = LANE_COLOUR_IDS.indexOf(preferred as (typeof LANE_COLOUR_IDS)[number]);
      for (let step = 1; step < LANE_COLOUR_IDS.length; step += 1) {
        const candidate = LANE_COLOUR_IDS[(from + step) % LANE_COLOUR_IDS.length] as string;
        if (!taken.has(candidate)) { colour = candidate; break; }
      }
    }
    assigned.set(key, colour);
    taken.add(colour);
  }
  return assigned;
}

/**
 * How far beyond the visible lines a hover is attached, in screens. A hover on every line
 * cost ~0.5 s of host time per annotation of a 5 000-line file (measured: `setDecorations` 496–
 * 576 ms with them, 2–4 ms without); the lines near the view are the only ones a pointer can
 * reach before the next scroll re-applies.
 */
const HOVER_MARGIN_SCREENS = 1;

/** The 0-based lines that get a hover: the visible ranges, a screen of margin each side. */
export function hoverWindow(visible: readonly { start: number; end: number }[]): (line: number) => boolean {
  const spans = visible.map(({ start, end }) => {
    const margin = (end - start + 1) * HOVER_MARGIN_SCREENS;
    return { from: start - margin, to: end + margin };
  });
  return (line) => spans.some(({ from, to }) => line >= from && line <= to);
}

/**
 * Which blame an editor holds (REQ-BLM-010): the working tree, a revision, or the
 * revision before a line's commit — the last two in a read-only tab of their own.
 */
export type AnnotationKind =
  | { readonly kind: 'working' }
  | { readonly kind: 'revision'; readonly hash: string; readonly date: string }
  | { readonly kind: 'previous'; readonly of: string; readonly hash: string };

/**
 * The header line an annotated editor carries, naming its kind, and REQ-BLM-013's diagnosis to
 * follow it when the blame and the document disagree on the line count. Two messages, which the
 * caller localises and joins: the layer that translates is the one that may.
 */
export function annotationHeader(
  kind: AnnotationKind,
  mismatch?: { readonly annotated: number; readonly inDocument: number },
): Message[] {
  const head = kind.kind === 'working'
    ? message('Working tree')
    : kind.kind === 'revision'
      ? message('Blame as of {0} · {1}', kind.hash.slice(0, 8), kind.date)
      : message('Previous of {0}', kind.of.slice(0, 8));
  return mismatch
    ? [head, message('{0} lines blamed, {1} in the file; lines that changed are blank (check encoding and line separators)',
      mismatch.annotated, mismatch.inDocument)]
    : [head];
}
