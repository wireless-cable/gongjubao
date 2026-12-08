/**
 * The ignore-revs file, as git reads it (REQ-BLM-034; REQ-BLM-006).
 *
 * git's own parser (`oidset_parse_file`) cuts each line at `#`, trims it, skips what is left
 * empty and reads a **full** object name: an abbreviation is fatal to `git blame`. So what is
 * read here is what git reads, and what is written is a full hash on its own line.
 */

import { isFullOid } from '../git/object-id';

/** The revisions the file lists, lower-cased, in file order. */
export function ignoredRevisions(text: string): Set<string> {
  const listed = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const name = line.split('#', 1)[0]!.trim().toLowerCase();
    if (isFullOid(name)) listed.add(name);
  }
  return listed;
}

/**
 * The file with `hash` appended, or unchanged (`added: false`) when git already reads it there.
 * Everything before is kept byte for byte; the new line follows the file's line endings.
 */
export function addRevision(text: string, hash: string): { text: string; added: boolean } {
  const revision = hash.toLowerCase();
  if (!isFullOid(revision)) throw new RangeError('addRevision takes a full commit hash');
  if (ignoredRevisions(text).has(revision)) return { text, added: false };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const body = text === '' || text.endsWith('\n') ? text : `${text}${eol}`;
  return { text: `${body}${revision}${eol}`, added: true };
}
