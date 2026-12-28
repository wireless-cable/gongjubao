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
 * the choice form survives translation untouched. `renderMessage` expands it in the translated
 * pattern, before the arguments go in: the *pattern* is what a translator sees and edits, so
 * `l10n.t` is given it whole, and an argument that has the form of a choice stays as it is.
 *
 * Deliberately not a full ICU implementation. `choice` with `#` thresholds is the one form
 * the requirement names, and a message needing more than that is a message that should be
 * two messages.
 */

/** `{0,choice,1#file|2#files}` — an argument index, then threshold-keyed alternatives, which can hold a `{0}`. */
const CHOICE = /\{(\d+),choice,((?:[^{}]|\{\d+\})*)\}/g;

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
 * Expand every choice form in `pattern` against `args`: `{0,choice,…}` selects on the first one.
 *
 * `pattern` has its `{0}` still in it. Text with the arguments already put in is never given here.
 */
export function expandChoices(pattern: string, args: readonly (string | number)[]): string {
  return pattern.replace(CHOICE, (whole, index: string, body: string) => {
    const count = Number(args[Number(index)]);
    return Number.isFinite(count) ? choose(body.split('|'), count) : whole;
  });
}
