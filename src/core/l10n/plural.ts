/**
 * ICU-style choice forms, expanded (REQ-A11Y-021).
 *
 * The requirement is that a counted message uses the specification's verified pattern —
 * `{0,choice,1#commit|2#commits}` — rather than appending "(s)". "(s)" is not a plural in
 * most languages and is not really one in English either; more to the point, a translator
 * cannot turn it into one, because the message has already decided there are exactly two
 * forms and that they differ by a suffix.
 *
 * VS Code's `l10n.t` substitutes `{0}` and nothing else — it has no plural support — so
 * the choice form survives translation untouched and is expanded here afterwards. That
 * order matters: the *pattern* is what a translator sees and edits, so `l10n.t` has to be
 * given it whole. Expanding first would put an English word in the key.
 *
 * Deliberately not a full ICU implementation. `choice` with `#` thresholds is the one form
 * the requirement names, and a message needing more than that is a message that should be
 * two messages.
 */

/** `{0,choice,1#file|2#files}` — an argument index, then threshold-keyed alternatives. */
const CHOICE = /\{(\d+),choice,([^}]*)\}/g;

/**
 * Pick the alternative for `count`: the last threshold less than or equal to it.
 *
 * Below every threshold the first alternative is used, which is what ICU does and is the
 * only answer that cannot produce an empty string.
 */
function choose(alternatives: readonly string[], count: number): string {
  const textOf = (alternative: string): string => {
    const separator = alternative.indexOf('#');
    return separator < 0 ? alternative : alternative.slice(separator + 1);
  };

  let chosen = textOf(alternatives[0] ?? '');
  for (const alternative of alternatives) {
    const separator = alternative.indexOf('#');
    if (separator < 0) continue;
    const threshold = Number(alternative.slice(0, separator));
    if (!Number.isFinite(threshold) || threshold > count) continue;
    chosen = textOf(alternative);
  }
  return chosen;
}

/**
 * Expand every choice form in `message` against `args`.
 *
 * `args` are the same values passed to `l10n.t`, so the indices line up: `{0,choice,…}`
 * selects on the first argument exactly as `{0}` substitutes it.
 */
export function expandChoices(message: string, args: readonly (string | number)[]): string {
  return message.replace(CHOICE, (whole, index: string, body: string) => {
    const count = Number(args[Number(index)]);
    return Number.isFinite(count) ? choose(body.split('|'), count) : whole;
  });
}
