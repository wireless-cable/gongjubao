/**
 * A message the pure layer builds and an adapter localises (REQ-A11Y-020, REQ-ARC-020).
 *
 * These two requirements pull against each other, and this is the seam that satisfies both.
 * REQ-A11Y-020 says user-visible strings go through `vscode.l10n.t` and that "no
 * user-visible literal may be concatenated from fragments, because that cannot be
 * translated". REQ-ARC-020 says `src/core/**` never imports `vscode` — so nothing here can
 * call `l10n.t` at all.
 *
 * So the pure layer stops producing *prose* and produces a **pattern and its arguments**.
 * The pattern is the translation key, whole and stable, and the adapter is the only place
 * that knows how to translate it:
 *
 *     const announcement = conflictAnnouncement(changes, conflicts);
 *     expandChoices(vscode.l10n.t(announcement.message, ...announcement.args), announcement.args)
 *
 * What this buys beyond compliance: a translator receives a whole sentence. The shape it
 * replaces — `${n} conflict${n === 1 ? '' : 's'} remaining` — cannot be translated into a
 * language with three plural forms, or one where the number follows the noun, no matter how
 * good the translator is. The sentence was already decided by the code.
 *
 * Only for text a *person reads*. Git's own vocabulary — refs, hashes, subcommands, flags,
 * commit-message trailers — stays a plain string and is never localised (REQ-A11Y-022).
 */

/**
 * What a placeholder can be given.
 *
 * An **array** is a list the adapter renders with `Intl.ListFormat` — "a, b, and c" in
 * English, and whatever the reader's language does instead. Joining it here would be the
 * concatenation REQ-A11Y-020 forbids, and it would be wrong besides: not every language
 * separates a list with commas, and several do not put the conjunction before the last item.
 *
 * The items are not translated. They are paths, branch names and other git data
 * (REQ-A11Y-022) — the *list* is localised, its contents are not.
 */
export type MessageArg =
  | string
  | number
  /** A list the adapter renders with `Intl.ListFormat`; the items are git data. */
  | readonly string[]
  /** A message inside a message — a reason quoted inside the sentence that reports it. */
  | Message
  /** A list of those, for the common "three of them, and two more" shape. */
  | readonly Message[];

export interface Message {
  /** The pattern, with `{0}` placeholders and any `{0,choice,…}` forms. */
  readonly message: string;
  /** The values those placeholders take, in index order. */
  readonly args: readonly MessageArg[];
}

/** Build one, so call sites read as a sentence rather than as an object literal. */
export function message(pattern: string, ...args: readonly MessageArg[]): Message {
  return { message: pattern, args };
}
