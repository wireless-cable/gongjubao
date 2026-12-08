/**
 * The Blame toggle of the three comparison views (REQ-BLM-030/031), named *Blame* (DESIGN.md).
 *
 * Its words are messages here, localised by the host
 * and sent with the page as `#blame-text`; `ENGLISH` is what the page shows without them.
 */
import { message, type Message } from '../l10n/message';

export interface BlameToggleText {
  /** The toolbar button's text. */
  readonly label: string;
  /** Its tooltip while off, and its first line. */
  readonly show: string;
  /** Its tooltip's first line while on. */
  readonly hide: string;
  readonly aria: string;
  /** After the heading of a column that has none, behind " · ". */
  readonly none: string;
  /** REQ-BLM-033: a line not committed yet, in the right column, and its hover. */
  readonly notCommitted: string;
  /** What a column too narrow for `notCommitted` reads, whole. */
  readonly notCommittedShort: string;
  readonly notCommittedHover: string;
  /** The blame key's read-out, `{0}` the author, `{1}` the date, `{2}` the subject; and why it opens nothing. */
  readonly readOut: string;
  readonly off: string;
  readonly sideNone: string;
  /** A committed line with no blame and no reason given. */
  readonly lineNone: string;
  /** The toggle's tooltip line naming the key (`{0}`), in the two-column diff. */
  readonly keyHint: string;
}

export const BLAME_TOGGLE: { readonly [key in keyof BlameToggleText]: Message } = {
  label: message('Blame'),
  show: message('Show blame beside the columns'),
  hide: message('Hide blame'),
  aria: message('Blame beside the columns'),
  none: message('no blame'),
  notCommitted: message('Not Committed Yet'),
  notCommittedShort: message('Not Committed'),
  notCommittedHover: message('This line is not in a commit yet'),
  readOut: message('{0}, {1}: {2}'),
  off: message('Blame is off'),
  sideNone: message('This side has no blame'),
  lineNone: message('This line has no blame'),
  keyHint: message('{0}: show the commit of the caret\'s line'),
};

/** The element id the host's localised text travels in. */
export const BLAME_TEXT_ID = 'blame-text';

export const ENGLISH: BlameToggleText = Object.fromEntries(
  Object.entries(BLAME_TOGGLE).map(([key, value]) => [key, value.message]),
) as unknown as BlameToggleText;

/** The page's reading of `#blame-text`: each word the host sent, English for any it did not. */
export function blameText(json: string | null | undefined): BlameToggleText {
  let sent: Partial<Record<keyof BlameToggleText, unknown>> = {};
  try { sent = JSON.parse(json ?? '{}') ?? {}; } catch { /* nothing sent */ }
  return Object.fromEntries(Object.entries(ENGLISH).map(([key, english]) => {
    const value = sent[key as keyof BlameToggleText];
    return [key, typeof value === 'string' && value !== '' ? value : english];
  })) as unknown as BlameToggleText;
}
