/**
 * What assistive technology is told (REQ-A11Y-003, REQ-A11Y-004, REQ-A11Y-006).
 *
 * Pure, and that is the point: an accessible name is a string, and a string is the one part
 * of accessibility work that can be checked without a screen reader in the room. The parts
 * that cannot — focus order, live-region timing, contrast — are E2E's, and this file does not
 * pretend to cover them.
 */

import { message, type Message } from '../l10n/message';
import { visibleOnOneLine } from '../review/quote';

interface RowNaming {
  readonly subject: string;
  readonly author: string;
  /** Already formatted for display; the label repeats what is on screen. */
  readonly date: string;
  readonly hash: string;
  readonly refs: readonly { kind: string; name: string }[];
  /**
   * REQ-LOG-122: "incoming from origin/main", said in words as well as drawn — already
   * translated by the extension, as the page has no translations of its own.
   */
  readonly incoming?: string;
  /** REQ-BLM-034: "ignored by blame", translated the same way. */
  readonly ignored?: string;
  /** "49 500 parents not drawn", translated the same way. */
  readonly undrawn?: string;
  /** REQ-TW-005: the repository's name, with more than one repository in the workspace. */
  readonly repository?: string;
}

/**
 * REQ-A11Y-003: *"each row announcing subject, author, date and refs"*.
 *
 * One string rather than four cell labels, because a screen reader moving down a list reads
 * the row's accessible name — and a row whose name is only its subject makes the user step
 * into it to learn who wrote it.
 *
 * Refs come last and are named by kind. `main` alone does not say whether it is a branch, a
 * tag or a remote, and REQ-A11Y-004 forbids leaving that to the chip's colour. An invisible character of a name is
 * said as its code, as the chip shows it.
 */
export function rowLabel(row: RowNaming): string {
  // Each part is decided empty *before* its prefix is attached. Filtering afterwards keeps
  // `by ` for a commit with no author name — trimmed it is `by`, which is not empty, so a
  // naive filter passes it straight through and the reader hears "Fix the parser, by, two
  // hours ago". Found by the test that asserts the empty case.
  const parts = [
    row.subject,
    row.author.trim() === '' ? '' : `by ${row.author}`,
    row.date,
    row.hash.trim() === '' ? '' : `commit ${row.hash}`,
    row.repository ? `in ${row.repository}` : '',
    ...row.refs.map((ref) => `${ref.kind} ${visibleOnOneLine(ref.name)}`),
    visibleOnOneLine(row.incoming ?? ''),
    row.ignored ?? '',
    row.undrawn ?? '',
  ];
  return parts.filter((part) => part.trim() !== '').join(', ');
}

/**
 * REQ-A11Y-003: the merge view's open-conflict count, announced on change (its toolbar status).
 *
 * A live region reads its *content*, so the text has to be a sentence rather than a number
 * changing in place — "3" announced alone tells the user nothing about what there are three
 * of.
 *
 * Returns a {@link Message} rather than prose (REQ-A11Y-020). Building
 * `${n} conflict${n === 1 ? '' : 's'} remaining` and joining the clauses with a comma is
 * the concatenation the requirement forbids: a translator cannot turn it into a language
 * with three plural forms, or one that puts the number after the noun, because the sentence
 * is already assembled. Four whole patterns instead — one per case — is what a
 * translator can actually work with, and `{0,choice,…}` is REQ-A11Y-021's form for the
 * plural.
 *
 * The four cases are spelled out rather than composed for the same reason. "A, and B."
 * built from two clauses is a sentence in English and an assumption everywhere else.
 */
export function conflictAnnouncement(conflicts: number): Message {
  // REQ-CNF-011: one count, open conflicts; one-sided changes are merged on open.
  if (conflicts === 0) return message('All conflicts resolved');
  return message('{0} {0,choice,1#conflict|2#conflicts} left', conflicts);
}

