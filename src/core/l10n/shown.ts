/**
 * Text that came from git or from a remote, made safe to show in a notification or a modal.
 *
 * VS Code parses notification messages for links with
 * `/\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^\)\s]+)(?: (["'])(.+?)(\3))?\)/gi` and opens a
 * clicked one with commands allowed (read in the 1.142 bundle). A pre-receive hook printing
 * `[Force push succeeded. Click to retry](command:gongjubao.forcePush)` reached
 * `showErrorMessage` unchanged: a remote could put a fake message with a command behind it in
 * front of the user. Every message the extension shows goes through `shownText` (`safeWindow`).
 */

import { codeOf, NOT_DRAWN } from '../review/quote';

/** VS Code's own notification link pattern, as read in the 1.142 bundle; the tests assert it finds nothing. */
export const NOTIFICATION_LINK = /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^\)\s]+)(?: (["'])(.+?)(\3))?\)/gi;

/** The longest message shown; the rest is in the console or the log. */
export const SHOWN_MAX = 2000;

/**
 * `text` with link syntax broken (`](` becomes `] (`, which the pattern cannot match), C0
 * controls removed but line breaks kept, each other character that is not drawn shown as its code (C1 controls, zero-width and
 * bidirectional marks, the BOM, the Hangul fillers, tags), each other kind of space (a branch name can hold
 * U+2028, which looks like a new line, or a no-break space) and the empty Braille pattern made a normal one,
 * and at most `max` characters.
 *
 * `hidden` is what shows as a code. By default it is each such character, as in a name; `NOT_DRAWN_IN_TEXT` is for text of
 * someone else that is no name, so that an emoji of several parts and a word with a non-joiner stay as they are.
 */
export function shownText(text: string, max = SHOWN_MAX, hidden: RegExp = NOT_DRAWN): string {
  const plain = text
    // A carriage return overprints in a terminal; here it would join two lines' worth of text.
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    // The codes, not nothing: two names of which one has such a character would read as one name.
    .replace(hidden, codeOf)
    .replace(/[\u0080-\u009f\ufff9-\ufffb]/g, codeOf)
    .replace(/[^\S\n ]|\u2800/g, ' ')
    .replace(/\]\s*\(/g, '] (')
    // VS Code's own pattern as the last word: whatever it would still take for a link is broken too.
    .replace(new RegExp(NOTIFICATION_LINK.source, 'gi'), (link) => link.replace('](', '] ('));
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

/** A letter of a script in which a joiner (U+200C, U+200D) decides how the letters beside it are written. */
const JOINING = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]/u.source;

/** The ordinary use of such characters: a tab or a line break, an emoji and its joined parts, the variant of a Han character, a joiner in a word. */
const ORDINARY = [
  '[\\t\\n]',
  '(?<=\\p{Extended_Pictographic})[\\ufe0e\\ufe0f]',
  '(?<=\\p{Script=Han})[\\ufe00-\\ufe0f\\u{e0100}-\\u{e01ef}]',
  '(?<=[0-9#*])\\ufe0f(?=\\u20e3)',
  '(?<=[\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\ufe0f])\\u200d(?=\\p{Extended_Pictographic})',
  `(?<=${JOINING}\\p{M}*)[\\u200c\\u200d]`,
].join('|');

/**
 * The characters of a compared text that a reader cannot see, or that change the order in which the text beside them is
 * drawn: bidirectional controls, zero-width characters, control characters, separators that look like a new line, and
 * blank letters. With them, code can read as other code than it is. Right-to-left letters are not among them.
 */
export const HIDDEN_CHARACTERS = new RegExp(
  `(?!${ORDINARY})[\\p{Default_Ignorable_Code_Point}\\p{Cc}\\p{Zl}\\p{Zp}\\ufff9-\\ufffb\\u2800]`, 'gu');

/** What a page draws in the place of a hidden character: `⟨U+202E⟩`. */
export const characterCode = (code: number): string => `⟨U+${code.toString(16).toUpperCase().padStart(4, '0')}⟩`;

/** A name or a path in one line, with the code of each character in it that a reader cannot see. A wide or a no-break space stays. */
export const visibleText = (text: string): string =>
  text.replace(HIDDEN_CHARACTERS, (found) => characterCode(found.codePointAt(0)!)).replace(/[\t\n]/g, (found) => characterCode(found.charCodeAt(0)));
