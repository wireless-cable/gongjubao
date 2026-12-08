/**
 * A Markdown code span that survives its own content.
 *
 * A tooltip built as `` `${path}` `` is Markdown, and a file name may contain a backtick:
 * measured, `notes`[Open](https://evil.example)`.txt` closed the span after `notes` and the
 * rest rendered as a link. Ref names may carry backticks too (and parentheses; `[` is
 * refused by `check-ref-format`), so a branch can break the formatting if not forge a link.
 *
 * CommonMark's own answer: open and close with a run of backticks longer than any run
 * inside, and pad with one space when the content starts or ends with a backtick (the
 * renderer strips one space from each end when both are present and the content is not
 * all spaces). Nothing is escaped, so the text shown is the name as it is, but for a line break, which
 * becomes a space.
 */
export function codeSpan(given: string): string {
  // a blank line ends a code span whatever its fence, so line breaks become one space each.
  const text = given.replace(/\r\n|[\r\n]/g, ' ');
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(longest + 1);
  const padded = text.startsWith('`') || text.endsWith('`') ? ` ${text} ` : text;
  return `${fence}${padded}${fence}`;
}
