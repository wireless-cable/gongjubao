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

/** VS Code's own notification link pattern, as read in the 1.142 bundle; the tests assert it finds nothing. */
export const NOTIFICATION_LINK = /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^\)\s]+)(?: (["'])(.+?)(\3))?\)/gi;

/** The longest message shown; the rest is in the console or the log. */
export const SHOWN_MAX = 2000;

/**
 * `text` with link syntax broken (`](` becomes `] (`, which the pattern cannot match), C0 and C1
 * controls removed but line breaks kept, zero-width and bidirectional marks and the BOM removed,
 * and at most `max` characters.
 */
export function shownText(text: string, max = SHOWN_MAX): string {
  const plain = text
    // A carriage return overprints in a terminal; here it would join two lines' worth of text.
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '')
    .replace(/\]\s*\(/g, '] (')
    // VS Code's own pattern as the last word: whatever it would still take for a link is broken too.
    .replace(new RegExp(NOTIFICATION_LINK.source, 'gi'), (link) => link.replace('](', '] ('));
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}
