/**
 * The web link at a place in a line of a compared file, as VS Code's editor finds links in text:
 * the page asks for the one under the pointer, and the host checks the address again before it opens it.
 */

import { isSafeExternalUrl } from '../git/containment';

/** The longest link that opens. A longer one is no link, so a part of it is never opened in its place. */
const MAX_LINK = 4096;

const START = /\bhttps?:\/\//gi;
/**
 * What ends a link: white space, control and invisible format characters, quotes, a backslash (an escape in a
 * string, and a slash to the URL parser) and the full-width punctuation that ends one in VS Code.
 */
const END = /[\s\p{Cc}\p{Cf}<>"'`|\\、。，．：；‘’“”〈〉《》「」『』【】〔〕（）［］｛｝…]/u;
const CLOSES: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/** `https://good.example@bad.example/` goes to bad.example: a user name in an address hides its server. */
function hasUser(link: string): boolean {
  const address = new URL(link);
  return address.username !== '' || address.password !== '';
}

/** The http or https link that covers the character at `column`, or `null`. */
export function linkAt(text: string, column: number): string | null {
  // A minified line can be megabytes: only the text a link over `column` can reach is read.
  const from = Math.max(0, column - MAX_LINK);
  const near = text.slice(from, column + MAX_LINK + 1);
  let end = 0;
  for (const { index } of near.matchAll(START)) {
    if (from + index > column) return null;
    // Inside the address read last: a part of it, and to read each part again is quadratic on a hostile line.
    if (index < end) continue;
    end = index;
    const open: string[] = [];
    for (; end < near.length; end++) {
      const char = near.charAt(end);
      if (END.test(char)) break;
      if ('([{'.includes(char)) open.push(char);
      // A bracket the link did not open belongs to the text around it: `[title](https://…)`.
      const opener = CLOSES[char];
      if (opener !== undefined && open.pop() !== opener) break;
    }
    if (end - index > MAX_LINK) continue;
    let last = end;
    while ('.,;:!?'.includes(near.charAt(last - 1))) last--;
    if (from + last <= column) continue;
    const link = near.slice(index, last);
    return isSafeExternalUrl(link) && !hasUser(link) ? link : null;
  }
  return null;
}
