/**
 * Turning a {@link Message} into text (REQ-A11Y-020, REQ-A11Y-021).
 *
 * Pure, and deliberately so. The only parts of rendering that need `vscode` are *which*
 * translation to use and *which* language to format a list in — both of which arrive here
 * as arguments. Everything else is string work, which means it can be unit-tested and, more
 * usefully, means a test asserts the same rendering a user gets rather than an approximation
 * of it. Three test files had grown their own copy of this before it was extracted; they
 * agreed with each other and none of them had ever been compared against the adapter.
 *
 * Translation and substitution are separate steps on purpose. `vscode.l10n.t` does both,
 * but doing them together here would mean the *pattern* — which is the translation key —
 * had already had its arguments spliced in before anything looked it up.
 */

import { expandChoices } from './plural';
import type { Message, MessageArg } from './message';

/** A list rendered the way the reader's language renders one. */
type ListFormatter = { format(items: Iterable<string>): string };

/**
 * The two things a placeholder's *value* needs the reader's language for.
 *
 * A list ("a, b, and c") and a number's digit grouping. Both are formatting rather than
 * translation, which is why they live here and not in the bundle: `5,000` and `5 000` are
 * the same number, and one of them means five to a French reader.
 */
type Formatters = { readonly list: ListFormatter; readonly number: (value: number) => string };

function renderArg(
  argument: MessageArg,
  translate: (pattern: string) => string,
  formatters: Formatters,
): string | number {
  if (Array.isArray(argument)) {
    return formatters.list.format(
      (argument as readonly MessageArg[]).map((item) => String(renderArg(item, translate, formatters))));
  }
  // A message inside a message — a reason quoted inside the sentence that reports it — is
  // translated before it is placed, so both halves reach the reader in their own language.
  if (typeof argument === 'object' && argument !== null && 'message' in argument) {
    return renderWith(argument as Message, translate, formatters);
  }
  return argument as string | number;
}

function renderWith(
  { message, args }: Message,
  translate: (pattern: string) => string,
  formatters: Formatters,
): string {
  const rendered = args.map((argument) => renderArg(argument, translate, formatters));
  const substituted = translate(message)
    .replace(/\{(\d+)\}/g, (whole, index: string) => {
      const value = rendered[Number(index)];
      if (value === undefined) return whole;
      return typeof value === 'number' ? formatters.number(value) : value;
    });
  // The *unformatted* values, deliberately. A choice form selects on the count, and
  // `Number('5,000')` is NaN — grouping the digits first would silently fall back to the
  // first alternative and pluralise on the wrong number.
  return expandChoices(substituted, rendered);
}

/**
 * @param translate the bundle lookup — `vscode.l10n.t` in the extension, identity in a test,
 *   which is what `l10n.t` does when no bundle is loaded.
 * @param language the display language, for `Intl.ListFormat` and `Intl.NumberFormat`.
 */
export function renderMessage(
  value: Message,
  translate: (pattern: string) => string,
  language: string,
): string {
  const numbers = new Intl.NumberFormat(language);
  return renderWith(value, translate, {
    list: new Intl.ListFormat(language, { style: 'long', type: 'conjunction' }),
    number: (number) => numbers.format(number),
  });
}
